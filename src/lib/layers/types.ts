import type { ClassificationStyles } from '../colorizers/ColorScheme';
import type { ColorScheme, ColormapName, ColorRangeConfig, ReturnGroup } from '../core/types';

/**
 * Information about a picked point
 */
export interface PickedPointInfo {
  /** Id of the point cloud the point belongs to */
  pointCloudId?: string;
  /** Point index within the point cloud */
  index: number;
  /** Longitude coordinate */
  longitude: number;
  /** Latitude coordinate */
  latitude: number;
  /** Elevation in meters */
  elevation: number;
  /** Intensity value (0-1) if available */
  intensity?: number;
  /** Classification code if available */
  classification?: number;
  /** Red color component (0-255) if available */
  red?: number;
  /** Green color component (0-255) if available */
  green?: number;
  /** Blue color component (0-255) if available */
  blue?: number;
  /** Dynamic map of all extra attributes available for this point */
  attributes?: Record<string, number>;
  /** Screen X coordinate */
  x: number;
  /** Screen Y coordinate */
  y: number;
}

/**
 * Options for configuring point cloud layer styling
 */
export interface PointCloudLayerOptions {
  /**
   * Point size in pixels, or pixels at `pointSizeReferenceZoom` when set
   */
  pointSize: number;

  /**
   * Zoom level at which `pointSize` is exact. When set, points are sized in
   * meters so they scale with zoom; when undefined, they are a fixed pixel size.
   */
  pointSizeReferenceZoom?: number;

  /**
   * Minimum point size in meters when `pointSizeReferenceZoom` is set
   * @default 0
   */
  minPointSizeMeters?: number;

  /**
   * Opacity (0-1)
   */
  opacity: number;

  /**
   * Color scheme for visualization
   */
  colorScheme: ColorScheme;

  /**
   * Whether to use percentile range (2-98%) for elevation/intensity coloring
   * @default true
   * @deprecated Use colorRange instead
   */
  usePercentile: boolean;

  /**
   * Colormap to use for elevation/intensity coloring
   * @default 'viridis'
   */
  colormap?: ColormapName;

  /**
   * Configuration for color range mapping (percentile or absolute bounds)
   */
  colorRange?: ColorRangeConfig;

  /**
   * Elevation range filter [min, max] or null for no filter
   */
  elevationRange: [number, number] | null;

  /**
   * Range filter [min, max] or null for no filter. Excludes points whose
   * value for the current `colorScheme` falls outside this range.
   */
  filterRange?: [number, number] | null;

  /**
   * Return groups to leave out. While any is hidden, points without a valid
   * return number are left out too.
   */
  hiddenReturns?: ReadonlySet<ReturnGroup>;

  /**
   * Whether to leave out overlap points (flagged as such or in class 12)
   * @default false
   */
  excludeOverlap?: boolean;

  /**
   * Whether to leave out noise points (class 7 or 18)
   * @default false
   */
  excludeNoise?: boolean;

  /**
   * Leave out points with next to nothing within this many meters, or null for
   * no filter
   */
  isolationDistance?: number | null;

  /**
   * Whether points are pickable (enables hover/click interactions)
   * @default false
   */
  pickable: boolean;

  /**
   * Z offset in meters (shifts point cloud vertically)
   * @default 0
   */
  zOffset: number;

  /**
   * Classification codes to leave out, in every color scheme
   */
  hiddenClassifications?: Set<number>;
  /** Per-code classification name/colour overrides (custom classes) */
  classificationStyles?: ClassificationStyles;

  /**
   * Callback when a point is hovered (requires pickable: true)
   */
  onHover?: (info: PickedPointInfo | null) => void;

  /**
   * Callback when a point is clicked (requires pickable: true)
   */
  onClick?: (info: PickedPointInfo) => void;
}

/**
 * Style settings one point cloud can override. Each field left unset (or
 * `undefined`) falls back to the manager-wide {@link PointCloudLayerOptions}.
 */
export interface PointCloudStyleOverride {
  /** Color scheme for this point cloud */
  colorScheme?: ColorScheme;
  /** Colormap for elevation/intensity/gradient coloring of this point cloud */
  colormap?: ColormapName;
  /** Color range mapping for this point cloud */
  colorRange?: ColorRangeConfig;
  /** Point size in pixels for this point cloud */
  pointSize?: number;
  /** Z offset in meters for this point cloud */
  zOffset?: number;
}
