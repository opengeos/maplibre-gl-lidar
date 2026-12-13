/**
 * Reads a virtual point cloud (VPC): a list of tiles, each with a WGS84
 * footprint and an href, that together form one dataset.
 *
 * The file format is PDAL's: a STAC-style FeatureCollection with a `bbox` and an
 * `assets.data.href` per feature. Only those two members are read. A host can
 * also pass the tiles as a plain list of `{ href, bbox }`.
 *
 * Reading a VPC opens no tile, so the CRS of each tile is left to the loader
 * that later reads its header.
 */

import { isEptUrl } from '../utils/point-cloud-url';

/**
 * A WGS84 box as `[west, south, east, north]`. `west` is greater than `east`
 * for a box that crosses the antimeridian.
 */
export type VpcBbox = [number, number, number, number];

/** One tile in a caller-supplied list. */
export interface VpcTileInput {
  /** URL of a COPC file or an EPT `ept.json` */
  href: string;
  /** WGS84 `[west, south, east, north]`, or the six-number form with heights */
  bbox: number[];
}

/**
 * What a tile set can be read from: the URL of a VPC file, a local VPC file, or
 * a list of tiles. Relative hrefs resolve against the URL of the VPC file, so a
 * local file or a list needs absolute ones.
 */
export type VpcSource = string | File | VpcTileInput[];

/** A tile that can be streamed. */
export interface VpcTile {
  /** Absolute `http(s)` URL */
  url: string;
  /** Which streaming loader reads the tile */
  type: 'copc' | 'ept';
  bbox: VpcBbox;
  /** The VPC's `pc:count` for the tile, when it has one */
  pointCount?: number;
}

/** An entry that was left out of the set, and why. */
export interface VpcSkippedTile {
  /** Position of the entry in the VPC's features, or in the list */
  index: number;
  reason: string;
}

/** The usable tiles of a virtual point cloud. */
export interface VpcTileSet {
  tiles: VpcTile[];
  /**
   * The box around all tiles. When a tile crosses the antimeridian, longitudes
   * are not wrapped, so `east` may exceed 180.
   */
  bounds: VpcBbox;
  skipped: VpcSkippedTile[];
}

interface RawTile {
  href?: unknown;
  bbox?: unknown;
  pointCount?: unknown;
}

function toBbox(value: unknown): VpcBbox | null {
  if (!Array.isArray(value) || (value.length !== 4 && value.length !== 6)) return null;
  if (!value.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;

  // A six-number box is [west, south, zmin, east, north, zmax].
  const [west, south, east, north] =
    value.length === 6 ? [value[0], value[1], value[3], value[4]] : value;

  if (Math.abs(west) > 180 || Math.abs(east) > 180) return null;
  if (south < -90 || north > 90 || south > north) return null;
  return [west, south, east, north];
}

function toUrl(href: string, baseUrl?: string): URL | null {
  try {
    const url = new URL(href, baseUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * Turns raw entries into a tile set, leaving out the ones that cannot be used.
 *
 * @throws If no entry is usable
 */
function buildTileSet(entries: RawTile[], baseUrl?: string): VpcTileSet {
  const tiles: VpcTile[] = [];
  const skipped: VpcSkippedTile[] = [];

  entries.forEach((entry, index) => {
    const skip = (reason: string) => skipped.push({ index, reason });
    const { href } = entry;
    if (typeof href !== 'string' || href === '') return skip('No data href');

    const url = toUrl(href, baseUrl);
    if (!url) return skip(`Not an http(s) URL: ${href}`);

    // A plain LAS or LAZ file cannot be streamed by viewport.
    if (/\.la[sz]$/i.test(url.pathname) && !/\.copc\./i.test(url.pathname)) {
      return skip(`Not a COPC or EPT source: ${href}`);
    }

    const bbox = toBbox(entry.bbox);
    if (!bbox) return skip(`Missing or invalid WGS84 bbox: ${href}`);

    const { pointCount } = entry;
    tiles.push({
      url: url.href,
      type: isEptUrl(url.href) ? 'ept' : 'copc',
      bbox,
      ...(typeof pointCount === 'number' && pointCount > 0 && { pointCount }),
    });
  });

  if (tiles.length === 0) {
    const reason = skipped[0] ? `: ${skipped[0].reason}` : '';
    throw new Error(`The virtual point cloud has no usable tiles${reason}`);
  }

  const bounds: VpcBbox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { bbox } of tiles) {
    const [west, south, east, north] = bbox;
    bounds[0] = Math.min(bounds[0], west);
    bounds[1] = Math.min(bounds[1], south);
    bounds[2] = Math.max(bounds[2], east < west ? east + 360 : east);
    bounds[3] = Math.max(bounds[3], north);
  }

  return { tiles, bounds, skipped };
}

/**
 * Reads the tiles of an already parsed VPC document.
 *
 * @param document - The parsed JSON of a VPC file
 * @param baseUrl - URL of the VPC file, which relative hrefs resolve against
 * @returns The usable tiles, their combined bounds and the entries left out
 * @throws If the document is not a FeatureCollection or has no usable tiles
 */
export function parseVpc(document: unknown, baseUrl?: string): VpcTileSet {
  const collection = document as { type?: unknown; features?: unknown } | null;
  if (collection?.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    throw new Error('A virtual point cloud must be a GeoJSON FeatureCollection');
  }

  const entries = collection.features.map((feature) => ({
    href: feature?.assets?.data?.href,
    bbox: feature?.bbox,
    pointCount: feature?.properties?.['pc:count'],
  }));
  return buildTileSet(entries, baseUrl);
}

/**
 * Reads a tile set from a VPC URL, a local VPC file or a list of tiles. No tile
 * is opened.
 *
 * @param source - VPC URL, VPC file, or `{ href, bbox }` list
 * @param options - `signal` aborts the download of a VPC URL
 * @returns The usable tiles, their combined bounds and the entries left out
 * @throws If the VPC cannot be read or has no usable tiles
 */
export async function readVpc(
  source: VpcSource,
  options?: { signal?: AbortSignal }
): Promise<VpcTileSet> {
  if (Array.isArray(source)) {
    return buildTileSet(source.map((tile) => ({ href: tile?.href, bbox: tile?.bbox })));
  }

  if (typeof source !== 'string') {
    return parseVpc(JSON.parse(await source.text()));
  }

  const response = await fetch(source, { signal: options?.signal });
  if (!response.ok) {
    throw new Error(`Failed to fetch virtual point cloud: HTTP ${response.status}`);
  }
  // After a redirect, hrefs are relative to where the file actually is.
  // The page URL covers a relative source such as '/data/tiles.vpc'.
  const baseUrl = new URL(response.url || source, globalThis.location?.href).href;
  return parseVpc(await response.json(), baseUrl);
}
