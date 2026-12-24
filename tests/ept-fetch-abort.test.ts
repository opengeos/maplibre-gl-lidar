import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EptStreamingLoader } from '../src/index';
import type { ViewportInfo } from '../src/lib/loaders/streaming-types';

type TestNode = Record<string, unknown> & { state: string };
type LoaderInternals = {
  _loadNode: (node: TestNode) => Promise<void>;
  _activeRequests: number;
  _totalLoadedPoints: number;
};

const viewport: ViewportInfo = {
  bounds: [0, 0, 1, 1],
  center: [0.5, 0.5],
  zoom: 15,
  pitch: 0,
  targetDepth: 1,
};

function nodeAt(key: string, minX: number): TestNode {
  return {
    key,
    keyArray: key.split('-').map(Number),
    state: 'pending',
    pointCount: 4,
    boundsWgs84: { minX, minY: 0.2, minZ: 0, maxX: minX + 0.5, maxY: 0.8, maxZ: 1 },
  };
}

describe('EptStreamingLoader node downloads', () => {
  let signals: Map<string, AbortSignal>;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    signals = new Map();
    // Downloads that only ever end by being aborted
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init: { signal: AbortSignal }) => {
        signals.set(url.match(/ept-data\/(.*)\.\w+$/)![1], init.signal);
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason));
        });
      })
    );
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('abandons only those the viewport has left, without counting a failure', async () => {
    const loader = new EptStreamingLoader('https://example.com/ept.json');
    const internals = loader as unknown as LoaderInternals;
    const inView = nodeAt('1-0-0-0', 0.2);
    const outOfView = nodeAt('1-1-0-0', 5);
    void internals._loadNode(inView);
    const abandoned = internals._loadNode(outOfView);

    loader.pruneQueueForViewport(viewport);
    await abandoned;

    expect(signals.get('1-0-0-0')!.aborted).toBe(false);
    expect(inView.state).toBe('loading');
    expect(signals.get('1-1-0-0')!.aborted).toBe(true);
    expect(outOfView.state).toBe('pending');
    expect(outOfView.retryCount).toBeUndefined();
    expect(internals._activeRequests).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives back the buffer space of abandoned nodes', async () => {
    const loader = new EptStreamingLoader('https://example.com/ept.json');
    const internals = loader as unknown as LoaderInternals;
    const pending = [nodeAt('1-0-0-0', 5), nodeAt('1-1-0-0', 6)].map((node) =>
      internals._loadNode(node)
    );

    loader.pruneQueueForViewport(viewport);
    await Promise.all(pending);

    expect(internals._activeRequests).toBe(0);
    expect(internals._totalLoadedPoints).toBe(0);
  });

  it('aborts every download on destroy()', async () => {
    const loader = new EptStreamingLoader('https://example.com/ept.json');
    const pending = (loader as unknown as LoaderInternals)._loadNode(nodeAt('1-0-0-0', 0.2));

    loader.destroy();
    await pending;

    expect(signals.get('1-0-0-0')!.aborted).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });
});
