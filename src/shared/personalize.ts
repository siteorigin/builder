import type { EditOperation } from './ops';
import type { GraphNode, LinkValue, ProjectState } from './types';

/**
 * Personalize with AI (#4996): a quick brief on a new starter, answered by the model bundled with the app on this
 * computer (#128) and no other, that writes the home page's lead section in the author's own business's words. What it
 * reads and writes, and how a reply is checked, are here; main asks the model (src/main/personalize.ts) and the editor
 * shows the card and makes the edit (panels/PersonalizeCard.tsx).
 */

/**
 * The model bundled with the app, as main reports it. `ready`: running on this computer and answering. `warming`:
 * starting, or loading the model. `unavailable`: not on this computer, stopped or failed. A server set up as the
 * `local` provider in Settings is never this model, wherever it runs.
 */
export type BundledModelState = 'unavailable' | 'warming' | 'ready';

export interface BundledModelStatus {
  state: BundledModelState;
  /** The model's name, while main knows it. */
  model?: string;
}

/** The fields of the lead section a draft writes, in the order the card and the prompt name them. */
export const PERSONALIZE_FIELDS = ['eyebrow', 'heading', 'lead', 'primaryLabel'] as const;
export type PersonalizeField = (typeof PERSONALIZE_FIELDS)[number];
/** The fields every draft writes. The eyebrow is optional: asked for only where the section shows one (see fields). */
const REQUIRED: readonly PersonalizeField[] = ['heading', 'lead', 'primaryLabel'];

/** How long each field a draft writes may be, in characters. */
export const PERSONALIZE_LIMITS: Record<PersonalizeField, number> = { eyebrow: 60, heading: 90, lead: 240, primaryLabel: 32 };
/** How long each answer to the brief may be, in characters. */
export const PERSONALIZE_ANSWER_MAX = 400;

/** The home page's lead section, as a draft rewrites it. */
export interface PersonalizeTarget {
  pageId: string;
  nodeId: string;
  /** What the section says now in each field it writes (placement value, else its design's default). */
  current: Partial<Record<PersonalizeField, string>>;
  /** Where its main button leads, in words, so its label never promises something else. */
  leadsTo: string;
  /**
   * The fields a draft writes: the headline, supporting text and main button always; the eyebrow too only while the
   * site is still exactly as its starter made it (the starter's own, such as "Interior design studio", would contradict
   * the new words), so a label the author wrote is never replaced. A reply may leave the eyebrow out: it stays as it is.
   */
  fields: PersonalizeField[];
}

export type PersonalizeDraft = Partial<Record<PersonalizeField, string>>;

/** What the author answered: their business, and what visitors should do next. */
export interface PersonalizeBrief {
  doing: string;
  next: string;
}

/** A request for a draft: for the opening `opening`, of the project at `revision`. */
export interface PersonalizeRequest extends PersonalizeBrief {
  requestId: string;
  opening: string;
  revision: number;
}

/**
 * `unavailable`: the bundled model isn't ready (warming up, stopped, or not on this computer), so nothing was sent or
 * the answer was lost with it. `changed`: the project is no longer as the request found it. `invalid`: the model's
 * reply couldn't be used. `cancelled`: stopped, or the project closed.
 */
export type PersonalizeResult =
  | { ok: true; draft: PersonalizeDraft; target: PersonalizeTarget; revision: number }
  | { ok: false; reason: 'unavailable' | 'changed' | 'invalid' | 'cancelled' | 'failed'; message: string };

/** What a project keeps of its card, in its workspace state (never in the site). */
export interface PersonalizeRecord {
  /** Closed for good: dismissed, or done with. */
  closed?: boolean;
  /** The answers written so far, kept for a retry. */
  doing?: string;
  next?: string;
  /** A draft was written with them: the card isn't offered again on reopening, though the answers stay for its Undo. */
  drafted?: boolean;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The record as kept, with anything not its own left out. */
export function readPersonalizeRecord(v: unknown): PersonalizeRecord | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const out: PersonalizeRecord = {};
  if (r.closed === true) out.closed = true;
  if (r.drafted === true) out.drafted = true;
  if (typeof r.doing === 'string') out.doing = r.doing.slice(0, PERSONALIZE_ANSWER_MAX);
  if (typeof r.next === 'string') out.next = r.next.slice(0, PERSONALIZE_ANSWER_MAX);
  return out;
}

/** A placement's value of a string property: its own, else its design's default; undefined when the design has none. */
function shownString(state: ProjectState, node: Extract<GraphNode, { kind: 'instance' }>, prop: string): string | undefined {
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  const spec = def && Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  if (!spec || spec.type !== 'string') return undefined;
  return str(Object.hasOwn(node.props, prop) ? node.props[prop] : spec.default);
}

function shownLink(state: ProjectState, node: Extract<GraphNode, { kind: 'instance' }>, prop: string): LinkValue | undefined {
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  const spec = def && Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  if (!spec || spec.type !== 'link') return undefined;
  const v = Object.hasOwn(node.props, prop) ? node.props[prop] : spec.default;
  return v && typeof v === 'object' && typeof (v as LinkValue).type === 'string' ? (v as LinkValue) : undefined;
}

/** Where a link leads, in words a model can write a button for. */
function linkWords(state: ProjectState, link: LinkValue): string {
  const t = link.target;
  switch (link.type) {
    case 'page': {
      const p = Object.hasOwn(state.pages, t) ? state.pages[t] : undefined;
      return p ? `the site's “${p.title}” page` : 'another page of the site';
    }
    case 'collection': {
      const c = Object.hasOwn(state.collections, t) ? state.collections[t] : undefined;
      return c ? `the site's list of ${c.settings.name}` : 'a list on the site';
    }
    case 'email':
      return 'an email to the business';
    case 'tel':
      return 'a phone call to the business';
    case 'url':
      return `the web address ${t}`;
    case 'anchor':
      return 'a section further down the home page';
    default:
      return 'another part of the site';
  }
}

/**
 * The home page's lead section, when a draft can be offered for it: the first section on the page, with a heading, a
 * line of supporting text and a main button that leads somewhere, each a plain text property. Undefined otherwise (a
 * blank site, a home page that opens with something else). With `eyebrow`, the draft rewrites the section's eyebrow
 * too, where it shows one.
 */
export function personalizeTarget(state: ProjectState, opts: { eyebrow?: boolean } = {}): PersonalizeTarget | undefined {
  const pageId = state.site.homePageId;
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  const id = page?.rootIds[0];
  const node = id && Object.hasOwn(page.nodes, id) ? page.nodes[id] : undefined;
  if (!page || !id || node?.kind !== 'instance') return undefined;
  const current: PersonalizeTarget['current'] = {};
  for (const f of PERSONALIZE_FIELDS) {
    const v = shownString(state, node, f);
    if (v === undefined || (f === 'eyebrow' && !v.trim())) continue;
    current[f] = v;
  }
  if (REQUIRED.some((f) => !current[f]?.trim())) return undefined;
  const link = shownLink(state, node, 'primaryLink');
  if (!link || link.type === 'none' || !link.target) return undefined;
  const fields = PERSONALIZE_FIELDS.filter((f) => current[f] !== undefined && (f !== 'eyebrow' || !!opts.eyebrow));
  return { pageId, nodeId: id, current, leadsTo: linkWords(state, link), fields };
}

/** The language the home page is written in, as a code. */
export function personalizeLanguage(state: ProjectState, pageId: string): string {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  return page?.language || state.site.language || 'en';
}

/** Text a field can take: one line, its spacing evened out, and any quotes the model wrapped it in taken off. */
function cleanField(v: unknown): string {
  return str(v)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["“”'‘’]+(.*?)["“”'‘’]+$/u, '$1')
    .trim();
}

const THINK_END = '</think>';

/**
 * The draft in a model's reply, checked: after any finished thinking, the reply is one JSON object (in a code fence or
 * not) with every field the target writes, each one line of text within its limit; the eyebrow may be left out. A
 * string says why the reply can't be used.
 */
export function readPersonalizeDraft(reply: string, target: PersonalizeTarget): PersonalizeDraft | string {
  // A reply that is just the answer is read as it is, so a tag inside the answer's own words is left alone. Otherwise
  // thinking comes first (its opening tag may have been in the prompt), and the answer is what follows it.
  const whole = readObject(reply.trim());
  if (typeof whole !== 'string') return fieldsOf(whole, target);
  const thought = reply.indexOf(THINK_END);
  if (thought < 0) return reply.trim().startsWith('<think>') ? 'The reply ended before its answer.' : whole;
  const after = reply.slice(thought + THINK_END.length).trim();
  // Thinking that never finished: whatever it drafted along the way is not the answer.
  if (after.startsWith('<think>')) return 'The reply ended before its answer.';
  const answer = readObject(after);
  return typeof answer === 'string' ? answer : fieldsOf(answer, target);
}

/** One JSON object, alone or in one code fence, else why not. */
function readObject(reply: string): Record<string, unknown> | string {
  let text = reply;
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(text);
  if (fenced) text = fenced[1];
  if (!text.startsWith('{') || !text.endsWith('}')) return 'The reply wasn’t only the draft, as one JSON object.';
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'The reply’s draft could not be read.';
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'The reply’s draft could not be read.';
  return parsed as Record<string, unknown>;
}

function fieldsOf(parsed: Record<string, unknown>, target: PersonalizeTarget): PersonalizeDraft | string {
  const draft: PersonalizeDraft = {};
  for (const f of target.fields) {
    const v = cleanField(parsed[f]);
    if (!v && f === 'eyebrow') continue;
    if (!v) return `The draft left out the ${f}.`;
    if (v.length > PERSONALIZE_LIMITS[f]) return `The draft’s ${f} is too long.`;
    draft[f] = v;
  }
  return draft;
}

/** The edit that writes a draft into the lead section: one batch, one Undo. */
export function personalizeOps(target: PersonalizeTarget, draft: PersonalizeDraft): EditOperation[] {
  return target.fields
    .filter((f) => draft[f] !== undefined)
    .map((f) => ({
      type: 'instance.setProp' as const,
      owner: { kind: 'page' as const, id: target.pageId },
      nodeId: target.nodeId,
      prop: f,
      value: draft[f]
    }));
}

/** Whether the lead section still says what it said when the draft was asked for (whichever fields a draft writes). */
export function sameTarget(a: PersonalizeTarget, b: PersonalizeTarget | undefined): boolean {
  if (!b || a.pageId !== b.pageId || a.nodeId !== b.nodeId) return false;
  return PERSONALIZE_FIELDS.every((f) => a.current[f] === b.current[f]);
}
