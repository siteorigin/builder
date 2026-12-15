import {
  PERSONALIZE_LIMITS,
  cleanField,
  readPersonalizeDraft,
  readReplyObject,
  type SiteFieldDraft,
  type SiteSeoDraft,
  type PersonalizeBrief,
  type PersonalizeDraft,
  type PersonalizeField,
  type PersonalizeTarget
} from '@shared/personalize';
import type { AgentModelAdapter, CanonicalItem } from './types';
import { SEO_DESCRIPTION_MAX, SEO_TITLE_MAX, type SiteJob, type SiteSeoJob } from '@pipeline/personalize-site';

/**
 * Personalize with AI (#4996): one small request, with no tools, asking the bundled model for the words of the home
 * page's lead section from the author's quick brief. The reply is a JSON object, checked field by field
 * (readPersonalizeDraft); one that can't be used is asked for once more, saying why.
 */

const NAMES: Record<PersonalizeField, string> = {
  eyebrow: 'a short label shown above the headline',
  heading: 'the headline',
  lead: 'one or two sentences of supporting text under the headline',
  primaryLabel: 'the main button’s label'
};

const SYSTEM = [
  'You write the opening words of a small business website’s home page, from what its owner says about it.',
  'Say what this business does and for whom, with the owner’s own details, so the words fit this business and no other. Use only facts the owner gave: invent no prices, awards, years, places or claims.',
  'Reply with one JSON object and nothing else: no code fence, no commentary.'
].join('\n');

/** The longest reply a draft needs, with room for a model that thinks before it answers. */
const MAX_OUTPUT_TOKENS = 1024;
const ATTEMPTS = 2;

export interface PersonalizeInput {
  /** The site's name, as the project was named. */
  name: string;
  /** The language the home page is written in, as a code. */
  language: string;
  brief: PersonalizeBrief;
  target: PersonalizeTarget;
}

export type PersonalizeDraftResult =
  { ok: true; draft: PersonalizeDraft } | { ok: false; reason: 'invalid' | 'cancelled' | 'failed'; message: string };

/** The request's one message: the business, the brief, what the section says now and the fields to write. */
export function personalizePrompt(input: PersonalizeInput): string {
  const { name, language, brief, target } = input;
  const { fields } = target;
  // Each field's length, never its words: the starter's words are another business's, and its fields' names say what
  // each is for (docs/site-copy.md). Counted as the draft's limits are (fieldsOf), so the two agree.
  const now = fields.map((f) => `- ${f}: ${(target.current[f] ?? '').length} characters`).join('\n');
  const want = fields.map((f) => `- "${f}": ${NAMES[f]}, at most ${PERSONALIZE_LIMITS[f]} characters`).join('\n');
  return [
    `Business name: ${JSON.stringify(name)}`,
    `What they do, and for whom: ${JSON.stringify(brief.doing.trim())}`,
    `What visitors should do next: ${JSON.stringify(brief.next.trim())}`,
    '',
    'The home page’s opening section was written for another business. Its fields are now this long:',
    now,
    '',
    `Its main button leads to ${target.leadsTo}, so its label must fit that.`,
    '',
    `Write in the language with the code "${language}". Reply with a JSON object with exactly these keys:`,
    want
  ].join('\n');
}

/**
 * Ask the model for a draft, checked against `input.target`. `current` false (the project closed meanwhile) asks
 * nothing more.
 */
export async function draftPersonalization(
  adapter: AgentModelAdapter,
  model: string,
  input: PersonalizeInput,
  signal: AbortSignal,
  current: () => boolean = () => true
): Promise<PersonalizeDraftResult> {
  const cancelled = { ok: false, reason: 'cancelled', message: 'Canceled' } as const;
  const items: CanonicalItem[] = [{ kind: 'user', text: personalizePrompt(input) }];
  const maxOutputTokens = Math.min(adapter.capabilities().maxOutputTokens, MAX_OUTPUT_TOKENS);
  let problem = '';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    if (signal.aborted || !current()) return cancelled;
    let text = '';
    let failed: string | null = null;
    for await (const ev of adapter.streamTurn({ model, system: SYSTEM, tools: [], maxOutputTokens, items, once: true }, signal)) {
      if (ev.type === 'done') {
        text = ev.text;
        if (ev.stopReason !== 'end' || ev.toolCalls.length) failed = 'The model did not finish its reply.';
      } else if (ev.type === 'error') {
        if (ev.code === 'cancelled') return cancelled;
        failed = ev.message;
      }
    }
    if (signal.aborted) return cancelled;
    if (failed) return { ok: false, reason: 'failed', message: failed };
    const draft = readPersonalizeDraft(text, input.target);
    if (typeof draft !== 'string') return { ok: true, draft };
    problem = draft;
    items.push(
      { kind: 'assistant', text, toolCalls: [] },
      { kind: 'user', text: `${draft} Reply again with only the JSON object, every key filled in.` }
    );
  }
  return { ok: false, reason: 'invalid', message: problem };
}

// ---------------------------------------------------------------------------
// The whole site (#5507): one small request for each section, and for each page's search settings
// ---------------------------------------------------------------------------

const SITE_SYSTEM = [
  'You rewrite the sample words of a small business website, written for another business, for its owner’s own business.',
  'Say what this business does and for whom, with the owner’s own details, so the words fit this business and no other; the current words show only what each field is for and how long it can be. Use only facts the owner gave: invent no names, numbers, prices, places, dates, durations, awards, quotes or claims.',
  'Reply with one JSON object and nothing else: no code fence, no commentary.'
].join('\n');

/** The longest reply one section's words need, with room for a model that thinks before it answers. */
const SITE_OUTPUT_TOKENS = 2048;

/** What a whole-site request is written for: the business, its brief, and the site's name as the words should give it. */
export interface SiteInput {
  name: string;
  brief: PersonalizeBrief;
}

export type SiteAskResult<T> = { ok: true; value: T } | { ok: false; reason: 'invalid' | 'cancelled' | 'failed'; message: string };

const briefLines = ({ name, brief }: SiteInput) => [
  `Business name: ${JSON.stringify(name)}`,
  `What they do, for whom and where: ${JSON.stringify(brief.doing.trim())}`,
  `What visitors should do next: ${JSON.stringify(brief.next.trim())}`
];

const MISSING_FACTS =
  'Where a piece can’t be written without a fact the owner didn’t give (a number, a name, a price, a duration), reply "" for it and it stays as it is.';

/** The request for one section's words: what each piece says now, and the keys to reply with. */
export function siteSectionPrompt(input: SiteInput, job: SiteJob): string {
  const now = job.fields.map((f) => {
    const what = Array.isArray(f.current)
      ? `${f.name}, ${f.current.length === 1 ? 'one paragraph' : `${f.current.length} paragraphs`}`
      : f.name;
    const leads = f.leadsTo ? `, a button that leads to ${f.leadsTo}` : '';
    return `- "${f.key}" (${what}${leads}): ${JSON.stringify(f.current)}`;
  });
  const want = job.fields.map((f) =>
    Array.isArray(f.current)
      ? `- "${f.key}": an array of ${f.current.length === 1 ? 'one paragraph' : `${f.current.length} paragraphs`}, each at most ${f.max} characters`
      : `- "${f.key}": text, at most ${f.max} characters`
  );
  return [
    ...briefLines(input),
    '',
    `This section of ${job.where} was written for another business, as a sample. It says now (another business’s words, there to show what each piece is for and how long it is):`,
    ...now,
    '',
    'Rewrite each piece for this business: the same role, about as long as it is now. A button’s label must fit where it leads.',
    MISSING_FACTS,
    '',
    `Write in the language with the code "${job.language}". Reply with a JSON object with exactly these keys:`,
    ...want
  ].join('\n');
}

/** The request for one page's search title and description, with what its sections say once rewritten. */
export function siteSeoPrompt(input: SiteInput, job: SiteSeoJob, headings: readonly string[]): string {
  return [
    ...briefLines(input),
    '',
    `The site’s “${job.title}” page${headings.length ? `, whose sections are headed ${headings.map((h) => JSON.stringify(h)).join(', ')}` : ''}.`,
    job.current.description
      ? `Its search description was written for another business, as a sample: ${JSON.stringify(job.current.description)}`
      : 'It has no search description yet.',
    '',
    'Write what search results show for this page of this business’s site.',
    MISSING_FACTS,
    '',
    `Write in the language with the code "${job.language}". Reply with a JSON object with exactly these keys:`,
    `- "seoTitle": the page’s search title, at most ${SEO_TITLE_MAX} characters`,
    `- "description": its search description, one or two sentences, at most ${SEO_DESCRIPTION_MAX} characters`
  ].join('\n');
}

/** The whole numbers in some text: "6–10 weeks" has 6 and 10. */
const numbersIn = (text: string) => text.match(/\d+(?:[.,]\d+)*/g) ?? [];

/**
 * Whether new words give a number the owner didn't: every whole number in them is one the brief or the business's
 * name has. Spelled-out numbers aren't caught here; the request asks for none.
 */
export function inventsNumbers(text: string, input: SiteInput): boolean {
  const given = new Set(numbersIn([input.name, input.brief.doing, input.brief.next].join(' ')));
  return numbersIn(text).some((n) => !given.has(n));
}

/** A rich text's paragraphs as a reply gives them: an array of text, or text with blank lines between. */
function paragraphsOf(v: unknown): string[] {
  const parts = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\n\s*\n/) : [];
  return parts.map(cleanField).filter((p) => !!p);
}

/**
 * The pieces of a section's words in a reply that can be used: each one given, within its limit, giving no number the
 * owner didn't, and saying something new. A piece left out, or that can't be used, stays as it is.
 */
export function readSiteSection(parsed: Record<string, unknown>, job: SiteJob, input: SiteInput): SiteFieldDraft[] {
  const out: SiteFieldDraft[] = [];
  for (const f of job.fields) {
    const at = {
      prop: f.prop,
      ...(f.itemId !== undefined ? { itemId: f.itemId } : {}),
      ...(f.field !== undefined ? { field: f.field } : {})
    };
    if (Array.isArray(f.current)) {
      const v = paragraphsOf(parsed[f.key]);
      if (!v.length || v.length > f.current.length + 1 || v.some((p) => p.length > f.max || inventsNumbers(p, input))) continue;
      if (v.join('\n') === f.current.join('\n')) continue;
      out.push({ ...at, value: v });
    } else {
      const v = cleanField(parsed[f.key]);
      if (!v || v.length > f.max || inventsNumbers(v, input) || v === f.current) continue;
      out.push({ ...at, value: v });
    }
  }
  return out;
}

/** A page's search title and description in a reply, each kept only when it can be used. */
export function readSiteSeo(parsed: Record<string, unknown>, job: SiteSeoJob, input: SiteInput): Omit<SiteSeoDraft, 'pageId'> {
  const seoTitle = cleanField(parsed.seoTitle);
  const description = cleanField(parsed.description);
  const usable = (v: string, max: number, was: string) => !!v && v.length <= max && !inventsNumbers(v, input) && v !== was;
  return {
    ...(usable(seoTitle, SEO_TITLE_MAX, job.current.seoTitle) ? { seoTitle } : {}),
    ...(usable(description, SEO_DESCRIPTION_MAX, job.current.description) ? { description } : {})
  };
}

/**
 * Ask the model one whole-site request, and read its reply with `read`: a reply that isn't one JSON object, or that
 * gives none of the `keys` asked for, is asked for once more, saying why. `current` false (the project closed
 * meanwhile) asks nothing more.
 */
export async function askSite<T>(
  adapter: AgentModelAdapter,
  model: string,
  prompt: string,
  keys: readonly string[],
  read: (parsed: Record<string, unknown>) => T,
  signal: AbortSignal,
  current: () => boolean = () => true
): Promise<SiteAskResult<T>> {
  const cancelled = { ok: false, reason: 'cancelled', message: 'Canceled' } as const;
  const items: CanonicalItem[] = [{ kind: 'user', text: prompt }];
  const maxOutputTokens = Math.min(adapter.capabilities().maxOutputTokens, SITE_OUTPUT_TOKENS);
  let problem = '';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    if (signal.aborted || !current()) return cancelled;
    let text = '';
    let failed: string | null = null;
    for await (const ev of adapter.streamTurn({ model, system: SITE_SYSTEM, tools: [], maxOutputTokens, items, once: true }, signal)) {
      if (ev.type === 'done') {
        text = ev.text;
        if (ev.stopReason !== 'end' || ev.toolCalls.length) failed = 'The model did not finish its reply.';
      } else if (ev.type === 'error') {
        if (ev.code === 'cancelled') return cancelled;
        failed = ev.message;
      }
    }
    if (signal.aborted) return cancelled;
    if (failed) return { ok: false, reason: 'failed', message: failed };
    const parsed = readReplyObject(text);
    if (typeof parsed !== 'string' && keys.some((k) => Object.hasOwn(parsed, k))) return { ok: true, value: read(parsed) };
    problem = typeof parsed === 'string' ? parsed : 'The reply gave none of the keys asked for.';
    items.push(
      { kind: 'assistant', text, toolCalls: [] },
      { kind: 'user', text: `${problem} Reply again with only the JSON object, with every key asked for.` }
    );
  }
  return { ok: false, reason: 'invalid', message: problem };
}
