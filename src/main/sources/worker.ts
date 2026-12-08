/**
 * Sync worker (Electron utility process): reads an external source's records and fetches their pictures, so the
 * editor's main process never talks to someone else's server and never parses what it sends. Started for each sync
 * by client.ts, and ended as soon as it answers.
 */
import type { WorkerReply, WorkerRequest } from './protocol';
import { ADAPTERS } from './adapters';
import { safeFetch } from '../safe-fetch';
import { runDraftRequest } from './sanity-drafts';
import { checkHost, fetchSyncImage } from './fetch-image';
import { runSync } from './run';

const port = (
  process as unknown as {
    parentPort: { on: (e: 'message', cb: (ev: { data: WorkerRequest }) => void) => void; postMessage: (m: WorkerReply) => void };
  }
).parentPort;

port.on(
  'message',
  ({ data: m }) =>
    void (async () => {
      let reply: WorkerReply;
      try {
        // Editing a Sanity source's drafts (#4651) reads and fetches nothing a sync does: no records, no pictures.
        reply =
          m?.mode === 'draft'
            ? await runDraftRequest(m)
            : await runSync(m, { adapters: ADAPTERS, fetchImage: fetchSyncImage, checkHost, safeFetch });
      } catch {
        reply = { id: m?.id ?? 0, ok: false, code: 'failed' };
      }
      port.postMessage(reply);
    })()
);
