import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CopcStreamingLoader,
  EptStreamingLoader,
  LidarControl,
  PointCloudManager,
  isStreamedPointCloudUrl,
  isVpcUrl,
  type PointCloudData,
  type PointCloudInfo,
  type VpcTile,
} from '../src/index';
import type { DeckOverlay } from '../src/lib/core/DeckOverlay';
import { TileSet, type TileHandle, type TileSetView } from '../src/lib/layers/TileSet';

vi.mock('@deck.gl/maplibre', () => ({ MapLibreOverlay: class {} }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Tile `i` spans longitude i..i+1 at the equator. */
function tiles(count: number): VpcTile[] {
  return Array.from({ length: count }, (_, i) => ({
    url: `https://example.com/${i}.copc.laz`,
    type: 'copc',
    bbox: [i, 0, i + 1, 1],
  }));
}

/** A view over longitudes `west..east`. */
function view(west: number, east: number, zoom = 15): TileSetView {
  return { bounds: [west, 0, east, 1], center: [(west + east) / 2, 0.5], zoom };
}

interface FakeHandle extends TileHandle {
  index: number;
  budget: number;
  closed: boolean;
  streamed: number;
}

function setup(options: { count?: number; maxOpenTiles?: number } = {}) {
  const opened: FakeHandle[] = [];
  const pending: { index: number; resolve: () => void; reject: (e: Error) => void }[] = [];
  const onFirstTiles = vi.fn();
  const onTileError = vi.fn();
  let openIndices = new Set<number>();

  const set = new TileSet(
    tiles(options.count ?? 10),
    { pointBudget: 1000, maxOpenTiles: options.maxOpenTiles ?? 4, minDetailZoom: 12 },
    {
      open: (_tile, index, budget) =>
        new Promise<TileHandle>((resolve, reject) => {
          const handle: FakeHandle = {
            index,
            budget,
            closed: false,
            streamed: 0,
            minZ: 100 + index,
            stream: () => handle.streamed++,
            setPointBudget: (next) => {
              handle.budget = next;
              return true;
            },
            setPaused: () => {},
            isLoading: () => false,
            close: () => (handle.closed = true),
          };
          opened.push(handle);
          pending.push({ index, resolve: () => resolve(handle), reject });
        }),
      onFirstTiles,
      onChange: (indices) => (openIndices = indices),
      onTileError,
    }
  );

  const settle = async () => {
    for (const request of pending.splice(0)) request.resolve();
    await new Promise((r) => setTimeout(r, 0));
  };
  const live = () => opened.filter((handle) => !handle.closed);
  return {
    set,
    opened,
    pending,
    settle,
    live,
    onFirstTiles,
    onTileError,
    openIndices: () => openIndices,
  };
}

describe('TileSet', () => {
  it('opens nothing below the detail zoom', () => {
    const { set, opened } = setup();
    set.update(view(0, 3, 11.9));
    expect(opened).toHaveLength(0);
  });

  it('opens the nearest tiles in view, up to the limit, and splits the budget', async () => {
    const { set, live, settle, openIndices } = setup({ maxOpenTiles: 2 });
    set.update(view(3.2, 4.8));
    await settle();

    expect(live().map((handle) => handle.index).sort()).toEqual([3, 4]);
    expect(live().map((handle) => handle.budget)).toEqual([500, 500]);
    expect([...openIndices()].sort()).toEqual([3, 4]);
  });

  it('gives one elevation offset from the whole first batch before streaming', async () => {
    const { set, pending, live, onFirstTiles } = setup({ maxOpenTiles: 2 });
    set.update(view(3.2, 4.8));
    const [first, second] = pending.splice(0);
    first.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(onFirstTiles).not.toHaveBeenCalled();
    expect(live().every((handle) => handle.streamed === 0)).toBe(true);

    second.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(onFirstTiles).toHaveBeenCalledExactlyOnceWith(103);
    expect(live().every((handle) => handle.streamed === 1)).toBe(true);
  });

  it('closes tiles that leave the view and gives their share to the rest', async () => {
    const { set, live, settle, opened } = setup();
    set.update(view(0.5, 2.5));
    await settle();
    expect(live().length).toBeGreaterThan(1);

    set.update(view(8.4, 8.6));
    await settle();

    expect(live().map((handle) => handle.index)).toEqual([8]);
    expect(live()[0].budget).toBe(1000);
    expect(opened.filter((handle) => handle.index < 3).every((handle) => handle.closed)).toBe(true);
  });

  it('closes every tile when zoomed out', async () => {
    const { set, live, settle, openIndices } = setup();
    set.update(view(0.5, 2.5));
    await settle();
    set.update(view(0.5, 2.5, 8));

    expect(live()).toHaveLength(0);
    expect(openIndices().size).toBe(0);
  });

  it('closes a header that arrives after its tile left the view', async () => {
    const { set, opened, settle } = setup({ maxOpenTiles: 1 });
    set.update(view(0.4, 0.6));
    set.update(view(8.4, 8.6));
    await settle();

    expect(opened.map((handle) => [handle.index, handle.closed])).toEqual([
      [0, true],
      [8, false],
    ]);
  });

  it('closes headers that arrive after destroy()', async () => {
    const { set, opened, settle, onFirstTiles } = setup();
    set.update(view(0.5, 2.5));
    set.destroy();
    await settle();

    expect(opened.every((handle) => handle.closed)).toBe(true);
    expect(onFirstTiles).not.toHaveBeenCalled();
  });

  it('skips a tile that fails and gives its place to the next one', async () => {
    const { set, pending, live, settle, onTileError } = setup({ maxOpenTiles: 1 });
    set.update(view(2.1, 2.9));
    expect(pending[0].index).toBe(2);
    pending.splice(0)[0].reject(new Error('no such file'));
    await new Promise((r) => setTimeout(r, 0));
    await settle();

    expect(onTileError).toHaveBeenCalledTimes(1);
    expect(live().filter((handle) => handle.streamed > 0)).toHaveLength(1);
    expect(live().some((handle) => handle.index === 2 && handle.streamed > 0)).toBe(false);
  });

  it('ignores the failure of a request the view has moved on from', async () => {
    const { set, pending, settle, live, onTileError } = setup({ maxOpenTiles: 1 });
    set.update(view(0.4, 0.6));
    set.update(view(8.4, 8.6));
    set.update(view(0.4, 0.6));
    const stale = pending.splice(0, 1)[0];
    stale.reject(new Error('timed out'));
    await settle();

    expect(onTileError).not.toHaveBeenCalled();
    expect(live().filter((handle) => handle.streamed > 0).map((handle) => handle.index)).toEqual([0]);
  });

  it('meets a view that is unwrapped past the antimeridian', async () => {
    const opened: number[] = [];
    const set = new TileSet(
      [{ url: 'https://example.com/a.copc.laz', type: 'copc', bbox: [-179.9, 0, -179.8, 1] }],
      { pointBudget: 10, maxOpenTiles: 1, minDetailZoom: 12 },
      {
        open: (_tile, index) => {
          opened.push(index);
          return new Promise<TileHandle>(() => {});
        },
        onFirstTiles: () => {},
        onChange: () => {},
        onTileError: () => {},
      }
    );
    set.update({ bounds: [179.8, 0, 180.3, 1], center: [180.05, 0.5], zoom: 15 });

    expect(opened).toEqual([0]);
  });
});

/** A cloud of points at elevations `zs`. */
function cloud(zs: number[]): PointCloudData {
  const positions = new Float32Array(zs.length * 3);
  zs.forEach((z, i) => (positions[i * 3 + 2] = z));
  return {
    positions,
    coordinateOrigin: [0, 0, 0],
    pointCount: zs.length,
    bounds: { minX: 0, minY: 0, minZ: Math.min(...zs), maxX: 0, maxY: 0, maxZ: Math.max(...zs) },
    hasRGB: false,
    hasIntensity: false,
    hasClassification: false,
  };
}

interface FakeLayer {
  props: {
    opacity: number;
    data: { attributes: { getColor: { value: Uint8Array } } };
  };
}

describe('PointCloudManager groups', () => {
  function setupManager() {
    const layers = new Map<string, FakeLayer>();
    const manager = new PointCloudManager({
      addLayer: (id: string, layer: FakeLayer) => layers.set(id, layer),
      removeLayer: (id: string) => layers.delete(id),
    } as unknown as DeckOverlay);
    manager.addGroup('set');
    const layer = (id: string) => layers.get(`pointcloud-${id}-chunk0`);
    const color = (id: string, i: number) => [
      ...layer(id)!.props.data.attributes.getColor.value.slice(i * 4, i * 4 + 3),
    ];
    return { manager, layers, layer, color };
  }

  it('colors an elevation the same in every member', () => {
    const { manager, color } = setupManager();
    manager.updateGroupMember('set', 'a', cloud([0, 10, 20]));
    manager.updateGroupMember('set', 'b', cloud([20, 30, 40]));

    expect(color('a', 2)).toEqual(color('b', 0));
    expect(color('a', 0)).not.toEqual(color('b', 0));
  });

  it('leaves space reserved for unloaded nodes out of the shared range', () => {
    const { manager } = setupManager();
    manager.updateGroupMember('set', 'a', {
      ...cloud([0, 0, 100, 200]),
      nodeRanges: [{ key: '0-0-0-0', start: 2, count: 2 }],
    });

    expect(manager.getLastComputedBounds()!.min).toBeGreaterThan(90);
  });

  it('recolors the rest when a member is removed', () => {
    const { manager, color } = setupManager();
    manager.updateGroupMember('set', 'a', cloud([0, 10, 20]));
    const alone = color('a', 2);
    manager.updateGroupMember('set', 'b', cloud([100, 200, 300]));
    expect(color('a', 2)).not.toEqual(alone);

    expect(manager.removePointCloud('b')).toBe(true);

    expect(color('a', 2)).toEqual(alone);
  });

  it('reports a removal that only changes the selected color bounds', () => {
    const { manager } = setupManager();
    manager.updateGroupMember('set', 'a', cloud([0, 10, 20]));
    manager.addPointCloud('lone', cloud([100, 200]));
    const lone = manager.getLastComputedBounds();
    manager.updateGroupMember('set', 'b', cloud([0, 10, 20]));
    expect(manager.getLastComputedBounds()).not.toEqual(lone);

    expect(manager.removePointCloud('b')).toBe(true);

    expect(manager.getLastComputedBounds()).toEqual(lone);
  });

  it('recolors the rest when the group gains or loses its intensities', () => {
    const { manager, color } = setupManager();
    manager.setColorScheme('intensity');
    const measured = {
      ...cloud([0, 1]),
      intensities: new Float32Array([0, 1]),
      hasIntensity: true,
    };
    manager.updateGroupMember('set', 'a', cloud([0, 0.5]));
    manager.updateGroupMember('set', 'c', cloud([0.5, 1]));
    // Elevation 0.5 in both: shared bounds, so one color.
    expect(color('a', 1)).toEqual(color('c', 0));

    manager.updateGroupMember('set', 'b', measured);
    expect(color('a', 1)).not.toEqual(color('c', 0));

    manager.removePointCloud('b');
    expect(color('a', 1)).toEqual(color('c', 0));
  });

  it('keeps the one absolute endpoint that is set', () => {
    const { manager } = setupManager();
    manager.setColorRange({ mode: 'absolute', absoluteMin: -50 });
    manager.updateGroupMember('set', 'a', cloud([0, 10]));
    manager.updateGroupMember('set', 'b', cloud([20, 30]));

    expect(manager.getLastComputedBounds()).toEqual({ min: -50, max: 30 });
  });

  it('goes by elevation for intensity coloring when there are no intensities', () => {
    const { manager } = setupManager();
    manager.setColorScheme('intensity');
    manager.updateGroupMember('set', 'a', {
      ...cloud([100, 200]),
      intensities: new Float32Array(2),
    });

    expect(manager.getLastComputedBounds()!.min).toBeGreaterThan(90);
  });

  it('acts as one cloud for visibility, opacity and removal', () => {
    const { manager, layers, layer } = setupManager();
    manager.updateGroupMember('set', 'a', cloud([0, 1]));
    manager.setPointCloudOpacity('set', 0.5);
    manager.updateGroupMember('set', 'b', cloud([0, 1]));

    expect(manager.getPointCloudIds()).toEqual(['set']);
    expect(layer('a')!.props.opacity).toBe(0.5);
    expect(layer('b')!.props.opacity).toBe(0.5);

    manager.setPointCloudVisibility('set', false);
    expect(layers.size).toBe(0);
    manager.setPointCloudVisibility('set', true);
    expect(layers.size).toBe(2);

    manager.removePointCloud('set');
    expect(layers.size).toBe(0);
    expect(manager.getPointCloudIds()).toEqual([]);
  });
});

describe('streaming loader point budget', () => {
  it('keeps loaded points when the buffers are resized', () => {
    const loader = new CopcStreamingLoader('https://example.com/a.copc.laz', { pointBudget: 4 });
    const internals = loader as unknown as {
      _positions: Float32Array;
      _intensities: Float32Array;
      _classifications: Uint8Array;
      _totalLoadedPoints: number;
    };
    internals._positions = Float32Array.from({ length: 12 }, (_, i) => i);
    internals._intensities = new Float32Array(4);
    internals._classifications = new Uint8Array([1, 2, 0, 0]);
    internals._totalLoadedPoints = 2;

    expect(loader.setPointBudget(8)).toBe(true);
    expect(loader.getPointBudget()).toBe(8);
    expect(internals._positions).toHaveLength(24);
    expect([...internals._classifications.slice(0, 2)]).toEqual([1, 2]);

    // Too small for the loaded points: they are dropped.
    expect(loader.setPointBudget(1)).toBe(true);
    expect(internals._totalLoadedPoints).toBe(0);
    expect(internals._positions).toHaveLength(3);
  });
});

describe('EPT URLs with a query', () => {
  it('puts the query on the files, not in the path', async () => {
    const fetch = vi.fn(async (_url: string) => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    for (const url of ['https://example.com/d/ept.json?sig=a/b', 'https://example.com/d/ept.json']) {
      await expect(new EptStreamingLoader(url).initialize()).rejects.toThrow('404');
    }
    vi.unstubAllGlobals();

    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://example.com/d/ept.json?sig=a/b',
      'https://example.com/d/ept.json',
    ]);
  });
});

describe('LidarControl tile sets', () => {
  const BBOX = [-84.54, 38.06, -84.53, 38.07];
  const LIST = [
    { href: 'https://example.com/a.copc.laz', bbox: BBOX },
    { href: 'https://example.com/b.copc.laz', bbox: [-84.53, 38.06, -84.52, 38.07] },
  ];

  /** A control on a map that sits over the tiles at `zoom`. */
  function setupControl(zoom: number) {
    const control = new LidarControl({ autoZoom: false });
    const layers = new Map<string, { props: { data: unknown[] } }>();
    const overlay = {
      addLayer: (id: string, layer: { props: { data: unknown[] } }) => layers.set(id, layer),
      removeLayer: (id: string) => layers.delete(id),
      destroy: () => {},
    };
    const internals = control as unknown as Record<string, unknown>;
    internals._map = {
      on: () => {},
      off: () => {},
      getZoom: () => zoom,
      getPitch: () => 0,
      getCenter: () => ({ lng: -84.53, lat: 38.065 }),
      getBounds: () => ({
        getWest: () => -84.54,
        getSouth: () => 38.06,
        getEast: () => -84.52,
        getNorth: () => 38.07,
      }),
    };
    internals._deckOverlay = overlay;
    internals._pointCloudManager = new PointCloudManager(overlay as unknown as DeckOverlay);

    const initialize = vi
      .spyOn(CopcStreamingLoader.prototype, 'initialize')
      .mockImplementation(async () => ({
        bounds: { minX: 0, minY: 0, minZ: 250, maxX: 1, maxY: 1, maxZ: 300 },
        totalPoints: 10,
        hasRGB: false,
        spacing: 1,
      }));
    vi.spyOn(CopcStreamingLoader.prototype, 'selectNodesForViewport').mockResolvedValue([]);
    vi.spyOn(CopcStreamingLoader.prototype, 'getViewportCoverageRatio').mockReturnValue(1);
    const destroy = vi.spyOn(CopcStreamingLoader.prototype, 'destroy');
    const footprints = () => [...layers.entries()].find(([id]) => id.startsWith('tileset-'))?.[1];
    return { control, initialize, destroy, footprints, layers };
  }

  it('routes VPC URLs and files', () => {
    expect(isVpcUrl('https://example.com/tiles.vpc')).toBe(true);
    expect(isVpcUrl('https://example.com/tiles.VPC?sig=1')).toBe(true);
    expect(isVpcUrl('https://example.com/tiles.vpc.laz')).toBe(false);
    expect(isStreamedPointCloudUrl('https://example.com/tiles.vpc', 'full')).toBe(true);
  });

  it('adds one point cloud and reads no header when zoomed out', async () => {
    const { control, initialize, footprints } = setupControl(8);

    const info = await control.loadPointCloudTileSet(LIST);

    expect(control.getPointClouds()).toEqual([info]);
    expect(info.tileCount).toBe(2);
    expect(initialize).not.toHaveBeenCalled();
    expect(footprints()!.props.data).toHaveLength(2);
  });

  it('opens the tiles in view with one Z offset, and unloads them together', async () => {
    const { control, initialize, destroy, footprints, layers } = setupControl(15);

    const info = await control.loadPointCloudTileSet(LIST);
    await new Promise((r) => setTimeout(r, 0));

    expect(initialize).toHaveBeenCalledTimes(2);
    expect(control.getState().zOffset).toBe(-250);
    expect(control.getPointClouds()[0].bounds).toMatchObject({ minZ: 250, maxZ: 300 });
    expect(footprints()!.props.data).toHaveLength(0);
    expect(control.isStreaming(info.id)).toBe(true);

    control.unloadPointCloud(info.id);

    expect(destroy).toHaveBeenCalledTimes(2);
    expect(control.getPointClouds()).toEqual([]);
    expect(control.isStreaming()).toBe(false);
    expect(layers.size).toBe(0);
  });

  it('emits statechange when a tile changes the attribute range', async () => {
    const onPoints = vi.spyOn(CopcStreamingLoader.prototype, 'setOnPointsLoaded');
    const { control } = setupControl(15);
    control.setColorScheme({ type: 'gradient', attribute: 'Amplitude' });
    await control.loadPointCloudTileSet(LIST);
    await new Promise((r) => setTimeout(r, 0));
    const emitted = vi.fn();
    control.on('statechange', ({ state }) => emitted(state.attributeDataBounds));

    const data = { ...cloud([0, 1]), extraAttributes: { Amplitude: Float32Array.of(10, 20) } };
    onPoints.mock.calls[0][0](data);
    expect(emitted).toHaveBeenLastCalledWith({ min: 10, max: 20 });

    emitted.mockClear();
    onPoints.mock.calls[0][0](data);
    expect(emitted).not.toHaveBeenCalled();
  });

  it('closes tile sets when all point clouds are unloaded', async () => {
    const { control, destroy, layers } = setupControl(15);
    const info = await control.loadPointCloudTileSet(LIST);
    await new Promise((r) => setTimeout(r, 0));
    const unload = vi.fn();
    control.on('unload', unload);

    control.unloadPointCloud();

    expect(destroy).toHaveBeenCalledTimes(2);
    // Twice, as for a single streamed cloud; never for the tiles themselves.
    expect(unload.mock.calls.map(([event]) => event.pointCloud.id)).toEqual([info.id, info.id]);
    expect(control.getPointClouds()).toEqual([]);
    expect(layers.size).toBe(0);
  });

  it('refreshes the colorbar bounds when a tile set is unloaded', async () => {
    const { control } = setupControl(8);
    const info = await control.loadPointCloudTileSet(LIST);
    const manager = (control as unknown as { _pointCloudManager: PointCloudManager })
      ._pointCloudManager;
    const data = cloud([5, 10]);
    manager.addPointCloud('other', data);
    control.setState({
      pointClouds: [info, { ...info, id: 'other', bounds: data.bounds }],
      computedColorBounds: { min: 250, max: 300 },
    });

    const emitted = vi.fn();
    control.on('statechange', ({ state }) => emitted(state.computedColorBounds));

    control.unloadPointCloud(info.id);

    expect(control.getState().computedColorBounds).toEqual(manager.getLastComputedBounds());
    expect(emitted).toHaveBeenLastCalledWith(manager.getLastComputedBounds());
  });

  it('refreshes the colorbar bounds when a loaded cloud is unloaded', () => {
    const { control } = setupControl(8);
    const manager = (control as unknown as { _pointCloudManager: PointCloudManager })
      ._pointCloudManager;
    manager.addPointCloud('kept', cloud([5, 10]));
    manager.addPointCloud('gone', cloud([100, 200]));
    const info = (id: string) => ({ id, bounds: cloud([0]).bounds }) as PointCloudInfo;
    control.setState({
      pointClouds: [info('kept'), info('gone')],
      computedColorBounds: manager.getLastComputedBounds(),
    });

    const emitted = vi.fn();
    control.on('statechange', ({ state }) => emitted(state.computedColorBounds));

    control.unloadPointCloud('gone');
    expect(control.getState().computedColorBounds).toEqual(manager.getLastComputedBounds());
    expect(emitted).toHaveBeenLastCalledWith(manager.getLastComputedBounds());

    control.unloadPointCloud();
    expect(control.getState().computedColorBounds).toBeUndefined();
    expect(emitted).toHaveBeenLastCalledWith(undefined);
  });

  it('keeps the newer loader when a stale header arrives for the same tile', async () => {
    const { control, initialize } = setupControl(15);
    const resolvers: (() => void)[] = [];
    const header = await initialize.getMockImplementation()!();
    initialize.mockImplementation(
      () => new Promise((resolve) => resolvers.push(() => resolve(header)))
    );
    const info = await control.loadPointCloudTileSet(LIST.slice(0, 1));
    const internals = control as unknown as {
      _tileSets: Map<string, { tileSet: TileSet }>;
      _streamingLoaders: Map<string, CopcStreamingLoader>;
    };
    const { tileSet } = internals._tileSets.get(info.id)!;
    const over: TileSetView = {
      bounds: [-84.54, 38.06, -84.53, 38.07],
      center: [-84.535, 38.065],
      zoom: 15,
    };

    tileSet.update({ ...over, zoom: 8 });
    tileSet.update(over);
    expect(resolvers).toHaveLength(2);
    resolvers[1]();
    await new Promise((r) => setTimeout(r, 0));
    resolvers[0]();
    await new Promise((r) => setTimeout(r, 0));

    expect(internals._streamingLoaders.size).toBe(1);
  });

  it('invalidates the tiles viewport requests on pause', async () => {
    const { control } = setupControl(15);
    const info = await control.loadPointCloudTileSet(LIST);
    await new Promise((r) => setTimeout(r, 0));
    const ids = (control as unknown as { _copcViewportRequestIds: Map<string, number> })
      ._copcViewportRequestIds;
    const before = [...ids.values()];

    control.pauseStreaming(info.id);

    expect([...ids.values()]).toEqual(before.map((value) => value + 1));
  });

  it('keeps the unwrapped east edge of a set across the antimeridian', async () => {
    const { control } = setupControl(8);
    const fitBounds = vi.fn();
    (control as unknown as { _map: { fitBounds: unknown } })._map.fitBounds = fitBounds;

    const info = await control.loadPointCloudTileSet([
      { href: 'https://example.com/a.copc.laz', bbox: [179.9, 0, -179.9, 1] },
    ]);
    control.flyToPointCloud(info.id);

    expect(info.bounds.maxX).toBeCloseTo(180.1);
    expect(fitBounds.mock.calls[0][0][1][0]).toBeCloseTo(180.1);
  });

  it('leaves the queue alone when a pause overtakes an EPT node selection', async () => {
    const control = new LidarControl({ autoZoom: false });
    const loader = new EptStreamingLoader('https://example.com/d/ept.json');
    const internals = control as unknown as {
      _eptStreamingLoaders: Map<string, EptStreamingLoader>;
      _eptViewportRequestIds: Map<string, number>;
      _handleViewportChangeForEptStreaming(viewport: unknown, id: string): Promise<void>;
    };
    internals._eptStreamingLoaders.set('a', loader);
    vi.spyOn(loader, 'selectNodesForViewport').mockImplementation(async () => {
      internals._eptViewportRequestIds.set('a', 99);
      return [{} as never];
    });
    const queueNode = vi.spyOn(loader, 'queueNode').mockImplementation(() => {});
    const reset = vi.spyOn(loader, 'resetLoadedData');

    await internals._handleViewportChangeForEptStreaming(
      { bounds: [0, 0, 1, 1], center: [0.5, 0.5], zoom: 15, pitch: 0, targetDepth: 3 },
      'a'
    );

    expect(queueNode).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
  });

  it('reports an unreadable list as a load error', async () => {
    const { control } = setupControl(15);
    const loadError = vi.fn();
    control.on('loaderror', loadError);

    await expect(control.loadPointCloudTileSet([])).rejects.toThrow('no usable tiles');

    expect(loadError).toHaveBeenCalledTimes(1);
    expect(control.getState().loading).toBe(false);
  });
});
