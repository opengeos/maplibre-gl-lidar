import { load } from '@loaders.gl/core';
import { LAZRsLoader } from '@loaders.gl/las';
import { type DecodeRequest, type PointBuffers, viewToPointBuffers } from './lazDecode';

type TypedArray = ArrayLike<number>;

/**
 * Decodes a whole LAZ file with loaders.gl, for files copc.js can't read. Runs on the
 * main thread only, keeping loaders.gl out of the worker bundle. loaders.gl reads no extra
 * dimensions.
 *
 * @param request - What to decode
 * @returns The decoded points
 */
export async function decodeLazWithLoadersGL(request: DecodeRequest): Promise<PointBuffers> {
  const { bytes } = request.source;
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
  const data = await load(buffer, LAZRsLoader, {
    // fp64 keeps projected coordinates precise until the coordinate origin is subtracted.
    // By default, 16-bit colors lose their high byte.
    las: { shape: 'mesh', fp64: true, colorDepth: 'auto' },
    worker: false,
  });
  const attributes = data.attributes as Record<string, { value: TypedArray } | undefined>;
  const positions = attributes.POSITION?.value;
  if (!positions) {
    throw new Error('No position data in LAZ file');
  }
  const intensities = attributes.intensity?.value;
  const classifications = attributes.classification?.value;
  // Already scaled to 8 bits
  const colors = attributes.COLOR_0?.value;

  const getters: Record<string, (i: number) => number> = {
    X: (i) => positions[i * 3],
    Y: (i) => positions[i * 3 + 1],
    Z: (i) => positions[i * 3 + 2],
    Intensity: intensities ? (i) => intensities[i] : () => 0,
    Classification: classifications ? (i) => classifications[i] : () => 0,
  };
  if (colors) {
    getters.Red = (i) => colors[i * 4];
    getters.Green = (i) => colors[i * 4 + 1];
    getters.Blue = (i) => colors[i * 4 + 2];
  }

  return viewToPointBuffers(
    {
      pointCount: positions.length / 3,
      dimensions: getters,
      getter: (name) => getters[name],
    },
    request
  );
}
