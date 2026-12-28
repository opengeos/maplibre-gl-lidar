import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LidarControl } from '../src/lib/core/LidarControl';
import type { DeckOverlay } from '../src/lib/core/DeckOverlay';
import type { LidarState } from '../src/lib/core/types';
import { PanelBuilder, type PanelBuilderCallbacks } from '../src/lib/gui/PanelBuilder';
import { PointCloudManager } from '../src/lib/layers/PointCloudManager';
import type { PointCloudData } from '../src/lib/loaders/types';
import { createPointFilter, getReturnGroup } from '../src/lib/utils/point-filters';
import {
  createLidarSharePayload,
  createLidarShareUrl,
  decodeLidarSharePayload,
  encodeLidarSharePayload,
  parseLidarSharePayloadFromUrl,
} from '../src/lib/utils/share-url';

vi.mock('@deck.gl/maplibre', () => ({ MapLibreOverlay: class {} }));

/** [return number, number of returns]: one of each group, then three invalid ones. */
const RETURNS = [[1, 1], [1, 3], [2, 3], [3, 3], [0, 0], [0, 2], [4, 3]];

function cloud(
  count: number,
  extraAttributes?: PointCloudData['extraAttributes'],
  classifications = new Uint8Array(count)
): PointCloudData {
  return {
    positions: new Float32Array(count * 3),
    coordinateOrigin: [0, 0, 0],
    intensities: new Float32Array(count),
    classifications,
    pointCount: count,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 },
    hasRGB: false,
    hasIntensity: true,
    hasClassification: true,
    extraAttributes,
  };
}

const returnsCloud = () =>
  cloud(RETURNS.length, {
    ReturnNumber: Uint8Array.from(RETURNS, ([r]) => r),
    NumberOfReturns: Uint8Array.from(RETURNS, ([, n]) => n),
  });

/** The indices the filters keep. */
function kept(data: PointCloudData, options: Parameters<typeof createPointFilter>[1]): number[] {
  const filter = createPointFilter(data, options);
  return Array.from({ length: data.pointCount }, (_, i) => i).filter((i) => !filter || filter(i));
}

describe('return filter', () => {
  it('puts every valid return in one group', () => {
    expect(RETURNS.map(([r, n]) => getReturnGroup(r, n))).toEqual([
      'single', 'first', 'intermediate', 'last', undefined, undefined, undefined,
    ]);
    expect(getReturnGroup(NaN, NaN)).toBeUndefined();
    expect(getReturnGroup(1.5, 3)).toBeUndefined();
    expect(getReturnGroup(Infinity, Infinity)).toBeUndefined();
  });

  it('leaves out hidden groups and invalid returns, only while active', () => {
    expect(kept(returnsCloud(), { hiddenReturns: ['first', 'intermediate'] })).toEqual([0, 3]);
    expect(kept(returnsCloud(), { hiddenReturns: [] })).toHaveLength(RETURNS.length);
  });

  it('does not filter clouds without both return attributes', () => {
    expect(kept(cloud(2), { hiddenReturns: ['single'] })).toEqual([0, 1]);
    const partial = cloud(2, { ReturnNumber: Uint8Array.of(1, 1) });
    expect(kept(partial, { hiddenReturns: ['single'] })).toEqual([0, 1]);
  });
});

describe('overlap filter', () => {
  it('leaves out flagged points and class 12', () => {
    const data = cloud(3, { Overlap: Uint8Array.of(0, 1, 0) }, Uint8Array.of(2, 2, 12));
    expect(kept(data, { excludeOverlap: true })).toEqual([0]);
    expect(kept(data, { excludeOverlap: false })).toEqual([0, 1, 2]);
  });

  it('reads the overlap bit of ClassFlags', () => {
    const data = cloud(3, { ClassFlags: Uint8Array.of(0b0111, 0b1000, 0b1001) });
    expect(kept(data, { excludeOverlap: true })).toEqual([0]);
  });

  it('combines with the return filter', () => {
    const data = returnsCloud();
    data.extraAttributes!.Overlap = Uint8Array.of(1, 0, 0, 0, 0, 0, 0);
    expect(kept(data, { hiddenReturns: ['first'], excludeOverlap: true })).toEqual([2, 3]);
  });
});

it('noise filter leaves out classes 7 and 18, alone or with overlap', () => {
  const data = cloud(4, undefined, Uint8Array.of(2, 7, 18, 12));
  expect(kept(data, { excludeNoise: true })).toEqual([0, 3]);
  expect(kept(data, { excludeNoise: true, excludeOverlap: true })).toEqual([0]);
  expect(kept(data, { excludeNoise: false })).toEqual([0, 1, 2, 3]);
});

it('class filters keep points whose cloud has no classes', () => {
  const data = { ...cloud(2, { Overlap: Uint8Array.of(0, 1) }), hasClassification: false };
  expect(kept(data, { hiddenClassifications: new Set([0]) })).toEqual([0, 1]);
  expect(kept(data, { hiddenClassifications: new Set([0]), excludeOverlap: true })).toEqual([0]);
});

describe('isolated point filter', () => {
  /** Ground points on a grid with the given spacing, then the extra points, all in meters. */
  function scene(spacing: number, extra: number[][]): PointCloudData {
    const points: number[][] = [];
    for (let x = 0; x < 20; x++) {
      for (let y = 0; y < 20; y++) points.push([x * spacing, y * spacing, 0]);
    }
    points.push(...extra);
    const data = cloud(points.length);
    points.forEach(([x, y, z], i) => data.positions.set([x / 111320, y / 111320, z], i * 3));
    return data;
  }
  const hidden = (data: PointCloudData, isolationDistance: number | null) => {
    const shown = new Set(kept(data, { isolationDistance }));
    return Array.from({ length: data.pointCount }, (_, i) => i - 400).filter(
      (i) => !shown.has(i + 400)
    );
  };

  it('leaves out strays above and below, but not ground or a tower', () => {
    const tower = Array.from({ length: 20 }, (_, i) => [50, 50, i * 5]);
    const data = scene(5, [[50, 20, 200], [20, 50, -150], ...tower]);
    expect(hidden(data, 20)).toEqual([0, 1]);
    expect(hidden(data, null)).toEqual([]);
  });

  it('does not judge points where a streamed cloud is still coarse', () => {
    expect(hidden(scene(100, []), 20)).toEqual([]);
  });

  it('ignores space reserved for nodes still loading', () => {
    const data = scene(5, [[50, 50, 200], [50, 50, 200], [50, 50, 200], [50, 50, 200], [50, 50, 200]]);
    data.nodeRanges = [{ key: '0-0-0-0', start: 0, count: 401 }];
    expect(createPointFilter(data, { isolationDistance: 20 })!(400)).toBe(false);
  });

  it('ignores distances that are not positive', () => {
    const control = new LidarControl({ isolationDistance: -5 });
    expect(control.getIsolationDistance()).toBeNull();
    control.setIsolationDistance(15);
    control.setIsolationDistance(NaN);
    expect(control.getIsolationDistance()).toBeNull();
  });
});

it('class filter applies whatever the points are colored by', () => {
  const data = cloud(4, undefined, Uint8Array.of(2, 5, 6, 5));
  expect(kept(data, { hiddenClassifications: [5] })).toEqual([0, 2]);

  const counts = new Map<string, number>();
  const manager = new PointCloudManager(
    {
      addLayer: (id: string, layer: { props: { data: { length: number } } }) =>
        counts.set(id, layer.props.data.length),
      removeLayer: (id: string) => counts.delete(id),
    } as unknown as DeckOverlay,
    { colorScheme: 'intensity' }
  );
  manager.addPointCloud('a', data);
  manager.setHiddenClassifications(new Set([5]));
  expect(counts.get('pointcloud-a-chunk0')).toBe(2);
});

it('unloading a cloud keeps the classes, and class filter, of those left', () => {
  const control = new LidarControl();
  const manager = new PointCloudManager({
    addLayer: () => {},
    removeLayer: () => {},
  } as unknown as DeckOverlay);
  Object.assign(control as unknown as Record<string, unknown>, { _pointCloudManager: manager });
  manager.addPointCloud('a', cloud(2, undefined, Uint8Array.of(2, 5)));
  manager.addPointCloud('b', cloud(2, undefined, Uint8Array.of(2, 6)));
  control.setClassificationVisibility(2, false);
  control.setClassificationVisibility(6, false);

  control.unloadPointCloud('b');
  expect(control.getAvailableClassifications().sort()).toEqual([2, 5]);
  expect(control.getHiddenClassifications()).toEqual([2]);
  expect(manager.getOptions().hiddenClassifications).toEqual(new Set([2]));

  control.unloadPointCloud('a');
  expect(control.getHiddenClassifications()).toEqual([]);
  expect(manager.getOptions().hiddenClassifications).toEqual(new Set());
});

it('unloading a cloud keeps a hidden class that a streaming cloud may load again', () => {
  const control = new LidarControl();
  const manager = new PointCloudManager({
    addLayer: () => {},
    removeLayer: () => {},
  } as unknown as DeckOverlay);
  const loaders = new Map([['stream', { destroy: () => {} }]]);
  Object.assign(control as unknown as Record<string, unknown>, {
    _pointCloudManager: manager,
    _streamingLoaders: loaders,
  });
  manager.addPointCloud('stream', cloud(2, undefined, Uint8Array.of(2, 6)));
  manager.addPointCloud('file', cloud(1, undefined, Uint8Array.of(2)));
  control.setClassificationVisibility(6, false);
  manager.updatePointCloud('stream', cloud(1, undefined, Uint8Array.of(2)));

  control.unloadPointCloud('file');
  expect(manager.getOptions().hiddenClassifications).toEqual(new Set([6]));
  expect(control.getHiddenClassifications()).toEqual([6]);
  // Still listed, so that it can be shown again
  expect(control.getAvailableClassifications().sort()).toEqual([2, 6]);

  control.refreshPointColors();
  expect(control.getAvailableClassifications()).toContain(6);

  control.unloadPointCloud('stream');
  expect(control.getHiddenClassifications()).toEqual([]);
});

it('looks for isolated points again after the data is edited in place', () => {
  const layers = new Map<string, { props: { data: { length: number } } }>();
  const manager = new PointCloudManager(
    {
      addLayer: (id: string, layer: never) => layers.set(id, layer),
      removeLayer: (id: string) => layers.delete(id),
    } as unknown as DeckOverlay,
    { isolationDistance: 20 }
  );
  const data = cloud(401);
  for (let i = 0; i < 400; i++) {
    data.positions.set([((i % 20) * 5) / 111320, (Math.floor(i / 20) * 5) / 111320, 0], i * 3);
  }
  const drawnAt = (id: string, height: number, update: () => void) => {
    data.positions.set([50 / 111320, 50 / 111320, height], 1200);
    update();
    return layers.get(`pointcloud-${id}-chunk0`)!.props.data.length;
  };

  expect(drawnAt('a', 200, () => manager.addPointCloud('a', data))).toBe(400);
  expect(drawnAt('a', 0, () => manager.updatePointCloud('a', data))).toBe(401);
  expect(drawnAt('a', 200, () => manager.refreshColors())).toBe(400);
  manager.addGroup('group');
  expect(drawnAt('b', 0, () => manager.updateGroupMember('group', 'b', data))).toBe(401);
});

it('filters the drawn points, and restores them', () => {
  const layers = new Map<string, { props: { data: { length: number } } }>();
  const manager = new PointCloudManager({
    addLayer: (id: string, layer: never) => layers.set(id, layer),
    removeLayer: (id: string) => layers.delete(id),
  } as unknown as DeckOverlay);
  const drawn = () => layers.get('pointcloud-a-chunk0')?.props.data.length ?? 0;
  manager.addPointCloud('a', returnsCloud());
  expect(manager.getFilterAttributes()).toEqual({ returns: true, overlap: false });

  manager.setHiddenReturns(new Set(['single']));
  expect(drawn()).toBe(3);
  manager.setHiddenReturns(new Set(['single', 'first', 'intermediate', 'last']));
  expect(drawn()).toBe(0);
  manager.setHiddenReturns(new Set());
  expect(drawn()).toBe(RETURNS.length);
});

describe('LidarControl', () => {
  it('takes the filters from the options and the setters', () => {
    const control = new LidarControl({ hiddenReturns: ['last'], excludeOverlap: true });
    expect(control.getHiddenReturns()).toEqual(['last']);
    expect(control.getExcludeOverlap()).toBe(true);

    const onChange = vi.fn();
    control.on('statechange', onChange);
    control.setHiddenReturns(['first']);
    control.setExcludeOverlap(false);
    expect(control.getState().hiddenReturns).toEqual(new Set(['first']));
    expect(control.getState().excludeOverlap).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('shares and restores the filters', async () => {
    const source = new LidarControl({
      hiddenReturns: ['last', 'first'],
      excludeOverlap: true,
      excludeNoise: true,
      isolationDistance: 25,
    });
    const payload = createLidarSharePayload(source.getState());
    const url = createLidarShareUrl('https://example.com/', payload);

    expect(decodeLidarSharePayload(encodeLidarSharePayload(payload))).toEqual(payload);
    const restored = new LidarControl();
    vi.spyOn(restored, 'setTerrain').mockImplementation(() => {});
    await restored.restoreFromUrl(url);
    expect(restored.getHiddenReturns()).toEqual(['first', 'last']);
    expect(restored.getExcludeOverlap()).toBe(true);
    expect(restored.getExcludeNoise()).toBe(true);
    expect(restored.getIsolationDistance()).toBe(25);
  });

  it('loads share URLs made before the filters, and ignores unknown groups', () => {
    const { visualization, ...rest } = createLidarSharePayload(new LidarControl().getState());
    const old = { ...visualization };
    delete old.hiddenReturns;
    delete old.excludeOverlap;
    delete old.excludeNoise;
    delete old.isolationDistance;
    const decoded = decodeLidarSharePayload(
      encodeLidarSharePayload({ ...rest, visualization: old })
    );
    expect(decoded?.visualization).toMatchObject({
      hiddenReturns: [],
      excludeOverlap: false,
      excludeNoise: false,
      isolationDistance: null,
    });

    const flat = parseLidarSharePayloadFromUrl('https://example.com/?size=2&hiddenReturns=last,bogus');
    expect(flat?.visualization).toMatchObject({ hiddenReturns: ['last'], excludeOverlap: false });
  });
});

describe('panel', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: vi.fn(() => ({
        createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
        fillRect: vi.fn(),
      })),
      configurable: true,
    });
  });

  function setup(overrides: Partial<LidarState> = {}) {
    const onHiddenReturnsChange = vi.fn();
    const onExcludeOverlapChange = vi.fn();
    const state = { ...new LidarControl().getState(), ...overrides };
    const builder = new PanelBuilder(
      { onHiddenReturnsChange, onExcludeOverlapChange } as unknown as PanelBuilderCallbacks,
      state
    );
    const panel = builder.build();
    document.body.replaceChildren(panel); // detached checkboxes fire no change events
    const find = <T extends HTMLElement>(selector: string) => panel.querySelector<T>(selector)!;
    return { builder, state, find, onHiddenReturnsChange, onExcludeOverlapChange };
  }

  it('offers the filters only for data that has them', () => {
    const { builder, state, find } = setup();
    const returns = find('[aria-label="Returns"]');
    const overlap = find('#lidar-exclude-overlap-checkbox').closest<HTMLElement>(
      '.lidar-filter-toggle'
    )!;
    expect([returns.style.display, overlap.style.display]).toEqual(['none', 'none']);

    builder.updateState({ ...state, hasReturnAttributes: true, hasOverlapFlag: true });
    expect([returns.style.display, overlap.style.display]).toEqual(['block', 'block']);

    builder.updateState({ ...state, availableClassifications: new Set([12]) });
    expect([returns.style.display, overlap.style.display]).toEqual(['none', 'block']);
  });

  it('keeps offering an active return filter that no loaded data can use', () => {
    const { builder, state, find, onHiddenReturnsChange } = setup();
    builder.updateState({ ...state, hiddenReturns: new Set(['first']) });
    expect(find('[aria-label="Returns"]').style.display).toBe('block');
    find('#lidar-returns-all').click();
    expect(onHiddenReturnsChange).toHaveBeenLastCalledWith([]);
  });

  it('offers first and last returns, both with single ones, in one click', () => {
    const { builder, state, find, onHiddenReturnsChange } = setup({ hasReturnAttributes: true });
    const pressed = (id: string) => find(`#lidar-returns-${id}`).getAttribute('aria-pressed');
    expect(pressed('all')).toBe('true');

    find('#lidar-returns-last').click();
    expect(onHiddenReturnsChange).toHaveBeenLastCalledWith(['first', 'intermediate']);
    builder.updateState({ ...state, hiddenReturns: new Set(['intermediate', 'first']) });
    expect([pressed('all'), pressed('first'), pressed('last')]).toEqual(['false', 'false', 'true']);
    expect(find<HTMLInputElement>('#lidar-return-single').checked).toBe(true);
    expect(find<HTMLInputElement>('#lidar-return-last').checked).toBe(true);

    find('#lidar-returns-first').click();
    expect(onHiddenReturnsChange).toHaveBeenLastCalledWith(['intermediate', 'last']);
    builder.updateState({ ...state, hiddenReturns: new Set(['single']) });
    expect([pressed('all'), pressed('first'), pressed('last')]).toEqual(['false', 'false', 'false']);
  });

  it('turns the isolated point filter on at the slider distance', () => {
    const onIsolationDistanceChange = vi.fn();
    const state = new LidarControl().getState();
    const builder = new PanelBuilder(
      { onIsolationDistanceChange } as unknown as PanelBuilderCallbacks,
      state
    );
    document.body.replaceChildren(builder.build());
    const checkbox = document.querySelector<HTMLInputElement>('#lidar-isolation-checkbox')!;
    const slider = checkbox
      .closest<HTMLElement>('.lidar-control-group')!
      .querySelector<HTMLInputElement>('input[type="range"]')!;

    checkbox.click();
    expect(onIsolationDistanceChange).toHaveBeenLastCalledWith(20);
    builder.updateState({ ...state, isolationDistance: 35 });
    expect([checkbox.checked, slider.value]).toEqual([true, '35']);

    vi.useFakeTimers();
    slider.value = '50';
    slider.dispatchEvent(new Event('input'));
    builder.updateState({ ...state, isolationDistance: 35 });
    expect(slider.value).toBe('50');
    expect(document.body.textContent).toContain('almost no others within 50 m');
    vi.advanceTimersByTime(250);
    vi.useRealTimers();
    expect(onIsolationDistanceChange).toHaveBeenLastCalledWith(50);

    checkbox.click();
    expect(onIsolationDistanceChange).toHaveBeenLastCalledWith(null);
  });

  it('drops a pending isolation distance when one is set or the control is removed', () => {
    vi.useFakeTimers();
    try {
      const control = new LidarControl({ isolationDistance: 20 });
      const internals = control as unknown as { _panelBuilder?: PanelBuilder };
      const builder = new PanelBuilder(
        {
          onIsolationDistanceChange: (distance: number | null) =>
            control.setIsolationDistance(distance),
        } as unknown as PanelBuilderCallbacks,
        control.getState()
      );
      internals._panelBuilder = builder;
      document.body.replaceChildren(builder.build());
      const slider = document
        .querySelector('#lidar-isolation-checkbox')!
        .closest('.lidar-control-group')!
        .querySelector<HTMLInputElement>('input[type="range"]')!;
      slider.value = '50';
      slider.dispatchEvent(new Event('input'));
      control.setIsolationDistance(20);
      vi.advanceTimersByTime(1000);
      expect(control.getIsolationDistance()).toBe(20);
      expect(slider.value).toBe('20');
      expect(document.body.textContent).toContain('almost no others within 20 m');

      slider.value = '50';
      slider.dispatchEvent(new Event('input'));
      vi.advanceTimersByTime(1000);
      expect(control.getIsolationDistance()).toBe(50);

      slider.value = '60';
      slider.dispatchEvent(new Event('input'));
      control.onRemove();
      control.setIsolationDistance(null);
      vi.advanceTimersByTime(1000);
      expect(control.getIsolationDistance()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([2, 37.5, 150])('keeps an isolation distance of %d m the slider cannot show', (distance) => {
    const onIsolationDistanceChange = vi.fn();
    const state = new LidarControl().getState();
    const builder = new PanelBuilder(
      { onIsolationDistanceChange } as unknown as PanelBuilderCallbacks,
      state
    );
    document.body.replaceChildren(builder.build());
    builder.updateState({ ...state, isolationDistance: distance });
    expect(document.body.textContent).toContain(`almost no others within ${distance} m`);
    const slider = document
      .querySelector('#lidar-isolation-checkbox')!
      .closest('.lidar-control-group')!
      .querySelector('input[type="range"]')!;
    const value = slider.closest('.lidar-control-group')!.querySelector('.lidar-control-value')!;
    expect(value.textContent).toBe(String(distance));

    const checkbox = document.querySelector<HTMLInputElement>('#lidar-isolation-checkbox')!;
    checkbox.click();
    builder.updateState(state);
    checkbox.click();
    expect(onIsolationDistanceChange).toHaveBeenLastCalledWith(distance);
  });

  it('groups the filters in a section that collapses and counts those on', () => {
    const { builder, state, find } = setup({ availableClassifications: new Set([2, 5]) });
    const header = find('.lidar-section-collapsible');
    const body = header.nextElementSibling as HTMLElement;
    expect(header.textContent).toContain('Filters');
    expect(body.style.display).toBe('block');
    for (const id of ['lidar-elevation-filter-checkbox', 'lidar-class-5', 'lidar-return-first']) {
      expect(body.querySelector(`#${id}`)).not.toBeNull();
    }
    header.click();
    expect(body.style.display).toBe('none');
    header.click();
    expect(body.style.display).toBe('block');

    builder.updateState({ ...state, hiddenClassifications: new Set([5]), excludeNoise: true });
    expect(header.textContent).toContain('Filters (2 on)');
    expect(find<HTMLInputElement>('#lidar-class-5').checked).toBe(false);
  });

  it('opens the filters when the class list becomes the legend, once', () => {
    const { builder, state, find } = setup({ availableClassifications: new Set([2]) });
    const header = find('.lidar-section-collapsible');
    const body = header.nextElementSibling as HTMLElement;
    const colored = { ...state, colorScheme: 'classification' as const };
    expect(find('.lidar-classes-uncolored')).not.toBeNull();
    header.click();
    expect(body.style.display).toBe('none');

    builder.updateState(colored);
    expect(body.style.display).toBe('block');
    expect(find('.lidar-classes-uncolored')).toBeNull();
    header.click();
    builder.updateState(colored);
    expect(body.style.display).toBe('none');
  });

  it('offers noise removal for noise classes, and while it is on', () => {
    const onExcludeNoiseChange = vi.fn();
    const state = new LidarControl().getState();
    const builder = new PanelBuilder(
      { onExcludeNoiseChange } as unknown as PanelBuilderCallbacks,
      state
    );
    document.body.replaceChildren(builder.build());
    const checkbox = document.querySelector<HTMLInputElement>('#lidar-exclude-noise-checkbox')!;
    const group = checkbox.closest<HTMLElement>('.lidar-filter-toggle')!;
    expect(group.style.display).toBe('none');

    builder.updateState({ ...state, availableClassifications: new Set([2, 18]) });
    expect(group.style.display).toBe('block');
    checkbox.click();
    expect(onExcludeNoiseChange).toHaveBeenCalledWith(true);

    builder.updateState({ ...state, excludeNoise: true });
    expect([group.style.display, checkbox.checked]).toEqual(['block', true]);
  });

  it('reports changes, and shows the notice while a group is hidden', () => {
    const { builder, state, find, onHiddenReturnsChange, onExcludeOverlapChange } = setup({
      hasReturnAttributes: true,
      hasOverlapFlag: true,
    });
    const notice = find('.lidar-return-filter-notice');
    expect(notice.style.display).toBe('none');

    find('#lidar-return-first').click();
    expect(onHiddenReturnsChange).toHaveBeenCalledWith(['first']);
    find('#lidar-exclude-overlap-checkbox').click();
    expect(onExcludeOverlapChange).toHaveBeenCalledWith(true);

    builder.updateState({ ...state, hiddenReturns: new Set(['last']) });
    expect(find<HTMLInputElement>('#lidar-return-last').checked).toBe(false);
    expect(find<HTMLInputElement>('#lidar-return-first').checked).toBe(true);
    expect(notice.style.display).toBe('block');
  });
});
