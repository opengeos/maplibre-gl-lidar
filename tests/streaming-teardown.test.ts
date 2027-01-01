import { afterEach, describe, expect, it, vi } from 'vitest';
import { Copc } from 'copc';
import { CopcStreamingLoader, EptStreamingLoader, LidarControl } from '../src/index';
import { decodeLaz } from '../src/lib/loaders/lazDecodePool';

vi.mock('../src/lib/loaders/lazDecodePool', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/loaders/lazDecodePool')>()),
  decodeLaz: vi.fn(),
}));

type ControlInternals = { _map?: unknown };
type LoaderInternals = {
  _performLayerUpdate: () => void;
  _loadNode: (node: Record<string, unknown>) => Promise<void>;
  _pointBuffers: () => unknown;
  _source: unknown;
  _copc: unknown;
};

const initResult = {
  bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 },
  totalPoints: 10,
  hasRGB: false,
  spacing: 1,
};

/**
 * A control that is "on a map" until its loader's initialize() runs, which
 * removes it, like a host unmounting while the first request is in flight.
 */
function removeDuringInitialize(
  loader: typeof CopcStreamingLoader | typeof EptStreamingLoader
) {
  const control = new LidarControl();
  const internals = control as unknown as ControlInternals;
  internals._map = {};
  vi.spyOn(loader.prototype, 'initialize').mockImplementation(async () => {
    internals._map = undefined;
    return initResult as Awaited<ReturnType<CopcStreamingLoader['initialize']>>;
  });
  const destroy = vi.spyOn(loader.prototype, 'destroy');
  const loadError = vi.fn();
  control.on('loaderror', loadError);
  return { control, destroy, loadError };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('streaming load after the control is removed', () => {
  it('aborts a COPC load without reporting a load error', async () => {
    const { control, destroy, loadError } =
      removeDuringInitialize(CopcStreamingLoader);

    await expect(
      control.loadPointCloudStreaming('https://example.com/a.copc.laz')
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(destroy).toHaveBeenCalled();
    expect(loadError).not.toHaveBeenCalled();
    expect(control.getState().error).toBeNull();
  });

  it('aborts an EPT load without reporting a load error', async () => {
    const { control, destroy, loadError } =
      removeDuringInitialize(EptStreamingLoader);

    await expect(
      control.loadPointCloudEptStreaming('https://example.com/ept.json')
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(destroy).toHaveBeenCalled();
    expect(loadError).not.toHaveBeenCalled();
    expect(control.getState().error).toBeNull();
  });
});

describe.each([
  ['CopcStreamingLoader', () => new CopcStreamingLoader('https://example.com/a.copc.laz')],
  ['EptStreamingLoader', () => new EptStreamingLoader('https://example.com/ept.json')],
])('%s.destroy()', (_name, create) => {
  it('drops the points-loaded callback so a late fetch is a no-op', () => {
    const loader = create();
    const onPointsLoaded = vi.fn();
    loader.setOnPointsLoaded(onPointsLoaded);

    loader.destroy();
    (loader as unknown as LoaderInternals)._performLayerUpdate();

    expect(onPointsLoaded).not.toHaveBeenCalled();
  });
});

describe('streaming load abort while the control stays mounted', () => {
  it('reports a COPC fetch abort as a load failure', async () => {
    const control = new LidarControl();
    (control as unknown as ControlInternals)._map = {};
    const abort = new Error('The user aborted a request.');
    abort.name = 'AbortError';
    vi.spyOn(CopcStreamingLoader.prototype, 'initialize').mockRejectedValue(abort);
    const loadError = vi.fn();
    control.on('loaderror', loadError);

    await expect(
      control.loadPointCloudStreaming(new ArrayBuffer(8))
    ).rejects.toBe(abort);

    expect(loadError).toHaveBeenCalledTimes(1);
    expect(control.getState().loading).toBe(false);
    expect(control.getState().error).toContain('aborted');
  });
  it('reports an EPT fetch abort as a load failure', async () => {
    const control = new LidarControl();
    (control as unknown as ControlInternals)._map = {};
    const abort = new Error('The user aborted a request.');
    abort.name = 'AbortError';
    vi.spyOn(EptStreamingLoader.prototype, 'initialize').mockRejectedValue(abort);
    const loadError = vi.fn();
    control.on('loaderror', loadError);

    await expect(
      control.loadPointCloudEptStreaming('https://example.com/ept.json')
    ).rejects.toBe(abort);

    expect(loadError).toHaveBeenCalledTimes(1);
    expect(control.getState().loading).toBe(false);
    expect(control.getState().error).toContain('aborted');
  });
});

describe('CopcStreamingLoader node load finishing after destroy()', () => {
  /** A loader with one node load in flight, plus a deferred promise for each await in it. */
  function loadInFlight() {
    const loader = new CopcStreamingLoader('https://example.com/a.copc.laz');
    const internals = loader as unknown as LoaderInternals;
    internals._source = 'https://example.com/a.copc.laz';
    internals._copc = { header: {}, eb: [] };
    let resolveFetch: (bytes: Uint8Array) => void = () => {};
    vi.spyOn(Copc, 'loadCompressedPointDataBuffer').mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      })
    );
    let resolveDecode: (decoded: unknown) => void = () => {};
    vi.mocked(decodeLaz)
      .mockClear()
      .mockReturnValue(
        new Promise((resolve) => {
          resolveDecode = resolve;
        }) as ReturnType<typeof decodeLaz>
      );
    const write = vi.spyOn(internals, '_pointBuffers');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const node = {
      key: '0-0-0-0',
      state: 'pending',
      pointCount: 4,
      pointDataOffset: 0,
      pointDataLength: 16,
    };
    const pending = internals._loadNode(node);
    return { loader, node, pending, resolveFetch, resolveDecode, write, warn };
  }

  it('does not decode once destroyed during the fetch', async () => {
    const { loader, node, pending, resolveFetch, write, warn } = loadInFlight();
    loader.destroy();
    resolveFetch(new Uint8Array(16));
    await pending;

    expect(decodeLaz).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(node.state).not.toBe('loaded');
  });

  it('does not write into released buffers once destroyed during the decode', async () => {
    const { loader, node, pending, resolveFetch, resolveDecode, write, warn } = loadInFlight();
    resolveFetch(new Uint8Array(16));
    await vi.waitFor(() => expect(decodeLaz).toHaveBeenCalled());
    loader.destroy();
    resolveDecode({ extraAttributes: {} });
    await pending;

    expect(write).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(node.state).not.toBe('loaded');
  });
});

describe('CopcStreamingLoader.loadRegion interrupted by destroy()', () => {
  it('rejects instead of reporting the region as loaded', async () => {
    const loader = new CopcStreamingLoader('https://example.com/a.copc.laz');
    const internals = loader as unknown as Record<string, unknown>;
    internals._isInitialized = true;
    internals._loadedHierarchyKeys = new Set(['0-0-0-0']);
    (internals._options as { pointBudget: number }).pointBudget = 10;
    internals._positions = new Float32Array(30);
    internals._intensities = new Float32Array(10);
    internals._classifications = new Uint8Array(10);
    (internals._nodeCache as Map<string, unknown>).set('0-0-0-0', {
      key: '0-0-0-0',
      keyArray: [0, 0, 0, 0],
      state: 'pending',
      pointCount: 4,
      boundsWgs84: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
    });
    (internals._nodeCache as Map<string, unknown>).set('1-0-0-0', {
      key: '1-0-0-0',
      keyArray: [1, 0, 0, 0],
      state: 'pending',
      pointCount: 4,
      boundsWgs84: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
    });
    (internals._options as { maxConcurrentRequests: number }).maxConcurrentRequests = 1;
    const loadNode = vi.fn(async () => {
      loader.destroy();
    });
    internals._loadNode = loadNode;

    await expect(
      loader.loadRegion([0, 0, 1, 1])
    ).rejects.toMatchObject({ name: 'AbortError' });
    // The worker stops taking nodes once destroy() has run.
    expect(loadNode).toHaveBeenCalledTimes(1);
  });
});
