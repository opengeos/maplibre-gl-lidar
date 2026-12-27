import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { LidarControl } from '../src/lib/core/LidarControl';
import { LidarControlReact } from '../src/lib/core/LidarControlReact';
import type { ReturnGroup } from '../src/lib/core/types';
import { PointCloudLoader } from '../src/lib/loaders/PointCloudLoader';
import { PointCloudManager } from '../src/lib/layers/PointCloudManager';

vi.mock('@deck.gl/maplibre', () => ({ MapLibreOverlay: class {} }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const map = {
  addControl: () => {},
  removeControl: () => {},
  hasControl: () => false,
} as unknown as MapLibreMap;

describe('LidarControlReact', () => {
  it('applies filterRange changes after mounting', () => {
    let control!: LidarControl;
    const element = (filterRange: [number, number] | null) => (
      <LidarControlReact
        map={map}
        colorScheme="intensity"
        filterRange={filterRange}
        onControlReady={(ready) => (control = ready)}
      />
    );
    const { rerender } = render(element(null));

    rerender(element([0.2, 0.8]));
    expect(control.getState().filterRange).toEqual([0.2, 0.8]);

    rerender(element(null));
    expect(control.getState().filterRange).toBeNull();
  });

  it('applies return and overlap filter changes after mounting', () => {
    let control!: LidarControl;
    const element = (filters: { hiddenReturns?: ReturnGroup[]; excludeOverlap?: boolean; excludeNoise?: boolean; isolationDistance?: number }) => (
      <LidarControlReact map={map} {...filters} onControlReady={(ready) => (control = ready)} />
    );
    const { rerender } = render(element({ hiddenReturns: ['first'] }));
    expect(control.getHiddenReturns()).toEqual(['first']);

    rerender(element({ hiddenReturns: ['last'], excludeOverlap: true, excludeNoise: true, isolationDistance: 30 }));
    expect(control.getHiddenReturns()).toEqual(['last']);
    expect(control.getExcludeOverlap()).toBe(true);
    expect(control.getExcludeNoise()).toBe(true);
    expect(control.getIsolationDistance()).toBe(30);

    rerender(element({}));
    expect(control.getHiddenReturns()).toEqual([]);
    expect(control.getExcludeOverlap()).toBe(false);
    expect(control.getExcludeNoise()).toBe(false);
    expect(control.getIsolationDistance()).toBeNull();
  });

  it('loads the default data when the page URL has only a filter setting', () => {
    const load = vi.spyOn(LidarControl.prototype, 'loadPointCloud').mockResolvedValue({} as never);
    window.history.replaceState(null, '', '/?noNoise=1');
    try {
      render(<LidarControlReact map={map} defaultUrl="https://example.com/a.laz" />);
    } finally {
      window.history.replaceState(null, '', '/');
    }
    expect(load).toHaveBeenCalledWith('https://example.com/a.laz');
  });

  it('does not reapply an equal custom color scheme', () => {
    const setColorScheme = vi.spyOn(LidarControl.prototype, 'setColorScheme');
    const element = () => (
      <LidarControlReact map={map} colorScheme={{ type: 'gradient', attribute: 'Amplitude' }} />
    );
    render(element()).rerender(element());
    expect(setColorScheme).not.toHaveBeenCalled();
  });
});

describe('loading a whole file', () => {
  it('emits statechange with the attribute range', async () => {
    vi.spyOn(PointCloudLoader.prototype, 'load').mockResolvedValue({
      positions: new Float32Array(6),
      coordinateOrigin: [0, 0, 0],
      intensities: new Float32Array(2),
      classifications: new Uint8Array(2),
      pointCount: 2,
      bounds: { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 },
      hasRGB: false,
      hasIntensity: false,
      hasClassification: false,
      extraAttributes: { Amplitude: Float32Array.of(10, 20) },
    });
    const control = new LidarControl({
      autoZoom: false,
      colorScheme: { type: 'gradient', attribute: 'Amplitude' },
    });
    const overlay = { addLayer: () => {}, removeLayer: () => {} };
    Object.assign(control as unknown as Record<string, unknown>, {
      _pointCloudManager: new PointCloudManager(overlay as never, {
        colorScheme: { type: 'gradient', attribute: 'Amplitude' },
      }),
    });
    const emitted = vi.fn();
    control.on('statechange', ({ state }) => emitted(state.attributeDataBounds));

    await control.loadPointCloud(new ArrayBuffer(8));
    expect(emitted).toHaveBeenLastCalledWith({ min: 10, max: 20 });
  });
});
