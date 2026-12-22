import { MapLibreOverlay } from '@deck.gl/maplibre';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Layer, Viewport } from '@deck.gl/core';

/** Marks the deck.gl canvas wrapper so a host can style or find it. */
export const DECK_CANVAS_CLASS = 'maplibre-gl-lidar-canvas';

/**
 * Manages the deck.gl overlay integration with MapLibre GL.
 * Handles adding, removing, and updating deck.gl layers.
 */
export class DeckOverlay {
  private _map: MapLibreMap;
  private _overlay: MapLibreOverlay;
  private _layers: Map<string, Layer>;
  /** Layers drawn after every other one (see {@link addLayer}). */
  private _overlayIds: Set<string> = new Set();
  /**
   * Interleaved mode: the placeholder element MapLibreOverlay hands MapLibre as its control.
   * Overlaid mode: the deck.gl canvas wrapper, re-parented out of the control container.
   */
  private _container: HTMLDivElement | null = null;
  private readonly _interleaved: boolean;

  constructor(map: MapLibreMap, interleaved: boolean = false) {
    this._map = map;
    this._interleaved = interleaved;
    this._layers = new Map();
    this._overlay = new MapLibreOverlay({
      interleaved: interleaved,
      layers: [],
    });
    // MapLibreOverlay implements MapLibre's IControl, so no cast is needed.
    // Capture the element it hands back: In overlaid mode, MapLibre drops it into one of the four
    // corner containers, which is the wrong place for it (see _moveBelowUi).
    const onAdd = this._overlay.onAdd.bind(this._overlay);
    this._overlay.onAdd = (addedTo) => {
      this._container = onAdd(addedTo);
      return this._container;
    };
    this._map.addControl(this._overlay);
    if (!interleaved) {
      this._moveBelowUi();
    }
  }

  /**
   * Moves the deck.gl canvas out of MapLibre's control container and into the
   * canvas container, directly after the base map canvas.
   *
   * In overlaid mode the overlay is an `IControl`, so MapLibre appends its
   * absolutely positioned, map-sized canvas wrapper to a corner of
   * `.maplibregl-control-container`. Everything else in that container is
   * statically positioned, so the wrapper paints *above* every control panel it
   * overlaps (and above every Marker, which lives further down in the canvas
   * container) -- a loaded point cloud then hides measure, legend, colorbar and
   * similar UI. The canvas is map content, not a control, so it belongs beside
   * the base map canvas: above the basemap, below markers, popups and controls.
   */
  private _moveBelowUi(): void {
    const container: HTMLDivElement | null = this._container;
    if (!container) return;
    container.classList.add(DECK_CANVAS_CLASS);
    const canvasContainer = this._map.getCanvasContainer();
    const mapCanvas = this._map.getCanvas();
    const anchor = mapCanvas.parentNode === canvasContainer ? mapCanvas.nextSibling : null;
    canvasContainer.insertBefore(container, anchor);
  }

  /**
   * Adds (or replaces) a layer.
   *
   * Point cloud chunks are added as they stream in, so a layer added before
   * them would otherwise be drawn underneath. Pass `overlay: true` for
   * graphics that belong on top of the points (selections, measurements,
   * annotation geometry): overlay layers are always drawn after every other
   * layer, in the order they were first added. Combine with
   * `parameters: { depthCompare: 'always' }` to keep them visible through the
   * points.
   *
   * @param id - Unique layer ID
   * @param layer - The deck.gl layer to add
   * @param options - `overlay` draws the layer above the point cloud
   */
  addLayer(id: string, layer: Layer, options: { overlay?: boolean } = {}): void {
    this._layers.set(id, layer);
    if (options.overlay) this._overlayIds.add(id);
    else this._overlayIds.delete(id);
    this._updateOverlay();
  }

  /**
   * Removes a layer from the overlay.
   *
   * @param id - ID of the layer to remove
   */
  removeLayer(id: string): void {
    this._layers.delete(id);
    this._overlayIds.delete(id);
    this._updateOverlay();
  }

  /**
   * Updates an existing layer with new props.
   *
   * @param id - ID of the layer to update
   * @param layer - New layer instance with updated props
   */
  updateLayer(id: string, layer: Layer): void {
    if (this._layers.has(id)) {
      this._layers.set(id, layer);
      this._updateOverlay();
    }
  }

  /**
   * Gets all current layers.
   *
   * @returns Array of deck.gl layers
   */
  getLayers(): Layer[] {
    return Array.from(this._layers.values());
  }

  /**
   * Checks if a layer exists.
   *
   * @param id - Layer ID to check
   * @returns True if layer exists
   */
  hasLayer(id: string): boolean {
    return this._layers.has(id);
  }

  /**
   * Clears all layers from the overlay.
   */
  clearLayers(): void {
    this._layers.clear();
    this._overlayIds.clear();
    this._updateOverlay();
  }

  /**
   * The deck.gl viewport the overlay last rendered with, which matches what
   * is on screen. Use it to project points to pixels (e.g. for selection).
   *
   * Reads MapLibreOverlay's private `_deck`; tests/point-editing-api.test.ts
   * pins it against the installed @deck.gl/maplibre.
   *
   * @returns The viewport, or null before the first render
   */
  getViewport(): Viewport | null {
    const deck = (this._overlay as unknown as { _deck?: { getViewports?: () => Viewport[] } })._deck;
    return deck?.getViewports?.()[0] ?? null;
  }

  /**
   * Gets the MapLibre map instance.
   *
   * @returns The MapLibre map
   */
  getMap(): MapLibreMap {
    return this._map;
  }

  /**
   * Destroys the overlay and removes it from the map.
   */
  destroy(): void {
    this._layers.clear();
    // deck.gl creates its device with `_reuseDevices: true`, so luma.gl's
    // destroy() never frees the WebGL context. Read the canvas before the
    // control is removed and release the context explicitly; otherwise every
    // mount/unmount leaks one context until garbage collection. Interleaved
    // mode draws into MapLibre's own context, which must stay alive.
    const canvas = this._interleaved ? null : this._overlay.getCanvas();
    try {
      this._map.removeControl(this._overlay);
      // Tearing down a deck that shares MapLibre's context disturbs GL state
      // MapLibre believes is still bound, so its next draped terrain tiles
      // come out blank and stay cached. Re-applying the terrain rebuilds them.
      const terrain = this._interleaved ? this._map.getTerrain() : null;
      if (terrain) {
        // setTerrain() moves the center to the ground, even for a map that opted
        // out of that. MapLibre 4 has neither method and always clamps.
        const elevation =
          this._map.getCenterClampedToGround?.() === false ? this._map.getCenterElevation() : null;
        this._map.setTerrain(terrain);
        if (elevation !== null) this._map.setCenterElevation(elevation);
      }
    } catch {
      // Ignore errors if already removed
    }
    // In overlaid mode, MapLibre detaches a control's element for it, but only from the corner
    // container it put it in; the canvas wrapper now lives elsewhere, so drop
    // it here rather than leaving a dead canvas over the map.
    this._container?.remove();
    this._container = null;
    const gl = canvas?.getContext('webgl2') ?? null;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }

  /**
   * Updates the overlay with current layers.
   * Layers are sorted so that overlay layers (like cross-section) render on top.
   */
  private _updateOverlay(): void {
    // Point cloud layers first, overlay layers last (on top), each group in
    // insertion order.
    const entries = Array.from(this._layers.entries());
    const sortedLayers = [
      ...entries.filter(([id]) => !this._overlayIds.has(id)),
      ...entries.filter(([id]) => this._overlayIds.has(id)),
    ].map(([, layer]) => layer);

    this._overlay.setProps({
      layers: sortedLayers,
    });
    // Trigger a map repaint to ensure the deck overlay is rendered
    this._map.triggerRepaint();
  }
}
