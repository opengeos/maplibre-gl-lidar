import { describe, expect, it } from 'vitest';
import type { Las } from 'copc';
import {
  getExtraArrayType,
  getExtraBytesArrayType,
  withNoData,
} from '../src/lib/loaders/extra-attributes';

function definition(overrides: Partial<Las.ExtraBytes>): Las.ExtraBytes[] {
  return [{ name: 'A', description: '', type: 'unsigned', length: 2, ...overrides }];
}

describe('extra attribute storage', () => {
  it.each([
    ['float', 4, undefined, 'float32'],
    ['float', 8, undefined, 'float64'],
    ['unsigned', 2, undefined, 'float32'],
    ['signed', 4, undefined, 'float64'],
    ['unsigned', 2, 1e9, 'float64'],
  ] as const)('stores %s%i with offset %s as %s', (type, size, offset, expected) => {
    expect(getExtraArrayType({ type, size, offset })).toBe(expected);
  });

  it('uses float64 for scaled values', () => {
    expect(getExtraBytesArrayType(definition({ scale: 0.01 }), 'A')).toBe('float64');
  });

  it('uses float32 for a dimension without a definition', () => {
    expect(getExtraBytesArrayType([], 'A')).toBe('float32');
  });
});

describe('no-data', () => {
  it('compares against the scaled no-data value', () => {
    const get = withNoData((i) => [7, 65535][i] * 0.01 + 5, definition({
      nodata: 65535,
      scale: 0.01,
      offset: 5,
    }), 'A');

    expect(get(0)).toBeCloseTo(5.07);
    expect(get(1)).toBeNaN();
  });

  it('matches a float32 no-data value stored as a double', () => {
    const eb = definition({ type: 'float', length: 4, nodata: -9999.9 });
    expect(withNoData(() => Math.fround(-9999.9), eb, 'A')(0)).toBeNaN();
  });
});
