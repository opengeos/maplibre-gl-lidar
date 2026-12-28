import type { ClassificationStyles } from '../colorizers/ColorScheme';
import type { Map } from 'maplibre-gl';
import type { PickedPointInfo } from '../layers/types';

/**
 * COPC loading mode options
 */
export type CopcLoadingMode = 'full' | 'dynamic';

/**
 * Available colormap names (matplotlib-style)
 */
export type ColormapName =
  | 'viridis'
  | 'plasma'
  | 'inferno'
  | 'magma'
  | 'cividis'
  | 'turbo'
  | 'jet'
  | 'rainbow'
  | 'terrain'
  | 'coolwarm'
  | 'gray';

/**
 * Configuration for color range mapping
 */
export interface ColorRangeConfig {
  /** Mode for determining color range bounds */
  mode: 'percentile' | 'absolute';
  /** Lower percentile bound (used when mode is 'percentile') */
  percentileLow: number;
  /** Upper percentile bound (used when mode is 'percentile') */
  percentileHigh: number;
  /** Absolute minimum value (used when mode is 'absolute') */
  absoluteMin?: number;
  /** Absolute maximum value (used when mode is 'absolute') */
  absoluteMax?: number;
}

/**
 * Color scheme options for point cloud visualization
 */
export type ColorSchemeType = 'elevation' | 'intensity' | 'classification' | 'rgb';

/**
 * Custom color scheme configuration
 */
export interface ColorSchemeConfig {
  type: 'gradient' | 'categorical';
  attribute: string;
  colors?: string[];
  domain?: [number, number];
}

/**
 * Color scheme can be a preset string or custom configuration
 */
export type ColorScheme = ColorSchemeType | ColorSchemeConfig;

/**
 * Point cloud bounding box
 */
export interface PointCloudBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

/**
 * Information about a loaded point cloud
 */
export interface PointCloudInfo {
  id: string;
  name: string;
  pointCount: number;
  bounds: PointCloudBounds;
  hasRGB: boolean;
  hasIntensity: boolean;
  hasClassification: boolean;
  source: string;
  /** WKT string describing the coordinate reference system */
  wkt?: string;
  /** Number of tiles, set only for a virtual point cloud */
  tileCount?: number;
  /**
   * False for a virtual point cloud until a tile header has been read: its
   * `bounds.minZ` and `bounds.maxZ` are placeholders until then.
   */
  heightsKnown?: boolean;
}

/**
 * Options for loading a virtual point cloud as one tile set
 */
export interface TileSetLoadOptions {
  /** Name shown for the set. Defaults to the VPC's file name. */
  name?: string;
  /**
   * Points shared between all open tiles
   * @default the control's streamingPointBudget
   */
  pointBudget?: number;
  /**
   * Most tiles open at once
   * @default 8
   */
  maxOpenTiles?: number;
  /**
   * Below this zoom only tile footprints are drawn
   * @default 12
   */
  minDetailZoom?: number;
}

/**
 * Options for configuring the LidarControl
 */
export interface LidarControlOptions {
  /**
   * Whether the control panel should start collapsed
   * @default true
   */
  collapsed?: boolean;

  /**
   * Position of the control on the map
   * @default 'top-right'
   */
  position?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

  /**
   * Title displayed in the control header
   * @default 'LiDAR Viewer'
   */
  title?: string;

  /**
   * Width of the control panel in pixels
   * @default 320
   */
  panelWidth?: number;

  /**
   * Maximum height of the control panel in pixels.
   * When set, the panel will not grow taller than this and a vertical
   * scrollbar appears once the content overflows. When omitted, the panel
   * expands to use all available vertical space within the map and shows a
   * vertical scrollbar only as needed. Users can also drag the corner handle
   * to resize the panel manually.
   * @default 500
   */
  maxHeight?: number;

  /**
   * Color theme for the control UI.
   * - `'auto'` follows the OS / browser `prefers-color-scheme` setting (default)
   * - `'light'` forces the light theme
   * - `'dark'` forces the dark theme (useful with dark basemaps)
   * @default 'auto'
   */
  theme?: 'auto' | 'light' | 'dark';

  /**
   * Custom CSS class name for the control container
   */
  className?: string;

  /**
   * Point size in pixels. When `pointSizeReferenceZoom` is set, this is the
   * size at that zoom level instead.
   * @default 2
   */
  pointSize?: number;

  /**
   * When set, points keep a constant real-world size instead of a constant
   * screen size: `pointSize` is the pixel size at this zoom level, doubling
   * with each zoom level above it and halving with each level below.
   * @default undefined (constant pixel size)
   */
  pointSizeReferenceZoom?: number;

  /**
   * Minimum real-world point size in meters. Only applies when
   * `pointSizeReferenceZoom` is set.
   * @default 0
   */
  minPointSizeMeters?: number;

  /**
   * Point cloud opacity (0-1)
   * @default 1.0
   */
  opacity?: number;

  /**
   * Color scheme for visualization
   * @default 'elevation'
   */
  colorScheme?: ColorScheme;

  /**
   * Extra point attributes (e.g. 'Amplitude') offered in the "Color By" menu,
   * as named in the point cloud file. Point clouds without an attribute are
   * drawn grey when colored by it.
   * @default []
   */
  colorAttributes?: string[];

  /**
   * Whether to use percentile range (2-98%) for elevation/intensity coloring.
   * When true, outliers are clipped for better color distribution.
   * @default true
   * @deprecated Use colorRange instead for more control
   */
  usePercentile?: boolean;

  /**
   * Colormap to use for elevation/intensity coloring
   * @default 'viridis'
   */
  colormap?: ColormapName;

  /**
   * Configuration for color range mapping (percentile or absolute bounds)
   * @default { mode: 'percentile', percentileLow: 2, percentileHigh: 98 }
   */
  colorRange?: ColorRangeConfig;

  /**
   * Whether to show the colorbar legend
   * @default true
   */
  showColorbar?: boolean;

  /**
   * Maximum number of points to display
   * @default 1000000
   */
  pointBudget?: number;

  /**
   * Elevation range filter [min, max] or null for no filter
   * @default null
   */
  elevationRange?: [number, number] | null;

  /**
   * Range filter [min, max] or null for no filter. Excludes points whose
   * value for the current `colorScheme` falls outside this range. Resets to
   * `null` whenever the color scheme's domain changes or it switches to elevation.
   * Applies to intensity and custom attributes; use `elevationRange` for
   * elevation. Has no effect on classification or rgb.
   * @default null
   */
  filterRange?: [number, number] | null;

  /**
   * Return groups to leave out, e.g. `['first', 'intermediate']` to keep each
   * pulse's final return. While any is hidden, points without a valid return
   * number are left out too. No effect on point clouds without return attributes.
   * @default []
   */
  hiddenReturns?: ReturnGroup[];

  /**
   * Whether to leave out overlap points: those with the overlap flag or in class 12
   * @default false
   */
  excludeOverlap?: boolean;

  /**
   * Whether to leave out noise points: those in class 7 (low) or 18 (high)
   * @default false
   */
  excludeNoise?: boolean;

  /**
   * Leave out isolated points: those with next to nothing within this many
   * meters, though there are plenty of points above or below them. Catches strays
   * the file does not classify as noise, but also thin features such as wires
   * where few of their points are loaded. `null` for no filter.
   * @default null
   */
  isolationDistance?: number | null;

  /**
   * Whether points are pickable (enables hover/click interactions)
   * @default false
   */
  pickable?: boolean;

  /**
   * Whether to automatically zoom to the data extent after loading
   * @default true
   */
  autoZoom?: boolean;

  /**
   * List of attribute names to display in the pick point info panel.
   * If not specified or empty, all available attributes will be shown.
   * Example: ['GpsTime', 'ReturnNumber', 'Classification', 'Intensity']
   * @default undefined (show all)
   */
  pickInfoFields?: string[];

  /**
   * Whether Z offset adjustment is enabled
   * @default false
   */
  zOffsetEnabled?: boolean;

  /**
   * Z offset value in meters (shifts point cloud vertically)
   * @default 0
   */
  zOffset?: number;

  /**
   * Whether to automatically calculate and apply Z offset based on the 2nd percentile
   * of elevation values. This brings point clouds down to ground level by offsetting
   * the minimum elevation to near zero.
   *
   * Set this to false when combining `interleaved` with 3D terrain: the offset
   * moves the points to elevation 0, where the terrain hides them.
   * @default true
   */
  autoZOffset?: boolean;

  /**
   * Loading mode for COPC files: 'full' loads entire file, 'dynamic' streams based on viewport
   * @default 'full'
   */
  copcLoadingMode?: CopcLoadingMode;

  /**
   * Whether 3D terrain is enabled
   * @default false
   */
  terrainEnabled?: boolean;

  /**
   * Whether to show a Share URL button in the panel
   * @default true
   */
  shareUrl?: boolean;

  /**
   * Whether to restore LiDAR state from share URL query parameters on add
   * @default true
   */
  restoreFromUrl?: boolean;

  /**
   * Terrain exaggeration factor (1.0 = actual elevation)
   * @default 1.0
   */
  terrainExaggeration?: number;

  /**
   * ID of an existing raster-dem source on the map to use for terrain.
   * If not set, AWS Terrain Tiles are added and used. The source must be on the
   * map before terrain is enabled; otherwise terrain stays off with a warning.
   */
  terrainSourceId?: string;

  /**
   * Point budget for streaming mode (maximum points in memory)
   * @default 5000000
   */
  streamingPointBudget?: number;

  /**
   * Maximum concurrent requests for streaming mode
   * @default 4
   */
  streamingMaxConcurrentRequests?: number;

  /**
   * Debounce time for viewport changes in streaming mode (ms)
   * @default 150
   */
  streamingViewportDebounceMs?: number;

  /**
   * Sample point clouds offered as a "Load sample data" dropdown above the
   * URL input; picking one fills the input. Omit or leave empty to hide the
   * dropdown, so the input stays clean for the user's own URLs.
   */
  sampleData?: LidarSampleDataset[];

  /**
   * Placeholder shown in the sample-data dropdown before a selection.
   * @default 'Load sample data...'
   */
  sampleDataLabel?: string;

  /**
   * Collapse the panel when the user clicks outside it (e.g. on the map).
   * Set to `false` to keep the panel open until the close button is used.
   * @default true
   */
  closeOnOutsideClick?: boolean;

  /**
   * Whether to draw point clouds into MapLibre's WebGL context, so they
   * depth-sort with terrain and 3D map layers, instead of on a canvas above
   * the map. With 3D terrain, also set `autoZOffset: false` so the points keep
   * their real elevations; otherwise the terrain hides them.
   * @default false
   */
  interleaved?: boolean;
}

/**
 * A named sample point cloud offered as a one-click entry in the panel's
 * "Load sample data" dropdown. Picking it fills the URL input.
 */
export interface LidarSampleDataset {
  /** Label shown in the dropdown (e.g. 'Autzen'). */
  label: string;
  /** Point cloud URL filled into the input when this entry is picked. */
  url: string;
}

/**
 * A point's place among its pulse's returns. Every valid return is in exactly
 * one group: the only return, or the first, last or any other of several.
 */
export type ReturnGroup = 'single' | 'first' | 'intermediate' | 'last';

/**
 * Internal state of the LiDAR control
 */
export interface LidarState {
  collapsed: boolean;
  panelWidth: number;
  maxHeight: number;
  pointClouds: PointCloudInfo[];
  activePointCloudId: string | null;
  pointSize: number;
  opacity: number;
  colorScheme: ColorScheme;
  /** Colormap to use for elevation/intensity coloring */
  colormap: ColormapName;
  /** Configuration for color range mapping */
  colorRange: ColorRangeConfig;
  /** Whether to show the colorbar legend */
  showColorbar: boolean;
  /** Computed color bounds for colorbar display */
  computedColorBounds?: { min: number; max: number };
  /** Full range of the color-by attribute's values, when coloring by a custom attribute */
  attributeDataBounds?: { min: number; max: number };
  /** Whether to use percentile range (2-98%) for elevation/intensity coloring */
  usePercentile: boolean;
  elevationRange: [number, number] | null;
  /** Range filter for the current color scheme, [min, max] or null for no filter */
  filterRange: [number, number] | null;
  /** Return groups that are left out */
  hiddenReturns: Set<ReturnGroup>;
  /** Whether overlap points are left out */
  excludeOverlap: boolean;
  /** Whether noise points are left out */
  excludeNoise: boolean;
  /** Distance in meters of the isolated point filter, or null for no filter */
  isolationDistance: number | null;
  /** Whether a loaded point cloud has the attributes the return filter needs */
  hasReturnAttributes?: boolean;
  /** Whether a loaded point cloud has an attribute that flags overlap points */
  hasOverlapFlag?: boolean;
  pointBudget: number;
  pickable: boolean;
  loading: boolean;
  error: string | null;
  /** List of attribute names to show in pick info, or undefined to show all */
  pickInfoFields?: string[];
  /** Whether Z offset adjustment is enabled */
  zOffsetEnabled: boolean;
  /** Z offset value in meters */
  zOffset: number;
  /** Base value for Z offset slider range (2% percentile of elevation) */
  zOffsetBase?: number;
  /** Whether streaming mode is active */
  streamingActive?: boolean;
  /** Current streaming progress */
  streamingProgress?: {
    loadedNodes: number;
    loadedPoints: number;
    queueSize: number;
    isLoading: boolean;
  };
  /** Set of classification codes that are currently hidden (toggled off) */
  hiddenClassifications: Set<number>;
  /** Set of classification codes present in loaded point cloud data */
  availableClassifications: Set<number>;
  /** Per-code classification name/colour overrides (custom classes) */
  classificationStyles?: ClassificationStyles;
  /** Whether 3D terrain is enabled */
  terrainEnabled: boolean;
}

/**
 * Event types emitted by the LiDAR control
 */
export type LidarControlEvent =
  | 'collapse'
  | 'expand'
  | 'statechange'
  | 'load'
  | 'loadstart'
  | 'loaderror'
  | 'unload'
  | 'stylechange'
  | 'streamingprogress'
  | 'streamingstart'
  | 'streamingstop'
  | 'budgetreached'
  | 'pointclick';

/**
 * Event data passed to event handlers
 */
export interface LidarEventData {
  type: LidarControlEvent;
  state: LidarState;
  /** Full point cloud info (for load events) or just the id (for unload events) */
  pointCloud?: PointCloudInfo | { id: string };
  error?: Error;
  /** The clicked point (for `pointclick`; requires pickable) */
  point?: PickedPointInfo;
}

/**
 * Event handler function type
 */
export type LidarControlEventHandler = (event: LidarEventData) => void;

/**
 * Ref type for accessing the internal LidarControl instance
 */
export interface LidarControlRef {
  /** The internal LidarControl instance */
  getControl(): import('./LidarControl').LidarControl | null;
}

/**
 * Props for the React wrapper component
 */
export interface LidarControlReactProps extends LidarControlOptions {
  /**
   * MapLibre GL map instance
   */
  map: Map;

  /**
   * URL to load automatically when the control is added to the map
   */
  defaultUrl?: string;

  /**
   * Callback fired when the control state changes
   */
  onStateChange?: (state: LidarState) => void;

  /**
   * Callback fired when a point cloud is loaded
   */
  onLoad?: (pointCloud: PointCloudInfo) => void;

  /**
   * Callback fired when an error occurs
   */
  onError?: (error: Error) => void;

  /**
   * Callback to receive the internal LidarControl instance.
   * Use this to integrate with other controls like maplibre-gl-layer-control.
   */
  onControlReady?: (control: import('./LidarControl').LidarControl) => void;
}

// ==================== Metadata Types ====================

/**
 * Dimension information for point cloud attributes
 */
export interface DimensionInfo {
  /** Dimension name */
  name: string;
  /** Data type (e.g., 'float', 'unsigned', 'signed') */
  type: string;
  /** Size in bytes */
  size: number;
  /** Scale factor (if applicable) */
  scale?: number;
  /** Offset value (if applicable) */
  offset?: number;
}

/**
 * Extended metadata for COPC files
 */
export interface CopcMetadata {
  /** LAS version string (e.g., "1.4") */
  lasVersion: string;
  /** Point data record format (0-10) */
  pointDataRecordFormat: number;
  /** Generating software name */
  generatingSoftware: string;
  /** Creation date */
  creationDate?: { year: number; dayOfYear: number };
  /** Scale factors [x, y, z] */
  scale: [number, number, number];
  /** Offset values [x, y, z] */
  offset: [number, number, number];
  /** Native bounds in source CRS */
  nativeBounds: { min: [number, number, number]; max: [number, number, number] };
  /** COPC-specific info */
  copcInfo?: { spacing: number; rootHierarchyOffset: number; pointSpacing?: number };
  /** Available dimensions */
  dimensions: DimensionInfo[];
}

/**
 * Extended metadata for EPT datasets
 */
export interface EptExtendedMetadata {
  /** EPT format version */
  version: string;
  /** Data encoding type (e.g., 'laszip', 'binary') */
  dataType: string;
  /** Hierarchy type (e.g., 'json') */
  hierarchyType: string;
  /** Voxel grid dimension per axis */
  span: number;
  /** Native bounds [minX, minY, minZ, maxX, maxY, maxZ] */
  nativeBounds: number[];
  /** Spatial reference system */
  srs?: { authority?: string; horizontal?: string; vertical?: string; wkt?: string };
  /** Available dimensions */
  dimensions: DimensionInfo[];
  /** Estimated point spacing in meters (from bbox area method) */
  pointSpacing?: number;
}

/**
 * Full metadata container for all point cloud types
 */
export interface PointCloudFullMetadata {
  /** Source type */
  type: 'copc' | 'ept' | 'las';
  /** COPC-specific metadata (if type is 'copc') */
  copc?: CopcMetadata;
  /** EPT-specific metadata (if type is 'ept') */
  ept?: EptExtendedMetadata;
  /** Basic point cloud info */
  basic: PointCloudInfo;
}

// ==================== Cross-Section Types ====================

/**
 * Cross-section line definition
 */
export interface CrossSectionLine {
  /** Start point [longitude, latitude] */
  start: [number, number];
  /** End point [longitude, latitude] */
  end: [number, number];
  /** Buffer distance in meters */
  bufferDistance: number;
}

/**
 * Profile point extracted from cross-section
 */
export interface ProfilePoint {
  /** Distance along the line from start (meters) */
  distance: number;
  /** Elevation value (meters) */
  elevation: number;
  /** Perpendicular distance from line (meters) */
  offsetFromLine: number;
  /** Longitude */
  longitude: number;
  /** Latitude */
  latitude: number;
  /** Intensity value (0-1, optional) */
  intensity?: number;
  /** Classification code (optional) */
  classification?: number;
}

/**
 * Elevation profile data
 */
export interface ElevationProfile {
  /** The cross-section line */
  line: CrossSectionLine;
  /** Extracted points sorted by distance */
  points: ProfilePoint[];
  /** Profile statistics */
  stats: {
    minElevation: number;
    maxElevation: number;
    meanElevation: number;
    totalDistance: number;
    pointCount: number;
  };
}
