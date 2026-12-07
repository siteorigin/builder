/** The import reader's utility process, started for each read (see client.ts) and each archive's pictures (picture-client.ts). */
import { utilityProcess } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSourceReader } from './client';
import { createArchivePictures } from './picture-client';
import { perf } from '../perf';

/** Only what a process needs to start and find its temporary folder: none of the app's own settings or keys. */
function readerEnv(): Record<string, string> {
  const env: Record<string, string> = { SITEORIGIN_IMPORT_READER: '1' };
  for (const k of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k]!;
  return env;
}

const spawnReader = () =>
  utilityProcess.fork(join(dirname(fileURLToPath(import.meta.url)), 'posts-import-worker.js'), [], {
    serviceName: 'SiteOrigin import reader',
    env: readerEnv()
  });

/** With marks on, each read the reader answers is marked with what it cost there (scripts/perf/README.md, `postsImport`). */
export const postReader = createSourceReader(
  spawnReader,
  perf.on ? { onStats: (s) => perf.mark('posts.reader', { ms: s.ms, peakRss: s.peakRss }) } : {}
);

/** An archive's pictures, opened and read in the import reader when the author clicks Import (#4283). */
export const archivePictures = createArchivePictures(spawnReader);

/** End every read in progress, and every archive's pictures being read (the project closed, or the app is quitting). */
export const stopPostReads = () => {
  postReader.stop();
  archivePictures.stop();
};
