import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EptStreamingLoader } from '../src/index';
import type { PointBuffers } from '../src/lib/loaders/lazDecode';
import { decodeLaz } from '../src/lib/loaders/lazDecodePool';

vi.mock('../src/lib/loaders/lazDecodePool', () => ({ decodeLaz: vi.fn() }));

function nodeAt(key: string, pointCount = 4) {
  return {
    key,
    keyArray: key.split('-').map(Number),
    state: 'pending',
    pointCount,
    boundsWgs84: { minX: 0.2, minY: 0.2, minZ: 0, maxX: 0.7, maxY: 0.8, maxZ: 1 },
    retryCount: undefined as number | undefined,
  };
}

type TestNode = ReturnType<typeof nodeAt>;
type LoaderInternals = {
  _metadata: unknown;
  _nodeCache: Map<string, TestNode>;
  _allocateBuffers: () => void;
};

function decodedPoints(count: number): PointBuffers {
  return {
    positions: new Float32Array(count * 3),
    intensities: new Float32Array(count),
    classifications: new Uint8Array(count).fill(2),
    colors: null,
    extraAttributes: {},
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe('EptStreamingLoader LAZ node decoding', () => {
  /** Finishes each decode started, in order. */
  let finishDecodes: ((decoded: PointBuffers) => void)[];
  let fetchMock: ReturnType<typeof vi.fn>;
  let loader: EptStreamingLoader;

  function setup(pointBudget: number, maxConcurrentRequests: number, nodes: TestNode[]) {
    loader = new EptStreamingLoader('https://example.com/ept.json', {
      pointBudget,
      maxConcurrentRequests,
    });
    const internals = loader as unknown as LoaderInternals;
    internals._metadata = { dataType: 'laszip', schema: [] };
    internals._allocateBuffers();
    for (const node of nodes) {
      internals._nodeCache.set(node.key, node);
      loader.queueNode(node as unknown as Parameters<typeof loader.queueNode>[0]);
    }
  }

  beforeEach(() => {
    finishDecodes = [];
    vi.mocked(decodeLaz)
      .mockReset()
      .mockImplementation(() => new Promise((resolve) => finishDecodes.push(resolve)));
    fetchMock = vi.fn(async () => new Response(new Uint8Array(8)));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    loader.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('downloads the next nodes during a decode, without building up a backlog', async () => {
    const nodes = Array.from({ length: 10 }, (_, i) => nodeAt(`4-${i}-0-0`));
    setup(1000, 2, nodes);

    await loader.loadQueuedNodes();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(decodeLaz).toHaveBeenCalledTimes(4);

    finishDecodes[0](decodedPoints(4));
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('loads every queued node', async () => {
    const nodes = Array.from({ length: 10 }, (_, i) => nodeAt(`4-${i}-0-0`));
    vi.mocked(decodeLaz).mockImplementation(async () => decodedPoints(4));
    setup(1000, 2, nodes);

    await loader.loadQueuedNodes();
    await vi.waitFor(() => expect(nodes.every((node) => node.state === 'loaded')).toBe(true));
    expect(loader.getLoadedPointCount()).toBe(40);
    expect(loader.isLoading()).toBe(false);
  });

  it('loads the next nodes after a failed decode', async () => {
    const nodes = [nodeAt('1-0-0-0'), nodeAt('1-1-0-0')];
    vi.mocked(decodeLaz)
      .mockRejectedValueOnce(new Error('corrupt'))
      .mockResolvedValueOnce(decodedPoints(4));
    setup(1000, 1, nodes);

    await loader.loadQueuedNodes();
    await vi.waitFor(() => expect(nodes[1].state).toBe('loaded'));
    expect(nodes[0].retryCount).toBe(1);
  });

  it('waits for nodes in flight before shrinking the point budget beneath them', async () => {
    const node = nodeAt('0-0-0-0', 20);
    setup(100, 1, [node]);
    await loader.loadQueuedNodes();
    await settle();

    expect(loader.setPointBudget(10)).toBe(false);

    finishDecodes[0](decodedPoints(20));
    await settle();
    expect(node.state).toBe('loaded');
    expect(loader.setPointBudget(10)).toBe(true);
  });

  it('keeps the points that fit of a node with more than the hierarchy lists', async () => {
    const node = nodeAt('0-0-0-0', 4);
    setup(10, 1, [node]);
    await loader.loadQueuedNodes();
    await settle();

    finishDecodes[0](decodedPoints(15));
    await settle();
    expect(node.state).toBe('loaded');
    expect(node.pointCount).toBe(10);
    expect(loader.getLoadedPointCount()).toBe(10);
  });

  it('puts back a node that no longer fits, counted at its real size', async () => {
    const nodes = [nodeAt('1-0-0-0', 5), nodeAt('1-1-0-0', 5)];
    setup(10, 2, nodes);
    const onBudgetReached = vi.fn();
    loader.on('budgetreached', onBudgetReached);
    await loader.loadQueuedNodes();
    await settle();

    finishDecodes[0](decodedPoints(8));
    await settle();
    finishDecodes[1](decodedPoints(6));
    await settle();

    expect(nodes.map((node) => node.state)).toEqual(['loaded', 'pending']);
    expect(nodes[1].pointCount).toBe(6);
    expect(nodes[1].retryCount).toBeUndefined();
    expect(loader.getLoadedPointCount()).toBe(8);
    expect(onBudgetReached).toHaveBeenCalledTimes(1);
  });

  it('loads a node larger than the point budget once the buffers are empty', async () => {
    const nodes = [nodeAt('1-0-0-0'), nodeAt('1-1-0-0')];
    setup(10, 2, nodes);
    await loader.loadQueuedNodes();
    await settle();
    finishDecodes[0](decodedPoints(4));
    await settle();
    finishDecodes[1](decodedPoints(15));
    await settle();
    expect(nodes[1].state).toBe('pending');

    loader.resetLoadedData();
    loader.queueNode(nodes[1] as unknown as Parameters<typeof loader.queueNode>[0]);
    await loader.loadQueuedNodes();
    await settle();
    finishDecodes[2]?.(decodedPoints(15));
    await settle();
    expect(nodes[1].state).toBe('loaded');
    expect(loader.getLoadedPointCount()).toBe(10);
  });

  it('marks points loaded before an extra attribute was detected as having no data', async () => {
    const nodes = [nodeAt('1-0-0-0', 2), nodeAt('1-1-0-0', 2)];
    vi.mocked(decodeLaz)
      .mockResolvedValueOnce(decodedPoints(2))
      .mockResolvedValueOnce({
        ...decodedPoints(2),
        extraAttributes: { Height: new Float32Array(2).fill(7) },
      });
    setup(100, 1, nodes);

    await loader.loadQueuedNodes();
    await vi.waitFor(() => expect(nodes[1].state).toBe('loaded'));

    const { extraAttributes } = loader.getLoadedPointCloudData();
    expect(Array.from(extraAttributes!.Height)).toEqual([NaN, NaN, 7, 7]);
  });

  it('detects extra attributes from the first node that has any', async () => {
    const nodes = [nodeAt('1-0-0-0'), nodeAt('1-1-0-0')];
    vi.mocked(decodeLaz)
      .mockResolvedValueOnce(decodedPoints(4))
      .mockResolvedValueOnce({
        ...decodedPoints(4),
        extraAttributes: { UserData: new Uint8Array(4).fill(7) },
      });
    setup(100, 1, nodes);

    await loader.loadQueuedNodes();
    await vi.waitFor(() => expect(nodes[1].state).toBe('loaded'));

    const { extraAttributes } = loader.getLoadedPointCloudData();
    expect(Array.from(extraAttributes!.UserData)).toEqual([0, 0, 0, 0, 7, 7, 7, 7]);
  });
});
