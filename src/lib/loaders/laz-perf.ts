import { createLazPerf, type LazPerf } from 'laz-perf';
import lazPerfWasmUrl from 'laz-perf/lib/web/laz-perf.wasm?url';

// One laz-perf instance shared by every loader.
let lazPerfInstance: Promise<LazPerf> | null = null;

/**
 * The laz-perf wasm URL resolved against the page, for decode workers: a worker started from
 * a blob URL can't resolve a relative URL itself.
 */
export function resolvedLazPerfWasmUrl(): string {
  return new URL(lazPerfWasmUrl, document.baseURI).href;
}

/**
 * Returns the shared laz-perf instance used for decompression.
 *
 * The wasm file comes from the installed laz-perf package, so it always
 * matches the bundled JS glue and loads without a CDN request.
 */
export function getLazPerf(): Promise<LazPerf> {
  if (lazPerfInstance) return lazPerfInstance;
  const instance = createLazPerf({
    locateFile: (path: string) => (path.endsWith('.wasm') ? lazPerfWasmUrl : path),
  }).catch((error: unknown) => {
    lazPerfInstance = null;
    throw error;
  });
  lazPerfInstance = instance;
  return instance;
}
