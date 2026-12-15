/**
 * consult_frontier: the hosted model asks a stronger frontier model one question, with the project files the answer
 * depends on, for work that takes more judgment than it has (planning a large change, a design decision, a tricky bit
 * of reasoning), and carries on with the answer as advice. The question and those files are all that is sent: no
 * tools, no conversation. The answer changes nothing; the hosted model keeps the request and does the work itself.
 *
 * Only teacher mode (#4919) offers it today, to the hosted target in a launch recorded with frontier access
 * (SITEORIGIN_TEACHER_FRONTIER). The adviser answers through a tool result with no loss. The student learns
 * when a question is worth asking, which files to send with it, and to act on the answer. SiteOrigin's own AI backend
 * will later answer the same call for an author with AI credits: it receives the question and the files' contents, and
 * asks the frontier model. Without access the tool and its guidance are not sent at all, so a model trained on both
 * kinds of run learns to work alone, as most runs will.
 */
import { z } from 'zod';
import { toolError, type ToolOutcome } from './result';
import type { AgentModelAdapter, CanonicalItem } from './types';

/**
 * How much the run may lean on the frontier model, as the author's AI credits will allow: `low`, only for the few kinds
 * of work where a second opinion matters most; `high`, for those and more. The run is told its level in its guidance
 * (CONSULT_GUIDANCE), so a student trained on both learns to ask as each allows.
 */
export type FrontierLevel = 'low' | 'high';
export const FRONTIER_LEVELS: readonly FrontierLevel[] = ['low', 'high'];

/** The most consultations one attempt makes at each budget: past this, the model carries on alone. */
export const MAX_CONSULTS: Readonly<Record<FrontierLevel, number>> = { low: 1, high: 3 };

/**
 * What a run with frontier access hears, by its level, only when it is offered consult_frontier: when a question is
 * worth asking, what to send with it, and that the work stays its own.
 */
export const CONSULT_GUIDANCE: Readonly<Record<FrontierLevel, string>> = {
  low: 'Your frontier budget is low. Use consult_frontier once, before designing a new code component, composing or redesigning a whole page of several sections, or choosing a new look for the whole site, and only when the author leaves the design to you. Never ask for simple edits, a design already specified, missing facts or help using a tool. Read the site first. Ask one self-contained question saying what the author wants and what you need decided, and send the project files the answer depends on by path (files, such as siteorigin/pages/<pageId>.json): it sees nothing else. Check its advice against the request and the site, then do the work yourself.',
  high: 'Your frontier budget is high: up to three questions a request. Use consult_frontier before designing a new code component, a whole page layout or a site-wide restyle. Also ask when redesigning a section whose look the author leaves open, designing a complex reusable component, planning linked pages or a collection and its layouts, when a measured layout problem survives a fix, or when two different code fixes have failed. Never ask for simple edits, specified designs, missing facts or help using a tool. Read first. Ask one self-contained question with the author’s goal, the decision or errors and what you tried, and send the project files it needs by path (files, such as siteorigin/pages/<pageId>.json). Combine related questions. Check the advice, then do the work yourself.'
};

const SHORT_ADVICE =
  'In the question, request at most 120 words with one recommendation, its key constraints and one check. Omit full implementations and finished copy.';

/** Managed designs need the same initial design decision as code. Put this in both system prompts
 * so the caller knows when to ask even before loading the component tools. */
export function consultInstructions(level: FrontierLevel): string {
  return (
    CONSULT_GUIDANCE[level] +
    ' ' +
    SHORT_ADVICE +
    (level === 'low'
      ? ' A section, linked-page plan, collection index or entry template alone does not qualify. Even both collection layouts together require high access.'
      : '') +
    ' A list of required sections still leaves the visual design open unless the author specifies it. Ask about the layout before assembling a whole page, even with existing components.' +
    ' At either budget, a style reference or choice of layouts still leaves design decisions open. For a new reusable component with design work, compare similar components first. Prefer customized ones already in use. Read their structure by placement. Call consult_frontier for the initial design before you build with upsert_managed_component. Send tokens, the page with overrides and the project component definition. Then inspect phone and desktop and refine locally.'
  );
}

/** The level whose guidance `system` carries, or null when it carries none, or both (which no prompt does). */
export function frontierLevelOf(system: string): FrontierLevel | null {
  const found = FRONTIER_LEVELS.filter((level) => system.includes(CONSULT_GUIDANCE[level]));
  return found.length === 1 ? found[0] : null;
}

/** The longest question, in characters: what it needs to say, the files aside. */
export const CONSULT_QUESTION_MAX = 8000;
/** The most files one question sends. */
export const CONSULT_FILES_MAX = 12;
/** The most the files of one question may hold together, in characters. */
export const CONSULT_FILES_CHARS = 300_000;
/** The longest one consultation may take, whatever time the run has left. */
export const CONSULT_TIMEOUT_MS = 300_000;
/** The host counts reasoning against the same limit as the answer. A design consultation can use 8k before finishing. */
const ANSWER_CAP = 16_000;

/** Where a project's files are, as consult_frontier names them: project paths, as the project stores them. */
export const PROJECT_FILE_PATHS =
  'siteorigin/site.json (site settings, header and footer), siteorigin/tokens.json (the site styles), siteorigin/pages/<pageId>.json, siteorigin/components/<definitionId>/component.json, a code component’s .svelte source at its sourcePath (in Developer mode), siteorigin/collections/<collectionId>/collection.json and siteorigin/collections/<collectionId>/entries/<entryId>.json';

export const CONSULT_FRONTIER_ARGS = z.object({
  question: z
    .string()
    .trim()
    .min(1)
    .max(CONSULT_QUESTION_MAX)
    .describe(
      'One self-contained question: what the author asked, what you need decided, and what you tried. It sees nothing but this and the files.'
    ),
  files: z
    .array(z.string().trim().min(1))
    .max(CONSULT_FILES_MAX)
    .optional()
    .describe(`The project files the answer depends on, by path, sent whole with the question: ${PROJECT_FILE_PATHS}. Only those it needs.`)
});
export type ConsultFrontierArgs = z.infer<typeof CONSULT_FRONTIER_ARGS>;

// Keep this workflow on the caller's tool. The adviser only receives the question and its attachments.
const COMPONENT_DESIGN =
  'At both budgets, for a new custom component whose design is open, use search_components and read_component with structure:true and the best matching placement first. Include siteorigin/tokens.json, siteorigin/pages/<pageId>.json and the relevant component.json from referenceFiles. Summarize catalogue-only patterns in the question. Ask for the initial responsive design. Build it, use inspect_component on desktop and phone, then refine it yourself.';
export const CONSULT_FRONTIER_BRIEF =
  'Ask one focused question about a complex decision and its trade-offs. Include the goal, constraints and relevant files. ' +
  SHORT_ADVICE +
  ' Write copy locally from project facts. Handle implementation and routine fixes yourself. ' +
  COMPONENT_DESIGN;
export const CONSULT_FRONTIER_DESCRIPTION =
  CONSULT_FRONTIER_BRIEF +
  ` The adviser sees only the question and files and has no tools. Check its advice against the project and supplied facts. Never ask for simple edits or fully specified changes. Respect your budget, at most ${MAX_CONSULTS.high} questions per request.`;

/** The caller owns the implementation. The adviser sees no tool instructions or chat history. */
export const CONSULT_SYSTEM =
  'You advise another capable model building a SvelteKit site with Svelte 5. Focus on the hardest part of its question. Recommend one approach, explain the key trade-off and suggest one check. Leave implementation and final copy to the other model. Use at most 120 words.';

export type ConsultAnswer =
  { ok: true; answer: string } | { ok: false; reason: 'cancelled' | 'unavailable' | 'failed' | 'limit'; message: string };

/** One project file sent with a question, as the project stores it. */
export interface ConsultFile {
  path: string;
  text: string;
}

/** The run's part: one consultation, for this request only. Absent where the run has no frontier access. */
export interface ConsultToolHost {
  /**
   * The project files `paths` name, as the project stores them now, or the paths it has no file at. Absent: no file can
   * be sent.
   */
  consultFiles?(paths: readonly string[]): { files: ConsultFile[] } | { missing: string[] };
  /** A placed design can suggest a first question until this run has sent one. */
  firstConsultAvailable?(): boolean;
  /** Ask the question, once, ended with the run, recorded by learning mode beside the request whose call (`callId`) asked. */
  consultFrontier?(question: string, files: readonly ConsultFile[], callId: string): Promise<ConsultAnswer>;
  /** The one post a run limited to it may read (collection-tools outsidePost), or null. */
  entryLimit?(): { collectionId: string; entryId: string; label: string } | null;
  /** Whether Developer mode is on: a project's own code is read with it alone (read_source). */
  developerMode?(): boolean;
}

const ENTRY = /^siteorigin\/collections\/([^/]+)\/entries\/([^/]+)\.json$/;
const SENDABLE = [
  /^siteorigin\/(?:site|tokens)\.json$/,
  /^siteorigin\/pages\/[^/]+\.json$/,
  /^siteorigin\/components\/[^/]+\/component\.json$/,
  /^siteorigin\/collections\/[^/]+\/collection\.json$/,
  ENTRY,
  /\.svelte$/
];

/**
 * Why the run may not send the file at `path`, or null: only the documents PROJECT_FILE_PATHS names, as the run's
 * other tools could read them. A project's own code needs Developer mode (read_source), and a run limited to one post
 * sends only that post.
 */
export function consultReach(path: string, host: ConsultToolHost): string | null {
  if (!SENDABLE.some((re) => re.test(path))) return `${path} is not a file a question can send`;
  if (path.endsWith('.svelte') && host.developerMode?.() !== true) return `${path} is code, which is read in Developer mode alone`;
  const entry = ENTRY.exec(path);
  const limit = host.entryLimit?.() ?? null;
  if (entry && limit && (entry[1] !== limit.collectionId || entry[2] !== limit.entryId))
    return `this request is about ${limit.label} alone, so ${path} cannot be sent`;
  return null;
}

/**
 * The request a consultation sends: the question as the one user message, each file after it, whole, in a tag naming
 * its path, as SiteOrigin's backend will send them.
 */
export function consultItems(question: string, files: readonly ConsultFile[] = []): CanonicalItem[] {
  const attached = files.map((f) => `<file path="${f.path}">\n${f.text}\n</file>`);
  return [{ kind: 'user', text: attached.length ? `${question}\n\n${attached.join('\n\n')}` : question }];
}

/**
 * Ask the consulted model (`adapter`, already open on `model`) the question, once, with no tools: only a reply that
 * finished, with text and no tool calls, counts. `signal` ends it.
 */
export async function askConsultant(
  adapter: AgentModelAdapter,
  model: string,
  question: string,
  files: readonly ConsultFile[],
  signal: AbortSignal
): Promise<ConsultAnswer> {
  if (signal.aborted) return { ok: false, reason: 'cancelled', message: 'Canceled' };
  const maxOutputTokens = Math.min(adapter.capabilities().maxOutputTokens, ANSWER_CAP);
  let text = '';
  let failed: string | null = null;
  let cancelled = false;
  let finished = false;
  try {
    for await (const ev of adapter.streamTurn(
      { model, system: CONSULT_SYSTEM, tools: [], maxOutputTokens, items: consultItems(question, files), once: true },
      signal
    )) {
      if (ev.type === 'done') {
        finished = true;
        text = ev.text.trim();
        if (ev.stopReason !== 'end' || ev.toolCalls.length) failed = 'It did not finish its answer.';
      } else if (ev.type === 'error') {
        failed = ev.message;
        cancelled = ev.code === 'cancelled';
      }
    }
  } catch (e) {
    failed = e instanceof Error ? e.message : String(e);
  }
  if (signal.aborted || cancelled) return { ok: false, reason: 'cancelled', message: 'Canceled' };
  if (failed) return { ok: false, reason: 'failed', message: failed };
  if (!finished || !text) return { ok: false, reason: 'failed', message: 'It sent no answer.' };
  return { ok: true, answer: text };
}

const ALONE = 'Carry on with your own judgment.';

export async function runConsultFrontier(args: ConsultFrontierArgs, host: ConsultToolHost, callId: string): Promise<ToolOutcome> {
  if (!host.consultFrontier)
    return toolError('SCOPE_MISMATCH', `No frontier model can be consulted from this request. ${ALONE}`, { recoverable: false });
  const paths = [...new Set(args.files ?? [])];
  let files: ConsultFile[] = [];
  if (paths.length) {
    const refused = paths.map((p) => consultReach(p, host)).filter((r): r is string => !!r);
    if (refused.length) return toolError('SCOPE_MISMATCH', `Nothing was sent: ${refused.join('; ')}.`, { details: { refused } });
    const found = host.consultFiles?.(paths) ?? { missing: paths };
    if ('missing' in found)
      return toolError(
        'INVALID_ARGUMENT',
        `The project has no file at ${found.missing.join(', ')}. Name files by path: ${PROJECT_FILE_PATHS}.`,
        {
          details: { missing: found.missing }
        }
      );
    files = found.files;
    const size = files.reduce((n, f) => n + f.text.length, 0);
    if (size > CONSULT_FILES_CHARS)
      return toolError(
        'INVALID_ARGUMENT',
        `Those files hold ${size.toLocaleString('en-US')} characters, more than one question may send (${CONSULT_FILES_CHARS.toLocaleString('en-US')}): send only those the answer depends on.`
      );
  }
  const r = await host.consultFrontier(args.question, files, callId);
  if (r.ok) return { ok: true, content: { answer: r.answer } };
  if (r.reason === 'cancelled') return toolError('CANCELLED', 'The consultation was called off.', { recoverable: false });
  // Asking past the budget is the run's own doing, told apart from a model that could not answer.
  if (r.reason === 'limit')
    return toolError('VALIDATION_FAILED', `Your frontier budget is spent: ${r.message} ${ALONE}`, { recoverable: false });
  // Gone for the rest of this request; one that failed may answer another question.
  return toolError('VALIDATION_FAILED', `The frontier model could not answer: ${r.message} ${ALONE}`, {
    ...(r.reason === 'unavailable' ? { recoverable: false } : {})
  });
}
