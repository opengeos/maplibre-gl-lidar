import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeLazPoints, type DecodeRequest, type PointBuffers } from '../src/lib/loaders/lazDecode';
import { decodeLazWithLoadersGL } from '../src/lib/loaders/lazDecodeLoadersGL';
import { decodeLaz } from '../src/lib/loaders/lazDecodePool';

const loadersGLResult = { decodedOn: 'loaders.gl' } as unknown as PointBuffers;

vi.mock('../src/lib/loaders/lazDecode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/loaders/lazDecode')>()),
  decodeLazPoints: vi.fn(),
}));
vi.mock('../src/lib/loaders/laz-perf', () => ({ getLazPerf: vi.fn(async () => ({})) }));
vi.mock('../src/lib/loaders/lazDecodeLoadersGL', () => ({ decodeLazWithLoadersGL: vi.fn() }));

/** The start of a LAS file's header, up to and including its version. */
function lasBytes(major: number, minor: number): Uint8Array {
  const bytes = new Uint8Array(26);
  bytes[24] = major;
  bytes[25] = minor;
  return bytes;
}

const request = { source: { kind: 'file', bytes: lasBytes(1, 4) } } as unknown as DecodeRequest;
const chunkRequest = {
  source: { kind: 'chunk', bytes: new Uint8Array(4) },
} as unknown as DecodeRequest;

beforeEach(() => {
  vi.mocked(decodeLazPoints).mockReset();
  vi.mocked(decodeLazWithLoadersGL).mockReset().mockResolvedValue(loadersGLResult);
});

describe('decodeLaz', () => {
  it('falls back to loaders.gl for a file that fails to decode', async () => {
    vi.mocked(decodeLazPoints).mockRejectedValueOnce(new Error('out of bounds'));

    await expect(decodeLaz(request)).resolves.toBe(loadersGLResult);
  });

  it('reports the first error when loaders.gl fails too', async () => {
    vi.mocked(decodeLazPoints).mockRejectedValueOnce(new Error('out of bounds'));
    vi.mocked(decodeLazWithLoadersGL).mockRejectedValueOnce(new Error('unreadable'));

    await expect(decodeLaz(request)).rejects.toThrow('out of bounds');
  });

  it("doesn't try loaders.gl for a COPC chunk", async () => {
    vi.mocked(decodeLazPoints).mockRejectedValueOnce(new Error('corrupt'));

    await expect(decodeLaz(chunkRequest)).rejects.toThrow('corrupt');
    expect(decodeLazWithLoadersGL).not.toHaveBeenCalled();
  });

  it("decodes files copc.js can't read with loaders.gl", async () => {
    const unreadable = {
      source: { kind: 'file', bytes: lasBytes(1, 5) },
    } as unknown as DecodeRequest;

    await expect(decodeLaz(unreadable)).resolves.toBe(loadersGLResult);
    expect(decodeLazPoints).not.toHaveBeenCalled();
  });
});
