/**
 * Live writing (#5505): the post on its own page, as the site shows it, in a frame of the writer's own, with its title,
 * excerpt and text typed where the layout shows them, its featured image changed from where it shows, and its other
 * fields found in its details from where they show (#6932). The page's
 * own inline editor does the typing (runtime/bridge/inline-text.js); what it hands back goes to the writer, which saves
 * it as it saves what is typed in Write (lib/post-live). The frame measures for the editor rather than drawing the
 * canvas (MEASURING_SESSION_PREFIX), so it never holds the preview server back, and structure is never edited here:
 * nothing it reports selects, moves or changes an element of the layout.
 */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { Collection, EntryDoc, ProjectState, RichText } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import type { BridgeDesc } from '@shared/model';
import { acceptMessage, documentOf, newSessionId, postToFrame, viewAfter, type FrameView } from '@shared/bridge';
import { LIVE_SESSION_PREFIX } from '@shared/measuring-frame';
import { collectionIndexRoutes, linkRoutes } from '@shared/archives';
import { canvasLinkPages } from '../lib/link-suggestions';
import { api, copyTextAction, getState, toast, useStore } from '../store';
import { Spinner } from '../components/ui';
import { inlineLinkProblem } from '../lib/link-problems';
import { createPageGate } from '../lib/page-gate';
import { sendsFrame } from '../lib/frame-nav';
import { caughtUp } from '../lib/held-reload';
import { registerUnsent } from '../lib/pending';
import { entryNounLower } from '@shared/content';
import { isRemoteShell, loadedRevision } from '../lib/remote-session';
import {
  LIVE_FIELD_NAMES,
  lineWords,
  liveBodyFromCopy,
  liveComparable,
  liveAddressesMoved,
  layoutCtx,
  liveFieldAt,
  liveFieldNodes,
  richWords,
  setLiveEditing,
  type LiveField,
  type LivePress
} from '../lib/post-live';

/** What the writer does with the page's edits: each says which field, and what the page handed back. */
export interface LiveWriting {
  /** Why `field` cannot be typed in now (read only, text the page would not hand back whole), or null when it can. */
  refuse: (field: LiveField) => string | null;
  /** `field` can be typed in once a moment has passed (its last change still saving): the press is taken again then. */
  busy: (field: LiveField) => boolean;
  /** The caret is in `field` on the page: its edit began on the text the project holds, so typing there is taken. */
  started: (field: LiveField) => void;
  /** A field the page will not take typing for was pressed: `reason` says why, and where it is written instead. */
  refused: (field: LiveField, reason: string) => void;
  /** Typing in `field` is under way (the page's last copy of it): unsaved until the edit ends. Null: typed back to as it was. */
  typing: (field: LiveField, value: string | RichText | null) => void;
  /**
   * An edit ended with `value` in `field`: saved as the writer saves it, checked against what the field held as the edit
   * began (`before` for the text; `start` and the project as it was then, `base`, for the title or excerpt). False, now or
   * once the save answers, when nothing was taken: the page puts its text back.
   */
  commit: (
    field: LiveField,
    value: string | RichText,
    before: RichText,
    start: string | null,
    base: ProjectSnapshot | null,
    control: object
  ) => boolean | Promise<boolean>;
  /**
   * An edit ended with nothing handed back: Escape, the text as it was or a page that is not the post's (no reason), too
   * much to hand back (`too-large`: the page put its text back), or the page went or loaded anew under it (`reload`).
   * With a reason, what the page last reported is kept, checked against `before`, the text the edit began on.
   */
  ended: (field: LiveField, reason?: 'too-large' | 'reload', before?: RichText) => void;
  /** The featured image was pressed: the writer offers its picker. */
  picture: () => void;
  /** One of the entry's other fields was pressed (#6932), by its name: the writer brings it forward in the entry's details. */
  detail: (name: string) => void;
  /**
   * The post's page was pressed, anywhere: anything the writer was still bringing forward for an earlier press is given
   * up, so it never takes the keyboard from the page, nor leaves Live for a press another has followed.
   */
  pressed: () => void;
  /** Enter or Escape ended an edit on the page, which kept the keyboard: the writer takes it back. */
  leftByKey: () => void;
}

export interface LiveHandle {
  /** Ask the page to hand back the text being typed there, and wait (a while at most) for it: true once nothing is open. */
  handBack: () => Promise<boolean>;
  /** Whether an edit is open on the page. */
  editing: () => boolean;
  /**
   * Put the caret in `field` on the page, as a press on it would, for the keyboard (#5916): the frame takes the keyboard
   * and the field is scrolled into sight. False while the page is not ready or does not show it.
   */
  editField: (field: LiveField) => boolean;
}

/** How long a hand-back waits for the page before the writer goes on without it (the edit stays open on the page). */
const HAND_BACK_MS = 2000;
/**
 * The same as the page is left for the post's new address: long enough for a composition under way to end, since its text
 * is handed back only then.
 */
const COMPOSING_MS = 60_000;
/** How often, and how many times, a press held for the page or the writer to catch up is taken again. */
const RETRY_MS = 100;
const RETRIES = 40;
/** How long until the preview is asked again whether it serves the post's new address. */
const ASK_AGAIN_MS = 1000;
/** How long the preview may take to serve the page before the wait says so. It is still asked, and never loaded unserved. */
const UNSERVED_MS = 20_000;
/** How long the page the post had is shown for the one at its new address before the wait is said over it. */
const OVERDUE_MS = 10_000;

interface OpenEdit {
  field: LiveField;
  desc: BridgeDesc;
  /** The entry's text as the edit began, for the links the page shows as words alone (lib/post-live). */
  before: RichText;
  /** The title or excerpt as the edit began, so one changed elsewhere meanwhile is never typed over; null for the text. */
  start: string | null;
  /** The project as the edit began: a title or excerpt is saved checked against it, as one typed in Write is. */
  base: ProjectSnapshot | null;
  /** The title or excerpt as the page last reported it typed, kept if the page loads anew before the edit ends. */
  last?: string;
  /** The page said it showed the field as the project held it when the edit began: nothing is taken from it before. */
  checked?: true;
  /** The text's words as last reported when it grew too large to copy whole, offered to copy if the page puts it back. */
  words?: string;
  /**
   * The latest project in which every address the page could link to went where it went as the edit began, or since it
   * first had a page: its links are read with these addresses. The text is asked back as soon as one goes elsewhere.
   */
  addresses?: ProjectState;
  /** Asked back as an address moved: once. */
  movedAsked?: true;
}

/** A path as the page reports it and as the post's route is written, compared without a trailing slash. */
const samePath = (a: unknown, b: string) => typeof a === 'string' && a.replace(/(.)\/$/, '$1') === b.replace(/(.)\/$/, '$1');
/** The path of an address the page reports (`history`), without its query or #fragment. */
const pathOf = (address: unknown) => (typeof address === 'string' ? address.replace(/[?#].*$/s, '') || '/' : null);

export const PostLiveFrame = forwardRef<
  LiveHandle,
  {
    collection: Collection;
    entry: EntryDoc;
    route: string;
    devUrl: string | null;
    title: string;
    hidden: boolean;
    writing: LiveWriting;
  }
>(function PostLiveFrame({ collection, entry, route, devUrl, title, hidden, writing }, ref) {
  const frame = useRef<HTMLIFrameElement>(null);
  const view = useRef<FrameView | null>(null);
  const session = useMemo(() => LIVE_SESSION_PREFIX + newSessionId(), []);
  const origin = devUrl ? new URL(devUrl).origin : null;
  const [ready, setReady] = useState(false);
  /**
   * The address the frame was given, on which server, and those it was sent on from since it last arrived. A page is given once the preview serves
   * it; until then the frame keeps the one it has (#6937), or with none (a server just started) there is no frame.
   */
  const [given, setGiven] = useState<{ url: string; route: string; from: string[] } | null>(null);
  const at = given && given.url === devUrl ? given.route : null;
  /**
   * The post's address has changed since the page shown was loaded: `waiting` for the preview to serve the new one, then
   * `going` there. Changed back while waiting, it is waited for all the same, since the site was without it meanwhile.
   */
  const [move, setMove] = useState<'waiting' | 'going' | null>(null);
  const moving = at !== null && (move !== null || !samePath(at, route));
  const movingNow = useRef(false);
  movingNow.current = moving;
  const moveNow = useRef(move);
  moveNow.current = move;
  const givenNow = useRef(given);
  givenNow.current = given;
  /** The new address is taking long enough that the page kept on screen says nothing: the wait is said over it. */
  const [overdue, setOverdue] = useState(false);
  /** The preview has gone on not serving the post's page (a build error on it, say). */
  const [unserved, setUnserved] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const readyNow = useRef(false);
  readyNow.current = ready && at !== null && !moving;
  /** A field the strip asked to type in before the page was ready. */
  const wanted = useRef<LiveField | null>(null);
  /** The edits begun on the page and not ended yet, by ID. */
  const edits = useRef(new Map<string, OpenEdit>());
  /** Waiters for every open edit to end (handBack). */
  const waiters = useRef(new Set<() => void>());
  /** Edits handed back whose save has not answered yet, and how many saves have been refused (a hand-back counts its own). */
  const saving = useRef(0);
  const refusals = useRef(0);
  /**
   * Whether the page still shows the project from before its latest change (a field just saved, an Undo): an edit begun
   * on it would type over text the project has replaced. A press waits for the page, as the canvas's do (lib/page-gate).
   */
  const gate = useMemo(() => createPageGate(() => getState().snapshot?.revision ?? 0), []);
  /** Presses held to be taken again, cleared as the frame goes. */
  const retries = useRef(new Set<ReturnType<typeof setTimeout>>());
  /** Counts the presses on a field of the page: one held to be taken again is dropped once another follows it. */
  const presses = useRef(0);
  // Read at each message, so a message is handled with what the writer has now.
  const latest = useRef({ collection, entry, writing, route });
  latest.current = { collection, entry, writing, route };
  /** Whether the frame shows the post's own page: a page the site's own code went to instead is never written from. */
  const onRoute = useRef(true);
  /**
   * Whether the page was loaded again because an edit began on text other than the project holds, with no edit begun on
   * the text as it is since: a second such edit is refused rather than loading the page again and again.
   */
  const reloadedFor = useRef(false);
  /** Who saves a title or excerpt typed here, as a field's own control is in Write (store writeTyped). */
  const control = useMemo(() => ({}), []);
  /** A new page owed while an edit was open: the host's preview changed, in a live session this app is a guest in. */
  const reloadOwed = useRef(false);

  const post = (type: string, payload: Record<string, unknown> = {}) =>
    postToFrame(frame.current, origin, session, type, payload, view.current);
  /** `post` as the latest render has it (its preview's origin), for what is set up once. */
  const postNow = useRef(post);
  postNow.current = post;
  /** Load the post's page again, in the same frame: its `ready` says when it shows. */
  const reload = () => {
    // On its way to the post's new address: that page comes as the project is now.
    if (!devUrl || !frame.current || movingNow.current) return;
    reloadOwed.current = false;
    setReady(false);
    frame.current.src = new URL(latest.current.route, devUrl).href;
  };
  const settle = () => {
    if (edits.current.size) return;
    if (reloadOwed.current) reload();
    if (saving.current) return;
    for (const w of [...waiters.current]) w();
  };
  /**
   * The page went on from the post's own page (the site's own code, Back, the History API): nothing pressed there begins
   * an edit, and an edit still open ends as the page's going ends it, with what the post's page last reported of it (at
   * most a moment's typing behind, as a page that crashes is: #3839). Nothing the page hands back after is taken, since
   * the element it was typed in may show the other page's text by then; the page is asked to end the edit too.
   */
  const followed = (path: string | null) => {
    onRoute.current = path !== null && samePath(path, givenNow.current?.route ?? latest.current.route);
    if (onRoute.current || !edits.current.size) return;
    endAll();
    post('commitTextEdit');
  };
  const end = (editId: string): OpenEdit | undefined => {
    const e = edits.current.get(editId);
    edits.current.delete(editId);
    return e;
  };

  /** Ask for every edit open on the page back: answered once they are saved, false if one was refused meanwhile. */
  const handBack = (how: Record<string, unknown> = {}, wait = HAND_BACK_MS): Promise<boolean> => {
    if (!edits.current.size && !saving.current) return Promise.resolve(true);
    const from = refusals.current;
    // The edits asked back: one begun after (a press meanwhile) is the page's to hand back in its own time.
    const asked = [...edits.current.keys()];
    if (asked.length) post('commitTextEdit', how);
    return new Promise<boolean>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiters.current.delete(done);
        // Handed back and saved: a save refused meanwhile (changed elsewhere, too long) is not.
        resolve(!edits.current.size && !saving.current && refusals.current === from);
      };
      // Never handed back (the page went somewhere with no bridge, or hangs): the edit ends with what the page last
      // reported, as a page that goes ends it, and this answers once that is saved.
      const timer = setTimeout(() => {
        if (!asked.some((id) => edits.current.has(id))) return done();
        endAll(asked);
        setTimeout(done, HAND_BACK_MS);
      }, wait);
      waiters.current.add(done);
    });
  };

  useImperativeHandle(ref, () => ({
    editing: () => edits.current.size > 0,
    editField: (field) => {
      // Asked for while the page is still opening: taken once it is ready, if the keyboard is still where it was asked.
      if (!readyNow.current) {
        wanted.current = field;
        return false;
      }
      return editNow(field);
    },
    handBack: () => handBack()
  }));

  /** The caret put in `field` on the page, from the keyboard: the frame has the keyboard first, so the page can give it on. */
  const editNow = (field: LiveField) => {
    const { collection: c } = latest.current;
    const node = [...liveFieldNodes(c)].find(([, f]) => f === field)?.[0];
    if (!node || !onRoute.current || !frame.current) return false;
    frame.current.focus();
    begin([{ ctx: layoutCtx(c.settings.id), node, items: '' }], undefined);
    return true;
  };
  /** Forget presses held to be taken again (the page they were made on went away). */
  const dropRetries = () => {
    for (const t of retries.current) clearTimeout(t);
    retries.current.clear();
  };
  /**
   * Save what an edit handed back (or the page last reported of it): answered once the save is, the page's text put back
   * (`editId`, when the page still has the edit to put back) if it was refused.
   */
  const save = (e: OpenEdit, value: string | RichText, editId?: string) => {
    saving.current++;
    void Promise.resolve(latest.current.writing.commit(e.field, value, e.before, e.start, e.base, control))
      .catch(() => false)
      .then((ok) => {
        saving.current--;
        if (!ok) {
          refusals.current++;
          if (editId) post('restoreText', { editId });
        }
        settle();
      });
  };
  /** The words typed past what the page could copy whole, offered to copy as the page lets the edit go. */
  const offerWords = (e: OpenEdit) =>
    e.words
      ? toast(
          'The newest text you typed on the page was too long to keep there, so copy it to put it back in Write.',
          'error',
          copyTextAction(e.words, `Change ${LIVE_FIELD_NAMES[e.field]}`),
          true
        )
      : undefined;
  /**
   * Every edit still open ends as the page's going ends it (loaded anew, left, gone): the writer keeps the text's last
   * report, and a title or excerpt reported typed is saved, checked against the project its edit began in.
   */
  const endAll = (only?: string[]) => {
    const ids = only ?? [...edits.current.keys()];
    const was = ids.flatMap((id) => {
      const e = edits.current.get(id);
      edits.current.delete(id);
      return e ? [e] : [];
    });
    for (const e of was) {
      if (!e.checked) latest.current.writing.ended(e.field);
      else if (e.field !== 'body' && e.last !== undefined) save(e, e.last);
      else latest.current.writing.ended(e.field, 'reload', e.before);
      offerWords(e);
    }
    settle();
  };

  /**
   * Begin typing where the page was pressed, when that is a field Live writes; the picture offers the writer's picker,
   * and another field of the entry's is brought forward in its details.
   */
  const begin = (chain: unknown, hit: unknown, tries = 0, held?: { seq: number; at: LivePress }) => {
    if (!Array.isArray(chain) || chain.length > 200) return;
    const { collection: c, entry: e, writing: w } = latest.current;
    // Another post's page shows the same layout's elements: a press there must never write this post. Nor is a page
    // being left for the post's new address written in.
    if (!onRoute.current || movingNow.current) return;
    // A press held to be taken again that another press has followed is the page's past: dropped.
    const seq = held?.seq ?? ++presses.current;
    if (seq !== presses.current) return;
    const at = liveFieldAt(c, chain);
    // Held, and its element shows another field now (its layout changed meanwhile): not what was pressed, so dropped.
    if (held && (at?.field !== held.at.field || at?.detail !== held.at.detail)) return;
    // As it lands, even if it waits for the page: what the writer still brings forward for an earlier press is given up.
    if (!held) w.pressed();
    if (!at) return;
    if (at.field === 'featuredImage') return w.picture();
    if (at.field !== undefined) {
      const why = w.refuse(at.field);
      if (why) return w.refused(at.field, why);
    }
    // The page is behind the project, or the field's last change is still saving: taken again in a moment. The page
    // answers a press it has moved past with nothing to edit. Another field of the entry's is found as the page shows
    // it too: an element bound since to another field still shows the one it had.
    if (gate.behind() || (at.field !== undefined && w.busy(at.field))) {
      if (tries >= RETRIES) return;
      const t = setTimeout(() => {
        retries.current.delete(t);
        begin(chain, hit, tries + 1, { seq, at });
      }, RETRY_MS);
      retries.current.add(t);
      return;
    }
    if (at.detail !== undefined) return w.detail(at.detail);
    const editId = Math.random().toString(36).slice(2);
    edits.current.set(editId, {
      field: at.field,
      desc: at.desc,
      before: Array.isArray(e.body) ? e.body : [],
      start: at.field === 'title' ? e.title : at.field === 'excerpt' ? (e.excerpt ?? '') : null,
      base: getState().snapshot
    });
    const live = getState().snapshot?.state;
    post('beginTextEdit', {
      desc: at.desc,
      editId,
      ...(typeof hit === 'string' && hit.length <= 20 ? { hit } : {}),
      scale: 1,
      pages: canvasLinkPages(live),
      // Typing is reported as it goes, so the writer knows the post holds unsaved text.
      keep: true,
      // The page says what the element showed as the edit began: checked against the project before anything is typed.
      report: true,
      // The field typed in is ringed on the page (#5916): nothing else there says the caret has landed in the site's text.
      ring: true
    });
  };

  /**
   * Whether the page showed `e`'s field as the project held it when the edit began: the same words, and for the text the
   * same blocks, marks and links as the page hands them back. Nothing reported is not taken as the same.
   */
  const shows = (e: OpenEdit, shown: unknown): boolean => {
    if (e.field !== 'body') return typeof shown === 'string' && lineWords(shown) === lineWords(e.start);
    const state = getState().snapshot?.state;
    const read = shown !== undefined && shown !== null && state ? liveBodyFromCopy(shown, state, e.before) : null;
    // The same words are not enough: a page showing a link, heading or list as it was before its last change would
    // have that saved back over the change with whatever is typed.
    return read !== null && richWords(read) === richWords(e.before) && liveComparable(read) === liveComparable(e.before);
  };

  /** What the page handed back for `field`, in the form the writer stores it: words, or the text's blocks. */
  const valueOf = (e: OpenEdit, p: Record<string, unknown>): string | RichText | null => {
    if (e.field === 'body') {
      // Its links read with the project's addresses, and an address no longer any page's as the project the edit began
      // in had it (its page showed that one, as checked as the edit began): a page moved since is still where it goes.
      const state = getState().snapshot?.state ?? e.base?.state;
      return p.rich !== undefined && state ? liveBodyFromCopy(p.rich, state, e.before, e.base?.state, e.addresses) : null;
    }
    return typeof p.text === 'string' ? p.text : null;
  };

  useEffect(() => {
    if (!origin) return;
    const onMessage = (ev: MessageEvent) => {
      const m = acceptMessage(ev, frame.current, origin, session, view.current);
      if (!m) return;
      view.current = viewAfter(m, view.current);
      const p = m.payload as Record<string, unknown>;
      const { writing: w } = latest.current;
      switch (m.type) {
        case 'ready': {
          // The page loaded anew (a reload, a build mended): it has forgotten any edit begun on the one before, and a
          // press held for the one before is not taken on this one.
          dropRetries();
          endAll();
          onRoute.current = samePath(p.path, givenNow.current?.route ?? latest.current.route);
          // It shows the project as the preview served it.
          gate.shown(loadedRevision(getState()));
          // Edit mode: a press on the page picks instead of following a link, and its text can be typed in.
          post('mode', { mode: 'edit' });
          // A page the frame was sent on from, heard from as it goes: the one it was sent to is still to come.
          if (moveNow.current === 'going' && !onRoute.current && givenNow.current?.from.some((left) => samePath(p.path, left))) break;
          setReady(true);
          if (moveNow.current === 'going') {
            setMove(null);
            moveNow.current = null;
            movingNow.current = !samePath(givenNow.current?.route, latest.current.route);
            setGiven((was) => was && { ...was, from: [] });
          }
          // Still the page being left: what was asked for on it waits for the one after it.
          if (movingNow.current) break;
          readyNow.current = true;
          // The host's preview changed while the page was on its way: it may have come from before that.
          if (reloadOwed.current) {
            reload();
            break;
          }
          {
            const f = wanted.current;
            wanted.current = null;
            if (f && (document.activeElement as HTMLElement | null)?.dataset?.liveField === f) editNow(f);
          }
          break;
        }
        // A press puts the caret where it landed; a double-click selects the word, as on the canvas.
        case 'select':
          if (p.pointer === true) begin(p.chain, p.hit);
          break;
        case 'dblclick':
          begin(p.chain, p.hit);
          break;
        // Taken to another page by the site's own code (a link it follows, or the History API's own steps): an edit that
        // started there is ended unused as it starts (textEditStarted).
        case 'editLeftByKey':
          w.leftByKey();
          break;
        case 'navigated':
          followed(typeof p.path === 'string' ? p.path : null);
          break;
        case 'history':
          followed(pathOf(p.address));
          break;
        // The page is about to load again for a change: it stays as it is when the post's address is what changed, until
        // the page at the new one takes its place (#6937).
        case 'reloadHeld': {
          const asking = documentOf(m.navigationId);
          void caughtUp().then(() => {
            // Another page in the frame since: what it asks is answered for itself.
            if (view.current && documentOf(view.current.navigationId) === asking)
              postNow.current('reloadAnswer', { keep: movingNow.current });
          });
          break;
        }
        case 'revisionApplied':
          if (typeof p.revision === 'number' && Number.isSafeInteger(p.revision)) gate.shown(p.revision);
          break;
        case 'textEditStarted': {
          const e = edits.current.get(String(p.editId));
          if (!e) break;
          if (onRoute.current && shows(e, p.shown)) {
            e.checked = true;
            reloadedFor.current = false;
            w.started(e.field);
            break;
          }
          // The page showed the field other than the project holds it (a change it hasn't caught up with, another
          // post's page, text it can't copy back whole): the edit ends before anything is typed over it. The page is
          // loaded again to show it as it is; if it still shows it otherwise, it is written in Write instead.
          end(String(p.editId));
          refusals.current++;
          post('commitTextEdit');
          settle();
          if (reloadedFor.current) {
            w.refused(e.field, `The page can’t show the ${LIVE_FIELD_NAMES[e.field]} exactly as it is saved`);
            break;
          }
          if (!edits.current.size && devUrl && frame.current) {
            reloadedFor.current = true;
            reload();
          }
          toast('The page was showing an earlier version of that, so it is loading again. Try again in a moment.', 'info');
          break;
        }
        case 'textDraft': {
          const e = edits.current.get(String(p.editId));
          if (!e?.checked) break;
          // Typed back to as it began: the text the edit began on, so nothing typed and taken back since is kept.
          if (p.unchanged === true) {
            e.last = undefined;
            e.words = undefined;
            w.typing(e.field, e.field === 'body' ? e.before : null);
          } else if (e.field !== 'body') {
            if (typeof p.text === 'string' && p.wordsOnly !== true) e.last = p.text;
            e.words = p.wordsOnly === true && typeof p.text === 'string' ? p.text : undefined;
            w.typing(e.field, null);
          }
          // Text too long to copy whole comes as its words alone: still typing, saved (or refused) as the edit ends, and
          // its words kept to offer back if the page puts the text back.
          else {
            e.words = p.wordsOnly === true && typeof p.text === 'string' ? p.text : undefined;
            w.typing(e.field, p.wordsOnly === true ? null : valueOf(e, p));
          }
          break;
        }
        case 'textCommit': {
          const e = end(String(p.editId));
          if (!e) break;
          const value = valueOf(e, p);
          // Begun on text the page has not shown to be the project's: nothing typed over it is taken.
          if (!e.checked) {
            refusals.current++;
            post('restoreText', { editId: String(p.editId) });
            w.ended(e.field);
          } else if (value === null) {
            toast('That text change could not be saved.', 'error');
            refusals.current++;
            post('restoreText', { editId: String(p.editId) });
            w.ended(e.field);
          } else save(e, value, String(p.editId));
          settle();
          break;
        }
        case 'textCancel': {
          const e = end(String(p.editId));
          if (!e) break;
          if (p.reason === 'too-large') {
            refusals.current++;
            if (e.words) offerWords(e);
            else
              toast(
                `That ${e.field === 'body' ? 'text' : e.field} is too large to save from the page. Write it in Write instead.`,
                'error'
              );
          }
          w.ended(e.field, p.reason === 'too-large' ? 'too-large' : undefined, e.before);
          settle();
          break;
        }
        case 'checkLink': {
          // A destination typed in the page's link field, checked against the site before the words are linked.
          if (!edits.current.has(String(p.editId)) || typeof p.href !== 'string') break;
          const live = getState().snapshot?.state;
          const problem = live ? inlineLinkProblem(p.href.slice(0, 2000), live.pages, collectionIndexRoutes(live), linkRoutes(live)) : null;
          post('linkChecked', { check: p.check, ...(problem ? { problem } : {}) });
          break;
        }
        case 'linkDropped':
          if (edits.current.has(String(p.editId)))
            toast('The link you were typing on the page was not applied, so it was left out.', 'error');
          break;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [origin, session]); // eslint-disable-line react-hooks/exhaustive-deps

  // The post's page, opened once the preview serves it, so a page that is not found is never shown (#6937). When the
  // post's address changes, what is being typed on its page is handed back first, and that page stays on screen, out of
  // reach, until the one at the new address can take its place.
  useEffect(() => {
    if (!devUrl) {
      setGiven(null);
      setMove(null);
      return;
    }
    if (at !== null && samePath(at, route) && move !== 'waiting') return;
    let wanted = true;
    let late: ReturnType<typeof setTimeout> | undefined;
    dropRetries();
    setUnserved(false);
    setMove(at === null ? null : 'waiting');
    void (async () => {
      if (at !== null) {
        await handBack({ afterComposition: true }, COMPOSING_MS);
        if (!wanted) return;
        // Nothing is typed on a page being left: the keyboard stays with the writer.
        if (frame.current && document.activeElement === frame.current) holder.current?.focus({ preventScroll: true });
      }
      late = setTimeout(() => setUnserved(true), UNSERVED_MS);
      while (wanted) {
        const s = getState();
        const served = await api.project.previewRouteReady(route, s.snapshot?.revision ?? 0).catch(() => false);
        if (!wanted) return;
        if (sendsFrame(served, isRemoteShell(s))) break;
        await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
      }
      clearTimeout(late);
      if (!wanted) return;
      setUnserved(false);
      setReady(false);
      if (at !== null) {
        setMove('going');
        // Back at the address the frame has: loaded again, since the page missed what changed meanwhile.
        if (at === route && frame.current) frame.current.src = new URL(route, devUrl).href;
      }
      setGiven((was) => ({ url: devUrl, route, from: at === null ? [] : [...(was?.from ?? []), at] }));
    })();
    return () => {
      wanted = false;
      clearTimeout(late);
    };
  }, [route, devUrl, at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!moving) return setOverdue(false);
    // Never over text still being typed (a composition the page hands back as it ends).
    const say = () => {
      if (edits.current.size) timer = setTimeout(say, ASK_AGAIN_MS);
      else setOverdue(true);
    };
    let timer = setTimeout(say, OVERDUE_MS);
    return () => clearTimeout(timer);
  }, [moving]);
  // Edit → Undo and Redo while the page has the keyboard: the page's own inside text being typed (App).
  useEffect(() => setLiveEditing(() => edits.current.size > 0), []);
  // An address the page showed as text began to be typed on it goes elsewhere now (a page moved, removed, or another
  // taking its address): the text is asked back at once, so a link typed or pasted in it is read as the page had it,
  // and the next edit begins on the page as it is.
  // Followed in the store itself, not a render: each project in turn, so no address given and moved again between two
  // renders goes unseen.
  useEffect(
    () =>
      useStore.subscribe((s) => {
        const now = s.snapshot?.state;
        if (!now) return;
        for (const e of edits.current.values()) {
          if (e.field !== 'body' || !e.base || e.movedAsked) continue;
          if (!liveAddressesMoved(e.addresses ?? e.base.state, now)) {
            e.addresses = now;
            continue;
          }
          // Not in the middle of a composition, whose text is no link: handed back as it ends.
          e.movedAsked = true;
          postNow.current('commitTextEdit', { afterComposition: true });
        }
      }),
    []
  ); // eslint-disable-line react-hooks/exhaustive-deps
  // A live session the host ends reads the text the host never had, to offer it back (#1462): a title or excerpt the
  // page reported typed, or words too long for it to copy whole, which the writer's own article does not hold.
  useEffect(
    () =>
      registerUnsent(() => {
        const noun = entryNounLower(latest.current.collection);
        for (const e of edits.current.values()) {
          const text = e.checked ? (e.words ?? (e.field === 'body' ? undefined : e.last)) : undefined;
          if (text)
            return {
              label: e.field === 'title' ? `Rename ${noun}` : e.field === 'excerpt' ? `Change ${noun} excerpt` : `Edit ${noun} text`,
              text
            };
        }
        return null;
      }),
    []
  );
  // The host's preview changed, in a live session this app is a guest in (#766): no hot update reaches the page through
  // the relay, so it is loaded again, as the canvas's is, once any edit open on it has been handed back.
  const remoteReload = useStore((s) => (isRemoteShell(s) ? s.remoteReload.seq : 0));
  const seenReload = useRef(remoteReload);
  useEffect(() => {
    if (seenReload.current === remoteReload) return;
    seenReload.current = remoteReload;
    if (!remoteReload) return;
    // The page on its way to the post's new address may have been asked for before the host's had it.
    if (edits.current.size || movingNow.current) reloadOwed.current = true;
    else reload();
  }, [remoteReload]); // eslint-disable-line react-hooks/exhaustive-deps
  // The preview stopped (its page is gone with it): edits open on it end as a reload ends them, and the next page
  // that loads says when it is ready.
  useEffect(() => {
    if (devUrl) return;
    dropRetries();
    // The writer is still here: a title or excerpt reported typed is saved as on a reload.
    endAll();
    setReady(false);
  }, [devUrl]); // eslint-disable-line react-hooks/exhaustive-deps
  // Gone (the collection no longer gives the post a page, the post removed): edits still open end as a reload ends
  // them, so the writer keeps what was typed and saves it as it saves Write's, and anything waiting on them goes on. A
  // title or excerpt is saved checked against the project its edit began in, so never into another one opened since.
  useEffect(
    () => () => {
      dropRetries();
      gate.drop();
      endAll();
      for (const w of [...waiters.current]) w();
    },
    []
  );

  return (
    <div
      ref={holder}
      tabIndex={-1}
      className="post-live-page"
      data-testid="post-live-frame"
      hidden={hidden}
      aria-busy={!ready || at === null || moving || undefined}
    >
      {devUrl && at !== null ? (
        <iframe
          ref={frame}
          name={session}
          title={`${title} on its page`}
          src={new URL(at, devUrl).href}
          sandbox="allow-scripts allow-same-origin allow-forms"
          style={moving ? { pointerEvents: 'none' } : undefined}
          tabIndex={moving ? -1 : undefined}
        />
      ) : null}
      {(at === null || overdue || (!ready && !moving)) && (
        <div className="post-live-wait" role="status">
          <Spinner decorative />
          <span>
            {!devUrl
              ? 'The preview is starting…'
              : unserved
                ? 'This page is taking too long to open. It opens here as soon as the preview can show it, and you can go on in Write until then.'
                : `Opening the ${collection.settings.name.toLowerCase()} layout…`}
          </span>
        </div>
      )}
    </div>
  );
});
