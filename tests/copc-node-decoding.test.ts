import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Copc } from 'copc';
import { CopcStreamingLoader } from '../src/index';
import type { PointBuffers } from '../src/lib/loaders/lazDecode';
import { decodeLaz, WorkerLostError } from '../src/lib/loaders/lazDecodePool';

vi.mock('../src/lib/loaders/lazDecodePool', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/loaders/lazDecodePool')>()),
  decodeLaz: vi.fn(),
}));

type LoaderInternals = {
  _source: unknown;
  _copc: unknown;
  _allocateBuffers: () => void;
  _loadNode: (node: Record<string, unknown>) => Promise<void>;
};

const decoded: PointBuffers = {
  positions: new Float32Array(12),
  intensities: new Float32Array(4),
  classifications: new Uint8Array(4).fill(2),
  colors: null,
  extraAttributes: {},
};

describe('CopcStreamingLoader node decoding in a worker that dies', () => {
  let loader: CopcStreamingLoader;
  let internals: LoaderInternals;
  let node: Record<string, unknown>;

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Copc, 'loadCompressedPointDataBuffer').mockImplementation(
      async () => new Uint8Array(16)
    );
    vi.mocked(decodeLaz).mockReset();
    loader = new CopcStreamingLoader('https://example.com/a.copc.laz', { pointBudget: 10 });
    internals = loader as unknown as LoaderInternals;
    internals._source = 'https://example.com/a.copc.laz';
    internals._copc = { header: {}, eb: [] };
    internals._allocateBuffers();
    node = {
      key: '0-0-0-0',
      state: 'pending',
      pointCount: 4,
      pointDataOffset: 0,
      pointDataLength: 16,
    };
  });

  afterEach(() => {
    loader.destroy();
    vi.restoreAllMocks();
  });

  it('downloads the node again and decodes it on the main thread', async () => {
    vi.mocked(decodeLaz)
      .mockRejectedValueOnce(new WorkerLostError('crashed'))
      .mockResolvedValueOnce(decoded);

    await internals._loadNode(node);

    expect(node.state).toBe('loaded');
    expect(Copc.loadCompressedPointDataBuffer).toHaveBeenCalledTimes(2);
    expect(vi.mocked(decodeLaz).mock.lastCall![1]).toBe(false);
    expect(loader.getLoadedPointCount()).toBe(4);
  });

  it('fails the node when the second attempt fails too', async () => {
    vi.mocked(decodeLaz).mockRejectedValue(new WorkerLostError('crashed'));

    await internals._loadNode(node);

    expect(node.state).toBe('error');
    expect(decodeLaz).toHaveBeenCalledTimes(2);
  });

  it("doesn't retry data that can't be decoded", async () => {
    vi.mocked(decodeLaz).mockRejectedValue(new Error('corrupt'));

    await internals._loadNode(node);

    expect(node.state).toBe('error');
    expect(decodeLaz).toHaveBeenCalledTimes(1);
  });
});
