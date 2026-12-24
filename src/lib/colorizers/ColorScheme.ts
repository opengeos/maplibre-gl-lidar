import type { AttributeArray, PointCloudData } from '../loaders/types';
import type { ColormapName, ColorRangeConfig, ColorScheme, ColorSchemeConfig } from '../core/types';
import type { ColorRamp, RGBColor } from './types';
import { computePercentileBounds } from '../utils/helpers';
import { COLORMAPS } from './Colormaps';
import { CLASSIFICATION_COLORS } from './classification-colors';

/**
 * Color for point clouds that lack the attribute a custom scheme colors by
 */
const MISSING_ATTRIBUTE_COLOR: RGBColor = [128, 128, 128];

/** Prefix for custom attribute schemes */
const ATTRIBUTE_OPTION_PREFIX = 'attr:';

export { CLASSIFICATION_COLORS };

/**
 * Per-code overrides of a classification's display name and colour, e.g. for
 * custom classes (ASPRS 64-255) an annotation tool defines.
 */
export type ClassificationStyles = Record<number, { name?: string; color?: [number, number, number] }>;

/**
 * The colour a classification code is drawn with.
 *
 * @param code - Classification code
 * @param styles - Optional per-code overrides
 * @returns RGB colour
 */
export function getClassificationColor(
  code: number,
  styles?: ClassificationStyles
): [number, number, number] {
  return styles?.[code]?.color ?? CLASSIFICATION_COLORS[code] ?? [128, 128, 128];
}

/**
 * Options for color generation
 */
export interface ColorOptions {
  /** Whether to use percentile range (2-98%) for elevation/intensity coloring (deprecated) */
  usePercentile?: boolean;
  /** Colormap to use for elevation/intensity coloring */
  colormap?: ColormapName;
  /** Configuration for color range mapping */
  colorRange?: ColorRangeConfig;
  /** Set of classification codes to hide (set alpha to 0) */
  hiddenClassifications?: Set<number>;
  /** Per-code classification name/colour overrides */
  classificationStyles?: ClassificationStyles;
}

/**
 * Result of color processing including computed bounds
 */
export interface ColorResult {
  /** The color array */
  colors: Uint8Array;
  /** The computed bounds used for coloring */
  bounds?: { min: number; max: number };
  /** Full range of the colored values, before any color range or percentile clipping */
  dataBounds?: { min: number; max: number };
}

/**
 * Processes point cloud data into color arrays based on color scheme.
 */
export class ColorSchemeProcessor {
  /** Last computed color bounds (for colorbar display) */
  private _lastComputedBounds?: { min: number; max: number };
  /** Whether the categorical-not-implemented warning has been logged */
  private _warnedCategorical = false;

  /**
   * Generates a color array for the point cloud based on the color scheme.
   *
   * @param data - Point cloud data
   * @param scheme - Color scheme to apply
   * @param options - Optional color generation options
   * @returns Uint8Array of RGBA colors (length = pointCount * 4)
   */
  getColors(data: PointCloudData, scheme: ColorScheme, options: ColorOptions = {}): Uint8Array {
    const result = this.getColorsWithBounds(data, scheme, options);
    return result.colors;
  }

  /**
   * Generates a color array and returns the computed bounds.
   *
   * @param data - Point cloud data
   * @param scheme - Color scheme to apply
   * @param options - Optional color generation options
   * @returns ColorResult containing colors and computed bounds
   */
  getColorsWithBounds(data: PointCloudData, scheme: ColorScheme, options: ColorOptions = {}): ColorResult {
    const colors = new Uint8Array(data.pointCount * 4);
    const colormap = options.colormap ?? 'viridis';
    const colorRange = options.colorRange;
    const usePercentile = options.usePercentile ?? true;

    if (typeof scheme === 'string') {
      switch (scheme) {
        case 'elevation':
          return this._colorByElevation(data, colors, colormap, colorRange, usePercentile);
        case 'intensity':
          return this._colorByIntensity(data, colors, colormap, colorRange, usePercentile);
        case 'classification':
          return {
            colors: this._colorByClassification(
              data,
              colors,
              options.hiddenClassifications,
              options.classificationStyles
            ),
          };
        case 'rgb':
          return { colors: this._colorByRGB(data, colors) };
        default:
          return this._colorByElevation(data, colors, colormap, colorRange, usePercentile);
      }
    } else {
      return this._colorByCustom(data, colors, scheme, colormap, colorRange, usePercentile);
    }
  }

  /**
   * Gets the last computed color bounds (for colorbar display).
   *
   * @returns The last computed bounds or undefined
   */
  getLastComputedBounds(): { min: number; max: number } | undefined {
    return this._lastComputedBounds;
  }

  /**
   * Computes the color bounds based on the configuration.
   *
   * @param values - Array of values to compute bounds for
   * @param dataBounds - Data bounds (min/max)
   * @param colorRange - Color range configuration
   * @param usePercentile - Legacy percentile flag
   * @returns Computed min and max bounds
   */
  private _computeBounds(
    values: ArrayLike<number>,
    dataBounds: { min: number; max: number },
    colorRange?: ColorRangeConfig,
    usePercentile?: boolean
  ): { min: number; max: number } {
    if (colorRange) {
      if (colorRange.mode === 'absolute') {
        return {
          min: colorRange.absoluteMin ?? dataBounds.min,
          max: colorRange.absoluteMax ?? dataBounds.max,
        };
      } else {
        // Percentile mode with configurable values
        const pLow = colorRange.percentileLow ?? 2;
        const pHigh = colorRange.percentileHigh ?? 98;
        return computePercentileBounds(values, pLow, pHigh);
      }
    } else if (usePercentile) {
      // Legacy behavior: 2-98% percentile
      return computePercentileBounds(values, 2, 98);
    } else {
      // Full range
      return dataBounds;
    }
  }

  /**
   * Colors points by elevation using the specified colormap.
   *
   * @param data - Point cloud data
   * @param colors - Output color array
   * @param colormap - Colormap name to use
   * @param colorRange - Color range configuration
   * @param usePercentile - Legacy percentile flag
   * @returns ColorResult with colors and computed bounds
   */
  private _colorByElevation(
    data: PointCloudData,
    colors: Uint8Array,
    colormap: ColormapName,
    colorRange?: ColorRangeConfig,
    usePercentile?: boolean
  ): ColorResult {
    // Guard against missing positions
    if (!data.positions || data.positions.length === 0) {
      return { colors };
    }

    // Extract Z values
    const zValues = getElevationValues(data);

    // Use the header bounds rather than scanning every Z value
    const dataBounds = {
      min: data.bounds?.minZ ?? 0,
      max: data.bounds?.maxZ ?? 1,
    };

    const ramp = COLORMAPS[colormap] || COLORMAPS.viridis;
    return this._colorByValues(data, colors, zValues, ramp, colorRange, usePercentile, dataBounds);
  }

  /**
   * Colors points by intensity using the specified colormap.
   *
   * @param data - Point cloud data
   * @param colors - Output color array
   * @param colormap - Colormap name to use
   * @param colorRange - Color range configuration
   * @param usePercentile - Legacy percentile flag
   * @returns ColorResult with colors and computed bounds
   */
  private _colorByIntensity(
    data: PointCloudData,
    colors: Uint8Array,
    colormap: ColormapName,
    colorRange?: ColorRangeConfig,
    usePercentile?: boolean
  ): ColorResult {
    if (!data.hasIntensity || !data.intensities) {
      // Fall back to elevation if no intensity data
      return this._colorByElevation(data, colors, colormap, colorRange, usePercentile);
    }

    const ramp = COLORMAPS[colormap] || COLORMAPS.gray;
    return this._colorByValues(data, colors, data.intensities, ramp, colorRange, usePercentile);
  }

  /**
   * Colors points by classification using ASPRS standard colors.
   *
   * @param data - Point cloud data
   * @param colors - Output color array
   * @param hiddenClassifications - Optional set of classification codes to hide (alpha=0)
   * @returns Color array
   */
  private _colorByClassification(
    data: PointCloudData,
    colors: Uint8Array,
    hiddenClassifications?: Set<number>,
    styles?: ClassificationStyles
  ): Uint8Array {
    if (!data.hasClassification || !data.classifications) {
      // Fall back to elevation if no classification data
      const result = this._colorByElevation(data, colors, 'viridis', undefined, true);
      return result.colors;
    }

    for (let i = 0; i < data.pointCount; i++) {
      const cls = data.classifications[i];
      const color = getClassificationColor(cls, styles);
      colors[i * 4] = color[0];
      colors[i * 4 + 1] = color[1];
      colors[i * 4 + 2] = color[2];
      // Set alpha to 0 if classification is hidden, otherwise 255
      colors[i * 4 + 3] = hiddenClassifications?.has(cls) ? 0 : 255;
    }
    return colors;
  }

  /**
   * Uses embedded RGB colors from the point cloud.
   *
   * @param data - Point cloud data
   * @param colors - Output color array
   * @returns Color array
   */
  private _colorByRGB(data: PointCloudData, colors: Uint8Array): Uint8Array {
    if (!data.hasRGB || !data.colors) {
      // Fall back to elevation if no RGB data
      const result = this._colorByElevation(data, colors, 'viridis', undefined, true);
      return result.colors;
    }

    // data.colors is stored as RGBA (4 bytes per point)
    for (let i = 0; i < data.pointCount; i++) {
      colors[i * 4] = data.colors[i * 4];
      colors[i * 4 + 1] = data.colors[i * 4 + 1];
      colors[i * 4 + 2] = data.colors[i * 4 + 2];
      colors[i * 4 + 3] = 255;
    }
    return colors;
  }

  /**
   * Applies a custom color scheme configuration, coloring by an arbitrary
   * point attribute.
   *
   * `categorical` configs are not implemented yet and are drawn as gradients,
   * with a one-time warning.
   *
   * @param data - Point cloud data
   * @param colors - Output color array
   * @param config - Custom color scheme config
   * @param colormap - Colormap name to use when the config has no colors
   * @param colorRange - Color range configuration
   * @param usePercentile - Legacy percentile flag
   * @returns ColorResult with colors and computed bounds
   */
  private _colorByCustom(
    data: PointCloudData,
    colors: Uint8Array,
    config: ColorSchemeConfig,
    colormap: ColormapName,
    colorRange?: ColorRangeConfig,
    usePercentile?: boolean
  ): ColorResult {
    if (config.type === 'categorical' && !this._warnedCategorical) {
      // Warn once; this runs for every streamed node
      this._warnedCategorical = true;
      console.warn('Categorical color schemes are not implemented; drawing as a gradient');
    }

    const values = getAttributeValues(data, config.attribute);
    const valueBounds = values ? computeValueBounds(getLoadedValues(data, values)) : undefined;
    if (!values || !valueBounds) {
      // This point cloud lacks the attribute (or has only no-data values). Draw
      // it in a neutral color, with no bounds, so it isn't mistaken for colored
      // data and the colorbar keeps the range of a cloud that has the attribute.
      for (let i = 0; i < data.pointCount; i++) {
        colors[i * 4] = MISSING_ATTRIBUTE_COLOR[0];
        colors[i * 4 + 1] = MISSING_ATTRIBUTE_COLOR[1];
        colors[i * 4 + 2] = MISSING_ATTRIBUTE_COLOR[2];
        colors[i * 4 + 3] = 255;
      }
      return { colors };
    }

    const ramp = getCustomColorRamp(config) ?? COLORMAPS[colormap] ?? COLORMAPS.viridis;
    const domain = config.domain ? { min: config.domain[0], max: config.domain[1] } : valueBounds;
    const result = this._colorByValues(
      data,
      colors,
      values,
      ramp,
      colorRange,
      usePercentile,
      domain
    );
    return { ...result, dataBounds: valueBounds };
  }

  /**
   * Colors points along a color ramp by per-point values. NaN values (no-data)
   * are drawn in the missing-attribute color.
   *
   * @param data - Point cloud data
   * @param colors - Output color array
   * @param values - Per-point values (length = data.pointCount)
   * @param ramp - Color ramp to interpolate
   * @param colorRange - Color range configuration
   * @param usePercentile - Legacy percentile flag
   * @param dataBounds - Range to color by default; computed from `values` when omitted
   * @returns ColorResult with colors, computed bounds and data bounds
   */
  private _colorByValues(
    data: PointCloudData,
    colors: Uint8Array,
    values: ArrayLike<number>,
    ramp: ColorRamp,
    colorRange?: ColorRangeConfig,
    usePercentile?: boolean,
    dataBounds?: { min: number; max: number }
  ): ColorResult {
    // Compute color bounds based on configuration
    const loaded = getLoadedValues(data, values);
    dataBounds ??= computeValueBounds(loaded) ?? { min: 0, max: 1 };
    const bounds = this._computeBounds(loaded, dataBounds, colorRange, usePercentile);
    this._lastComputedBounds = bounds;

    const { min, max } = bounds;
    const range = max - min || 1;

    for (let i = 0; i < data.pointCount; i++) {
      const value = values[i];
      const color = Number.isNaN(value)
        ? MISSING_ATTRIBUTE_COLOR
        : this._interpolateRamp(ramp, (value - min) / range);
      colors[i * 4] = color[0];
      colors[i * 4 + 1] = color[1];
      colors[i * 4 + 2] = color[2];
      colors[i * 4 + 3] = 255;
    }

    return { colors, bounds, dataBounds };
  }

  /**
   * Interpolates a color from a color ramp.
   *
   * @param ramp - Color ramp array
   * @param t - Interpolation parameter (0-1)
   * @returns Interpolated RGB color
   */
  private _interpolateRamp(ramp: ColorRamp, t: number): RGBColor {
    // Handle NaN or invalid t values
    if (!Number.isFinite(t)) {
      return ramp[0];
    }

    const clampedT = Math.max(0, Math.min(1, t));
    const idx = Math.min(
      Math.floor(clampedT * (ramp.length - 1)),
      ramp.length - 2
    );
    const localT = clampedT * (ramp.length - 1) - idx;

    return [
      Math.round(ramp[idx][0] + (ramp[idx + 1][0] - ramp[idx][0]) * localT),
      Math.round(ramp[idx][1] + (ramp[idx + 1][1] - ramp[idx][1]) * localT),
      Math.round(ramp[idx][2] + (ramp[idx + 1][2] - ramp[idx][2]) * localT),
    ];
  }
}

/**
 * Gets the name of a classification code.
 */
export function getClassificationName(code: number, styles?: ClassificationStyles): string {
  const custom = styles?.[code]?.name;
  if (custom) return custom;
  const names: Record<number, string> = {
    0: 'Never Classified',
    1: 'Unclassified',
    2: 'Ground',
    3: 'Low Vegetation',
    4: 'Medium Vegetation',
    5: 'High Vegetation',
    6: 'Building',
    7: 'Low Point (Noise)',
    8: 'Reserved',
    9: 'Water',
    10: 'Rail',
    11: 'Road Surface',
    12: 'Reserved',
    13: 'Wire - Guard',
    14: 'Wire - Conductor',
    15: 'Transmission Tower',
    16: 'Wire-Structure Connector',
    17: 'Bridge Deck',
    18: 'High Noise',
  };
  return names[code] || `Class ${code}`;
}

/**
 * Extracts the set of unique classification codes present in the point cloud data.
 *
 * @param data - Point cloud data
 * @returns Set of classification codes found in the data
 */
export function getAvailableClassifications(data: PointCloudData): Set<number> {
  const classifications = new Set<number>();
  if (data.hasClassification && data.classifications) {
    // Indices outside the loaded runs hold no real point.
    for (const { start, count } of data.nodeRanges ?? [{ start: 0, count: data.pointCount }]) {
      for (let i = start; i < start + count; i++) {
        classifications.add(data.classifications[i]);
      }
    }
  }
  return classifications;
}

/**
 * Converts a color scheme into a string domain key.
 */
export function colorSchemeToDomainKey(scheme: ColorScheme): string {
  return typeof scheme === 'string' ? scheme : `${ATTRIBUTE_OPTION_PREFIX}${scheme.attribute}`;
}

/**
 * Converts a domain key back into a gradient color scheme.
 */
export function domainKeyToColorScheme(value: string): ColorScheme {
  if (value.startsWith(ATTRIBUTE_OPTION_PREFIX)) {
    // If extra attributes can be colored other than 'gradient', build machinery to handle that
    return { type: 'gradient', attribute: value.slice(ATTRIBUTE_OPTION_PREFIX.length) };
  }
  return value as ColorScheme;
}

/**
 * Checks whether a color scheme colors points along a continuous gradient
 * (elevation, intensity or a custom attribute) and so uses the colormap,
 * colorbar and color range controls.
 *
 * @param scheme - Color scheme to check
 * @returns True for gradient schemes, false for classification and rgb
 */
export function isGradientColorScheme(scheme: ColorScheme): boolean {
  return typeof scheme === 'string' ? scheme === 'elevation' || scheme === 'intensity' : true;
}

/**
 * Formats an attribute name for display, splitting CamelCase and
 * underscores into words
 *
 * @param name - Attribute name
 * @returns Display label
 */
export function formatAttributeLabel(name: string): string {
  return name
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim();
}

/**
 * Gets an extra attribute's values, in their stored type
 *
 * @param data - Point cloud data
 * @param attribute - Attribute name (key into data.extraAttributes)
 * @returns Per-point values, or undefined if the point cloud lacks the attribute
 */
export function getAttributeValues(
  data: PointCloudData,
  attribute: string
): AttributeArray | undefined {
  const attributes = data.extraAttributes;
  // Own entries only: 'constructor' would find an inherited function
  const source =
    attributes && Object.prototype.hasOwnProperty.call(attributes, attribute)
      ? attributes[attribute]
      : undefined;
  return source && source.length > 0 ? source : undefined;
}

/**
 * Extracts each point's Z (elevation) value.
 *
 * @param data - Point cloud data
 * @returns Per-point Z values
 */
export function getElevationValues(data: PointCloudData): Float32Array {
  const values = new Float32Array(data.pointCount);
  for (let i = 0; i < data.pointCount; i++) {
    values[i] = data.positions[i * 3 + 2] ?? 0;
  }
  return values;
}

/**
 * Resolves the per-point values a color scheme colors by, for range filtering.
 * Ignores the colorizers' elevation fallback, whose values have other units.
 *
 * @param data - Point cloud data
 * @param scheme - Color scheme to resolve values for
 * @returns Per-point values, or undefined when the scheme has no continuous
 *   domain or the point cloud lacks the values
 */
export function getSchemeFilterValues(
  data: PointCloudData,
  scheme: ColorScheme
): AttributeArray | undefined {
  if (typeof scheme !== 'string') {
    return getAttributeValues(data, scheme.attribute);
  }
  switch (scheme) {
    case 'classification':
    case 'rgb':
      return undefined;
    case 'intensity':
      return data.hasIntensity ? data.intensities : undefined;
    case 'elevation':
    default:
      return getElevationValues(data);
  }
}

/**
 * Gets the custom color ramp of a color scheme, if it has one.
 *
 * @param scheme - Color scheme
 * @returns The ramp from the scheme's `colors`, or undefined to use the colormap
 */
export function getCustomColorRamp(scheme: ColorScheme): ColorRamp | undefined {
  return typeof scheme === 'string' ? undefined : parseColorRamp(scheme.colors);
}

/**
 * Gets the values of loaded points. A streamed cloud's buffers also hold zeroed
 * space for nodes still being downloaded, which must not count toward a range.
 *
 * @param data - Point cloud data
 * @param values - Per-point values
 * @returns `values` itself when every point is loaded, otherwise a copy without the gaps
 */
function getLoadedValues(data: PointCloudData, values: ArrayLike<number>): ArrayLike<number> {
  const ranges = data.nodeRanges;
  const total = ranges?.reduce((sum, range) => sum + range.count, 0) ?? data.pointCount;
  if (!ranges || total >= data.pointCount) return values;

  const loaded = new Float64Array(total);
  let next = 0;
  for (const { start, count } of ranges) {
    for (let i = start; i < start + count; i++) loaded[next++] = values[i];
  }
  return loaded;
}

/**
 * Computes the min and max of values, ignoring NaN.
 *
 * @returns The bounds, or undefined if there are no non-NaN values
 */
function computeValueBounds(
  values: ArrayLike<number>
): { min: number; max: number } | undefined {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (value < min) {
      min = value;
    }
    if (value > max) {
      max = value;
    }
  }
  return min <= max ? { min, max } : undefined;
}

/**
 * Parses CSS hex colors (`#rgb` or `#rrggbb`) into a color ramp.
 *
 * @returns The ramp, or undefined unless every color parses and there are at least two
 */
function parseColorRamp(hexColors?: string[]): ColorRamp | undefined {
  if (!hexColors || hexColors.length < 2) {
    return undefined;
  }
  const ramp: ColorRamp = [];
  for (const hex of hexColors) {
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
    if (!match) {
      return undefined;
    }
    const digits = match[1].length === 3 ? match[1].replace(/./g, '$&$&') : match[1];
    const n = parseInt(digits, 16);
    ramp.push([(n >> 16) & 255, (n >> 8) & 255, n & 255]);
  }
  return ramp;
}
