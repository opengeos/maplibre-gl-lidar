import { getAttributeValues } from '../colorizers/ColorScheme';
import type { ReturnGroup } from '../core/types';
import type { PointCloudData } from '../loaders/types';
import { findIsolatedPoints } from './isolated-points';

/** Every return group, in display order. */
export const RETURN_GROUPS: readonly ReturnGroup[] = ['single', 'first', 'intermediate', 'last'];

/** ASPRS class for overlap points in the point formats that have no overlap flag. */
export const OVERLAP_CLASS = 12;

/** ASPRS classes for noise: low points and high noise. */
export const NOISE_CLASSES: readonly number[] = [7, 18];

/** The overlap bit of the combined `ClassFlags` attribute some EPT datasets have. */
const CLASS_FLAGS_OVERLAP = 0b1000;

/** Which points to leave out, regardless of the color scheme. */
export interface PointFilterOptions {
  /** Classification codes to leave out */
  hiddenClassifications?: Iterable<number>;
  /** Return groups to leave out */
  hiddenReturns?: Iterable<ReturnGroup>;
  /** Whether to leave out overlap points */
  excludeOverlap?: boolean;
  /** Whether to leave out noise points */
  excludeNoise?: boolean;
  /** Leave out points with next to nothing within this many meters; null for no filter */
  isolationDistance?: number | null;
}

/**
 * Gets the group a point's return belongs to. Every valid return is in exactly one.
 *
 * @param returnNumber - The point's return number, from 1
 * @param numberOfReturns - Number of returns of the point's pulse
 * @returns The group, or undefined when the numbers are not a valid return
 */
export function getReturnGroup(
  returnNumber: number,
  numberOfReturns: number
): ReturnGroup | undefined {
  // No-data (NaN) is not an integer either
  if (!Number.isInteger(returnNumber) || !Number.isInteger(numberOfReturns)) return undefined;
  if (returnNumber < 1 || returnNumber > numberOfReturns) return undefined;
  if (numberOfReturns === 1) return 'single';
  if (returnNumber === 1) return 'first';
  return returnNumber === numberOfReturns ? 'last' : 'intermediate';
}

/**
 * Drops unknown names and duplicates from a list of return groups, e.g. from a URL.
 *
 * @param groups - Return group names
 * @returns The known groups, in display order
 */
export function normalizeReturnGroups(groups: Iterable<string>): ReturnGroup[] {
  const names = new Set(groups);
  return RETURN_GROUPS.filter((group) => names.has(group));
}

/**
 * Checks an isolation distance, e.g. from a URL.
 *
 * @param distance - Distance in meters
 * @returns The distance, or null (no filter) unless it is a positive number
 */
export function normalizeIsolationDistance(distance: unknown): number | null {
  return typeof distance === 'number' && Number.isFinite(distance) && distance > 0
    ? distance
    : null;
}

/**
 * Whether a point cloud has the attributes the return filter needs.
 *
 * @param data - Point cloud data
 */
export function hasReturnAttributes(data: PointCloudData): boolean {
  return (
    getAttributeValues(data, 'ReturnNumber') !== undefined &&
    getAttributeValues(data, 'NumberOfReturns') !== undefined
  );
}

/**
 * Whether a point cloud has an attribute that flags overlap points.
 *
 * @param data - Point cloud data
 */
export function hasOverlapFlag(data: PointCloudData): boolean {
  return (
    getAttributeValues(data, 'Overlap') !== undefined ||
    getAttributeValues(data, 'ClassFlags') !== undefined
  );
}

/**
 * Builds the test for the class, return, overlap, noise and isolated point filters. While any return group is
 * hidden, points without a valid return number are left out too. A point cloud
 * without return attributes is not filtered by return. Overlap points are those
 * flagged as such or in class 12; noise points are those in class 7 or 18.
 *
 * @param data - Point cloud data
 * @param options - The filters
 * @returns A test for whether the point at an index is shown, or undefined when
 *   the filters leave out nothing from this point cloud
 */
export function createPointFilter(
  data: PointCloudData,
  options: PointFilterOptions
): ((index: number) => boolean) | undefined {
  const hidden = new Set(options.hiddenReturns);
  const returnNumbers = hidden.size > 0 ? getAttributeValues(data, 'ReturnNumber') : undefined;
  const returnCounts = hidden.size > 0 ? getAttributeValues(data, 'NumberOfReturns') : undefined;

  const { excludeOverlap, excludeNoise } = options;
  const overlap = excludeOverlap ? getAttributeValues(data, 'Overlap') : undefined;
  const classFlags = excludeOverlap ? getAttributeValues(data, 'ClassFlags') : undefined;
  const hiddenClasses = new Set([
    ...(options.hiddenClassifications ?? []),
    ...(excludeOverlap ? [OVERLAP_CLASS] : []),
    ...(excludeNoise ? NOISE_CLASSES : []),
  ]);
  // Clouds without classes may still have a buffer, full of zeros
  const classes =
    hiddenClasses.size > 0 && data.hasClassification ? data.classifications : undefined;

  const filtersReturns = returnNumbers !== undefined && returnCounts !== undefined;
  const isolated = options.isolationDistance
    ? findIsolatedPoints(data, options.isolationDistance)
    : undefined;
  if (!filtersReturns && !overlap && !classFlags && !classes && !isolated) return undefined;

  return (i) => {
    if (filtersReturns) {
      const group = getReturnGroup(returnNumbers[i], returnCounts[i]);
      if (group === undefined || hidden.has(group)) return false;
    }
    return !(
      (isolated && isolated[i] === 1) ||
      (overlap && overlap[i] === 1) ||
      (classFlags && (classFlags[i] & CLASS_FLAGS_OVERLAP) !== 0) ||
      (classes && hiddenClasses.has(classes[i]))
    );
  };
}
