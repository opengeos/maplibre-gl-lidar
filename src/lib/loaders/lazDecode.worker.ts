import type { LazPerf } from 'laz-perf';
import { createLazPerf } from 'laz-perf/lib/worker/index.js';
import {
  decodedTransferables,
  decodeLazPoints,
  type DecodeMessage,
  type DecodeReply,
  type StartMessage,
  type StartReply,
} from './lazDecode';

// The DOM lib types `self` as a Window, so describe the worker scope this uses.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<StartMessage | DecodeMessage>) => Promise<void>) | null;
  postMessage(message: StartReply | DecodeReply, transfer?: Transferable[]): void;
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Set before the pool sends any decode
let lazPerf: LazPerf;

async function start({ wasmUrl }: StartMessage): Promise<void> {
  try {
    lazPerf = await createLazPerf({
      locateFile: (path: string) => (path.endsWith('.wasm') ? wasmUrl : path),
    });
    scope.postMessage({});
  } catch (error) {
    scope.postMessage({ error: errorMessage(error) });
  }
}

async function decode({ id, request }: DecodeMessage): Promise<void> {
  try {
    const decoded = await decodeLazPoints(request, lazPerf);
    // Transfer the decoded buffers back to the main thread, instead of copying
    scope.postMessage({ id, decoded }, decodedTransferables(decoded));
  } catch (error) {
    // Transfer the bytes back too, so the main thread can retry the decode
    const { bytes } = request.source;
    scope.postMessage({ id, error: errorMessage(error), bytes }, [bytes.buffer as ArrayBuffer]);
  }
}

scope.onmessage = ({ data }) => ('wasmUrl' in data ? start(data) : decode(data));
