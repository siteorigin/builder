/**
 * Copies of text typed but not saved yet, kept outside the editor (#3838; see shared/draft-copies). Each Inspector field
 * and code editor with a place that lasts (a `keep` or `recover` key, a file, a component) says what it holds that the
 * project does not have yet, and whenever that changes the whole set for the open project goes to the main process
 * within a second or so of the last keystroke, and at most COPY_MOST_MS into steady typing. An editor that stops then
 * (a crash, the app killed) loses at most that last moment: the editor that opens the project next reads the set back.
 *
 * Read back, a copy waits for its field: one that still holds what typing began from, at the revision it began at,
 * takes it back in place, still not saved; one that has changed since leaves it for the author to look at, never
 * applied. Either way it stays kept until it is saved or discarded. A copy is dropped only by what settles it (a save,
 * Escape, Discard, the project left without it), never by a field going: an editor that fails unmounts every field.
 *
 * Plain module state with no DOM or store import, so the rules are tested on their own; lib/draft-recovery.ts wires it.
 */
import type { DraftCopy } from '@shared/draft-copies';

/** How long typing pauses before what it holds is sent, and the longest steady typing waits. */
export const COPY_IDLE_MS = 400;
export const COPY_MOST_MS = 1500;
/** How long leaving waits for a project's set to be read back before it goes on without it. */
const READ_WAIT_MS = 3000;

/** Where a copy read back stands: waiting for its field, back in it (not saved yet), or its field changed since. */
export type CopyState = 'waiting' | 'back' | 'changed';

export interface CopyCard {
  key: string;
  label: string;
  text: string;
  state: CopyState;
}

/** What a field or editor says it holds, for the opening it was typed in. */
export interface CopyText {
  label: string;
  text: string;
  base: string;
  revision: number;
}

type Writer = (opening: string, token: string, seq: number, copies: DraftCopy[]) => Promise<unknown>;

/** What this page's fields and editors hold now, by key. */
const live = new Map<string, DraftCopy>();
/** Copies read back that no field holds yet, or whose field changed since. */
const recovered = new Map<string, { copy: DraftCopy; state: 'waiting' | 'changed' }>();
/** Live copies that came back from a reading, until they are saved or discarded; and how to discard each. */
const back = new Map<string, () => void>();
/** How often each key was kept or taken back: a drop asked for once changes land is skipped if it was kept again since. */
const gens = new Map<string, number>();
const bump = (key: string) => gens.set(key, (gens.get(key) ?? 0) + 1);
/** What leaving the project without its copies set aside, for a leave that is called off to bring back. */
let stash: {
  live: Map<string, DraftCopy>;
  recovered: Map<string, { copy: DraftCopy; state: 'waiting' | 'changed' }>;
  back: Map<string, () => void>;
} | null = null;
/** Resolves once the opening's set has been read back (or the opening went). */
let ready: Promise<void> = Promise.resolve();
let markReady = () => {};
const listeners = new Set<() => void>();
let writer: Writer | null = null;
/** The opening whose copies these are; `token` once its set has been read back (writes wait for that). */
let current: { opening: string; token: string | null } | null = null;
let seq = 0;
/** The editor failed: nothing more is written from this page, so its fields going takes nothing with them. */
let frozen = false;
/** Leaving the project was agreed and its copies are gone: nothing is kept again unless the leave is called off. */
let parked = false;
let idle: ReturnType<typeof setTimeout> | undefined;
let most: ReturnType<typeof setTimeout> | undefined;
let cards: CopyCard[] = [];

/** A free key beside `key` for a copy kept to look at (`key~`, `key~~`, …). */
const aside = (key: string) => {
  let k = `${key}~`;
  while (live.has(k) || recovered.has(k) || stash?.recovered.has(k) || stash?.live.has(k)) k += '~';
  return k;
};

const clearAll = () => {
  live.clear();
  recovered.clear();
  back.clear();
  stash = null;
};

const stopTimers = () => {
  clearTimeout(idle);
  clearTimeout(most);
  idle = most = undefined;
};

function changed() {
  cards = [
    ...[...recovered.entries()].map(([key, r]) => ({ key, label: r.copy.label, text: r.copy.text, state: r.state })),
    ...[...back.keys()].flatMap((key) =>
      live.has(key) ? [{ key, label: live.get(key)!.label, text: live.get(key)!.text, state: 'back' as const }] : []
    )
  ];
  listeners.forEach((f) => f());
}

function schedule() {
  if (frozen || parked || !current?.token) return;
  clearTimeout(idle);
  idle = setTimeout(() => void flushDraftCopies(), COPY_IDLE_MS);
  most ??= setTimeout(() => void flushDraftCopies(), COPY_MOST_MS);
}

/** The whole set kept for the opening now: what the page holds, and what was read back and is still waiting. */
export function draftCopiesNow(): DraftCopy[] {
  const out = new Map<string, DraftCopy>();
  for (const [key, r] of recovered) out.set(key, r.copy);
  for (const [key, c] of live) out.set(key, c);
  return [...out.values()];
}

/** Send the set now. Resolves once the main process has it (or it was not sent: nothing read back yet, or refused). */
export async function flushDraftCopies(): Promise<void> {
  stopTimers();
  if (frozen || !writer || !current?.token) return;
  const { opening, token } = current;
  try {
    await writer(opening, token, ++seq, parked ? [] : draftCopiesNow());
  } catch {
    // Not kept this time; the next change sends the whole set again.
  }
}

export function setDraftCopyWriter(w: Writer | null): void {
  writer = w;
}

/** A project is opening in this page: what was held for another goes, and writes wait until its set is read back. */
export function beginDraftCopies(opening: string): void {
  if (current?.opening === opening) return;
  stopTimers();
  current = { opening, token: null };
  seq = 0;
  parked = false;
  // An editor that failed and was closed from its failure screen, then opened a project again in this page: its fields
  // are new, and keep copies again. What the failed one held stayed on disk for that project.
  frozen = false;
  markReady();
  ready = new Promise((r) => (markReady = r));
  clearAll();
  changed();
}

/**
 * The set kept for `opening`, read back, with the token its writes carry. A copy for a field typed in while it was being
 * read is kept beside the new text, to look at (`~` on its key), never replaced by it. What was typed meanwhile goes out
 * at once with it.
 */
export function attachDraftCopies(opening: string, token: string, copies: DraftCopy[]): void {
  if (current?.opening !== opening || current.token) return;
  current.token = token;
  markReady();
  // Read back while the project is being left without its copies: set aside with them, for a leave called off.
  const into = parked && stash ? stash.recovered : recovered;
  for (const c of copies) {
    const taken = live.has(c.key) || recovered.has(c.key) || into.has(c.key) || !!stash?.live.has(c.key);
    const key = taken ? aside(c.key) : c.key;
    // One set aside before (`key~`) was kept to look at, and still is.
    into.set(key, { copy: { ...c, key }, state: key === c.key && !c.key.endsWith('~') ? 'waiting' : 'changed' });
  }
  changed();
  // What was typed meanwhile goes out with it; or, the project being left without its copies, the empty set.
  if (live.size || parked) void flushDraftCopies();
}

/** The opening's set will not be read back (a project open read-only keeps none): leaving it waits for nothing. */
export function noDraftCopies(opening: string): void {
  if (current?.opening === opening && !current.token) markReady();
}

/** The project closed: nothing is held for it any more (whatever needed keeping was kept or settled first). */
export function detachDraftCopies(): void {
  stopTimers();
  current = null;
  parked = false;
  markReady();
  clearAll();
  changed();
}

/** The editor failed (RenderFailure): from now on this page writes nothing, so what it kept stays for the reload. */
export function freezeDraftCopies(): void {
  frozen = true;
  stopTimers();
}

/** Record what a field or editor holds that the project does not have yet, for `opening`. */
export function keepDraftCopy(opening: string | undefined, key: string, c: CopyText): void {
  if (frozen || parked || !current || opening !== current.opening) return;
  bump(key);
  // Typed over a copy read back that was not taken up (its field changed since, or the editor held other changes): that
  // copy is set aside beside the new text, still to look at, never replaced by it.
  const r = live.has(key) ? undefined : recovered.get(key);
  if (r) {
    recovered.delete(key);
    // The same text again (a dialog opened again on the form it kept): it is this copy, live once more.
    if (r.copy.text !== c.text) {
      const k = aside(key);
      recovered.set(k, { copy: { ...r.copy, key: k }, state: 'changed' });
    }
    changed();
  }
  const prev = live.get(key);
  if (prev && prev.text === c.text && prev.base === c.base && prev.revision === c.revision && prev.label === c.label) return;
  live.set(key, { key, label: c.label, text: c.text, base: c.base, revision: c.revision, at: Date.now() });
  if (back.has(key)) changed();
  schedule();
}

/** The field or editor holds nothing unsaved any more (saved, put back, discarded, or gone with its text offered). */
export function dropDraftCopy(key: string): void {
  if (frozen || !live.delete(key)) return;
  if (back.delete(key)) changed();
  schedule();
}

/**
 * Drop `key`'s copy once `landed` resolves (every change on its way into the project then has landed), unless it was kept
 * again meanwhile: a save still queued behind another, or still crossing to the main process, keeps its copy until then.
 */
export function dropDraftCopyLater(key: string, landed: Promise<unknown>): void {
  if (frozen || !live.has(key)) return;
  const g = gens.get(key) ?? 0;
  void landed.then(() => {
    if ((gens.get(key) ?? 0) === g) dropDraftCopy(key);
  });
}

/** Text a field that has gone still holds the project has not taken (refused as the field went, or after): it waits for
 *  the field's next showing, unless that showing already holds text of its own there. */
export function orphanDraftCopy(opening: string, key: string, c: CopyText): void {
  if (frozen || parked || !current || opening !== current.opening || (live.has(key) && live.get(key)!.text !== c.text)) return;
  bump(key);
  live.delete(key); // The field's own copy, still to go once its save landed: this one, waiting now.
  // One read back there, not taken up, stays to look at beside it.
  const r = recovered.get(key);
  if (r && r.copy.text !== c.text) {
    const k = aside(key);
    recovered.set(k, { copy: { ...r.copy, key: k }, state: 'changed' });
  }
  recovered.set(key, { copy: { key, label: c.label, text: c.text, base: c.base, revision: c.revision, at: Date.now() }, state: 'waiting' });
  changed();
  schedule();
}

/** The copy the page holds for `key` now, if any. */
export const liveDraftCopy = (key: string): DraftCopy | undefined => live.get(key);

/** A copy read back for `key` that no field holds yet. */
export function recoveredDraftCopy(key: string): { copy: DraftCopy; state: 'waiting' | 'changed' } | undefined {
  return recovered.get(key);
}

/** A field takes its copy back in place: it is the field's from now on (it keeps it live), and `discard` puts the field
 *  back to what is saved, for the copy's notice to call. */
export function takeDraftCopy(key: string, discard: () => void): DraftCopy | undefined {
  const r = recovered.get(key);
  if (!r) return undefined;
  recovered.delete(key);
  bump(key);
  live.set(key, r.copy);
  back.set(key, discard);
  changed();
  return r.copy;
}

/** The editor that took a copy back closed keeping its text for its next opening: the copy stays, its own again then,
 *  and nothing is left to call on the editor that went. */
export function releaseDraftCopy(key: string): void {
  if (back.delete(key)) changed();
}

/** The field that took a copy back goes before it was saved or typed in: the copy waits for it again. */
export function returnDraftCopy(key: string): void {
  if (frozen) return;
  const c = live.get(key);
  live.delete(key);
  back.delete(key);
  if (c) recovered.set(key, { copy: c, state: 'waiting' });
  changed();
  schedule();
}

/** The copy's field has changed since it was typed: it stays, to look at and copy, and is never put back in place. */
export function reviewDraftCopy(key: string): void {
  if (frozen) return;
  const c = live.get(key) ?? recovered.get(key)?.copy;
  live.delete(key);
  back.delete(key);
  if (c) recovered.set(key, { copy: c, state: 'changed' });
  changed();
  schedule();
}

/** A copy read back is settled: its field already holds that text, or the author discarded it. One back in its field is
 *  discarded there, which drops it. */
export function settleDraftCopy(key: string): void {
  if (frozen) return;
  const discard = back.get(key);
  if (discard) return discard();
  if (!recovered.delete(key)) return;
  changed();
  schedule();
}

/** Every copy for the opening goes, durably, before the project is left without them; nothing is kept again unless
 *  the leave is called off (resumeDraftCopies), which brings them back. A set not read back yet is waited for (a moment),
 *  so the copies on disk go too. */
export async function discardDraftCopies(): Promise<void> {
  if (frozen || !current) return;
  const at = current;
  if (!parked) stash = { live: new Map(live), recovered: new Map(recovered), back: new Map(back) };
  parked = true;
  live.clear();
  recovered.clear();
  back.clear();
  changed();
  if (!at.token) await Promise.race([ready, new Promise((r) => setTimeout(r, READ_WAIT_MS))]);
  if (current === at) await flushDraftCopies();
}

/** Leaving with nothing unsaved was agreed: what the page still holds (code no field counts as unsaved, a dialog's form
 *  kept for its next opening) is written as it is now, before the project goes; copies of saved text went as their
 *  saves landed. */
export async function writeDraftCopiesNow(): Promise<void> {
  if (frozen || !current) return;
  const at = current;
  if (!at.token) await Promise.race([ready, new Promise((r) => setTimeout(r, READ_WAIT_MS))]);
  if (current === at) await flushDraftCopies();
}

/** Leaving without the copies was agreed, but the project never went (a switch that stopped short): what was discarded
 *  stays discarded, and what is typed from now on is kept again. */
export function unparkDraftCopies(): void {
  if (!parked) return;
  parked = false;
  stash = null;
}

/** Leaving was called off after all (the project could not be closed): the copies it set aside come back, and fields
 *  keep copies again as they change. */
export function resumeDraftCopies(): void {
  if (!parked) return;
  parked = false;
  const s = stash;
  stash = null;
  if (!s) return;
  for (const [k, v] of s.live) if (!live.has(k)) live.set(k, v);
  for (const [k, v] of s.recovered) if (!recovered.has(k) && !live.has(k)) recovered.set(k, v);
  for (const [k, v] of s.back) if (live.has(k) && !back.has(k)) back.set(k, v);
  changed();
  schedule();
}

/** The copies read back that are not saved yet, for their notices. */
export const draftCopyCards = (): CopyCard[] => cards;
/** How many copies read back still wait for their field or for the author (not ones back in place). */
export const waitingDraftCopies = () => recovered.size;

export function onDraftCopiesChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Test helper: forget everything. */
export function resetDraftCopiesForTests(): void {
  stopTimers();
  clearAll();
  gens.clear();
  markReady();
  ready = Promise.resolve();
  listeners.clear();
  writer = null;
  current = null;
  seq = 0;
  frozen = false;
  parked = false;
  cards = [];
}
