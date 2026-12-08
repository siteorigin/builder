/**
 * Frontier code writing (#4923): the free SiteOrigin AI tier's model can hand one component's Svelte code to the
 * frontier model automatic routing sends code work to (#3866), rather than write code beyond it or fail the request.
 * One request with no tools goes there: the task the hosted model wrote, and for a component it rewrites, that
 * component's source and properties. Only the code comes back, and it lands through apply_operations
 * (component.createCode) or apply_source_patch at the revision the call read, checked as the hosted model's own code
 * would be. The hosted model keeps the request: it places what was made, fixes what the checks find and answers.
 *
 * Offered only to a hosted run of a chat that routes automatically, with Developer mode on and a frontier model routing
 * may use: never a chat sent to one model (`fixed` sends every request to the chat's model), a live-session guest's
 * run, a teacher's (#4919), a question or Content mode. Without it the hosted model writes code with its own tools.
 */
import { z } from 'zod';
import { propertiesHash, type EditOperation } from '@shared/ops';
import { sourceHash } from '@pipeline/apply';
import type { ProjectState } from '@shared/types';
import { PROVIDER_LABELS, type Recipient } from '@shared/turn-model';
import { estimateRequestTokens, estimateTokens } from './budget';
import { modelInfo } from './models';
import { toolError, type ResultOutcome, type ToolError, type ToolOutcome } from './result';
import type { AgentModelAdapter, CanonicalItem } from './types';

/** The frontier model, as the prompts, the tool's result and the author read it: "GPT-6.2 Sol (OpenAI)". */
export const codeWriterName = (to: Pick<Recipient, 'provider' | 'model'>): string =>
  `${(to.model && modelInfo(to.provider, to.model).label) || to.model || 'its model'} (${PROVIDER_LABELS[to.provider]})`;

/** The most of a task the hosted model may hand on, in characters: a full brief for one component, never a conversation. */
export const CODE_TASK_MAX = 4000;

export const WRITE_COMPONENT_CODE_ARGS = z.object({
  task: z
    .string()
    .min(1)
    .max(CODE_TASK_MAX)
    .describe(
      'Everything the code must do and look like, in full: the frontier model reads only this, and for definitionId that component’s source and properties.'
    ),
  expectedRevision: z.number().int().describe('The revision you last read. Mismatches are rejected; read again and retry.'),
  definitionId: z.string().optional().describe('A project code component to rewrite. Omit to write a new one.'),
  name: z.string().min(1).max(60).optional().describe('A new component’s name. Omit with definitionId.'),
  description: z.string().max(300).optional().describe('A new component’s one-line description.'),
  renames: z
    .array(z.object({ from: z.string(), to: z.string() }))
    .max(60)
    .optional()
    .describe('With definitionId: properties the rewrite renames, so placements keep their values. The frontier model is told them.')
});
export type WriteComponentCodeArgs = z.infer<typeof WRITE_COMPONENT_CODE_ARGS>;

export const WRITE_COMPONENT_CODE_DESCRIPTION =
  'Have a stronger model write one Svelte code component for you: the frontier model your instructions name writes a new project code component (name), or rewrites one (definitionId), from task alone, and its code is saved and checked as your own would be (compileErrors and codeWarnings as apply_source_patch returns them). Use it for code that is complex for you: many parts, real logic, state or motion. Write small changes yourself. Send renames when the task renames properties, so placements keep their values. Place a new component with the page tool, and fix what the result reports with apply_source_patch or another call.';

export const WRITE_COMPONENT_CODE_BRIEF =
  'A frontier model writes one code component from task: new (name) or rewritten (definitionId), saved and checked like apply_source_patch. For complex code only.';

/**
 * What the frontier model is told (#4923): the rules every code component's source keeps (as the run's own
 * instructions say them, `rules`), the policy the strict code check holds the assistant's code to, and the reply
 * the tool reads.
 */
export function codeWriterSystem(rules: string, propertiesHelp: string): string {
  return `You write Svelte 5 components for SiteOrigin Builder, a website builder used by people who are not programmers. Another assistant, working on an author's website, hands you one component to write: the task below is all it says. Your code is checked and saved as the component's source; nothing else you write reaches the website or the author.
Rules:
- ${rules}
- Only import from relative paths, "svelte" or "$app/..." modules. No other packages.
- Never use {@html}, eval or new Function.
- Use browser-only objects (window, document, localStorage) only inside onMount or $effect: the page is rendered on the server first.
- Keep scoped <style>. Prefer the site's CSS variables such as var(--so-color-brand), var(--so-color-text), var(--so-space-md) and var(--so-radius-md) to fixed colors and sizes.
- Every value an author should change on each placement (text, images, links, counts) is a property with a sensible default, never hard-coded.
- ${propertiesHelp}
Reply with the complete component in one \`\`\`svelte code block. When the component's properties are new or change, add one \`\`\`json code block with the whole property schema; leave it out to keep a rewritten component's properties as they are. At most one plain sentence before the blocks, and nothing after them.`;
}

/** The component the frontier model is asked about: a new one, or a project code component as it was read. */
export type CodeWriterTarget =
  | { kind: 'new'; name: string; description?: string }
  | {
      kind: 'rewrite';
      definitionId: string;
      name: string;
      source: string;
      properties: Record<string, unknown> | undefined;
      /** Properties the task renames: every placement's value moves to the new name when the code lands. */
      renames?: Array<{ from: string; to: string }>;
    };

/** The one request's message: the task, then what it is for. */
export function codeWriterItems(task: string, target: CodeWriterTarget): CanonicalItem[] {
  const about =
    target.kind === 'new'
      ? `Write a new component named "${target.name}".${target.description ? ` Its description: ${target.description}` : ''}`
      : `Rewrite the component "${target.name}". Keep everything the task does not ask to change, and every property that placements fill in unless the task changes it.${target.renames?.length ? ` Rename these properties, keeping what each does, and send the whole new property schema: ${target.renames.map((r) => `"${r.from}" to "${r.to}"`).join(', ')}.` : ''} Its properties now:\n\`\`\`json\n${JSON.stringify(target.properties ?? {}, null, 2)}\n\`\`\`\nIts source now:\n\`\`\`svelte\n${target.source}\n\`\`\``;
  return [{ kind: 'user', text: `Task:\n${task.trim()}\n\n${about}` }];
}

/**
 * What came back: the code and the property schema it brings, or why there is none to use. `unavailable`: nothing was
 * sent (routing no longer offers the model, or it could not be opened); `too_long`: the request could not fit; `failed`:
 * the provider's error or a reply cut short; `unusable`: a reply with no code to use.
 */
export type CodeWriterAnswer =
  | { ok: true; source: string; properties?: Record<string, unknown>; note: string }
  | { ok: false; reason: 'cancelled' | 'unavailable' | 'failed' | 'unusable' | 'too_long'; message: string };

/**
 * The code block of a reply, and its property schema when it has one, or why there is none to use. A fence is a whole
 * line of three or more backticks, closed by one at least as long (a ``` inside a line of code, as in a template
 * literal, never ends a block); the code is the one svelte block, or with none the one unlabelled or html block. A
 * reply with more than one, more than one schema, or a block left open is refused rather than guessed at.
 */
export function readCodeReply(text: string): { source: string; properties?: Record<string, unknown>; note: string } | { error: string } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Array<{ lang: string; body: string }> = [];
  let open: { lang: string; fence: number; lines: string[] } | null = null;
  let first = -1;
  for (const [i, line] of lines.entries()) {
    if (!open) {
      const opener = /^ {0,3}(`{3,})([\w-]*)[ \t]*$/.exec(line);
      if (opener) {
        open = { lang: opener[2].toLowerCase(), fence: opener[1].length, lines: [] };
        if (first < 0) first = i;
      }
      continue;
    }
    const closer = /^ {0,3}(`{3,})[ \t]*$/.exec(line);
    if (closer && closer[1].length >= open.fence) {
      blocks.push({ lang: open.lang, body: open.lines.join('\n') });
      open = null;
    } else open.lines.push(line);
  }
  // A schema or code cut short is never taken as left out.
  if (open) return { error: 'It left a code block unfinished.' };
  const before = (first < 0 ? lines : lines.slice(0, first)).join('\n').trim().split('\n')[0] ?? '';
  // A whole reply wrapped in one outer fence (```` around ```svelte) is read inside it, never saved with its fences.
  const only = blocks.length === 1 ? blocks[0] : undefined;
  if (only && ['', 'md', 'markdown'].includes(only.lang) && /^ {0,3}`{3,}/m.test(only.body)) {
    const inner = readCodeReply(only.body);
    return 'error' in inner ? inner : { ...inner, note: inner.note || before.slice(0, 300) };
  }
  const svelte = blocks.filter((b) => b.lang === 'svelte');
  const code = svelte.length ? svelte : blocks.filter((b) => b.lang === '' || b.lang === 'html');
  if (code.length > 1) return { error: 'It returned more than one block of code, not one component.' };
  if (!code[0]?.body.trim()) return { error: 'It returned no component code.' };
  const schemas = blocks.filter((b) => b.lang === 'json');
  if (schemas.length > 1) return { error: 'It returned more than one property schema.' };
  const json = schemas[0]?.body;
  let properties: Record<string, unknown> | undefined;
  if (json !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return { error: 'Its property schema was not valid JSON.' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'Its property schema was not a JSON object.' };
    properties = parsed as Record<string, unknown>;
  }
  return { source: `${code[0].body.trimEnd()}\n`, ...(properties ? { properties } : {}), note: before.slice(0, 300) };
}

/** The most a reply is given, in tokens, whatever more the model allows: one component, with room to think. */
const REPLY_CAP = 16000;
/** Less room for the reply than this, and the request is not sent: no component fits. */
const REPLY_FLOOR = 1024;

/**
 * Ask the frontier model (`adapter`, already open on `model`) for the code, once, as the code fixer asks (fixer.ts):
 * the request must fit the model's window with room for the whole component written back, and only a reply that
 * finished, with no tool calls, counts. `signal` ends it.
 */
export async function askCodeWriter(
  adapter: AgentModelAdapter,
  model: string,
  system: string,
  items: CanonicalItem[],
  signal: AbortSignal,
  /** The source a rewrite sends, written back changed: the reply needs room for about as much. */
  rewritten?: string
): Promise<CodeWriterAnswer> {
  if (signal.aborted) return { ok: false, reason: 'cancelled', message: 'Canceled' };
  const caps = adapter.capabilities();
  const cap = Math.min(caps.maxOutputTokens, REPLY_CAP);
  const prompt = estimateRequestTokens(system, [], items);
  const copy = rewritten === undefined ? 0 : estimateTokens(rewritten) + 256;
  // The reply needs room for the whole component, whatever is known of the window; a known window must also hold the
  // request.
  const maxOutputTokens = caps.contextWindowKnown ? Math.min(cap, caps.contextWindowTokens - prompt) : cap;
  if (maxOutputTokens < Math.max(copy, REPLY_FLOOR))
    return {
      ok: false,
      reason: 'too_long',
      message: `This is more than the frontier model can take in one request (${caps.contextWindowKnown ? `${caps.contextWindowTokens.toLocaleString('en-US')}-token window, ` : ''}${cap.toLocaleString('en-US')}-token reply): split the component into smaller ones, or write it yourself.`
    };
  let text = '';
  let failed: string | null = null;
  let cancelled = false;
  let finished = false;
  try {
    for await (const ev of adapter.streamTurn({ model, system, tools: [], maxOutputTokens, items, once: true }, signal)) {
      if (ev.type === 'done') {
        finished = true;
        text = ev.text;
        // A cut-off reply can still hold a closed code block, but not a finished component.
        if (ev.stopReason !== 'end' || ev.toolCalls.length) failed = 'It did not finish its reply.';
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
  if (!finished) return { ok: false, reason: 'failed', message: 'It sent no reply.' };
  const read = readCodeReply(text);
  return 'error' in read ? { ok: false, reason: 'unusable', message: read.error } : { ok: true, ...read };
}

/** The run's part: the frontier model and how it is reached, for this request only. Absent where the run may not hand code on. */
export interface CodeWriterHost {
  /**
   * Send the request to the frontier model, once, ended with the run, recorded by learning mode beside the hosted
   * request that asked for it (`callId`, the tool call's ID). `by`: the model, as the result names it.
   */
  writeComponentCode?(request: { items: CanonicalItem[]; rewritten?: string }, callId: string): Promise<CodeWriterAnswer & { by?: string }>;
}

/**
 * Why a write_component_code call asks for more than the tool the run was offered (toolsForRun's withCodeWriter), or
 * null: a new component where only a rewrite is offered, a rewrite where only a new component is, or another component
 * than the one a source run edits. Arguments that do not parse are left to the tool's own checks.
 */
export function codeWriterOutside(tool: { parameters: unknown } | undefined, args: string): string | null {
  const offered = (tool?.parameters as { properties?: Record<string, { enum?: unknown[] }> } | undefined)?.properties ?? {};
  let sent: unknown;
  try {
    sent = JSON.parse(args);
  } catch {
    return null;
  }
  if (!sent || typeof sent !== 'object') return null;
  const { name, definitionId, renames } = sent as { name?: unknown; definitionId?: unknown; renames?: unknown };
  if (name !== undefined && !Object.hasOwn(offered, 'name'))
    return 'This request can only rewrite a project code component: send its definitionId, not name.';
  if ((definitionId !== undefined || renames !== undefined) && !Object.hasOwn(offered, 'definitionId'))
    return 'This request can only write a new component: send name, not definitionId or renames.';
  const pinned = offered.definitionId?.enum;
  if (pinned && definitionId !== undefined && !pinned.includes(definitionId)) return `This request rewrites only ${String(pinned[0])}.`;
  return null;
}

/** What the tool needs of the run beyond the frontier model: the project as it is, what the run may change, and its compile. */
interface WriterRun extends CodeWriterHost {
  state(): ProjectState;
  revision(): number;
  outsideReach?(operations: EditOperation[]): string | null;
  compileAll(): Promise<Array<{ severity: string; message: string }>>;
}

/** A tool handler run on the call's behalf, with arguments the tool makes: apply_operations or apply_source_patch. */
type Land = (tool: 'apply_operations' | 'apply_source_patch', args: Record<string, unknown>) => Promise<ToolOutcome | ResultOutcome>;

/**
 * write_component_code: everything that could refuse the call is checked before anything is sent (the revision, the
 * component, what the run may change), so no source goes to the frontier model for a change that could never land.
 * The code then lands at the revision the call read: anything that changed the project meanwhile makes it stale.
 */
export async function runWriteComponentCode(
  args: WriteComponentCodeArgs,
  host: WriterRun,
  callId: string,
  land: Land
): Promise<ToolOutcome | ResultOutcome> {
  if (!host.writeComponentCode)
    return toolError(
      'SCOPE_MISMATCH',
      'Code cannot be handed to another model from this request: write it yourself with the code tools you have.',
      {
        recoverable: false
      }
    );
  const task = args.task.trim();
  if (!task) return toolError('INVALID_ARGUMENT', 'task: say what the code must do.');
  if ((args.definitionId === undefined) === (args.name === undefined))
    return toolError('INVALID_ARGUMENT', 'Send name for a new component, or definitionId to rewrite one: exactly one of them.');
  if (args.definitionId !== undefined && args.description !== undefined)
    return toolError('INVALID_ARGUMENT', 'description goes with name, for a new component.');
  if (args.definitionId === undefined && args.renames !== undefined)
    return toolError('INVALID_ARGUMENT', 'renames go with definitionId, for a component rewritten.');
  const name = args.name?.trim();
  if (args.name !== undefined && !name) return toolError('INVALID_ARGUMENT', 'name: give the new component a name.');
  if (args.expectedRevision !== host.revision())
    return toolError(
      'STALE_REVISION',
      `This call was written against revision ${args.expectedRevision}, but the project is at ${host.revision()}. Read what you need again and call it with the current revision.`,
      { revision: host.revision() }
    );
  const state = host.state();
  let target: CodeWriterTarget;
  let probe: EditOperation;
  if (args.definitionId !== undefined) {
    const def = Object.hasOwn(state.components, args.definitionId) ? state.components[args.definitionId] : undefined;
    if (!def || def.kind !== 'code' || def.owner !== 'project')
      return toolError('PATH_DENIED', 'Only a project code component can be rewritten: read_source says whether one can.');
    target = {
      kind: 'rewrite',
      definitionId: def.id,
      name: def.name,
      source: def.source ?? '',
      properties: def.properties,
      ...(args.renames?.length ? { renames: args.renames } : {})
    };
    probe = { type: 'component.updateSource', definitionId: def.id, source: def.source ?? '' };
  } else {
    target = { kind: 'new', name: name!, ...(args.description?.trim() ? { description: args.description.trim() } : {}) };
    probe = { type: 'component.createCode', name: target.name, source: '' };
  }
  // Nothing is sent for a change the run could not make.
  const reach = host.outsideReach?.([probe]);
  if (reach) return toolError('SCOPE_MISMATCH', reach);
  const answer = await host.writeComponentCode(
    { items: codeWriterItems(task, target), ...(target.kind === 'rewrite' ? { rewritten: target.source } : {}) },
    callId
  );
  const by = answer.by ?? 'the frontier model';
  if (!answer.ok) {
    if (answer.reason === 'cancelled')
      return toolError('CANCELLED', 'The code was not written: the request was stopped.', { recoverable: false });
    // Nothing a call in this request can change: the model is gone, or the component is too long for it.
    const final = answer.reason === 'too_long' || answer.reason === 'unavailable';
    const fallback = final
      ? 'Write the code yourself with the code tools you have.'
      : 'Write the code yourself with the code tools you have, or call again with a clearer task.';
    return toolError('VALIDATION_FAILED', `${by} could not write the code: ${answer.message} ${fallback}`, {
      ...(final ? { recoverable: false } : {}),
      details: { writtenBy: by }
    });
  }
  // Renamed properties move to names only a new schema has: code that sends none cannot land them.
  if (target.kind === 'rewrite' && target.renames?.length && !answer.properties)
    return toolError(
      'VALIDATION_FAILED',
      `${by} sent no property schema, so the renamed properties had nowhere to go. Call again, or write it yourself.`,
      { details: { writtenBy: by } }
    );
  const landed =
    target.kind === 'rewrite'
      ? await land('apply_source_patch', {
          definitionId: target.definitionId,
          expectedRevision: args.expectedRevision,
          expectedHash: sourceHash(target.source),
          scope: { kind: 'component', targetIds: [target.definitionId] },
          source: answer.source,
          ...(answer.properties ? { properties: answer.properties, expectedPropertiesHash: propertiesHash(target.properties) } : {}),
          ...(target.renames?.length ? { renames: target.renames } : {})
        })
      : await land('apply_operations', {
          expectedRevision: args.expectedRevision,
          operations: [
            {
              type: 'component.createCode',
              name: target.name,
              ...(target.kind === 'new' && target.description ? { description: target.description } : {}),
              source: answer.source,
              ...(answer.properties ? { properties: answer.properties } : {})
            }
          ]
        });
  if (!landed.ok) {
    const content = landed.content as { revision?: number; error: ToolError };
    // What to do next, as the error allows: read again for a project that moved, never call again where it says not to.
    const next =
      content.error.recoverable === false
        ? ''
        : content.error.code === 'STALE_REVISION'
          ? ' Read what you need again, then call again with the current revision.'
          : ' Call again with the problem named in task, or write it yourself.';
    return {
      ...landed,
      ok: false,
      content: { ...content, error: { ...content.error, message: `${content.error.message} The code ${by} wrote was not saved.${next}` } }
    } as ToolOutcome;
  }
  const made =
    target.kind === 'new' ? (landed.content as { results?: Array<{ definitionId?: string }> }).results?.[0]?.definitionId : undefined;
  // A new component is compiled with the project, as a patch is, so the hosted model hears what to fix while it has it.
  const compiled =
    target.kind === 'new' ? { compileErrors: (await host.compileAll()).filter((d) => d.severity === 'error').map((d) => d.message) } : {};
  return {
    ...landed,
    content: {
      ...landed.content,
      ...compiled,
      definitionId: target.kind === 'rewrite' ? target.definitionId : made,
      writtenBy: by,
      ...(answer.properties ? { propertiesChanged: true } : {})
    }
  } as ToolOutcome;
}
