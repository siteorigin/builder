/**
 * Import reader (Electron utility process): reads a WordPress export, database dump or backup (Duplicator's, #3704, or
 * All-in-One WP Migration's, #3703), a folder of Markdown posts, or a plain static website's folder (#4562), for the
 * import, so the editor's main process never parses a file from elsewhere. Started for each read by client.ts. When the
 * author clicks Import, an archive's pictures are read here too, one at a time, for picture-client.ts (#4283).
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { throttledProgress, type ReadReply, type ReadRequest } from './client';
import type { PictureReply, PictureRequest } from './picture-client';
import { openPictures, type PictureReader } from './pictures';
import { readWordPress, type WordPressRead } from './wxr';
import { readWordPressDump } from './wordpress-dump';
import { readDuplicator } from './duplicator-read';
import { readWpressBackup } from './wpress-backup';
import { readMarkdownFolder } from './folder';
import { readStaticSite } from './static-site';
import { readWebPage } from './web-page';
import { BackupLocked, type NetworkRead, type ReportProgress, type SourcePost, type WordPressBackup } from './source';

const port = (
  process as unknown as {
    parentPort: {
      on: (e: 'message', cb: (ev: { data: ReadRequest | PictureRequest }) => void) => void;
      postMessage: (m: ReadReply | PictureReply) => void;
    };
  }
).parentPort;

port.on(
  'message',
  ({ data }) =>
    void (async () => {
      if ('open' in data || 'read' in data) return servePictures(data);
      const m = data;
      const start = performance.now();
      try {
        // Posts go as they are read, a batch at a time: the reader never holds them all, nor one copy of them all to send.
        const emit = (posts: SourcePost[]) => port.postMessage({ id: m.id, posts });
        // How far it has got, sent from inside the work itself (a parse included): a reader that stops, stops saying so,
        // and is ended (#3691).
        const progress = throttledProgress((p) => port.postMessage({ id: m.id, progress: p }));
        if (m.kind === 'web-page' && !m.page) throw new Error('The page could not be read.');
        const source =
          m.kind === 'web-page'
            ? await readWebPage(m.page!.html, m.page!.url, m.pages, progress, m.page!.styles)
            : m.kind === 'static-site'
              ? await readStaticSite(m.path, m.pages, progress, m.site)
              : m.kind !== 'wordpress'
                ? await readMarkdownFolder(m.path, m.pages, emit, progress, m.known)
                : m.backup
                  ? await readBackup(m, m.backup, emit, progress)
                  : m.dump
                    ? await readWordPressDump(
                        m.path,
                        m.pages,
                        emit,
                        m.known,
                        !!m.withPages,
                        m.postTypes,
                        progress,
                        m.keeping,
                        undefined,
                        m.dump === true ? undefined : m.dump
                      )
                    : await readWordPress(m.path, m.pages, emit, m.known, !!m.withPages, m.postTypes, progress, m.keeping, m.zip);
        // A network's backup or dump read for its sites (#3710, #4438): those, to choose one from.
        port.postMessage(
          'sites' in source
            ? { id: m.id, ok: true, sites: source.sites, ...(source.dump ? { dump: source.dump } : {}) }
            : { id: m.id, ok: true, source }
        );
        // Read once the answer is sent, so the copy sending it made is in the peak.
        if (m.stats)
          port.postMessage({ id: m.id, stats: { ms: performance.now() - start, peakRss: process.resourceUsage().maxRSS * 1024 } });
      } catch (e) {
        // A backup's password missing or wrong (#3709) is said as that alone.
        if (e instanceof BackupLocked)
          return port.postMessage({ id: m.id, ok: false, error: e.message, locked: e.wrong ? 'incorrect' : 'required' });
        port.postMessage({ id: m.id, ok: false, error: e instanceof Error ? e.message : 'The posts could not be read.' });
      }
    })()
);

/**
 * A backup of a whole WordPress site, read by its format's reader: only the very file Import looked at (`stamp`). A
 * network's is read for the site chosen (#3710), or with none chosen, for its sites.
 */
function readBackup(
  m: ReadRequest,
  backup: WordPressBackup,
  emit: (posts: SourcePost[]) => void,
  progress: ReportProgress
): Promise<WordPressRead | NetworkRead> {
  switch (backup.format) {
    case 'duplicator':
      return readDuplicator(
        m.path,
        m.pages,
        emit,
        m.known,
        !!m.withPages,
        m.postTypes,
        progress,
        m.keeping,
        backup.stamp,
        backup.site,
        m.password
      );
    case 'wpress':
      return readWpressBackup(
        m.path,
        m.pages,
        emit,
        m.known,
        !!m.withPages,
        m.postTypes,
        progress,
        m.keeping,
        backup.stamp,
        undefined,
        backup.site,
        m.password
      );
  }
}

/** The archive whose pictures this reader was asked to open (#4283), and the folder each picture read is written to. */
let pictures: { reader: PictureReader; staging: string } | null = null;

/**
 * Open an archive's pictures, or read one of them into the folder the main process made for it, as file `n` there:
 * only ever one at a time, so the main process reads it back and removes it before asking for the next.
 */
async function servePictures(m: PictureRequest): Promise<void> {
  try {
    if ('open' in m) {
      // One archive's pictures at a time: the reader started for them is ended with them, so an earlier one is let go.
      const earlier = pictures;
      pictures = null;
      await earlier?.reader.close().catch(() => undefined);
      pictures = { reader: await openPictures(m.open.origin, m.open.password), staging: m.open.staging };
      return port.postMessage({ id: m.id, ok: true });
    }
    const { path, stamp, maxBytes, n } = m.read;
    if (!pictures || !Number.isSafeInteger(n) || n < 1) throw new Error('The pictures are not open.');
    const { bytes, name } = await pictures.reader.read(path, stamp, maxBytes);
    // Its own file, made new: never one already there.
    await fs.writeFile(join(pictures.staging, String(n)), bytes, { flag: 'wx', mode: 0o600 });
    port.postMessage({ id: m.id, ok: true, name });
  } catch (e) {
    port.postMessage({ id: m.id, ok: false, error: e instanceof Error ? e.message : 'The picture could not be read.' });
  }
}
