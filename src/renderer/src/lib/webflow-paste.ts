/**
 * Pasting a section copied in Webflow's Designer through Insert (#5385): read as engine/webflow-paste reads it, put
 * where Insert would put a new Stack now (inside a selected container, beside a selected element, or in a new section
 * on the page), and added as one change, selected, with an Undo and a note of what was left out.
 *
 * Its pictures come first (#5389): each image and background picture it names is downloaded with the checks any
 * picture from the web has (never from this computer or the local network, and no more bytes than Assets takes), and
 * imported into Assets as a picture the author adds is, so the section shows the project's own copies and the exported
 * site needs nothing from Webflow. A picture that can't be had is left out and counted; the rest of the section still
 * comes across.
 */
import type { InsertAt, Where } from '@shared/insert-at';
import { nodeBefore, placeRefusal, whereFor } from '@shared/insert-at';
import type { InsertSpec } from '@shared/insert-search';
import { MAX_URL_IMAGES, type ImportAssetsResult, type ProjectSnapshot } from '@shared/api';
import { newId } from '@shared/ids';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { LIVE_BATCH_MAX_OPERATIONS } from '@shared/live/capabilities';
import { placeWebflowImages, readWebflow, skippedText, webflowImages, webflowOps, type WebflowBlock } from '@engine/webflow-paste';
import { htmlImagesText, htmlSkippedText, libraryImages, readHtmlSnippet } from '@engine/html-paste';
import { api, getState, setState } from '../store';
import { afterEarly, insertMade, insertPlan, waitsForEarly } from './actions';
import { trackApply, type ApplyOutcome } from './pending';
import { assetArrived } from './import-review';

/** What a pasted section goes in as: a Stack, placed as Insert places one. */
const SPEC: InsertSpec = { primitive: 'stack' };

/** The name the change and its confirmation give a paste. */
export const WEBFLOW_NAME = 'Webflow section';
/** The name the change and its confirmation give a pasted HTML snippet (#5512). */
export const HTML_NAME = 'HTML snippet';

/** What a paste is of, for what it says: a Webflow copy's words, or an HTML snippet's. */
interface Source {
  name: string;
  /** Why nothing in it can be added, when everything it held was left out. */
  nothing: string;
  /** Why a collaborator in a live session can't paste all of it at once. */
  smaller: string;
}
const WEBFLOW: Source = {
  name: WEBFLOW_NAME,
  nothing: 'Nothing in the copied Webflow content can be added.',
  smaller: 'As a collaborator, you can paste a smaller part of a Webflow page at a time. Copy fewer elements in Webflow.'
};
const HTML: Source = {
  name: HTML_NAME,
  nothing: 'Nothing in the copied HTML can be added.',
  smaller: 'As a collaborator, you can paste a smaller part of a page’s HTML at a time. Copy fewer elements.'
};

/** Longer than the usual wait for a new record: a picture not here yet would be left out without a word. */
const ARRIVAL_MS = 15_000;

/** Where a paste would go now, said in words, or why it can't go anywhere from here. */
export function webflowPlace(
  snap: ProjectSnapshot | null = getState().snapshot
): { at: InsertAt; where: NonNullable<Where> } | { at: null; reason: string } {
  const { at } = insertPlan(SPEC, snap);
  const where = snap && at ? whereFor(snap.state, at, 'element') : null;
  if (!snap || !at || !where) return { at: null, reason: 'Open a page, or select where the section goes, to paste it.' };
  const refused = placeRefusal(snap.state, at, SPEC);
  return refused ? { at: null, reason: refused } : { at, where };
}

/**
 * Where a plan puts the section, as the author would say it: in which parent (and slot), after which node, or at its
 * end. A sibling added before that node, or the parent renamed, leaves it where it was.
 */
const destination = (snap: ProjectSnapshot, at: InsertAt) =>
  JSON.stringify([
    at.owner,
    at.parentId,
    at.slot ?? null,
    at.index === undefined ? { end: true } : nodeBefore(snap.state, at.owner, at.parentId, at.slot, at.index)
  ]);

/** What became of the pictures a paste names: the asset each address became, and why the first that didn't, didn't. */
interface Brought {
  assets: Map<string, string>;
  problem?: string;
}

/** Whether the project open as `opening` is still the one open, and not being left. */
const still = (opening: string) => getState().snapshot?.workspaceKey === opening && !getState().leaving;

/**
 * Bring the pictures at `urls` into Assets in the project open as `opening`, at most MAX_URL_IMAGES at a time: each
 * downloaded where the importer reads it (released once the import is done with it, or at once when `signal` calls
 * the paste off), then imported as a picture the author adds is, a photo browsers can't show or one too large made a
 * web-sized copy, as the import review would. Each arrives in this window's project before this resolves, so the
 * paste can show it. The import counts as a save in flight until it settles, so closing the project waits for it.
 */
async function bringImages(urls: string[], opening: string, signal: AbortSignal): Promise<Brought> {
  const out: Brought = { assets: new Map() };
  const fail = (why: string | undefined) => void (out.problem ??= why?.trim() || undefined);
  for (let i = 0; i < urls.length && !signal.aborted && still(opening); i += MAX_URL_IMAGES) {
    const batch = newId('download');
    // Releasing the batch calls its download off, and removes what it wrote once the import is done reading. Once.
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      void api.project.releasePastedImages(batch).catch(() => undefined);
    };
    signal.addEventListener('abort', release, { once: true });
    try {
      const got = await api.project.downloadImages(batch, urls.slice(i, i + MAX_URL_IMAGES)).catch((e: Error) => {
        fail(e.message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''));
        return undefined;
      });
      if (signal.aborted || !still(opening)) break;
      if (got === null) fail('Another import is still running. Paste again once it’s done.');
      if (!got) continue;
      const urlOf = new Map<string, string>();
      for (const g of got)
        if ('path' in g) urlOf.set(g.path, g.url);
        else fail(g.problem);
      if (!urlOf.size) continue;
      const review = await api.project.reviewImport([...urlOf.keys()], 'image').catch(() => null);
      if (signal.aborted || !still(opening)) break;
      if (!review) {
        fail('The images couldn’t be read.');
        continue;
      }
      const refused = review.rows.filter((r) => r.action === 'refuse');
      for (const r of refused) fail(r.reason);
      const paths = review.paths.filter((p) => !refused.some((r) => r.path === p));
      if (!paths.length) continue;
      // As the review would have it: a picture browsers can't show, or a large photo, comes in as a web-sized copy.
      const files = review.rows
        .filter((r) => (r.action === 'convert' || r.action === 'offer') && r.fingerprint)
        .map((r) => ({ path: r.path, fingerprint: r.fingerprint!, webCopy: true }));
      let landed!: (o: ApplyOutcome) => void;
      trackApply(new Promise<ApplyOutcome>((done) => (landed = done)));
      setState({ pendingSave: getState().pendingSave + 1 });
      let r: ImportAssetsResult = { ok: false, assetIds: [] };
      try {
        r = await api.project
          .importAssets(paths, 'image', { opening, files })
          .catch((e: Error) => ({ ok: false, assetIds: [], message: `The images couldn’t be added: ${e.message}` }));
      } finally {
        setState({ pendingSave: Math.max(0, getState().pendingSave - 1) });
        // A picture not added is said by the paste itself, beside what it added.
        landed({ ok: true });
      }
      if (r.message) fail(r.message);
      for (const f of r.files ?? []) {
        const url = urlOf.get(f.path);
        if (url) out.assets.set(url, f.assetId);
      }
      // The new records reach this window with the next snapshot: each is waited for, so the paste can show it.
      await Promise.all([...new Set(out.assets.values())].map((id) => assetArrived(id, opening, ARRIVAL_MS)));
    } finally {
      signal.removeEventListener('abort', release);
      release();
    }
  }
  return out;
}

/** What was left out of the pictures, in one sentence, with why the first was, or "" when none was. */
function missingText(missing: number, why?: string): string {
  if (!missing) return '';
  const lead =
    missing === 1
      ? 'An image couldn’t be added to Assets, so it was left out'
      : `${missing} images couldn’t be added to Assets, so they were left out`;
  if (!why) return `${lead}.`;
  // Its reason reads on from the colon: "This image is…" as "this image is…", a host name as it is.
  const reason = /^[A-Z][a-z]/.test(why) ? why[0].toLowerCase() + why.slice(1) : why;
  return `${lead}: ${reason.replace(/[.!]$/, '')}.`;
}

/**
 * Paste `text`, a Webflow Designer payload, where Insert puts things now, as one change, its pictures brought into
 * Assets first. Resolves to whether it was added, and if not, why, to say beside the paste target: none when the project
 * refused the change, which says why itself, or when `signal` called the paste off. `onImages` hears how many pictures
 * are being downloaded, before they are, and 0 once they are in Assets and the section itself is being added.
 */
export async function pasteWebflow(
  text: string,
  { signal = new AbortController().signal, onImages }: { signal?: AbortSignal; onImages?: (count: number) => void } = {}
): Promise<{ added: true } | { added: false; error?: string }> {
  const read = readWebflow(text);
  if (!read.ok) return { added: false, error: read.error };
  // Placed by the selection: a new element selected before its save landed is waited for, so this goes where it is.
  if (waitsForEarly() && !(await afterEarly())) return { added: false };
  const first = getState().snapshot;
  const early = webflowPlace(first);
  if (!early.at) return { added: false, error: early.reason };
  if (!first || signal.aborted) return { added: false };
  const opening = first.workspaceKey;
  const urls = webflowImages(read.blocks);
  // A collaborator in a live session has no Assets of this computer's to add pictures to: the rest comes across.
  const remote = isRemoteOpening(opening);
  let brought: Brought = { assets: new Map() };
  if (urls.length && !remote) {
    onImages?.(urls.length);
    brought = await bringImages(urls, opening, signal);
  }
  if (signal.aborted || !still(opening)) return { added: false };
  // The pictures are in Assets: what is left is the section's own change, which nothing calls off once it is sent.
  if (urls.length && !remote) onImages?.(0);
  const why = remote ? 'a collaborator in a live session can’t add images to Assets' : brought.problem;
  // Planned on the project as it is now, with its new pictures, and only where the author was shown it would go. The
  // project may move on before it lands (the pictures' own copies arrive as a change of their own): it is planned
  // again on the project's own copy, up to twice. All of it counts as a save in flight, between its tries too, so
  // saving or leaving the project waits for it.
  const shown = destination(first, early.at);
  let landed!: (o: ApplyOutcome) => void;
  trackApply(new Promise<ApplyOutcome>((done) => (landed = done)));
  setState({ pendingSave: getState().pendingSave + 1 });
  try {
    return await addSection(read.blocks, skippedText(read.skipped), WEBFLOW, brought.assets, why, { opening, shown, remote, signal });
  } finally {
    setState({ pendingSave: Math.max(0, getState().pendingSave - 1) });
    // A section not added says so beside the paste target, or the project's refusal says why.
    landed({ ok: true });
  }
}

/**
 * Paste `text`, an HTML snippet (#5512), where Insert puts things now, as one change: its elements as engine/html-paste
 * reads them, what was removed or left out said beside its Undo. Nothing is downloaded: its images come in empty.
 * Resolves as pasteWebflow does.
 */
export async function pasteHtml(
  text: string,
  { signal = new AbortController().signal }: { signal?: AbortSignal } = {}
): Promise<{ added: true } | { added: false; error?: string }> {
  const read = readHtmlSnippet(text);
  if (!read.ok) return { added: false, error: read.error };
  if (waitsForEarly() && !(await afterEarly())) return { added: false };
  const first = getState().snapshot;
  const early = webflowPlace(first);
  if (!early.at) return { added: false, error: early.reason };
  if (!first || signal.aborted) return { added: false };
  const opening = first.workspaceKey;
  // An image of the project's own library (copied from this site's pages) shows its picture; any other comes in empty.
  const lost = new Set((first.missingAssets ?? []).filter((m) => m.original).map((m) => m.assetId));
  const own = libraryImages(read.blocks, first.state, lost);
  const note = [htmlSkippedText(read.skipped), htmlImagesText(own.empty)].filter(Boolean).join(' ');
  let landed!: (o: ApplyOutcome) => void;
  trackApply(new Promise<ApplyOutcome>((done) => (landed = done)));
  setState({ pendingSave: getState().pendingSave + 1 });
  try {
    return await addSection(own.blocks, note, HTML, new Map(), undefined, {
      opening,
      shown: destination(first, early.at),
      remote: isRemoteOpening(opening),
      signal
    });
  } finally {
    setState({ pendingSave: Math.max(0, getState().pendingSave - 1) });
    landed({ ok: true });
  }
}

/** The tries of a paste's own change (pasteWebflow's, pasteHtml's): see there. */
async function addSection(
  blocks: WebflowBlock[],
  said: string,
  source: Source,
  brought: Map<string, string>,
  why: string | undefined,
  { opening, shown, remote, signal }: { opening: string; shown: string; remote: boolean; signal: AbortSignal }
): Promise<{ added: true } | { added: false; error?: string }> {
  let snap: ProjectSnapshot | null = getState().snapshot;
  for (let tries = 0; ; tries++) {
    if (signal.aborted || !snap || snap.workspaceKey !== opening || !still(opening)) return { added: false };
    const place = webflowPlace(snap);
    if (!place.at) return { added: false, error: place.reason };
    if (destination(snap, place.at) !== shown)
      return { added: false, error: 'Where the section would go has changed. Check where it goes now, then paste it again.' };
    const assets = snap.state.assets.assets;
    const lost = new Set((snap.missingAssets ?? []).filter((m) => m.original).map((m) => m.assetId));
    const placed = placeWebflowImages(blocks, (url) => {
      const id = brought.get(url);
      return id && Object.hasOwn(assets, id) && assets[id].kind === 'image' && !lost.has(id) ? id : undefined;
    });
    if (!placed.blocks.length) return { added: false, error: missingText(placed.missing, why) || source.nothing };
    const root = newId('n');
    const ops = webflowOps(snap.state, place.at, placed.blocks, root);
    // A collaborator's change in a live session carries at most so many operations.
    if (remote && ops.length > LIVE_BATCH_MAX_OPERATIONS) return { added: false, error: source.smaller };
    const note = [said, missingText(placed.missing, why)].filter(Boolean).join(' ');
    let stale = false;
    const added = await insertMade(ops, root, root, source.name, 'element', place.at, snap, {
      note,
      studio: true,
      ...(tries < 2 ? { onStale: () => (stale = true) } : {})
    });
    if (added) return { added: true };
    if (!stale) return { added: false };
    snap = await api.project.snapshot().catch(() => null);
    if (!snap && !signal.aborted && still(opening))
      return { added: false, error: 'The section wasn’t added: the project couldn’t be checked again. Paste it again.' };
  }
}
