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
const POINT_LENGTH = 22; // Format 0 plus one uint16 extra attribute
const HEIGHTS = Array.from({ length: 20 }, (_, i) => i * 10);

/** Builds an uncompressed LAS file with one uint16 Extra Bytes attribute, "Height". */
function buildLas({ minorVersion = 2 } = {}): ArrayBuffer {
  const dataOffset = HEADER_LENGTH + VLR_LENGTH;
  const buffer = new ArrayBuffer(dataOffset + HEIGHTS.length * POINT_LENGTH);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) =>
    new Uint8Array(buffer).set(new TextEncoder().encode(value), offset);

  text(0, 'LASF');
  view.setUint8(24, 1);
  view.setUint8(25, minorVersion);
  view.setUint16(94, HEADER_LENGTH, true);
  view.setUint32(96, dataOffset, true);
  view.setUint32(100, 1, true);
  view.setUint16(105, POINT_LENGTH, true);
  view.setUint32(107, HEIGHTS.length, true);
  for (let axis = 0; axis < 3; axis++) view.setFloat64(131 + axis * 8, 0.01, true);
  [10, 10, 20, 20, 0, 0].forEach((v, i) => view.setFloat64(179 + i * 8, v, true));

  text(HEADER_LENGTH + 2, 'LASF_Spec');
  view.setUint16(HEADER_LENGTH + 18, 4, true);
  view.setUint16(HEADER_LENGTH + 20, 192, true);
  view.setUint8(HEADER_LENGTH + 54 + 2, 3); // uint16
  text(HEADER_LENGTH + 54 + 4, 'Height');

  HEIGHTS.forEach((height, i) => {
    const offset = dataOffset + i * POINT_LENGTH;
    view.setInt32(offset, 1000, true);
    view.setInt32(offset + 4, 2000, true);
    view.setUint16(offset + 20, height, true);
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

  it('falls back to loaders.gl for unsupported LAS versions', async () => {
    serve(buildLas({ minorVersion: 3 }));
    vi.mocked(load).mockResolvedValue({
      attributes: { POSITION: { value: new Float32Array([10, 20, 0]) } },
    } as never);

    const data = await new PointCloudLoader().load(LAS_URL);
    expect(load).toHaveBeenCalledOnce();
    expect(data.pointCount).toBe(1);
  });
});
