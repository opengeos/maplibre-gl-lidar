import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Getter } from 'copc';
import { load } from '@loaders.gl/core';
import { PointCloudLoader } from '../src/lib/loaders/PointCloudLoader';

vi.mock('../src/lib/loaders/laz-perf', () => ({ getLazPerf: async () => ({}) }));
vi.mock('@loaders.gl/core', () => ({ load: vi.fn() }));

// copc.js bundles its own fetch, so URL reads are redirected to the served file.
const served = vi.hoisted(() => ({ file: new ArrayBuffer(0) }));
vi.mock('copc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('copc')>();
  const read = async (begin: number, end: number) => new Uint8Array(served.file.slice(begin, end));
  const create = (source: string | Getter) =>
    actual.Copc.create(typeof source === 'string' ? read : source);
  return { ...actual, Copc: { ...actual.Copc, create } };
});

const LAS_URL = 'https://example.com/points.las';
const HEADER_LENGTH = 227;
const VLR_LENGTH = 54 + 192;
const HEIGHTS = Array.from({ length: 20 }, (_, i) => i * 10);

/** Builds an uncompressed LAS file with one uint16 Extra Bytes attribute, "Height" by default. */
function buildLas({ minorVersion = 2, x = 10, y = 20, noData = undefined as number | undefined, rgb = undefined as number[] | undefined, waveform = false, trailingBytes = 0, classification = 0, attribute = 'Height' } = {}): ArrayBuffer {
  const dataOffset = HEADER_LENGTH + VLR_LENGTH;
  // Point format 4 (format 1 plus a wave packet), 2 or 0
  const baseLength = waveform ? 28 + 29 : rgb ? 26 : 20;
  const pointLength = baseLength + 2;
  const buffer = new ArrayBuffer(dataOffset + HEIGHTS.length * pointLength + trailingBytes);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) =>
    new Uint8Array(buffer).set(new TextEncoder().encode(value), offset);

  text(0, 'LASF');
  view.setUint8(24, 1);
  view.setUint8(25, minorVersion);
  view.setUint16(94, HEADER_LENGTH, true);
  view.setUint32(96, dataOffset, true);
  view.setUint32(100, 1, true);
  view.setUint8(104, waveform ? 4 : rgb ? 2 : 0);
  view.setUint16(105, pointLength, true);
  view.setUint32(107, HEIGHTS.length, true);
  for (let axis = 0; axis < 3; axis++) view.setFloat64(131 + axis * 8, 0.01, true);
  [x, x, y, y, 0, 0].forEach((v, i) => view.setFloat64(179 + i * 8, v, true));

  text(HEADER_LENGTH + 2, 'LASF_Spec');
  view.setUint16(HEADER_LENGTH + 18, 4, true);
  view.setUint16(HEADER_LENGTH + 20, 192, true);
  view.setUint8(HEADER_LENGTH + 54 + 2, 3); // uint16
  text(HEADER_LENGTH + 54 + 4, attribute);
  if (noData !== undefined) {
    view.setUint8(HEADER_LENGTH + 54 + 3, 1); // has no-data
    view.setBigUint64(HEADER_LENGTH + 54 + 40, BigInt(noData), true);
  }

  HEIGHTS.forEach((height, i) => {
    const offset = dataOffset + i * pointLength;
    view.setInt32(offset, x * 100, true);
    view.setInt32(offset + 4, y * 100, true);
    view.setUint8(offset + 15, classification);
    rgb?.forEach((channel, c) => view.setUint16(offset + 20 + c * 2, channel, true));
    view.setUint16(offset + baseLength, height, true);
  });
  return buffer;
}

/** Serves a file to both the header reads and the full download. */
function serve(file: ArrayBuffer): void {
  served.file = file;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(file)));
}

describe('loading a regular LAS file from a URL', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(load).mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reads the same extra attributes as a local file', async () => {
    const file = buildLas();
    serve(file);
    const fromUrl = await new PointCloudLoader().load(LAS_URL);
    const fromBuffer = await new PointCloudLoader().load(file);

    expect(Array.from(fromUrl.extraAttributes!.Height)).toEqual(HEIGHTS);
    expect(fromUrl).toEqual(fromBuffer);
    expect(load).not.toHaveBeenCalled();
  });

  it('reads the declared no-data value as NaN', async () => {
    serve(buildLas({ noData: 30 }));
    const data = await new PointCloudLoader().load(LAS_URL);

    expect(Array.from(data.extraAttributes!.Height)).toEqual(
      HEIGHTS.map((height) => (height === 30 ? NaN : height))
    );
  });

  it.each([
    ['16-bit', [65280, 128, 0], [255, 0, 0, 255]],
    ['8-bit', [255, 128, 0], [255, 128, 0, 255]],
  ])('reads %s colors', async (_depth, rgb, expected) => {
    serve(buildLas({ rgb }));
    const data = await new PointCloudLoader().load(LAS_URL);
    expect(Array.from(data.colors!.slice(0, 4))).toEqual(expected);
  });

  it('takes bounds from the points when the header is wrong', async () => {
    const file = buildLas();
    const header = new DataView(file);
    for (let i = 0; i < 6; i++) header.setFloat64(179 + i * 8, 0, true);
    serve(file);
    const data = await new PointCloudLoader().load(LAS_URL);
    expect(data.bounds).toMatchObject({ minX: 10, maxX: 10, minY: 20, maxY: 20 });
  });

  it('rejects projected coordinates without a CRS', async () => {
    serve(buildLas({ x: 500010, y: 4000020 }));
    vi.mocked(load).mockResolvedValue({
      attributes: { POSITION: { value: new Float64Array([500010, 4000020, 0]) } },
    } as never);

    await expect(new PointCloudLoader().load(LAS_URL)).rejects.toThrow('not in WGS84');
  });

  it.each([1, 3])('reads LAS 1.%i the same as LAS 1.2', async (minorVersion) => {
    const file = buildLas({ minorVersion, noData: 30, rgb: [65280, 128, 0] });
    const original = file.slice(0);
    serve(file);
    const fromUrl = await new PointCloudLoader().load(LAS_URL);
    const fromBuffer = await new PointCloudLoader().load(file);
    const expected = await new PointCloudLoader().load(buildLas({ noData: 30, rgb: [65280, 128, 0] }));

    expect(expected.extraAttributes!.Height[1]).toBe(10);
    expect(fromUrl).toEqual(expected);
    expect(fromBuffer).toEqual(expected);
    expect(file).toEqual(original);
    expect(load).not.toHaveBeenCalled();
  });

  it('reads the whole LAS 1.0 classification byte as the class', async () => {
    const data = await new PointCloudLoader().load(buildLas({ minorVersion: 0, classification: 34 }));
    const flagged = await new PointCloudLoader().load(buildLas({ minorVersion: 1, classification: 34 }));

    expect(data.classifications[0]).toBe(34);
    expect(data.extraAttributes).not.toHaveProperty('Synthetic');
    expect(Array.from(data.extraAttributes!.Height)).toEqual(HEIGHTS);
    // LAS 1.1 and later: class 2 with the synthetic flag
    expect(flagged.classifications[0]).toBe(2);
    expect(flagged.extraAttributes!.Synthetic[0]).toBe(1);
    expect(load).not.toHaveBeenCalled();
  });

  it('keeps a LAS 1.0 attribute that is named like a classification flag', async () => {
    const data = await new PointCloudLoader().load(buildLas({ minorVersion: 0, attribute: 'Overlap' }));

    expect(data.extraAttributes!.Overlap[1]).toBe(10);
    expect(data.extraAttributes).not.toHaveProperty('Synthetic');
  });

  it('reads attributes stored after wave packets, with waveform data after the points', async () => {
    serve(buildLas({ minorVersion: 3, waveform: true, trailingBytes: 7 }));
    const data = await new PointCloudLoader().load(LAS_URL);

    expect(Array.from(data.extraAttributes!.Height)).toEqual(HEIGHTS);
    expect(Object.keys(data.extraAttributes!)).not.toContain('');
    expect(load).not.toHaveBeenCalled();
  });

  it('falls back to loaders.gl for compressed wave packets', async () => {
    const file = buildLas({ minorVersion: 3, waveform: true });
    new Uint8Array(file)[104] |= 0x80; // LASzip marker
    serve(file);
    vi.mocked(load).mockResolvedValue({
      attributes: { POSITION: { value: new Float32Array([10, 20, 0]) } },
    } as never);

    const data = await new PointCloudLoader().load(LAS_URL);
    expect(load).toHaveBeenCalledOnce();
    expect(data.pointCount).toBe(1);
  });
});
