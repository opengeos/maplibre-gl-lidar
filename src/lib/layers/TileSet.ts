/**
 * Decides which tiles of a virtual point cloud are open: those that meet the
 * view, nearest first, up to a limit, once the map is zoomed in far enough.
 * One point budget is split between them.
 *
 * It knows nothing about loaders or the map; the host opens a tile and hands
 * back a {@link TileHandle}.
 */

import type { VpcBbox, VpcTile } from '../loaders/vpc';

/** What the set needs to know about the view. */
export interface TileSetView {
  /** `[west, south, east, north]` */
  bounds: [number, number, number, number];
  center: [number, number];
  zoom: number;
}

/** An opened tile. */
export interface TileHandle {
  /** Lowest elevation in the tile's header, in metres */
  minZ: number;
  /** Loads what the current view needs from the tile */
  stream(): void;
  /**
   * Changes the tile's share of the point budget.
   *
   * @returns False when it cannot change yet, so the set tries again
   */
  setPointBudget(budget: number): boolean;
  setPaused(paused: boolean): void;
  isLoading(): boolean;
  close(): void;
}

export interface TileSetHost {
  /** Reads a tile's header. `index` is the tile's position in the set. */
  open(tile: VpcTile, index: number, pointBudget: number): Promise<TileHandle>;
  /** Called once, before the first tiles stream, with their lowest elevation. */
  onFirstTiles(minZ: number): void;
  /** Called when the open tiles change. */
  onChange(openIndices: Set<number>): void;
  onTileError(tile: VpcTile, error: Error): void;
}

export interface TileSetOptions {
  /** Points shared between all open tiles */
  pointBudget: number;
  /** Most tiles open at once */
  maxOpenTiles: number;
  /** Below this zoom no tile is open */
  minDetailZoom: number;
}

const RESIZE_RETRY_MS = 200;

/**
 * Whether a tile's box meets the view, widened by 20% on each side as the
 * streaming loaders do.
 */
function meetsView(bbox: VpcBbox, view: TileSetView): boolean {
  const [west, south, east, north] = view.bounds;
  const padX = (east - west) * 0.2;
  const padY = (north - south) * 0.2;
  const [tileWest, tileSouth, tileEast, tileNorth] = bbox;
  if (tileNorth < south - padY || tileSouth > north + padY) return false;

  // The view's longitudes are not wrapped, and a tile may cross the antimeridian.
  const unwrappedEast = tileEast < tileWest ? tileEast + 360 : tileEast;
  return [-360, 0, 360].some(
    (shift) => tileWest + shift <= east + padX && unwrappedEast + shift >= west - padX
  );
}

/** Squared distance in degrees from the view's center to a tile's center. */
function distance(bbox: VpcBbox, center: [number, number]): number {
  const [west, south, east, north] = bbox;
  const x = (west + (east < west ? east + 360 : east)) / 2;
  const dx = ((((x - center[0]) % 360) + 540) % 360) - 180;
  const dy = (south + north) / 2 - center[1];
  return dx * dx + dy * dy;
}

export class TileSet {
  private _tiles: VpcTile[];
  private _host: TileSetHost;
  private _options: TileSetOptions;

  /** Open or opening tiles; `handle` is unset while the header is being read. */
  private _entries = new Map<number, { handle?: TileHandle }>();
  private _failed = new Set<number>();
  private _view?: TileSetView;
  private _share = 0;
  private _started = false;
  private _paused = false;
  private _destroyed = false;
  private _retry: ReturnType<typeof setTimeout> | null = null;

  constructor(tiles: VpcTile[], options: TileSetOptions, host: TileSetHost) {
    this._tiles = tiles;
    this._options = options;
    this._host = host;
  }

  /** Opens and closes tiles to suit the view, then streams the open ones. */
  update(view: TileSetView): void {
    this._view = view;
    if (this._destroyed || this._paused) return;

    const wanted = this._select(view);
    for (const [index, entry] of this._entries) {
      if (wanted.includes(index)) continue;
      this._entries.delete(index);
      entry.handle?.close();
    }

    this._share = Math.floor(this._options.pointBudget / Math.max(1, wanted.length));
    // Shrink the tiles already open before new ones take their share.
    this._applyShare();

    for (const index of wanted) {
      if (!this._entries.has(index)) void this._open(index);
    }

    if (this._started) this._stream();
    else this._startWhenReady();

    this._notifyChange();
  }

  /** Stops, or resumes, opening, closing and loading tiles. */
  setPaused(paused: boolean): void {
    this._paused = paused;
    for (const { handle } of this._entries.values()) handle?.setPaused(paused);
    if (!paused && this._view) this.update(this._view);
  }

  isLoading(): boolean {
    return [...this._entries.values()].some(({ handle }) => !handle || handle.isLoading());
  }

  /** Closes every tile. A header still being read is closed when it arrives. */
  destroy(): void {
    this._destroyed = true;
    if (this._retry) clearTimeout(this._retry);
    const entries = [...this._entries.values()];
    this._entries.clear();
    for (const { handle } of entries) handle?.close();
  }

  private _select(view: TileSetView): number[] {
    if (view.zoom < this._options.minDetailZoom) return [];
    return this._tiles
      .map((tile, index) => ({ index, bbox: tile.bbox }))
      .filter(({ index, bbox }) => !this._failed.has(index) && meetsView(bbox, view))
      .sort((a, b) => distance(a.bbox, view.center) - distance(b.bbox, view.center))
      .slice(0, this._options.maxOpenTiles)
      .map(({ index }) => index);
  }

  private async _open(index: number): Promise<void> {
    const entry: { handle?: TileHandle } = {};
    this._entries.set(index, entry);
    const share = this._share;
    try {
      const handle = await this._host.open(this._tiles[index], index, share);
      // The view may have moved on, or the set gone, while the header was read.
      if (this._destroyed || this._entries.get(index) !== entry) {
        handle.close();
        return;
      }
      entry.handle = handle;
      if (this._paused) handle.setPaused(true);
      // Resizing can drop loaded points, so while paused it waits for resume.
      if (share !== this._share && !this._paused) this._applyShare();
      if (!this._started) this._startWhenReady();
      else if (!this._paused) handle.stream();
      this._notifyChange();
    } catch (err) {
      // A request the view has moved on from says nothing about the current one.
      if (this._destroyed || this._entries.get(index) !== entry) return;
      this._failed.add(index);
      this._host.onTileError(
        this._tiles[index],
        err instanceof Error ? err : new Error(String(err))
      );
      // Give the slot to the next tile in view.
      this._entries.delete(index);
      if (this._view) this.update(this._view);
    }
  }

  /**
   * Starts streaming once every wanted header has been read, so that one
   * elevation offset suits all the tiles first shown.
   */
  private _startWhenReady(): void {
    const handles = [...this._entries.values()].map(({ handle }) => handle);
    if (handles.length === 0 || !handles.every((handle) => handle !== undefined)) return;

    this._started = true;
    this._host.onFirstTiles(Math.min(...handles.map((handle) => handle!.minZ)));
    if (!this._paused) this._stream();
  }

  private _stream(): void {
    for (const { handle } of this._entries.values()) handle?.stream();
  }

  private _applyShare(): void {
    let blocked = false;
    for (const { handle } of this._entries.values()) {
      if (handle && !handle.setPointBudget(this._share)) blocked = true;
    }
    if (blocked && !this._retry) {
      this._retry = setTimeout(() => {
        this._retry = null;
        if (this._destroyed || this._paused) return;
        this._applyShare();
        if (this._started) this._stream();
      }, RESIZE_RETRY_MS);
    }
  }

  private _notifyChange(): void {
    const open = new Set<number>();
    for (const [index, { handle }] of this._entries) {
      if (handle) open.add(index);
    }
    this._host.onChange(open);
  }
}
