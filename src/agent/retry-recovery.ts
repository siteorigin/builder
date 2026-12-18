/**
 * Which refused steps a later step of the same run made good (#6941). A step counts as a retry only when it makes the
 * same change to the same target: what a call changes is read from its arguments, its new values left out, since a retry
 * usually corrects the value that was refused. Anything but giving a named thing a new value (adding, moving, removing)
 * depends on what is around it, so there the whole call has to be the same, at the same revision: a retry missed leaves
 * a step marked as it was, while one wrongly found would hide a missing change.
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
/** Operations that give one named thing a new value: the argument that holds the value. */
const ASSIGNS: Record<string, string> = { 'node.setStyle': 'value', 'node.setContent': 'value', 'instance.setProp': 'value' };
/** Operations that set any of a thing's fields at once, each a change of its own: the arguments that name the thing. */
const PATCHES: Record<string, readonly string[]> = {
  'page.update': ['pageId'],
  'site.update': [],
  'entry.update': ['collectionId', 'entryId'],
  'asset.update': ['assetId']
};
/** Table edits that give one named cell, row or column a new value. */
const TABLE_ASSIGNS = new Set(['setCell', 'renameColumn', 'alignColumn', 'setRowKind']);

const isRecord = (v: unknown): v is Args => !!v && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v: unknown) => v === null || typeof v !== 'object';
const without = (a: Args, ...keys: string[]): Args => Object.fromEntries(Object.entries(a).filter(([k]) => !keys.includes(k)));
/** JSON with object keys in order, so the same target is the same text however the call wrote it. */
const sorted = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (isRecord(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
/** One key for each field given, by its name alone. */
const nameKeys = (on: unknown, fields: unknown): string[] => Object.keys(isRecord(fields) ? fields : {}).map((k) => sorted([on, k]));
/** One key for each field given, its value included. */
const wholeKeys = (on: unknown, fields: Args): string[] => Object.entries(fields).map(([k, v]) => sorted([on, k, v]));
/** One key for each field given: a plain value by its name alone, anything with parts of its own whole. */
const fieldKeys = (on: unknown, fields: Args): string[] =>
  Object.entries(fields).flatMap(([k, v]) => (isScalar(v) ? nameKeys : wholeKeys)(on, { [k]: v }));

/** The assignments a batch makes, or null when any operation in it does something else. */
function batchKeys(ops: unknown): string[] | null {
  if (!Array.isArray(ops)) return null;
  const keys = ops.map(operationKeys);
  return keys.includes(null) ? null : keys.flatMap((k) => k ?? []);
}

function operationKeys(op: unknown): string[] | null {
  if (!isRecord(op) || typeof op.type !== 'string') return null;
  if (Object.hasOwn(ASSIGNS, op.type)) return [sorted(without(op, ASSIGNS[op.type]))];
  if (Object.hasOwn(PATCHES, op.type)) {
    const ids = ['type', ...PATCHES[op.type]];
    return fieldKeys(Object.fromEntries(ids.map((k) => [k, op[k]])), without(op, ...ids));
  }
  if (op.type === 'instance.editTable' && TABLE_ASSIGNS.has(op.action as string)) return [sorted(without(op, 'value'))];
  if (op.type === 'token.set') {
    const on = without(op, 'value');
    // A text style takes some of its measures at a time, each a change of its own; a link to another token is a value.
    if (isRecord(op.value) && !('token' in op.value)) return fieldKeys(on, op.value);
    return [sorted(on)];
  }
  return null;
}

/** One key for each thing a call gives a new value, or null when it does anything else. */
function assignments(name: string, a: Args): string[] | null {
  switch (name) {
    case 'apply_operations':
      return batchKeys(a.operations);
    case 'edit_collection_layout':
      return batchKeys(a.operations)?.map((k) => sorted([without(a, 'operations'), k])) ?? null;
    case 'set_selected_style':
      return [sorted(without(a, 'value'))];
    case 'set_selected_text':
      return [sorted(without(a, 'text'))];
    case 'update_selected_props':
      return [...nameKeys('prop', a.props), ...wholeKeys('field', without(a, 'props'))];
    case 'edit_selected_list':
      return a.action === 'update' && typeof a.itemId === 'string' ? nameKeys(without(a, 'fields'), a.fields) : null;
    case 'edit_selected_table':
      return TABLE_ASSIGNS.has(a.action as string) ? [sorted(without(a, 'value'))] : null;
    case 'style_selected_element':
    case 'style_definition_element': {
      if (!Array.isArray(a.styles)) return null;
      const { styles, hoverPreset, resetItem, ...on } = a;
      return [
        ...(styles as unknown[]).map((s) => sorted([on, isRecord(s) ? without(s, 'value') : s])),
        ...wholeKeys(on, { ...(hoverPreset === undefined ? {} : { hoverPreset }), ...(resetItem === undefined ? {} : { resetItem }) })
      ];
    }
    case 'edit_definition_node':
      return [...nameKeys([a.nodeId, 'content'], a.content), ...wholeKeys(a.nodeId, without(a, 'nodeId', 'content'))];
    case 'bind_definition_field':
      return [sorted(without(a, 'binding', 'eq', 'ne'))];
    case 'edit_section':
      // An item is named by its place in the list, which another change may move.
      return a.action === 'set' && a.item === undefined ? [sorted(without(a, 'text'))] : null;
    case 'update_page_seo':
      return fieldKeys(name, without(a, 'pageId'));
    case 'update_site_seo':
      return fieldKeys(name, a);
    default:
      return null;
  }
}

/** The draft of a refused page or component call that a later call can repair by naming only what was wrong in it. */
function draftOf(name: string, a: Args): string | null {
  const id = name === 'upsert_page_with_sections' ? a.slug : name === 'upsert_managed_component' ? (a.definitionId ?? a.name) : undefined;
  return typeof id === 'string' && id ? sorted([name, a.definitionId === undefined ? 'new' : 'rebuild', id]) : null;
}

export interface RetryCall {
  name: string;
  /** The arguments as JSON text, decoded. */
  args: string;
  /** The revision the call was made at. */
  revision: number;
  /** The ID of the page the call is on, where its arguments don't give it: the page last read, or the one at a route. */
  page?: string | null;
}
interface ReadCall {
  name: string;
  keys: string[];
  draft: string | null;
  repair: boolean;
}

/** What a call changes, or null when that can't be told. */
function readRetryCall({ name, args, revision, page = null }: RetryCall): ReadCall | null {
  if (NEVER.has(name)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const a = without(parsed, ...EXPECTATIONS, ...(REACH_SCOPED.has(name) ? ['scope'] : []));
  const keys = assignments(name, a)?.map((k) => sorted([page, k])) ?? [sorted([page, revision, a])];
  return keys.length ? { name, keys, draft: draftOf(name, a), repair: a.repair === true } : null;
}

/** The refused changes of one attempt at a run, and those a later step made good. */
export class RetryRecovery {
  private waiting: Array<{ step: ChatActivity; call: ReadCall; left: string[] }> = [];
  private readonly recovered: Array<{ step: ChatActivity; detail: string | undefined }> = [];

  /** A change was refused: `step` is how the turn shows it. */
  refused(step: ChatActivity, asked: RetryCall) {
    const call = readRetryCall(asked);
    if (!call) return;
    // A page or component sent whole again replaces the draft held for it: a repair is of the new one alone.
    if (call.draft && !call.repair) for (const w of this.waiting) if (w.call.draft === call.draft) w.call.draft = null;
    this.waiting.push({ step, call, left: [...call.keys] });
  }

  /** Whether any refused change is still waiting for one that makes it good. */
  get pending(): boolean {
    return this.waiting.length > 0;
  }

  /** A change landed: every refused step whose whole change has now landed reads as recovered. */
  landed(asked: RetryCall) {
    const call = readRetryCall(asked);
    if (!call) return;
    this.waiting = this.waiting.filter((w) => {
      if (w.call.name !== call.name) return true;
      for (const key of call.keys) {
        const i = w.left.indexOf(key);
        if (i >= 0) w.left.splice(i, 1);
      }
      if (w.left.length && !(call.repair && call.draft && w.call.draft === call.draft)) return true;
      this.recovered.push({ step: w.step, detail: w.step.detail });
      w.step.status = 'done';
      w.step.detail = RECOVERED;
      return false;
    });
  }

  /** What was refused is no longer what is being worked on: the author said something new, or the project moved under it. */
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
