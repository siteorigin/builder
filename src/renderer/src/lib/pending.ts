/**
 * Edits on their way into the project: text typed but not committed yet (drafts) and changes still being
 * applied. Settling them is what an explicit save does, and what every way of leaving a project does first
 * (Close Project, switching projects, closing the window, quitting), so nothing typed is dropped on the way
 * out. A settle commits drafts the way leaving their field does, waits for every change to land, and
 * reports what could not be saved, so the author can keep editing or leave without it.
 *
 * Plain module state with no DOM or store import, so the rules are tested on their own; lib/leave.ts wires
 * it to the page.
 */

export interface ApplyOutcome {
  ok: boolean;
  message?: string;
}

/** Inline text editing on the canvas whose text differs from what it began as (one draft for every such edit). An edit
 *  open with nothing typed yet is no draft, so the toolbar keeps saying Saved (#3768); a settle still hands it back
 *  (see setCanvasCommit). */
export const CANVAS_DRAFT = 'canvas-text';
/** A titled Add page form: leaving it never creates a page, so it is still waiting when a settle ends. */
export const PAGE_ADD_DRAFT = 'page-add';
/** Unsaved code in a code editor dialog: only its own Save keeps it. */
export const CODE_DRAFT = 'code-editor';
/** Unsaved source in Site settings, which can stay open alongside the code workspace. */
export const ENDPOINT_CODE_DRAFT = 'endpoint-code';
/** Typed edits that could not be saved as they were made (the AI was working, or the field changed somewhere
 *  else meanwhile), kept until the author applies or discards them. */
export const HELD_DRAFT = 'held-edits';
/** Text typed before the editor stopped, read back and not saved or discarded yet (lib/draft-copies.ts). */
export const RECOVERED_DRAFT = 'recovered-copies';

/** What a draft still open after a settle means, by key; any other is a field still being typed in. */
const LEFT_OPEN: Record<string, string> = {
  [CANVAS_DRAFT]: 'The text you are editing on the page has not been saved.',
  [PAGE_ADD_DRAFT]: 'The page you started adding has not been created yet.',
  [CODE_DRAFT]: 'Your code changes have not been saved.',
  [ENDPOINT_CODE_DRAFT]: 'Your API endpoint changes have not been saved.',
  [HELD_DRAFT]: 'An edit you made has not been saved yet.',
  [RECOVERED_DRAFT]: 'Text you typed earlier has not been saved yet.'
};

/** Something that can take focus back: the field whose text was refused, or (once the field has gone) its place. */
export interface Refocusable {
  /** Shows it (its panel opened, or its place, when it is out of sight) and focuses it. */
  focus: () => void;
  /** Whether it can still be gone back to: the field is in the page (in a panel that is closed, too), or its place is. */
  readonly isConnected: boolean;
  /** Whether the field is inside `root` (the element of a list about to be replaced). */
  inside?: (root: object) => boolean;
  /** The draft keeping the field's text, which leads to the field shown now (see refusedTarget). */
  readonly draftKey?: string;
}

interface Active {
  /** Leaving the project: see isLeaving. */
  leaving: boolean;
  problems: string[];
  /** Drafts whose problem is already explained (a field that refused its text), so it is not said twice. */
  explained: Set<string>;
  /** The first field that refused its text, for Keep editing to return to. */
  refused: Refocusable | null;
}

const drafts = new Set<string>();
/** Fields keeping text they refused after the author left them (a public URL without https://), by draft key:
 *  what a later settle says about each, and where Keep editing returns. */
const retained = new Map<string, { message: string; field: Refocusable | null }>();
/** What a draft still open after a settle means, said by the field that holds it (text too long to save). */
const notes = new Map<string, string>();
const draftListeners = new Set<() => void>();
const inflight = new Set<Promise<ApplyOutcome>>();
const active: Active[] = [];
let deferred: Array<() => void> = [];
let canvasCommit: (() => void) | null = null;
let canvasOpen: (() => boolean) | null = null;

/** Mark or clear an uncommitted edit. Returns whether anything changed. `note` says why it is still open, for a
 *  settle to report when the field is not on screen to say so itself; marking it again without one keeps it, and
 *  `null` clears it (the reason is gone, the draft still open). A draft being typed that is then refused (too long to
 *  save) stays open and changes only by its note. */
export function setDraft(key: string, on: boolean, note?: string | null): boolean {
  const before = notes.get(key);
  if (!on || note === null) notes.delete(key);
  else if (note) notes.set(key, note);
  if (on === drafts.has(key)) {
    if (notes.get(key) === before) return false;
    draftListeners.forEach((f) => f());
    return true;
  }
  if (on) drafts.add(key);
  else drafts.delete(key);
  draftListeners.forEach((f) => f());
  if (on) editBegun();
  return true;
}

export const draftCount = () => drafts.size;
/** Open drafts whose field refused its text and said why (too long to save), rather than ones still being typed. */
export const refusedDraftCount = () => [...notes.keys()].filter((k) => drafts.has(k)).length;
/** What the first such draft says about why it is still open (its field's words, or the post writer's note). */
export const refusedDraftNote = (): string | undefined => [...notes].find(([k]) => drafts.has(k))?.[1];
export const hasDraft = (key: string) => drafts.has(key);
/** What an open draft that only its own Save, Add or Discard settles has to say (LEFT_OPEN), which stops whatever waits for
 *  edits to settle. Text open on the canvas is none: settling commits it. */
export const unfinishedDraftNote = (): string | undefined =>
  Object.entries(LEFT_OPEN).find(([key]) => key !== CANVAS_DRAFT && drafts.has(key))?.[1];
export function onDraftsChange(fn: () => void): () => void {
  draftListeners.add(fn);
  return () => void draftListeners.delete(fn);
}

/** Told as the author starts a change: one followed on its way (trackApply), or text typed into a field (a draft). */
const editListeners = new Set<() => void>();
const editBegun = () => editListeners.forEach((f) => f());
/** Hear of every change the author starts from now on (see editListeners). Undo and Redo of the project are none. */
export function onEditBegun(fn: () => void): () => void {
  editListeners.add(fn);
  return () => void editListeners.delete(fn);
}

/** Follow a change until it lands: a settle running meanwhile waits for it and hears if it failed, even one
 *  started before the settle (by leaving a field just before choosing Close Project). `begun` false: no change the
 *  author starts now (onEditBegun), but an Undo or Redo of the project, or presses of them waiting. */
export function trackApply(p: Promise<ApplyOutcome>, begun = true): void {
  inflight.add(p);
  if (begun) editBegun();
  void p
    .catch((e: unknown): ApplyOutcome => ({ ok: false, message: e instanceof Error ? e.message : undefined }))
    .then((o) => {
      inflight.delete(p);
      if (!o.ok) report(o.message || 'A change could not be saved.');
    });
}

export const savesInFlight = () => inflight.size;

/**
 * The first field inside `root` that keeps text it refused (see retainRefused), and why: a change that would take
 * that field away (replacing the list it is in) waits for the author to correct or discard it. Null when none does.
 */
export function refusedWithin(root: object): { message: string; field: Refocusable } | null {
  for (const [key, kept] of retained)
    if (drafts.has(key) && kept.field?.isConnected && kept.field.inside?.(root)) return { message: kept.message, field: kept.field };
  return null;
}
/** Resolves once every change on its way into the project now has landed or failed. */
export const appliesLanded = (): Promise<unknown> => Promise.allSettled([...inflight]);

/** How long a change planned on the project waits for changes already on their way when it was asked for (a suggested
 *  alt text committed as the author clicked away from it). A change that takes longer (a large import) is not waited
 *  for: the change is planned again if it lands first. */
export const EARLIER_MS = 1500;

/** Resolves when `p` settles, or after `ms`, whichever comes first. */
export function within(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void p.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
export const isSettling = () => active.length > 0;
/** A settle for leaving the project is running: text the project refuses meanwhile stays in its field, for the author
 *  to keep editing or leave without, rather than the saved value coming back. */
export const isLeaving = () => active.some((a) => a.leaving);
/** The project has gone: a leave still settling for it (the app stopped waiting for this page) no longer counts as one,
 *  so text refused in the next project is put back as usual. */
export function leavingEnded(): void {
  for (const a of active) a.leaving = false;
}

/** Something typed was refused before it reached the project (a page with no title, text too long to send).
 *  Counted only while a settle is running; otherwise the field explains it as it always has. `draftKey` is
 *  the refusing field's draft, which stays open and is not reported again as merely unsaved; `field` is
 *  where Keep editing returns. */
export function reportRefused(message: string, draftKey?: string, field?: Refocusable): void {
  report(message);
  for (const s of active) {
    if (draftKey) s.explained.add(draftKey);
    if (field && !s.refused) s.refused = field;
  }
}

/** A field keeps text it refused as an unsaved draft, with its reason beside it, after the author has left it: a
 *  settle started later says so and returns there. `field` is where to go back to: the field, or once it has gone, its
 *  place. Null once the text is corrected, saved or discarded. Those following the drafts (the toolbar) hear of a change
 *  to what is said or to whether there is somewhere to go back to. */
export function retainRefused(draftKey: string, message: string | null, field?: Refocusable): void {
  const before = retained.get(draftKey);
  if (message) retained.set(draftKey, { message, field: field ?? null });
  else retained.delete(draftKey);
  const after = retained.get(draftKey);
  if (before?.message !== after?.message || !before?.field !== !after?.field) draftListeners.forEach((f) => f());
}

/**
 * Text a field refused and keeps (see retainRefused), not saved yet: the first that can be gone back to (its field, in a
 * panel that is closed too, or its place once the field has gone), else the first with nowhere to go (`field` null). What
 * the toolbar's Not saved and an export it stopped lead to. Null when no field keeps any.
 */
export function heldRefusal(): { message: string; field: Refocusable | null } | null {
  let first: { message: string; field: Refocusable | null } | null = null;
  for (const [key, kept] of retained) {
    if (!drafts.has(key)) continue;
    if (kept.field?.isConnected) return { message: kept.message, field: kept.field };
    first ??= { message: kept.message, field: null };
  }
  return first;
}

/** Where the text a draft keeps after its field refused it is gone back to now, if anywhere: a field that went while it
 *  was being shown hands over to its place this way. */
export function retainedField(draftKey: string): Refocusable | null {
  const kept = retained.get(draftKey);
  return drafts.has(draftKey) && kept?.field?.isConnected ? kept.field : null;
}

/** Whether `target` can still be gone back to: one with a draft while that draft keeps the text refused (its field, or
 *  its place once the field has gone), else while it is in the page. */
const reachable = (target: Refocusable): boolean => (target.draftKey !== undefined ? !!retainedField(target.draftKey) : target.isConnected);

/**
 * Where text a field refused is gone back to now. `target`, found when it was refused, is followed through its draft:
 * to the field shown now, or its place once the field has gone, while the draft keeps the text refused. When that
 * draft no longer does (corrected, saved or put back) or `target` is gone, it is the first refusal a field still
 * keeps (see heldRefusal). Null when none can be gone back to.
 */
export function refusedTarget(target?: Refocusable | null): Refocusable | null {
  const own = target?.draftKey !== undefined ? retainedField(target.draftKey) : target?.isConnected ? target : null;
  return own ?? heldRefusal()?.field ?? null;
}

function report(message: string) {
  for (const s of active) if (!s.problems.includes(message)) s.problems.push(message);
}

/** Run `fn` once no settle is running (at once when none is). A field puts back the saved value this way, so
 *  what was typed stays on screen while the author decides, and Keep editing returns to it intact. */
export function afterSettle(fn: () => void): void {
  if (active.length) deferred.push(fn);
  else fn();
}

/**
 * Run `fn` once no settle is running and every change on its way into the project now has landed or failed. A field
 * left with a change still being saved puts the saved value back this way: what was typed stays on screen until the
 * project holds it (a save can take a while: a slow disk, a preview still taking the save before it), rather than the
 * value from before the change showing in the meantime.
 */
export function afterLanding(fn: () => void): void {
  afterSettle(() => {
    if (!inflight.size) return fn();
    void appliesLanded().then(() => afterSettle(fn));
  });
}

/** Editors that hold typed text without a focused field to blur (the Posts writer): settling asks each to save it. */
const flushers = new Set<() => unknown>();

/**
 * Register how an editor saves what it holds, for every settle (Save, leaving the project) to run and wait for: a
 * blur alone misses text it could not save before (the AI was working, the file changed) once focus has moved on.
 * Returns the unregister.
 */
export function registerFlush(fn: () => unknown): () => void {
  flushers.add(fn);
  return () => void flushers.delete(fn);
}

/** Text typed into a control that the project does not have yet, named as History names an edit to it. */
export interface UnsentText {
  /** What the text was for: "Edit Heading in Split hero on Home", "Note on Home", "AI request". */
  label: string;
  text: string;
  /** The field it belongs to, when it has one: the same field read from two places (on screen and kept) counts once. */
  key?: string;
  /** It was on its way to the project when it was read: the project may have it already. */
  uncertain?: boolean;
}

/** Whether two readings are the same text: the same words, for the same field (or with no field to tell by, the same
 *  edit). Another version of one field's text (a held edit, and newer words typed since) is kept as well. */
export const sameUnsent = (a: UnsentText, b: UnsentText) => a.text === b.text && (a.key && b.key ? a.key === b.key : a.label === b.label);

/** The words the author typed for the edit being handed over right now (see sendTyped); null for any other edit. */
let typedNow: string | null = null;

/**
 * Hand an edit over with the words the author typed for it: whoever receives it (the remote shell, #1462) reads them
 * with typedBeingSent while it is being handed over, and only then. An edit with none (a toggle, a drag) is not text.
 */
export function sendTyped<T>(text: string | null | undefined, send: () => T): T {
  const was = typedNow;
  typedNow = text ?? null;
  try {
    return send();
  } finally {
    typedNow = was;
  }
}
export const typedBeingSent = () => typedNow;

/** Controls holding typed text, each with how it reads that text (null: none unsent). */
const unsentReaders = new Set<() => UnsentText | null>();

/**
 * Register how a control reads the text it holds that the project does not have yet. A project taken away without a
 * settle (a live session the host ended, or a guest's access running out) reads it as it goes, to offer it back to
 * copy: reading commits nothing and sends nothing. Returns the unregister.
 */
export function registerUnsent(read: () => UnsentText | null): () => void {
  unsentReaders.add(read);
  return () => void unsentReaders.delete(read);
}

/** What every control holds unsent now, once each (see sameUnsent). */
export function readUnsent(): UnsentText[] {
  const out: UnsentText[] = [];
  for (const read of unsentReaders) {
    const found = read();
    if (found && found.text.trim() && !out.some((o) => sameUnsent(o, found))) out.push(found);
  }
  return out;
}

/** How the canvas asks its preview to commit an inline text edit (set while the canvas is shown), and whether one is
 *  open, changed or not: a settle hands back an open edit even before the page has said anything was typed in it. */
export function setCanvasCommit(fn: (() => void) | null, open?: () => boolean): void {
  canvasCommit = fn;
  canvasOpen = fn ? (open ?? null) : null;
}
/** An inline edit on the canvas the preview has not handed back yet: typed in, or only open. */
const canvasEditing = () => drafts.has(CANVAS_DRAFT) || !!canvasOpen?.();

export interface SettleDeps {
  /** Commit what the focused control holds, as leaving it does. */
  blur: () => void;
  /** This settle is for leaving the project (see isLeaving). */
  leaving?: boolean;
  /** Stop new input, once the preview has handed back its inline edit (holding input earlier would take focus
   *  from a link being typed there, which drops it). */
  hold?: () => void;
  /** Resolve after `ms`. */
  wait: (ms: number) => Promise<void>;
  /** How long the canvas may take to hand back an inline edit. */
  canvasTimeoutMs?: number;
  /** How long to wait for changes to land; by default as long as it takes, since one that is slow to land
   *  is still being saved (the app asks whether to keep waiting when the editor stops answering). */
  saveTimeoutMs?: number;
  /** Also waited for, as changes on their way are, while it says so: a move to another conversation waits for pictures
   *  and files on their way into the library (assetWritesUnderWay). */
  writing?: () => boolean;
  /** Run once every tracked change has landed, and waited for: an explicit save also waits here for the
   *  project's other queued writes (the AI's edits, a restore) to reach the disk. It resolves to whether they did. */
  barrier?: () => Promise<boolean>;
  /** How long to wait for the barrier: a write held up for longer (an export copying to a slow drive) goes on, but
   *  the settle ends without confirming it. */
  barrierTimeoutMs?: number;
}

export interface Settled {
  /** What could not be saved, in plain words; empty when everything typed is in the project. */
  problems: string[];
  /** The field that refused its text, if one did and can still be gone back to (in a panel that is closed, or its place
   *  once it has gone): Keep editing returns there. */
  refused: Refocusable | null;
  /** End the settle once the author has decided: fields put back what is saved, except one being edited again. */
  finish: () => void;
}

const POLL_MS = 20;

async function until(cond: () => boolean, ms: number, wait: SettleDeps['wait']): Promise<boolean> {
  for (let waited = 0; !cond(); waited += POLL_MS) {
    if (waited >= ms) return false;
    await wait(POLL_MS);
  }
  return true;
}

/** Commit every draft and wait for every change to land, collecting what could not be saved. */
const STILL_SAVING = 'A change is still being saved.';

/** Pictures and files on their way into a project's library, or an image there being changed, by opening (#5403). */
const assetWrites = new Map<string, number>();
/** Follow `p`, a picture or file on its way into the library of opening `opening` (or one being changed there), until
 *  it ends. */
export function trackAssetWrite(opening: string, p: Promise<unknown>): void {
  assetWrites.set(opening, (assetWrites.get(opening) ?? 0) + 1);
  const done = () => {
    const left = (assetWrites.get(opening) ?? 1) - 1;
    if (left) assetWrites.set(opening, left);
    else assetWrites.delete(opening);
  };
  p.then(done, done);
}
/** Whether a picture or file is on its way into the library of opening `opening` (trackAssetWrite). */
export const assetWritesUnderWay = (opening: string): boolean => assetWrites.has(opening);
export async function settle(deps: SettleDeps): Promise<Settled> {
  // A settle already running (Save just before Close) may have heard of a refusal this one must answer too.
  const s: Active = {
    leaving: !!deps.leaving,
    problems: [...new Set(active.flatMap((a) => a.problems))],
    explained: new Set(active.flatMap((a) => [...a.explained])),
    refused: active.find((a) => a.refused)?.refused ?? null
  };
  active.push(s);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    active.splice(active.indexOf(s), 1);
    if (active.length) return;
    const run = deferred;
    deferred = [];
    run.forEach((f) => f());
  };
  const barrier = deps.barrier;
  let unconfirmed: string | null = null;
  // A change still being saved once `saveTimeoutMs` has passed: this settle's alone, as the barrier's answer is, said
  // where it was found among what was heard of.
  let late = -1;
  try {
    // The preview hands back an inline edit by message; a field commits as it loses focus.
    if (canvasEditing()) canvasCommit?.();
    deps.blur();
    if (flushers.size) {
      const flushed = Promise.allSettled([...flushers].map((f) => Promise.resolve().then(f)));
      if (deps.saveTimeoutMs === undefined) await flushed;
      else {
        // Waited for only as long as changes are (a move to another conversation): an editor whose save never ends is
        // still saving.
        let done = false;
        await within(
          flushed.then(() => void (done = true)),
          deps.saveTimeoutMs
        );
        if (!done) late = s.problems.length;
      }
    }
    // A turn for what the blur started (a commit, an empty form closing) before anything is counted.
    await deps.wait(0);
    await until(() => !canvasEditing(), deps.canvasTimeoutMs ?? 3000, deps.wait);
    deps.hold?.();
    if (!(await until(() => inflight.size === 0 && !deps.writing?.(), deps.saveTimeoutMs ?? Infinity, deps.wait)))
      late = late < 0 ? s.problems.length : late;
    else if (barrier) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), deps.barrierTimeoutMs ?? 10000)));
      const saved = await Promise.race([
        Promise.resolve()
          .then(barrier)
          .catch(() => false),
        late
      ]);
      clearTimeout(timer);
      unconfirmed = saved === null ? STILL_SAVING : saved ? null : 'A change could not be confirmed as saved.';
    }
    await deps.wait(0);
    // Whatever is still open was not saved: a titled Add page form, unsaved code, an edit the preview kept, or
    // (a backstop) a field typed in meanwhile.
    // An edit the preview never handed back, though it read as unchanged when last heard of, may hold typing on its way.
    if (canvasOpen?.() && !drafts.has(CANVAS_DRAFT) && !s.explained.has(CANVAS_DRAFT)) report(LEFT_OPEN[CANVAS_DRAFT]);
    for (const key of drafts) {
      if (s.explained.has(key)) continue;
      const kept = retained.get(key);
      if (kept && !s.refused && kept.field?.isConnected) s.refused = kept.field;
      report(kept?.message ?? LEFT_OPEN[key] ?? notes.get(key) ?? 'A change you were typing has not been saved.');
    }
    // The barrier's answer, and a wait given up, are this settle's alone, kept out of what an overlapping one (a Close)
    // copies.
    const problems = [...s.problems];
    if (late >= 0 && !problems.includes(STILL_SAVING)) problems.splice(late, 0, STILL_SAVING);
    if (unconfirmed && !problems.includes(unconfirmed)) problems.push(unconfirmed);
    return { problems, refused: s.refused && reachable(s.refused) ? s.refused : null, finish };
  } catch (e) {
    finish();
    throw e;
  }
}

/**
 * Start `start` only once everything typed has been committed and every change on its way into the project has landed
 * (`settled`, as an explicit save does), so what it reads holds what is on screen: an export started while a canvas edit
 * or a field is still open includes it. When something could not be saved, `start` never runs and the reasons come back,
 * with the field that refused its text to go back to (see Settled), if there is one.
 */
export async function afterEditsSettle<T>(
  settled: () => Promise<Settled>,
  start: () => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false; problems: string[]; refused: Refocusable | null }> {
  const { problems, refused, finish } = await settled();
  finish();
  if (problems.length) return { ok: false, problems, refused };
  return { ok: true, value: await start() };
}

/** Test helper: forget every draft, change and settle. */
export function resetPendingForTests(): void {
  drafts.clear();
  retained.clear();
  notes.clear();
  inflight.clear();
  active.length = 0;
  deferred = [];
  canvasCommit = null;
  canvasOpen = null;
  flushers.clear();
  // Those following the drafts (the store) hear that none is left.
  draftListeners.forEach((f) => f());
}
