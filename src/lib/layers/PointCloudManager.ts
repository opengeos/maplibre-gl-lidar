import { PointCloudLayer } from '@deck.gl/layers';
import type { PickingInfo } from '@deck.gl/core';
import { COORDINATE_SYSTEM } from '@deck.gl/core';
import type { DeckOverlay } from '../core/DeckOverlay';
import type { PointCloudData, PointNodeRange } from '../loaders/types';
import type {
  ColorScheme,
  PointCloudBounds,
  ColormapName,
  ColorRangeConfig,
  ReturnGroup,
} from '../core/types';
import type { PointCloudLayerOptions, PickedPointInfo, PointCloudStyleOverride } from './types';
import {
  type ColorResult,
  ColorSchemeProcessor,
  getAttributeValues,
  getAvailableClassifications,
  getSchemeFilterValues,
} from '../colorizers/ColorScheme';
import { computePercentileBounds } from '../utils/helpers';
import { forgetIsolatedPoints } from '../utils/isolated-points';
import { createPointFilter, hasOverlapFlag, hasReturnAttributes } from '../utils/point-filters';

// Web Mercator ground resolution at zoom 0 (meters/pixel at the equator) for a 512px tile.
const WEB_MERCATOR_METERS_PER_PIXEL_AT_ZOOM_0 = 78271.51696402048;

/**
 * Converts a pixel size at `referenceZoom` into meters.
 */
function pointSizeMeters(
  sizePixels: number,
  referenceZoom: number,
  latitudeDeg: number,
  minMeters: number
): number {
  const metersPerPixel =
    (WEB_MERCATOR_METERS_PER_PIXEL_AT_ZOOM_0 * Math.cos((latitudeDeg * Math.PI) / 180)) /
    2 ** referenceZoom;
  return Math.max(sizePixels * metersPerPixel, minMeters);
}

/**
 * Internal point cloud data with computed colors
 */
interface ManagedPointCloud {
  id: string;
  data: PointCloudData;
  colors: Uint8Array;
  coordinateOrigin: [number, number, number]; // [lng, lat, 0] center point
  /** Per-layer visibility (default: true) */
  visible: boolean;
  /** Per-layer opacity override (null means use global) */
  opacityOverride: number | null;
  /** Number of deck.gl chunk layers currently created for this point cloud */
  chunkCount: number;
  /** Full range of the gradient-colored values, if the current scheme yielded one */
  dataBounds?: { min: number; max: number };
  /** Per-cloud style overrides (null means use the manager-wide options) */
  styleOverride: PointCloudStyleOverride | null;
}

/** The style fields whose change requires recomputing a cloud's colors. */
const COLOR_OVERRIDE_KEYS = ['colorScheme', 'colormap', 'colorRange'] as const;

/**
 * Clouds drawn and styled as one, e.g. the open tiles of a virtual point cloud.
 * They share visibility, opacity, style and the elevation or intensity range
 * their colors span.
 */
interface PointCloudGroup {
  members: Set<string>;
  visible: boolean;
  opacityOverride: number | null;
  styleOverride: PointCloudStyleOverride | null;
  /** Shared color bounds, or null until computed */
  bounds: { min: number; max: number } | null;
  /** Whether a member had intensities when the bounds were last refreshed */
  hasIntensity: boolean;
}

/** Most values sampled to find a group's shared color bounds. */
const GROUP_SAMPLE_SIZE = 100_000;

/**
 * Manages deck.gl PointCloudLayer instances for visualization.
 */
export class PointCloudManager {
  private _deckOverlay: DeckOverlay;
  private _pointClouds: Map<string, ManagedPointCloud>;
  private _options: PointCloudLayerOptions;
  private _colorProcessor: ColorSchemeProcessor;
  private _groups = new Map<string, PointCloudGroup>();
  /** Member cloud id to its group id */
  private _groupOf = new Map<string, string>();
  private _lastComputedBounds?: { min: number; max: number };
  /** Color bounds of each cloud that follows the manager-wide color settings */
  private _globalColorBounds = new Map<string, { min: number; max: number }>();

  constructor(deckOverlay: DeckOverlay, options: Partial<PointCloudLayerOptions> = {}) {
    this._deckOverlay = deckOverlay;
    this._pointClouds = new Map();
    this._colorProcessor = new ColorSchemeProcessor();
    this._options = {
      pointSize: options.pointSize ?? 2,
      pointSizeReferenceZoom: options.pointSizeReferenceZoom,
      minPointSizeMeters: options.minPointSizeMeters ?? 0,
      opacity: options.opacity ?? 1.0,
      colorScheme: options.colorScheme ?? 'elevation',
      usePercentile: options.usePercentile ?? true,
      colormap: options.colormap ?? 'viridis',
      colorRange: options.colorRange,
      elevationRange: options.elevationRange ?? null,
      filterRange: options.filterRange ?? null,
      hiddenReturns: options.hiddenReturns,
      excludeOverlap: options.excludeOverlap ?? false,
      excludeNoise: options.excludeNoise ?? false,
      isolationDistance: options.isolationDistance ?? null,
      pickable: options.pickable ?? false,
      zOffset: options.zOffset ?? 0,
      classificationStyles: options.classificationStyles,
      onHover: options.onHover,
      onClick: options.onClick,
    };
  }

  /**
   * Sets the hover callback.
   *
   * @param callback - Function called when a point is hovered
   */
  setOnHover(callback: ((info: PickedPointInfo | null) => void) | undefined): void {
    this._options.onHover = callback;
  }

  /**
   * Computes a point cloud's colors with its effective style (its overrides on
   * top of the manager-wide options). Only clouds that follow the manager-wide
   * color settings update the bounds reported for the colorbar.
   */
  private _computeColors(
    id: string,
    data: PointCloudData,
    override: PointCloudStyleOverride | null
  ): ColorResult {
    const group = this._groups.get(this._groupOf.get(id) ?? '');
    // An intensity range means nothing to a member colored by elevation for
    // want of intensities.
    const unshared =
      !!group &&
      (override?.colorScheme ?? this._options.colorScheme) === 'intensity' &&
      !data.hasIntensity &&
      this._groupHasIntensity(group);
    const shared = unshared ? undefined : group?.bounds;
    const result = this._colorProcessor.getColorsWithBounds(
      data,
      override?.colorScheme ?? this._options.colorScheme,
      {
        usePercentile: this._options.usePercentile,
        colormap: override?.colormap ?? this._options.colormap,
        colorRange: shared
          ? {
              mode: 'absolute',
              percentileLow: 2,
              percentileHigh: 98,
              absoluteMin: shared.min,
              absoluteMax: shared.max,
            }
          : override?.colorRange ?? this._options.colorRange,
        hiddenClassifications: this._options.hiddenClassifications,
        classificationStyles: this._options.classificationStyles,
      },
    );
    const followsGlobalColors = !override || COLOR_OVERRIDE_KEYS.every((key) => override[key] === undefined);
    if (result.bounds && followsGlobalColors) {
      this._lastComputedBounds = result.bounds;
      this._globalColorBounds.set(id, result.bounds);
    } else if (this._globalColorBounds.delete(id)) {
      this._reselectBounds();
    }
    return result;
  }

  /**
   * Points the colorbar bounds at the most recent cloud that still follows the
   * manager-wide colors, or clears them when none does. Called when a cloud
   * stops supplying bounds (removed, or given a color override).
   */
  private _reselectBounds(): void {
    this._lastComputedBounds = [...this._globalColorBounds.values()].pop();
  }

  /**
   * Adds a point cloud to the visualization.
   *
   * @param id - Unique identifier for the point cloud
   * @param data - Point cloud data (positions are already offsets from coordinateOrigin)
   * @param style - Optional style overrides for this point cloud only
   */
  addPointCloud(id: string, data: PointCloudData, style?: PointCloudStyleOverride): void {
    const styleOverride = normalizeStyleOverride(style);
    const result = this._computeColors(id, data, styleOverride);

    // Use the coordinate origin from the data - positions are already stored as offsets
    const coordinateOrigin = data.coordinateOrigin;

    this._pointClouds.set(id, {
      id,
      data,
      colors: result.colors,
      coordinateOrigin,
      visible: true,
      opacityOverride: null,
      chunkCount: 0,
      dataBounds: result.dataBounds,
      styleOverride,
    });
    this._createLayer(id);
  }

  /**
   * Updates an existing point cloud with new data.
   * Used for streaming/incremental loading where points are added over time.
   *
   * @param id - Unique identifier for the point cloud
   * @param data - Updated point cloud data
   */
  updatePointCloud(id: string, data: PointCloudData): void {
    forgetIsolatedPoints(data);
    const existing = this._pointClouds.get(id);

    if (!data.positions || data.pointCount === 0) {
      if (existing) {
        this._pointClouds.set(id, {
          id,
          data,
          colors: new Uint8Array(0),
          coordinateOrigin: data.coordinateOrigin,
          visible: existing.visible,
          opacityOverride: existing.opacityOverride,
          chunkCount: existing.chunkCount,
          styleOverride: existing.styleOverride,
        });
        if (this._globalColorBounds.delete(id)) this._reselectBounds();
        this._createLayer(id);
      }
      return;
    }

    if (existing) {
      // Recalculate colors for new data
      const result = this._computeColors(id, data, existing.styleOverride);
      // The most recently updated cloud comes last, for _reselectBounds()
      const colorBounds = this._globalColorBounds.get(id);
      if (colorBounds) {
        this._globalColorBounds.delete(id);
        this._globalColorBounds.set(id, colorBounds);
      }
      this._pointClouds.set(id, {
        id,
        data,
        colors: result.colors,
        coordinateOrigin: data.coordinateOrigin,
        visible: existing.visible,
        opacityOverride: existing.opacityOverride,
        chunkCount: existing.chunkCount,
        dataBounds: result.dataBounds,
        styleOverride: existing.styleOverride,
      });

      // Recreate layers with new data
      this._createLayer(id);
    } else {
      // New point cloud - use existing addPointCloud
      this.addPointCloud(id, data);
    }
  }

  /**
   * Gets the current point count for a point cloud.
   *
   * @param id - Point cloud ID
   * @returns Point count or 0 if not found
   */
  getPointCount(id: string): number {
    return this._pointClouds.get(id)?.data.pointCount || 0;
  }

  /**
   * Removes a point cloud from the visualization.
   *
   * @param id - ID of the point cloud to remove
   * @returns True when the cloud was in a group and removing it moved the
   *   group's shared color bounds (recoloring the rest) or the bounds from
   *   {@link getLastComputedBounds}
   */
  removePointCloud(id: string): boolean {
    const group = this._groups.get(id);
    if (group) {
      // Dropped first, so the members left are not recolored one by one.
      this._groups.delete(id);
      for (const memberId of [...group.members]) this.removePointCloud(memberId);
      return false;
    }
    const groupId = this._groupOf.get(id);
    if (groupId !== undefined) {
      this._groups.get(groupId)?.members.delete(id);
      this._groupOf.delete(id);
    }
    const pc = this._pointClouds.get(id);
    if (pc) {
      // Remove all chunk layers
      for (let chunk = 0; chunk < pc.chunkCount; chunk++) {
        this._deckOverlay.removeLayer(`pointcloud-${id}-chunk${chunk}`);
      }
    }
    this._pointClouds.delete(id);
    const selected = this._lastComputedBounds;
    if (this._globalColorBounds.delete(id)) this._reselectBounds();

    const owner = groupId === undefined ? undefined : this._groups.get(groupId);
    if (!owner) return false;
    const moved = this._refreshGroupBounds(owner);
    if (moved) {
      for (const memberId of owner.members) {
        this._recolor(memberId);
        this._createLayer(memberId);
      }
    }
    const current = this._lastComputedBounds;
    return moved || current?.min !== selected?.min || current?.max !== selected?.max;
  }

  /**
   * Checks if a point cloud exists.
   *
   * @param id - Point cloud ID
   * @returns True if exists
   */
  hasPointCloud(id: string): boolean {
    return this._pointClouds.has(id);
  }

  /**
   * Gets all point cloud IDs.
   *
   * @returns Array of point cloud IDs
   */
  getPointCloudIds(): string[] {
    const ids = Array.from(this._pointClouds.keys()).filter((id) => !this._groupOf.has(id));
    return [...ids, ...this._groups.keys()];
  }

  /**
   * Starts a group of clouds that are drawn and styled as one. The group's id
   * works with the per-cloud visibility, opacity and style methods and with
   * {@link removePointCloud}.
   *
   * @param groupId - Unique identifier for the group
   */
  addGroup(groupId: string): void {
    this._groups.set(groupId, {
      members: new Set(),
      visible: true,
      opacityOverride: null,
      styleOverride: null,
      bounds: null,
      hasIntensity: false,
    });
  }

  /**
   * Adds or updates one cloud of a group.
   *
   * @param groupId - The group, from {@link addGroup}
   * @param memberId - Unique identifier for the cloud within the manager
   * @param data - Point cloud data
   */
  updateGroupMember(groupId: string, memberId: string, data: PointCloudData): void {
    const group = this._groups.get(groupId);
    if (!group) return;
    forgetIsolatedPoints(data);
    const existing = this._pointClouds.get(memberId);
    group.members.add(memberId);
    this._groupOf.set(memberId, groupId);
    this._pointClouds.set(memberId, {
      id: memberId,
      data,
      colors: new Uint8Array(0),
      coordinateOrigin: data.coordinateOrigin,
      visible: group.visible,
      opacityOverride: group.opacityOverride,
      chunkCount: existing?.chunkCount ?? 0,
      styleOverride: group.styleOverride,
    });

    // Recolor the other members only when the shared bounds really move.
    const moved = this._refreshGroupBounds(group);
    for (const id of moved ? group.members : [memberId]) {
      this._recolor(id);
      this._createLayer(id);
    }
  }

  /**
   * Recomputes a group's shared bounds, keeping the old ones while they are
   * within 2% of the new.
   *
   * @returns Whether they moved, or the group gained or lost its intensities
   *   (which decides who shares them), so every member needs new colors
   */
  private _refreshGroupBounds(group: PointCloudGroup): boolean {
    const previous = group.bounds;
    const next = this._computeGroupBounds(group);
    const tolerance = previous ? (previous.max - previous.min) * 0.02 : 0;
    const hasIntensity = this._groupHasIntensity(group);
    const moved =
      hasIntensity !== group.hasIntensity ||
      !previous ||
      !next ||
      Math.abs(next.min - previous.min) > tolerance ||
      Math.abs(next.max - previous.max) > tolerance;
    if (moved) group.bounds = next;
    group.hasIntensity = hasIntensity;
    return moved;
  }

  private _groupHasIntensity(group: PointCloudGroup): boolean {
    return [...group.members].some((id) => this._pointClouds.get(id)?.data.hasIntensity);
  }

  private _recolor(id: string): void {
    const pc = this._pointClouds.get(id);
    if (!pc) return;
    const result =
      pc.data.pointCount > 0 ? this._computeColors(id, pc.data, pc.styleOverride) : undefined;
    this._pointClouds.set(id, {
      ...pc,
      colors: result?.colors ?? new Uint8Array(0),
      dataBounds: result?.dataBounds,
    });
  }

  /**
   * The range the colors of a group's members span: the user's absolute range
   * when set, otherwise percentiles of a sample of all their points. Null for
   * color schemes that have no range.
   */
  private _computeGroupBounds(group: PointCloudGroup): { min: number; max: number } | null {
    const scheme = group.styleOverride?.colorScheme ?? this._options.colorScheme;
    if (scheme === 'classification' || scheme === 'rgb') return null;
    const range = group.styleOverride?.colorRange ?? this._options.colorRange;
    const absolute = range?.mode === 'absolute' ? range : undefined;
    if (absolute?.absoluteMin !== undefined && absolute.absoluteMax !== undefined) {
      return { min: absolute.absoluteMin, max: absolute.absoluteMax };
    }

    const full = !range && !this._options.usePercentile;
    const attribute = typeof scheme === 'string' ? undefined : scheme.attribute;
    if (full && typeof scheme !== 'string' && scheme.domain) {
      return { min: scheme.domain[0], max: scheme.domain[1] };
    }

    const clouds = [...group.members]
      .map((id) => this._pointClouds.get(id)?.data)
      .filter((data): data is PointCloudData => !!data && data.pointCount > 0);
    // Members without intensities have a zero-filled array; as the colorizer
    // does, go by elevation when there are none to sample.
    const byIntensity = scheme === 'intensity' && this._groupHasIntensity(group);
    // Members without the colored attribute are drawn in a neutral color, so
    // they add nothing to the range.
    const sampled = clouds.filter((data) =>
      attribute
        ? getAttributeValues(data, attribute) !== undefined
        : !byIntensity || data.hasIntensity
    );
    // A streamed cloud's buffers also hold zeroed space for nodes still being
    // downloaded; only the loaded runs are real points.
    const runs = sampled.flatMap((data) =>
      (data.nodeRanges ?? [{ start: 0, count: data.pointCount }]).map((range) => ({
        data,
        ...range,
      }))
    );
    const total = runs.reduce((sum, run) => sum + run.count, 0);
    if (total === 0) return null;

    const stride = Math.ceil(total / GROUP_SAMPLE_SIZE);
    const takeSample = (step: number, keepEvery: number): number[] => {
      const values: number[] = [];
      let valid = 0;
      for (const { data, start, count } of runs) {
        const source = attribute
          ? getAttributeValues(data, attribute)
          : byIntensity
            ? data.intensities
            : undefined;
        for (let i = start; i < start + count; i += step) {
          const value = source ? source[i] : data.positions[i * 3 + 2];
          if (!Number.isNaN(value) && valid++ % keepEvery === 0) values.push(value);
        }
      }
      return values;
    };
    let sample = takeSample(stride, 1);
    // The stride may have hit only no-data; look at every point before giving up
    if (sample.length === 0 && stride > 1) sample = takeSample(1, stride);
    if (sample.length === 0) return null;

    if (absolute) {
      // Only the end the user left open comes from the data.
      const data = computePercentileBounds(sample, 0, 100);
      return { min: absolute.absoluteMin ?? data.min, max: absolute.absoluteMax ?? data.max };
    }

    return computePercentileBounds(
      sample,
      full ? 0 : range?.percentileLow ?? 2,
      full ? 100 : range?.percentileHigh ?? 98,
    );
  }

  /**
   * Gets the bounds of a point cloud.
   *
   * @param id - Point cloud ID
   * @returns Bounds or undefined if not found
   */
  getPointCloudBounds(id: string): PointCloudBounds | undefined {
    return this._pointClouds.get(id)?.data.bounds;
  }

  /**
   * Updates styling options for all point clouds.
   *
   * @param options - New style options
   */
  updateStyle(options: Partial<PointCloudLayerOptions>): void {
    const colorSchemeChanged = options.colorScheme !== undefined &&
      options.colorScheme !== this._options.colorScheme;
    const percentileChanged = options.usePercentile !== undefined &&
      options.usePercentile !== this._options.usePercentile;
    const colormapChanged = options.colormap !== undefined &&
      options.colormap !== this._options.colormap;
    const colorRangeChanged = options.colorRange !== undefined;
    const hiddenClassificationsChanged = options.hiddenClassifications !== undefined;
    const classificationStylesChanged = options.classificationStyles !== undefined;

    this._options = { ...this._options, ...options };

    // If color-related settings changed, recompute colors
    if (
      colorSchemeChanged ||
      percentileChanged ||
      colormapChanged ||
      colorRangeChanged ||
      hiddenClassificationsChanged ||
      classificationStylesChanged
    ) {
      // Drop bounds from the previous settings, which may yield none (e.g. no
      // point cloud has the color-by attribute)
      this._lastComputedBounds = undefined;
      for (const group of this._groups.values()) group.bounds = this._computeGroupBounds(group);
      for (const [id, pc] of this._pointClouds) {
        const result = this._computeColors(id, pc.data, pc.styleOverride);
        this._pointClouds.set(id, { ...pc, colors: result.colors, dataBounds: result.dataBounds });
      }
    }

    // Recreate all layers with new options
    this._updateAllLayers();
  }

  /**
   * Sets the point size.
   *
   * @param size - Point size in pixels (at `pointSizeReferenceZoom` when set)
   */
  setPointSize(size: number): void {
    this.updateStyle({ pointSize: size });
  }

  /**
   * Sets the global opacity for all point clouds.
   * This also clears any per-layer opacity overrides so the global value takes effect.
   *
   * @param opacity - Opacity value (0-1)
   */
  setOpacity(opacity: number): void {
    // Clear all per-layer opacity overrides so global opacity takes effect
    for (const [id, pc] of this._pointClouds) {
      if (pc.opacityOverride !== null) {
        this._pointClouds.set(id, { ...pc, opacityOverride: null });
      }
    }
    for (const group of this._groups.values()) group.opacityOverride = null;
    this.updateStyle({ opacity });
  }

  /**
   * Sets the color scheme.
   *
   * @param scheme - Color scheme to apply
   */
  setColorScheme(scheme: ColorScheme): void {
    this.updateStyle({ colorScheme: scheme });
  }

  /**
   * Sets whether to use percentile range for elevation/intensity coloring.
   *
   * @param usePercentile - Whether to use percentile range (2-98%)
   */
  setUsePercentile(usePercentile: boolean): void {
    this.updateStyle({ usePercentile });
  }

  /**
   * Sets the colormap for elevation/intensity coloring.
   *
   * @param colormap - Colormap name
   */
  setColormap(colormap: ColormapName): void {
    this.updateStyle({ colormap });
  }

  /**
   * Sets the color range configuration.
   *
   * @param colorRange - Color range configuration
   */
  setColorRange(colorRange: ColorRangeConfig): void {
    this.updateStyle({ colorRange });
  }

  /**
   * Sets the elevation range filter.
   *
   * @param range - [min, max] elevation or null to disable
   */
  setElevationRange(range: [number, number] | null): void {
    this.updateStyle({ elevationRange: range });
  }

  /**
   * Sets the range filter, excluding points whose value for the current
   * color scheme falls outside [min, max].
   *
   * @param range - [min, max] or null to disable
   */
  setFilterRange(range: [number, number] | null): void {
    this.updateStyle({ filterRange: range });
  }

  /**
   * Sets the return filter.
   *
   * @param hidden - Return groups to leave out
   */
  setHiddenReturns(hidden: ReadonlySet<ReturnGroup>): void {
    this.updateStyle({ hiddenReturns: hidden });
  }

  /**
   * Sets whether overlap points are left out.
   *
   * @param exclude - Whether to leave out overlap points
   */
  setExcludeOverlap(exclude: boolean): void {
    this.updateStyle({ excludeOverlap: exclude });
  }

  /**
   * Sets whether noise points are left out.
   *
   * @param exclude - Whether to leave out noise points
   */
  setExcludeNoise(exclude: boolean): void {
    this.updateStyle({ excludeNoise: exclude });
  }

  /**
   * Sets the isolated point filter.
   *
   * @param distance - Distance in meters within which points need neighbors, or
   *   null to disable
   */
  setIsolationDistance(distance: number | null): void {
    this.updateStyle({ isolationDistance: distance });
  }

  /**
   * Gets the classification codes present in the loaded point clouds.
   *
   * @returns Set of classification codes
   */
  getAvailableClassifications(): Set<number> {
    const codes = new Set<number>();
    for (const { data } of this._pointClouds.values()) {
      for (const code of getAvailableClassifications(data)) codes.add(code);
    }
    return codes;
  }

  /**
   * Gets which point attributes the return and overlap filters can use.
   *
   * @returns Whether any point cloud has return attributes, and an overlap flag
   */
  getFilterAttributes(): { returns: boolean; overlap: boolean } {
    const clouds = [...this._pointClouds.values()];
    return {
      returns: clouds.some((pc) => hasReturnAttributes(pc.data)),
      overlap: clouds.some((pc) => hasOverlapFlag(pc.data)),
    };
  }

  /**
   * Sets whether points are pickable (enables hover/click interactions).
   *
   * @param pickable - Whether points should be pickable
   */
  setPickable(pickable: boolean): void {
    this.updateStyle({ pickable });
  }

  /**
   * Sets the Z offset for vertical adjustment.
   *
   * @param offset - Z offset in meters
   */
  setZOffset(offset: number): void {
    this.updateStyle({ zOffset: offset });
  }

  /**
   * Sets the hidden classifications for filtering.
   *
   * @param hidden - Set of classification codes to hide
   */
  setHiddenClassifications(hidden: Set<number>): void {
    this.updateStyle({ hiddenClassifications: hidden });
  }

  /**
   * Sets visibility for a specific point cloud.
   *
   * @param id - Point cloud ID
   * @param visible - Whether the point cloud should be visible
   */
  setPointCloudVisibility(id: string, visible: boolean): void {
    const group = this._groups.get(id);
    if (group) {
      group.visible = visible;
      for (const memberId of group.members) this.setPointCloudVisibility(memberId, visible);
      return;
    }
    const pc = this._pointClouds.get(id);
    if (pc) {
      this._pointClouds.set(id, { ...pc, visible });
      this._createLayer(id);
    }
  }

  /**
   * Gets visibility for a specific point cloud.
   *
   * @param id - Point cloud ID
   * @returns Whether the point cloud is visible, or undefined if not found
   */
  getPointCloudVisibility(id: string): boolean | undefined {
    const group = this._groups.get(id);
    if (group) return group.visible;
    return this._pointClouds.get(id)?.visible;
  }

  /**
   * Sets opacity for a specific point cloud.
   *
   * @param id - Point cloud ID
   * @param opacity - Opacity value (0-1), or null to use global opacity
   */
  setPointCloudOpacity(id: string, opacity: number | null): void {
    const group = this._groups.get(id);
    if (group) {
      group.opacityOverride = opacity;
      for (const memberId of group.members) this.setPointCloudOpacity(memberId, opacity);
      return;
    }
    const pc = this._pointClouds.get(id);
    if (pc) {
      this._pointClouds.set(id, { ...pc, opacityOverride: opacity });
      this._createLayer(id);
    }
  }

  /**
   * Gets opacity for a specific point cloud.
   *
   * @param id - Point cloud ID
   * @returns Opacity value (0-1), or undefined if not found
   */
  getPointCloudOpacity(id: string): number | undefined {
    const group = this._groups.get(id);
    if (group) return group.opacityOverride ?? this._options.opacity;
    const pc = this._pointClouds.get(id);
    if (!pc) return undefined;
    return pc.opacityOverride ?? this._options.opacity;
  }

  /**
   * Sets style overrides for one point cloud, replacing any it had. Fields left
   * unset follow the manager-wide options, so `setPointCloudStyle(id, null)`
   * (or `{}`) makes the cloud follow them entirely again. Colors are only
   * recomputed when a color setting changed.
   *
   * @param id - Point cloud ID
   * @param style - The overrides, or null to clear them
   */
  setPointCloudStyle(id: string, style: PointCloudStyleOverride | null): void {
    const group = this._groups.get(id);
    if (group) {
      group.styleOverride = normalizeStyleOverride(style);
      for (const memberId of group.members) {
        const member = this._pointClouds.get(memberId)!;
        this._pointClouds.set(memberId, { ...member, styleOverride: group.styleOverride });
      }
      group.bounds = this._computeGroupBounds(group);
      for (const memberId of group.members) {
        this._recolor(memberId);
        this._createLayer(memberId);
      }
      this._reselectBounds();
      return;
    }
    const pc = this._pointClouds.get(id);
    if (!pc) return;
    const styleOverride = normalizeStyleOverride(style);
    const colorsChanged = !sameColorOverrides(pc.styleOverride, styleOverride);
    const result = colorsChanged ? this._computeColors(id, pc.data, styleOverride) : undefined;
    this._pointClouds.set(id, {
      ...pc,
      styleOverride,
      colors: result ? result.colors : pc.colors,
      dataBounds: result ? result.dataBounds : pc.dataBounds,
    });
    if (colorsChanged && !this._globalColorBounds.has(id)) this._reselectBounds();
    this._createLayer(id);
  }

  /**
   * Gets the style overrides of one point cloud.
   *
   * @param id - Point cloud ID
   * @returns A copy of the overrides (empty when the cloud follows the
   *   manager-wide options), or undefined if not found
   */
  getPointCloudStyle(id: string): PointCloudStyleOverride | undefined {
    const group = this._groups.get(id);
    if (group) return cloneStyleOverride(group.styleOverride) ?? {};
    const pc = this._pointClouds.get(id);
    if (!pc) return undefined;
    return cloneStyleOverride(pc.styleOverride) ?? {};
  }

  /**
   * Clears all point clouds.
   */
  clear(): void {
    for (const [id, pc] of this._pointClouds) {
      // Remove all chunk layers
      for (let chunk = 0; chunk < pc.chunkCount; chunk++) {
        this._deckOverlay.removeLayer(`pointcloud-${id}-chunk${chunk}`);
      }
    }
    this._pointClouds.clear();
    this._groups.clear();
    this._groupOf.clear();
    this._globalColorBounds.clear();
    this._lastComputedBounds = undefined;
  }

  /**
   * Gets the current options.
   */
  getOptions(): PointCloudLayerOptions {
    return { ...this._options };
  }

  /**
   * Gets the live data of a loaded point cloud. The arrays are the ones the
   * layers render from (for a streamed cloud, views of the loader's buffers),
   * so in-place edits such as reclassification show after {@link refreshColors}.
   *
   * @param id - Point cloud id
   * @returns The data, or null when no such cloud is loaded
   */
  getPointCloudData(id: string): PointCloudData | null {
    return this._pointClouds.get(id)?.data ?? null;
  }

  /**
   * Recomputes every cloud's colours from its current data and rebuilds the
   * layers. Call after editing point attributes (e.g. classifications) in place.
   */
  refreshColors(): void {
    for (const { data } of this._pointClouds.values()) forgetIsolatedPoints(data);
    this.updateStyle({ hiddenClassifications: this._options.hiddenClassifications ?? new Set() });
  }

  /**
   * Gets the last computed color bounds.
   * Used for displaying accurate colorbar min/max values.
   */
  getLastComputedBounds(): { min: number; max: number } | undefined {
    return this._lastComputedBounds;
  }

  /**
   * Gets the full range of the gradient-colored values across the point clouds
   * on the manager-wide color scheme. Used as the slider range for absolute
   * color range controls.
   *
   * @returns The combined range, or undefined if no point cloud yielded one
   */
  getDataBounds(): { min: number; max: number } | undefined {
    let bounds: { min: number; max: number } | undefined;
    for (const pc of this._pointClouds.values()) {
      if (pc.dataBounds && pc.styleOverride?.colorScheme === undefined) {
        bounds = bounds
          ? {
              min: Math.min(bounds.min, pc.dataBounds.min),
              max: Math.max(bounds.max, pc.dataBounds.max),
            }
          : pc.dataBounds;
      }
    }
    return bounds;
  }

  /**
   * Gets merged point cloud data from all loaded point clouds.
   * Used for cross-section profile extraction.
   *
   * @returns Merged point cloud data or null if no data loaded
   */
  getMergedPointCloudData(): PointCloudData | null {
    if (this._pointClouds.size === 0) return null;

    // If only one point cloud, return it directly
    if (this._pointClouds.size === 1) {
      const [first] = this._pointClouds.values();
      return first.data;
    }

    // Merge multiple point clouds
    // Calculate total point count
    let totalPoints = 0;
    for (const pc of this._pointClouds.values()) {
      totalPoints += pc.data.pointCount;
    }

    if (totalPoints === 0) return null;

    // Use the first point cloud's coordinate origin
    const [firstPc] = this._pointClouds.values();
    const originLng = firstPc.coordinateOrigin[0];
    const originLat = firstPc.coordinateOrigin[1];

    // Allocate merged arrays
    const positions = new Float32Array(totalPoints * 3);
    const intensities = new Float32Array(totalPoints);
    const classifications = new Uint8Array(totalPoints);
    const nodeRanges: PointNodeRange[] = [];

    let offset = 0;
    for (const pc of this._pointClouds.values()) {
      const data = pc.data;
      const count = data.pointCount;

      // Adjust positions to common origin
      const dLng = pc.coordinateOrigin[0] - originLng;
      const dLat = pc.coordinateOrigin[1] - originLat;

      for (let i = 0; i < count; i++) {
        positions[(offset + i) * 3] = data.positions[i * 3] + dLng;
        positions[(offset + i) * 3 + 1] = data.positions[i * 3 + 1] + dLat;
        positions[(offset + i) * 3 + 2] = data.positions[i * 3 + 2];
      }

      if (data.intensities) {
        intensities.set(data.intensities.subarray(0, count), offset);
      }

      if (data.classifications) {
        classifications.set(data.classifications.subarray(0, count), offset);
      }

      for (const range of data.nodeRanges ?? [{ key: pc.id, start: 0, count }]) {
        nodeRanges.push({ ...range, start: range.start + offset });
      }

      offset += count;
    }

    return {
      positions,
      coordinateOrigin: [originLng, originLat, 0],
      intensities,
      classifications,
      pointCount: totalPoints,
      bounds: firstPc.data.bounds,
      hasRGB: firstPc.data.hasRGB,
      hasIntensity: true,
      hasClassification: true,
      nodeRanges,
    };
  }

  /**
   * Creates a deck.gl layer for a point cloud.
   * Chunks large point clouds into multiple layers to avoid WebGL buffer limits.
   * Uses coordinateOrigin + LNGLAT_OFFSETS to maintain Float32 precision.
   * Applies the elevation, color scheme range, class, return, overlap, noise and
   * isolated point filters if set.
   */
  private _createLayer(id: string): void {
    const pc = this._pointClouds.get(id);
    if (!pc) return;

    const { data, colors, coordinateOrigin, visible, opacityOverride, styleOverride } = pc;
    const elevationRange = this._options.elevationRange;
    const filterRange = this._options.filterRange ?? null;
    const zOffset = styleOverride?.zOffset ?? this._options.zOffset ?? 0;
    const pointSize = styleOverride?.pointSize ?? this._options.pointSize;
    const layerOpacity = opacityOverride ?? this._options.opacity;

    // Remove existing chunk layers first.
    for (let chunk = 0; chunk < pc.chunkCount; chunk++) {
      this._deckOverlay.removeLayer(`pointcloud-${id}-chunk${chunk}`);
    }

    // If layer is not visible, don't create any layers
    if (!visible) {
      this._pointClouds.set(id, { ...pc, chunkCount: 0 });
      return;
    }

    // Build filtered indices list. Schemes without a continuous domain and
    // clouds without the values have nothing to filter by, so every point passes.
    // The range is in the manager-wide scheme's units, so per-cloud schemes are ignored.
    const filterValues = filterRange
      ? getSchemeFilterValues(data, this._options.colorScheme)
      : undefined;
    const pointFilter = createPointFilter(data, this._options);
    const filteredIndices: number[] = [];

    // Indices outside the loaded runs hold no real point.
    for (const { start, count } of data.nodeRanges ?? [{ start: 0, count: data.pointCount }]) {
      for (let i = start; i < start + count; i++) {
        const elevation = data.positions[i * 3 + 2];
        if (
          elevationRange !== null &&
          (elevation < elevationRange[0] || elevation > elevationRange[1])
        ) {
          continue;
        }
        if (
          filterRange !== null &&
          filterValues &&
          // Negated so that no-data (NaN) fails the filter
          !(filterValues[i] >= filterRange[0] && filterValues[i] <= filterRange[1])
        ) {
          continue;
        }
        if (pointFilter && !pointFilter(i)) continue;
        filteredIndices.push(i);
      }
    }

    // If no points pass the filter, don't create any layers
    if (filteredIndices.length === 0) {
      this._pointClouds.set(id, { ...pc, chunkCount: 0 });
      return;
    }

    // Chunk size - 1 million points per layer to stay within WebGL limits
    const CHUNK_SIZE = 1000000;
    const numChunks = Math.ceil(filteredIndices.length / CHUNK_SIZE);

    for (let chunk = 0; chunk < numChunks; chunk++) {
      const chunkStart = chunk * CHUNK_SIZE;
      const chunkEnd = Math.min(chunkStart + CHUNK_SIZE, filteredIndices.length);
      const chunkSize = chunkEnd - chunkStart;

      const chunkPositions = new Float32Array(chunkSize * 3);
      const chunkColors = new Uint8Array(chunkSize * 4);
      const originalIndices: number[] = [];

      for (let i = 0; i < chunkSize; i++) {
        const srcIdx = filteredIndices[chunkStart + i];
        originalIndices.push(srcIdx);

        chunkPositions[i * 3] = data.positions[srcIdx * 3];
        chunkPositions[i * 3 + 1] = data.positions[srcIdx * 3 + 1];
        // Apply Z offset to elevation
        chunkPositions[i * 3 + 2] = data.positions[srcIdx * 3 + 2] + zOffset;

        chunkColors[i * 4] = colors[srcIdx * 4];
        chunkColors[i * 4 + 1] = colors[srcIdx * 4 + 1];
        chunkColors[i * 4 + 2] = colors[srcIdx * 4 + 2];
        chunkColors[i * 4 + 3] = colors[srcIdx * 4 + 3];
      }

      // Describes the picked point of this chunk, or null for a miss.
      const pickedPoint = (info: PickingInfo): PickedPointInfo | null => {
        if (info.index >= 0 && info.picked && info.index < originalIndices.length) {
          const originalIndex = originalIndices[info.index];
          const pointInfo: PickedPointInfo = {
            pointCloudId: this._groupOf.get(id) ?? id,
            index: originalIndex,
            longitude: coordinateOrigin[0] + chunkPositions[info.index * 3],
            latitude: coordinateOrigin[1] + chunkPositions[info.index * 3 + 1],
            elevation: chunkPositions[info.index * 3 + 2],
            x: info.x,
            y: info.y,
          };

          if (data.intensities) {
            pointInfo.intensity = data.intensities[originalIndex];
          }

          if (data.classifications) {
            pointInfo.classification = data.classifications[originalIndex];
          }

          // Add RGB colors if available
          if (data.colors && data.hasRGB) {
            pointInfo.red = data.colors[originalIndex * 4];
            pointInfo.green = data.colors[originalIndex * 4 + 1];
            pointInfo.blue = data.colors[originalIndex * 4 + 2];
          }

          // Add all extra attributes dynamically
          if (data.extraAttributes) {
            const attributes: Record<string, number> = {};
            for (const [name, arr] of Object.entries(data.extraAttributes)) {
              if (arr && originalIndex < arr.length) {
                attributes[name] = arr[originalIndex];
              }
            }
            if (Object.keys(attributes).length > 0) {
              pointInfo.attributes = attributes;
            }
          }

          return pointInfo;
        }
        return null;
      };
      const handleHover = (info: PickingInfo) => {
        this._options.onHover?.(pickedPoint(info));
      };
      const handleClick = (info: PickingInfo) => {
        const point = pickedPoint(info);
        if (point) this._options.onClick?.(point);
      };

      // Create a unique data fingerprint to force deck.gl to update
      const elevationKey = elevationRange ? `${elevationRange[0]}-${elevationRange[1]}` : 'none';
      const filterKey = filterRange ? `${filterRange[0]}-${filterRange[1]}` : 'none';
      const classKey = [...(this._options.hiddenClassifications ?? [])].sort().join();
      const returnKey = [...(this._options.hiddenReturns ?? [])].sort().join();
      const overlapKey = this._options.excludeOverlap ?? false;
      const noiseKey = this._options.excludeNoise ?? false;
      const isolationKey = this._options.isolationDistance ?? 0;
      const zOffsetKey = zOffset;

      const layer = new PointCloudLayer({
        id: `pointcloud-${id}-chunk${chunk}`,
        coordinateSystem: COORDINATE_SYSTEM.LNGLAT_OFFSETS,
        coordinateOrigin: coordinateOrigin,
        data: {
          length: chunkSize,
          attributes: {
            getPosition: { value: chunkPositions, size: 3 },
            getColor: { value: chunkColors, size: 4 },
          },
        },
        ...this._getPointSizeProps(pointSize, coordinateOrigin[1]),
        opacity: layerOpacity,
        getNormal: [0, 0, 1],
        pickable: this._options.pickable,
        onHover: this._options.pickable ? handleHover : undefined,
        onClick: this._options.pickable ? handleClick : undefined,
        autoHighlight: this._options.pickable,
        highlightColor: [255, 255, 0, 200],
        // Force update when these values change
        updateTriggers: {
          getPosition: [elevationKey, filterKey, classKey, returnKey, overlapKey, noiseKey, isolationKey, zOffsetKey, chunkSize],
          getColor: [elevationKey, filterKey, classKey, returnKey, overlapKey, noiseKey, isolationKey, chunkSize, colors],
        },
      });

      this._deckOverlay.addLayer(`pointcloud-${id}-chunk${chunk}`, layer);
    }

    this._pointClouds.set(id, { ...pc, chunkCount: numChunks });
  }

  /**
   * Gets the deck.gl size props for a point size at the given latitude.
   */
  private _getPointSizeProps(
    pointSize: number,
    latitudeDeg: number
  ): { pointSize: number; sizeUnits: 'pixels' | 'meters' } {
    const { pointSizeReferenceZoom, minPointSizeMeters } = this._options;
    if (pointSizeReferenceZoom === undefined) {
      return { pointSize, sizeUnits: 'pixels' };
    }
    return {
      pointSize: pointSizeMeters(
        pointSize,
        pointSizeReferenceZoom,
        latitudeDeg,
        minPointSizeMeters ?? 0
      ),
      sizeUnits: 'meters',
    };
  }

  /**
   * Updates all layers with current options.
   */
  private _updateAllLayers(): void {
    for (const id of this._pointClouds.keys()) {
      this._createLayer(id);
    }
  }
}

/**
 * Drops unset fields from a style override, returning null when nothing is
 * overridden, so an empty override behaves exactly like no override.
 */
function normalizeStyleOverride(
  style: PointCloudStyleOverride | null | undefined,
): PointCloudStyleOverride | null {
  if (!style) return null;
  const entries = Object.entries(style).filter(([, value]) => value !== undefined);
  return entries.length ? cloneStyleOverride(Object.fromEntries(entries) as PointCloudStyleOverride) : null;
}

/**
 * Copies a style override, including its nested color settings, so the stored
 * override never shares mutable objects with a caller.
 */
function cloneStyleOverride(style: PointCloudStyleOverride | null): PointCloudStyleOverride | null {
  if (!style) return null;
  const copy = { ...style };
  if (style.colorRange) copy.colorRange = { ...style.colorRange };
  if (typeof style.colorScheme === 'object') {
    const { colors, domain } = style.colorScheme;
    copy.colorScheme = {
      ...style.colorScheme,
      ...(colors && { colors: [...colors] }),
      ...(domain && { domain: [domain[0], domain[1]] }),
    };
  }
  return copy;
}

/** Whether two overrides have the same color settings, compared by value. */
function sameColorOverrides(
  a: PointCloudStyleOverride | null,
  b: PointCloudStyleOverride | null,
): boolean {
  return COLOR_OVERRIDE_KEYS.every((key) => JSON.stringify(a?.[key]) === JSON.stringify(b?.[key]));
}
