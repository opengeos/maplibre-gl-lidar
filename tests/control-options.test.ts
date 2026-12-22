import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { DeckOverlay, LidarControl, PointCloudManager } from '../src/index';
import type { LidarControlOptions, PointCloudData } from '../src/index';

vi.mock('@deck.gl/maplibre', () => {
  class MapLibreOverlay {
    onAdd(): HTMLDivElement {
      return document.createElement('div');
    }
    onRemove(): void {}
    getCanvas(): null {
      return null;
    }
    setProps(): void {}
  }
  return { MapLibreOverlay };
});

// jsdom has no ResizeObserver, which the cross-section chart needs.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
);

/** A map stub that, like MapLibre, rejects terrain from an unknown source. */
function mapStub(sources: string[] = []) {
  const container = document.createElement('div');
  const canvas = document.createElement('canvas');
  container.appendChild(canvas);
  let terrain: { source: string } | null = null;
  const setTerrain = vi.fn((next: { source: string } | null) => {
    if (next && !sources.includes(next.source)) throw new Error(`no source ${next.source}`);
    terrain = next;
  });
  const addSource = vi.fn((id: string) => sources.push(id));
  const map = {
    addControl(control: { onAdd(map: unknown): HTMLElement }) {
      container.appendChild(control.onAdd(this));
      return this;
    },
    removeControl(control: { onRemove(map: unknown): void }) {
      control.onRemove(this);
      return this;
    },
    getCanvas: () => canvas,
    getCanvasContainer: () => container,
    getContainer: () => container,
    getSource: (id: string) => (sources.includes(id) ? {} : undefined),
    addSource,
    getTerrain: () => terrain,
    setTerrain,
    triggerRepaint: () => {},
    on: () => {},
    off: () => {},
    dragPan: { enable: () => {}, disable: () => {} },
    doubleClickZoom: { enable: () => {}, disable: () => {} },
  } as unknown as MapLibreMap;
  return { map, setTerrain, addSource };
}

const control = (options: LidarControlOptions) =>
  new LidarControl({ restoreFromUrl: false, shareUrl: false, ...options });

afterEach(() => vi.restoreAllMocks());

describe('terrainSourceId', () => {
  it('uses the existing source and adds none', () => {
    const { map, setTerrain, addSource } = mapStub(['my-dem']);
    map.addControl(control({ terrainEnabled: true, terrainSourceId: 'my-dem' }));
    expect(addSource).not.toHaveBeenCalled();
    expect(setTerrain).toHaveBeenCalledWith({ source: 'my-dem', exaggeration: 1 });
  });

  it.each([undefined, ''])('adds the default source when set to %j', (terrainSourceId) => {
    const { map, setTerrain } = mapStub();
    map.addControl(control({ terrainEnabled: true, terrainSourceId }));
    expect(setTerrain).toHaveBeenCalledWith({ source: 'terrain-dem', exaggeration: 1 });
  });

  it('warns and stays off when the source is missing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { map, setTerrain } = mapStub();
    const lidar = control({ terrainEnabled: true, terrainSourceId: 'missing' });
    expect(() => map.addControl(lidar)).not.toThrow();
    expect(lidar.getTerrain()).toBe(false);
    expect(setTerrain).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('missing'));
  });
});

describe('removing the control', () => {
  it('re-applies terrain in interleaved mode only', () => {
    for (const interleaved of [true, false]) {
      const { map, setTerrain } = mapStub(['dem']);
      map.setTerrain({ source: 'dem' });
      setTerrain.mockClear();
      new DeckOverlay(map, interleaved).destroy();
      expect(setTerrain).toHaveBeenCalledTimes(interleaved ? 1 : 0);
      if (interleaved) expect(setTerrain).toHaveBeenCalledWith({ source: 'dem' });
    }
  });

  it('keeps a center elevation the map set itself', () => {
    for (const clamped of [true, false]) {
      const { map } = mapStub(['dem']);
      const setCenterElevation = vi.fn();
      Object.assign(map, {
        getCenterClampedToGround: () => clamped,
        getCenterElevation: () => 500,
        setCenterElevation,
      });
      map.setTerrain({ source: 'dem' });
      new DeckOverlay(map, true).destroy();
      expect(setCenterElevation.mock.calls).toEqual(clamped ? [] : [[500]]);
    }
  });

  it('drops the cross-section tool, so a re-added control builds a new one', () => {
    const lidar = control({});
    const first = mapStub().map;
    first.addControl(lidar);
    lidar.enableCrossSection();
    expect(lidar.isCrossSectionEnabled()).toBe(true);
    first.removeControl(lidar);
    expect(lidar.isCrossSectionEnabled()).toBe(false);

    const second = mapStub().map;
    second.addControl(lidar);
    lidar.enableCrossSection();
    expect(second.getCanvas().style.cursor).toBe('crosshair');
  });
});

describe('pointSizeReferenceZoom', () => {
  const cloud = (latitude: number): PointCloudData => ({
    positions: new Float32Array(3),
    coordinateOrigin: [0, latitude, 0],
    pointCount: 1,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 },
    hasRGB: false,
    hasIntensity: false,
    hasClassification: false,
  });
  const sizeOf = (options: ConstructorParameters<typeof PointCloudManager>[1], latitude = 0) => {
    const addLayer = vi.fn();
    const manager = new PointCloudManager({ addLayer } as unknown as DeckOverlay, options);
    manager.addPointCloud('a', cloud(latitude));
    const { pointSize, sizeUnits } = addLayer.mock.lastCall![1].props;
    return { pointSize, sizeUnits };
  };

  it('keeps pixel sizes when unset, ignoring the minimum', () => {
    expect(sizeOf({ pointSize: 2, minPointSizeMeters: 9 })).toEqual({
      pointSize: 2,
      sizeUnits: 'pixels',
    });
  });

  it('converts to meters at the reference zoom and latitude', () => {
    const equator = sizeOf({ pointSize: 2, pointSizeReferenceZoom: 16 });
    expect(equator.sizeUnits).toBe('meters');
    expect(equator.pointSize).toBeCloseTo(2.3887, 3);
    const north = sizeOf({ pointSize: 2, pointSizeReferenceZoom: 16 }, 60);
    expect(north.pointSize).toBeCloseTo(equator.pointSize / 2, 5);
  });

  it('applies the minimum size', () => {
    const options = { pointSize: 2, pointSizeReferenceZoom: 20, minPointSizeMeters: 1.5 };
    expect(sizeOf(options).pointSize).toBe(1.5);
  });
});
