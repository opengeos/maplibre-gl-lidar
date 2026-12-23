import { describe, expect, it, vi } from 'vitest';
import { ColorSchemeProcessor } from '../src/lib/colorizers/ColorScheme';
import { LidarControl } from '../src/lib/core/LidarControl';
import { PointCloudManager } from '../src/lib/layers/PointCloudManager';
import type { DeckOverlay } from '../src/lib/core/DeckOverlay';
import type { ColorSchemeConfig } from '../src/lib/core/types';
import type { PointCloudData } from '../src/lib/loaders/types';

vi.mock('@deck.gl/maplibre', () => ({ MapLibreOverlay: class {} }));

interface FakeLayer {
  props: {
    data: { length: number; attributes: { getColor: { value: Uint8Array } } };
  };
}

const amplitude: ColorSchemeConfig = { type: 'gradient', attribute: 'Amplitude' };

/** Points at the origin with intensities and, when given, Amplitude values. */
function cloud(intensities: number[], amplitudes?: number[]): PointCloudData {
  return {
    positions: new Float32Array(intensities.length * 3),
    coordinateOrigin: [0, 0, 0],
    intensities: Float32Array.from(intensities),
    pointCount: intensities.length,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 },
    hasRGB: false,
    hasIntensity: true,
    hasClassification: false,
    extraAttributes: amplitudes ? { Amplitude: Float32Array.from(amplitudes) } : undefined,
  };
}

function setup(options: ConstructorParameters<typeof PointCloudManager>[1] = {}) {
  const layers = new Map<string, FakeLayer>();
  const manager = new PointCloudManager(
    {
      addLayer: (id: string, layer: FakeLayer) => layers.set(id, layer),
      removeLayer: (id: string) => layers.delete(id),
    } as unknown as DeckOverlay,
    options
  );
  const layer = (id: string) => layers.get(`pointcloud-${id}-chunk0`);
  const color = (id: string, i: number) => [
    ...layer(id)!.props.data.attributes.getColor.value.slice(i * 4, i * 4 + 3),
  ];
  return { manager, layer, color };
}

describe('coloring by an extra attribute', () => {
  it('colors along the attribute values', () => {
    const result = new ColorSchemeProcessor().getColorsWithBounds(
      cloud([0, 0], [0, 10]),
      amplitude,
      {
        usePercentile: false,
      }
    );

    expect(result.bounds).toEqual({ min: 0, max: 10 });
    expect([...result.colors.slice(0, 3)]).not.toEqual([...result.colors.slice(4, 7)]);
  });

  it('draws clouds without the attribute grey, with no bounds', () => {
    const result = new ColorSchemeProcessor().getColorsWithBounds(cloud([0, 0]), amplitude);

    expect(result.bounds).toBeUndefined();
    expect([...result.colors.slice(0, 3)]).toEqual([128, 128, 128]);
  });

  it('shares the attribute range across the clouds of a group', () => {
    const { manager, color } = setup({ colorScheme: amplitude, usePercentile: false });
    manager.addGroup('set');
    manager.updateGroupMember('set', 'a', cloud([0, 0], [0, 10]));
    manager.updateGroupMember('set', 'b', cloud([0, 0], [10, 20]));

    // Colored as if one cloud spanning 0..20
    const whole = new ColorSchemeProcessor().getColorsWithBounds(
      cloud([0, 0, 0], [0, 10, 20]),
      amplitude,
      {
        usePercentile: false,
      }
    ).colors;
    const expected = (i: number) => [...whole.slice(i * 4, i * 4 + 3)];
    expect(color('a', 0)).toEqual(expected(0));
    expect(color('a', 1)).toEqual(expected(1));
    expect(color('b', 0)).toEqual(expected(1));
    expect(color('b', 1)).toEqual(expected(2));
  });
});

describe('range filter', () => {
  it('drops points whose color scheme value is out of range', () => {
    const { manager, layer } = setup({ colorScheme: 'intensity' });
    manager.addPointCloud('a', cloud([0, 0.25, 0.5, 0.75, 1]));

    manager.setFilterRange([0.5, 1]);
    expect(layer('a')!.props.data.length).toBe(3);

    manager.setFilterRange(null);
    expect(layer('a')!.props.data.length).toBe(5);
  });
});

describe('range filter on an attribute', () => {
  it('drops no-data points', () => {
    const { manager, layer } = setup({ colorScheme: amplitude });
    manager.addPointCloud('a', cloud([0, 0, 0], [0, NaN, 10]));
    expect(layer('a')!.props.data.length).toBe(3);

    manager.setFilterRange([0, 10]);
    expect(layer('a')!.props.data.length).toBe(2);
  });
});

describe('range resets when the color scheme changes', () => {
  it('keeps the range filter when returning to the same scheme', () => {
    const control = new LidarControl({ colorScheme: 'intensity' });
    control.setFilterRange(0.5, 1);

    control.setColorScheme('classification');
    control.setColorScheme('intensity');

    expect(control.getState().filterRange).toEqual([0.5, 1]);
  });

  it('clears the range filter when switching directly to another attribute', () => {
    const control = new LidarControl({ colorScheme: 'intensity' });
    control.setFilterRange(0.5, 1);

    control.setColorScheme(amplitude);

    expect(control.getState().filterRange).toBeNull();
  });

  it.each(['classification', 'rgb'] as const)(
    'clears the range filter when switching to another attribute by way of %s',
    (between) => {
      const control = new LidarControl({ colorScheme: 'intensity' });
      control.setFilterRange(0.5, 1);

      control.setColorScheme(between);
      control.setColorScheme(amplitude);

      expect(control.getState().filterRange).toBeNull();
    }
  );

  it('resets the color range when switching to another attribute by way of classification', () => {
    const control = new LidarControl({ colorScheme: 'intensity' });
    control.setColorRange({ mode: 'absolute', absoluteMin: 0.2, absoluteMax: 0.4 });

    control.setColorScheme('classification');
    control.setColorScheme(amplitude);

    expect(control.getState().colorRange.mode).toBe('percentile');
  });
});
