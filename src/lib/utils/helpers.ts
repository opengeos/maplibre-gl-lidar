/**
 * Clamps a value between a minimum and maximum.
 *
 * @param value - The value to clamp
 * @param min - The minimum allowed value
 * @param max - The maximum allowed value
 * @returns The clamped value
 */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Clamps latitude and longitude values to valid WGS84 ranges.
 * Latitude is clamped to [-90, 90] and longitude to [-180, 180].
 * Logs a warning if clamping occurs and a context is given.
 *
 * @param lng - Longitude value
 * @param lat - Latitude value
 * @param context - Context string for logging, empty to clamp silently
 * @returns Clamped [lng, lat] tuple
 */
export function clampLatLng(lng: number, lat: number, context: string = ''): [number, number] {
  const clampedLng = clamp(lng, -180, 180);
  const clampedLat = clamp(lat, -90, 90);

  if (context && !(Object.is(clampedLng, lng) && Object.is(clampedLat, lat))) {
    console.warn(
      `Clamped transformed coordinates to valid WGS84 range (${context}):`,
      `[${lng.toFixed(6)}, ${lat.toFixed(6)}] -> [${clampedLng.toFixed(6)}, ${clampedLat.toFixed(6)}]`
    );
  }

  return [clampedLng, clampedLat];
}

/**
 * Formats a numeric value with appropriate decimal places based on step size.
 *
 * @param value - The value to format
 * @param step - The step size to determine decimal places
 * @returns The formatted value as a string
 */
export function formatNumericValue(value: number, step: number): string {
  if (step === 0) return value.toString();
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  // toFixed() throws above 100 decimals
  return decimals > 100 ? value.toExponential(2) : value.toFixed(decimals);
}

/**
 * Picks a slider step size scaled to a value range, so small domains get
 * fine-grained steps and large domains don't need hundreds of steps.
 *
 * @param bounds - The domain the slider covers
 * @returns A step size appropriate for that domain
 */
export function getAdaptiveRangeStep(bounds: { min: number; max: number }): number {
  const range = bounds.max - bounds.min;
  if (range > 0 && range < 0.1) {
    return 10 ** Math.floor(Math.log10(range / 10));
  } else if (range <= 1) {
    return 0.01;
  } else if (range <= 10) {
    return 0.1;
  } else if (range <= 1000) {
    return 1;
  }
  return Math.round(range / 100);
}

/**
 * Generates a unique ID string.
 *
 * @param prefix - Optional prefix for the ID
 * @returns A unique ID string
 */
export function generateId(prefix?: string): string {
  const id = Math.random().toString(36).substring(2, 9);
  return prefix ? `${prefix}-${id}` : id;
}

/**
 * Debounces a function call.
 *
 * @param fn - The function to debounce
 * @param delay - The delay in milliseconds
 * @returns A debounced version of the function
 */
export function debounce<T extends (...args: unknown[]) => void>(
  fn: T,
  delay: number
): (...args: Parameters<T>) => void {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  return (...args: Parameters<T>) => {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    timeoutId = setTimeout(() => {
      fn(...args);
      timeoutId = null;
    }, delay);
  };
}

/**
 * Throttles a function call.
 *
 * @param fn - The function to throttle
 * @param limit - The minimum time between calls in milliseconds
 * @returns A throttled version of the function
 */
export function throttle<T extends (...args: unknown[]) => void>(
  fn: T,
  limit: number
): (...args: Parameters<T>) => void {
  let inThrottle = false;

  return (...args: Parameters<T>) => {
    if (!inThrottle) {
      fn(...args);
      inThrottle = true;
      setTimeout(() => {
        inThrottle = false;
      }, limit);
    }
  };
}

/**
 * Creates a CSS class string from an object of class names.
 *
 * @param classes - Object with class names as keys and boolean values
 * @returns A space-separated string of class names
 */
export function classNames(classes: Record<string, boolean>): string {
  return Object.entries(classes)
    .filter(([, value]) => value)
    .map(([key]) => key)
    .join(' ');
}

/**
 * Formats a number with thousand separators.
 *
 * @param num - The number to format
 * @returns Formatted string with commas
 */
export function formatNumber(num: number): string {
  return num.toLocaleString();
}

/**
 * Formats bytes into human-readable size.
 *
 * @param bytes - Number of bytes
 * @returns Human-readable size string
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

/**
 * Extracts filename from a path or URL.
 *
 * @param path - File path or URL
 * @returns Filename without path
 */
export function getFilename(path: string): string {
  // Handle both Unix and Windows path separators
  const normalized = path.replace(/\\/g, '/');
  return normalized.split('/').pop()?.split('?')[0] || 'unknown';
}

/**
 * Computes the percentile value of an array using the linear interpolation method.
 * Uses sampling for large arrays to improve performance. NaN values (no-data)
 * are ignored.
 *
 * @param arr - The values to compute the percentile from
 * @param percentile - The percentile to compute (0-100)
 * @param maxSamples - Maximum number of samples to use for large arrays (default: 100000)
 * @returns The value at the given percentile, or 0 if there are no values
 */
export function computePercentile(
  arr: ArrayLike<number>,
  percentile: number,
  maxSamples: number = 100000
): number {
  // Sample the array if it's too large (stratified sampling for better
  // representation), skipping NaN
  const count = Math.min(arr.length, maxSamples);
  const step = arr.length / count;
  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    const value = arr[Math.floor(i * step)];
    if (!Number.isNaN(value)) {
      values.push(value);
    }
  }
  if (values.length === 0 && arr.length > count) {
    // The sample may have hit only no-data; look at every value before giving up
    let validCount = 0;
    for (let i = 0; i < arr.length; i++) if (!Number.isNaN(arr[i])) validCount++;
    const stride = Math.ceil(validCount / maxSamples);
    let seen = 0;
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isNaN(arr[i]) && seen++ % stride === 0) values.push(arr[i]);
    }
  }
  if (values.length === 0) return 0;

  // Sort the sampled values
  values.sort((a, b) => a - b);

  // Compute the index for the percentile
  const p = percentile / 100;
  const index = p * (values.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);

  if (lower === upper) {
    return values[lower];
  }

  // Linear interpolation between the two closest values
  const fraction = index - lower;
  return values[lower] * (1 - fraction) + values[upper] * fraction;
}

/**
 * Computes percentile bounds (e.g., 2nd and 98th percentile) for an array.
 *
 * @param arr - The values to compute bounds from
 * @param lowerPercentile - Lower percentile (default: 2)
 * @param upperPercentile - Upper percentile (default: 98)
 * @returns Object with min and max values at the specified percentiles
 */
export function computePercentileBounds(
  arr: ArrayLike<number>,
  lowerPercentile: number = 2,
  upperPercentile: number = 98
): { min: number; max: number } {
  if (arr.length === 0) return { min: 0, max: 1 };

  const min = computePercentile(arr, lowerPercentile);
  const max = computePercentile(arr, upperPercentile);

  // Ensure we have a valid range
  if (min === max) {
    return { min: min - 0.5, max: max + 0.5 };
  }

  return { min, max };
}

/**
 * Detects if the WKT's horizontal CRS is geographic (lng/lat in degrees). A projected
 * WKT also names the geographic CRS it is based on, and a geodetic one may be Cartesian.
 *
 * @param wkt - WKT of the source CRS
 * @returns True if horizontal coordinates are in degrees
 */
export function isGeographicWkt(wkt: string): boolean {
  // The horizontal CRS comes first in a compound WKT. WKT1 has no CS element.
  const coordinateSystem = wkt.match(/\bCS\s*\[\s*(\w+)/i)?.[1].toLowerCase();
  return (
    coordinateSystem !== 'cartesian' &&
    /\b(GEOGCS|GEOGCRS|GEOGRAPHICCRS|GEODCRS|GEODETICCRS)\s*\[/i.test(wkt) &&
    !/\b(PROJCS|PROJCRS|PROJECTEDCRS)\s*\[/i.test(wkt)
  );
}
