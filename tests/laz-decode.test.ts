import { Las } from 'copc';
import type { LazPerf } from 'laz-perf';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canDecodeWithCopc } from '../src/lib/loaders/las-compat';
import {
  decodeLazPoints,
  type DecodeRequest,
  type PointBuffers,
  type PointView,
  viewToPointBuffers,
  writeDecodedPoints,
} from '../src/lib/loaders/lazDecode';

/** A decoded view over per-dimension value lists. */
function viewOf(dimensions: Record<string, number[]>): PointView {
  return {
    pointCount: dimensions.X.length,
    dimensions,
    getter: (name) => (i) => dimensions[name][i],
  };
}

const request: DecodeRequest = {
  source: { kind: 'file', bytes: new Uint8Array(0) },
  coordinateOrigin: [10, 20, 0],
  projection: null,
  verticalUnitFactor: 1,
  includeColors: true,
  extraDimensions: null,
};

const twoPoints = {
  X: [11, 12],
  Y: [21, 22],
  Z: [5, 6],
  Intensity: [0, 65535],
  Classification: [2, 6],
};

describe('viewToPointBuffers', () => {
  it('places points relative to the coordinate origin and normalizes intensity', () => {
    const decoded = viewToPointBuffers(viewOf(twoPoints), request);

    expect(Array.from(decoded.positions)).toEqual([1, 1, 5, 2, 2, 6]);
    expect(Array.from(decoded.intensities)).toEqual([0, 1]);
    expect(Array.from(decoded.classifications)).toEqual([2, 6]);
  });

  it('scales 16-bit colors to 8 bits', () => {
    const view = viewOf({ ...twoPoints, Red: [65535, 0], Green: [256, 0], Blue: [0, 512] });

    const decoded = viewToPointBuffers(view, request);

    expect(Array.from(decoded.colors!)).toEqual([255, 1, 0, 255, 0, 0, 2, 255]);
  });

  it('keeps 8-bit colors as they are', () => {
    const view = viewOf({ ...twoPoints, Red: [255, 10], Green: [128, 20], Blue: [0, 30] });

    const decoded = viewToPointBuffers(view, request);

    expect(Array.from(decoded.colors!)).toEqual([255, 128, 0, 255, 10, 20, 30, 255]);
  });

  it('leaves colors out when not asked for', () => {
    const view = viewOf({ ...twoPoints, Red: [1, 2], Green: [1, 2], Blue: [1, 2] });

    expect(viewToPointBuffers(view, { ...request, includeColors: false }).colors).toBeNull();
  });

  it('reads every extra dimension, or only those asked for', () => {
    const view = viewOf({ ...twoPoints, GpsTime: [1.5, 2.5], UserData: [7, 8] });

    const all = viewToPointBuffers(view, request);
    const some = viewToPointBuffers(view, { ...request, extraDimensions: ['UserData', 'Missing'] });

    expect(Object.keys(all.extraAttributes).sort()).toEqual(['GpsTime', 'UserData']);
    expect(all.extraAttributes.GpsTime).toBeInstanceOf(Float64Array);
    expect(Object.keys(some.extraAttributes)).toEqual(['UserData']);
    expect(Array.from(some.extraAttributes.UserData)).toEqual([7, 8]);
  });

  it('reads dimensions asked for by their PDAL names', () => {
    const view = viewOf({ ...twoPoints, ScanAngle: [-12.5, 150], ScannerChannel: [1, 2] });

    const { extraAttributes } = viewToPointBuffers(view, {
      ...request,
      extraDimensions: ['ScanAngleRank', 'ScanChannel'],
    });

    expect(extraAttributes).toEqual({
      ScanAngleRank: new Float32Array([-12.5, 150]),
      ScanChannel: new Uint8Array([1, 2]),
    });
  });

  it('stores file-defined dimensions as their Extra Bytes definitions declare', () => {
    const view: PointView = {
      ...viewOf({ ...twoPoints, Height: [1.5, -9999], Id: [1, 2 ** 31] }),
      extraBytes: [
        { name: 'Height', type: 'float', length: 4, nodata: -9999 },
        { name: 'Id', type: 'unsigned', length: 4 },
      ] as Las.ExtraBytes[],
    };

    const { Height, Id } = viewToPointBuffers(view, request).extraAttributes;

    expect(Height).toBeInstanceOf(Float32Array);
    expect(Array.from(Height)).toEqual([1.5, NaN]);
    expect(Id).toBeInstanceOf(Float64Array);
    expect(Array.from(Id)).toEqual([1, 2 ** 31]);
  });
});

/** A LAS file's header for points of format 0, optionally followed by an Extra Bytes record. */
function lasFile(minorVersion: number, pointCount: number, extraBytesType?: number): Uint8Array {
  const hasExtraBytes = extraBytesType !== undefined;
  const bytes = new Uint8Array(227 + (hasExtraBytes ? 54 + 192 : 0));
  const view = new DataView(bytes.buffer);
  const writeText = (text: string, at: number) => bytes.set(new TextEncoder().encode(text), at);
  writeText('LASF', 0);
  bytes[24] = 1;
  bytes[25] = minorVersion;
  view.setUint16(94, 227, true);
  view.setUint32(96, bytes.length, true);
  view.setUint32(100, hasExtraBytes ? 1 : 0, true);
  bytes[104] = 0x80;
  view.setUint16(105, 20, true);
  view.setUint32(107, pointCount, true);
  for (const at of [131, 139, 147]) view.setFloat64(at, 1, true);
  if (hasExtraBytes) {
    writeText('LASF_Spec', 227 + 2);
    view.setUint16(227 + 18, 4, true);
    view.setUint16(227 + 20, 192, true);
    bytes[227 + 54 + 2] = extraBytesType;
    writeText('Height', 227 + 54 + 4);
  }
  return bytes;
}

/** Format 0 points with the given classification bytes. */
function pointsWithClassBytes(...classBytes: number[]): Uint8Array {
  const points = new Uint8Array(classBytes.length * 20);
  classBytes.forEach((value, i) => (points[i * 20 + 15] = value));
  return points;
}

describe('decodeLazPoints', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function decodeFile(file: Uint8Array, points: Uint8Array) {
    vi.spyOn(Las.PointData, 'decompressFile').mockResolvedValue(points);
    return decodeLazPoints({ ...request, source: { kind: 'file', bytes: file } }, {} as LazPerf);
  }

  it.each([0, 1, 3])('reads LAS 1.%i files with their extra attributes', async (minorVersion) => {
    const decoded = await decodeFile(lasFile(minorVersion, 1), pointsWithClassBytes(2));

    expect(Array.from(decoded.classifications)).toEqual([2]);
    expect(decoded.extraAttributes.UserData).toBeDefined();
    // laz-perf gets a file labelled with a version it reads
    expect(vi.mocked(Las.PointData.decompressFile).mock.calls[0][0][25]).toBe(2);
  });

  it('reads the whole LAS 1.0 classification byte as the class', async () => {
    const points = pointsWithClassBytes(34, 12);
    const plain = await decodeFile(lasFile(0, 2), points);
    const flagged = await decodeFile(lasFile(1, 2), points);

    expect(Array.from(plain.classifications)).toEqual([34, 12]);
    expect(plain.extraAttributes).not.toHaveProperty('Synthetic');
    expect(plain.extraAttributes).not.toHaveProperty('Overlap');
    // LAS 1.1 and later: class 2 with the synthetic flag, then the overlap class
    expect(Array.from(flagged.classifications)).toEqual([2, 12]);
    expect(Array.from(flagged.extraAttributes.Synthetic)).toEqual([1, 0]);
    expect(Array.from(flagged.extraAttributes.Overlap)).toEqual([0, 1]);
  });

  it("reads the points of files whose Extra Bytes definitions can't be parsed", async () => {
    const decoded = await decodeFile(lasFile(2, 1, 21), pointsWithClassBytes(2));

    expect(Array.from(decoded.classifications)).toEqual([2]);
  });
});

describe('canDecodeWithCopc', () => {
  function header(major: number, minor: number, format: number): Uint8Array {
    const bytes = new Uint8Array(375);
    bytes.set([major, minor], 24);
    bytes[104] = format | 0x80;
    return bytes;
  }

  it('accepts every LAS version', () => {
    for (const minor of [0, 1, 2, 3, 4]) {
      expect(canDecodeWithCopc(header(1, minor, 1))).toBe(true);
    }
    expect(canDecodeWithCopc(header(2, 0, 1))).toBe(false);
    expect(canDecodeWithCopc(new Uint8Array(0))).toBe(false);
  });

  it('rejects point formats with wave packets', () => {
    const accepted = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((format) =>
      canDecodeWithCopc(header(1, 4, format))
    );
    expect(accepted).toEqual([0, 1, 2, 3, 6, 7, 8]);
  });
});

describe('writeDecodedPoints', () => {
  it('copies points from a start index, keeping only extra attributes the buffers have', () => {
    const decoded = viewToPointBuffers(
      viewOf({ ...twoPoints, UserData: [7, 8], GpsTime: [1, 2] }),
      request
    );
    const buffers: PointBuffers = {
      positions: new Float32Array(9),
      intensities: new Float32Array(3),
      classifications: new Uint8Array(3),
      colors: null,
      extraAttributes: { UserData: new Uint8Array(3) },
    };

    writeDecodedPoints(decoded, 1, buffers);

    expect(Array.from(buffers.positions)).toEqual([0, 0, 0, 1, 1, 5, 2, 2, 6]);
    expect(Array.from(buffers.classifications)).toEqual([0, 2, 6]);
    expect(Array.from(buffers.extraAttributes.UserData)).toEqual([0, 7, 8]);
    expect(buffers.extraAttributes.GpsTime).toBeUndefined();
  });

  it('clears old values of extra attributes the points lack', () => {
    const decoded = viewToPointBuffers(viewOf(twoPoints), request);
    const buffers: PointBuffers = {
      positions: new Float32Array(9),
      intensities: new Float32Array(3),
      classifications: new Uint8Array(3),
      colors: null,
      extraAttributes: {
        UserData: new Uint8Array(3).fill(9),
        Height: new Float32Array(3).fill(9),
      },
    };

    writeDecodedPoints(decoded, 1, buffers);

    expect(Array.from(buffers.extraAttributes.UserData)).toEqual([9, 0, 0]);
    expect(Array.from(buffers.extraAttributes.Height)).toEqual([9, NaN, NaN]);
  });

  it('leaves out points past the end of the buffers', () => {
    const decoded = viewToPointBuffers(viewOf({ ...twoPoints, UserData: [7, 8] }), request);
    const buffers: PointBuffers = {
      positions: new Float32Array(6),
      intensities: new Float32Array(2),
      classifications: new Uint8Array(2),
      colors: null,
      extraAttributes: { UserData: new Uint8Array(2) },
    };

    writeDecodedPoints(decoded, 1, buffers);

    expect(Array.from(buffers.positions)).toEqual([0, 0, 0, 1, 1, 5]);
    expect(Array.from(buffers.classifications)).toEqual([0, 2]);
    expect(Array.from(buffers.extraAttributes.UserData)).toEqual([0, 7]);
  });
});
