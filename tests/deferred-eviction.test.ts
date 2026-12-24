import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LidarControl } from '../src/index';
import type { ViewportInfo } from '../src/lib/loaders/streaming-types';

const viewport: ViewportInfo = {
  bounds: [0, 0, 1, 1],
  center: [0.5, 0.5],
  zoom: 15,
  pitch: 0,
  targetDepth: 1,
};

/** A loader with one node to load, whose requests in flight block eviction while `busy`. */
function fakeLoader() {
  const loader = {
    busy: true,
    pruneQueueForViewport: vi.fn(),
    evictLoadedNodesOutsideViewport: vi.fn(() => !loader.busy),
    selectNodesForViewport: vi.fn(async () => [{ key: '0-0-0-0' }]),
    getLoadedPointCount: () => 100,
    getPointBudget: () => 100,
    getViewportCoverageRatio: () => 0,
    hasPendingSubtrees: () => false,
    hasPinnedRegion: () => false,
    resetLoadedData: vi.fn(() => true),
    queueNode: vi.fn(),
    loadQueuedNodes: vi.fn(async () => {}),
  };
  return loader;
}

type Handler = (viewport: ViewportInfo, id: string) => Promise<void>;

describe.each([
  ['COPC', '_streamingLoaders', '_handleViewportChangeForStreaming'],
  ['EPT', '_eptStreamingLoaders', '_handleViewportChangeForEptStreaming'],
])('%s viewport changes while requests are in flight', (_format, loadersKey, handlerKey) => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup() {
    const internals = new LidarControl() as unknown as Record<string, unknown>;
    const loaders = internals[loadersKey] as Map<string, unknown>;
    const loader = fakeLoader();
    loaders.set('a', loader);
    const handle = (internals[handlerKey] as Handler).bind(internals);
    return { loaders, loader, handle };
  }

  it('selects nodes without waiting, and never resets', async () => {
    const { loader, handle } = setup();

    await handle(viewport, 'a');

    expect(loader.queueNode).toHaveBeenCalledTimes(1);
    expect(loader.loadQueuedNodes).toHaveBeenCalledTimes(1);
    expect(loader.resetLoadedData).not.toHaveBeenCalled();
  });

  it('evicts and runs again once the requests finish', async () => {
    const { loader, handle } = setup();
    await handle(viewport, 'a');

    await vi.advanceTimersByTimeAsync(1000);
    expect(loader.selectNodesForViewport).toHaveBeenCalledTimes(1);

    loader.busy = false;
    await vi.advanceTimersByTimeAsync(200);
    expect(loader.selectNodesForViewport.mock.calls.length).toBeGreaterThan(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('runs again even if the eviction throws, e.g. from an event listener', async () => {
    const { loader, handle } = setup();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await handle(viewport, 'a');

    loader.busy = false;
    loader.evictLoadedNodesOutsideViewport.mockImplementationOnce(() => {
      throw new Error('listener failed');
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(loader.selectNodesForViewport.mock.calls.length).toBeGreaterThan(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops waiting for an older viewport or an unloaded dataset', async () => {
    const { loaders, loader, handle } = setup();
    await handle(viewport, 'a');
    const newer = { ...viewport, zoom: 16 };
    await handle(newer, 'a');

    loader.evictLoadedNodesOutsideViewport.mockClear();
    await vi.advanceTimersByTimeAsync(400);
    expect(loader.evictLoadedNodesOutsideViewport).toHaveBeenCalled();
    for (const [evicted] of loader.evictLoadedNodesOutsideViewport.mock.calls as unknown[][]) {
      expect(evicted).toBe(newer);
    }

    loaders.delete('a');
    await vi.advanceTimersByTimeAsync(400);
    expect(vi.getTimerCount()).toBe(0);
  });
});
