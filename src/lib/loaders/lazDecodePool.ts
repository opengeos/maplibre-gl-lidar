import { canDecodeWithCopc } from './las-compat';
import { decodeLazPoints, type DecodeRequest, type PointBuffers } from './lazDecode';
import { decodeLazWithLoadersGL } from './lazDecodeLoadersGL';
import { getLazPerf } from './laz-perf';

/**
 * Decodes LAZ point data with copc.js and laz-perf, using loaders.gl for whole files that
 * they can't read.
 *
 * @param request - What to decode
 * @returns The decoded points
 */
export async function decodeLaz(request: DecodeRequest): Promise<PointBuffers> {
  if (!isReadableByCopc(request)) return decodeLazWithLoadersGL(request);
  try {
    return await decodeLazPoints(request, await getLazPerf());
  } catch (error) {
    return decodeAfterLazPerfFailure(request, error);
  }
}

function isReadableByCopc({ source }: DecodeRequest): boolean {
  return source.kind === 'chunk' || canDecodeWithCopc(source.bytes);
}

/**
 * Decodes a whole file that laz-perf failed on with loaders.gl. Throws laz-perf's error if
 * that isn't possible.
 */
async function decodeAfterLazPerfFailure(
  request: DecodeRequest,
  lazPerfError: unknown
): Promise<PointBuffers> {
  if (request.source.kind === 'chunk') throw lazPerfError;
  return decodeLazWithLoadersGL(request).catch(() => {
    throw lazPerfError;
  });
}
