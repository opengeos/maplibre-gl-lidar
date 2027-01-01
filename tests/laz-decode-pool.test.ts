import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DecodeRequest, PointBuffers } from '../src/lib/loaders/lazDecode';

const mainThreadResult = { decodedOn: 'main' } as unknown as PointBuffers;

/** What each fake worker does with a decode request. */
let workerBehavior: (worker: FakeWorker, id: number) => void;
/** What each fake worker does when started. */
let startBehavior: (worker: FakeWorker) => void;
const workers: FakeWorker[] = [];

class FakeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  postMessage = vi.fn((message: { id: number } | { wasmUrl: string }, _transfer?: unknown[]) => {
    queueMicrotask(() =>
      'wasmUrl' in message ? startBehavior(this) : workerBehavior(this, message.id)
    );
  });
  terminate = vi.fn(() => {
    this.terminated = true;
  });
  constructor() {
    workers.push(this);
  }
}

vi.mock('../src/lib/loaders/lazDecode.worker?worker&inline', () => ({ default: FakeWorker }));
vi.mock('../src/lib/loaders/lazDecode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/loaders/lazDecode')>()),
  decodeLazPoints: vi.fn(async () => mainThreadResult),
}));
vi.mock('../src/lib/loaders/laz-perf', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/loaders/laz-perf')>()),
  getLazPerf: vi.fn(async () => ({})),
}));
const loadersGLResult = { decodedOn: 'loaders.gl' } as unknown as PointBuffers;
vi.mock('../src/lib/loaders/lazDecodeLoadersGL', () => ({
  decodeLazWithLoadersGL: vi.fn(async () => loadersGLResult),
}));

/** The start of a LAS file's header, up to and including its version. */
function lasBytes(major: number, minor: number): Uint8Array {
  const bytes = new Uint8Array(26);
  bytes[24] = major;
  bytes[25] = minor;
  return bytes;
}

const request = { source: { kind: 'file', bytes: lasBytes(1, 4) } } as unknown as DecodeRequest;
const chunkRequest = {
  source: { kind: 'chunk', bytes: new Uint8Array(4) },
} as unknown as DecodeRequest;

/** The decode messages sent to a worker, without the one that starts it. */
function decodesSent(worker: FakeWorker) {
  return worker.postMessage.mock.calls.filter(([message]) => 'id' in message);
}

const totalDecodesSent = () => workers.flatMap(decodesSent).length;

const reportStarted = (worker: FakeWorker) => worker.onmessage?.({ data: {} } as MessageEvent);

const crash = (worker: FakeWorker) =>
  worker.onerror?.({ preventDefault: () => {}, message: 'crashed' } as ErrorEvent);

const reply = (worker: FakeWorker, id: number, decoded: unknown = { decodedOn: 'worker' }) =>
  worker.onmessage?.({ data: { id, decoded } } as MessageEvent);

async function loadPool() {
  // The pool is module state, so each test gets a fresh one
  vi.resetModules();
  return import('../src/lib/loaders/lazDecodePool');
}

/** Advances fake timers, which don't wait for the worker's code to be imported. */
async function advance(ms: number) {
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(ms);
  await vi.dynamicImportSettled();
}

beforeEach(() => {
  workers.length = 0;
  startBehavior = reportStarted;
  vi.stubGlobal('Worker', FakeWorker);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('decodeLaz', () => {
  it('transfers the bytes to a worker and returns its result', async () => {
    const workerResult = { decodedOn: 'worker' };
    workerBehavior = (worker, id) =>
      worker.onmessage?.({ data: { id, decoded: workerResult } } as MessageEvent);
    const { decodeLaz } = await loadPool();

    await expect(decodeLaz(request, true)).resolves.toBe(workerResult);
    const [, transfer] = workers.flatMap(decodesSent)[0];
    expect(transfer).toEqual([request.source.bytes.buffer]);
  });

  it('sends each worker the absolute wasm URL once, when starting it', async () => {
    // A worker started from a blob URL can't resolve a relative URL
    const base = document.createElement('base');
    base.href = 'https://assets.example.com/';
    document.head.append(base);
    workerBehavior = reply;
    const { decodeLaz } = await loadPool();

    for (let i = 0; i < 3; i++) await decodeLaz(request, true);
    base.remove();

    for (const worker of workers) {
      const messages = worker.postMessage.mock.calls.map(([message]) => message);
      const starts = messages.filter((message) => 'wasmUrl' in message);
      expect(starts).toEqual([
        { wasmUrl: expect.stringMatching(/^https:\/\/assets\.example\.com\/.*\.wasm/) },
      ]);
      expect(messages[0]).toBe(starts[0]);
    }
  });

  it.each([
    ['is blocked', crash],
    [
      "can't load the wasm",
      (worker: FakeWorker) => worker.onmessage?.({ data: { error: 'no wasm' } } as MessageEvent),
    ],
  ])('decodes on the main thread when every worker %s', async (_reason, behavior) => {
    startBehavior = behavior;
    const { decodeLaz } = await loadPool();
    const { decodeLazPoints } = await import('../src/lib/loaders/lazDecode');

    const results = await Promise.all([decodeLaz(request, true), decodeLaz(request, true)]);

    expect(results).toEqual([mainThreadResult, mainThreadResult]);
    // The bytes never left the main thread
    expect(totalDecodesSent()).toBe(0);
    expect(vi.mocked(decodeLazPoints).mock.calls[0][0]).toBe(request);
    expect(workers.every((worker) => worker.terminated)).toBe(true);
  });

  it('decodes on the main thread when the workers never start', async () => {
    vi.useFakeTimers();
    startBehavior = () => {};
    const { decodeLaz } = await loadPool();

    const result = decodeLaz(request, true);
    await advance(10_000);

    await expect(result).resolves.toBe(mainThreadResult);
    expect(workers.every((worker) => worker.terminated)).toBe(true);
  });

  it("doesn't start workers again after they all fail to", async () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 2 });
    startBehavior = crash;
    const { decodeLaz } = await loadPool();

    for (let i = 0; i < 2; i++) {
      await expect(decodeLaz(request, true)).resolves.toBe(mainThreadResult);
    }
    expect(workers).toHaveLength(1);
  });

  it('spreads the first decodes over workers that start at different times', async () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 5 });
    startBehavior = (worker) =>
      setTimeout(() => reportStarted(worker), workers.indexOf(worker) * 5);
    workerBehavior = (worker, id) => setTimeout(() => reply(worker, id), 10);
    const { decodeLaz } = await loadPool();

    await Promise.all(Array.from({ length: 8 }, () => decodeLaz(request, true)));
    expect(workers.map((worker) => decodesSent(worker).length)).toEqual([2, 2, 2, 2]);
  });

  it('uses the workers that do start', async () => {
    startBehavior = (worker) => (worker === workers[0] ? crash(worker) : reportStarted(worker));
    workerBehavior = reply;
    vi.stubGlobal('navigator', { hardwareConcurrency: 3 });
    const { decodeLaz } = await loadPool();

    await expect(decodeLaz(request, true)).resolves.toEqual({ decodedOn: 'worker' });
    expect(workers).toHaveLength(2);
    expect(decodesSent(workers[1])).toHaveLength(1);
  });

  it("decodes on the main thread when the request can't be sent", async () => {
    startBehavior = (worker) => {
      worker.postMessage.mockImplementation(() => {
        throw new Error('could not be cloned');
      });
      reportStarted(worker);
    };
    const { decodeLaz } = await loadPool();
    const { decodeLazPoints } = await import('../src/lib/loaders/lazDecode');

    await expect(decodeLaz(request, true)).resolves.toBe(mainThreadResult);
    expect(vi.mocked(decodeLazPoints).mock.calls[0][0].source.bytes).toBe(request.source.bytes);
  });

  it('retries on the main thread with the bytes the worker hands back', async () => {
    const returned = lasBytes(1, 4);
    workerBehavior = (worker, id) =>
      worker.onmessage?.({ data: { id, error: 'no wasm', bytes: returned } } as MessageEvent);
    const { decodeLaz } = await loadPool();
    const { decodeLazPoints } = await import('../src/lib/loaders/lazDecode');

    await expect(decodeLaz(request, true)).resolves.toBe(mainThreadResult);
    expect(vi.mocked(decodeLazPoints).mock.calls[0][0].source.bytes).toBe(returned);
  });

  it('rejects only the decodes of a worker that dies, then stops using workers', async () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 3 });
    // The first worker crashes on its first decode, while the second is still decoding
    workerBehavior = (worker, id) =>
      worker === workers[0] ? crash(worker) : setTimeout(() => reply(worker, id), 10);
    const { decodeLaz } = await loadPool();

    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => decodeLaz(request, true))
    );
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'fulfilled',
      'rejected',
      'fulfilled',
    ]);
    expect(workers.every((worker) => worker.terminated)).toBe(true);

    await expect(decodeLaz(request, true)).resolves.toBe(mainThreadResult);
    expect(totalDecodesSent()).toBe(4);
  });

  it('stops idle workers, starting new ones when next needed', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { hardwareConcurrency: 3 });
    workerBehavior = reply;
    const { decodeLaz } = await loadPool();

    await decodeLaz(request, true);
    await advance(59_000);
    await decodeLaz(request, true);
    await advance(59_000);
    expect(workers.some((worker) => worker.terminated)).toBe(false);

    await advance(1000);
    expect(workers).toHaveLength(2);
    expect(workers.every((worker) => worker.terminated)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    await expect(decodeLaz(request, true)).resolves.toEqual({ decodedOn: 'worker' });
    expect(workers).toHaveLength(4);
  });

  it("doesn't count a worker that is still decoding as idle", async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { hardwareConcurrency: 3 });
    // The second worker's decodes outlast the idle timeout
    workerBehavior = (worker, id) =>
      setTimeout(() => reply(worker, id), worker === workers[0] ? 0 : (id + 1) * 14_000);
    const { decodeLaz } = await loadPool();

    const results = Promise.all(Array.from({ length: 10 }, () => decodeLaz(request, true)));
    await advance(140_000);

    await expect(results).resolves.toHaveLength(10);
  });

  it('stops using workers after repeated worker-only failures', async () => {
    workerBehavior = (worker, id) =>
      worker.onmessage?.({ data: { id, error: 'no wasm', bytes: lasBytes(1, 4) } } as MessageEvent);
    const { decodeLaz } = await loadPool();

    for (let i = 0; i < 3; i++) {
      await decodeLaz(request, true);
    }
    const sent = totalDecodesSent();
    expect(workers.every((worker) => worker.terminated)).toBe(true);

    await expect(decodeLaz(request, true)).resolves.toBe(mainThreadResult);
    expect(totalDecodesSent()).toBe(sent);
  });

  it('keeps using workers after files that only loaders.gl can decode', async () => {
    workerBehavior = (worker, id) =>
      worker.onmessage?.({ data: { id, error: 'bad', bytes: lasBytes(1, 4) } } as MessageEvent);
    const { decodeLaz } = await loadPool();
    const { decodeLazPoints } = await import('../src/lib/loaders/lazDecode');
    for (let i = 0; i < 3; i++) {
      vi.mocked(decodeLazPoints).mockRejectedValueOnce(new Error('bad'));
      await expect(decodeLaz(request, true)).resolves.toBe(loadersGLResult);
    }

    workerBehavior = reply;
    await expect(decodeLaz(request, true)).resolves.toEqual({ decodedOn: 'worker' });
  });

  it('never sends a decode to a worker that was just stopped', async () => {
    const lost: number[] = [];
    workerBehavior = (worker, id) =>
      worker.terminated
        ? lost.push(id)
        : worker.onmessage?.({
            data: { id, error: 'no wasm', bytes: lasBytes(1, 4) },
          } as MessageEvent);

    // Start a decode at each point of the one that disables the workers
    for (let ticks = 0; ticks < 20; ticks++) {
      const { decodeLaz } = await loadPool();
      await decodeLaz(request, true);
      await decodeLaz(request, true);
      const disabling = decodeLaz(request, true);
      for (let i = 0; i < ticks; i++) await Promise.resolve();
      void decodeLaz(request, true);
      await disabling;
      await new Promise((resolve) => setTimeout(resolve));
    }
    expect(lost).toEqual([]);
  });

  it("rejects the decodes of a worker whose reply can't be read", async () => {
    workerBehavior = (worker) => worker.onmessageerror?.({} as MessageEvent);
    const { decodeLaz, WorkerLostError } = await loadPool();

    await expect(decodeLaz(request, true)).rejects.toBeInstanceOf(WorkerLostError);
  });

  it('retries decodes still in flight when workers are disabled', async () => {
    // The first failures disable the workers while later decodes are still running
    workerBehavior = (worker, id) =>
      setTimeout(
        () =>
          worker.onmessage?.({
            data: { id, error: 'no wasm', bytes: lasBytes(1, 4) },
          } as MessageEvent),
        id < 3 ? 0 : 20
      );
    const { decodeLaz } = await loadPool();

    const results = await Promise.all(Array.from({ length: 8 }, () => decodeLaz(request, true)));

    expect(results.every((result) => result === mainThreadResult)).toBe(true);
    expect(workers.every((worker) => worker.terminated)).toBe(true);
  });

  it('rejects when the main thread retry fails too', async () => {
    workerBehavior = (worker, id) =>
      worker.onmessage?.({ data: { id, error: 'corrupt', bytes: new Uint8Array(4) } } as MessageEvent);
    const { decodeLaz } = await loadPool();
    const { decodeLazPoints } = await import('../src/lib/loaders/lazDecode');
    vi.mocked(decodeLazPoints).mockRejectedValueOnce(new Error('corrupt'));

    await expect(decodeLaz(chunkRequest, true)).rejects.toThrow('corrupt');
  });

  it('falls back to loaders.gl for a file that fails to decode', async () => {
    const { decodeLaz } = await loadPool();
    const { decodeLazPoints } = await import('../src/lib/loaders/lazDecode');
    vi.mocked(decodeLazPoints).mockRejectedValueOnce(new Error('out of bounds'));

    await expect(decodeLaz(request, false)).resolves.toBe(loadersGLResult);
  });

  it('reports the first error when loaders.gl fails too', async () => {
    const { decodeLaz } = await loadPool();
    const { decodeLazPoints } = await import('../src/lib/loaders/lazDecode');
    const { decodeLazWithLoadersGL } = await import('../src/lib/loaders/lazDecodeLoadersGL');
    vi.mocked(decodeLazPoints).mockRejectedValueOnce(new Error('out of bounds'));
    vi.mocked(decodeLazWithLoadersGL).mockRejectedValueOnce(new Error('unreadable'));

    await expect(decodeLaz(request, false)).rejects.toThrow('out of bounds');
  });

  it("decodes files copc.js can't read with loaders.gl on the main thread", async () => {
    const { decodeLaz } = await loadPool();
    const { decodeLazPoints } = await import('../src/lib/loaders/lazDecode');
    const { decodeLazWithLoadersGL } = await import('../src/lib/loaders/lazDecodeLoadersGL');
    const unreadable = {
      source: { kind: 'file', bytes: lasBytes(1, 5) },
    } as unknown as DecodeRequest;

    await expect(decodeLaz(unreadable, true)).resolves.toBe(loadersGLResult);
    expect(decodeLazWithLoadersGL).toHaveBeenCalledWith(unreadable);
    expect(decodeLazPoints).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
  });
});
