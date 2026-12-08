import {
  PERSONALIZE_LIMITS,
  readPersonalizeDraft,
  type PersonalizeBrief,
  type PersonalizeDraft,
  type PersonalizeField,
  type PersonalizeTarget
} from '@shared/personalize';
import type { AgentModelAdapter, CanonicalItem } from './types';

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
  'Write plainly and specifically for this business and the people it serves. Use only facts the owner gave: invent no prices, awards, years, places or claims.',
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
  const now = fields.map((f) => `- ${f}: ${JSON.stringify(target.current[f])}`).join('\n');
  const want = fields.map((f) => `- "${f}": ${NAMES[f]}, at most ${PERSONALIZE_LIMITS[f]} characters`).join('\n');
  return [
    `Business name: ${JSON.stringify(name)}`,
    `What they do, and for whom: ${JSON.stringify(brief.doing.trim())}`,
    `What visitors should do next: ${JSON.stringify(brief.next.trim())}`,
    '',
    'The home page’s opening section was written for another business. It says now:',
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
