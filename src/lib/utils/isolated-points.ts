import type { PointCloudData } from '../loaders/types';

/** Distance the panel starts with when the isolated point filter is turned on, in meters. */
export const DEFAULT_ISOLATION_DISTANCE = 20;

const METERS_PER_DEGREE = 111_320;

/** A point with more other points than this around it is not isolated. */
const MAX_NEIGHBORS = 3;

/**
 * Fewest points around a point's position on the map, at any height, needed to
 * judge it. Where a streamed cloud is still coarse, everything is far apart.
 */
const MIN_COLUMN_POINTS = 30;

const cache = new WeakMap<PointCloudData, { distance: number; isolated: Uint8Array }>();

/**
 * Forgets the isolated points found in a cloud. Call when its data may have been
 * edited in place.
 *
 * @param data - Point cloud data
 */
export function forgetIsolatedPoints(data: PointCloudData): void {
  cache.delete(data);
}

/**
 * Finds stray points: those with at most a few others around them although
 * there are plenty above or below, such as birds and other unclassified noise.
 * Points are counted in cubes of the given size, in a point's own cube and those
 * touching it, so a point with more neighbors within the distance is never isolated.
 *
 * @param data - Point cloud data, positioned in degrees with elevations in meters
 * @param distance - Distance in meters within which a point needs neighbors
 * @returns 1 for each isolated point, 0 for the others
 */
export function findIsolatedPoints(data: PointCloudData, distance: number): Uint8Array {
  const cached = cache.get(data);
  if (cached?.distance === distance) return cached.isolated;

  const { positions, pointCount, coordinateOrigin } = data;
  const isolated = new Uint8Array(pointCount);
  // Indices outside the loaded runs hold no real point
  const ranges = data.nodeRanges ?? [{ start: 0, count: pointCount }];

  const scaleY = METERS_PER_DEGREE / distance;
  const scaleX = scaleY * Math.max(Math.cos((coordinateOrigin[1] * Math.PI) / 180), 0.01);
  const scaleZ = 1 / distance;

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const { start, count } of ranges) {
    for (let i = start * 3; i < (start + count) * 3; i++) {
      const value = positions[i];
      if (value < min[i % 3]) min[i % 3] = value;
      if (value > max[i % 3]) max[i % 3] = value;
    }
  }

  // Cube keys leave an empty border, so that neighbors never wrap around
  const sizeX = Math.floor((max[0] - min[0]) * scaleX) + 3;
  const sizeZ = Math.floor((max[2] - min[2]) * scaleZ) + 3;
  const stepX = sizeZ;
  const stepY = sizeZ * sizeX;

  const cubes = new Map<number, number>();
  const keys: number[] = [];
  const counts: number[] = [];
  const cubeOf = new Int32Array(pointCount);
  let lastKey = -1;
  let lastCube = -1;
  for (const { start, count } of ranges) {
    for (let i = start; i < start + count; i++) {
      const x = Math.floor((positions[i * 3] - min[0]) * scaleX) + 1;
      const y = Math.floor((positions[i * 3 + 1] - min[1]) * scaleY) + 1;
      const z = Math.floor((positions[i * 3 + 2] - min[2]) * scaleZ) + 1;
      const key = y * stepY + x * stepX + z;
      if (key !== lastKey) {
        lastKey = key;
        lastCube = cubes.get(key) ?? -1;
        if (lastCube < 0) {
          lastCube = counts.length;
          cubes.set(key, lastCube);
          keys.push(key);
          counts.push(0);
        }
      }
      counts[lastCube]++;
      cubeOf[i] = lastCube;
    }
  }

  const columns = new Map<number, number>();
  keys.forEach((key, cube) => {
    const column = Math.floor(key / sizeZ);
    columns.set(column, (columns.get(column) ?? 0) + counts[cube]);
  });

  const isolatedCubes = keys.map((key, cube) => {
    if (counts[cube] > MAX_NEIGHBORS + 1) return false;
    const column = Math.floor(key / sizeZ);
    let around = 0;
    let inColumns = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        inColumns += columns.get(column + dy * sizeX + dx) ?? 0;
        for (let dz = -1; dz <= 1; dz++) {
          const other = cubes.get(key + dy * stepY + dx * stepX + dz);
          if (other !== undefined) around += counts[other];
        }
      }
    }
    return around <= MAX_NEIGHBORS + 1 && inColumns >= MIN_COLUMN_POINTS;
  });

  for (const { start, count } of ranges) {
    for (let i = start; i < start + count; i++) {
      if (isolatedCubes[cubeOf[i]]) isolated[i] = 1;
    }
  }
  cache.set(data, { distance, isolated });
  return isolated;
}
