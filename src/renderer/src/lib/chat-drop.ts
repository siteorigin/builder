/**
 * Image files dropped on the AI Chat composer (#679), and downloadable documents (#1924): imported into Assets by the
 * verified importer (with the import review first, for a HEIC or large photo), then attached to the unsent message of
 * the conversation they were dropped on, as the chips one chosen from Assets gets. The AI is told only each one's name
 * (and a document's format) and asset ID, as for anything attached, never the file.
 */
import { api, getState, setState, toast } from '../store';
import { assetArrived, reviewImport } from './import-review';
import { attachImages, droppedImagesNote, isDroppedDocument, isDroppedFont } from './chatDrafts';
import { plural } from './storage';

export { isFileDrag, pastedImageFiles } from './chatDrafts';

/**
 * Each drop still being imported, and the conversation whose unsent message it is for: that message's, wherever it
 * moves, and none once the message is discarded.
 */
const pending = new Set<{ to: string | null }>();

/**
 * A conversation's unsent message moved to another conversation (`to`), or was discarded (null: the conversation
 * deleted, history cleared, or the draft replaced by a request put back): the images still being added for it follow
 * it, or go to no message. `from` null means every conversation's.
 */
export function retargetDrops(from: string | null, to: string | null): void {
  for (const d of pending) if (from === null || d.to === from) d.to = to;
}

/** Whether files dropped or chosen for the unsent message of `conversationId` are still being added to it. */
export function draftPending(conversationId: string): boolean {
  for (const d of pending) if (d.to === conversationId) return true;
  return false;
}

/**
 * Run `fn` for the unsent message of `conversationId`, which `target` names wherever it moves meanwhile, and null once
 * it is discarded (see retargetDrops): text files being read for it (#1925) follow it as dropped images do.
 */
export async function forDraft<T>(conversationId: string, fn: (target: () => string | null) => Promise<T>): Promise<T> {
  const drop = { to: conversationId as string | null };
  pending.add(drop);
  try {
    return await fn(() => drop.to);
  } finally {
    pending.delete(drop);
  }
}

/**
 * Import the dropped files as images and attach what arrives to the unsent message of `conversationId`, or of the
 * conversation it has moved to since (see retargetDrops). Nothing is attached when the project was closed or opened
 * again meanwhile, or the message was discarded. Returns the asset IDs attached, and where.
 */
export async function importIntoChat(paths: string[], conversationId: string): Promise<{ ids: string[]; to: string | null }> {
  const drop = { to: conversationId as string | null };
  pending.add(drop);
  try {
    const ids = await attachDropped(paths, () => drop.to);
    return { ids, to: drop.to };
  } finally {
    pending.delete(drop);
  }
}

/**
 * Images pasted into the composer (#1410), attached as dropped ones are. A copied file is imported from where it is;
 * a picture with no file of its own (a screenshot) is written where the importer reads it first, and removed once the
 * import is done. Nothing is imported when the project was closed or opened again while the pictures were read.
 */
export async function importPastedIntoChat(files: File[], conversationId: string): Promise<{ ids: string[]; to: string | null }> {
  const drop = { to: conversationId as string | null };
  pending.add(drop);
  const opening = getState().snapshot?.workspaceKey;
  const here = () => !!opening && getState().snapshot?.workspaceKey === opening;
  let batch: string | null = null;
  try {
    const found = files.map((f) => api.pathForFile(f) || null);
    const pathless = files.filter((_, i) => !found[i]);
    let staged: string[] = [];
    if (pathless.length) {
      const pictures = await Promise.all(pathless.map(async (f) => ({ type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) })));
      if (!here()) return { ids: [], to: drop.to };
      const r = await api.project.stagePastedImages(pictures).catch((e: Error) => ({ ok: false as const, message: `The pasted image couldn’t be added: ${e.message}` }));
      if (!r.ok) {
        if (here()) toast(r.message, 'error');
        return { ids: [], to: drop.to };
      }
      batch = r.batch;
      staged = r.paths;
    }
    if (!here()) return { ids: [], to: drop.to };
    // In the order pasted: each copied file where it is, each picture where it was written.
    let next = 0;
    const paths = found.map((p) => p ?? staged[next++]).filter((p): p is string => !!p);
    // A paste is a picture: only images are imported from one.
    const ids = await attachDropped(paths, () => drop.to, false);
    return { ids, to: drop.to };
  } catch (e) {
    toast(`The pasted image couldn’t be added: ${e instanceof Error ? e.message : String(e)}`, 'error');
    return { ids: [], to: drop.to };
  } finally {
    pending.delete(drop);
    if (batch) void api.project.releasePastedImages(batch).catch(() => undefined);
  }
}

/** One kind of dropped file imported through the verified importer, after its review: null when nothing was imported. */
async function importDropped(paths: string[], kind: 'image' | 'document' | 'font'): Promise<{ opening: string; assetIds: string[]; message?: string; note?: string } | null> {
  const what = kind === 'image' ? 'images' : kind === 'font' ? 'fonts' : 'documents';
  const plan = await reviewImport(paths, kind).catch((e: Error) => (toast(`The ${what} couldn’t be added: ${e.message}`, 'error'), null));
  if (!plan) return null;
  const r: { ok: boolean; assetIds: string[]; message?: string; note?: string } = await api.project.importAssets(plan.paths, kind, plan.choices).catch((e: Error) => ({ ok: false, assetIds: [] as string[], message: `The ${what} couldn’t be added: ${e.message}` }));
  return { opening: plan.choices.opening, assetIds: r.assetIds, message: r.message, note: r.note };
}

async function attachDropped(paths: string[], target: () => string | null, takesDocuments = true): Promise<string[]> {
  if (!paths.length) return [];
  // Downloadable documents (a PDF, a spreadsheet) are imported as documents (#1924) and web fonts as fonts (#2021);
  // everything else as images, which says why a file that is none of them can't be added.
  const documents = takesDocuments ? paths.filter(isDroppedDocument) : [];
  const fonts = takesDocuments ? paths.filter(isDroppedFont) : [];
  const pictures = paths.filter((p) => !documents.includes(p) && !fonts.includes(p));
  const started = getState().snapshot?.workspaceKey;
  const results = [];
  for (const [kind, list] of [['image', pictures], ['document', documents], ['font', fonts]] as const) {
    if (!list.length) continue;
    // Another project opened while the first kind was imported: the rest of the drop was for this one, never that one.
    if (!started || getState().snapshot?.workspaceKey !== started) return [];
    const r = await importDropped(list, kind);
    if (r) results.push(r);
  }
  if (!results.length) return [];
  const { opening } = results[0];
  const here = () => getState().snapshot?.workspaceKey === opening;
  if (!here() || results.some((r) => r.opening !== opening)) return [];
  const message = results.flatMap((r) => (r.message ? [r.message] : [])).join(' ');
  const note = results.flatMap((r) => (r.note ? [r.note] : [])).join(' ');
  const assetIds = results.flatMap((r) => r.assetIds);
  const noun = fonts.length && !documents.length && !pictures.length ? 'font' : documents.length || fonts.length ? 'file' : 'image';
  if (!assetIds.length) {
    if (message || note) toast([note, message].filter(Boolean).join(' '), message ? 'error' : 'info');
    return [];
  }
  // Only images, documents and fonts were imported, so every ID returned is one. The new records reach this window with the
  // next snapshot, which the chips wait for to name them; one that has not arrived by then is looked for in the project
  // itself, and one it does not have either is never attached (the message would be refused for it).
  const arrived = await Promise.all(assetIds.map((id) => assetArrived(id, opening)));
  let ids = assetIds;
  if (arrived.includes(false)) {
    const snap = await api.project.snapshot().catch(() => null);
    const listed = snap?.workspaceKey === opening ? snap.state.assets.assets : {};
    ids = assetIds.filter((id, i) => arrived[i] || Object.hasOwn(listed, id));
  }
  if (!here()) return [];
  const lost = assetIds.length - ids.length;
  const conversationId = target();
  if (!conversationId) {
    toast(`${plural(ids.length, `${noun} is`, `${noun}s are`)} in Assets, but the message ${ids.length === 1 ? 'it was' : 'they were'} for has gone.`, 'info');
    return [];
  }
  const done = attachImages(getState().chatImages, conversationId, ids);
  if (done.images !== getState().chatImages) setState({ chatImages: done.images });
  const said = [droppedImagesNote({ added: done.added.length, already: done.already, full: done.full }, noun), lost ? `${plural(lost, noun, `${noun}s`)} could not be attached: add ${lost === 1 ? 'it' : 'them'} from Assets.` : '', note, message].filter(Boolean).join(' ');
  if (said) toast(said, message && !done.added.length ? 'error' : 'info');
  return done.added;
}
