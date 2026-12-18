/**
 * Which refused steps a later step of the same run made good (#6941). A step counts as a retry only when it is the next
 * change to land, so both calls were made on the same project and every name in them means the same thing, and when it
 * makes the same change to the same targets: what a call changes is read from its arguments, its new values left out,
 * since a retry usually corrects the value that was refused. Anything but giving named things new values (adding,
 * moving, removing) has to be the same whole call. A retry missed leaves a step marked as it was, while one wrongly
 * found would hide a missing change. A page or component repaired from its refused draft is told by that draft.
 */
import type { ChatActivity } from '@shared/api';

type Args = Record<string, unknown>;

/** What a refused step that a later one made good says, in place of what went wrong. */
export const RECOVERED = 'This try was refused, so the same change was tried again, and it worked.';

/** What a call is checked against, never what it changes. */
const EXPECTATIONS = ['expectedRevision', 'expectedHash'];
/** Tools whose `scope` is the reach the call asks to be held to; on a style tool it is the screen size, part of the target. */
const REACH_SCOPED = new Set(['apply_operations', 'apply_source_patch']);
/** They move the whole project, so they are never the retry of a change. */
const NEVER = new Set(['step_history', 'restore_version']);
/** Operations that set any of a thing's fields at once. */
const PATCHES: Record<string, readonly string[]> = {
  'page.update': ['type', 'pageId'],
  'site.update': ['type'],
  'entry.update': ['type', 'collectionId', 'entryId'],
  'asset.update': ['type', 'assetId']
};
/** Table edits that give one named cell, row or column a new value. */
const TABLE_ASSIGNS = new Set(['setCell', 'renameColumn', 'alignColumn', 'setRowKind']);

const isRecord = (v: unknown): v is Args => !!v && typeof v === 'object' && !Array.isArray(v);
const without = (a: Args, ...keys: string[]): Args => Object.fromEntries(Object.entries(a).filter(([k]) => !keys.includes(k)));
/** JSON with object keys in order, so the same target is the same text however the call wrote it. */
const sorted = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (isRecord(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
/** The parts a value sets: an object may be a patch of only the fields it names. */
const parts = (v: unknown) => (isRecord(v) ? Object.keys(v).sort() : null);
/** One target for each field given, by its name and the parts of it that are set. */
const named = (on: unknown, fields: unknown): string[] =>
  Object.entries(isRecord(fields) ? fields : {}).map(([k, v]) => sorted([on, k, parts(v)]));
/** Fields whose value names another thing the change reaches too: the page or entry a translation is linked to. */
const REACHES = new Set(['linkTranslationTo']);
/** One target for each field given, a value with parts of its own whole. */
const patched = (on: unknown, fields: Args): string[] =>
  Object.entries(fields).map(([k, v]) => sorted([on, k, (v !== null && typeof v === 'object') || REACHES.has(k) ? v : null]));

/** What the operations of a batch set, or null when any of them does something else. */
function batchTargets(ops: unknown): string[] | null {
  if (!Array.isArray(ops)) return null;
  const targets = ops.map(operationTargets);
  return targets.includes(null) ? null : targets.flatMap((t) => t ?? []);
}

function operationTargets(op: unknown): string[] | null {
  if (!isRecord(op)) return null;
  const type = String(op.type);
  switch (type) {
    case 'node.setStyle':
      return [sorted(without(op, 'value'))];
    case 'node.setContent':
    case 'instance.setProp':
    case 'token.set':
      return [sorted([without(op, 'value'), parts(op.value)])];
    case 'instance.editTable':
      return TABLE_ASSIGNS.has(String(op.action)) ? [sorted(without(op, 'value'))] : null;
  }
  if (!Object.hasOwn(PATCHES, type)) return null;
  const ids = PATCHES[type];
  return patched(
    ids.map((k) => op[k]),
    without(op, ...ids)
  );
}

/** What a call gives new values, or null when it does anything else. */
function assigned(name: string, a: Args): string[] | null {
  switch (name) {
    case 'apply_operations':
      return batchTargets(a.operations);
    case 'edit_collection_layout':
      return batchTargets(a.operations)?.map((t) => sorted([without(a, 'operations'), t])) ?? null;
    case 'set_selected_style':
      return [sorted(without(a, 'value'))];
    case 'set_selected_text':
      return [sorted(without(a, 'text'))];
    case 'update_selected_props':
      return [
        ...named('prop', a.props),
        ...patched('field', without(a, 'props', 'variant')),
        // Which axis a variant is on depends on the one chosen.
        ...('variant' in a ? [sorted(['variant', a.variant])] : [])
      ];
    case 'edit_selected_list':
      return a.action === 'update' && typeof a.itemId === 'string' ? named(without(a, 'fields'), a.fields) : null;
    case 'edit_selected_table':
      return TABLE_ASSIGNS.has(String(a.action)) ? [sorted(without(a, 'value'))] : null;
    case 'style_selected_element':
    case 'style_definition_element': {
      if (!Array.isArray(a.styles)) return null;
      const on = without(a, 'styles');
      return (a.styles as unknown[]).map((s) => sorted([on, isRecord(s) ? without(s, 'value') : s]));
    }
    case 'edit_definition_node':
      return [...named([a.nodeId, 'content'], a.content), ...patched(a.nodeId, without(a, 'nodeId', 'content'))];
    case 'bind_definition_field':
      return [sorted(without(a, 'binding', 'eq', 'ne'))];
    case 'edit_section':
      return a.action === 'set' ? [sorted(without(a, 'text'))] : null;
    case 'update_page_seo':
      return patched(name, without(a, 'pageId'));
    default:
      return null;
  }
}

export interface RetryCall {
  name: string;
  /** The arguments as JSON text, decoded. */
  args: string;
  /** The ID of the page the call is on, where its arguments don't give it: the page last read, or the one at a route. */
  page?: string | null;
  /** The refused page and component drafts held for repair, before the call and after it. */
  drafts?: { before: readonly object[]; after: readonly object[] };
}

/** What a row of a page or component is: a corrected one that differs here is another thing in its place. */
const IDENTITY = new Set(['componentId', 'definitionId', 'packId', 'primitive', 'type', 'id', 'name']);
/** Whether `sent`, put in the place of `held`, still asks for everything it did: its values may differ, its parts may not go. */
function covers(held: unknown, sent: unknown): boolean {
  if (Array.isArray(held)) return Array.isArray(sent) && sent.length >= held.length && held.every((h, i) => covers(h, sent[i]));
  if (!isRecord(held)) return held === undefined || sent !== undefined;
  return (
    isRecord(sent) && Object.entries(held).every(([k, v]) => v === undefined || (IDENTITY.has(k) ? sent[k] === v : covers(v, sent[k])))
  );
}
/** Whether a repair keeps all its draft asked for: each row it sends again replaces the held one whole (macros.ts, managed-component.ts). */
function keepsAll(draft: object, repair: Args): boolean {
  const component = 'args' in draft && isRecord(draft.args) ? draft.args : null;
  const held: Args = component ?? { ...draft };
  if ([repair.removeNodes, repair.removeProperties].some((r) => Array.isArray(r) && r.length)) return false;
  // A component put somewhere else is not where it was asked for.
  if (repair.placeOnPage !== undefined && sorted(repair.placeOnPage) !== sorted(held.placeOnPage ?? null)) return false;
  return Object.entries(repair).every(([k, sent]) => {
    const was = held[k];
    const by = k === 'sections' && !component ? 'index' : k === 'nodes' ? 'id' : k === 'properties' ? 'name' : null;
    if (!by || !Array.isArray(was) || !Array.isArray(sent)) return covers(was, sent);
    return sent.every((row) => {
      if (!isRecord(row)) return false;
      const old: unknown = by === 'index' ? was[Number(row.index)] : was.find((w) => isRecord(w) && w[by] === row[by]);
      // Its placement and sample prices stay as the draft held them.
      return covers(isRecord(old) && by === 'index' ? without(old, 'placement', 'samplePrices') : old, row);
    });
  });
}

/** A call as it is compared: what it changes, and its arguments. */
interface Asked {
  key: string;
  args: Args;
  repair: boolean;
}

/** Null: what the call changes can't be told. */
function read({ name, args, page = null }: RetryCall): Asked | null {
  if (NEVER.has(name)) return null;
  // Arguments nested too deeply to write out again are the tool's to refuse, never the end of the run.
  try {
    const parsed: unknown = JSON.parse(args);
    if (!isRecord(parsed)) return null;
    const a = without(parsed, ...EXPECTATIONS, ...(REACH_SCOPED.has(name) ? ['scope'] : []));
    const targets = assigned(name, a);
    // In the order given, which decides what a later operation of the batch finds.
    return { key: sorted([name, page, targets?.length ? targets : a]), args: a, repair: a.repair === true };
  } catch {
    return null;
  }
}

/** A refused change: what it was, and the draft of it held for repair. */
interface Refused {
  step: ChatActivity;
  key: string | null;
  draft: object | null;
}

/** Whether a repair is of the draft a refused change left, with nothing that change asked for left out. */
function repairs(asked: Asked, { drafts }: RetryCall, { draft }: Refused): boolean {
  if (!asked.repair || !drafts || !draft) return false;
  return drafts.before.includes(draft) && !drafts.after.includes(draft) && keepsAll(draft, asked.args);
}

/** The refused changes of one attempt at a run, and those a later step made good. */
export class RetryRecovery {
  private waiting: Refused[] = [];
  private readonly recovered: Array<{ step: ChatActivity; detail: string | undefined }> = [];

  /** Whether any refused change is still waiting for one that makes it good. */
  get pending(): boolean {
    return this.waiting.length > 0;
  }

  /** A change was refused: `step` is how the turn shows it. */
  refused(step: ChatActivity, call: RetryCall) {
    const asked = read(call);
    if (!asked) return;
    const { before, after } = call.drafts ?? { before: [], after: [] };
    const draft = after.find((d) => !before.includes(d)) ?? null;
    // A repair refused in its turn leaves a new draft, which holds what was asked for before it too.
    if (draft) for (const w of this.waiting) if (repairs(asked, call, w)) w.draft = draft;
    // What a repair asks for is in the draft it is of, not in its own words.
    this.waiting.push({ step, key: asked.repair ? null : asked.key, draft });
  }

  /** A change landed: every refused step that asked for the same one reads as recovered, and the rest wait no longer. */
  landed(call: RetryCall) {
    const asked = read(call);
    if (asked)
      for (const w of this.waiting) {
        if (asked.repair ? !repairs(asked, call, w) : w.key !== asked.key) continue;
        this.recovered.push({ step: w.step, detail: w.step.detail });
        w.step.status = 'done';
        w.step.detail = RECOVERED;
      }
    this.forget();
  }

  /** What was refused can no longer be matched: the author said something new, or the project is another than it was on. */
  forget() {
    this.waiting = [];
  }

  /** The run's changes are going back, the retries among them: each refused step is a failure again. */
  undo() {
    this.forget();
    for (const { step, detail } of this.recovered.splice(0)) {
      step.status = 'error';
      step.detail = detail;
    }
  }
}
