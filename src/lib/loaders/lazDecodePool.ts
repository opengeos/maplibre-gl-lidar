import { canDecodeWithCopc } from './las-compat';
import {
  type DecodeMessage,
  decodeLazPoints,
  type DecodeReply,
  type DecodeRequest,
  type PointBuffers,
  type StartMessage,
  type StartReply,
} from './lazDecode';
import { decodeLazWithLoadersGL } from './lazDecodeLoadersGL';
import { getLazPerf, resolvedLazPerfWasmUrl } from './laz-perf';

const MAX_WORKERS = 4;
/** How long a worker may take to start before it's given up on. */
const START_TIMEOUT_MS = 10_000;
/** How long the workers may go without a decode before they're stopped. */
const IDLE_TIMEOUT_MS = 60_000;
/** Decodes in a row that may fail in a worker but succeed on the main thread before workers are disabled. */
const MAX_WORKER_ONLY_FAILURES = 3;

type WorkerModule = typeof import('./lazDecode.worker?worker&inline');

interface PendingDecode {
  resolve: (decoded: PointBuffers) => void;
  reject: (error: Error) => void;
}

interface PooledWorker {
  worker: Worker;
  pending: Map<number, PendingDecode>;
}

/** A decode that failed in a worker, with its bytes to retry on the main thread. */
class WorkerDecodeError extends Error {
  constructor(
    message: string,
    readonly bytes: Uint8Array
  ) {
    super(message);
  }
}

/** A decode lost with its worker. The bytes are gone, so they must be downloaded again to retry. */
export class WorkerLostError extends Error {}

/** The started workers, null until first needed, or empty once workers are disabled. */
let pool: PooledWorker[] | null = null;
/** Settles once every worker of a new pool has started or failed to. */
let poolStarted: Promise<unknown> = Promise.resolve();
let activeDecodes = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let nextRequestId = 0;
let workerOnlyFailures = 0;

/**
 * Starts the workers if needed, filling `pool` with those that start.
 */
async function ensurePool(): Promise<void> {
  if (!pool) {
    const started: PooledWorker[] = [];
    pool = started;
    const count = Math.max(1, Math.min(MAX_WORKERS, (navigator.hardwareConcurrency || 2) - 1));
    // Its inlined code is large, so it's only loaded when workers are used
    const workerModule = import('./lazDecode.worker?worker&inline');
    poolStarted = Promise.all(
      Array.from({ length: count }, () => addWorker(started, workerModule))
    );
  }
  await poolStarted;
}

/**
 * Starts a worker and adds it to a pool.
 */
async function addWorker(
  target: PooledWorker[],
  workerModule: Promise<WorkerModule>
): Promise<void> {
  try {
    const worker = await startWorker(await workerModule);
    if (target === pool) {
      target.push(toPooledWorker(worker));
    } else {
      worker.terminate();
    }
  } catch (error) {
    console.warn('Failed to start a LAZ decode worker:', error);
  }
}

/**
 * Starts a worker, resolving once it can decode. A blocked worker only reports that after it
 * is created, and any bytes transferred to it by then would be lost.
 */
function startWorker({ default: LazDecodeWorker }: WorkerModule): Promise<Worker> {
  return new Promise((resolve, reject) => {
    const message: StartMessage = { wasmUrl: resolvedLazPerfWasmUrl() };
    const worker: Worker = new LazDecodeWorker();
    const fail = (reason: string) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(reason));
    };
    const timer = setTimeout(() => fail('Timed out'), START_TIMEOUT_MS);
    worker.onerror = (event) => {
      event.preventDefault();
      fail(event.message || 'Blocked or failed to load');
    };
    worker.onmessage = (event: MessageEvent<StartReply>) => {
      if (event.data.error !== undefined) {
        fail(event.data.error);
        return;
      }
      clearTimeout(timer);
      resolve(worker);
    };
    worker.postMessage(message);
  });
}

function toPooledWorker(worker: Worker): PooledWorker {
  const pooled: PooledWorker = { worker, pending: new Map() };
  worker.onmessage = (event: MessageEvent<DecodeReply>) => {
    const reply = event.data;
    const pending = pooled.pending.get(reply.id);
    pooled.pending.delete(reply.id);
    if ('decoded' in reply) {
      pending?.resolve(reply.decoded);
    } else {
      pending?.reject(new WorkerDecodeError(reply.error, reply.bytes));
    }
    // A retired worker is terminated once its last decode settles
    if (pooled.pending.size === 0 && !pool?.includes(pooled)) {
      stopWorker(pooled, 'LAZ decode worker retired');
    }
  };
  // Decode errors are sent as replies, so this means the worker itself crashed
  worker.onerror = (event) => {
    event.preventDefault();
    loseWorker(pooled, event.message || 'crashed');
  };
  worker.onmessageerror = () => loseWorker(pooled, 'sent an unreadable reply');
  return pooled;
}

/**
 * Stops a worker that can't be relied on to reply, and disables workers.
 */
function loseWorker(pooled: PooledWorker, reason: string): void {
  console.warn('LAZ decode worker failed, decoding on the main thread:', reason);
  stopWorker(pooled, `LAZ decode worker failed: ${reason}`);
  retireWorkers();
}

/**
 * Terminates a worker, failing the requests it holds.
 */
function stopWorker(pooled: PooledWorker, reason: string): void {
  pooled.worker.terminate();
  pooled.pending.forEach(({ reject }) => reject(new WorkerLostError(reason)));
  pooled.pending.clear();
}

/**
 * Disables workers. Each finishes the decodes it holds, so failures still come back with
 * their bytes, then is terminated.
 */
function retireWorkers(): void {
  const retired = pool ?? [];
  pool = [];
  retired
    .filter((pooled) => pooled.pending.size === 0)
    .forEach((pooled) => stopWorker(pooled, 'LAZ decode worker retired'));
}

/**
 * Stops the workers until they're next needed. Does nothing once workers are disabled.
 */
function stopIdleWorkers(): void {
  if (!pool || pool.length === 0) return;
  pool.forEach((pooled) => stopWorker(pooled, 'LAZ decode worker idle'));
  pool = null;
}

/**
 * Decodes LAZ point data in a worker, or on the main thread when workers are disabled or unavailable.
 * A decode that fails in a worker is retried on the main thread.
 *
 * @param request - What to decode. Its bytes must fill their whole buffer, which is
 *   transferred to the worker, so the caller can't use it afterwards.
 * @param useWorkers - Whether to decode in a worker
 * @returns The decoded points. Rejects with a {@link WorkerLostError} if the worker dies
 *   mid-decode, since the bytes are lost with it.
 */
export async function decodeLaz(
  request: DecodeRequest,
  useWorkers: boolean
): Promise<PointBuffers> {
  if (!useWorkers || typeof Worker === 'undefined' || !isReadableByCopc(request)) {
    return decodeOnMainThread(request);
  }
  activeDecodes++;
  clearTimeout(idleTimer);
  try {
    return await decodeWithPool(request);
  } finally {
    activeDecodes--;
    if (activeDecodes === 0) {
      idleTimer = setTimeout(stopIdleWorkers, IDLE_TIMEOUT_MS);
    }
  }
}

function isReadableByCopc({ source }: DecodeRequest): boolean {
  return source.kind === 'chunk' || canDecodeWithCopc(source.bytes);
}

/**
 * Decodes on the main thread, using loaders.gl for whole files that copc.js can't read.
 */
async function decodeOnMainThread(request: DecodeRequest): Promise<PointBuffers> {
  if (!isReadableByCopc(request)) return decodeLazWithLoadersGL(request);
  try {
    return await decodeLazPoints(request, await getLazPerf());
  } catch (error) {
    return decodeAfterLazPerfFailure(request, error);
  }
}

/**
 * Decodes a whole file that laz-perf failed on with loaders.gl. Throws laz-perf's error if
 * that isn't possible.
 */
async function decodeAfterLazPerfFailure(
  request: DecodeRequest,
  lazPerfError: unknown
): Promise<PointBuffers> {
  if (request.source.kind === 'chunk') throw lazPerfError;
  return decodeLazWithLoadersGL(request).catch(() => {
    throw lazPerfError;
  });
}

async function decodeWithPool(request: DecodeRequest): Promise<PointBuffers> {
  await ensurePool();
  // Read after the wait, since workers can be disabled during it
  if (!pool || pool.length === 0) {
    return decodeOnMainThread(request);
  }
  try {
    const decoded = await decodeInWorker(request, pool);
    workerOnlyFailures = 0;
    return decoded;
  } catch (workerError) {
    // Without the bytes there is nothing to retry
    if (!(workerError instanceof WorkerDecodeError)) {
      throw workerError;
    }
    const retry = { ...request, source: { ...request.source, bytes: workerError.bytes } };
    let decoded: PointBuffers;
    try {
      decoded = await decodeLazPoints(retry, await getLazPerf());
    } catch (error) {
      // The data is at fault, not the worker
      return decodeAfterLazPerfFailure(retry, error);
    }
    // Workers can fail where the main thread doesn't, e.g. when they run out of memory
    workerOnlyFailures++;
    if (workerOnlyFailures >= MAX_WORKER_ONLY_FAILURES && pool && pool.length > 0) {
      console.warn(
        'LAZ decode workers keep failing, decoding on the main thread:',
        workerError.message
      );
      retireWorkers();
    }
    return decoded;
  }
}

/**
 * Decodes in the least busy worker.
 */
function decodeInWorker(request: DecodeRequest, started: PooledWorker[]): Promise<PointBuffers> {
  const target = started.reduce((least, pooled) =>
    pooled.pending.size < least.pending.size ? pooled : least
  );
  const id = nextRequestId++;
  const { bytes } = request.source;
  return new Promise((resolve, reject) => {
    try {
      const message: DecodeMessage = { id, request };
      target.worker.postMessage(message, [bytes.buffer as ArrayBuffer]);
    } catch (error) {
      // Nothing was transferred, so the bytes are still here
      reject(new WorkerDecodeError(String(error), bytes));
      return;
    }
    // Settled by the worker's event handlers. There is no timeout: failures are sent as replies,
    // and retrying data that hangs a worker would hang the main thread.
    target.pending.set(id, { resolve, reject });
  });
}
