/**
 * The editor's Copy and Paste of sections and elements, also between pages: the selected one, or the ones selected
 * together in Layers (lib/layer-set). The open project holds what was copied (ProjectSession.copy), so a paste never
 * depends on the original. A copy belongs to the opening of the project it was made in (#240): a duplicated project
 * shares its page and element IDs with the original, so nothing copied in one is ever looked up in another, and a
 * Paste there says why nothing was pasted.
 *
 * Copy component (#3467) copies a component itself, its design rather than one placement's content: a Paste then adds
 * a fresh placement of that same definition where Insert would put it, in the project it was copied in, also once it
 * has been closed and opened again. One of the project's own also pastes into any other project (#3475), from what the
 * app captured when it was copied, imported as a component package is: with what it places, its styles and pictures.
 * A theme's component pastes into any project using that theme as that project's version of it (#3480).
 * The app holds the latest Copy of either kind (main/app-clipboard.ts), so a copy of content replaces a copied
 * component and the other way round.
 */
import type { ComponentCopy, ProjectSnapshot, WebflowClipboard } from '@shared/api';
import type { ElementRef, ProjectState } from '@shared/types';
import { api, applyOps, commitOps, getState, setState, shownAt, toast, undoAction, type State } from '../store';
import { placedPanel } from './right-rail';
import {
  afterEarly,
  currentOwner,
  focusInLayers,
  focusSelectedRow,
  groupName,
  insertionPoint,
  lockedGroup,
  planLayers,
  removeCut,
  waitsForEarly,
  type InsertAt,
  type LayersPlan
} from './actions';
import { markArrival } from './arrival';
import { isRemoteShell, structureOffered } from './remote-session';
import { contentMode } from './content-mode';
import { activeWorkspace } from './workspace';
import { isVersionOf, originOf, themeCopyHere, themeCopyRefusal } from '@shared/component-lineage';
import { catalogueDefinition } from '@engine/install';
import { insertAt, insertOps, insertRole, insertSelection, placeRefusal, placementOf, specPlace } from '@shared/insert-at';
import { layerRef } from './layer-set';
import type { InsertSpec } from '@shared/insert-search';
import { refExists, refLabel, treeFor } from '@shared/model';
import { newId } from '@shared/ids';
import { findParent } from '@engine/tree';
import { WEBFLOW_TOO_LARGE, WEBFLOW_UNREAD } from '@engine/webflow-paste';
import { projectBlock } from './blocked';
import { pasteHtml, pasteWebflow } from './webflow-paste';
import { HTML_TOO_LARGE } from '@engine/html-paste';
import { plural } from './storage';

/** What Cmd+C last copied: a section or element on a page, or several side by side selected together in Layers.
 *  The open project holds the content itself, taken when it was copied, so editing or deleting the original
 *  afterwards does not change what is pasted. `opening` is the snapshot's workspaceKey of the project it was copied
 *  in, the only one it can be pasted in. `clipboardId` settles once the project has taken the copy, or to null when
 *  it could not; `previous` is the copy before it, which a paste falls back to while this one is failing (dropped
 *  once it succeeds). `primary` and `anchor`: which of several was the selection, and where its Shift range started,
 *  for the paste to select the copies the same way. */
type ElementCopied = {
  kind: 'element';
  dir: string;
  opening: string;
  label: string;
  section: boolean;
  count: number;
  primary: number;
  anchor: number;
  clipboardId: Promise<string | null>;
  stamp: Promise<string | null>;
  previous: Copied | null;
  refused?: boolean;
};
/** A component copied with Copy component (#3467): its definition, in the project named by `dir` and `projectId` (as the
 *  app's clipboard names it). `travels` while it can go into another project too (#3475, and a theme's into one using
 *  that theme, #3480): not one the app found can't travel when it took it. `copy` settles once the app holds it, or to null when it was refused. */
type ComponentCopied = {
  kind: 'component';
  dir: string;
  projectId: string;
  definitionId: string;
  label: string;
  travels: boolean;
  count: 1;
  copy: Promise<ComponentCopy | null>;
  stamp: Promise<string | null>;
  previous: Copied | null;
  refused?: boolean;
};
/** Either kind. `stamp`: the stamp of the Webflow copy on the system clipboard when it was copied (stampNow, #5387). */
type Copied = ElementCopied | ComponentCopied;
let copied: Copied | null = null;
/** The latest copy, once its project has closed or another has opened: kept only to say why a Paste there does
 *  nothing. Its project folder tells another project from the same one opened again. */
let left: { dir: string; label: string; count: number } | null = null;

/** The latest copy not refused: what a Paste would use (one still being taken counts). */
function latest(): Copied | null {
  let kept = copied;
  while (kept?.refused) kept = kept.previous;
  return kept;
}

/** What the menus are told of `kept`. */
function noteOf(kept: Copied | null): State['copyNote'] {
  if (!kept) return null;
  return kept.kind === 'element'
    ? { kind: 'element', opening: kept.opening, label: kept.label, count: kept.count }
    : {
        kind: 'component',
        dir: kept.dir,
        projectId: kept.projectId,
        definitionId: kept.definitionId,
        label: kept.label,
        count: 1,
        travels: kept.travels
      };
}

/** Tell the menus that offer Paste (and say what it pastes) whether there is something to paste now. */
function publish() {
  const next = noteOf(latest());
  const now = getState().copyNote;
  if (JSON.stringify(now) === JSON.stringify(next)) return;
  setState({ copyNote: next });
}

/** Whether the project `snap` shows is the one `copy` was copied in: the same folder, with the same projectId (see
 *  shared/api HeldCopy). */
const sameProject = (copy: { dir: string; projectId: string }, snap: ProjectSnapshot | null | undefined) =>
  !!snap && copy.dir === snap.dir && copy.projectId === snap.state.manifest?.projectId;

/** What a Paste would paste here, for a menu: the latest copy, made in the opening of the project open now (content),
 *  or a component: in this project, or one of its own project's in any other of this computer's (#3475). Null when
 *  there is none, or content was copied before the project was closed and opened again. */
export function copiedHere(s = getState()): State['copyNote'] {
  const note = s.copyNote;
  if (!note || !s.snapshot) return null;
  return (
    note.kind === 'element'
      ? note.opening === s.snapshot.workspaceKey
      : sameProject(note, s.snapshot) || (note.travels && !isRemoteShell(s))
  )
    ? note
    : null;
}

/**
 * The component Copy component holds, for the AI chat to offer to attach (#3476): when it was copied in the project
 * open now and is still one of its components. Content copied from a page is never offered.
 */
export function componentCopyHere(s = getState()): { definitionId: string; label: string } | null {
  const note = copiedHere(s);
  if (
    note?.kind !== 'component' ||
    !s.snapshot ||
    !sameProject(note, s.snapshot) ||
    !Object.hasOwn(s.snapshot.state.components, note.definitionId)
  )
    return null;
  return { definitionId: note.definitionId, label: note.label };
}

/**
 * The component the app's clipboard holds once its Copy has been taken (#3476), for a message to attach: null when
 * the latest Copy is not a component, was refused, or has been replaced by another Copy in the meantime.
 */
export async function confirmedComponentCopy(): Promise<{ definitionId: string; label: string } | null> {
  const kept = latest();
  if (kept?.kind !== 'component') return null;
  const copy = await kept.copy;
  if (!copy || latest() !== kept || !componentCopyHere()) return null;
  return { definitionId: copy.definitionId, label: copy.label };
}

/** Each project holds its own copies of content, so they are forgotten when the project closes; a Paste in the next
 *  one says why nothing was pasted, naming the latest copy not refused in front of the author (one still being taken
 *  counts). A copied component is the app's, and stays, with the components copied before it that the app may still
 *  hold to fall back to while it is being taken (#3475). */
export function forgetCopy() {
  const kept = latest();
  if (kept?.kind === 'component') {
    for (let c: Copied = kept; c.previous;) {
      if (c.previous.kind === 'element') c.previous = c.previous.previous;
      else c = c.previous;
    }
    copied = kept;
    return publish();
  }
  if (kept) left = { dir: kept.dir, label: kept.label, count: kept.count };
  copied = null;
  publish();
}

/** Content copied in another opening is never pasted, nor fallen back to, in `opening`. */
function leaveOtherOpenings(opening: string) {
  for (let c = copied; c; c = c.previous) if (c.kind === 'element' && c.opening !== opening) return forgetCopy();
}

/** Whether anything has been copied since the editor loaded: a copy the app held before then is taken up only if not. */
let copiedSinceLoad = false;

/** Take up the component the app holds, copied before the editor last loaded (#3467), unless something has been copied
 *  since. Content copied then was the project's, for an opening this editor never saw, and is not taken up. */
export function restoreHeldCopy() {
  void Promise.resolve()
    .then(() => api.app.heldCopy())
    .then(
      (held) => {
        if (held?.kind !== 'component' || copiedSinceLoad || copied) return;
        const { stamp, ...copy } = held;
        copied = {
          kind: 'component',
          dir: copy.dir,
          projectId: copy.projectId,
          definitionId: copy.definitionId,
          label: copy.label,
          travels: !copy.stays,
          count: 1,
          copy: Promise.resolve(copy),
          // What was on the system clipboard when it was copied, as the app took it then.
          stamp: Promise.resolve(stamp ?? null),
          previous: null
        };
        publish();
      },
      () => undefined
    );
}

/** The opening of the project shown now, or null while none is (or one is closing). */
const openingNow = () => getState().snapshot?.workspaceKey || null;

/**
 * The stamp of the Webflow copy on the system clipboard now (#5387), taken as a Copy is pressed: a Paste then tells a
 * section copied in Webflow's Designer after that Copy from one already there. Null for none; unread when the clipboard
 * couldn't be read.
 */
const stampNow = (): Promise<string | null> =>
  Promise.resolve()
    .then(() => api.edit.webflowStamp())
    .catch(() => WEBFLOW_UNREAD);

/** The Copies and Cuts asked for while the selection is a new element waiting for its save (actions' afterEarly), in
 *  the order asked: each copies once the project has the element (true), or not at all (false). A Paste asked for
 *  meanwhile waits for those before it, so it pastes their copy, and only while the author is still where they pressed. */
let deferred: Promise<boolean> | null = null;
function defer(run: () => unknown): true {
  const before = deferred ?? Promise.resolve(true);
  const wait = afterEarly();
  const d: Promise<boolean> = Promise.all([before, wait])
    .then(([, ok]) => {
      if (ok) run();
      return ok;
    })
    .catch(() => false)
    .finally(() => {
      if (deferred === d) deferred = null;
    });
  deferred = d;
  return true;
}

/** Copy the selected section or element (the whole section when a part of one is selected), or the sections or
 *  elements selected together in Layers; or what `plan` names (a menu's, made as it opened). False when nothing is
 *  selected to copy. */
export function copySelection(plan: LayersPlan | null = planLayers(), stamp?: Promise<string | null>): boolean {
  // A new element selected as the canvas shows it is copied once the project has it (actions' afterEarly), after the
  // Webflow copy on the clipboard as it is pressed.
  if (waitsForEarly()) {
    const pressed = stamp ?? stampNow();
    return defer(() => copySelection(undefined, pressed));
  }
  if (!plan) return false;
  const g = plan.group;
  if (g.owner.kind !== 'page') {
    toast(
      g.owner.kind === 'shell'
        ? 'The shared header and footer are shared by the pages that show them, so they aren’t copied.'
        : 'Copy sections from a page. Inside a component, use Duplicate.',
      'error'
    );
    return true;
  }
  // A menu's plan from a project that has since closed copies nothing, and leaves this project's copy as it was.
  if (plan.snap.workspaceKey && plan.snap.workspaceKey === openingNow()) takeCopy(plan, false, stamp);
  return true;
}

/** The Cuts on their way, by the layers each is for: its copy being taken, then its layers removed. A Paste waits for
 *  them (cutsSettled), so what was cut has gone first; a second Cut of the same layers meanwhile, while its copy is
 *  still the latest, is the same Cut. */
const cutting = new Map<string, { entry: ElementCopied; run: Promise<unknown> }>();

/** Once every Cut on its way has settled, those started while waiting included. */
async function cutsSettled(): Promise<void> {
  while (cutting.size) await Promise.allSettled([...cutting.values()].map((c) => c.run));
}

/**
 * Cut (#4170): copy the selected section or element, or the ones selected together in Layers (or what `plan` names, a
 * menu's), as Copy does, then remove them in one change once the copy has been taken, so one Undo puts them back. A
 * copy that fails removes nothing. Refused, and said, for what Delete or Copy can't take: a part of a placed section,
 * a locked layer, the shared header and footer, a component's own layers. False when nothing is selected to cut, or
 * cutting isn't the author's to do here (a live session's guest, a version being looked at, Preview, Content mode):
 * the menus never offer it then.
 */
export function cutSelection(plan: LayersPlan | null = planLayers(), stamp?: Promise<string | null>): boolean {
  if (waitsForEarly() && cutOffered(getState())) {
    const pressed = stamp ?? stampNow();
    return defer(() => cutSelection(undefined, pressed));
  }
  if (!plan || !cutOffered(getState())) return false;
  const why = cutRefusal(plan);
  if (why) return (toast(why, 'error'), true);
  const snap = plan.snap;
  if (!snap.workspaceKey || snap.workspaceKey !== openingNow()) return true;
  const key = [snap.workspaceKey, plan.group.owner.kind, plan.group.owner.id, ...plan.group.ids].join('\n');
  if (cutting.get(key)?.entry === copied) return true;
  const entry = takeCopy(plan, true, stamp);
  const mine = {
    entry,
    run: entry.clipboardId
      .then((id) => (id && openingNow() === snap.workspaceKey ? removeCut(plan) : false))
      .finally(() => {
        if (cutting.get(key) === mine) cutting.delete(key);
      })
  };
  cutting.set(key, mine);
  return true;
}

/** Whether Cut is the author's to use here: while editing, where changes to the page's structure are (structureOffered,
 *  and not Content mode), on this computer's own project as it is now, whose copy a cut takes (a live session's guest
 *  has none of its own to take it in). */
export const cutOffered = (s: Pick<State, 'remote' | 'snapshot' | 'mode'> = getState()): boolean =>
  s.mode === 'edit' && !!s.snapshot && !s.snapshot.readOnly && !contentMode(s.snapshot) && structureOffered(s) && !isRemoteShell(s);

/** Why `plan`'s layers can't be cut, or null when they can: what Delete or Copy can't take. */
export function cutRefusal(plan: LayersPlan): string | null {
  const g = plan.group;
  if (g.owner.kind === 'shell')
    return 'The shared header and footer are shared by the pages that show them, so they aren’t cut. Hide either one on a page in its page settings instead.';
  if (g.owner.kind !== 'page') return 'Cut sections and elements from a page. Inside a component, use Move into… instead.';
  const sel = plan.selection;
  if (!plan.several && sel && (sel.instancePath.length || sel.slot !== undefined))
    return 'A part of a placed component can’t be cut on its own. Select the whole component to cut it.';
  return lockedGroup(plan.snap.state, g);
}

/** Take a copy of `plan`'s layers into the project, as the latest copy: said once it is taken, unless it is a Cut's,
 *  which says so once its layers have gone. `stamp`: the Webflow copy's on the clipboard as it was pressed, when that
 *  was before now. */
function takeCopy(plan: LayersPlan, cut: boolean, stamp = stampNow()): ElementCopied {
  const g = plan.group;
  const snap = plan.snap;
  const label = plan.several ? groupName(snap.state, g) : refLabel(snap.state, layerRef(g.owner, g.ids[0]));
  const sameProject = () => openingNow() === snap.workspaceKey;
  // A failure the author was shown is not a copy; one that came after they left the project went unseen, and to them
  // it was copied there.
  const failed = (message?: string) => {
    if (sameProject()) {
      entry.refused = true;
      publish();
      toast(message ?? `${label} could not be ${cut ? 'cut' : 'copied'}.`, 'error');
    }
    return null;
  };
  const at = (id: string | undefined) => Math.max(0, g.ids.indexOf(id ?? ''));
  // A copy left in another opening is never a fallback here.
  leaveOtherOpenings(snap.workspaceKey);
  const entry: ElementCopied = {
    kind: 'element',
    dir: snap.dir,
    opening: snap.workspaceKey,
    label,
    section: g.parentId === null,
    count: g.ids.length,
    primary: at(plan.selection?.nodeId),
    anchor: at(plan.anchor),
    previous: copied,
    stamp,
    clipboardId: api.project.copy(g.owner.id, plan.several ? g.ids : g.ids[0], snap.revision, snap.workspaceKey).then(
      (r) => {
        if (!r.ok || !r.clipboardId) return failed(r.message);
        entry.previous = null;
        // Taken while it is still the copy: what was left in another project no longer explains anything. (One
        // already left behind is the explanation itself.)
        if (copied === entry) left = null;
        if (copied === entry && sameProject() && !cut)
          toast(`Copied ${label}. Paste ${entry.count > 1 ? 'them' : 'it'} on any page with ⌘V.`, 'info');
        return r.clipboardId;
      },
      () => failed()
    )
  };
  copied = entry;
  copiedSinceLoad = true;
  publish();
  return entry;
}

/**
 * Copy the component `definitionId` itself, its design rather than one placement's content (#3467), from the project
 * shown now: the app holds it in place of whatever was copied before, and a Paste adds a fresh placement of it. False
 * when no project is open or the component is not in it.
 */
export function copyComponent(definitionId: string): boolean {
  const snap = getState().snapshot;
  // One of the site's theme the project hasn't installed yet counts too (the Components tab lists them, #3473).
  const def = snap
    ? Object.hasOwn(snap.state.components, definitionId)
      ? snap.state.components[definitionId]
      : catalogueDefinition(snap.state, definitionId)
    : undefined;
  if (!snap?.workspaceKey || !def) return false;
  const opening = snap.workspaceKey;
  const label = def.name;
  // Said only while the author is still in the project it was copied from; refused either way, so it is never pasted.
  const failed = (message?: string) => {
    entry.refused = true;
    publish();
    if (openingNow() === opening) toast(message ?? `${label} could not be copied.`, 'error');
    return null;
  };
  leaveOtherOpenings(opening);
  const entry: ComponentCopied = {
    kind: 'component',
    dir: snap.dir,
    projectId: snap.state.manifest.projectId,
    definitionId,
    label,
    travels: true,
    count: 1,
    previous: copied,
    stamp: stampNow(),
    copy: api.project.copyComponent(definitionId, opening).then(
      (r) => {
        if (!r.ok) return failed(r.message);
        entry.previous = null;
        // What can't go into another project is said now, and Paste is offered only in this one.
        if (r.copy.stays) entry.travels = false;
        if (copied === entry) left = null;
        publish();
        const elsewhere = r.copy.theme ? `another using the ${r.copy.theme.packName} theme` : 'another';
        const where = r.copy.stays
          ? ` of this project with ⌘V to add another. It can’t go into another project: ${r.copy.stays}`
          : entry.travels
            ? ` with ⌘V, in this project or ${elsewhere}.`
            : ' with ⌘V to add another.';
        if (copied === entry && openingNow() === opening) toast(`Copied ${label}. Paste it on any page${where}`, 'info');
        return r.copy;
      },
      () => failed()
    )
  };
  copied = entry;
  copiedSinceLoad = true;
  publish();
  return true;
}

/**
 * ⌘V on the canvas, or on the page in the preview frame (#5387): a section copied in Webflow's Designer, or an HTML
 * snippet copied as text (#5512), since the copy a Paste would paste (or with none to paste) goes in where Insert puts
 * things now, as Insert's Paste from Webflow or Paste HTML adds it. Anything else is pasteCopy's. The clipboard is read as the key is pressed. Where the author can't add to the page's
 * structure (a live session's viewer or copy editor, Content mode), the key is pasteCopy's alone.
 */
export function pasteShortcut(): boolean {
  const s = getState();
  if (!openingNow() || !s.snapshot || !structureOffered(s) || contentMode(s.snapshot)) return pasteCopy();
  const clip = Promise.resolve()
    .then(() => api.edit.webflowClipboard())
    .catch(() => null);
  return pasteCopy(focusInLayers(), clip);
}

/**
 * Whether `clip` holds a section copied in Webflow's Designer after `entry` was copied (or with no entry to paste). An
 * entry copied while the clipboard couldn't be read is taken as the newer copy, as ⌘V had it before.
 */
async function webflowNewer(clip: Promise<WebflowClipboard | null>, entry: Copied | null): Promise<boolean> {
  const c = await clip;
  if (!c || (!c.text && !c.tooLarge)) return false;
  if (!entry) return true;
  const was = await entry.stamp;
  return was !== WEBFLOW_UNREAD && c.stamp !== was;
}

/** The opening a ⌘V paste of a Webflow section is under way in, while its pictures download (#5389). */
let clipping: string | null = null;

/** Paste the Webflow section or HTML snippet `c` where Insert puts things now, only while the author is still where they were as `pressed`
 *  had it (in `opening`, on `owner`): what holds it, or why it can't go in, is said. */
async function pasteClipped(c: WebflowClipboard | null, opening: string, pressed: State, owner: InsertAt['owner'] | null): Promise<void> {
  if (!c || !unmovedSince(pressed, owner, opening)) return;
  const s = getState();
  const held = projectBlock(s.snapshot, 'paste it', s.runStatus);
  if (held) return void toast(held.text, 'info');
  if (!c.text) return void toast(c.kind === 'html' ? HTML_TOO_LARGE : WEBFLOW_TOO_LARGE, 'error');
  // An HTML snippet (#5512) goes in as Insert's Paste HTML adds it, with nothing to download.
  if (c.kind === 'html') {
    const r = await pasteHtml(c.text);
    return void (!r.added && r.error && toast(r.error, 'error'));
  }
  // One at a time: a second one's pictures couldn't download beside the first's, and it would go in without them.
  if (clipping === opening) return;
  clipping = opening;
  // No dialog says its pictures are downloading, so a toast does.
  const onImages = (n: number) => void (n && toast(`Downloading ${plural(n, 'image', 'images')}`, 'info'));
  const r = await pasteWebflow(c.text, { onImages }).finally(() => {
    if (clipping === opening) clipping = null;
  });
  if (!r.added && r.error) toast(r.error, 'error');
}

/** Paste the latest copy of this project's, if there is one. One made in another project, or before this one was
 *  closed and opened again, is never pasted: the key is taken, nothing changes, and the author is told why.
 *  `follow`: keyboard focus goes on to the pasted layers (asked for from Layers; by default, when it is in Layers now).
 *  `clip`: what of Webflow's the clipboard held as ⌘V was pressed (pasteShortcut), pasted instead when it is newer. */
export function pasteCopy(follow = focusInLayers(), clip?: Promise<WebflowClipboard | null>): boolean {
  const opening = openingNow();
  if (!opening) return false;
  // A Copy or Cut asked for just before is pasted once it has been taken: not if it was dropped, or the author has
  // moved on meanwhile. In line with them, so a Copy or Cut asked for after it waits for it.
  if (deferred) {
    const pressed = getState();
    const owner = currentOwner();
    const d: Promise<boolean> = deferred
      .then((ok) => {
        if (ok && unmovedSince(pressed, owner, opening)) pasteNow(opening, follow, clip);
        return ok;
      })
      .catch(() => false)
      .finally(() => {
        if (deferred === d) deferred = null;
      });
    deferred = d;
    return true;
  }
  return pasteNow(opening, follow, clip);
}

/** Paste now, the latest copy of this project's (see pasteCopy). */
function pasteNow(opening: string, follow: boolean, clip?: Promise<WebflowClipboard | null>): boolean {
  leaveOtherOpenings(opening);
  // A copy that was refused is not one to paste (it has said so); a refused latest one falls back to the copy before it.
  if (copied && latest()) {
    void pasteCopied(copied, opening, follow, clip);
    return true;
  }
  // Nothing of this project's to paste: a Webflow section on the clipboard is pasted, or why nothing was is said.
  if (clip) {
    const pressed = getState();
    const owner = currentOwner();
    void webflowNewer(clip, null).then((newer) => {
      if (newer) return clip.then((c) => pasteClipped(c, opening, pressed, owner));
      sayLeft(opening);
    });
    return true;
  }
  return sayLeft(opening);
}

/** Why nothing was pasted in `opening`, when a copy was left behind by closing a project; false when none was. */
function sayLeft(opening: string): boolean {
  if (!left || openingNow() !== opening) return false;
  const dir = getState().snapshot?.dir;
  toast(
    left.dir === dir
      ? `Nothing was pasted. Closing the project cleared the copy of ${left.label}. Copy it again to paste it.`
      : `Nothing was pasted. ${left.label} ${left.count > 1 ? 'were' : 'was'} copied in another project, and copies can only be pasted in the project they were copied in, while it stays open.`,
    'info'
  );
  return true;
}

/** Paste chosen from a menu: as ⌘V does, though the menu may have been open while the copy went away or the editor
 *  left Edit mode, and says so. `follow`: the menu belongs to Layers, so focus goes on to the pasted layers. */
export function pasteFromMenu(follow = false) {
  if (getState().mode !== 'edit') return void toast('Paste works while editing a page, not in Preview.', 'info');
  if (!pasteCopy(follow)) toast('Nothing is copied. Copy a section or element first.', 'info');
}

/** What `entry` pastes, once it has been taken: the project's clipboard ID for content, the app's copy of a component;
 *  null when it was refused. */
const taken = (entry: Copied): Promise<string | ComponentCopy | null> => (entry.kind === 'element' ? entry.clipboardId : entry.copy);

/** Whether nothing but a Cut has changed where the author is since `s` (a Paste pressed then, waiting for the Cut):
 *  the same opening, view and page (or component, or layout), still editing, with the same slot picked and the same
 *  layers selected; or none, only where the Cut took away what was selected (a selection let go by hand is a change). */
function unmovedSince(s: State, owner: InsertAt['owner'] | null, opening: string): boolean {
  const here = getState();
  const now = currentOwner();
  const state = here.snapshot?.state;
  const cutAway = here.selection === null && !!s.selection && !!state && !refExists(state, s.selection);
  return (
    openingNow() === opening &&
    here.mode === 'edit' &&
    activeWorkspace(here) === activeWorkspace(s) &&
    here.definitionMode?.studio?.board === s.definitionMode?.studio?.board &&
    now?.kind === owner?.kind &&
    now?.id === owner?.id &&
    here.slotTarget === s.slotTarget &&
    ((here.selection === s.selection && here.layerSet === s.layerSet) || (cutAway && here.layerSet === null))
  );
}

/** Selected only while the author is still where they pressed it (`s`): the same page, or the same component edited
 *  everywhere, with nothing else selected or picked (another slot for Insert, say) meanwhile. */
function stillWhere(s: State, opening: string, owner: InsertAt['owner']): boolean {
  const here = getState();
  const now = currentOwner();
  return (
    here.snapshot?.workspaceKey === opening &&
    now?.kind === owner.kind &&
    now.id === owner.id &&
    here.mode === 'edit' &&
    here.selection === s.selection &&
    here.layerSet === s.layerSet &&
    here.slotTarget === s.slotTarget
  );
}

/**
 * Paste the latest copy that worked, as it was when copied, with new IDs, and select it: after the selection, or
 * after the last of the layers selected together (elements in their list, never into one of them), or at the end of
 * the page. The place is taken when ⌘V is pressed, even if the copy is still being taken; the copies are selected
 * only while the author is still where they pressed it. A copied component goes as a fresh placement (pasteComponent).
 */
async function pasteCopied(latest: Copied, opening: string, follow: boolean, clip?: Promise<WebflowClipboard | null>) {
  // Pasted beside a new element selected as the canvas shows it once the project has it (actions' afterEarly).
  if (waitsForEarly() && !(await afterEarly())) return;
  // Pressed while a Cut is on its way: pasted where the page is once what was cut has gone, never at a place counted
  // with it still there; and only while the author is still on the page (or component) they pressed it on, editing.
  if (cutting.size) {
    const pressed = getState();
    const owner = currentOwner();
    await cutsSettled();
    if (!unmovedSince(pressed, owner, opening)) return;
  }
  const s = getState();
  const plan = planLayers(s);
  const group = plan?.several ? plan.group : null;
  const last = group ? layerRef(group.owner, group.ids[group.ids.length - 1]) : s.selection;
  const places: { section: InsertAt | null; element: InsertAt | null } = {
    // Into a slot picked for Insert, if one is (nothing is selected then), as a tile clicked there goes.
    section: insertionPoint('section', last, undefined, undefined, s.slotTarget),
    element:
      group && group.parentId !== null
        ? { owner: group.owner, parentId: group.parentId, slot: group.slot, index: group.indexes[group.indexes.length - 1] + 1 }
        : insertionPoint('element', last, undefined, undefined, s.slotTarget)
  };
  let entry: Copied | null = latest;
  let got: string | ComponentCopy | null = null;
  while (entry && !(got = await taken(entry))) entry = entry.previous;
  // A project closed in the meantime (even if opened again) took its copies with it.
  if (openingNow() !== opening) return;
  // A section copied in Webflow's Designer since the copy that pastes, or with none that does, goes in instead (#5387).
  if (clip && (await webflowNewer(clip, entry && got ? entry : null))) return pasteClipped(await clip, opening, s, currentOwner(s));
  // A copy that failed has said so.
  if (!entry || !got) return;
  if (entry.kind === 'component') return pasteComponent(got as ComponentCopy, s, opening, follow);
  const clipboardId = got as string;
  if (entry.opening !== opening) return;
  // A component edited everywhere has no sections: what was copied goes where an element does, into the selected
  // container, else into the component's own root.
  const at = places[entry.section && !s.definitionMode ? 'section' : 'element'];
  // A slot picked in the shared header or footer, or one that has gone, is no place on this page.
  if (!at && !s.definitionMode) return void toast(`Nothing was pasted. There is no place here for ${entry.label}.`, 'info');
  // A component edited everywhere whose root holds nothing to put content in (a paragraph) has nowhere to paste.
  if (!at) return void toast(`Nothing was pasted. This component’s design has no container to hold ${entry.label}.`, 'info');
  // Beside layers selected together, the place is a position in their list as the project was at the keypress: a
  // change landing meanwhile makes it refuse rather than land somewhere else.
  const beside = at === places.element && !!group && group.parentId !== null;
  const r = await applyOps(
    [{ type: 'node.paste', clipboardId, toOwner: at.owner, parentId: at.parentId, slot: at.slot, index: at.index }],
    `Paste ${entry.label}`,
    undefined,
    beside ? s.snapshot?.revision : undefined
  );
  const id = r?.[0]?.nodeId as string | undefined;
  const ids = Array.isArray(r?.[0]?.nodeIds) ? (r[0].nodeIds as string[]) : id ? [id] : [];
  if (!ids.length || !stillWhere(s, opening, at.owner)) return;
  const pick = (i: number) => ids[Math.min(i, ids.length - 1)];
  // Several pasted together stay selected together, as they were when copied.
  setState({
    selection: layerRef(at.owner, pick(entry.primary)),
    layerSet: ids.length > 1 ? { owner: at.owner, ids, anchor: pick(entry.anchor) } : null,
    ...placedPanel(getState())
  });
  if (follow) focusSelectedRow();
}

/**
 * Where a fresh placement of the component `definitionId` goes for a Paste (#3467), with the editor as `s` has it
 * (`spec` names it by its theme's componentId when this project doesn't have it yet, #3480):
 * where its Insert tile would put it, by its role (a section, or a block that goes inside one), the selection and a
 * slot picked for Insert (see insertPlan). Why it can't go there, when the place refuses it (see placeRefusal); null
 * `at` when there is nowhere for it.
 */
export function componentPastePlace(
  definitionId: string,
  s: State = getState(),
  spec: InsertSpec = { definitionId }
): { at: InsertAt | null; refusal: string | null } {
  const owner = currentOwner(s);
  const state = s.snapshot?.state;
  if (!state || !owner) return { at: null, refusal: null };
  // A selected placement of the author's own version of it (#3473) takes the original right beside it, in the same
  // list, whatever the original's role: never inside the version's slot, nor after the section holding it. A slot
  // picked for Insert keeps its own place.
  const beside = s.slotTarget ? null : versionBeside(state, owner, s.selection, definitionId);
  const at = specPlace(state, beside ?? insertAt(state, owner, insertRole(state, spec), s.selection, definitionId, s.slotTarget), spec);
  return { at, refusal: placeRefusal(state, at, spec) };
}

/** The place just after the placement of the author's own version of `definitionId` the selection is on (see isVersionOf), if it is on one. */
function versionBeside(state: ProjectState, owner: InsertAt['owner'], sel: ElementRef | null, definitionId: string): InsertAt | null {
  const at = placementOf(sel);
  if (!at || sel?.slot !== undefined || at.owner.kind !== owner.kind || at.owner.id !== owner.id) return null;
  const tree = treeFor(state, at.owner);
  const placed = tree && Object.hasOwn(tree.nodes, at.nodeId) ? tree.nodes[at.nodeId] : undefined;
  const def =
    placed?.kind === 'instance' && Object.hasOwn(state.components, placed.definitionId) ? state.components[placed.definitionId] : undefined;
  const info = def && isVersionOf(state.components, def, definitionId) ? findParent(tree!, at.nodeId) : null;
  // A component's design has its one root: beside the root of one edited everywhere is no place, and Insert's own goes.
  if (!info || (owner.kind === 'component' && info.parentId === null)) return null;
  return { owner, parentId: info.parentId, ...(info.slot !== undefined ? { slot: info.slot } : {}), index: info.index + 1 };
}

/**
 * The theme's original a copy names, as the project it was copied in can place it once it has no such component
 * installed (#3473): one of its theme's catalogue, which a paste installs in the same change. Undefined for any other.
 */
function catalogueSpec(state: ProjectState, copy: ComponentCopy): InsertSpec | undefined {
  const def = copy.theme && copy.theme.packId === state.site.themeId ? catalogueDefinition(state, copy.definitionId) : undefined;
  return def?.componentId === copy.theme?.componentId && def?.componentId ? { componentId: def.componentId } : undefined;
}

/**
 * Paste a copied component as one fresh placement of the same definition (#3467), with its starting content, where
 * Insert would put it from where the author was when they pressed it (`s`: the page, selection and picked slot), as one
 * change, and select it. Placed in the project as it is once the copy is in hand, and refused rather than put somewhere
 * else if the project changes before it lands. In the project it was copied in the definition is never copied, so one
 * of the theme's goes in as the installed original; another project takes it as it was copied, or a theme's as its own
 * version of it (pasteElsewhere). One
 * deleted since it was copied is said, rather than nothing happening.
 */
async function pasteComponent(copy: ComponentCopy, pressed: State, opening: string, follow: boolean) {
  const snap = getState().snapshot;
  if (!snap || snap.workspaceKey !== opening) return;
  if (!sameProject(copy, snap)) return pasteElsewhere(copy, pressed, follow);
  // A theme's original the project has no longer, or never had (copied from the theme's catalogue, #3473), is installed
  // with its placement, as Insert's tile of it does: never a copy of it of the project's own.
  const spec: InsertSpec | undefined = Object.hasOwn(snap.state.components, copy.definitionId)
    ? { definitionId: copy.definitionId }
    : catalogueSpec(snap.state, copy);
  // One of another theme than the site uses now is said as such, as in another project (#3480).
  if (!spec)
    return void toast(
      themeCopyRefusal(snap.state, copy) ?? `Nothing was pasted. ${copy.label} has been deleted from this project since it was copied.`,
      'info'
    );
  const { at, refusal } = componentPastePlace(copy.definitionId, { ...pressed, snapshot: snap }, spec);
  if (refusal) return void toast(`${copy.label} can’t go here. ${refusal}`, 'error');
  if (!at) return void toast(`Nothing was pasted. There is no place here for ${copy.label}.`, 'info');
  const named = newId('n');
  const ops = insertOps(at, spec, insertRole(snap.state, spec), named);
  const r = await commitOps(ops, `Paste ${copy.label}`, undefined, snap.revision);
  if (!r?.ok || !r.results?.some((x) => x?.nodeId === named) || !stillWhere(pressed, opening, at.owner)) return;
  const ref: ElementRef = { owner: at.owner, instancePath: [], nodeId: insertSelection(ops, named) };
  markArrival(ref);
  setState({ selection: ref, layerSet: null, ...placedPanel(getState()) });
  if (follow) focusSelectedRow();
}

/**
 * Paste a component copied in another project (#3475), which may have closed since: what the app captured when it was
 * copied is imported into this one as a package is, and placed where Insert puts one of its role from where the author
 * pressed it (`pressed`), as one change that one Undo takes back. A component here that matches it is used, and one
 * that differs is kept, with the copy beside it under a numbered name. Selected once the page shows it, while the
 * author is still where they pressed it (code it brings asks first, which can take a while); otherwise it is said where
 * it went, with its Undo. A theme's component is never imported: a project using that theme places its own version of
 * it, installing it on first use (#3480).
 */
async function pasteElsewhere(copy: ComponentCopy, pressed: State, follow: boolean) {
  // The app holds what was captured on this computer: another computer's project, shown in its live session, never takes it.
  if (isRemoteShell(pressed))
    return void toast(
      `Nothing was pasted. ${copy.label} was copied in a project on this computer, which a live session’s project can’t take.`,
      'info'
    );
  // Planned on the project as it was when ⌘V was pressed, and sent with its revision: one changed since is refused
  // rather than taking the paste somewhere else.
  const snap = pressed.snapshot;
  if (!snap) return;
  const opening = snap.workspaceKey;
  const owner = currentOwner(pressed);
  let at: InsertAt | null;
  let again: { definitionId: string; place: ReturnType<typeof placeOf> } | undefined;
  if (copy.theme) {
    // A theme's component (#3480) goes in as this project's own version of it, placed as Insert places that one: by its
    // role here, beside a selected placement of it. A project using another theme is told so before any place is.
    const refusal = themeCopyRefusal(snap.state, copy);
    if (refusal) return void toast(refusal, 'info');
    const spec = themeCopyHere(snap.state, copy) ? { definitionId: copy.definitionId } : { componentId: copy.theme.componentId };
    const planned = componentPastePlace(copy.definitionId, pressed, spec);
    if (planned.refusal) return void toast(`${copy.label} can’t go here. ${planned.refusal}`, 'error');
    at = planned.at;
  } else {
    // An inline one goes inside a selected paragraph or span container, as it was copied knowing; any other beside it
    // (see specPlace).
    const place = (p: InsertAt | null) => (copy.inline ? p : specPlace(snap.state, p, {}));
    at = owner ? place(insertAt(snap.state, owner, copy.role, pressed.selection, undefined, pressed.slotTarget)) : null;
    // Beside the selected placement instead, should it land as the component placed there; main knows whether it does.
    const same = owner && at ? sameHere(snap, copy, pressed.selection) : undefined;
    const beside = same ? place(insertAt(snap.state, owner!, copy.role, pressed.selection, same, pressed.slotTarget)) : null;
    again =
      same && beside && at && JSON.stringify(placeOf(beside)) !== JSON.stringify(placeOf(at))
        ? { definitionId: same, place: placeOf(beside) }
        : undefined;
  }
  if (!at) return void toast(`Nothing was pasted. There is no place here for ${copy.label}.`, 'info');
  const r = await api.project.pasteComponent(copy.id, placeOf(at), opening, snap.revision, again).catch((e: Error) => ({
    ok: false,
    message: `${copy.label} couldn’t be pasted: ${e.message}`,
    nodeId: undefined,
    revision: undefined
  }));
  if (!r.ok || !r.nodeId || r.revision === undefined) {
    // Said in the project it was pasted in; one closed meanwhile took the paste with it.
    if (r.message && openingNow() === opening) toast(r.message, 'error');
    return;
  }
  // Landed under another name than it was copied with: kept beside a different one of this project's of that name, or
  // a component here it matches, which this project calls something else. Said, as neither can be seen.
  const renamed = !copy.theme && !!r.name && r.name !== copy.label;
  const notes = [
    ...(renamed
      ? [
          r.reused
            ? `This project’s ${r.name} is the same component, so it was placed again.`
            : `This project already has a different ${copy.label}, so it was added as ${r.name}.`
        ]
      : []),
    ...(r.notes ?? [])
  ];
  const shown = await shownAt(r.revision, opening);
  const nodes = getState().snapshot?.workspaceKey === opening ? treeFor(getState().snapshot!.state, at.owner)?.nodes : undefined;
  const there = !!nodes && Object.hasOwn(nodes, r.nodeId);
  if (!shown || !there || !stillWhere(pressed, opening, at.owner)) {
    if (there)
      toast(
        [`Pasted ${r.name ?? copy.label}.`, ...notes].join(' '),
        'info',
        undoAction({ entryId: r.entryId, revision: r.revision, workspaceKey: opening })
      );
    else if (notes.length && getState().snapshot?.workspaceKey === opening) toast(notes.join(' '), 'info');
    return;
  }
  if (notes.length) toast(notes.join(' '), 'info');
  const ref: ElementRef = { owner: at.owner, instancePath: [], nodeId: r.nodeId };
  markArrival(ref);
  setState({ selection: ref, layerSet: null, ...placedPanel(getState()) });
  if (follow) focusSelectedRow();
}

/**
 * A component of `snap`'s that the selection places and that a paste of `copy` may land as (#3475): one first made
 * where the copied one was (engine/component-package originOf), which the import uses again when it is unchanged. A
 * paste that does land as it goes beside that placement, as Insert puts another of the same, rather than into its slot.
 */
function sameHere(snap: ProjectSnapshot, copy: ComponentCopy, from: ElementRef | null): string | undefined {
  // A part of a placement counts as the placement, as Insert reads the selection.
  const sel = placementOf(from);
  const tree = sel && copy.origin ? treeFor(snap.state, sel.owner) : undefined;
  const node = tree && Object.hasOwn(tree.nodes, sel!.nodeId) ? tree.nodes[sel!.nodeId] : undefined;
  const def =
    node?.kind === 'instance' && Object.hasOwn(snap.state.components, node.definitionId)
      ? snap.state.components[node.definitionId]
      : undefined;
  return def && originOf(def, snap.state.manifest.projectId) === copy.origin ? def.id : undefined;
}

/** An insertion point as the app takes a placement's place. */
const placeOf = (at: InsertAt) => ({
  owner: at.owner,
  parentId: at.parentId,
  ...(at.slot !== undefined ? { slot: at.slot } : {}),
  ...(at.index !== undefined ? { index: at.index } : {})
});
