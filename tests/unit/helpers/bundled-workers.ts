import type { Rolldown } from 'vite';

/**
 * The editor's workers (its project worker, #4277) in a browser test that bundles renderer code into one IIFE script
 * served as `/app.js`. Vite builds each worker as a file of its own and finds it from the script's `import.meta.url`,
 * which an IIFE has none of: `workerUrlBase` gives it the script's address (spread into the build's `define`), and
 * `bundledWorkers` the workers' files by the path the page asks for them at, for the test's route to serve.
 */
export const workerUrlBase = (site: string): Record<string, string> => ({ 'import.meta.url': JSON.stringify(`${site}/app.js`) });

export function bundledWorkers(files: Array<Rolldown.OutputChunk | Rolldown.OutputAsset>): Record<string, string> {
  return Object.fromEntries(
    files.flatMap((o) => (o.type === 'asset' && o.fileName.endsWith('.js') ? [[`/${o.fileName}`, String(o.source)]] : []))
  );
}
