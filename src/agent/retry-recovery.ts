/**
 * Which refused steps a later step of the same run made good (#6941). A step counts as a retry only when it makes the
 * same change to the same targets, all of them in one call: what a call changes is read from its arguments, its new
 * values left out, since a retry usually corrects the value that was refused. Anything but giving named things new
 * values (adding, moving, removing) depends on what is around it, so there the whole call has to be the same, and once
 * one lands, names read before it may mean something else. A retry missed leaves a step marked as it was, while one
 * wrongly found would hide a missing change. A page or component repaired from its refused draft is told by that draft.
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
/** They build one page or component whole, and leave the drafts held for any other as they were. */
const BUILDS = new Set(['upsert_page_with_sections', 'upsert_managed_component']);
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
/** One target for each field given, a value with parts of its own whole. */
const patched = (on: unknown, fields: Args): string[] =>
  Object.entries(fields).map(([k, v]) => sorted([on, k, v !== null && typeof v === 'object' ? v : null]));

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
  // A picture of an entry's text is named by its place there.
  if (type === 'entry.update' && 'bodyPicture' in op) return null;
  // Which robots setting noindex is depends on the site's visibility.
  if (type === 'site.update' && ('visibility' in op || 'noindex' in op)) return null;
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
      // Which axis a variant is on depends on the one chosen.
      return [...named('prop', a.props), ...patched('field', without(a, 'props', 'variant')), sorted(['variant', a.variant ?? null])];
    case 'edit_selected_list':
      return a.action === 'update' && typeof a.itemId === 'string' ? named(without(a, 'fields'), a.fields) : null;
    case 'edit_selected_table':
      return TABLE_ASSIGNS.has(String(a.action)) ? [sorted(without(a, 'value'))] : null;
    case 'style_selected_element':
    case 'style_definition_element': {
      // A reset takes away what was set before it.
      if (!Array.isArray(a.styles) || a.resetItem !== undefined) return null;
      const on = without(a, 'styles');
      return (a.styles as unknown[]).map((s) => sorted([on, isRecord(s) ? without(s, 'value') : s]));
    }
    case 'edit_definition_node':
      // Exposing an element as a part gives the part's name to it.
      return a.exposeAsPart === undefined
        ? [...named([a.nodeId, 'content'], a.content), ...patched(a.nodeId, without(a, 'nodeId', 'content'))]
        : null;
    case 'bind_definition_field':
      return [sorted(without(a, 'binding', 'eq', 'ne'))];
    case 'edit_section':
      // An item is named by its place in the list, which another change may move.
      return a.action === 'set' && a.item === undefined ? [sorted(without(a, 'text'))] : null;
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

/** What a call changes, as text to compare, and whether it only gives named things new values. Null: can't be told. */
function read({ name, args, page = null }: RetryCall): { key: string; assigns: boolean; repair: boolean } | null {
  if (NEVER.has(name)) return null;
  // Arguments nested too deeply to write out again are the tool's to refuse, never the end of the run.
  try {
    const parsed: unknown = JSON.parse(args);
    if (!isRecord(parsed)) return null;
    const a = without(parsed, ...EXPECTATIONS, ...(REACH_SCOPED.has(name) ? ['scope'] : []));
    const targets = assigned(name, a);
    if (targets && !targets.length) return null;
    return { key: sorted([name, page, targets?.sort() ?? a]), assigns: !!targets, repair: a.repair === true };
  } catch {
    return null;
  }
}

/** A refused change: what it was, and the draft of it held for repair. */
interface Refused {
  step: ChatActivity;
  key: string | null;
  /** It only gave named things new values. */
  assigns: boolean;
  draft: object | null;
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
    const { before, after } = call.drafts ?? { before: [], after: [] };
    const draft = after.find((d) => !before.includes(d)) ?? null;
    // A repair refused in its turn leaves a new draft, which holds what was asked for before it too.
    if (asked?.repair && draft) for (const w of this.waiting) if (w.draft && this.gone(w.draft, call)) w.draft = draft;
    // What a repair asks for is in the draft it is of, not in its own words.
    const key = asked && !asked.repair ? asked.key : null;
    if (key || draft) this.waiting.push({ step, key, assigns: !!asked?.assigns, draft });
  }

  /** A change landed: every refused step that asked for the same one reads as recovered. */
  landed(call: RetryCall) {
    const asked = read(call);
    this.waiting = this.waiting.filter((w) => {
      const same = asked && (asked.repair ? w.draft && this.gone(w.draft, call) : w.key === asked.key);
      if (!same) return true;
      this.recovered.push({ step: w.step, detail: w.step.detail });
      w.step.status = 'done';
      w.step.detail = RECOVERED;
      return false;
    });
    // What anything else refused was about may have moved: only names given new values outlast another such change, and
    // only a draft outlasts the building of another page or component.
    const built = BUILDS.has(call.name);
    this.waiting = this.waiting
      .filter((w) => (asked?.assigns && w.assigns) || (built && w.draft))
      .map((w) => (built ? { ...w, key: null } : w));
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

  private gone = (draft: object, { drafts }: RetryCall) => !!drafts && drafts.before.includes(draft) && !drafts.after.includes(draft);
}
