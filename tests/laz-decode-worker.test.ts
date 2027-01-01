import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLazPerf } from 'laz-perf/lib/worker/index.js';
import { decodeLazPoints, type DecodeRequest, type PointBuffers } from '../src/lib/loaders/lazDecode';

vi.mock('laz-perf/lib/worker/index.js', () => ({ createLazPerf: vi.fn() }));
vi.mock('../src/lib/loaders/lazDecode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/loaders/lazDecode')>()),
  decodeLazPoints: vi.fn(),
}));

const postMessage = vi.fn();
const scope = self as unknown as { onmessage: (event: { data: unknown }) => Promise<void> };
const request = { source: { kind: 'file', bytes: new Uint8Array(8) } } as DecodeRequest;

beforeEach(async () => {
  postMessage.mockClear();
  vi.stubGlobal('postMessage', postMessage);
  await import('../src/lib/loaders/lazDecode.worker');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('reports that it started once the wasm has loaded from the given URL', async () => {
  vi.mocked(createLazPerf).mockResolvedValueOnce({} as never);
  await scope.onmessage({ data: { wasmUrl: 'https://example.com/laz-perf.wasm' } });

  const { locateFile } = vi.mocked(createLazPerf).mock.calls[0][0] as {
    locateFile: (path: string) => string;
  };
  expect(locateFile('laz-perf.wasm')).toBe('https://example.com/laz-perf.wasm');
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({});
});

it("reports that it can't start without the wasm", async () => {
  vi.mocked(createLazPerf).mockRejectedValueOnce(new Error('no wasm'));
  await scope.onmessage({ data: { wasmUrl: 'https://example.com/laz-perf.wasm' } });

  expect(postMessage).toHaveBeenCalledExactlyOnceWith({ error: 'no wasm' });
});

it('transfers decoded points back', async () => {
  const decoded: PointBuffers = {
    positions: new Float32Array(3),
    intensities: new Float32Array(1),
    classifications: new Uint8Array(1),
    colors: null,
    extraAttributes: { UserData: new Uint8Array(1) },
  };
  vi.mocked(decodeLazPoints).mockResolvedValueOnce(decoded);
  await scope.onmessage({ data: { id: 1, request } });

  expect(postMessage).toHaveBeenCalledExactlyOnceWith({ id: 1, decoded }, [
    decoded.positions.buffer,
    decoded.intensities.buffer,
    decoded.classifications.buffer,
    decoded.extraAttributes.UserData.buffer,
  ]);
});

it('hands the bytes back when a decode fails', async () => {
  vi.mocked(decodeLazPoints).mockRejectedValueOnce(new Error('corrupt'));
  await scope.onmessage({ data: { id: 2, request } });

  const { bytes } = request.source;
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({ id: 2, error: 'corrupt', bytes }, [
    bytes.buffer,
  ]);
});
