import type { ChatChange, ChatImageRef, ChatMessage, ChatMode, ChatQuestion, FieldLocation, LocatedDestination, RunStatus } from '../api';
import { choiceDescription, grantsWider, turnQuestions } from '../api';
import type { ElementRef } from '../types';

/**
 * A collaborator's requests to the host's AI (#769), as they travel. The host alone decides whether a collaborator may
 * ask (never by itself: it is off for every guest until the host turns it on) and how many requests it may make; the
 * request runs in the host's own assistant, with the host's provider, model and key, and only what is listed here
 * comes back: the collaborator's own request as it runs, made safe to share. Nothing of the host's AI settings, its
 * other conversations, or its computer is ever in it.
 */

/** What the host lets one collaborator do with its AI now: `turnsLeft` is null when the host set no limit. */
export interface LiveAiAccess {
  allowed: boolean;
  turnsLeft: number | null;
}

/** No AI for this guest: what every guest starts with. */
export const NO_AI_ACCESS: LiveAiAccess = { allowed: false, turnsLeft: null };

/** The limits the host can set on a collaborator's AI requests, for the whole time it is in the session. Null: none. */
export const LIVE_AI_TURN_LIMITS = [1, 3, 5, 10, 25] as const;
/** The most a limit may be. */
export const LIVE_AI_TURN_LIMIT_MAX = 100;

/** The longest request a collaborator may send, in characters. */
export const LIVE_AI_TEXT_MAX = 8000;
/** The longest label a collaborator's selection may carry in its request. */
export const LIVE_AI_LABEL_MAX = 120;
/** The most layers a collaborator's request may say were selected together with its selection (#2064). */
export const LIVE_AI_GROUP_MAX = 200;

/**
 * What a collaborator's request is about: the page it shows, the element selected there (on that page, or in the
 * shared header or footer), or the whole site from that page (#1806). The host's AI may change only that, and only as
 * a collaborator could by hand. A question (`mode` ask) is about the page or the element, and changes nothing.
 */
export interface LiveAiContext {
  /** ask: a read-only question, which changes nothing and is never about the whole site. Absent: an edit. */
  mode?: ChatMode;
  scope: 'page' | 'selection' | 'site';
  pageId: string;
  selection: ElementRef | null;
  selectionLabel?: string | null;
  /** The other layers of the page selected together with `selection` in Layers (#2064): whole layers beside it. */
  additionalSelections?: ElementRef[];
  viewport: number;
}

/** One step of the request, as the collaborator is shown it. */
export interface LiveAiActivity {
  label: string;
  status: 'running' | 'done' | 'error';
}

/** A question the host's AI asked the collaborator, waiting for its answer. */
export interface LiveAiQuestion {
  id: string;
  text: string;
  choices: string[];
  /** One line under each choice, aligned with `choices` (null where a choice has none); absent when none has one. */
  choiceDescriptions?: (string | null)[];
  /** It asks to change more than the request was sent about: its first choice lets this request change the whole site. */
  widen?: true;
  /**
   * Library images offered as choices, by asset ID and name as the question offered them. The guest's snapshot holds
   * the images and its preview serves them, so nothing more of them is sent; one is chosen by its ID (LiveAiAnswerValue).
   */
  images?: LiveAiImageChoice[];
}

/** A library image a question offers a guest. */
export type LiveAiImageChoice = Pick<ChatImageRef, 'assetId' | 'name'>;

/** A guest's answer to a question: its own words, or one of the images the question offered, by asset ID. */
export type LiveAiAnswerValue = string | { assetId: string };

/**
 * One thing a request changed, in plain words, with where a guest can see it when that is somewhere a guest reaches:
 * a page (at its element, `nodeId`, when the change was to one), or an element of the shared header or footer.
 * Anything else it changed (a layout, a component, a collection or an entry) is the host's, and is only its words.
 */
export interface LiveAiChange {
  label: string;
  pageId?: string;
  nodeId?: string;
  /** The shared part the element is in, with `nodeId`; never with `pageId`. */
  shell?: 'header' | 'footer';
}

/**
 * A place the host's AI located while answering a question, opened from the answer with its own button: a field of a
 * page's element or the shared header's or footer's, a page's setting, a site setting or a colour. An entry's field,
 * and a layout's or a component's, are the host's to open, and are never sent.
 */
export interface LiveAiLocation {
  destination:
    | Extract<LocatedDestination, { kind: 'site' | 'colors' | 'pageSeo' }>
    | (Omit<Extract<LocatedDestination, { kind: 'prop' }>, 'owner'> & {
        owner: { kind: 'page'; id: string } | { kind: 'shell'; id: 'header' | 'footer' };
      });
  /** The labels that led to it, as the editor shows them. */
  path: string[];
}

/** How the request ended. `changes` are what it changed, in plain words, each with where to see it when a guest can. */
export interface LiveAiResult {
  status: RunStatus;
  summary: string;
  changes: LiveAiChange[];
  /** The places an answer located, each offered as "Open in inspector" (or Site styles). */
  locations?: LiveAiLocation[];
  error?: string;
  /**
   * The host's AI setup stopped it (no provider or key, a key refused), not the request: nothing it changed was kept,
   * the request it spent is given back, and the guest's words are offered back to send again (#1805).
   */
  setupFailure?: true;
  /** It is not finished: what it set out to make is not all made, and "continue" carries it on. */
  incomplete?: true;
}

/**
 * What a request was about, as its caption and run strip name it: the reach, the page (the host's title for it when the
 * request was taken), and the element selected, by its label, with the shared header or footer it sits in.
 */
export interface LiveAiAbout {
  scope: LiveAiContext['scope'];
  page: string;
  selection?: string;
  shell?: 'header' | 'footer';
}

/** A question the host's AI asked during a request, with the answer it was given. */
export interface LiveAiAnswer {
  question: string;
  answer: string;
}

/** A collaborator's own request to the host's AI, as the collaborator sees it. */
export interface LiveAiTurn {
  runId: string;
  /** A read-only question, which changes nothing (#1806). Absent: an edit. */
  ask?: true;
  /** The collaborator let this request change the whole site, answering the AI's question. */
  widened?: true;
  /** The questions it asked that have been answered, in order, with their answers (the guest's, or the host's). */
  answers?: LiveAiAnswer[];
  /** What it was sent about (#1806), so the guest's panel names it however the turn reaches it. */
  about?: LiveAiAbout;
  request: string;
  reply: string;
  status: RunStatus | null;
  /**
   * While it works (#6942): how long it had when this was sent. A length of time, never the host's clock, which the
   * guest's need not agree with.
   */
  workingMs?: number;
  /** Stopped, what it finished being checked and kept (RunState.keeping, #6943). */
  keeping?: true;
  activities: LiveAiActivity[];
  question: LiveAiQuestion | null;
  result: LiveAiResult | null;
}

/**
 * The `ai:turn` event: the request as it stands (everything but the reply's text, which comes whole only when the
 * turn's text was replaced), or a piece of the reply, which follows its first `at` characters.
 */
export type LiveAiTurnEvent = { kind: 'turn'; turn: LiveAiTurn } | { kind: 'text'; runId: string; at: number; text: string };

/** Bounds on what a turn carries, so one always fits a frame (MAX_FRAME_BYTES) with room to spare. */
export const LIVE_AI_REPLY_MAX = 60_000;
const ACTIVITIES_MAX = 40;
const CHANGES_MAX = 40;
const SHORT_MAX = 300;
const SUMMARY_MAX = 4000;
const CHOICES_MAX = 12;
/** As many images as request_clarification offers. */
const IMAGES_MAX = 4;
const LOCATIONS_MAX = 8;
/** Labels on the way to a located field: enough for a field of a list item in a group. */
const PATH_MAX = 10;
/** The longest ID a turn carries: one longer is never cut, since a cut ID would name something else. */
const ID_MAX = 128;
const ANSWERS_MAX = 6;
const ANSWERED_MAX = 600;

const cut = (text: unknown, max: number): string =>
  typeof text === 'string' ? (text.length > max ? `${text.slice(0, max - 1)}…` : text) : '';

/**
 * Addresses on the host's own computer or network, such as a local AI server's: a guest is never told where the host's
 * AI runs. Public addresses (a page's link, say) are left as they are.
 */
const PRIVATE_ADDRESS =
  /\bhttps?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[[0-9a-f:.]+\]|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|[\w-]+\.local)(?::\d+)?[^\s"'<>)]*/gi;
/** `text` with any address on the host's own computer or network taken out. */
export const scrubPrivateAddresses = (text: string) => text.replace(PRIVATE_ADDRESS, '…');
/** What a guest is told when the host's AI could not run because of how it is set up there. */
export const LIVE_AI_SETUP_PROBLEM = 'The host’s AI isn’t set up to take this request right now. Ask the host to check their AI settings.';
/** What a guest is told when the host's AI provider failed the request, in place of the provider's own words. */
export const LIVE_AI_PROVIDER_PROBLEM = 'The host’s AI provider couldn’t finish this request.';
/** A step of the request that is the provider's own trouble (a retry), as a guest is shown it. */
const PROVIDER_STEP = 'Waiting for the host’s AI provider…';
/** The summaries a failed request carries the provider's (or the app's) own error words in. */
const RAW_FAILURE = /^(?:The AI request failed|Something went wrong)\b/;
/** What the assistant adds to a failed request whose changes it could not all put back (orchestrator.ts). */
const NOT_UNDONE = /\bcould not all be undone\b/;
/**
 * The author's way to carry an unfinished request on. A guest's Continue puts "continue" in its box, about what its
 * composer shows, for it to send: never sent at once, so the guest sees where it goes first.
 */
const PRESS_CONTINUE = /Press Continue, or reply "continue",/g;
// A guest has no Steps list, so a summary never sends them to one.
const POINTS_TO_STEPS = /\s*The details are in the steps\./;
/** The kept work of a request that ended early is the host's to undo, as a guest's finished changes are. */
const AUTHOR_UNDOES = /\byou can undo (them|it) in one step\b/;
const guestContinue = (text: string) =>
  text
    .replace(POINTS_TO_STEPS, '')
    .replace(AUTHOR_UNDOES, 'the host can undo $1 in one step')
    .replace(PRESS_CONTINUE, 'Press Continue and send “continue”');

/** What a request was about, as a guest is sent it: its words cut to size. */
export function liveAiAbout(about: LiveAiAbout, cutTo: (text: string, max: number) => string = cut): LiveAiAbout {
  return {
    scope: about.scope,
    page: cutTo(about.page, SHORT_MAX),
    ...(about.selection ? { selection: cutTo(about.selection, LIVE_AI_LABEL_MAX) } : {}),
    ...(about.shell ? { shell: about.shell } : {})
  };
}

/** Where that addition starts, so what came before it is kept and the rest (the rollback's own error) is not. */
const NOT_UNDONE_FROM = /\s*Its changes could not all be undone\b/;
/** What a guest is told of that, when the rest of the summary is the provider's own words, which it is never sent. */
export const LIVE_AI_NOT_UNDONE = 'Some of its changes may still be on the site. Ask the host to check.';

/**
 * Whether a run's result is one the host's AI setup stopped, not the request (LiveAiResult.setupFailure): failed, with
 * where to fix it (repair, which the assistant drops when what it changed could not be put back), and nothing changed.
 */
export const liveAiSetupFailure = (result: Pick<NonNullable<ChatMessage['result']>, 'status' | 'repair' | 'changes'>): boolean =>
  result.status === 'failed' && !!result.repair && result.changes.length === 0;

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= ID_MAX;
const isShell = (v: unknown): v is 'header' | 'footer' => v === 'header' || v === 'footer';

/**
 * A change as a guest is sent it: its words, and where it is when that is a page or the shared header or footer. An ID
 * the host's scrub would change is no place to go, so the change is then only its words.
 */
function liveAiChange(c: ChatChange, words: (text: unknown, max: number) => string, scrub: (text: string) => string): LiveAiChange {
  const label = words(c.label, SHORT_MAX);
  const id = (v: unknown) => isId(v) && scrub(v) === v;
  const pageOwner = !c.owner || (c.owner.kind === 'page' && c.owner.id === c.pageId);
  if (c.pageId !== undefined)
    return id(c.pageId) && pageOwner && !c.definitionId && !c.collectionId && (c.nodeId === undefined || id(c.nodeId))
      ? { label, pageId: c.pageId, ...(c.nodeId !== undefined ? { nodeId: c.nodeId } : {}) }
      : { label };
  if (c.owner?.kind === 'shell' && isShell(c.owner.id) && id(c.nodeId) && !c.definitionId && !c.collectionId)
    return { label, nodeId: c.nodeId!, shell: c.owner.id };
  return { label };
}

/**
 * A located place as a guest is sent it, or null when it is one only the host opens (an entry's field, a layout's or a
 * component's) or names something by an ID the host's scrub would change. Only the destination and its labels go.
 */
function liveAiLocation(
  l: FieldLocation,
  words: (text: unknown, max: number) => string,
  scrub: (text: string) => string
): LiveAiLocation | null {
  const d = l.destination;
  const id = (v: unknown) => isId(v) && scrub(v) === v;
  const optional = (v: unknown) => v === undefined || id(v);
  if (!Array.isArray(l.path) || !l.path.length) return null;
  const path = l.path.slice(-PATH_MAX).map((p) => words(p, LIVE_AI_LABEL_MAX));
  switch (d?.kind) {
    case 'site':
      return id(d.field) ? { destination: { kind: 'site', field: d.field }, path } : null;
    case 'colors':
      return (d.scheme === 'light' || d.scheme === 'dark') && optional(d.token)
        ? { destination: { kind: 'colors', scheme: d.scheme, ...(d.token !== undefined ? { token: d.token } : {}) }, path }
        : null;
    case 'pageSeo':
      return id(d.pageId) && id(d.field) ? { destination: { kind: 'pageSeo', pageId: d.pageId, field: d.field }, path } : null;
    case 'prop': {
      const owner =
        d.owner?.kind === 'page' && id(d.owner.id)
          ? { kind: 'page' as const, id: d.owner.id }
          : d.owner?.kind === 'shell' && isShell(d.owner.id)
            ? { kind: 'shell' as const, id: d.owner.id }
            : null;
      if (
        !owner ||
        !id(d.nodeId) ||
        !id(d.prop) ||
        !optional(d.field) ||
        !optional(d.itemId) ||
        (d.itemId !== undefined && d.field === undefined)
      )
        return null;
      return {
        destination: {
          kind: 'prop',
          owner,
          nodeId: d.nodeId,
          prop: d.prop,
          ...(d.itemId !== undefined ? { itemId: d.itemId } : {}),
          ...(d.field !== undefined ? { field: d.field } : {})
        },
        path
      };
    }
    default:
      return null;
  }
}

/** A waiting question's lines under its choices, scrubbed like the rest of its text, when one has a line (#2537). */
function questionDescriptions(q: ChatQuestion, s: (text: unknown, max: number) => string): { choiceDescriptions?: (string | null)[] } {
  const lines = q.choices.slice(0, CHOICES_MAX).map((_, i) => {
    const d = choiceDescription(q, i);
    return d ? s(d, SHORT_MAX) || null : null;
  });
  return lines.some((d) => d) ? { choiceDescriptions: lines } : {};
}

/**
 * A run's turn as its collaborator is shown it, from the host's own messages: the request it sent, the reply, the steps
 * and checks in plain words, a question still waiting, and how it ended. `scrub` takes the host's paths out of text.
 * Anything technical (operations, the model, the provider and where it runs, usage, diagnostics, error details,
 * recovery files) stays on the host; a request the host's AI setup stopped says only that.
 */
export function liveAiTurn(
  request: string,
  message: ChatMessage,
  status: RunStatus | null,
  scrub: (text: string) => string,
  mode: ChatMode = 'edit',
  about?: LiveAiAbout,
  keeping = false
): LiveAiTurn {
  const scrubAll = (text: string) => scrubPrivateAddresses(scrub(text));
  const s = (text: unknown, max: number) => cut(scrubAll(typeof text === 'string' ? text : ''), max);
  const questions = turnQuestions(message);
  const waiting = questions.find((q) => q.id && q.answered === undefined) ?? null;
  const r = message.result;
  return {
    runId: message.runId ?? '',
    ...(mode === 'ask' ? { ask: true as const } : {}),
    ...(questions.some((q) => grantsWider(q, q.answered)) ? { widened: true as const } : {}),
    ...(about ? { about: liveAiAbout(about, (t, max) => s(t, max)) } : {}),
    ...(questions.some((q) => typeof q.answered === 'string')
      ? {
          answers: questions
            .filter((q) => typeof q.answered === 'string')
            .slice(-ANSWERS_MAX)
            .map((q) => ({ question: s(q.text, ANSWERED_MAX), answer: s(q.answered, ANSWERED_MAX) }))
        }
      : {}),
    request: s(request, LIVE_AI_TEXT_MAX),
    reply: s(message.text, LIVE_AI_REPLY_MAX),
    status: r ? r.status : status,
    ...(keeping && !r ? { keeping: true as const } : {}),
    activities: (message.activities ?? [])
      .slice(-ACTIVITIES_MAX)
      .map((a) => ({ label: a.tool === 'provider' ? PROVIDER_STEP : s(a.label, SHORT_MAX), status: a.status })),
    question:
      !r && waiting
        ? {
            id: waiting.id!,
            text: s(waiting.text, SUMMARY_MAX),
            choices: waiting.choices.slice(0, CHOICES_MAX).map((c) => s(c, SHORT_MAX)),
            ...questionDescriptions(waiting, s),
            ...(waiting.widen ? { widen: true as const } : {}),
            ...questionImages(waiting.images, s, scrubAll)
          }
        : null,
    // A summary that only repeats the reply is not sent twice.
    result: r
      ? {
          status: r.status,
          summary: r.repair
            ? LIVE_AI_SETUP_PROBLEM
            : NOT_UNDONE.test(r.summary)
              ? // Changes it could not all put back are said in plain words, whatever ended it (a stop, a failure), and
                // never with the error that stopped the rollback, which is the host's.
                `${RAW_FAILURE.test(r.summary) ? LIVE_AI_PROVIDER_PROBLEM : s(r.summary.split(NOT_UNDONE_FROM)[0].trim(), SUMMARY_MAX)} ${LIVE_AI_NOT_UNDONE}`.trim()
              : r.status === 'failed' && RAW_FAILURE.test(r.summary)
                ? LIVE_AI_PROVIDER_PROBLEM
                : r.summary === message.text
                  ? ''
                  : guestContinue(s(r.summary, SUMMARY_MAX)),
          changes: r.changes.slice(0, CHANGES_MAX).map((c) => liveAiChange(c, s, scrubAll)),
          ...resultLocations(r.locations, s, scrubAll),
          ...(liveAiSetupFailure(r) ? { setupFailure: true as const } : {}),
          ...(r.incomplete ? { incomplete: true as const } : {})
        }
      : null
  };
}

/** The images a question offers, as a guest is sent them: library images (never a document), by ID and name. */
function questionImages(
  images: ChatImageRef[] | undefined,
  words: (text: unknown, max: number) => string,
  scrub: (text: string) => string
): { images?: LiveAiImageChoice[] } {
  const offered = (Array.isArray(images) ? images : [])
    .filter((i) => !!i && i.kind === undefined && isId(i.assetId) && scrub(i.assetId) === i.assetId)
    .slice(0, IMAGES_MAX);
  return offered.length ? { images: offered.map((i) => ({ assetId: i.assetId, name: words(i.name, SHORT_MAX) })) } : {};
}

/** The places an answer located, as a guest is sent them: only those a guest could open, and only so many. */
function resultLocations(
  list: FieldLocation[] | undefined,
  words: (text: unknown, max: number) => string,
  scrub: (text: string) => string
): { locations?: LiveAiLocation[] } {
  const sent = (Array.isArray(list) ? list : []).flatMap((l) => liveAiLocation(l, words, scrub) ?? []).slice(0, LOCATIONS_MAX);
  return sent.length ? { locations: sent } : {};
}

const RUN_STATUSES: readonly string[] = [
  'preparing',
  'running',
  'awaiting-input',
  'validating',
  'repairing',
  'stopping',
  'completed',
  'partial',
  'no-changes',
  'cancelled',
  'failed',
  'conflicted'
];
/** The statuses a turn ends with. */
export const LIVE_AI_TERMINAL: readonly RunStatus[] = ['completed', 'partial', 'no-changes', 'cancelled', 'failed', 'conflicted'];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isStatus = (v: unknown): v is RunStatus => typeof v === 'string' && RUN_STATUSES.includes(v);

/** An `ai:access` payload as the guest reads it, or null when it is not one. */
export function readAiAccess(value: unknown): LiveAiAccess | null {
  if (!isRecord(value) || typeof value.allowed !== 'boolean') return null;
  const left = value.turnsLeft;
  if (left !== null && !(Number.isSafeInteger(left) && (left as number) >= 0)) return null;
  return { allowed: value.allowed, turnsLeft: left as number | null };
}

/** An `ai:turn` payload as the guest reads it, or null when it is not one. Everything in it is checked, never trusted. */
export function readAiTurnEvent(value: unknown): LiveAiTurnEvent | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'text') {
    if (
      !isText(value.runId, 128) ||
      !value.runId ||
      !Number.isSafeInteger(value.at) ||
      (value.at as number) < 0 ||
      !isText(value.text, LIVE_AI_REPLY_MAX)
    )
      return null;
    return { kind: 'text', runId: value.runId, at: value.at as number, text: value.text };
  }
  if (value.kind !== 'turn' || !isRecord(value.turn)) return null;
  const t = value.turn;
  if (
    !isText(t.runId, 128) ||
    !t.runId ||
    !isText(t.request, LIVE_AI_TEXT_MAX + 1) ||
    !isText(t.reply, LIVE_AI_REPLY_MAX + 1) ||
    !(t.status === null || isStatus(t.status))
  )
    return null;
  if ([t.ask, t.widened, t.keeping].some((v) => v !== undefined && v !== true)) return null;
  if (t.workingMs !== undefined && !(Number.isSafeInteger(t.workingMs) && (t.workingMs as number) >= 0)) return null;
  let about: LiveAiAbout | undefined;
  if (t.about !== undefined) {
    const a = t.about;
    if (!isRecord(a) || !(a.scope === 'page' || a.scope === 'selection' || a.scope === 'site') || !isText(a.page, SHORT_MAX + 1))
      return null;
    if (
      (a.selection !== undefined && !isText(a.selection, LIVE_AI_LABEL_MAX + 1)) ||
      (a.shell !== undefined && a.shell !== 'header' && a.shell !== 'footer')
    )
      return null;
    about = {
      scope: a.scope,
      page: a.page,
      ...(typeof a.selection === 'string' ? { selection: a.selection } : {}),
      ...(a.shell ? { shell: a.shell as 'header' | 'footer' } : {})
    };
  }
  let answers: LiveAiAnswer[] | undefined;
  if (t.answers !== undefined) {
    if (
      !Array.isArray(t.answers) ||
      t.answers.length > ANSWERS_MAX ||
      !t.answers.every((a) => isRecord(a) && isText(a.question, ANSWERED_MAX + 1) && isText(a.answer, ANSWERED_MAX + 1))
    )
      return null;
    answers = (t.answers as LiveAiAnswer[]).map((a) => ({ question: a.question, answer: a.answer }));
  }
  if (!Array.isArray(t.activities) || t.activities.length > ACTIVITIES_MAX) return null;
  const activities: LiveAiActivity[] = [];
  for (const a of t.activities) {
    if (!isRecord(a) || !isText(a.label, SHORT_MAX + 1) || (a.status !== 'running' && a.status !== 'done' && a.status !== 'error'))
      return null;
    activities.push({ label: a.label, status: a.status });
  }
  let question: LiveAiQuestion | null = null;
  if (t.question !== null) {
    const q = t.question;
    if (
      !isRecord(q) ||
      !isText(q.id, 128) ||
      !q.id ||
      !isText(q.text, SUMMARY_MAX + 1) ||
      !Array.isArray(q.choices) ||
      q.choices.length > CHOICES_MAX ||
      !q.choices.every((c) => isText(c, SHORT_MAX + 1))
    )
      return null;
    if (q.widen !== undefined && q.widen !== true) return null;
    const lines = q.choiceDescriptions;
    if (
      lines !== undefined &&
      (!Array.isArray(lines) ||
        lines.length !== q.choices.length ||
        !lines.every((d) => d === null || (isText(d, SHORT_MAX + 1) && !!d)) ||
        !lines.some((d) => d))
    )
      return null;
    let images: LiveAiImageChoice[] | undefined;
    if (q.images !== undefined) {
      if (
        !Array.isArray(q.images) ||
        !q.images.length ||
        q.images.length > IMAGES_MAX ||
        !q.images.every((i) => isRecord(i) && isId(i.assetId) && isText(i.name, SHORT_MAX + 1))
      )
        return null;
      images = (q.images as LiveAiImageChoice[]).map((i) => ({ assetId: i.assetId, name: i.name }));
    }
    question = {
      id: q.id,
      text: q.text,
      choices: [...(q.choices as string[])],
      ...(lines ? { choiceDescriptions: [...(lines as (string | null)[])] } : {}),
      ...(q.widen ? { widen: true as const } : {}),
      ...(images ? { images } : {})
    };
  }
  let result: LiveAiResult | null = null;
  if (t.result !== null) {
    const r = t.result;
    if (
      !isRecord(r) ||
      !isStatus(r.status) ||
      !isText(r.summary, SUMMARY_MAX + 1) ||
      !Array.isArray(r.changes) ||
      r.changes.length > CHANGES_MAX
    )
      return null;
    const changes: LiveAiChange[] = [];
    for (const c of r.changes) {
      const change = readChange(c);
      if (!change) return null;
      changes.push(change);
    }
    let locations: LiveAiLocation[] | undefined;
    if (r.locations !== undefined) {
      if (!Array.isArray(r.locations) || !r.locations.length || r.locations.length > LOCATIONS_MAX) return null;
      locations = [];
      for (const l of r.locations) {
        const location = readLocation(l);
        if (!location) return null;
        locations.push(location);
      }
    }
    // The host's setup stopped it before it kept anything: a request that failed, with nothing changed.
    if (r.setupFailure !== undefined && (r.setupFailure !== true || r.status !== 'failed' || r.changes.length > 0)) return null;
    if (r.error !== undefined && !isText(r.error, SHORT_MAX + 1)) return null;
    if (r.incomplete !== undefined && r.incomplete !== true) return null;
    result = {
      status: r.status,
      summary: r.summary,
      changes,
      ...(locations ? { locations } : {}),
      ...(typeof r.error === 'string' ? { error: r.error } : {}),
      ...(r.setupFailure ? { setupFailure: true as const } : {}),
      ...(r.incomplete ? { incomplete: true as const } : {})
    };
  }
  return {
    kind: 'turn',
    turn: {
      runId: t.runId,
      ...(t.ask ? { ask: true as const } : {}),
      ...(t.widened ? { widened: true as const } : {}),
      ...(answers ? { answers } : {}),
      ...(about ? { about } : {}),
      request: t.request,
      reply: t.reply,
      status: t.status as RunStatus | null,
      ...(typeof t.workingMs === 'number' ? { workingMs: t.workingMs } : {}),
      ...(t.keeping ? { keeping: true as const } : {}),
      activities,
      question,
      result
    }
  };
}

/** A change as the guest reads it, or null when it is not one: its words, and a page or a shared part's element. */
function readChange(c: unknown): LiveAiChange | null {
  if (!isRecord(c) || !isText(c.label, SHORT_MAX + 1)) return null;
  if (Object.keys(c).some((k) => k !== 'label' && k !== 'pageId' && k !== 'nodeId' && k !== 'shell')) return null;
  if (c.pageId !== undefined) {
    if (!isId(c.pageId) || c.shell !== undefined || (c.nodeId !== undefined && !isId(c.nodeId))) return null;
    return { label: c.label, pageId: c.pageId, ...(c.nodeId !== undefined ? { nodeId: c.nodeId as string } : {}) };
  }
  if (c.shell !== undefined) return isShell(c.shell) && isId(c.nodeId) ? { label: c.label, nodeId: c.nodeId, shell: c.shell } : null;
  return c.nodeId === undefined ? { label: c.label } : null;
}

/**
 * A located place as the guest reads it, or null when it is not one a guest is sent. Its shape is checked here; whether
 * its setting is one the editor has, and whether this guest reaches it, is the panel's to check when it shows it.
 */
type SiteField = Extract<LocatedDestination, { kind: 'site' }>['field'];
type PageField = Extract<LocatedDestination, { kind: 'pageSeo' }>['field'];
function readLocation(l: unknown): LiveAiLocation | null {
  if (
    !isRecord(l) ||
    !Array.isArray(l.path) ||
    !l.path.length ||
    l.path.length > PATH_MAX ||
    !l.path.every((p) => isText(p, LIVE_AI_LABEL_MAX + 1))
  )
    return null;
  const path = [...(l.path as string[])];
  const d = l.destination;
  if (!isRecord(d)) return null;
  const only = (...keys: string[]) => Object.keys(d).every((k) => k === 'kind' || keys.includes(k));
  const optional = (v: unknown) => v === undefined || isId(v);
  switch (d.kind) {
    case 'site':
      return only('field') && isId(d.field) ? { destination: { kind: 'site', field: d.field as SiteField }, path } : null;
    case 'colors':
      return only('scheme', 'token') && (d.scheme === 'light' || d.scheme === 'dark') && optional(d.token)
        ? { destination: { kind: 'colors', scheme: d.scheme, ...(d.token !== undefined ? { token: d.token as string } : {}) }, path }
        : null;
    case 'pageSeo':
      return only('pageId', 'field') && isId(d.pageId) && isId(d.field)
        ? { destination: { kind: 'pageSeo', pageId: d.pageId, field: d.field as PageField }, path }
        : null;
    case 'prop': {
      const o = d.owner;
      if (!only('owner', 'nodeId', 'prop', 'itemId', 'field') || !isRecord(o) || Object.keys(o).some((k) => k !== 'kind' && k !== 'id'))
        return null;
      const owner =
        o.kind === 'page' && isId(o.id)
          ? { kind: 'page' as const, id: o.id }
          : o.kind === 'shell' && isShell(o.id)
            ? { kind: 'shell' as const, id: o.id }
            : null;
      if (
        !owner ||
        !isId(d.nodeId) ||
        !isId(d.prop) ||
        !optional(d.field) ||
        !optional(d.itemId) ||
        (d.itemId !== undefined && d.field === undefined)
      )
        return null;
      return {
        destination: {
          kind: 'prop',
          owner,
          nodeId: d.nodeId,
          prop: d.prop,
          ...(d.itemId !== undefined ? { itemId: d.itemId as string } : {}),
          ...(d.field !== undefined ? { field: d.field as string } : {})
        },
        path
      };
    }
    default:
      return null;
  }
}
