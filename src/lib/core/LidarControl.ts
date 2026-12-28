import type { IControl, Map as MapLibreMap } from 'maplibre-gl';
import type {
  LidarControlOptions,
  LidarState,
  LidarControlEvent,
  LidarControlEventHandler,
  LidarEventData,
  PointCloudInfo,
  PointCloudBounds,
  TileSetLoadOptions,
  ColorScheme,
  CopcLoadingMode,
  ColormapName,
  ColorRangeConfig,
  PointCloudFullMetadata,
  ElevationProfile,
  ReturnGroup,
  CrossSectionLine,
} from './types';
import type { PickedPointInfo } from '../layers/types';
import type { StreamingLoaderOptions, ViewportInfo, StreamingProgressEvent } from '../loaders/streaming-types';
import type { PointCloudData } from '../loaders/types';
import { DeckOverlay } from './DeckOverlay';
import { PointCloudLoader } from '../loaders/PointCloudLoader';
import { CopcStreamingLoader } from '../loaders/CopcStreamingLoader';
import { EptStreamingLoader } from '../loaders/EptStreamingLoader';
import { PointCloudManager } from '../layers/PointCloudManager';
import { ViewportManager } from './ViewportManager';
import { PanelBuilder } from '../gui/PanelBuilder';
import { MetadataPanel } from '../gui/MetadataPanel';
import { CrossSectionPanel } from '../gui/CrossSectionPanel';
import { CrossSectionTool } from '../tools/CrossSectionTool';
import { ElevationProfileExtractor } from '../tools/ElevationProfileExtractor';
import { generateId, getFilename, computePercentileBounds } from '../utils/helpers';
import {
  createLidarSharePayload,
  createLidarShareUrl,
  parseLidarSharePayloadFromUrl,
} from '../utils/share-url';
import { normalizeIsolationDistance, normalizeReturnGroups } from '../utils/point-filters';
import {
  colorSchemeToDomainKey,
  getAvailableClassifications,
  getClassificationName,
  isGradientColorScheme,
  type ClassificationStyles,
} from '../colorizers/ColorScheme';
import { isCopcUrl, isEptUrl, isVpcUrl } from '../utils/point-cloud-url';
import { readVpc, type VpcSource, type VpcTile } from '../loaders/vpc';
import { TileSet, type TileHandle } from '../layers/TileSet';
import { PathLayer } from '@deck.gl/layers';

/**
 * Checks whether two optional bounds are equal.
 */
function boundsEqual(a?: { min: number; max: number }, b?: { min: number; max: number }): boolean {
  return a === b || (a !== undefined && b !== undefined && a.min === b.min && a.max === b.max);
}

/**
 * Default options for the LidarControl
 */
const DEFAULT_OPTIONS: Required<
  Omit<
    LidarControlOptions,
    'pickInfoFields' | 'copcLoadingMode' | 'pointSizeReferenceZoom' | 'terrainSourceId'
  >
> &
  Pick<
    LidarControlOptions,
    'pickInfoFields' | 'copcLoadingMode' | 'pointSizeReferenceZoom' | 'terrainSourceId'
  > = {
  collapsed: true,
  position: 'top-right',
  title: 'LiDAR Viewer',
  panelWidth: 365,
  maxHeight: 500,
  theme: 'auto',
  className: '',
  pointSize: 2,
  pointSizeReferenceZoom: undefined, // Constant pixel size by default
  minPointSizeMeters: 0,
  opacity: 1.0,
  colorScheme: 'elevation',
  colorAttributes: [],
  usePercentile: true,
  colormap: 'viridis',
  colorRange: { mode: 'percentile', percentileLow: 2, percentileHigh: 98 },
  showColorbar: true,
  pointBudget: 1000000,
  elevationRange: null,
  filterRange: null,
  hiddenReturns: [],
  excludeOverlap: false,
  excludeNoise: false,
  isolationDistance: null,
  pickable: false,
  autoZoom: true,
  pickInfoFields: undefined, // Show all fields by default
  zOffsetEnabled: false,
  zOffset: 0,
  autoZOffset: true, // Automatically calculate Z offset from 2nd percentile
  copcLoadingMode: undefined, // Auto-detect: 'dynamic' for COPC URLs, 'full' otherwise
  streamingPointBudget: 5_000_000,
  streamingMaxConcurrentRequests: 4,
  streamingViewportDebounceMs: 150,
  terrainEnabled: false,
  terrainExaggeration: 1.0,
  terrainSourceId: undefined, // Add AWS Terrain Tiles source
  shareUrl: true,
  restoreFromUrl: true,
  sampleData: [],
  sampleDataLabel: 'Load sample data...',
  closeOnOutsideClick: true,
  interleaved: false,
};

/**
 * Event handlers map type
 */
type EventHandlersMap = globalThis.Map<LidarControlEvent, Set<LidarControlEventHandler>>;

/**
 * A MapLibre GL control for visualizing and styling LiDAR point clouds.
 *
 * @example
 * ```typescript
 * const lidarControl = new LidarControl({
 *   title: 'LiDAR Viewer',
 *   collapsed: true,
 *   pointSize: 2,
 *   colorScheme: 'elevation',
 * });
 * map.addControl(lidarControl, 'top-right');
 *
 * // Load a point cloud
 * await lidarControl.loadPointCloud('https://example.com/pointcloud.laz');
 * ```
 */
/**
 * Escapes text for insertion into HTML.
 *
 * @param text - Untrusted text
 * @returns The text with HTML special characters escaped
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class LidarControl implements IControl {
  private _map?: MapLibreMap;
  private _mapContainer?: HTMLElement;
  private _container?: HTMLElement;
  private _panel?: HTMLElement;
  private _options: Required<
    Omit<
      LidarControlOptions,
      'pickInfoFields' | 'copcLoadingMode' | 'pointSizeReferenceZoom' | 'terrainSourceId'
    >
  > &
    Pick<
      LidarControlOptions,
      'pickInfoFields' | 'copcLoadingMode' | 'pointSizeReferenceZoom' | 'terrainSourceId'
    >;
  private _state: LidarState;
  private _eventHandlers: EventHandlersMap = new globalThis.Map();

  // Panel positioning handlers
  private _resizeHandler: (() => void) | null = null;
  private _mapResizeHandler: (() => void) | null = null;
  private _clickOutsideHandler: ((e: MouseEvent) => void) | null = null;

  // User-defined panel size from dragging the resize handle (null = auto)
  private _userPanelWidth: number | null = null;
  private _userPanelHeight: number | null = null;
  private _panelResizeCleanup: (() => void) | null = null;
  private _maxHeightExplicit = false;

  // Core components
  private _deckOverlay?: DeckOverlay;
  private _pointCloudManager?: PointCloudManager;
  private _loader: PointCloudLoader;
  private _panelBuilder?: PanelBuilder;
  private _tooltip?: HTMLElement;

  // Streaming components - Maps to support multiple streaming datasets
  private _streamingLoaders: Map<string, CopcStreamingLoader> = new Map();
  private _eptStreamingLoaders: Map<string, EptStreamingLoader> = new Map();
  /** Virtual point clouds; their tiles' loaders are in the maps above. */
  private _tileSets: Map<
    string,
    { tileSet: TileSet; tiles: VpcTile[]; openIndices?: Set<number>; zRange?: [number, number] }
  > = new Map();
  private _viewportManagers: Map<string, ViewportManager> = new Map();
  private _copcViewportRequestIds: Map<string, number> = new Map();
  private _eptViewportRequestIds: Map<string, number> = new Map();
  /**
   * Viewport request ids, by dataset, waiting for in-flight requests to finish so out-of-view
   * nodes can be evicted.
   */
  private _pendingEvictions: Map<string, number> = new Map();

  // Track whether the user has explicitly set zOffset (to skip autoZOffset)
  private _manualZOffset = false;

  /** Last gradient color scheme, whose values the color range and range filter apply to */
  private _lastGradientScheme?: ColorScheme;

  // Metadata and cross-section components
  private _metadataPanel?: MetadataPanel;
  private _fullMetadata: Map<string, PointCloudFullMetadata> = new Map();
  private _crossSectionTool?: CrossSectionTool;
  private _crossSectionPanel?: CrossSectionPanel;
  private _currentProfile: ElevationProfile | null = null;

  /**
   * Creates a new LidarControl instance.
   *
   * @param options - Configuration options for the control
   */
  constructor(options?: Partial<LidarControlOptions>) {
    this._options = { ...DEFAULT_OPTIONS, ...options };
    // Track whether the caller explicitly capped the panel height. When they
    // did not, the panel fills the available vertical space instead.
    this._maxHeightExplicit = options?.maxHeight !== undefined;
    // Build default color range from options or use defaults
    const defaultColorRange: ColorRangeConfig = this._options.colorRange ?? {
      mode: 'percentile',
      percentileLow: 2,
      percentileHigh: 98,
    };
    this._state = {
      collapsed: this._options.collapsed,
      panelWidth: this._options.panelWidth,
      maxHeight: this._options.maxHeight,
      pointClouds: [],
      activePointCloudId: null,
      pointSize: this._options.pointSize,
      opacity: this._options.opacity,
      colorScheme: this._options.colorScheme,
      colormap: this._options.colormap ?? 'viridis',
      colorRange: defaultColorRange,
      showColorbar: this._options.showColorbar ?? true,
      usePercentile: this._options.usePercentile,
      elevationRange: this._options.elevationRange,
      filterRange: this._options.colorScheme === 'elevation' ? null : this._options.filterRange,
      hiddenReturns: new Set(normalizeReturnGroups(this._options.hiddenReturns ?? [])),
      excludeOverlap: this._options.excludeOverlap ?? false,
      excludeNoise: this._options.excludeNoise ?? false,
      isolationDistance: normalizeIsolationDistance(this._options.isolationDistance),
      pointBudget: this._options.pointBudget,
      pickable: this._options.pickable,
      loading: false,
      error: null,
      pickInfoFields: this._options.pickInfoFields,
      zOffsetEnabled: this._options.zOffsetEnabled ?? false,
      zOffset: this._options.zOffset ?? 0,
      hiddenClassifications: new Set(),
      availableClassifications: new Set(),
      terrainEnabled: this._options.terrainEnabled ?? false,
    };
    this._loader = new PointCloudLoader();

    // If the user explicitly provided zOffset or zOffsetEnabled, treat as manual
    if (options?.zOffset !== undefined || options?.zOffsetEnabled !== undefined) {
      this._manualZOffset = true;
    }
  }

  /**
   * Called when the control is added to the map.
   * Implements the IControl interface.
   *
   * @param map - The MapLibre GL map instance
   * @returns The control's container element
   */
  onAdd(map: MapLibreMap): HTMLElement {
    this._map = map;
    this._mapContainer = map.getContainer();

    // Initialize deck.gl overlay
    this._deckOverlay = new DeckOverlay(map, this._options.interleaved);

    // Initialize point cloud manager
    this._pointCloudManager = new PointCloudManager(this._deckOverlay, {
      pointSize: this._state.pointSize,
      pointSizeReferenceZoom: this._options.pointSizeReferenceZoom,
      minPointSizeMeters: this._options.minPointSizeMeters,
      opacity: this._state.opacity,
      colorScheme: this._state.colorScheme,
      usePercentile: this._state.usePercentile,
      elevationRange: this._state.elevationRange,
      filterRange: this._state.filterRange,
      hiddenReturns: this._state.hiddenReturns,
      excludeOverlap: this._state.excludeOverlap,
      excludeNoise: this._state.excludeNoise,
      isolationDistance: this._state.isolationDistance,
      pickable: this._state.pickable,
      zOffset: this._state.zOffset,
      classificationStyles: this._state.classificationStyles,
      onHover: (info) => this._handlePointHover(info),
      onClick: (info) => this._emitWithData('pointclick', { point: info }),
    });

    // Apply the color theme (sets a class on <html> so body-level panels
    // and modals inherit the right CSS variables too).
    this._applyTheme(this._options.theme);

    // Create tooltip element
    this._tooltip = this._createTooltip();
    document.body.appendChild(this._tooltip);

    // Create UI
    this._container = this._createContainer();
    this._panel = this._createPanel();

    // Append panel to map container for independent positioning (avoids overlap with other controls)
    this._mapContainer.appendChild(this._panel);

    // Setup event listeners for panel positioning and click-outside
    this._setupEventListeners();

    // Set initial panel state
    if (!this._state.collapsed) {
      this._panel.classList.add('expanded');
      // Update position after control is added to DOM
      requestAnimationFrame(() => {
        this._updatePanelPosition();
      });
    }

    // Apply initial terrain state if enabled in options
    if (this._state.terrainEnabled) {
      this.setTerrain(true);
    }

    if (this._options.restoreFromUrl) {
      this.restoreFromUrl().catch((err) => {
        console.warn('Failed to restore LiDAR state from URL:', err);
      });
    }

    return this._container;
  }

  /**
   * Called when the control is removed from the map.
   * Implements the IControl interface.
   */
  onRemove(): void {
    // Stop streaming if active
    this.stopStreaming();

    // The cross-section tool holds this map and overlay; drop it so a re-added
    // control builds a new one. The panel goes too, so its state matches.
    this._crossSectionTool?.destroy();
    this._crossSectionTool = undefined;
    this._crossSectionPanel?.destroy();
    this._crossSectionPanel = undefined;
    this._currentProfile = null;

    // Clean up deck.gl overlay
    this._deckOverlay?.destroy();

    // Remove event listeners
    if (this._resizeHandler) {
      window.removeEventListener('resize', this._resizeHandler);
      this._resizeHandler = null;
    }
    if (this._mapResizeHandler && this._map) {
      this._map.off('resize', this._mapResizeHandler);
      this._mapResizeHandler = null;
    }
    if (this._clickOutsideHandler) {
      document.removeEventListener('click', this._clickOutsideHandler);
      this._clickOutsideHandler = null;
    }
    if (this._panelResizeCleanup) {
      this._panelResizeCleanup();
      this._panelResizeCleanup = null;
    }

    // Remove the theme override class from the document root.
    if (typeof document !== 'undefined') {
      document.documentElement.classList.remove('lidar-theme-light', 'lidar-theme-dark');
    }

    // Remove tooltip
    this._tooltip?.parentNode?.removeChild(this._tooltip);

    // Remove panel from map container
    this._panel?.parentNode?.removeChild(this._panel);

    // Remove button container from control stack
    this._container?.parentNode?.removeChild(this._container);

    this._panelBuilder?.cancelIsolationChange();

    // Clear references
    this._map = undefined;
    this._mapContainer = undefined;
    this._container = undefined;
    this._panel = undefined;
    this._deckOverlay = undefined;
    this._pointCloudManager = undefined;
    this._panelBuilder = undefined;
    this._tooltip = undefined;
    this._eventHandlers.clear();
  }

  /**
   * Gets the current state of the control.
   *
   * @returns The current LiDAR state
   */
  getState(): LidarState {
    return { ...this._state };
  }

  /**
   * Creates a shareable URL that restores URL-loaded point clouds, map camera, and visualization state.
   *
   * @returns Shareable URL
   */
  getShareUrl(): string {
    const currentUrl =
      typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
    const payload = createLidarSharePayload(
      this._state,
      this._getShareMapState(),
      currentUrl
    );

    return createLidarShareUrl(currentUrl, payload);
  }

  /**
   * Restores point clouds, map camera, and visualization state from a share URL.
   *
   * @param url - URL to restore from. Defaults to the current browser URL.
   * @returns Loaded point cloud info objects
   */
  async restoreFromUrl(url?: string): Promise<PointCloudInfo[]> {
    const restoreUrl =
      url ?? (typeof window !== 'undefined' ? window.location.href : undefined);
    if (!restoreUrl) return [];

    const payload = parseLidarSharePayloadFromUrl(restoreUrl);
    if (!payload) return [];

    const visualization = payload.visualization;
    this.setPointSize(visualization.pointSize);
    this.setOpacity(visualization.opacity);
    this.setColorScheme(visualization.colorScheme);
    this.setColormap(visualization.colormap);
    this.setColorRange(visualization.colorRange);

    if (visualization.elevationRange) {
      this.setElevationRange(
        visualization.elevationRange[0],
        visualization.elevationRange[1]
      );
    } else {
      this.clearElevationRange();
    }

    if (visualization.filterRange) {
      this.setFilterRange(visualization.filterRange[0], visualization.filterRange[1]);
    } else {
      this.clearFilterRange();
    }

    this.setHiddenReturns(visualization.hiddenReturns ?? []);
    this.setExcludeOverlap(visualization.excludeOverlap ?? false);
    this.setExcludeNoise(visualization.excludeNoise ?? false);
    this.setIsolationDistance(visualization.isolationDistance ?? null);

    this.setPickable(visualization.pickable);
    this.setZOffsetEnabled(visualization.zOffsetEnabled);
    if (visualization.zOffsetEnabled) {
      this.setZOffset(visualization.zOffset);
    }
    this.setTerrain(visualization.terrainEnabled);
    this._panelBuilder?.updateState(this._state);

    if (payload.map) {
      this._applyShareMapState(payload.map);
    }

    const loadedPointClouds: PointCloudInfo[] = [];
    const previousAutoZoom = this._options.autoZoom;
    this._options.autoZoom = false;
    try {
      for (const source of payload.pointClouds) {
        loadedPointClouds.push(await this.loadPointCloud(source));
      }
    } finally {
      this._options.autoZoom = previousAutoZoom;
    }

    const hiddenClassifications = new Set(visualization.hiddenClassifications);
    this._pointCloudManager?.setHiddenClassifications(hiddenClassifications);
    this.setState({ hiddenClassifications });
    this._emit('stylechange');

    if (payload.map) {
      this._applyShareMapState(payload.map);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => this._applyShareMapState(payload.map!));
      }
      globalThis.setTimeout(() => this._applyShareMapState(payload.map!), 250);
      globalThis.setTimeout(() => this._applyShareMapState(payload.map!), 1250);
    }

    return loadedPointClouds;
  }

  /**
   * Updates the control state.
   *
   * @param newState - Partial state to merge with current state
   */
  setState(newState: Partial<LidarState>): void {
    this._state = { ...this._state, ...newState };
    this._panelBuilder?.updateState(this._state);
    if (!this._state.collapsed) {
      this._updatePanelPosition();
    }
    this._emit('statechange');
  }

  /**
   * Applies the state left after point clouds are removed, with the color
   * bounds and classes recomputed first so that `statechange` reports the new
   * ones. Classes no longer loaded are no longer hidden either, unless a
   * streaming cloud is left, which may load them again.
   */
  private _setStateAfterRemoval(newState: Partial<LidarState>): void {
    const availableClassifications =
      this._pointCloudManager?.getAvailableClassifications() ?? new Set<number>();
    const previouslyHidden = this._state.hiddenClassifications;
    const hiddenClassifications = new Set(
      [...previouslyHidden].filter(
        (code) => this.isStreaming() || availableClassifications.has(code)
      )
    );
    // Listed even while not loaded, so that they can be shown again
    for (const code of hiddenClassifications) availableClassifications.add(code);
    if (hiddenClassifications.size !== previouslyHidden.size) {
      this._pointCloudManager?.setHiddenClassifications(hiddenClassifications);
    }
    this._state = {
      ...this._state,
      ...newState,
      availableClassifications,
      hiddenClassifications,
    };
    this._updateComputedColorBounds();
    this.setState({});
  }

  /**
   * Toggles the collapsed state of the control panel.
   */
  toggle(): void {
    this._state.collapsed = !this._state.collapsed;

    if (this._panel) {
      if (this._state.collapsed) {
        this._panel.classList.remove('expanded');
        this._emit('collapse');
      } else {
        this._panel.classList.add('expanded');
        this._updatePanelPosition();
        this._emit('expand');
      }
    }

    this._emit('statechange');
  }

  /**
   * Expands the control panel.
   */
  expand(): void {
    if (this._state.collapsed) {
      this.toggle();
    }
  }

  /**
   * Collapses the control panel.
   */
  collapse(): void {
    if (!this._state.collapsed) {
      this.toggle();
    }
  }

  /**
   * Registers an event handler.
   *
   * @param event - The event type to listen for
   * @param handler - The callback function
   */
  on(event: LidarControlEvent, handler: LidarControlEventHandler): void {
    if (!this._eventHandlers.has(event)) {
      this._eventHandlers.set(event, new Set());
    }
    this._eventHandlers.get(event)!.add(handler);
  }

  /**
   * Removes an event handler.
   *
   * @param event - The event type
   * @param handler - The callback function to remove
   */
  off(event: LidarControlEvent, handler: LidarControlEventHandler): void {
    this._eventHandlers.get(event)?.delete(handler);
  }

  /**
   * Gets the map instance.
   *
   * @returns The MapLibre GL map instance or undefined if not added to a map
   */
  getMap(): MapLibreMap | undefined {
    return this._map;
  }

  /**
   * Gets the control container element.
   *
   * @returns The container element or undefined if not added to a map
   */
  getContainer(): HTMLElement | undefined {
    return this._container;
  }

  /**
   * Gets the deck.gl overlay instance.
   *
   * @returns The DeckOverlay or undefined if not added to a map
   */
  getDeckOverlay(): DeckOverlay | undefined {
    return this._deckOverlay;
  }

  // ==================== Point editing API ====================

  /**
   * Gets the live point data of a loaded cloud, for tools that read or edit
   * points in place (e.g. reclassification). Positions are offsets from
   * `coordinateOrigin` with Z in metres, before any display Z offset.
   * `nodeRanges` gives each point a stable identity, `(key, index - start)`.
   *
   * @param id - Point cloud id
   * @returns The data, or null when no such cloud is loaded
   */
  getPointCloudData(id: string): PointCloudData | null {
    // A streamed cloud's buffers can be compacted before the manager receives
    // the (debounced) update, so read it from the loader: its buffers and
    // node ranges are always in step.
    const loader = this._streamingLoaders.get(id) ?? this._eptStreamingLoaders.get(id);
    if (loader) return loader.getLoadedPointCloudData();
    return this._pointCloudManager?.getPointCloudData(id) ?? null;
  }

  /**
   * Sets per-code display names and colours for classification codes, e.g.
   * custom classes (64-255) defined by an annotation tool. Applies to point
   * colours, the classification legend and the hover tooltip; a code without
   * an entry keeps its ASPRS name and colour. Replaces any previous styles.
   *
   * @param styles - Code -> `{ name?, color? }`
   */
  setClassificationStyles(styles: ClassificationStyles): void {
    const copy: ClassificationStyles = {};
    for (const [code, style] of Object.entries(styles)) {
      copy[Number(code)] = {
        ...(style.name ? { name: style.name } : {}),
        ...(style.color ? { color: [style.color[0], style.color[1], style.color[2]] } : {}),
      };
    }
    // Kept in state even before onAdd; the manager is built with it.
    this._pointCloudManager?.updateStyle({ classificationStyles: copy });
    this.setState({ classificationStyles: copy });
    this._emit('stylechange');
  }

  /**
   * The per-code classification styles set by {@link setClassificationStyles}.
   *
   * @returns A copy of the styles (empty when none are set)
   */
  getClassificationStyles(): ClassificationStyles {
    const copy: ClassificationStyles = {};
    for (const [code, style] of Object.entries(this._state.classificationStyles ?? {})) {
      copy[Number(code)] = {
        ...(style.name ? { name: style.name } : {}),
        ...(style.color ? { color: [style.color[0], style.color[1], style.color[2]] } : {}),
      };
    }
    return copy;
  }

  /**
   * Recolours all clouds from their current data. Call after editing point
   * attributes in place through {@link getPointCloudData}.
   */
  refreshPointColors(): void {
    this._pointCloudManager?.refreshColors();
    // Edited classes may add or remove classification codes. Hidden ones stay
    // listed even while not loaded, so that they can be shown again.
    const available = new Set(this._state.hiddenClassifications);
    for (const info of this._state.pointClouds) {
      const data = this.getPointCloudData(info.id);
      if (data) for (const code of getAvailableClassifications(data)) available.add(code);
    }
    this.setState({ availableClassifications: available });
  }

  /**
   * The display settings that map a point's stored position to where it is
   * drawn: the Z offset added to every point and the elevation filter.
   *
   * @returns The current Z offset (m) and elevation range (null when unfiltered)
   */
  getRenderSettings(): { zOffset: number; elevationRange: [number, number] | null } {
    const options = this._pointCloudManager?.getOptions();
    const range = options?.elevationRange;
    return {
      zOffset: options?.zOffset ?? 0,
      elevationRange: range ? [range[0], range[1]] : null,
    };
  }

  /**
   * Pauses level-of-detail streaming for a COPC/EPT cloud: no new nodes are
   * requested and none is evicted, so the loaded points (and their buffer
   * indices) stay put. Requests already in flight still complete.
   *
   * @param id - Point cloud id
   * @returns False when the cloud is not streamed
   */
  pauseStreaming(id: string): boolean {
    const manager = this._viewportManagers.get(id);
    if (!manager) return false;
    manager.stop();
    const tiles = this._tileSets.get(id);
    if (tiles) {
      tiles.tileSet.setPaused(true);
      return true;
    }
    // Block queued node requests, and invalidate any viewport update (or its
    // scheduled retry) still in flight, which could otherwise evict or reset.
    this._streamingLoaders.get(id)?.setPaused(true);
    this._eptStreamingLoaders.get(id)?.setPaused(true);
    const requestIds = this._streamingLoaders.has(id)
      ? this._copcViewportRequestIds
      : this._eptViewportRequestIds;
    requestIds.set(id, (requestIds.get(id) ?? 0) + 1);
    return true;
  }

  /**
   * Resumes level-of-detail streaming paused by {@link pauseStreaming} and
   * immediately refreshes the loaded nodes for the current view.
   *
   * @param id - Point cloud id
   */
  resumeStreaming(id: string): void {
    const manager = this._viewportManagers.get(id);
    if (!manager) return;
    const tiles = this._tileSets.get(id);
    if (tiles) {
      tiles.tileSet.setPaused(false);
      manager.start();
      return;
    }
    const loader = this._streamingLoaders.get(id) ?? this._eptStreamingLoaders.get(id);
    loader?.setPaused(false);
    manager.start();
    manager.forceUpdate();
    void loader?.loadQueuedNodes();
  }

  /**
   * Loads a region of a streamed COPC cloud at full resolution: every octree
   * node intersecting `bounds`, at every depth, pinned so level-of-detail
   * streaming never evicts it. Use it to annotate or measure an area at the
   * data's full density whatever the zoom. Works while streaming is paused
   * (points are only appended); nodes outside the region are evicted first
   * when needed and streaming is not paused.
   *
   * @param id - Point cloud id
   * @param bounds - `[west, south, east, north]` in WGS84 degrees
   * @param options - `maxPoints` caps the region's size (default: the point budget)
   * @returns The region's node and point counts
   * @throws Error for a cloud that is not a streamed COPC, or a region that
   *   holds too many points
   */
  async loadRegion(
    id: string,
    bounds: [number, number, number, number],
    options: { maxPoints?: number } = {}
  ): Promise<{ nodes: number; points: number }> {
    const loader = this._streamingLoaders.get(id);
    if (!loader) {
      throw new Error('Only a streamed COPC point cloud can load a region at full resolution.');
    }
    return loader.loadRegion(bounds, options);
  }

  /**
   * Unpins the region loaded by {@link loadRegion}, so its nodes stream (and
   * are evicted) like any others.
   *
   * @param id - Point cloud id
   */
  clearPinnedRegion(id: string): void {
    this._streamingLoaders.get(id)?.clearPinnedRegion();
  }

  /**
   * Whether a streamed cloud still has node requests queued or in flight.
   *
   * @param id - Point cloud id
   * @returns True while nodes are loading
   */
  isStreamingLoading(id: string): boolean {
    const tiles = this._tileSets.get(id);
    if (tiles) return tiles.tileSet.isLoading();
    const loader = this._streamingLoaders.get(id) ?? this._eptStreamingLoaders.get(id);
    return loader?.isLoading() ?? false;
  }

  // ==================== LiDAR API ====================

  /**
   * Loads a point cloud from a URL, File, or ArrayBuffer.
   * For COPC files loaded from URL, defaults to dynamic streaming mode.
   * Non-COPC files or local files use full download mode.
   *
   * @param source - URL string, File object, or ArrayBuffer
   * @param options - Optional loading options including loadingMode override
   * @returns Promise resolving to the point cloud info
   */
  async loadPointCloud(
    source: string | File | ArrayBuffer,
    options?: { loadingMode?: CopcLoadingMode }
  ): Promise<PointCloudInfo> {
    // A virtual point cloud loads as a tile set.
    if (typeof source === 'string' && isVpcUrl(source)) {
      return this.loadPointCloudTileSet(source);
    }
    if (source instanceof File && isVpcUrl(source.name)) {
      return this.loadPointCloudTileSet(source);
    }

    // Route EPT URLs (ending with ept.json) to the EPT streaming loader.
    // The URL rules live in utils/point-cloud-url so hosts can share them.
    if (typeof source === 'string' && isEptUrl(source)) {
      return this.loadPointCloudEptStreaming(source);
    }

    // Check if this is a COPC file
    const isCopcFile =
      source instanceof File && /\.copc\./i.test(source.name);

    const isCopc = (typeof source === 'string' && isCopcUrl(source)) || isCopcFile;

    // Determine loading mode:
    // - If explicitly specified in options, use that
    // - If set in control options, use that
    // - For COPC (URL or local file), default to 'dynamic'
    // - Otherwise default to 'full'
    const mode =
      options?.loadingMode ??
      this._options.copcLoadingMode ??
      (isCopc ? 'dynamic' : 'full');

    // Use streaming mode for COPC sources with dynamic mode
    if (mode === 'dynamic' && isCopc) {
      return this.loadPointCloudStreaming(source);
    }

    const id = generateId('pc');

    // Determine name
    let name: string;
    if (typeof source === 'string') {
      name = getFilename(source);
    } else if (source instanceof File) {
      name = source.name;
    } else {
      name = `PointCloud ${id}`;
    }

    // Update state
    this.setState({ loading: true, error: null });
    this._emit('loadstart');

    // Progress callback to update the UI
    const onProgress = (progress: number, message: string) => {
      this._panelBuilder?.updateLoadingProgress(progress, message);
    };

    try {
      // Load the point cloud with progress reporting
      const data = await this._loader.load(source, onProgress);

      // Report final progress
      onProgress(95, 'Creating visualization layers...');

      // Add to manager
      this._pointCloudManager?.addPointCloud(id, data);

      // Auto Z offset: calculate and apply based on 2nd percentile of elevation
      let zOffsetBase: number | undefined;
      let zOffset: number | undefined;
      let zOffsetEnabled = this._state.zOffsetEnabled;

      if (this._options.autoZOffset && !this._manualZOffset && data.positions && data.pointCount > 0) {
        // Extract Z values and compute 2nd percentile (same as used for elevation coloring)
        const zValues = new Float32Array(data.pointCount);
        for (let i = 0; i < data.pointCount; i++) {
          zValues[i] = data.positions[i * 3 + 2] ?? 0;
        }
        const percentileBounds = computePercentileBounds(zValues, 2, 98);
        zOffsetBase = percentileBounds.min; // 2% percentile value (ground level)
        // Apply negative offset to convert absolute elevation to relative height above ground
        zOffset = -zOffsetBase;
        zOffsetEnabled = true;
        this._pointCloudManager?.setZOffset(zOffset);
        console.log(`Auto Z offset applied: zOffsetBase=${zOffsetBase.toFixed(1)}, zOffset=${zOffset.toFixed(1)}, enabled=${zOffsetEnabled}`);
      } else if (this._manualZOffset) {
        // User explicitly set zOffset — apply it now that the point cloud is loaded
        this._pointCloudManager?.setZOffset(this._state.zOffset);
        zOffset = this._state.zOffset;
        zOffsetEnabled = this._state.zOffsetEnabled;
        console.log(`Manual Z offset applied: zOffset=${zOffset}, enabled=${zOffsetEnabled}`);
      } else {
        console.log('Auto Z offset skipped - conditions not met');
      }

      onProgress(100, 'Complete!');

      // Create info object
      const info: PointCloudInfo = {
        id,
        name,
        pointCount: data.pointCount,
        bounds: data.bounds,
        hasRGB: data.hasRGB,
        hasIntensity: data.hasIntensity,
        hasClassification: data.hasClassification,
        source: typeof source === 'string' ? source : 'file',
        wkt: data.wkt,
      };

      // Extract available classifications and merge with existing
      const newClassifications = getAvailableClassifications(data);
      const mergedClassifications = new Set([
        ...this._state.availableClassifications,
        ...newClassifications,
      ]);

      // Update state (include z-offset values to trigger panel update)
      const pointClouds = [...this._state.pointClouds, info];
      this.setState({
        loading: false,
        pointClouds,
        activePointCloudId: id,
        availableClassifications: mergedClassifications,
        zOffsetBase,
        zOffset: zOffset ?? this._state.zOffset,
        zOffsetEnabled,
      });

      // Update computed color bounds for colorbar display
      const attributeBoundsChanged = this._updateComputedColorBounds();
      this._panelBuilder?.updateState(this._state);
      if (attributeBoundsChanged) this._emit('statechange');

      // Emit load event
      this._emitWithData('load', { pointCloud: info });

      // Auto-zoom to the loaded point cloud
      if (this._options.autoZoom) {
        this.flyToPointCloud(id);
      }

      return info;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));

      // Check if this is a CORS error and source is a URL - fallback to download
      const isCorsError =
        error.message.includes('CORS') ||
        error.message === 'Failed to fetch' ||
        (err instanceof TypeError && error.message === 'Failed to fetch');

      const isUrl =
        typeof source === 'string' &&
        (source.startsWith('http://') || source.startsWith('https://'));

      if (isCorsError && isUrl) {
        console.warn(
          `CORS error detected for ${source}. Falling back to download mode...`
        );

        this._panelBuilder?.updateLoadingProgress(5, 'CORS blocked - downloading file...');

        // Fallback to full download
        return this._loadPointCloudFullDownload(source);
      }

      this.setState({
        loading: false,
        error: `Failed to load: ${error.message}`,
      });
      this._emitWithData('loaderror', { error });
      throw error;
    }
  }

  /**
   * Unloads a point cloud.
   *
   * @param id - ID of the point cloud to unload (or undefined to unload all)
   */
  unloadPointCloud(id?: string): void {
    if (id) {
      // Check if this is a streaming point cloud (COPC or EPT)
      if (
        this._streamingLoaders.has(id) ||
        this._eptStreamingLoaders.has(id) ||
        this._tileSets.has(id)
      ) {
        this.stopStreaming(id);
        return;
      }

      this._pointCloudManager?.removePointCloud(id);
      const pointClouds = this._state.pointClouds.filter((pc) => pc.id !== id);

      const stateUpdate: Partial<LidarState> = {
        pointClouds,
        activePointCloudId:
          this._state.activePointCloudId === id
            ? pointClouds[0]?.id || null
            : this._state.activePointCloudId,
      };

      this._setStateAfterRemoval(stateUpdate);
      this._emitWithData('unload', { pointCloud: { id } });
    } else {
      // Unload all including streaming
      // Emit unload events for each point cloud before clearing
      const allIds = this._state.pointClouds.map((pc) => pc.id);
      this.stopStreaming();
      this._pointCloudManager?.clear();
      this._setStateAfterRemoval({
        pointClouds: [],
        activePointCloudId: null,
      });
      // Emit unload event for each removed point cloud
      for (const removedId of allIds) {
        this._emitWithData('unload', { pointCloud: { id: removedId } });
      }
    }
  }

  /**
   * Loads a point cloud using streaming (on-demand) loading.
   * Ideal for large COPC files - supports both URLs and local files.
   * Points are loaded dynamically based on viewport and zoom level.
   *
   * @param source - URL string, File object, or ArrayBuffer
   * @param options - Optional streaming options
   * @returns Promise resolving to initial point cloud info
   */
  async loadPointCloudStreaming(
    source: string | File | ArrayBuffer,
    options?: StreamingLoaderOptions
  ): Promise<PointCloudInfo> {
    const id = generateId('pc-stream');

    // Determine name based on source type
    let name: string;
    if (typeof source === 'string') {
      name = getFilename(source);
    } else if (source instanceof File) {
      name = source.name;
    } else {
      name = `PointCloud ${id}`;
    }

    this.setState({ loading: true, error: null, streamingActive: true });
    this._emit('loadstart');
    this._emit('streamingstart');

    try {
      // Create streaming loader with options
      const streamingLoader = new CopcStreamingLoader(source, {
        pointBudget: options?.pointBudget ?? this._options.streamingPointBudget,
        maxConcurrentRequests:
          options?.maxConcurrentRequests ?? this._options.streamingMaxConcurrentRequests,
        viewportDebounceMs:
          options?.viewportDebounceMs ?? this._options.streamingViewportDebounceMs,
        minDetailZoom: options?.minDetailZoom ?? 10,
        maxOctreeDepth: options?.maxOctreeDepth ?? 20,
      });

      // Initialize - reads header and root hierarchy
      this._panelBuilder?.updateLoadingProgress(10, 'Initializing COPC file...');
      const { bounds, totalPoints, hasRGB, spacing } =
        await streamingLoader.initialize();

      // The control may have been removed while initialize() was awaiting.
      if (!this._map) {
        streamingLoader.destroy();
        throw createAbortError();
      }

      this._panelBuilder?.updateLoadingProgress(20, 'Setting up streaming...');

      // Track if auto Z offset has been applied for this streaming dataset
      let autoZOffsetApplied = false;

      // Setup callback for when points are loaded
      streamingLoader.setOnPointsLoaded((data) => {
        this._pointCloudManager?.updatePointCloud(id, data);
        this._refreshAttributeColorBounds();

        // Auto Z offset: use bounds.minZ from the COPC header (reliable source)
        if (this._options.autoZOffset && !this._manualZOffset && !autoZOffsetApplied && data.bounds) {
          // Use bounds.minZ as the ground level (from file header, always accurate)
          const zOffsetBase = data.bounds.minZ;

          // Apply negative offset to convert absolute elevation to relative height above ground
          const zOffset = -zOffsetBase;
          this._pointCloudManager?.setZOffset(zOffset);
          console.log(`Auto Z offset applied (streaming): ${zOffset.toFixed(1)}m (ground level from bounds: ${zOffsetBase.toFixed(1)}m)`);
          // Update state to trigger panel slider update
          this.setState({
            zOffsetBase,
            zOffset,
            zOffsetEnabled: true,
          });
          autoZOffsetApplied = true;
        } else if (this._manualZOffset && !autoZOffsetApplied) {
          this._pointCloudManager?.setZOffset(this._state.zOffset);
          autoZOffsetApplied = true;
        }

        // Extract and merge classifications from streamed data
        const newClassifications = getAvailableClassifications(data);
        if (newClassifications.size > 0) {
          const mergedClassifications = new Set([
            ...this._state.availableClassifications,
            ...newClassifications,
          ]);
          // Only update if we have new classifications
          if (mergedClassifications.size > this._state.availableClassifications.size) {
            this.setState({ availableClassifications: mergedClassifications });
          }
        }
      });

      // Setup event handlers
      streamingLoader.on('progress', (_, data) => {
        const progress = data as StreamingProgressEvent;
        this.setState({
          streamingProgress: {
            loadedNodes: progress.loadedNodes,
            loadedPoints: progress.loadedPoints,
            queueSize: progress.queueSize,
            isLoading: progress.isLoading,
          },
        });

        const percent = Math.min(
          99,
          20 + Math.round((progress.loadedPoints / progress.pointBudget) * 70)
        );
        this._panelBuilder?.updateLoadingProgress(
          percent,
          `Streaming: ${progress.loadedPoints.toLocaleString()} points loaded`
        );

        this._emit('streamingprogress');
      });

      streamingLoader.on('budgetreached', () => {
        this._emit('budgetreached');
      });

      // Store the streaming loader
      this._streamingLoaders.set(id, streamingLoader);

      // Create viewport manager for this dataset
      const viewportManager = new ViewportManager(
        this._map!,
        (viewport) => this._handleViewportChangeForStreaming(viewport, id),
        {
          debounceMs:
            options?.viewportDebounceMs ?? this._options.streamingViewportDebounceMs,
          minDetailZoom: options?.minDetailZoom ?? 10,
          maxOctreeDepth: options?.maxOctreeDepth ?? 20,
          spacing,
        }
      );

      // Store the viewport manager
      this._viewportManagers.set(id, viewportManager);

      // Create initial point cloud info
      const info: PointCloudInfo = {
        id,
        name: `${name}`,
        pointCount: totalPoints,
        bounds,
        hasRGB,
        hasIntensity: true,
        hasClassification: true,
        source: typeof source === 'string' ? source : name,
        wkt: undefined, // Will be available after first load
      };

      // Update state
      const pointClouds = [...this._state.pointClouds, info];
      this.setState({
        loading: false,
        pointClouds,
        activePointCloudId: id,
      });

      // Update computed color bounds for colorbar display
      const attributeBoundsChanged = this._updateComputedColorBounds();
      this._panelBuilder?.updateState(this._state);
      if (attributeBoundsChanged) this._emit('statechange');

      // Start viewport-based loading
      viewportManager.start();

      // Auto-zoom if enabled
      if (this._options.autoZoom) {
        // Validate and clamp bounds to valid WGS84 range before calling fitBounds
        const clampedMinY = Math.max(-90, Math.min(90, bounds.minY));
        const clampedMaxY = Math.max(-90, Math.min(90, bounds.maxY));
        const clampedMinX = Math.max(-180, Math.min(180, bounds.minX));
        const clampedMaxX = Math.max(-180, Math.min(180, bounds.maxX));

        // First fly to bounds
        this._map?.fitBounds(
          [
            [clampedMinX, clampedMinY],
            [clampedMaxX, clampedMaxY],
          ],
          {
            padding: 50,
            duration: 1000,
          }
        );

        // Wait for fly animation then trigger viewport update
        setTimeout(() => {
          viewportManager.forceUpdate();
        }, 1100);
      }

      this._emitWithData('load', { pointCloud: info });

      return info;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));

      // The control was removed mid-load: release this dataset's resources
      // and rethrow without error state or CORS fallback. Any other abort
      // (for example a cancelled fetch) is a load failure, handled below.
      if (error.name === 'AbortError' && !this._map) {
        this._streamingLoaders.get(id)?.destroy();
        this._streamingLoaders.delete(id);
        this._copcViewportRequestIds.delete(id);
        this._viewportManagers.get(id)?.destroy();
        this._viewportManagers.delete(id);
        throw error;
      }

      // Check if this is a CORS error - fallback to downloading the file (only for URL sources)
      const isCorsError =
        error.message.includes('CORS') ||
        error.message === 'Failed to fetch' ||
        (err instanceof TypeError && error.message === 'Failed to fetch');

      if (isCorsError && typeof source === 'string') {
        console.warn(
          `CORS error detected for ${source}. Falling back to download mode...`
        );

        // Clean up streaming state for this dataset
        const streamingLoader = this._streamingLoaders.get(id);
        if (streamingLoader) {
          streamingLoader.destroy();
          this._streamingLoaders.delete(id);
        }
        this._copcViewportRequestIds.delete(id);
        const viewportManager = this._viewportManagers.get(id);
        if (viewportManager) {
          viewportManager.destroy();
          this._viewportManagers.delete(id);
        }

        // Update streamingActive state based on remaining loaders
        const hasActiveStreaming = this._streamingLoaders.size > 0;

        // Reset state and try downloading
        this.setState({
          loading: true,
          streamingActive: hasActiveStreaming,
          error: null,
        });

        this._panelBuilder?.updateLoadingProgress(5, 'CORS blocked - downloading file...');

        // Fallback to full download
        return this._loadPointCloudFullDownload(source);
      }

      this.setState({
        loading: false,
        streamingActive: false,
        error: `Failed to load: ${error.message}`,
      });
      const streamingLoader = this._streamingLoaders.get(id);
      if (streamingLoader) {
        streamingLoader.destroy();
        this._streamingLoaders.delete(id);
      }
      this._copcViewportRequestIds.delete(id);
      this._viewportManagers.get(id)?.destroy();
      this._viewportManagers.delete(id);
      this._emitWithData('loaderror', { error });
      throw error;
    }
  }

  /**
   * Loads a virtual point cloud as one point cloud. Only the list of tiles is
   * read up front: a tile is opened when it is in view and the map is zoomed in
   * to `minDetailZoom`, and closed when it leaves. The footprints of the other
   * tiles are drawn.
   *
   * @param source - VPC URL, `.vpc` file, or `{ href, bbox }` list
   * @param options - Name, point budget and limits for the set
   * @returns Info about the set. `pointCount` is the VPC's total, or 0 when it
   *   does not give one
   */
  async loadPointCloudTileSet(
    source: VpcSource,
    options: TileSetLoadOptions = {}
  ): Promise<PointCloudInfo> {
    const id = generateId('pc-tiles');
    this.setState({ loading: true, error: null });
    this._emit('loadstart');

    try {
      const { tiles, bounds, skipped } = await readVpc(source);
      // The control may have been removed while the list was being read.
      if (!this._map) throw createAbortError();
      if (skipped.length > 0) {
        console.warn(`Skipped ${skipped.length} unusable VPC tiles:`, skipped);
      }

      const sourceName =
        typeof source === 'string' ? source : source instanceof File ? source.name : '';
      const name =
        options.name ?? (sourceName ? getFilename(sourceName) : `Tile set (${tiles.length})`);
      const [west, south, east, north] = bounds;
      const info: PointCloudInfo = {
        id,
        name,
        pointCount: tiles.reduce((sum, tile) => sum + (tile.pointCount ?? 0), 0),
        // Heights are unknown until tile headers are read. `maxX` is past 180
        // when the set crosses the antimeridian.
        bounds: {
          minX: west,
          minY: south,
          minZ: 0,
          maxX: east,
          maxY: north,
          maxZ: 0,
        },
        hasRGB: false,
        hasIntensity: true,
        hasClassification: true,
        source: typeof source === 'string' ? source : sourceName || name,
        tileCount: tiles.length,
        heightsKnown: false,
      };

      this._startTileSet(id, tiles, options);

      this.setState({
        loading: false,
        streamingActive: true,
        pointClouds: [...this._state.pointClouds, info],
        activePointCloudId: id,
      });
      this._panelBuilder?.updateState(this._state);
      this._emit('streamingstart');
      this._emitWithData('load', { pointCloud: info });

      if (this._options.autoZoom) this.flyToPointCloud(id);

      return info;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (error.name === 'AbortError' && !this._map) throw error;
      this.setState({ loading: false, error: `Failed to load: ${error.message}` });
      this._emitWithData('loaderror', { error });
      throw error;
    }
  }

  /** Sets up the tile set, its footprints and its viewport listener. */
  private _startTileSet(id: string, tiles: VpcTile[], options: TileSetLoadOptions): void {
    this._pointCloudManager?.addGroup(id);
    const minDetailZoom = options.minDetailZoom ?? 12;

    const tileSet = new TileSet(
      tiles,
      {
        pointBudget: options.pointBudget ?? this._options.streamingPointBudget,
        maxOpenTiles: options.maxOpenTiles ?? 8,
        minDetailZoom,
      },
      {
        // A new id each time: a header still being read for a tile that was
        // closed and wanted again must not touch the newer one.
        open: (tile, index, pointBudget) =>
          this._openTile(id, generateId(`${id}-${index}`), tile, pointBudget),
        onFirstTiles: (minZ) => this._applyTileSetZOffset(minZ),
        onChange: (openIndices) => this._drawFootprints(id, openIndices),
        onTileError: (tile, error) => {
          console.warn(`Failed to open tile ${tile.url}:`, error);
          this._emitWithData('loaderror', { error });
        },
      }
    );
    this._tileSets.set(id, { tileSet, tiles });

    const viewportManager = new ViewportManager(
      this._map!,
      ({ bounds, center, zoom }) => tileSet.update({ bounds, center, zoom }),
      { debounceMs: this._options.streamingViewportDebounceMs, minDetailZoom }
    );
    this._viewportManagers.set(id, viewportManager);
    // Updates once now, then whenever the map moves.
    viewportManager.start();
  }

  /** Reads one tile's header and prepares it to stream as part of a set. */
  private async _openTile(
    setId: string,
    tileId: string,
    tile: VpcTile,
    pointBudget: number
  ): Promise<TileHandle> {
    const loaderOptions: StreamingLoaderOptions = {
      pointBudget,
      maxConcurrentRequests: this._options.streamingMaxConcurrentRequests,
      viewportDebounceMs: this._options.streamingViewportDebounceMs,
    };
    const loader =
      tile.type === 'ept'
        ? new EptStreamingLoader(tile.url, loaderOptions)
        : new CopcStreamingLoader(tile.url, loaderOptions);

    let header: Awaited<ReturnType<CopcStreamingLoader['initialize']>>;
    try {
      header = await loader.initialize();
    } catch (err) {
      loader.destroy();
      throw err;
    }
    this._addTileHeights(setId, header.bounds);

    // Each tile picks its own octree depth from its own spacing.
    const viewports = this._map
      ? new ViewportManager(this._map, () => {}, { spacing: header.spacing })
      : null;

    loader.setOnPointsLoaded((data) => {
      if (!this._tileSets.has(setId)) return;
      this._pointCloudManager?.updateGroupMember(setId, tileId, data);

      const classifications = new Set([
        ...this._state.availableClassifications,
        ...getAvailableClassifications(data),
      ]);
      if (classifications.size > this._state.availableClassifications.size) {
        this.setState({ availableClassifications: classifications });
      }
      const attributeBoundsChanged = this._updateComputedColorBounds();
      this._panelBuilder?.updateState(this._state);
      if (attributeBoundsChanged) this._emit('statechange');
      this._emit('streamingprogress');
    });

    if (loader instanceof EptStreamingLoader) {
      this._eptStreamingLoaders.set(tileId, loader);
    } else {
      this._streamingLoaders.set(tileId, loader);
    }

    return {
      minZ: header.bounds.minZ,
      stream: () => {
        if (!viewports) return;
        const viewport = viewports.getCurrentViewport();
        if (loader instanceof EptStreamingLoader) {
          void this._handleViewportChangeForEptStreaming(viewport, tileId);
        } else {
          void this._handleViewportChangeForStreaming(viewport, tileId);
        }
      },
      setPointBudget: (budget) => {
        const resized = loader.setPointBudget(budget);
        if (resized) void loader.loadQueuedNodes();
        return resized;
      },
      setPaused: (paused) => {
        loader.setPaused(paused);
        if (!paused) return;
        // As for a standalone cloud: a viewport update still in flight must
        // not go on to evict or reset loaded points.
        const requestIds =
          loader instanceof EptStreamingLoader
            ? this._eptViewportRequestIds
            : this._copcViewportRequestIds;
        requestIds.set(tileId, (requestIds.get(tileId) ?? 0) + 1);
      },
      isLoading: () => loader.isLoading(),
      close: () => {
        loader.destroy();
        this._streamingLoaders.delete(tileId);
        this._eptStreamingLoaders.delete(tileId);
        this._copcViewportRequestIds.delete(tileId);
        this._eptViewportRequestIds.delete(tileId);
        // The tiles left may be recolored without loading anything new.
        const recolored = this._pointCloudManager?.removePointCloud(tileId);
        const attributeBoundsChanged = this._updateComputedColorBounds();
        if (recolored || attributeBoundsChanged) {
          this._panelBuilder?.updateState(this._state);
          this._emit('statechange');
        }
      },
    };
  }

  /**
   * Widens a tile set's raw elevation range with one tile's header, for the
   * elevation filter and the metadata panel.
   */
  private _addTileHeights(setId: string, { minZ, maxZ }: PointCloudBounds): void {
    const entry = this._tileSets.get(setId);
    if (!entry) return;
    const [low, high] = entry.zRange ?? [Infinity, -Infinity];
    if (minZ >= low && maxZ <= high) return;
    entry.zRange = [Math.min(low, minZ), Math.max(high, maxZ)];
    const [nextMin, nextMax] = entry.zRange;

    this.setState({
      pointClouds: this._state.pointClouds.map((pc) =>
        pc.id === setId
          ? { ...pc, heightsKnown: true, bounds: { ...pc.bounds, minZ: nextMin, maxZ: nextMax } }
          : pc
      ),
    });
    this._panelBuilder?.updateState(this._state);
  }

  /** Gives a whole tile set one elevation offset. */
  private _applyTileSetZOffset(minZ: number): void {
    if (this._manualZOffset) {
      this._pointCloudManager?.setZOffset(this._state.zOffset);
    } else if (this._options.autoZOffset) {
      this._pointCloudManager?.setZOffset(-minZ);
      this.setState({ zOffsetBase: minZ, zOffset: -minZ, zOffsetEnabled: true });
    }
  }

  /** Outlines the tiles of a set that are not open. */
  private _drawFootprints(id: string, openIndices: Set<number>): void {
    const entry = this._tileSets.get(id);
    if (!entry) return;
    entry.openIndices = openIndices;
    const layerId = `tileset-${id}-footprints`;

    this._deckOverlay?.addLayer(
      layerId,
      new PathLayer<VpcTile>({
        id: layerId,
        data: entry.tiles.filter((_, index) => !openIndices.has(index)),
        visible: this._pointCloudManager?.getPointCloudVisibility(id) ?? true,
        opacity: this._pointCloudManager?.getPointCloudOpacity(id) ?? this._state.opacity,
        getPath: ({ bbox: [west, south, east, north] }) => {
          const right = east < west ? east + 360 : east;
          return [
            [west, south],
            [right, south],
            [right, north],
            [west, north],
            [west, south],
          ];
        },
        getColor: [255, 170, 0, 255],
        getWidth: 1.5,
        widthUnits: 'pixels',
      })
    );
  }

  /** Redraws footprints after a set's visibility or opacity changed. */
  private _refreshFootprints(id?: string): void {
    for (const [setId, { openIndices }] of this._tileSets) {
      if (id === undefined || id === setId) {
        this._drawFootprints(setId, openIndices ?? new Set());
      }
    }
  }

  /** Closes a tile set's tiles and removes its footprints. */
  private _destroyTileSet(id: string): void {
    const entry = this._tileSets.get(id);
    if (!entry) return;
    this._tileSets.delete(id);
    this._pointCloudManager?.removePointCloud(id);
    entry.tileSet.destroy();
    this._deckOverlay?.removeLayer(`tileset-${id}-footprints`);
  }

  /**
   * Loads an EPT (Entwine Point Tile) dataset using streaming (on-demand) loading.
   * Points are loaded dynamically based on viewport and zoom level.
   *
   * @param eptUrl - URL to ept.json file
   * @param options - Optional streaming options
   * @returns Promise resolving to initial point cloud info
   */
  async loadPointCloudEptStreaming(
    eptUrl: string,
    options?: StreamingLoaderOptions
  ): Promise<PointCloudInfo> {
    const id = generateId('ept-stream');
    const name = getFilename(eptUrl.replace('/ept.json', ''));

    this.setState({ loading: true, error: null, streamingActive: true });
    this._emit('loadstart');
    this._emit('streamingstart');

    try {
      // Create EPT streaming loader
      const eptLoader = new EptStreamingLoader(eptUrl, {
        pointBudget: options?.pointBudget ?? this._options.streamingPointBudget,
        maxConcurrentRequests:
          options?.maxConcurrentRequests ?? this._options.streamingMaxConcurrentRequests,
        viewportDebounceMs:
          options?.viewportDebounceMs ?? this._options.streamingViewportDebounceMs,
        minDetailZoom: options?.minDetailZoom ?? 10,
        maxOctreeDepth: options?.maxOctreeDepth ?? 20,
      });

      // Initialize - reads ept.json metadata
      this._panelBuilder?.updateLoadingProgress(10, 'Initializing EPT dataset...');
      const { bounds, totalPoints, hasRGB, spacing } = await eptLoader.initialize();

      // The control may have been removed while initialize() was awaiting.
      if (!this._map) {
        eptLoader.destroy();
        throw createAbortError();
      }

      this._panelBuilder?.updateLoadingProgress(20, 'Setting up streaming...');

      // Track if auto Z offset has been applied
      let autoZOffsetApplied = false;

      // Setup callback for when points are loaded
      eptLoader.setOnPointsLoaded((data) => {
        this._pointCloudManager?.updatePointCloud(id, data);
        this._refreshAttributeColorBounds();

        // Auto Z offset
        if (this._options.autoZOffset && !this._manualZOffset && !autoZOffsetApplied && data.bounds) {
          const zOffsetBase = data.bounds.minZ;
          const zOffset = -zOffsetBase;
          this._pointCloudManager?.setZOffset(zOffset);
          console.log(`Auto Z offset applied (EPT streaming): ${zOffset.toFixed(1)}m`);
          this.setState({
            zOffsetBase,
            zOffset,
            zOffsetEnabled: true,
          });
          autoZOffsetApplied = true;
        } else if (this._manualZOffset && !autoZOffsetApplied) {
          this._pointCloudManager?.setZOffset(this._state.zOffset);
          autoZOffsetApplied = true;
        }

        // Extract and merge classifications
        const newClassifications = getAvailableClassifications(data);
        if (newClassifications.size > 0) {
          const mergedClassifications = new Set([
            ...this._state.availableClassifications,
            ...newClassifications,
          ]);
          if (mergedClassifications.size > this._state.availableClassifications.size) {
            this.setState({ availableClassifications: mergedClassifications });
          }
        }
      });

      // Setup event handlers
      eptLoader.on('progress', (_, data) => {
        const progress = data as StreamingProgressEvent;
        this.setState({
          streamingProgress: {
            loadedNodes: progress.loadedNodes,
            loadedPoints: progress.loadedPoints,
            queueSize: progress.queueSize,
            isLoading: progress.isLoading,
          },
        });

        const percent = Math.min(
          99,
          20 + Math.round((progress.loadedPoints / progress.pointBudget) * 70)
        );
        this._panelBuilder?.updateLoadingProgress(
          percent,
          `Streaming EPT: ${progress.loadedPoints.toLocaleString()} points loaded`
        );

        this._emit('streamingprogress');
      });

      eptLoader.on('budgetreached', () => {
        this._emit('budgetreached');
      });

      // Store the EPT loader
      this._eptStreamingLoaders.set(id, eptLoader);

      // Create viewport manager for this dataset
      const viewportManager = new ViewportManager(
        this._map!,
        (viewport) => this._handleViewportChangeForEptStreaming(viewport, id),
        {
          debounceMs:
            options?.viewportDebounceMs ?? this._options.streamingViewportDebounceMs,
          minDetailZoom: options?.minDetailZoom ?? 10,
          maxOctreeDepth: options?.maxOctreeDepth ?? 20,
          spacing,
        }
      );

      this._viewportManagers.set(id, viewportManager);

      // Get metadata for WKT
      const metadata = eptLoader.getMetadata();

      // Create initial point cloud info
      const info: PointCloudInfo = {
        id,
        name: `${name} (EPT)`,
        pointCount: totalPoints,
        bounds,
        hasRGB,
        hasIntensity: true,
        hasClassification: true,
        source: eptUrl,
        wkt: metadata?.srs?.wkt,
      };

      // Update state
      const pointClouds = [...this._state.pointClouds, info];
      this.setState({
        loading: false,
        pointClouds,
        activePointCloudId: id,
      });

      // Update computed color bounds for colorbar display
      const attributeBoundsChanged = this._updateComputedColorBounds();
      this._panelBuilder?.updateState(this._state);
      if (attributeBoundsChanged) this._emit('statechange');

      // Start viewport-based loading
      viewportManager.start();

      // Auto-zoom if enabled
      if (this._options.autoZoom) {
        // Validate and clamp bounds to valid WGS84 range before calling fitBounds
        const clampedMinY = Math.max(-90, Math.min(90, bounds.minY));
        const clampedMaxY = Math.max(-90, Math.min(90, bounds.maxY));
        const clampedMinX = Math.max(-180, Math.min(180, bounds.minX));
        const clampedMaxX = Math.max(-180, Math.min(180, bounds.maxX));

        this._map?.fitBounds(
          [
            [clampedMinX, clampedMinY],
            [clampedMaxX, clampedMaxY],
          ],
          {
            padding: 50,
            duration: 1000,
          }
        );

        setTimeout(() => {
          viewportManager.forceUpdate();
        }, 1100);
      }

      this._emitWithData('load', { pointCloud: info });

      return info;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));

      // Clean up on error
      const eptLoader = this._eptStreamingLoaders.get(id);
      if (eptLoader) {
        eptLoader.destroy();
        this._eptStreamingLoaders.delete(id);
      }
      this._eptViewportRequestIds.delete(id);
      const viewportManager = this._viewportManagers.get(id);
      if (viewportManager) {
        viewportManager.destroy();
        this._viewportManagers.delete(id);
      }

      // The control was removed mid-load: the resources are released above,
      // so report nothing. Any other abort is a load failure.
      if (error.name === 'AbortError' && !this._map) throw error;

      const hasActiveStreaming = this._streamingLoaders.size > 0 || this._eptStreamingLoaders.size > 0;

      this.setState({
        loading: false,
        streamingActive: hasActiveStreaming,
        error: `Failed to load EPT: ${error.message}`,
      });
      this._emitWithData('loaderror', { error });
      throw error;
    }
  }

  private async _handleViewportChangeForEptStreaming(
    viewport: ViewportInfo,
    datasetId: string,
    requestId?: number
  ): Promise<void> {
    const eptLoader = this._eptStreamingLoaders.get(datasetId);
    if (!eptLoader) return;

    try {
      const currentRequestId = requestId ?? (this._eptViewportRequestIds.get(datasetId) ?? 0) + 1;
      if (requestId === undefined) {
        this._eptViewportRequestIds.set(datasetId, currentRequestId);
      }

      if (this._eptViewportRequestIds.get(datasetId) !== currentRequestId) return;

      eptLoader.pruneQueueForViewport(viewport);

      const evictSucceeded = eptLoader.evictLoadedNodesOutsideViewport(viewport);
      if (!evictSucceeded) {
        this._rerunOnceEvictable(
          datasetId,
          currentRequestId,
          eptLoader,
          viewport,
          () =>
            this._eptStreamingLoaders.get(datasetId) === eptLoader &&
            this._eptViewportRequestIds.get(datasetId) === currentRequestId,
          () => this._handleViewportChangeForEptStreaming(viewport, datasetId, currentRequestId)
        );
      }

      let nodesToLoad = await eptLoader.selectNodesForViewport(viewport);
      // A pause or a newer viewport may have arrived meanwhile.
      if (this._eptViewportRequestIds.get(datasetId) !== currentRequestId) return;

      let resetSucceeded = false;
      const loadedPoints = eptLoader.getLoadedPointCount();
      const pointBudget = eptLoader.getPointBudget();
      const budgetReached = evictSucceeded && loadedPoints >= pointBudget * 0.8; // 80% threshold
      const minDepthForCoverage = Math.max(0, viewport.targetDepth - 2);

      // Check coverage ratio - if less than 50% is covered, we need to load more
      const coverageRatio = eptLoader.getViewportCoverageRatio(viewport, minDepthForCoverage);
      const needsCoverage = coverageRatio < 0.5;

      const hasPendingSubtrees = eptLoader.hasPendingSubtrees(viewport);
      const hasPendingWork = nodesToLoad.length > 0 || hasPendingSubtrees;

      // Reset if budget is reached but we need more coverage in current viewport
      if (budgetReached && needsCoverage && hasPendingWork) {
        resetSucceeded = eptLoader.resetLoadedData();
        if (resetSucceeded) {
          nodesToLoad = await eptLoader.selectNodesForViewport(viewport);
          if (this._eptViewportRequestIds.get(datasetId) !== currentRequestId) return;
        }
      }

      // Also check if we have very low coverage but some budget left -
      // this means we haven't loaded this area's subtrees yet
      if (!budgetReached && coverageRatio < 0.1 && nodesToLoad.length === 0) {
        // Force another subtree discovery pass
        nodesToLoad = await eptLoader.selectNodesForViewport(viewport);
        if (this._eptViewportRequestIds.get(datasetId) !== currentRequestId) return;
      }

      for (const node of nodesToLoad) {
        eptLoader.queueNode(node);
      }

      await eptLoader.loadQueuedNodes();

      if (this._eptViewportRequestIds.get(datasetId) !== currentRequestId) return;

      // Only retry if we need more coverage AND there's pending work
      // Don't retry if coverage is already good (>= 50%)
      if (budgetReached && needsCoverage && nodesToLoad.length > 0 && !resetSucceeded) {
        setTimeout(() => {
          this._handleViewportChangeForEptStreaming(viewport, datasetId, currentRequestId);
        }, 200);
        return;
      }

      // Continue loading subtrees if there are pending ones
      if (hasPendingSubtrees) {
        setTimeout(() => {
          this._handleViewportChangeForEptStreaming(viewport, datasetId, currentRequestId);
        }, 100);
      }
    } catch (err) {
      console.warn('Failed to load EPT nodes for viewport:', err);
    }
  }

  /**
   * Downloads a file from URL and loads it fully.
   * Used as fallback when streaming fails due to CORS.
   */
  private async _loadPointCloudFullDownload(url: string): Promise<PointCloudInfo> {
    const id = generateId('pc');
    const name = getFilename(url);

    try {
      this._panelBuilder?.updateLoadingProgress(10, 'Downloading file...');

      // Download the entire file
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const contentLength = response.headers.get('content-length');
      const total = contentLength ? parseInt(contentLength, 10) : 0;

      // Stream download with progress
      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error('Failed to get response reader');
      }

      const chunks: Uint8Array[] = [];
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        chunks.push(value);
        received += value.length;

        if (total > 0) {
          const percent = Math.round((received / total) * 50); // 0-50% for download
          this._panelBuilder?.updateLoadingProgress(
            10 + percent,
            `Downloading: ${(received / 1024 / 1024).toFixed(1)} MB`
          );
        }
      }

      // Combine chunks into ArrayBuffer
      const buffer = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) {
        buffer.set(chunk, offset);
        offset += chunk.length;
      }

      this._panelBuilder?.updateLoadingProgress(60, 'Processing point cloud...');

      // Load from buffer using the standard loader
      const onProgress = (progress: number, message: string) => {
        // Map 0-100 to 60-100
        const mappedProgress = 60 + (progress * 0.4);
        this._panelBuilder?.updateLoadingProgress(mappedProgress, message);
      };

      const data = await this._loader.load(buffer.buffer, onProgress);

      this._panelBuilder?.updateLoadingProgress(95, 'Creating visualization layers...');

      // Add to manager
      this._pointCloudManager?.addPointCloud(id, data);

      // Auto Z offset: calculate and apply based on 2nd percentile of elevation
      let zOffsetBase: number | undefined;
      let zOffset: number | undefined;
      let zOffsetEnabled = this._state.zOffsetEnabled;

      if (this._options.autoZOffset && !this._manualZOffset && data.positions && data.pointCount > 0) {
        const zValues = new Float32Array(data.pointCount);
        for (let i = 0; i < data.pointCount; i++) {
          zValues[i] = data.positions[i * 3 + 2] ?? 0;
        }
        const percentileBounds = computePercentileBounds(zValues, 2, 98);
        zOffsetBase = percentileBounds.min; // 2% percentile value (ground level)
        // Apply negative offset to convert absolute elevation to relative height above ground
        zOffset = -zOffsetBase;
        zOffsetEnabled = true;
        this._pointCloudManager?.setZOffset(zOffset);
        console.log(`Auto Z offset applied (download): ${zOffset.toFixed(1)}m (ground level: ${zOffsetBase.toFixed(1)}m)`);
      } else if (this._manualZOffset) {
        this._pointCloudManager?.setZOffset(this._state.zOffset);
        zOffset = this._state.zOffset;
        zOffsetEnabled = this._state.zOffsetEnabled;
      }

      this._panelBuilder?.updateLoadingProgress(100, 'Complete!');

      // Create info object
      const info: PointCloudInfo = {
        id,
        name,
        pointCount: data.pointCount,
        bounds: data.bounds,
        hasRGB: data.hasRGB,
        hasIntensity: data.hasIntensity,
        hasClassification: data.hasClassification,
        source: url,
        wkt: data.wkt,
      };

      // Extract available classifications and merge with existing
      const newClassifications = getAvailableClassifications(data);
      const mergedClassifications = new Set([
        ...this._state.availableClassifications,
        ...newClassifications,
      ]);

      // Update state (include z-offset values to trigger panel update)
      const pointClouds = [...this._state.pointClouds, info];
      this.setState({
        loading: false,
        pointClouds,
        activePointCloudId: id,
        availableClassifications: mergedClassifications,
        zOffsetBase,
        zOffset: zOffset ?? this._state.zOffset,
        zOffsetEnabled,
      });

      // Update computed color bounds for colorbar display
      const attributeBoundsChanged = this._updateComputedColorBounds();
      this._panelBuilder?.updateState(this._state);
      if (attributeBoundsChanged) this._emit('statechange');

      this._emitWithData('load', { pointCloud: info });

      // Auto-zoom
      if (this._options.autoZoom) {
        this.flyToPointCloud(id);
      }

      return info;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));

      // Check if this is also a CORS error
      const isCorsError =
        error.message.includes('CORS') ||
        error.message === 'Failed to fetch' ||
        (err instanceof TypeError && error.message === 'Failed to fetch');

      let errorMessage: string;
      if (isCorsError) {
        const hostname = new URL(url).hostname;
        errorMessage =
          `Cannot load from "${hostname}" - server blocks cross-origin requests (CORS). ` +
          `Please download the file manually and load it using the file picker above.`;
      } else {
        errorMessage = `Failed to download: ${error.message}`;
      }

      this.setState({
        loading: false,
        error: errorMessage,
      });
      this._emitWithData('loaderror', { error: new Error(errorMessage) });
      throw new Error(errorMessage);
    }
  }

  /**
   * Eviction can't run while requests are writing into the buffers. Rather than hold up node
   * selection, polls until it can evict, then reruns the viewport handler once with the
   * freed budget. Stops if `isCurrent` turns false, i.e. a newer viewport or an unload.
   */
  private _rerunOnceEvictable(
    datasetId: string,
    requestId: number,
    loader: Pick<EptStreamingLoader, 'evictLoadedNodesOutsideViewport'>,
    viewport: ViewportInfo,
    isCurrent: () => boolean,
    rerun: () => void
  ): void {
    if (this._pendingEvictions.get(datasetId) === requestId) {
      return;
    }
    this._pendingEvictions.set(datasetId, requestId);
    const poll = (): void => {
      if (this._pendingEvictions.get(datasetId) !== requestId) {
        return;
      }
      if (!isCurrent()) {
        this._pendingEvictions.delete(datasetId);
        return;
      }
      try {
        if (!loader.evictLoadedNodesOutsideViewport(viewport)) {
          setTimeout(poll, 200);
          return;
        }
      } catch (err) {
        // An event listener may throw; the rerun must still happen.
        console.warn('Failed to evict nodes outside the viewport:', err);
      }
      this._pendingEvictions.delete(datasetId);
      rerun();
    };
    setTimeout(poll, 200);
  }

  /**
   * Handles viewport changes for streaming mode.
   * Selects and loads nodes based on current viewport.
   *
   * @param viewport - Current viewport information
   * @param datasetId - ID of the dataset to load nodes for
   */
  private async _handleViewportChangeForStreaming(
    viewport: ViewportInfo,
    datasetId: string,
    requestId?: number
  ): Promise<void> {
    const streamingLoader = this._streamingLoaders.get(datasetId);
    if (!streamingLoader) return;

    try {
      const currentRequestId = requestId ?? (this._copcViewportRequestIds.get(datasetId) ?? 0) + 1;
      if (requestId === undefined) {
        this._copcViewportRequestIds.set(datasetId, currentRequestId);
      }

      if (this._copcViewportRequestIds.get(datasetId) !== currentRequestId) return;

      streamingLoader.pruneQueueForViewport(viewport);

      const evictSucceeded = streamingLoader.evictLoadedNodesOutsideViewport(viewport);
      if (!evictSucceeded) {
        this._rerunOnceEvictable(
          datasetId,
          currentRequestId,
          streamingLoader,
          viewport,
          () =>
            this._streamingLoaders.get(datasetId) === streamingLoader &&
            this._copcViewportRequestIds.get(datasetId) === currentRequestId,
          () => this._handleViewportChangeForStreaming(viewport, datasetId, currentRequestId)
        );
      }

      let nodesToLoad = await streamingLoader.selectNodesForViewport(viewport);

      if (this._copcViewportRequestIds.get(datasetId) !== currentRequestId) return;

      let resetSucceeded = false;
      const loadedPoints = streamingLoader.getLoadedPointCount();
      const pointBudget = streamingLoader.getPointBudget();
      const budgetReached = evictSucceeded && loadedPoints >= pointBudget * 0.8;
      const minDepthForCoverage = Math.max(0, viewport.targetDepth - 2);
      const coverageRatio = streamingLoader.getViewportCoverageRatio(viewport, minDepthForCoverage);
      const needsCoverage = coverageRatio < 0.5;
      const hasPendingWork = nodesToLoad.length > 0;

      // A pinned region is kept loaded; never reset it away for coverage.
      if (budgetReached && needsCoverage && hasPendingWork && !streamingLoader.hasPinnedRegion()) {
        resetSucceeded = streamingLoader.resetLoadedData();
        if (!resetSucceeded) {
          setTimeout(() => {
            this._handleViewportChangeForStreaming(viewport, datasetId, currentRequestId);
          }, 200);
          return;
        }
        nodesToLoad = await streamingLoader.selectNodesForViewport(viewport);
        if (this._copcViewportRequestIds.get(datasetId) !== currentRequestId) return;
      }

      // Queue nodes for loading
      for (const node of nodesToLoad) {
        streamingLoader.queueNode(node);
      }

      // Start loading. The loader self-drains its queue as each request
      // completes, so no follow-up pass is needed here.
      await streamingLoader.loadQueuedNodes();
    } catch (err) {
      console.warn('Failed to load nodes for viewport:', err);
    }
  }

  /**
   * Stops streaming loading and cleans up resources.
   *
   * @param id - Optional ID of specific streaming dataset to stop. If not provided, stops all.
   */
  stopStreaming(id?: string): void {
    if (id) {
      // Stop specific streaming dataset
      this._destroyTileSet(id);

      const viewportManager = this._viewportManagers.get(id);
      if (viewportManager) {
        viewportManager.destroy();
        this._viewportManagers.delete(id);
      }

      // Check COPC streaming loader
      const streamingLoader = this._streamingLoaders.get(id);
      if (streamingLoader) {
        streamingLoader.destroy();
        this._streamingLoaders.delete(id);
      }
      this._copcViewportRequestIds.delete(id);

      // Check EPT streaming loader
      const eptLoader = this._eptStreamingLoaders.get(id);
      if (eptLoader) {
        eptLoader.destroy();
        this._eptStreamingLoaders.delete(id);
      }

      // Remove point cloud from manager
      this._pointCloudManager?.removePointCloud(id);

      // Remove from state
      const pointClouds = this._state.pointClouds.filter((pc) => pc.id !== id);
      const hasActiveStreaming =
        this._streamingLoaders.size > 0 ||
        this._eptStreamingLoaders.size > 0 ||
        this._tileSets.size > 0;

      this._setStateAfterRemoval({
        pointClouds,
        activePointCloudId:
          this._state.activePointCloudId === id
            ? pointClouds[0]?.id || null
            : this._state.activePointCloudId,
        streamingActive: hasActiveStreaming,
        streamingProgress: hasActiveStreaming ? this._state.streamingProgress : undefined,
      });

      this._emit('streamingstop');
      this._emitWithData('unload', { pointCloud: { id } });
    } else {
      // Close every tile set first, which closes its tiles' loaders
      const tileSetIds = Array.from(this._tileSets.keys());
      for (const setId of tileSetIds) this._destroyTileSet(setId);

      // Stop all streaming datasets (COPC and EPT)
      const streamingIds = [
        ...tileSetIds,
        ...Array.from(this._streamingLoaders.keys()),
        ...Array.from(this._eptStreamingLoaders.keys()),
      ];

      // Destroy all viewport managers
      for (const viewportManager of this._viewportManagers.values()) {
        viewportManager.destroy();
      }
      this._viewportManagers.clear();

      // Destroy all COPC streaming loaders
      for (const streamingLoader of this._streamingLoaders.values()) {
        streamingLoader.destroy();
      }
      this._streamingLoaders.clear();
      this._copcViewportRequestIds.clear();

      // Destroy all EPT streaming loaders
      for (const eptLoader of this._eptStreamingLoaders.values()) {
        eptLoader.destroy();
      }
      this._eptStreamingLoaders.clear();
      this._eptViewportRequestIds.clear();

      // Remove all streaming point clouds from manager
      for (const streamingId of streamingIds) {
        this._pointCloudManager?.removePointCloud(streamingId);
      }

      // Remove streaming point clouds from state
      const pointClouds = this._state.pointClouds.filter(
        (pc) => !streamingIds.includes(pc.id)
      );

      this._setStateAfterRemoval({
        pointClouds,
        activePointCloudId:
          streamingIds.includes(this._state.activePointCloudId || '')
            ? pointClouds[0]?.id || null
            : this._state.activePointCloudId,
        streamingActive: false,
        streamingProgress: undefined,
      });

      if (streamingIds.length > 0) {
        this._emit('streamingstop');
        // Emit unload event for each removed streaming layer
        for (const removedId of streamingIds) {
          this._emitWithData('unload', { pointCloud: { id: removedId } });
        }
      }
    }
  }

  /**
   * Checks if streaming mode is currently active.
   *
   * @param id - Optional ID to check specific dataset. If not provided, checks if any streaming is active.
   * @returns True if streaming is active
   */
  isStreaming(id?: string): boolean {
    if (id) {
      return (
        this._streamingLoaders.has(id) ||
        this._eptStreamingLoaders.has(id) ||
        this._tileSets.has(id)
      );
    }
    return (
      this._streamingLoaders.size > 0 ||
      this._eptStreamingLoaders.size > 0 ||
      this._tileSets.size > 0
    );
  }

  /**
   * Gets the current streaming progress.
   *
   * @returns Streaming progress or undefined if not streaming
   */
  getStreamingProgress(): LidarState['streamingProgress'] {
    return this._state.streamingProgress;
  }

  /**
   * Sets the point size.
   *
   * @param size - Point size in pixels (at `pointSizeReferenceZoom` when set)
   */
  setPointSize(size: number): void {
    this._state.pointSize = size;
    this._pointCloudManager?.setPointSize(size);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Sets the opacity.
   *
   * @param opacity - Opacity value (0-1)
   */
  setOpacity(opacity: number): void {
    this._state.opacity = opacity;
    this._pointCloudManager?.setOpacity(opacity);
    this._refreshFootprints();
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Sets the color scheme.
   * Automatically switches colormap when changing to or from intensity, and resets
   * the color range and range filter when changing between gradient domains
   * (elevation, intensity, or a custom attribute), even by way of a scheme without one.
   *
   * @param scheme - Color scheme to apply
   */
  setColorScheme(scheme: ColorScheme): void {
    const previousScheme = this._state.colorScheme;
    this._state.colorScheme = scheme;
    this._pointCloudManager?.setColorScheme(scheme);

    // Auto-switch colormap and reset color range and range filter when changing between domains.
    // Schemes without a domain (classification, rgb) in between don't count as a change.
    if (isGradientColorScheme(previousScheme)) {
      this._lastGradientScheme = previousScheme;
    }
    const domainChanged =
      isGradientColorScheme(scheme) &&
      this._lastGradientScheme !== undefined &&
      colorSchemeToDomainKey(scheme) !== colorSchemeToDomainKey(this._lastGradientScheme);
    if (domainChanged) {
      // Reset color range to default percentile mode
      this._state.colorRange = {
        mode: 'percentile',
        percentileLow: 2,
        percentileHigh: 98,
      };
      this._pointCloudManager?.setColorRange(this._state.colorRange);
    }

    // Elevation has no range filter (the elevation filter covers it)
    if ((domainChanged || scheme === 'elevation') && this._state.filterRange !== null) {
      this._state.filterRange = null;
      this._pointCloudManager?.setFilterRange(null);
    }

    if (scheme === 'intensity' && previousScheme !== 'intensity') {
      // Switch to grayscale for intensity
      this._state.colormap = 'gray';
      this._pointCloudManager?.setColormap('gray');
    } else if (scheme !== 'intensity' && previousScheme === 'intensity' && isGradientColorScheme(scheme)) {
      // Switch back to viridis when leaving intensity for another gradient
      this._state.colormap = 'viridis';
      this._pointCloudManager?.setColormap('viridis');
    }

    // Update computed color bounds for the new scheme
    this._updateComputedColorBounds();

    this._panelBuilder?.updateState(this._state);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Sets the colormap for elevation/intensity coloring.
   *
   * @param colormap - The colormap name (e.g., 'viridis', 'plasma', 'turbo')
   */
  setColormap(colormap: ColormapName): void {
    this._state.colormap = colormap;
    this._pointCloudManager?.setColormap(colormap);
    this._updateComputedColorBounds();
    this._panelBuilder?.updateState(this._state);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Gets the current colormap.
   *
   * @returns The current colormap name
   */
  getColormap(): ColormapName {
    return this._state.colormap;
  }

  /**
   * Sets the color range configuration.
   *
   * @param config - The color range configuration
   */
  setColorRange(config: ColorRangeConfig): void {
    this._state.colorRange = config;
    this._pointCloudManager?.setColorRange(config);
    this._updateComputedColorBounds();
    this._panelBuilder?.updateState(this._state);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Gets the current color range configuration.
   *
   * @returns The current color range configuration
   */
  getColorRange(): ColorRangeConfig {
    return this._state.colorRange;
  }

  /**
   * Sets whether to use percentile range for elevation/intensity coloring.
   *
   * @param usePercentile - Whether to use percentile range (2-98%)
   */
  setUsePercentile(usePercentile: boolean): void {
    this._state.usePercentile = usePercentile;
    this._pointCloudManager?.setUsePercentile(usePercentile);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Gets whether percentile range is being used for coloring.
   *
   * @returns True if using percentile range
   */
  getUsePercentile(): boolean {
    return this._state.usePercentile;
  }

  /**
   * Sets the elevation range filter.
   *
   * @param min - Minimum elevation
   * @param max - Maximum elevation
   */
  setElevationRange(min: number, max: number): void {
    this._state.elevationRange = [min, max];
    this._pointCloudManager?.setElevationRange([min, max]);
    this._panelBuilder?.updateFilterCount(this._state);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Clears the elevation range filter.
   */
  clearElevationRange(): void {
    this._state.elevationRange = null;
    this._pointCloudManager?.setElevationRange(null);
    this._panelBuilder?.updateFilterCount(this._state);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Sets the range filter, excluding points whose value for the current
   * color scheme falls outside [min, max] or is no-data. Applies to intensity
   * and custom attributes. Ignored while coloring by elevation; use
   * {@link setElevationRange} instead.
   *
   * @param min - Minimum value
   * @param max - Maximum value
   */
  setFilterRange(min: number, max: number): void {
    if (this._state.colorScheme === 'elevation') return;
    this._state.filterRange = [min, max];
    this._pointCloudManager?.setFilterRange([min, max]);
    this._panelBuilder?.updateState(this._state);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Clears the range filter.
   */
  clearFilterRange(): void {
    this._state.filterRange = null;
    this._pointCloudManager?.setFilterRange(null);
    this._panelBuilder?.updateState(this._state);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Sets the return filter. While any group is hidden, points without a valid
   * return number are left out too. Point clouds without return attributes are
   * not filtered.
   *
   * @param groups - Return groups to leave out; empty to show every point
   */
  setHiddenReturns(groups: Iterable<ReturnGroup>): void {
    const hiddenReturns = new Set(normalizeReturnGroups(groups));
    this._state.hiddenReturns = hiddenReturns;
    this._pointCloudManager?.setHiddenReturns(hiddenReturns);
    this._panelBuilder?.updateState(this._state);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Gets the return groups that are left out.
   *
   * @returns The hidden return groups
   */
  getHiddenReturns(): ReturnGroup[] {
    return [...this._state.hiddenReturns];
  }

  /**
   * Sets whether overlap points are left out: those with the overlap flag or in
   * class 12. Applies in every color scheme.
   *
   * @param exclude - Whether to leave out overlap points
   */
  setExcludeOverlap(exclude: boolean): void {
    this._state.excludeOverlap = exclude;
    this._pointCloudManager?.setExcludeOverlap(exclude);
    this._panelBuilder?.updateState(this._state);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Gets whether overlap points are left out.
   *
   * @returns True if overlap points are left out
   */
  getExcludeOverlap(): boolean {
    return this._state.excludeOverlap;
  }

  /**
   * Sets whether noise points are left out: those in class 7 (low) or 18 (high).
   * Applies in every color scheme.
   *
   * @param exclude - Whether to leave out noise points
   */
  setExcludeNoise(exclude: boolean): void {
    this._state.excludeNoise = exclude;
    this._pointCloudManager?.setExcludeNoise(exclude);
    this._panelBuilder?.updateState(this._state);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Gets whether noise points are left out.
   *
   * @returns True if noise points are left out
   */
  getExcludeNoise(): boolean {
    return this._state.excludeNoise;
  }

  /**
   * Sets the isolated point filter, which leaves out points with next to nothing
   * around them although there are plenty of points above or below, such as birds
   * and unclassified noise. Thin features such as wires can be left out too where
   * few of their points are loaded. Applies in every color scheme.
   *
   * @param distance - Distance in meters within which points need neighbors, or
   *   null to show isolated points
   */
  setIsolationDistance(distance: number | null): void {
    const isolationDistance = normalizeIsolationDistance(distance);
    this._state.isolationDistance = isolationDistance;
    this._pointCloudManager?.setIsolationDistance(isolationDistance);
    this._panelBuilder?.cancelIsolationChange();
    this._panelBuilder?.updateState(this._state);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Gets the distance of the isolated point filter.
   *
   * @returns The distance in meters, or null when isolated points are shown
   */
  getIsolationDistance(): number | null {
    return this._state.isolationDistance;
  }

  /**
   * Sets the point budget.
   *
   * @param budget - Maximum number of points to display
   */
  setPointBudget(budget: number): void {
    this._state.pointBudget = budget;
    this._emit('statechange');
  }

  /**
   * Sets whether points are pickable (enables hover/click interactions).
   *
   * @param pickable - Whether points should be pickable
   */
  setPickable(pickable: boolean): void {
    this._state.pickable = pickable;
    this._pointCloudManager?.setPickable(pickable);

    // Hide tooltip when disabling pickable
    if (!pickable && this._tooltip) {
      this._tooltip.style.display = 'none';
    }

    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Sets whether Z offset adjustment is enabled.
   *
   * @param enabled - Whether Z offset is enabled
   */
  setZOffsetEnabled(enabled: boolean): void {
    this._state.zOffsetEnabled = enabled;
    if (!enabled) {
      // Reset offset to 0 when disabled
      this._state.zOffset = 0;
      this._pointCloudManager?.setZOffset(0);
    }
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Sets the Z offset value for vertical adjustment.
   *
   * @param offset - Z offset in meters
   */
  setZOffset(offset: number): void {
    this._manualZOffset = true;
    this._state.zOffset = offset;
    this._pointCloudManager?.setZOffset(offset);
    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Gets the current Z offset value.
   *
   * @returns Z offset in meters
   */
  getZOffset(): number {
    return this._state.zOffset;
  }

  /**
   * Enables or disables 3D terrain visualization.
   *
   * @param enabled - Whether terrain should be enabled
   */
  setTerrain(enabled: boolean): void {
    if (!this._map) return;

    // An empty ID means unset.
    const terrainSourceId = this._options.terrainSourceId || undefined;
    if (enabled && terrainSourceId && !this._map.getSource(terrainSourceId)) {
      // MapLibre throws for an unknown source, which would escape onAdd() and
      // leave the control half mounted. Leave the map's terrain alone instead.
      console.warn(`Terrain source "${terrainSourceId}" is not on the map; terrain stays off.`);
      this._state.terrainEnabled = false;
      this._panelBuilder?.updateState(this._state);
      this._emit('statechange');
      return;
    }

    this._state.terrainEnabled = enabled;

    if (enabled) {
      const sourceId = terrainSourceId ?? 'terrain-dem';

      // Add terrain source if not present (using AWS Terrain Tiles - free)
      if (!terrainSourceId && !this._map.getSource(sourceId)) {
        this._map.addSource('terrain-dem', {
          type: 'raster-dem',
          tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
          encoding: 'terrarium',
          tileSize: 256,
          maxzoom: 15,
        });
      }

      // Enable terrain
      this._map.setTerrain({
        source: sourceId,
        exaggeration: this._options.terrainExaggeration ?? 1.0,
      });
    } else {
      // Disable terrain
      this._map.setTerrain(null);
    }

    this._emit('stylechange');
    this._emit('statechange');
  }

  /**
   * Gets whether 3D terrain is currently enabled.
   *
   * @returns True if terrain is enabled
   */
  getTerrain(): boolean {
    return this._state.terrainEnabled;
  }

  /**
   * Gets information about loaded point clouds.
   *
   * @returns Array of point cloud info objects
   */
  getPointClouds(): PointCloudInfo[] {
    return [...this._state.pointClouds];
  }

  /**
   * Flies the map to a point cloud's bounds.
   *
   * @param id - ID of the point cloud (or undefined for active/first)
   */
  flyToPointCloud(id?: string): void {
    const targetId = id || this._state.activePointCloudId || this._state.pointClouds[0]?.id;
    if (!targetId || !this._map) return;

    // Try to get bounds from point cloud manager first (for loaded data)
    let bounds = this._pointCloudManager?.getPointCloudBounds(targetId);

    // Fall back to bounds from PointCloudInfo (for EPT streaming before data loads)
    if (!bounds) {
      const pcInfo = this._state.pointClouds.find(pc => pc.id === targetId);
      bounds = pcInfo?.bounds;
    }

    if (!bounds) {
      console.warn('Cannot fly to point cloud: no bounds available');
      return;
    }

    // Validate coordinates are in valid lat/lng range
    // `maxX` is past 180 for a tile set that crosses the antimeridian.
    if (Math.abs(bounds.minY) > 90 || Math.abs(bounds.maxY) > 90 ||
        Math.abs(bounds.minX) > 180 || bounds.maxX < -180 ||
        bounds.maxX - bounds.minX > 360) {
      console.error('Cannot fly to point cloud: coordinates are not in WGS84 range', bounds);
      return;
    }

    // Check for NaN or invalid values
    if (isNaN(bounds.minX) || isNaN(bounds.minY) || isNaN(bounds.maxX) || isNaN(bounds.maxY)) {
      console.error('Cannot fly to point cloud: bounds contain NaN values', bounds);
      return;
    }

    // Fly to bounds
    this._map.fitBounds(
      [
        [bounds.minX, bounds.minY],
        [bounds.maxX, bounds.maxY],
      ],
      {
        padding: 50,
        duration: 1000,
      }
    );
  }

  // ==================== Private Methods ====================

  /**
   * Gets the current map camera state for share URLs.
   */
  private _getShareMapState():
    | {
        center: [number, number];
        zoom: number;
        bearing: number;
        pitch: number;
      }
    | undefined {
    if (!this._map) return undefined;

    const center = this._map.getCenter();
    return {
      center: [center.lng, center.lat],
      zoom: this._map.getZoom(),
      bearing: this._map.getBearing(),
      pitch: this._map.getPitch(),
    };
  }

  /**
   * Applies a shared camera state to the map.
   */
  private _applyShareMapState(mapState: {
    center: [number, number];
    zoom: number;
    bearing: number;
    pitch: number;
  }): void {
    if (!this._map) return;

    this._map.jumpTo({
      center: mapState.center,
      zoom: mapState.zoom,
      bearing: mapState.bearing,
      pitch: mapState.pitch,
    });
  }

  /**
   * Emits an event to all registered handlers.
   *
   * @param event - The event type to emit
   */
  private _emit(event: LidarControlEvent): void {
    const handlers = this._eventHandlers.get(event);
    if (handlers) {
      const eventData: LidarEventData = { type: event, state: this.getState() };
      handlers.forEach((handler) => handler(eventData));
    }
  }

  /**
   * Emits an event with additional data.
   *
   * @param event - The event type to emit
   * @param data - Additional event data
   */
  private _emitWithData(event: LidarControlEvent, data: Partial<LidarEventData>): void {
    const handlers = this._eventHandlers.get(event);
    if (handlers) {
      const eventData: LidarEventData = { type: event, state: this.getState(), ...data };
      handlers.forEach((handler) => handler(eventData));
    }
  }

  /**
   * Refreshes the color bounds while streaming, when coloring by a custom
   * attribute. Its range isn't known until data with the attribute arrives.
   */
  private _refreshAttributeColorBounds(): void {
    const changed =
      typeof this._state.colorScheme === 'string'
        ? this._updateFilterAttributes()
        : this._updateComputedColorBounds();
    if (changed) {
      this._panelBuilder?.updateState(this._state);
      this._emit('statechange');
    }
  }

  /**
   * Updates the computed color bounds based on the current color scheme and range settings.
   * This is used to display accurate min/max values in the colorbar.
   *
   * Also refreshes which filters the point clouds have attributes for.
   *
   * @returns Whether those filters changed, or the bounds did while coloring by
   *   a custom attribute
   */
  private _updateComputedColorBounds(): boolean {
    const filtersChanged = this._updateFilterAttributes();
    const { computedColorBounds, attributeDataBounds } = this._state;
    if (this._state.pointClouds.length === 0) {
      this._state.computedColorBounds = undefined;
      this._state.attributeDataBounds = undefined;
      return filtersChanged;
    }

    // Attribute ranges aren't in the point cloud info, so take the colorizer's
    // range across all point clouds
    const colorScheme = this._state.colorScheme;
    this._state.attributeDataBounds =
      typeof colorScheme === 'string' ? undefined : this._pointCloudManager?.getDataBounds();

    // Get the actual computed bounds from PointCloudManager
    // This returns the real bounds used for coloring (including actual percentile calculations)
    const actualBounds = this._pointCloudManager?.getLastComputedBounds();
    if (actualBounds) {
      this._state.computedColorBounds = actualBounds;
    } else if (typeof colorScheme !== 'string') {
      // No point cloud has the attribute (yet)
      this._state.computedColorBounds = this._state.attributeDataBounds;
    } else if (colorScheme === 'intensity') {
      // Fallback to data bounds if no computed bounds available
      this._state.computedColorBounds = this._getIntensityBounds();
    } else {
      this._state.computedColorBounds = this._getElevationBounds();
    }

    return (
      filtersChanged ||
      (typeof colorScheme !== 'string' &&
        (!boundsEqual(computedColorBounds, this._state.computedColorBounds) ||
          !boundsEqual(attributeDataBounds, this._state.attributeDataBounds)))
    );
  }

  /**
   * Refreshes whether the loaded point clouds have the attributes the return and
   * overlap filters need, which decides whether the panel offers them.
   *
   * @returns Whether either changed
   */
  private _updateFilterAttributes(): boolean {
    const { returns = false, overlap = false } =
      this._pointCloudManager?.getFilterAttributes() ?? {};
    const { hasReturnAttributes = false, hasOverlapFlag = false } = this._state;
    this._state.hasReturnAttributes = returns;
    this._state.hasOverlapFlag = overlap;
    return returns !== hasReturnAttributes || overlap !== hasOverlapFlag;
  }

  /**
   * Gets the elevation bounds from loaded point clouds.
   */
  private _getElevationBounds(): { min: number; max: number } {
    if (this._state.pointClouds.length === 0) {
      return { min: 0, max: 100 };
    }

    let minZ = Infinity;
    let maxZ = -Infinity;

    for (const pc of this._state.pointClouds) {
      minZ = Math.min(minZ, pc.bounds.minZ);
      maxZ = Math.max(maxZ, pc.bounds.maxZ);
    }

    return { min: minZ, max: maxZ };
  }

  /**
   * Gets the intensity bounds from loaded point clouds.
   * Intensity values are typically normalized to 0-1 range.
   */
  private _getIntensityBounds(): { min: number; max: number } {
    // Intensity values are normalized to 0-1 during loading
    // Default to this range if no data is available
    return { min: 0, max: 1 };
  }

  /**
   * Creates the main container element for the control.
   *
   * @returns The container element
   */
  private _createContainer(): HTMLElement {
    const container = document.createElement('div');
    container.className = `maplibregl-ctrl maplibregl-ctrl-group lidar-control${
      this._options.className ? ` ${this._options.className}` : ''
    }`;

    // Create toggle button (29x29 to match navigation control)
    const toggleBtn = document.createElement('button');
    toggleBtn.className = 'lidar-control-toggle';
    toggleBtn.type = 'button';
    toggleBtn.setAttribute('aria-label', this._options.title);
    toggleBtn.innerHTML = `
      <span class="lidar-control-icon">
        <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" stroke-width="1.5" fill="none">
          <circle cx="12" cy="12" r="2"/>
          <circle cx="12" cy="5" r="1.5"/>
          <circle cx="12" cy="19" r="1.5"/>
          <circle cx="5" cy="12" r="1.5"/>
          <circle cx="19" cy="12" r="1.5"/>
          <circle cx="7" cy="7" r="1"/>
          <circle cx="17" cy="7" r="1"/>
          <circle cx="7" cy="17" r="1"/>
          <circle cx="17" cy="17" r="1"/>
        </svg>
      </span>
    `;
    toggleBtn.addEventListener('click', () => this.toggle());

    container.appendChild(toggleBtn);

    return container;
  }

  /**
   * Creates the panel element with header and content areas.
   *
   * @returns The panel element
   */
  private _createPanel(): HTMLElement {
    const panel = document.createElement('div');
    panel.className = 'lidar-control-panel';
    panel.style.width = `${this._options.panelWidth}px`;

    // Create header with title and close button
    const header = document.createElement('div');
    header.className = 'lidar-control-header';

    const title = document.createElement('span');
    title.className = 'lidar-control-title';
    title.textContent = this._options.title;

    const closeBtn = document.createElement('button');
    closeBtn.className = 'lidar-control-close';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close panel');
    closeBtn.innerHTML = '&times;';
    closeBtn.addEventListener('click', () => this.collapse());

    header.appendChild(title);
    header.appendChild(closeBtn);

    // Create content area using PanelBuilder
    this._panelBuilder = new PanelBuilder(
      {
        onFileSelect: (file) => this.loadPointCloud(file),
        onUrlSubmit: (url) => this.loadPointCloud(url),
        onPointSizeChange: (size) => this.setPointSize(size),
        onOpacityChange: (opacity) => this.setOpacity(opacity),
        onColorSchemeChange: (scheme) => this.setColorScheme(scheme),
        onColormapChange: (colormap) => this.setColormap(colormap),
        onColorRangeChange: (config) => this.setColorRange(config),
        onUsePercentileChange: (usePercentile) => this.setUsePercentile(usePercentile),
        onElevationRangeChange: (range) => {
          if (range) {
            this.setElevationRange(range[0], range[1]);
          } else {
            this.clearElevationRange();
          }
        },
        onFilterRangeChange: (range) => {
          if (range) {
            this.setFilterRange(range[0], range[1]);
          } else {
            this.clearFilterRange();
          }
        },
        onHiddenReturnsChange: (hidden) => this.setHiddenReturns(hidden),
        onExcludeOverlapChange: (exclude) => this.setExcludeOverlap(exclude),
        onExcludeNoiseChange: (exclude) => this.setExcludeNoise(exclude),
        onIsolationDistanceChange: (distance) => this.setIsolationDistance(distance),
        onPickableChange: (pickable) => this.setPickable(pickable),
        onZOffsetEnabledChange: (enabled) => this.setZOffsetEnabled(enabled),
        onZOffsetChange: (offset) => this.setZOffset(offset),
        onUnload: (id) => this.unloadPointCloud(id),
        onZoomTo: (id) => this.flyToPointCloud(id),
        onClassificationToggle: (code, visible) => this._toggleClassification(code, visible),
        onClassificationShowAll: () => this._showAllClassifications(),
        onClassificationHideAll: () => this._hideAllClassifications(),
        onTerrainChange: (enabled) => this.setTerrain(enabled),
        onShowMetadata: (id) => this.showMetadataPanel(id),
        onCrossSectionPanel: () => this.getCrossSectionPanel().render(),
        onShareUrl: this._options.shareUrl ? () => this.getShareUrl() : undefined,
      },
      this._state,
      {
        sampleData: this._options.sampleData,
        sampleDataLabel: this._options.sampleDataLabel,
        pointSizeReferenceZoom: this._options.pointSizeReferenceZoom,
        colorAttributes: this._options.colorAttributes,
      }
    );

    const content = this._panelBuilder.build();

    panel.appendChild(header);
    panel.appendChild(content);

    // Drag-to-resize handles in both bottom corners.
    this._addResizeHandles(panel);

    return panel;
  }

  /**
   * Creates the tooltip element for point picking.
   *
   * @returns The tooltip element
   */
  private _createTooltip(): HTMLElement {
    const tooltip = document.createElement('div');
    tooltip.className = 'lidar-tooltip';
    tooltip.style.cssText = `
      position: fixed;
      pointer-events: none;
      background: rgba(0, 0, 0, 0.85);
      color: white;
      padding: 8px 12px;
      border-radius: 4px;
      font-size: 12px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      z-index: 10000;
      display: none;
      white-space: nowrap;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
    `;
    return tooltip;
  }

  /**
   * Formats a GPS time value (GPS Week Seconds) to a readable string.
   */
  private _formatGpsTime(gpsTime: number): string {
    // GPS epoch is January 6, 1980
    // GPS time is typically in seconds since GPS epoch or week seconds
    // We'll detect based on magnitude
    if (gpsTime > 1e9) {
      // Likely GPS seconds since epoch - convert to date
      const gpsEpoch = Date.UTC(1980, 0, 6, 0, 0, 0);
      const leapSeconds = 18; // Current leap seconds offset (as of 2024)
      const utcTime = gpsEpoch + (gpsTime - leapSeconds) * 1000;
      const date = new Date(utcTime);
      return date.toISOString().replace('T', ' ').slice(0, 19);
    }
    // Otherwise return as raw seconds (week seconds format)
    return gpsTime.toFixed(6);
  }

  /**
   * Formats a value for display in the tooltip.
   */
  private _formatAttributeValue(name: string, value: number): string {
    // Special formatting for known attribute types
    const lowerName = name.toLowerCase();

    if (lowerName === 'gpstime') {
      return this._formatGpsTime(value);
    }
    if (lowerName === 'intensity') {
      // Intensity is already normalized to 0-1
      return `${(value * 100).toFixed(1)}%`;
    }
    if (lowerName === 'classification') {
      return this._getClassificationName(value);
    }
    if (lowerName.includes('angle')) {
      return `${value.toFixed(1)}°`;
    }
    // Boolean-like flags
    if (['synthetic', 'keypoint', 'withheld', 'overlap', 'edgeofflightline', 'scandirectionflag'].includes(lowerName)) {
      return value === 0 ? '0' : '1';
    }
    // Integer values
    if (Number.isInteger(value) || ['returnnumber', 'numberofreturns', 'pointsourceid', 'userdata', 'scannerchannel'].includes(lowerName)) {
      return Math.round(value).toString();
    }
    // Default: decimal with appropriate precision
    if (Math.abs(value) < 0.01 || Math.abs(value) > 100000) {
      return value.toExponential(4);
    }
    return value.toFixed(2);
  }

  /**
   * Gets the classification name for a code.
   */
  private _getClassificationName(code: number): string {
    return getClassificationName(code, this._state.classificationStyles);
  }

  /**
   * Checks if an attribute should be shown based on pickInfoFields config.
   */
  private _shouldShowAttribute(name: string): boolean {
    const fields = this._state.pickInfoFields;
    if (!fields || fields.length === 0) {
      return true; // Show all if not specified
    }
    // Case-insensitive match
    return fields.some(f => f.toLowerCase() === name.toLowerCase());
  }

  /**
   * Handles point hover events from the point cloud layer.
   *
   * @param info - Picked point information or null if no point
   */
  private _handlePointHover(info: PickedPointInfo | null): void {
    if (!this._tooltip) return;

    if (info && this._state.pickable) {
      let html = `
        <div style="margin-bottom: 4px; font-weight: 600; border-bottom: 1px solid rgba(255,255,255,0.3); padding-bottom: 4px;">Point Info</div>
      `;

      // Core attributes (always available)
      if (this._shouldShowAttribute('X') || this._shouldShowAttribute('Longitude')) {
        html += `<div>X: ${info.longitude.toFixed(6)}</div>`;
      }
      if (this._shouldShowAttribute('Y') || this._shouldShowAttribute('Latitude')) {
        html += `<div>Y: ${info.latitude.toFixed(6)}</div>`;
      }
      if (this._shouldShowAttribute('Z') || this._shouldShowAttribute('Elevation')) {
        html += `<div>Z: ${info.elevation.toFixed(2)}</div>`;
      }

      // Intensity
      if (info.intensity !== undefined && this._shouldShowAttribute('Intensity')) {
        html += `<div>Intensity: ${this._formatAttributeValue('Intensity', info.intensity)}</div>`;
      }

      // Classification
      if (info.classification !== undefined && this._shouldShowAttribute('Classification')) {
        html += `<div>Classification: ${escapeHtml(this._getClassificationName(info.classification))}</div>`;
      }

      // RGB colors
      if (info.red !== undefined && this._shouldShowAttribute('Red')) {
        html += `<div>Red: ${info.red}</div>`;
      }
      if (info.green !== undefined && this._shouldShowAttribute('Green')) {
        html += `<div>Green: ${info.green}</div>`;
      }
      if (info.blue !== undefined && this._shouldShowAttribute('Blue')) {
        html += `<div>Blue: ${info.blue}</div>`;
      }

      // All extra attributes
      if (info.attributes) {
        for (const [name, value] of Object.entries(info.attributes)) {
          if (this._shouldShowAttribute(name)) {
            const formattedValue = this._formatAttributeValue(name, value);
            // Attribute names come from the file and class names from the
            // host, so neither may be trusted as markup.
            html += `<div>${escapeHtml(name)}: ${escapeHtml(formattedValue)}</div>`;
          }
        }
      }

      this._tooltip.innerHTML = html;
      this._tooltip.style.display = 'block';

      // Get map container offset for correct positioning in embedded contexts (Jupyter, iframes)
      const containerRect = this._mapContainer?.getBoundingClientRect();
      const offsetX = containerRect?.left ?? 0;
      const offsetY = containerRect?.top ?? 0;

      this._tooltip.style.left = `${info.x + offsetX + 15}px`;
      this._tooltip.style.top = `${info.y + offsetY + 15}px`;
    } else {
      this._tooltip.style.display = 'none';
    }
  }

  /**
   * Sets which fields to display in the pick point info panel.
   *
   * @param fields - Array of attribute names to show, or undefined/empty to show all
   */
  setPickInfoFields(fields?: string[]): void {
    this._state.pickInfoFields = fields;
    this._emit('statechange');
  }

  /**
   * Gets the current list of fields shown in pick point info.
   */
  getPickInfoFields(): string[] | undefined {
    return this._state.pickInfoFields;
  }

  // ==================== Classification Visibility API ====================

  /**
   * Toggles visibility of a specific classification.
   *
   * @param code - Classification code to toggle
   * @param visible - Whether to show the classification
   */
  private _toggleClassification(code: number, visible: boolean): void {
    const newHidden = new Set(this._state.hiddenClassifications);
    if (visible) {
      newHidden.delete(code);
    } else {
      newHidden.add(code);
    }
    this._pointCloudManager?.setHiddenClassifications(newHidden);
    this.setState({ hiddenClassifications: newHidden });
    this._emit('stylechange');
  }

  /**
   * Shows all classifications.
   */
  private _showAllClassifications(): void {
    const newHidden = new Set<number>();
    this._pointCloudManager?.setHiddenClassifications(newHidden);
    this.setState({ hiddenClassifications: newHidden });
    this._emit('stylechange');
  }

  /**
   * Hides all classifications.
   */
  private _hideAllClassifications(): void {
    const newHidden = new Set(this._state.availableClassifications);
    this._pointCloudManager?.setHiddenClassifications(newHidden);
    this.setState({ hiddenClassifications: newHidden });
    this._emit('stylechange');
  }

  /**
   * Sets visibility for a specific classification.
   *
   * @param code - Classification code
   * @param visible - Whether to show the classification
   */
  setClassificationVisibility(code: number, visible: boolean): void {
    this._toggleClassification(code, visible);
  }

  /**
   * Gets the set of hidden classification codes.
   *
   * @returns Array of hidden classification codes
   */
  getHiddenClassifications(): number[] {
    return Array.from(this._state.hiddenClassifications);
  }

  /**
   * Gets the set of available classification codes in the loaded data.
   *
   * @returns Array of available classification codes
   */
  getAvailableClassifications(): number[] {
    return Array.from(this._state.availableClassifications);
  }

  /**
   * Shows all classifications (makes all visible).
   */
  showAllClassifications(): void {
    this._showAllClassifications();
  }

  /**
   * Hides all classifications.
   */
  hideAllClassifications(): void {
    this._hideAllClassifications();
  }

  /**
   * Setup event listeners for panel positioning and click-outside behavior.
   */
  private _setupEventListeners(): void {
    // Click outside to close (check both container and panel since they're now
    // separate). Skipped when closeOnOutsideClick is false, so the panel stays
    // open until the header close button is used.
    if (this._options.closeOnOutsideClick !== false) {
      this._clickOutsideHandler = (e: MouseEvent) => {
        // Don't collapse if cross-section tool is active or has a line drawn
        // (the second click to finish drawing should not collapse the panel)
        if (this._crossSectionTool?.isEnabled() || this._crossSectionTool?.getLine()) {
          return;
        }

        const target = e.target as Node;
        if (
          this._container &&
          this._panel &&
          !this._container.contains(target) &&
          !this._panel.contains(target)
        ) {
          this.collapse();
        }
      };
      document.addEventListener('click', this._clickOutsideHandler);
    }

    // Update panel position on window resize
    this._resizeHandler = () => {
      if (!this._state.collapsed) {
        this._updatePanelPosition();
      }
    };
    window.addEventListener('resize', this._resizeHandler);

    // Update panel position on map resize (e.g., sidebar toggle)
    this._mapResizeHandler = () => {
      if (!this._state.collapsed) {
        this._updatePanelPosition();
      }
    };
    this._map?.on('resize', this._mapResizeHandler);
  }

  /**
   * Detect which corner the control is positioned in.
   *
   * @returns The position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
   */
  private _getControlPosition(): 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' {
    const parent = this._container?.parentElement;
    if (!parent) return 'top-right'; // Default

    if (parent.classList.contains('maplibregl-ctrl-top-left')) return 'top-left';
    if (parent.classList.contains('maplibregl-ctrl-top-right')) return 'top-right';
    if (parent.classList.contains('maplibregl-ctrl-bottom-left')) return 'bottom-left';
    if (parent.classList.contains('maplibregl-ctrl-bottom-right')) return 'bottom-right';

    return 'top-right'; // Default
  }

  /**
   * Update the panel position based on button location and control corner.
   * Positions the panel next to the button, expanding in the appropriate direction.
   */
  private _updatePanelPosition(): void {
    if (!this._container || !this._panel || !this._mapContainer) return;

    // Get the toggle button (first child of container)
    const button = this._container.querySelector('.lidar-control-toggle');
    if (!button) return;

    const buttonRect = button.getBoundingClientRect();
    const mapRect = this._mapContainer.getBoundingClientRect();
    const position = this._getControlPosition();

    // Calculate button position relative to map container
    const buttonTop = buttonRect.top - mapRect.top;
    const buttonBottom = mapRect.bottom - buttonRect.bottom;
    const buttonLeft = buttonRect.left - mapRect.left;
    const buttonRight = mapRect.right - buttonRect.right;

    const panelGap = 5; // Gap between button and panel
    let availableHeight = mapRect.height - panelGap * 2;
    let availableWidth = mapRect.width - panelGap * 2;

    // Reset all positioning
    this._panel.style.top = '';
    this._panel.style.bottom = '';
    this._panel.style.left = '';
    this._panel.style.right = '';

    switch (position) {
      case 'top-left':
        // Panel expands down and to the right
        this._panel.style.top = `${buttonTop + buttonRect.height + panelGap}px`;
        this._panel.style.left = `${buttonLeft}px`;
        availableHeight = mapRect.height - (buttonTop + buttonRect.height + panelGap) - panelGap;
        availableWidth = mapRect.width - buttonLeft - panelGap;
        break;

      case 'top-right':
        // Panel expands down and to the left
        this._panel.style.top = `${buttonTop + buttonRect.height + panelGap}px`;
        this._panel.style.right = `${buttonRight}px`;
        availableHeight = mapRect.height - (buttonTop + buttonRect.height + panelGap) - panelGap;
        availableWidth = mapRect.width - buttonRight - panelGap;
        break;

      case 'bottom-left':
        // Panel expands up and to the right
        this._panel.style.bottom = `${buttonBottom + buttonRect.height + panelGap}px`;
        this._panel.style.left = `${buttonLeft}px`;
        availableHeight = mapRect.height - (buttonBottom + buttonRect.height + panelGap) - panelGap;
        availableWidth = mapRect.width - buttonLeft - panelGap;
        break;

      case 'bottom-right':
        // Panel expands up and to the left
        this._panel.style.bottom = `${buttonBottom + buttonRect.height + panelGap}px`;
        this._panel.style.right = `${buttonRight}px`;
        availableHeight = mapRect.height - (buttonBottom + buttonRect.height + panelGap) - panelGap;
        availableWidth = mapRect.width - buttonRight - panelGap;
        break;
    }

    availableHeight = Math.max(LidarControl.MIN_PANEL_HEIGHT, availableHeight);
    availableWidth = Math.max(LidarControl.MIN_PANEL_WIDTH, availableWidth);

    // Width: honor a user-dragged width (clamped), else the configured default.
    const defaultWidth = this._userPanelWidth ?? this._options.panelWidth;
    const width = Math.min(
      Math.max(defaultWidth, LidarControl.MIN_PANEL_WIDTH),
      availableWidth
    );
    this._panel.style.width = `${width}px`;

    // Height: the flex content area scrolls vertically only when it overflows.
    // A user-dragged height is honored (clamped to the available space). When
    // no height is set, the panel sizes to its content, growing up to the
    // available vertical space, unless the caller explicitly capped it via the
    // `maxHeight` option.
    if (this._userPanelHeight !== null) {
      this._panel.style.maxHeight = `${availableHeight}px`;
      const height = Math.min(
        Math.max(this._userPanelHeight, LidarControl.MIN_PANEL_HEIGHT),
        availableHeight
      );
      this._panel.style.height = `${height}px`;
    } else if (this._maxHeightExplicit) {
      // Caller capped the height: size to content up to the cap.
      const cap = Math.min(
        availableHeight,
        Math.max(this._options.maxHeight, LidarControl.MIN_PANEL_HEIGHT)
      );
      this._panel.style.maxHeight = `${cap}px`;
      this._panel.style.height = '';
    } else {
      // Default: size to content, growing up to the available space and
      // scrolling the content area on overflow. No explicit height is set so
      // the panel can shrink to fit short content and stay reducible.
      this._panel.style.maxHeight = `${availableHeight}px`;
      this._panel.style.height = '';
    }
  }

  /** Minimum panel width when resizing (px). */
  private static readonly MIN_PANEL_WIDTH = 240;
  /** Minimum panel height when resizing (px). */
  private static readonly MIN_PANEL_HEIGHT = 160;

  /**
   * Adds drag handles in the panel's bottom-left and bottom-right corners.
   * Pointer drags resize the panel and the chosen size is kept (in
   * {@link _userPanelWidth}/{@link _userPanelHeight}) so repositioning does
   * not reset it.
   *
   * @param panel - The panel element to attach handles to
   */
  private _addResizeHandles(panel: HTMLElement): void {
    for (const side of ['left', 'right'] as const) {
      const handle = document.createElement('div');
      handle.className = `lidar-control-resize-handle lidar-control-resize-${side}`;
      handle.setAttribute('aria-hidden', 'true');
      handle.addEventListener('pointerdown', (event) =>
        this._beginResize(event, side, panel, handle)
      );
      panel.appendChild(handle);
    }
  }

  /**
   * Starts a pointer-driven resize from one of the bottom-corner handles.
   *
   * The panel is first frozen to explicit left/top pixels (clearing any
   * right/bottom anchor) so the opposite edge stays put no matter which
   * corner the control sits in. The right handle then grows the panel
   * rightward, the left handle leftward; both grow it downward. Sizes are
   * clamped to a sensible minimum and to the map container, and the chosen
   * size is stored in {@link _userPanelWidth}/{@link _userPanelHeight} so
   * {@link _updatePanelPosition} reapplies it on later repositioning.
   *
   * @param event - The pointerdown event
   * @param side - Which corner handle started the drag
   * @param panel - The panel element being resized
   * @param handle - The handle element (for pointer capture)
   */
  private _beginResize(
    event: PointerEvent,
    side: 'left' | 'right',
    panel: HTMLElement,
    handle: HTMLElement
  ): void {
    if (!this._mapContainer) return;
    event.preventDefault();
    // Keep the drag from bubbling to the document click-outside handler.
    event.stopPropagation();

    const mapRect = this._mapContainer.getBoundingClientRect();
    const rect = panel.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const startWidth = rect.width;
    const startHeight = rect.height;
    const startLeft = rect.left - mapRect.left;
    const startRight = rect.right;
    const startTop = rect.top;

    const EDGE_MARGIN = 10;
    // Clamp the preferred minimums to what the map can actually hold, so a
    // small map container never forces the panel past its edges.
    const minWidth = Math.min(
      LidarControl.MIN_PANEL_WIDTH,
      Math.max(120, mapRect.width - 2 * EDGE_MARGIN)
    );
    const minHeight = Math.min(
      LidarControl.MIN_PANEL_HEIGHT,
      Math.max(120, mapRect.height - 2 * EDGE_MARGIN)
    );

    // Pin the panel to its current rect so the size grows from the dragged
    // corner regardless of the original anchor, and drop the CSS max-size
    // caps for the duration of the drag.
    panel.style.left = `${startLeft}px`;
    panel.style.top = `${startTop - mapRect.top}px`;
    panel.style.right = '';
    panel.style.bottom = '';
    panel.style.maxWidth = 'none';
    panel.style.maxHeight = 'none';

    const onMove = (moveEvent: PointerEvent): void => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;

      const maxHeight = Math.max(minHeight, mapRect.bottom - startTop - EDGE_MARGIN);
      const nextHeight = Math.max(minHeight, Math.min(startHeight + dy, maxHeight));

      let nextWidth: number;
      let nextLeft = startLeft;
      if (side === 'right') {
        const maxWidth = Math.max(minWidth, mapRect.right - rect.left - EDGE_MARGIN);
        nextWidth = Math.max(minWidth, Math.min(startWidth + dx, maxWidth));
      } else {
        const maxWidth = Math.max(minWidth, startRight - mapRect.left - EDGE_MARGIN);
        nextWidth = Math.max(minWidth, Math.min(startWidth - dx, maxWidth));
        // Hold the right edge fixed while the left edge follows the drag.
        nextLeft = startLeft + (startWidth - nextWidth);
      }

      panel.style.width = `${nextWidth}px`;
      panel.style.height = `${nextHeight}px`;
      panel.style.left = `${nextLeft}px`;
      this._userPanelWidth = nextWidth;
      this._userPanelHeight = nextHeight;
    };

    const cleanup = (): void => {
      handle.releasePointerCapture?.(event.pointerId);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', cleanup);
      handle.removeEventListener('pointercancel', cleanup);
      this._panelResizeCleanup = null;
    };

    handle.setPointerCapture?.(event.pointerId);
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', cleanup);
    handle.addEventListener('pointercancel', cleanup);
    this._panelResizeCleanup = cleanup;
  }

  /**
   * Applies a color theme by toggling a class on the document root. Using the
   * root element (rather than the control) ensures panels and modals appended
   * to <body> inherit the same theme variables. `'auto'` removes the override
   * classes so the CSS `prefers-color-scheme` media query takes effect.
   *
   * @param theme - The theme to apply
   */
  private _applyTheme(theme: 'auto' | 'light' | 'dark'): void {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.classList.remove('lidar-theme-light', 'lidar-theme-dark');
    if (theme === 'dark') {
      root.classList.add('lidar-theme-dark');
    } else if (theme === 'light') {
      root.classList.add('lidar-theme-light');
    }
  }

  /**
   * Sets the color theme of the control at runtime.
   *
   * @param theme - `'auto'` (follow OS), `'light'`, or `'dark'`
   */
  setTheme(theme: 'auto' | 'light' | 'dark'): void {
    this._options.theme = theme;
    this._applyTheme(theme);
    // Canvas charts resolve their colors from CSS variables, so redraw them.
    this._crossSectionPanel?.refreshTheme();
  }

  /**
   * Returns the currently configured theme.
   */
  getTheme(): 'auto' | 'light' | 'dark' {
    return this._options.theme;
  }

  // ==================== Metadata Viewer API ====================

  /**
   * Gets the full metadata for a point cloud.
   *
   * @param id - Point cloud ID. If not provided, returns metadata for the active point cloud.
   * @returns Full metadata or undefined if not available
   */
  getFullMetadata(id?: string): PointCloudFullMetadata | undefined {
    const targetId = id ?? this._state.activePointCloudId;
    if (!targetId) return undefined;
    return this._fullMetadata.get(targetId);
  }

  /**
   * Shows the metadata panel for a point cloud.
   *
   * @param id - Point cloud ID. If not provided, shows metadata for the active point cloud.
   */
  showMetadataPanel(id?: string): void {
    const targetId = id ?? this._state.activePointCloudId;
    if (!targetId) return;

    // Build metadata if not cached
    let metadata = this._fullMetadata.get(targetId);
    if (!metadata) {
      metadata = this._buildFullMetadata(targetId);
      if (metadata) {
        this._fullMetadata.set(targetId, metadata);
      }
    }

    if (!metadata) return;

    // Create panel if needed
    if (!this._metadataPanel) {
      this._metadataPanel = new MetadataPanel({
        onClose: () => {
          // Panel handles its own cleanup
        },
      });
    }

    this._metadataPanel.show(metadata);
  }

  /**
   * Hides the metadata panel.
   */
  hideMetadataPanel(): void {
    this._metadataPanel?.hide();
  }

  /**
   * Builds full metadata for a point cloud.
   *
   * @param id - Point cloud ID
   * @returns Full metadata or undefined
   */
  private _buildFullMetadata(id: string): PointCloudFullMetadata | undefined {
    const basic = this._state.pointClouds.find(pc => pc.id === id);
    if (!basic) return undefined;

    // Check if this is a COPC streaming dataset
    const copcLoader = this._streamingLoaders.get(id);
    if (copcLoader) {
      const copcMeta = copcLoader.getCopcMetadata();
      return {
        type: 'copc',
        copc: copcMeta,
        basic: { ...basic, wkt: copcLoader.getWkt() ?? basic.wkt },
      };
    }

    // Check if this is an EPT streaming dataset
    const eptLoader = this._eptStreamingLoaders.get(id);
    if (eptLoader) {
      const eptMeta = eptLoader.getExtendedMetadata();
      return {
        type: 'ept',
        ept: eptMeta,
        basic,
      };
    }

    // Default to LAS type for non-streaming datasets
    return {
      type: 'las',
      basic,
    };
  }

  // ==================== Cross-Section API ====================

  /**
   * Enables cross-section drawing mode.
   */
  enableCrossSection(): void {
    if (!this._map) return;

    // Initialize cross-section tool if needed
    if (!this._crossSectionTool && this._deckOverlay) {
      this._crossSectionTool = new CrossSectionTool(
        this._map,
        this._deckOverlay,
        this._options.interleaved
      );
      this._crossSectionTool.setOnLineChange((line) => {
        this._handleCrossSectionLineChange(line);
      });
    }

    this._crossSectionTool?.enable();
    this._crossSectionPanel?.setDrawing(true);
  }

  /**
   * Disables cross-section drawing mode.
   */
  disableCrossSection(): void {
    this._crossSectionTool?.disable();
    this._crossSectionPanel?.setDrawing(false);
  }

  /**
   * Checks if cross-section mode is enabled.
   *
   * @returns True if enabled
   */
  isCrossSectionEnabled(): boolean {
    return this._crossSectionTool?.isEnabled() ?? false;
  }

  /**
   * Gets the current cross-section elevation profile.
   *
   * @returns Elevation profile or null if not available
   */
  getCrossSectionProfile(): ElevationProfile | null {
    return this._currentProfile;
  }

  /**
   * Sets the cross-section buffer distance.
   *
   * @param meters - Buffer distance in meters
   */
  setCrossSectionBufferDistance(meters: number): void {
    this._crossSectionTool?.setBufferDistance(meters);
    this._crossSectionPanel?.setBufferDistance(meters);
    // Re-extract profile if line exists
    const line = this._crossSectionTool?.getLine();
    if (line) {
      this._extractElevationProfile(line);
    }
  }

  /**
   * Gets the current cross-section buffer distance.
   *
   * @returns Buffer distance in meters
   */
  getCrossSectionBufferDistance(): number {
    return this._crossSectionTool?.getBufferDistance() ?? 10;
  }

  /**
   * Clears the current cross-section.
   */
  clearCrossSection(): void {
    this._crossSectionTool?.clearLine();
    this._currentProfile = null;
    this._crossSectionPanel?.setProfile(null);
  }

  /**
   * Gets the current cross-section line.
   *
   * @returns Cross-section line or null
   */
  getCrossSectionLine(): CrossSectionLine | null {
    return this._crossSectionTool?.getLine() ?? null;
  }

  /**
   * Handles cross-section line changes.
   *
   * @param line - New line or null if cleared
   */
  private _handleCrossSectionLineChange(line: CrossSectionLine | null): void {
    if (line) {
      this._extractElevationProfile(line);
      // Disable drawing mode after line is complete
      this._crossSectionTool?.disable();
      this._crossSectionPanel?.setDrawing(false);
    } else {
      this._currentProfile = null;
      this._crossSectionPanel?.setProfile(null);
    }
  }

  /**
   * Extracts elevation profile for the current cross-section line.
   *
   * @param line - Cross-section line
   */
  private _extractElevationProfile(line: CrossSectionLine): void {
    // Get point cloud data from the manager
    const pointCloudData = this._pointCloudManager?.getMergedPointCloudData();
    if (!pointCloudData || pointCloudData.pointCount === 0) {
      this._currentProfile = null;
      this._crossSectionPanel?.setProfile(null);
      return;
    }

    // Extract profile
    this._currentProfile = ElevationProfileExtractor.extract(
      line,
      pointCloudData,
      pointCloudData.coordinateOrigin as [number, number, number]
    );

    this._crossSectionPanel?.setProfile(this._currentProfile);
  }

  /**
   * Gets the cross-section panel for adding to the UI.
   * Creates the panel if it doesn't exist.
   *
   * @returns CrossSectionPanel instance
   */
  getCrossSectionPanel(): CrossSectionPanel {
    if (!this._crossSectionPanel) {
      this._crossSectionPanel = new CrossSectionPanel({
        onDrawToggle: (enabled) => {
          if (enabled) {
            this.enableCrossSection();
          } else {
            this.disableCrossSection();
          }
        },
        onClear: () => this.clearCrossSection(),
        onBufferDistanceChange: (meters) => this.setCrossSectionBufferDistance(meters),
      }, {
        colormap: this._state.colormap,
      });
    }
    return this._crossSectionPanel;
  }

  getPanelElement(): HTMLElement | null {
    return this._panel ?? null;
  }
}

/**
 * Error thrown when a streaming load is cancelled because the control was
 * removed from the map.
 */
function createAbortError(): Error {
  const error = new Error('Point cloud load aborted: control was removed');
  error.name = 'AbortError';
  return error;
}
