import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LidarState } from '../src/lib/core/types';
import { PanelBuilder, type PanelBuilderCallbacks } from '../src/lib/gui/PanelBuilder';

function createState(): LidarState {
  return {
    collapsed: false,
    panelWidth: 365,
    maxHeight: 500,
    pointClouds: [],
    activePointCloudId: null,
    pointSize: 2,
    opacity: 1,
    colorScheme: 'elevation',
    colormap: 'viridis',
    colorRange: {
      mode: 'percentile',
      percentileLow: 2,
      percentileHigh: 98,
    },
    showColorbar: true,
    usePercentile: true,
    elevationRange: null,
    filterRange: null,
    pointBudget: 1000000,
    pickable: false,
    loading: false,
    error: null,
    zOffsetEnabled: false,
    zOffset: 0,
    hiddenClassifications: new Set(),
    hiddenReturns: new Set(),
    excludeOverlap: false,
    excludeNoise: false,
    isolationDistance: null,
    availableClassifications: new Set(),
    terrainEnabled: false,
  };
}

function createCallbacks(overrides: Partial<PanelBuilderCallbacks> = {}): PanelBuilderCallbacks {
  return {
    onFileSelect: vi.fn(),
    onUrlSubmit: vi.fn(),
    onPointSizeChange: vi.fn(),
    onOpacityChange: vi.fn(),
    onColorSchemeChange: vi.fn(),
    onColormapChange: vi.fn(),
    onColorRangeChange: vi.fn(),
    onUsePercentileChange: vi.fn(),
    onElevationRangeChange: vi.fn(),
    onFilterRangeChange: vi.fn(),
    onHiddenReturnsChange: vi.fn(),
    onExcludeOverlapChange: vi.fn(),
    onExcludeNoiseChange: vi.fn(),
    onIsolationDistanceChange: vi.fn(),
    onPickableChange: vi.fn(),
    onZOffsetEnabledChange: vi.fn(),
    onZOffsetChange: vi.fn(),
    onTerrainChange: vi.fn(),
    onUnload: vi.fn(),
    onZoomTo: vi.fn(),
    onClassificationToggle: vi.fn(),
    onClassificationShowAll: vi.fn(),
    onClassificationHideAll: vi.fn(),
    ...overrides,
  };
}

describe('PanelBuilder share URL button', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: vi.fn(() => ({
        createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
        fillRect: vi.fn(),
        fillStyle: '',
      })),
      configurable: true,
    });
  });

  it('copies the share URL and shows success feedback', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const onShareUrl = vi.fn(() => 'https://example.com/viewer?lidar=abc');
    const panel = new PanelBuilder(createCallbacks({ onShareUrl }), createState()).build();
    const button = panel.querySelector('.lidar-share-button') as HTMLButtonElement;

    button.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(onShareUrl).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('https://example.com/viewer?lidar=abc');
    expect(panel.querySelector('.lidar-share-status')?.textContent).toBe('Copied');
  });

  it('shows failure feedback when clipboard copy fails', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });

    const panel = new PanelBuilder(
      createCallbacks({ onShareUrl: () => 'https://example.com/viewer?lidar=abc' }),
      createState()
    ).build();
    const button = panel.querySelector('.lidar-share-button') as HTMLButtonElement;

    button.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(panel.querySelector('.lidar-share-status')?.textContent).toBe('Copy failed');
  });
});

describe('PanelBuilder sample-data dropdown', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: vi.fn(() => ({
        createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
        fillRect: vi.fn(),
        fillStyle: '',
      })),
      configurable: true,
    });
  });

  it('renders no dropdown when no samples are configured', () => {
    const panel = new PanelBuilder(createCallbacks(), createState()).build();
    expect(panel.querySelector('.lidar-sample-menu')).toBeNull();
  });

  it('renders a dropdown that fills the URL input on selection', () => {
    const panel = new PanelBuilder(createCallbacks(), createState(), {
      sampleData: [
        { label: 'Autzen', url: 'https://example.com/autzen.copc.laz' },
        { label: 'Montreal', url: 'https://example.com/montreal.copc.laz' },
      ],
    }).build();

    const trigger = panel.querySelector('.lidar-sample-trigger') as HTMLButtonElement;
    expect(
      trigger.querySelector('.lidar-sample-trigger-label')?.textContent,
    ).toBe('Load sample data...');
    const urlInput = panel.querySelector('.lidar-control-input') as HTMLInputElement;
    expect(urlInput.value).toBe('');

    const options = [...panel.querySelectorAll('.lidar-sample-option')];
    expect(options.map((o) => o.textContent)).toEqual(['Autzen', 'Montreal']);

    (options[1] as HTMLButtonElement).click();
    expect(urlInput.value).toBe('https://example.com/montreal.copc.laz');
  });
});

describe('PanelBuilder elevation filter', () => {
  const tileSet = {
    id: 'set',
    tileCount: 2,
    heightsKnown: false,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 0 },
  };

  /** A ticked filter over a tile set none of whose tiles has been read. */
  function setupFilter() {
    const onElevationRangeChange = vi.fn();
    const base = { ...createState(), pointClouds: [tileSet] } as unknown as LidarState;
    const builder = new PanelBuilder(createCallbacks({ onElevationRangeChange }), base);
    const panel = document.body.appendChild(builder.build());
    (panel.querySelector('#lidar-elevation-filter-checkbox') as HTMLInputElement).click();

    /** The set after tiles spanning `minZ..maxZ` were read. */
    const read = (minZ: number, maxZ: number, elevationRange: [number, number] | null) => {
      const bounds = { ...tileSet.bounds, minZ, maxZ };
      builder.updateState({
        ...base,
        elevationRange,
        pointClouds: [{ ...tileSet, heightsKnown: true, bounds }],
      } as unknown as LidarState);
    };
    return { base, panel, onElevationRangeChange, read };
  }

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('waits for heights, then follows them as more tiles are read', () => {
    const { onElevationRangeChange, read } = setupFilter();
    expect(onElevationRangeChange).not.toHaveBeenCalled();

    read(250, 300, null);
    read(240, 320, [250, 300]);
    read(240, 320, [240, 320]);

    expect(onElevationRangeChange.mock.calls).toEqual([[[250, 300]], [[240, 320]]]);
  });

  it('filters a set whose tiles are flat at zero', () => {
    const { onElevationRangeChange, read } = setupFilter();

    read(0, 0, null);

    expect(onElevationRangeChange).toHaveBeenCalledExactlyOnceWith([0, 0]);
  });

  it('keeps the range the user chose', () => {
    const { panel, onElevationRangeChange, read } = setupFilter();
    read(250, 300, null);
    const low = panel
      .querySelector('#lidar-elevation-filter-checkbox')!
      .closest('.lidar-control-group')!
      .querySelector<HTMLInputElement>('input[type="range"]')!;
    low.value = '260';
    low.dispatchEvent(new Event('input'));
    onElevationRangeChange.mockClear();

    read(240, 320, [260, 300]);

    expect(onElevationRangeChange).not.toHaveBeenCalled();
  });

  it('keeps a range set from code before any tile is read', () => {
    const { base, onElevationRangeChange, read } = setupFilter();
    // As LidarControl.setElevationRange() does, on the state the panel holds.
    base.elevationRange = [270, 280];

    read(250, 300, base.elevationRange);

    expect(onElevationRangeChange).not.toHaveBeenCalled();
  });

  it('keeps a range set from code', () => {
    const { onElevationRangeChange, read } = setupFilter();
    read(250, 300, null);
    onElevationRangeChange.mockClear();

    read(240, 320, [270, 280]);

    expect(onElevationRangeChange).not.toHaveBeenCalled();
  });
});

describe('PanelBuilder range filter', () => {
  it('keeps a filter that extends past the data when a thumb is moved', () => {
    const onFilterRangeChange = vi.fn();
    const state: LidarState = { ...createState(), colorScheme: 'intensity', filterRange: [-5, 1] };
    const builder = new PanelBuilder(createCallbacks({ onFilterRangeChange }), state);
    const inputs = builder
      .build()
      .querySelector('#lidar-filter-range-checkbox')!
      .closest('.lidar-control-group')!
      .querySelectorAll<HTMLInputElement>('input[type="range"]');
    builder.updateState(state);

    inputs[1].value = '0.5';
    inputs[1].dispatchEvent(new Event('input'));

    expect(onFilterRangeChange).toHaveBeenLastCalledWith([-5, 0.5]);
  });

  it('hides the color range control until the attribute range is known', () => {
    const state: LidarState = {
      ...createState(),
      colorScheme: { type: 'gradient', attribute: 'Amplitude' },
    };
    const builder = new PanelBuilder(createCallbacks(), state);
    const group = builder
      .build()
      .querySelector('.percentile-range-control, input[value="absolute"]')!
      .closest<HTMLElement>('.lidar-control-group')!;
    expect(group.style.display).toBe('none');

    builder.updateState({ ...state, attributeDataBounds: { min: 1, max: 2 } });
    expect(group.style.display).toBe('block');
  });
});
