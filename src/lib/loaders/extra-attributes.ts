import type { Las } from 'copc';

/** Storage and size of a point dimension, as declared by the file */
interface DimensionType {
  type?: 'signed' | 'unsigned' | 'float' | 'boolean';
  /** Size in bytes */
  size: number;
  scale?: number;
  offset?: number;
}

/**
 * Picks the float array type that holds a file-defined dimension's values.
 * Always a float, so that scaled values fit and no-data can be stored as NaN.
 *
 * @param dimension - The dimension's declared type, or undefined if unknown
 * @returns 'float64' when float32 could round the values, 'float32' otherwise
 */
export function getExtraArrayType(dimension?: DimensionType): 'float32' | 'float64' {
  if (!dimension) return 'float32';
  // float32 holds integers exactly up to 24 bits
  const exactSize = dimension.type === 'float' ? 4 : 2;
  const scaled = (dimension.scale ?? 1) !== 1 || !!dimension.offset;
  return dimension.size > exactSize || scaled ? 'float64' : 'float32';
}

/**
 * Finds a dimension's Extra Bytes definition and its storage type.
 *
 * @param extraBytes - The file's Extra Bytes definitions
 * @param name - Dimension name
 * @returns The array type to store the dimension in
 */
export function getExtraBytesArrayType(
  extraBytes: Las.ExtraBytes[],
  name: string
): 'float32' | 'float64' {
  const eb = extraBytes.find((v) => v.name === name);
  return getExtraArrayType(
    eb && {
      type: eb.type as DimensionType['type'],
      size: eb.length,
      scale: eb.scale,
      offset: eb.offset,
    }
  );
}

/**
 * Wraps a dimension getter to return NaN for the no-data value its Extra Bytes
 * definition declares, if any.
 *
 * @param getter - Getter from a copc.js view, which applies scale and offset
 * @param extraBytes - The file's Extra Bytes definitions
 * @param name - Dimension name
 * @returns The getter, or a wrapper around it
 */
export function withNoData(
  getter: (index: number) => number,
  extraBytes: Las.ExtraBytes[],
  name: string
): (index: number) => number {
  const eb = extraBytes.find((v) => v.name === name);
  if (eb?.nodata === undefined) return getter;

  // The definition stores no-data unscaled, and float values as doubles
  const raw = eb.type === 'float' && eb.length === 4 ? Math.fround(eb.nodata) : eb.nodata;
  const noData = raw * (eb.scale ?? 1) + (eb.offset ?? 0);
  return (index) => {
    const value = getter(index);
    return value === noData ? NaN : value;
  };
}
