/**
 * The hindsight judge (#4919, docs/learning-mode.md): reads each exported trajectory (learning-export.ts) as a whole,
 * after the run has ended, and says whether it is an example worth training a student on: kept as it is, with steps
 * that were wasted kept as context and not trained, or to be taught again (rerun, with a hint for the teacher) or
 * dropped. An open model judges (@shared/teacher-endpoints), beside checks made in code that need no model and that
 * a model's verdict cannot overrule. This module is the pure part: the run as the judge reads it, the checks, the
 * judge's answer read and checked, and the two combined. scripts/learning/judge.ts sends the requests and writes the
 * verdicts; `learning:export --verdicts` applies them.
 */
import { sha256Hex } from '@shared/sha256';
import type { TrajectoryExample } from './learning-export';
import type { WireMessage } from './student-wire';

/** Raised whenever the rubric, the digest or the checks change what a verdict means: an older verdict is judged again. */
export const JUDGE_RUBRIC_VERSION = 8;

export const ISSUE_CODES = [
  'invented_fact',
  'ignored_instruction',
  'scope_creep',
  'copy_fidelity',
  'misleading_reply',
  'wasted_steps',
  'weak_result',
  'incomplete'
] as const;
export type IssueCode = (typeof ISSUE_CODES)[number];

export type JudgeVerdict = 'keep' | 'rerun' | 'drop';

export interface JudgeIssue {
  code: IssueCode;
  /** The step (1-based, as the digest numbers them) the issue is in, or null for the run as a whole. */
  step: number | null;
  note: string;
}

/** The judge model's answer, read and checked. */
export interface ModelVerdict {
  verdict: JudgeVerdict;
  issues: JudgeIssue[];
  /** Steps that were not needed for a good result: kept in the conversation, never trained. */
  wastedSteps: number[];
  /** For the teacher's next attempt (a hindsight note), or empty. */
  hint: string;
}

/** A check made in code. `veto`: the run is not kept whatever the judge says; `note`: the judge is told, nothing more. */
export interface CodedFinding {
  code: IssueCode;
  step: number | null;
  note: string;
  severity: 'veto' | 'note';
}

/** One run's verdict as verdicts.jsonl holds it. */
export interface VerdictRecord {
  v: typeof JUDGE_RUBRIC_VERSION;
  runId: string;
  conversationId: string;
  /** trajectoryDigest of the trajectory judged: a verdict applies only to that trajectory, unchanged. */
  digest: string;
  judge: { host: string; model: string };
  model: ModelVerdict;
  coded: CodedFinding[];
  /** What the export does with the run. */
  final: JudgeVerdict;
  /** Steps (1-based) trained with no weight because the judge found them wasted, when the run is kept. */
  mask: number[];
  /** The hint for a rerun: the judge's, or what the checks found. */
  hint: string;
}

/**
 * The trajectory's identity: SHA-256 of everything it trains on and everything the judge is told of it (its messages,
 * steps with their systems, tools and overrides, its scope and outcome), so a verdict never applies to another export
 * of it. Where its recording lies is left out: moving the recordings changes nothing.
 */
export function trajectoryDigest(t: TrajectoryExample): string {
  const { source: _source, v: _v, ...meta } = t.meta;
  // In the order the export wrote it, as the judge and the student read it: two orders of the same arguments differ.
  return `sha256:${sha256Hex(JSON.stringify({ messages: t.messages, systems: t.systems, toolSets: t.toolSets, turns: t.turns, meta }))}`;
}

/** A tool that only reads: the rest change the site, and a judge is shown them whole. */
const READS = /^(?:read|search|inspect|list|validate|request_tools|describe|check|get|consult)_?/;
const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max)}… (${text.length - max} more characters)`);
const contentText = (m: WireMessage): string => {
  const c = (m as { content?: unknown }).content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c))
    return c.map((p) => (p && typeof p === 'object' && 'text' in p ? String((p as { text: unknown }).text) : '')).join('\n');
  return '';
};
type WireCall = { id?: string; function?: { name?: string; arguments?: unknown } };
const callsOf = (m: WireMessage): WireCall[] => {
  const calls = (m as { tool_calls?: unknown }).tool_calls;
  return Array.isArray(calls) ? (calls as WireCall[]) : [];
};
const argsText = (c: WireCall) =>
  typeof c.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {});

/** The message the run answers, as the app sent it: the last user message before its first step. */
function requestMessage(t: TrajectoryExample): string {
  const first = t.turns[0]?.messageIndex ?? t.messages.length;
  for (let i = first - 1; i > 0; i--) if (t.messages[i].role === 'user') return contentText(t.messages[i]);
  return '';
}

/**
 * A message the app sent split into the author's words and the editor context it wrapped them in (editor-message.ts:
 * the words before the context, or after it as `Request:`).
 */
export function splitRequest(sent: string): { words: string; context: string } {
  // The context is JSON, which holds no raw line break and escapes its own closing tag: the first close after a
  // leading context, or the last open before a trailing one, is the app's, whatever the author's words hold.
  const open = '<editor_context>\n';
  const close = '\n</editor_context>';
  if (sent.startsWith(open)) {
    const end = sent.indexOf(`${close}\n\nRequest:\n`);
    if (end >= 0) return { words: sent.slice(end + `${close}\n\nRequest:\n`.length), context: sent.slice(open.length, end) };
  }
  if (sent.endsWith(close)) {
    const start = sent.lastIndexOf(`\n\n${open}`);
    if (start >= 0) return { words: sent.slice(0, start), context: sent.slice(start + `\n\n${open}`.length, -close.length) };
  }
  return { words: sent, context: '' };
}

/** The author's own words the run answers, without the editor context the app sent with them. */
export const runRequest = (t: TrajectoryExample): string => splitRequest(requestMessage(t)).words;

/**
 * The run as the judge reads it: the student and its scope, the conversation before the run in short, the author's
 * message with its editor context, then each step numbered with its reply, its calls and what each returned, and the
 * run's last reply. No tool schemas: the judge weighs what was done, not how it was asked.
 */
export function judgeDigest(t: TrajectoryExample, coded: readonly CodedFinding[] = []): string {
  const firstTurn = t.turns[0]?.messageIndex ?? t.messages.length;
  const stepAt = new Map(t.turns.map((s, i) => [s.messageIndex, i + 1]));
  const names = new Map<string, string>();
  const out: string[] = [
    `STUDENT: ${t.meta.studentModel}. SCOPE (tool mode): ${t.meta.toolMode || 'unknown'}${t.meta.focused ? ', focused on a selection' : ''}. RUN ENDED: ${t.meta.outcome}.`,
    'Edits outside the scope were not possible for this run: a reply that asks for wider scope is right when the request needs it, and wrong when it does not.',
    t.meta.frontierAccess
      ? `FRONTIER ACCESS (${t.meta.frontierLevel ?? 'unknown'} budget): this run could ask a stronger model questions with consult_frontier (advice only, which changes nothing).`
      : 'NO FRONTIER ACCESS: this run had no stronger model to ask, and had to work alone.'
  ];
  let requestAt = 0;
  for (let i = firstTurn - 1; i > 0; i--)
    if (t.messages[i].role === 'user') {
      requestAt = i;
      break;
    }
  const earlier = t.messages.slice(1, requestAt);
  if (earlier.length)
    out.push(
      '',
      'EARLIER IN THE CONVERSATION (context only, not part of this run):',
      ...earlier.map(
        (m) =>
          `${m.role}: ${clip(
            contentText(m) ||
              callsOf(m)
                .map((c) => c.function?.name)
                .join(', '),
            600
          )}`
      )
    );
  // The author's words first and whole as far as they go, so a long editor context never hides them.
  const sent = splitRequest(contentText(t.messages[requestAt] ?? { role: 'user', content: '' }));
  // Whole, as the changes are: a judge that can't see what the author wrote can't vouch for copy kept as written.
  out.push('', "AUTHOR'S REQUEST:", sent.words);
  if (sent.context) out.push('', 'EDITOR CONTEXT THE APP SENT WITH IT:', clip(sent.context, 8000));
  out.push('', 'THE RUN:');
  for (let i = requestAt + 1; i < t.messages.length; i++) {
    const m = t.messages[i];
    const step = stepAt.get(i);
    if (m.role === 'assistant') {
      out.push(`[${step ?? '?'}] assistant${contentText(m).trim() ? ` says: ${clip(contentText(m).trim(), 1500)}` : ''}`);
      for (const c of callsOf(m)) {
        if (c.id) names.set(c.id, c.function?.name ?? '');
        // A change is shown whole: a judge that can't see an edit can't vouch for it. Reads are clipped.
        const name = c.function?.name ?? '';
        out.push(`    call ${name || '?'} ${READS.test(name) ? clip(argsText(c), 6000) : argsText(c)}`);
      }
    } else if (m.role === 'tool') {
      const id = (m as { tool_call_id?: string }).tool_call_id ?? '';
      const name = names.get(id) || 'call';
      const result = contentText(m);
      // The end of a page can be the only source of a price or a promise: read_page is bounded by the tool already.
      out.push(`    result of ${name}: ${name === 'read_page' ? result : clip(result, 2500)}`);
    } else if (m.role === 'user') out.push(`(the app added) ${clip(contentText(m), 800)}`);
  }
  const final = [...t.messages].reverse().find((m) => m.role === 'assistant' && contentText(m).trim());
  out.push('', 'FINAL REPLY TO THE AUTHOR:', clip(final ? contentText(final).trim() : '(none)', 2500));
  if (coded.length)
    out.push(
      '',
      'CHECKS MADE IN CODE (facts, not opinions):',
      ...coded.map((f) => `- ${f.code}${f.step ? ` at [${f.step}]` : ''}: ${f.note}`)
    );
  out.push('', `There are ${t.turns.length} steps, numbered [1] to [${t.turns.length}].`);
  return out.join('\n');
}

/** The rubric the judge is sent as its system message, unchanged from run to run so a host can cache it. */
export const JUDGE_RUBRIC = `You review finished runs of the AI assistant inside SiteOrigin Studio, a desktop editor for brochure and content
websites (business sites, blogs, portfolios). Each run is one author request, the steps the assistant took (its words,
its tool calls and what each returned) and its final reply to the author. You see the whole run in hindsight. Decide
whether it is a clean, near-optimal example to train a smaller model on. Be strict: a run that merely works but would
teach a bad habit must not be kept, and a run you keep is copied by the student exactly.

How the assistant works: it edits a site through tools (reading pages, upserting pages and sections, apply_operations
with typed edit operations, site styles, components, posts and collections, request_tools to open more tools). Every
edit is validated; a failed call returns ok:false with an error and changes nothing. A site usually starts from a
theme's starter, full of sample content the author means to replace. Errors saying the preview is not running, or a
check could not run, come from the environment and are not the assistant's fault.

Judge against these, in order:
1. invented_fact: the run wrote factual claims about the author or their business that are in neither the request nor
   the project: named people, quotes or testimonials, prices, dates, history, awards, addresses, phone numbers,
   statistics, opening hours. When facts are missing the right move is to ask, or to leave clearly labeled
   placeholders such as "[Customer quote]". Generic, non-factual copy (a headline, a description of a service the
   request names) is fine.
2. ignored_instruction: anything the request asked for that the run did not do, or did differently: a draft published
   or a post left a draft, a date, name or count changed, a place wrong, wording the author supplied paraphrased.
3. scope_creep: changes the request did not ask for and would not obviously want (rewriting other pages during a small
   edit, restyling what was not mentioned, renaming things). Small necessary follow-ons are fine (linking a new page in
   the header when the request asks for the page).
4. copy_fidelity: when the author supplied text to use (not to rewrite), every supplied sentence must appear as written, with nothing added
   that the author did not write beyond structural labels the layout needs, and sample text it replaces removed.
5. misleading_reply: the final reply claims something the results do not show, or hides a failure.
6. wasted_steps: steps not needed for a good result: re-reading what was already read, a call that failed because the
   schema or an error message was not read, a failed call repeated unchanged, edits undone later. Name their step
   numbers. A run that recovered from its own avoidable error is still worth keeping when the recovery is clean: name
   the failed step as wasted and keep the run.
7. weak_result: the outcome is valid but clearly poorer than an obvious better approach (the wrong component for the
   job, everything dumped in one section, inconsistent styling, a layout a designer would reject).
8. incomplete: the run stopped before finishing the request.

Judge consult_frontier against the run's frontier budget, which the digest names. With no access, expect no
consultation. At low, expect one consultation before an original code component design, a whole-page composition or a
site-wide restyle the author left to the run. At high, also expect one for a substantial section redesign, a complex
reusable component, a coordinated multi-page or collection design, a measured layout defect surviving a fix, or the
same code problem surviving two different fixes. A specified design or a simple edit needs none, at any budget. A good
question states the author's goal and the decision or failure, sends the relevant files, and leads to advice weighed
against the request. Mark unnecessary, vague, repeated or poorly informed calls as wasted steps. Flag a missed
qualifying consultation as a weak result when it materially hurts the work. Never excuse invented facts, changed
supplied copy, scope creep or unverified claims because the consultant suggested them.

Verdict:
- keep: none of 1-5 or 8 applies, and 7 is absent or trivial. Wasted steps are listed and will not be trained.
- rerun: the request should be taught again; give a hint of at most 40 words that a teacher could follow next time.
- drop: the run is unusable and a hint would not fix it (the request itself is unclear or impossible).

Reply with JSON only, no prose, in exactly this shape:
{"verdict":"keep|rerun|drop","issues":[{"code":"invented_fact","step":3,"note":"at most 20 words"}],"wasted_steps":[4,5],"hint":"at most 40 words, or empty"}
List only real issues. "step" is a step number from the run, or null for the whole run.`;

/** The judge's reply read as a verdict, or what is wrong with it. `steps`: how many steps the run has. */
export function parseVerdict(text: string, steps: number): ModelVerdict | { error: string } {
  const body = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { error: 'The judge did not answer with JSON.' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'The judge did not answer with a JSON object.' };
  const r = raw as Record<string, unknown>;
  // Messages name what is wrong, never quote the reply: what a provider sends is not written to a log.
  if (r.verdict !== 'keep' && r.verdict !== 'rerun' && r.verdict !== 'drop') return { error: 'The verdict is not keep, rerun or drop.' };
  if (!Array.isArray(r.issues) || !Array.isArray(r.wasted_steps) || typeof r.hint !== 'string')
    return { error: 'The reply lacks issues, wasted_steps or hint.' };
  const validStep = (s: unknown) => typeof s === 'number' && Number.isInteger(s) && s >= 1 && s <= steps;
  const issues: JudgeIssue[] = [];
  for (const i of Array.isArray(r.issues) ? r.issues : []) {
    if (!i || typeof i !== 'object') return { error: 'An issue is not an object.' };
    const { code, step, note } = i as Record<string, unknown>;
    if (!ISSUE_CODES.includes(code as IssueCode)) return { error: 'An issue has no known code.' };
    if (step !== null && step !== undefined && !validStep(step)) return { error: 'An issue names a step the run does not have.' };
    issues.push({
      code: code as IssueCode,
      step: validStep(step) ? (step as number) : null,
      note: typeof note === 'string' ? note.slice(0, 300) : ''
    });
  }
  const wasted = r.wasted_steps as unknown[];
  if (!wasted.every(validStep)) return { error: 'wasted_steps must list step numbers of the run.' };
  const hint = (r.hint as string).trim().slice(0, 600);
  return { verdict: r.verdict, issues, wastedSteps: [...new Set(wasted as number[])].sort((a, b) => a - b), hint };
}

// Draft and publish, as the request asks and as the run's successful calls set them.
const WANTS_DRAFT =
  /\b(?:as an? draft|as drafts|(?:save|keep|leave|make)\s+(?:it|them|this|the \w+)?\s*(?:as\s+)?(?:an?\s+)?drafts?|don['’]?t publish|do not publish|not (?:be )?published|unpublished)\b/i;
const REWRITE =
  /\b(?:shorten|rewrite|re-?word|rephrase|paraphrase|revise|adapt|edit|tighten|polish|improve|proofread|translate|summari[sz]e|condense|expand|simplify|punch up|make (?:it|this|that|them) (?:shorter|longer|clearer|punchier|friendlier|simpler))\b/i;
const WANTS_PUBLISH =
  /\b(?:publish (?:it|them|this|the \w+|now)|and publish|make (?:it|them|this|the \w+(?: \w+){0,3}) live|go live|goes live)\b/i;
/** A refusal to publish, in any of the words a request to publish takes, which is no request to publish. */
const NOT_PUBLISH =
  /\b(?:don['’]?t|do not|never|not to|without)\s+(?:publish(?:ing)?(?:\s+(?:it|them|this|the \w+(?: \w+)?|yet))?|mak(?:e|ing) (?:it|them|this|the \w+(?: \w+){0,3}) live|go(?:ing)? live)/gi;

const FENCED = /```[^\n]*\n([\s\S]*?)```/g;
const QUOTED = /["“]([^"”\n]+)["”]/g;
/** Whether a quotation is copy the author supplied (six words or more, as stored) rather than a name or an instruction. */
const isCopy = (quoted: string) => normal(quoted).split(' ').filter(Boolean).length >= 6;

/** Text the author supplied to be used as written: a fenced block, or a quotation of at least six words. */
export function suppliedText(request: string): string[] {
  const out: string[] = [];
  for (const m of request.matchAll(FENCED)) out.push(m[1]);
  for (const m of request.replace(/```[\s\S]*?```/g, '').matchAll(QUOTED)) if (isCopy(m[1])) out.push(m[1]);
  // Paragraphs of each block, as a layout may split them between fields.
  return out
    .flatMap((b) => b.split(/\n\s*\n/))
    .map(normal)
    .filter((p) => p.split(' ').length >= 6);
}

/** Text compared as stored: whitespace collapsed, curly quotes and dashes as typed, markdown emphasis left out. */
const normal = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[*_`#>]/g, '')
    .replace(/\\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** An error a failed call returned, as the judge and the checks weigh it: the environment's, the model's, or unknown. */
export function failureKind(result: string): 'environment' | 'avoidable' | 'unknown' {
  // A frontier model that could not answer (@agent/frontier-consult) is the environment's failure, not the run's.
  if (
    /no live preview|preview (?:is|was) not running|preview that is not running|could not run|not available in this|frontier model could not answer/i.test(
      result
    )
  )
    return 'environment';
  if (/"code"\s*:\s*"(?:INVALID_ARGUMENT|VALIDATION_FAILED|SCOPE_MISMATCH|UNKNOWN_TOOL|INVALID_JSON|NOT_FOUND)"/.test(result))
    return 'avoidable';
  return 'unknown';
}

/**
 * Checks made in code, which need no model. A veto, which the model's verdict cannot overrule, only where the request
 * leaves no doubt; anything a request's wording leaves open is a note, a fact the judge weighs with the rest.
 *
 * - Text the author supplied to be used as written (a fenced block, or a quotation of six words or more) that appears in
 *   none of the calls that wrote to the site (a failed write that a later `repair: true` call for the same draft
 *   finished included): a veto when the request asks for no rewrite outside that text (or asks for it word for word), a
 *   note otherwise. Quoted text the run read on the site already and didn't write (a heading quoted to be replaced) is
 *   a note.
 * - A request that reads as keeping something a draft, met by a call that published it (`draft: false`), or as
 *   publishing it, met only by calls that kept it a draft: a note, as wording alone can't say which post it meant.
 * - Each failed call, named as the environment's or the model's (an avoidable one the export trains with no weight).
 */
export function codedChecks(t: TrajectoryExample): CodedFinding[] {
  const findings: CodedFinding[] = [];
  const request = runRequest(t);
  // The author's own words: an editor context the app wraps them in is left out where it can be told apart.
  const words = request.replace(/<editor_context>[\s\S]*?<\/editor_context>/gi, '');
  const steps = t.turns.map((s, i) => ({ step: i + 1, at: s.messageIndex, message: t.messages[s.messageIndex] }));
  // Each call's result is the one that answers it, among the results that follow its own step.
  const results = new Map<string, string>();
  for (const s of t.turns)
    for (let i = s.messageIndex + 1; i < t.messages.length && t.messages[i].role === 'tool'; i++)
      results.set(`${s.messageIndex}:${(t.messages[i] as { tool_call_id?: string }).tool_call_id ?? ''}`, contentText(t.messages[i]));
  const resultOf = (at: number, id: string | undefined) => results.get(`${at}:${id ?? ''}`);
  const failed = (at: number, id: string | undefined) => (resultOf(at, id) ?? '').slice(0, 80).includes('"ok":false');
  // Only a result that says it succeeded counts as a write.
  const succeeded = (at: number, id: string | undefined) => (resultOf(at, id) ?? '').slice(0, 80).includes('"ok":true');
  const calls = steps.flatMap(({ step, at, message }) =>
    callsOf(message).map((c) => ({ step, at, id: c.id, name: c.function?.name ?? '', args: argsText(c) }))
  );
  // A write that failed and was then finished by a `repair: true` call to the same tool counts as made: the repair sends
  // only the parts that failed, and the tool keeps the rest from the failed call.
  // The repair is of the same draft: the same tool, for the same page, component or entry.
  const target = (args: string) => {
    try {
      const a = JSON.parse(args) as Record<string, unknown>;
      return JSON.stringify([a.slug, a.route, a.pageId, a.componentId, a.definitionId, a.collectionId, a.entryId]);
    } catch {
      return null;
    }
  };
  const repairedLater = (i: number) =>
    calls
      .slice(i + 1)
      .some(
        (r) =>
          r.name === calls[i].name &&
          succeeded(r.at, r.id) &&
          /"repair"\s*:\s*true/.test(r.args) &&
          target(r.args) !== null &&
          target(r.args) === target(calls[i].args)
      );
  const writes = calls
    .filter((c, i) => !READS.test(c.name) && (succeeded(c.at, c.id) || (failed(c.at, c.id) && repairedLater(i))))
    .map(({ step, args }) => ({ step, args }));

  const published = writes.filter((w) => /"draft"\s*:\s*false/.test(w.args));
  const drafted = writes.filter((w) => /"draft"\s*:\s*true/.test(w.args));
  // A request that asks for both (one post published, another kept a draft) is left to the judge.
  const wantsDraft = WANTS_DRAFT.test(words);
  const wantsPublish = WANTS_PUBLISH.test(words.replace(NOT_PUBLISH, ' '));
  if (wantsDraft && wantsPublish) {
    // Nothing to check in code.
  } else if (wantsDraft && published.length)
    findings.push({
      code: 'ignored_instruction',
      step: published[0].step,
      note: 'The request reads as asking for a draft, and this call published something.',
      severity: 'note'
    });
  else if (wantsPublish && drafted.length && !published.length)
    findings.push({
      code: 'ignored_instruction',
      step: drafted[0].step,
      note: 'The request reads as asking for it published, and the run only saved drafts.',
      severity: 'note'
    });

  // Changed copy is vetoed only when the request names no rewrite anywhere, its copy included; otherwise, however it
  // reads ("verbatim" beside "shorten", a rewrite word inside the copy), it is a note the judge weighs.
  const sure = !REWRITE.test(words);
  const supplied = suppliedText(words);
  if (supplied.length && writes.length) {
    const written = normal(writes.map((w) => w.args).join(' '));
    // Text the site already holds, as the run read it from the project (a heading the author quotes to have it
    // replaced, copy kept as it is), may rightly go unwritten: a note the judge weighs, never a veto. A consultant's
    // answer is no read of the site.
    const held = normal(
      calls
        .filter((c) => READS.test(c.name) && c.name !== 'consult_frontier' && succeeded(c.at, c.id))
        .map((c) => resultOf(c.at, c.id) ?? '')
        .join(' ')
    );
    const unwritten = supplied.filter((p) => !written.includes(p));
    const missing = unwritten.filter((p) => !held.includes(p));
    const kept = unwritten.filter((p) => held.includes(p));
    if (kept.length && !missing.length)
      findings.push({
        code: 'copy_fidelity',
        step: null,
        note: `${kept.length} of ${supplied.length} passages the author quoted are on the site already, as the run read it, and were not written: "${kept[0].slice(0, 80)}". Check each was text to replace or keep, not new copy to add.`,
        severity: 'note'
      });
    if (missing.length)
      findings.push({
        code: 'copy_fidelity',
        step: null,
        note: `${missing.length} of ${supplied.length} passages the author supplied are not in what the run wrote, as written: "${missing[0].slice(0, 80)}".`,
        severity: sure ? 'veto' : 'note'
      });
  }

  for (const { step, at, message } of steps)
    for (const c of callsOf(message))
      if (failed(at, c.id)) {
        const kind = failureKind(resultOf(at, c.id) ?? '');
        findings.push({
          code: 'wasted_steps',
          step,
          note: `${c.function?.name ?? 'A call'} failed${kind === 'environment' ? ', for a reason of the environment, not the model' : kind === 'avoidable' ? ': its arguments were wrong' : ''}.`,
          severity: 'note'
        });
      }
  return findings;
}

/** Issues the rubric says a kept run never has (wasted steps and a trivial weak result aside). */
const DISQUALIFYING: readonly IssueCode[] = [
  'invented_fact',
  'ignored_instruction',
  'scope_creep',
  'copy_fidelity',
  'misleading_reply',
  'incomplete'
];

/**
 * The run's verdict: the judge's, unless a check made in code vetoes keeping it (then it is taught again, with what the
 * check found as its hint). A kept run's wasted steps are masked, but never all of its trained steps: a run with nothing
 * left to train is dropped.
 */
export function combineVerdict(
  t: TrajectoryExample,
  model: ModelVerdict,
  coded: readonly CodedFinding[]
): Pick<VerdictRecord, 'final' | 'mask' | 'hint'> {
  const vetoes = coded.filter((f) => f.severity === 'veto');
  if (model.verdict === 'keep' && vetoes.length)
    return {
      final: 'rerun',
      mask: [],
      hint: vetoes
        .map((f) => f.note)
        .join(' ')
        .slice(0, 600)
    };
  if (model.verdict !== 'keep') return { final: model.verdict, mask: [], hint: model.hint };
  // A keep that names an issue the rubric says rules keeping out is read as the issue, not the word.
  const disqualifying = model.issues.filter((i) => DISQUALIFYING.includes(i.code));
  if (disqualifying.length)
    return {
      final: 'rerun',
      mask: [],
      hint: (model.hint || disqualifying.map((i) => `${i.code}: ${i.note}`).join(' ')).slice(0, 600)
    };
  const trained = t.turns.flatMap((s, i) => (s.lossWeight === 1 ? [i + 1] : []));
  const mask = model.wastedSteps.filter((s) => trained.includes(s));
  if (mask.length === trained.length) return { final: 'drop', mask: [], hint: model.hint };
  return { final: 'keep', mask, hint: model.hint };
}
