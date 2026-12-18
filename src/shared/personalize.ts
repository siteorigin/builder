import type { EditOperation } from './ops';
import type { LocalStudent } from './ai-students';
import type { GraphNode, LinkValue, ProjectState } from './types';
import { isUntouchedStarterPart, starterPartKey, type StarterPart } from './starter-parts';
import { IDENTITY_LIMITS, checkEmail, checkTelephone } from './site-identity';

/**
 * Personalize with AI (#4996): a quick brief on a new starter, answered on this computer by the offline editor
 * (#6993) or the model bundled with the app (#128), and no other, that writes the home page's lead section
 * in the author's own business's words. What it reads and writes, and how a reply is checked, are here; main asks the
 * model (src/main/personalize.ts) and the editor shows the card and makes the edit (panels/PersonalizeCard.tsx).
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
  /** The fine-tune the editor can use directly. Only present while the weights are ready. */
  target?: LocalStudent;
  /** The context actually allocated for this load. */
  windowTokens?: number;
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

/**
 * What a draft rewrites (#5507). `hero`: the home page's opening alone. `site`: every section, page's search settings
 * and shared header and footer the kit made that still holds only the kit's words.
 */
export type PersonalizeScope = 'hero' | 'site';

/** A request for a draft: for the opening `opening`, of the project at `revision`. */
export interface PersonalizeRequest extends PersonalizeBrief {
  requestId: string;
  opening: string;
  revision: number;
  /** The home page's opening when not given. */
  scope?: PersonalizeScope;
}

/** How far a whole-site draft has got: the parts of the site drafted so far, of `total`. */
export interface PersonalizeProgress {
  requestId: string;
  done: number;
  total: number;
}

/** The business's own contact details, given with a whole-site draft: never sent to the model, set in Site details. */
export interface PersonalizeContact {
  email?: string;
  phone?: string;
  address?: string;
}

/** One piece of a section's words a whole-site draft rewrote: a property, or one field of a list item. */
export interface SiteFieldDraft {
  prop: string;
  itemId?: string;
  field?: string;
  /** Text, or a rich text's paragraphs. */
  value: string | string[];
}

/** A section, or the shared header or footer, with the words a whole-site draft wrote for it. */
export interface SiteSectionDraft {
  part: Extract<StarterPart, { kind: 'section' | 'shell' }>;
  /** The placement the words are written into. */
  nodeId: string;
  fields: SiteFieldDraft[];
}

/** A page's search title and description, as a whole-site draft wrote them. */
export interface SiteSeoDraft {
  pageId: string;
  seoTitle?: string;
  description?: string;
}

/**
 * Why parts of the site were left as they are: `edited`, changed since the kit made them, so the author's own; `details`,
 * a section whose words are facts only the author has (testimonials, team members, figures, questions and answers);
 * `failed`, the model's words for it couldn't be used.
 */
export interface SiteSkips {
  edited: number;
  details: number;
  failed: number;
}

/** The site's contact details in Site details, as the card sets them. */
export interface SiteContact {
  email?: string;
  telephone?: string;
  address?: string;
}

/** A whole-site draft: what it wrote, for the site under the name it was written with, and what it left. */
export interface SiteDraft {
  name: string;
  sections: SiteSectionDraft[];
  seo: SiteSeoDraft[];
  skipped: SiteSkips;
}

/**
 * `unavailable`: the bundled model isn't ready (warming up, stopped, or not on this computer), so nothing was sent or
 * the answer was lost with it. `changed`: the project is no longer as the request found it. `invalid`: the model's
 * reply couldn't be used. `cancelled`: stopped, or the project closed.
 */
export type PersonalizeResult =
  | { ok: true; draft: PersonalizeDraft; target: PersonalizeTarget; revision: number }
  | { ok: true; site: SiteDraft; revision: number }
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
  /** The contact details given for a whole-site draft, kept for a retry. */
  email?: string;
  phone?: string;
  address?: string;
  /** What Site details held for each contact detail given, as the brief last took it (#6974): see ContactBase. */
  contactBase?: ContactBase;
  /** What Site details held for each, as the card last saw it: a change made while it couldn't see is the author's. */
  contactSeen?: PersonalizeContact;
}

/**
 * For each contact detail given in the brief, what Site details held when the author last entered it there, or chose to
 * use it over what Site details holds: '' when it held none (#6974). Null once Site details has been seen to change since
 * by anything but the card's own whole-site draft, its Undo or its Redo: by hand, the assistant, a collaborator, even back
 * again (a detail set and then cleared there is a deliberate clear). A detail is set from the brief only while Site
 * details still holds its base, so one the author changed there since, before the draft or while it was written, is
 * theirs. With none, it is never set.
 */
export type ContactBase = Partial<Record<ContactKey, string | null>>;

/** The label of a whole-site draft's History entry: how the card knows its own change to Site details from the author's. */
export const PERSONALIZE_SITE_LABEL = 'Personalize with AI: whole site';

/** What the card reads of a project's snapshot to see who changed Site details. */
export interface ContactView {
  state: ProjectState;
  history: { entries: ReadonlyArray<{ id: string; label: string; applied: boolean }> };
}

/** How long each contact detail the card takes may be, in characters. */
export const PERSONALIZE_CONTACT_MAX = 200;
/** How long a contact detail Site details holds may be, in characters (its address, the longest it takes). */
export const PERSONALIZE_CONTACT_BASE_MAX = IDENTITY_LIMITS.address;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The contact details the card takes, by the names it keeps them under. */
export const CONTACT_KEYS = ['email', 'phone', 'address'] as const;
export type ContactKey = (typeof CONTACT_KEYS)[number];
/** Where Site details keeps each of them. */
const SITE_KEY: Record<ContactKey, keyof SiteContact> = { email: 'email', phone: 'telephone', address: 'address' };

/** The record as kept, with anything not its own left out. */
export function readPersonalizeRecord(v: unknown): PersonalizeRecord | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const out: PersonalizeRecord = {};
  if (r.closed === true) out.closed = true;
  if (r.drafted === true) out.drafted = true;
  if (typeof r.doing === 'string') out.doing = r.doing.slice(0, PERSONALIZE_ANSWER_MAX);
  if (typeof r.next === 'string') out.next = r.next.slice(0, PERSONALIZE_ANSWER_MAX);
  for (const k of CONTACT_KEYS) if (typeof r[k] === 'string') out[k] = (r[k] as string).slice(0, PERSONALIZE_CONTACT_MAX);
  const base = r.contactBase && typeof r.contactBase === 'object' ? (r.contactBase as Record<string, unknown>) : null;
  if (base) {
    const kept: ContactBase = {};
    // Never cut short: a base that no longer matches what Site details holds would keep the detail from being set.
    for (const k of CONTACT_KEYS)
      if (base[k] === null || (typeof base[k] === 'string' && base[k].length <= PERSONALIZE_CONTACT_BASE_MAX)) kept[k] = base[k];
    if (Object.keys(kept).length) out.contactBase = kept;
  }
  const seen = r.contactSeen && typeof r.contactSeen === 'object' ? (r.contactSeen as Record<string, unknown>) : null;
  if (seen) {
    const kept: PersonalizeContact = {};
    for (const k of CONTACT_KEYS) if (typeof seen[k] === 'string' && seen[k].length <= PERSONALIZE_CONTACT_BASE_MAX) kept[k] = seen[k];
    if (Object.keys(kept).length) out.contactSeen = kept;
  }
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
export function linkWords(state: ProjectState, link: LinkValue): string {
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

/**
 * Whether a draft may write over the home page's opening (`target`): always on a starter whose parts aren't marked,
 * and on one whose parts are, only while that section is still as its kit made it (#6816), so a heading the author
 * rewrote is never written over.
 */
export function openingStillStarter(state: ProjectState, target: Pick<PersonalizeTarget, 'pageId' | 'nodeId'>): boolean {
  const marks = state.manifest.starterParts;
  if (!marks || typeof marks !== 'object' || !Object.keys(marks).length) return true;
  return isUntouchedStarterPart(state, { kind: 'section', pageId: target.pageId, nodeId: target.nodeId });
}

/** The language the home page is written in, as a code. */
export function personalizeLanguage(state: ProjectState, pageId: string): string {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  return page?.language || state.site.language || 'en';
}

/** Text a field can take: one line, its spacing evened out, and any quotes the model wrapped it in taken off. */
export function cleanField(v: unknown): string {
  return str(v)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["“”'‘’]+(.*?)["“”'‘’]+$/u, '$1')
    .trim();
}

const THINK_END = '</think>';

/**
 * The JSON object a model's reply answers with, after any finished thinking (in a code fence or not); a string says
 * why the reply can't be used.
 */
export function readReplyObject(reply: string): Record<string, unknown> | string {
  // A reply that is just the answer is read as it is, so a tag inside the answer's own words is left alone. Otherwise
  // thinking comes first (its opening tag may have been in the prompt), and the answer is what follows it.
  const whole = readObject(reply.trim());
  if (typeof whole !== 'string') return whole;
  const thought = reply.indexOf(THINK_END);
  if (thought < 0) return reply.trim().startsWith('<think>') ? 'The reply ended before its answer.' : whole;
  const after = reply.slice(thought + THINK_END.length).trim();
  // Thinking that never finished: whatever it drafted along the way is not the answer.
  if (after.startsWith('<think>')) return 'The reply ended before its answer.';
  return readObject(after);
}

/**
 * The draft in a model's reply, checked: after any finished thinking, the reply is one JSON object (in a code fence or
 * not) with every field the target writes, each one line of text within its limit; the eyebrow may be left out. A
 * string says why the reply can't be used.
 */
export function readPersonalizeDraft(reply: string, target: PersonalizeTarget): PersonalizeDraft | string {
  const answer = readReplyObject(reply);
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

// ---------------------------------------------------------------------------
// The whole site (#5507)
// ---------------------------------------------------------------------------

const ownerOf = (part: SiteSectionDraft['part']) =>
  part.kind === 'shell' ? ({ kind: 'shell', id: part.part } as const) : ({ kind: 'page', id: part.pageId } as const);

/** A rich text's paragraphs, as the blocks it stores. */
const paragraphs = (lines: string[]) => lines.map((text) => ({ type: 'p', spans: [{ text }] }));

/** What a whole-site draft changed, as its summary says it. */
export interface SiteSummary {
  /** Sections rewritten on each page, by its title, in the site's order. */
  pages: Array<{ title: string; sections: number }>;
  header: boolean;
  footer: boolean;
  /** Pages whose search title or description was written. */
  seo: number;
  contact: boolean;
  /** Contact details given that Site details holds newer ones of, kept as they are (#6974). */
  kept: ContactKey[];
  skipped: SiteSkips;
}

/**
 * The edit that writes a whole-site draft into the project as it is now (`state`): one batch, one Undo. Each part is
 * written only while it is still exactly as the kit made it, so an author's edit made while the draft was written keeps
 * that part theirs; the contact details given are set in Site details, which carries them to every place still showing
 * the sample ones, each only while Site details still holds what it did when the author entered it in the brief (`base`,
 * #6974), so a detail changed there since, before the draft was asked for or while it was written, is kept. Null when
 * the site has been renamed meanwhile (the words name it as it was called).
 */
export function personalizeSitePlan(
  state: ProjectState,
  draft: SiteDraft,
  contact: PersonalizeContact = {},
  base: ContactBase = {}
): { operations: EditOperation[]; summary: SiteSummary; contact: SiteContact } | null {
  if (state.site.name !== draft.name) return null;
  const operations: EditOperation[] = [];
  const skipped = { ...draft.skipped };
  const byPage = new Map<string, number>();
  let header = false;
  let footer = false;
  // A part asked for in several requests (a long section, the footer's placements) is one part, changed or not.
  const changed = new Set<string>();
  const counted = new Set<string>();
  for (const d of draft.sections) {
    if (!d.fields.length) continue;
    const key = starterPartKey(d.part);
    if (changed.has(key)) continue;
    if (!isUntouchedStarterPart(state, d.part)) {
      changed.add(key);
      skipped.edited++;
      continue;
    }
    const owner = ownerOf(d.part);
    for (const f of d.fields)
      operations.push({
        type: 'instance.setProp',
        owner,
        nodeId: d.nodeId,
        prop: f.prop,
        ...(f.itemId !== undefined ? { itemId: f.itemId } : {}),
        ...(f.field !== undefined ? { field: f.field } : {}),
        value: Array.isArray(f.value) ? paragraphs(f.value) : f.value
      });
    if (d.part.kind === 'shell') {
      if (d.part.part === 'header') header = true;
      else footer = true;
    } else if (!counted.has(key)) byPage.set(d.part.pageId, (byPage.get(d.part.pageId) ?? 0) + 1);
    counted.add(key);
  }
  let seo = 0;
  for (const d of draft.seo) {
    if (d.seoTitle === undefined && d.description === undefined) continue;
    if (!isUntouchedStarterPart(state, { kind: 'seo', pageId: d.pageId })) {
      skipped.edited++;
      continue;
    }
    operations.push({
      type: 'page.update',
      pageId: d.pageId,
      ...(d.seoTitle !== undefined ? { seoTitle: d.seoTitle } : {}),
      ...(d.description !== undefined ? { description: d.description } : {})
    });
    seo++;
  }
  const { identity, kept } = contactPlan(state, contact, base);
  if (Object.keys(identity).length) operations.push({ type: 'site.update', identity });
  const pages = state.site.pageOrder.flatMap((id) =>
    byPage.has(id) && Object.hasOwn(state.pages, id) ? [{ title: state.pages[id].title, sections: byPage.get(id)! }] : []
  );
  return {
    operations,
    summary: { pages, header, footer, seo, contact: Object.keys(identity).length > 0, kept, skipped },
    contact: identity
  };
}

/**
 * The contact details a whole-site draft sets in Site details, and those it keeps there (#6974): each given detail is set
 * only while Site details still holds its base (ContactBase), so one the author changed or cleared there since is theirs.
 * One Site details won't take is left out of both: the brief says so before the draft is asked for, unless it is kept.
 */
export function contactPlan(
  state: ProjectState,
  contact: PersonalizeContact,
  base: ContactBase
): { identity: SiteContact; kept: ContactKey[] } {
  const given = contactIdentity(contact) ?? {};
  const now = siteContact(state);
  const identity: SiteContact = {};
  const kept: ContactKey[] = [];
  for (const k of CONTACT_KEYS) {
    const site = SITE_KEY[k];
    const value = given[site];
    if (!value) continue;
    const was = base[k];
    if (typeof was !== 'string' || (now[site] ?? '') !== was) {
      if (now[site] !== value) kept.push(k);
      continue;
    }
    if ((k === 'email' && !checkEmail(value).ok) || (k === 'phone' && !checkTelephone(value).ok)) continue;
    // Set again even when Site details already holds it: the sample details still on the site follow it.
    identity[site] = value;
  }
  return { identity, kept };
}

/** What Site details holds for a detail, as a base: one too long to keep whole can't be compared, so it counts as changed. */
export const contactBaseValue = (value: string): string | null => (value.length > PERSONALIZE_CONTACT_BASE_MAX ? null : value);

/**
 * Whether the step between two snapshots was the card's own whole-site draft, its Undo or its Redo, and nothing else: one
 * of its History entries was written, undone or redone, and no other entry moved with it. A jump through History that
 * takes the author's steps too is the author's: what it changes is kept, unless they choose the brief's detail.
 */
function ownDraftAlone(was: ContactView, now: ContactView): boolean {
  const before = new Map(was.history.entries.map((e) => [e.id, e.applied]));
  const moved = now.history.entries.filter((e) => (before.has(e.id) ? before.get(e.id) !== e.applied : e.applied));
  return moved.length > 0 && moved.every((e) => e.label === PERSONALIZE_SITE_LABEL);
}

/**
 * The base once the project has gone from snapshot `was` to `now` (#6974): each detail given whose Site details value
 * changed between them is marked changed for good, unless the step was the card's own whole-site draft, its Undo or its
 * Redo alone (ownDraftAlone). The same object when none is.
 */
export function noticeContactChanges(was: ContactView, now: ContactView, contact: PersonalizeContact, base: ContactBase): ContactBase {
  const given = contactIdentity(contact) ?? {};
  const changed = CONTACT_KEYS.filter(
    (k) => given[SITE_KEY[k]] && typeof base[k] === 'string' && siteContactOf(was.state, k) !== siteContactOf(now.state, k)
  );
  if (!changed.length || ownDraftAlone(was, now)) return base;
  return { ...base, ...Object.fromEntries(changed.map((k) => [k, null])) };
}

/**
 * The base as Site details is when the card starts watching it (#6974), for changes it couldn't see: made before it was
 * shown, or on disk while the project was closed. Each detail given whose Site details value is not what the card last
 * saw there (`seen`, the card's own drafts and their Undo included) is marked changed; with nothing seen, one that is
 * neither its base nor the detail itself (as the card's own draft leaves it). The same object when none is.
 */
export function settleContactBase(
  state: ProjectState,
  contact: PersonalizeContact,
  base: ContactBase,
  seen: PersonalizeContact = {}
): ContactBase {
  const given = contactIdentity(contact) ?? {};
  const changed = CONTACT_KEYS.filter((k) => {
    const value = given[SITE_KEY[k]];
    const now = siteContactOf(state, k);
    if (!value || typeof base[k] !== 'string') return false;
    const last = seen[k];
    return last !== undefined ? now !== last : now !== base[k] && now !== value;
  });
  return changed.length ? { ...base, ...Object.fromEntries(changed.map((k) => [k, null])) } : base;
}

/** What Site details holds now for each contact detail given, as the card last saw it (#6974): '' for nothing. */
export function contactSeen(state: ProjectState, contact: PersonalizeContact): PersonalizeContact {
  const given = contactIdentity(contact) ?? {};
  // One too long to keep whole is left out: its base is already marked changed (contactBaseValue).
  return Object.fromEntries(
    CONTACT_KEYS.flatMap((k) => {
      const now = siteContactOf(state, k);
      return given[SITE_KEY[k]] && now.length <= PERSONALIZE_CONTACT_BASE_MAX ? [[k, now]] : [];
    })
  );
}

/** What Site details holds now for one contact detail, by the card's name for it: '' for nothing. */
export function siteContactOf(state: ProjectState, k: ContactKey): string {
  return siteContact(state)[SITE_KEY[k]] ?? '';
}

/** The site's contact details in Site details now. */
export function siteContact(state: ProjectState): SiteContact {
  const id = state.site.identity;
  const out: SiteContact = {};
  for (const k of ['email', 'telephone', 'address'] as const) if (typeof id?.[k] === 'string' && id[k]) out[k] = id[k];
  return out;
}

/** The contact details given, as Site details takes them; null when none was. */
export function contactIdentity(contact: PersonalizeContact): SiteContact | null {
  const email = contact.email?.trim();
  // As Site details keeps them: a detail it already holds is one this sets.
  const telephone = contact.phone?.replace(/\s+/g, ' ').trim();
  const address = contact.address?.replace(/\s+/g, ' ').trim();
  if (!email && !telephone && !address) return null;
  return { ...(email ? { email } : {}), ...(telephone ? { telephone } : {}), ...(address ? { address } : {}) };
}

/** That the contact details given and changed in Site details since were left as they are there (#6974). */
export function keptContactText(kept: readonly ContactKey[]): string {
  return `Kept the ${inWords(kept.map((k) => CONTACT_WORDS[k]))} you changed in Site details.`;
}

/** Each contact detail, as a sentence names it. */
export const CONTACT_WORDS: Record<ContactKey, string> = { email: 'email', phone: 'phone number', address: 'address' };

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "A, B and C". */
const inWords = (items: string[]) => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/**
 * What a whole-site draft did, in a sentence or two: the sections it rewrote and where, the header and footer, the
 * search settings and the contact details; then what it left as it was, and why.
 */
export function siteSummaryText(summary: SiteSummary): string {
  const sections = summary.pages.reduce((n, p) => n + p.sections, 0);
  const done: string[] = [];
  if (sections)
    done.push(
      summary.pages.length === 1
        ? `${count(sections, 'section')} on ${summary.pages[0].title}`
        : `${count(sections, 'section')} on ${summary.pages.length} pages`
    );
  if (summary.header && summary.footer) done.push('the header and footer');
  else if (summary.header) done.push('the header');
  else if (summary.footer) done.push('the footer');
  if (summary.seo) done.push(`${summary.seo === 1 ? 'one page’s' : `${summary.seo} pages’`} search settings`);
  const said: string[] = [];
  if (done.length) said.push(`Rewrote ${inWords(done)}.`);
  if (summary.contact) said.push('Your contact details are set in Site details.');
  if (summary.kept.length) said.push(keptContactText(summary.kept));
  const { edited, details, failed } = summary.skipped;
  const left: string[] = [];
  if (edited) left.push(`${count(edited, 'part')} you had already changed`);
  if (details)
    left.push(`${count(details, 'section')} that need${details === 1 ? 's' : ''} your own details, such as testimonials or team members`);
  if (failed) left.push(`${count(failed, 'part')} the AI couldn’t write`);
  if (left.length) said.push(`Left as ${left.length === 1 && edited + details + failed === 1 ? 'it was' : 'they were'}: ${inWords(left)}.`);
  return said.join(' ') || 'Nothing needed rewriting.';
}
