/**
 * Which refused steps a later step of the same run made good (#6941). A step counts as a retry only when it is the next
 * change to land, so both calls were made on the same project and every name in them means the same thing, and when it
 * makes the same change to the same targets: what a call changes is read from its arguments, its new values left out,
 * since a retry usually corrects the value that was refused. Anything but giving named things new values (adding,
 * moving, removing) has to be the same whole call. A retry missed leaves a step marked as it was, while one wrongly
 * found would hide a missing change. A new page repaired from its refused draft is told by that draft, when all the repair
 * changes is values its sections were given.
 */
import type { ChatActivity } from '@shared/api';

type Args = Record<string, unknown>;

/** What a refused step that a later one made good says, in place of what went wrong. */
export const RECOVERED = 'This try was refused, so the same change was tried again, and it worked.';

/** What a call is checked against, never what it changes. */
const EXPECTATIONS = ['expectedRevision', 'expectedHash'];
/**
 * The tools a retry is told for: one write to the site's documents, which lands whole or not at all. Others can land with
 * part of what was asked left out (a sync without its pictures, a site-wide replacement), so they never count. A page
 * build can too, and says so in its result, which its caller reads.
 */
const WHOLE = new Set([
  'apply_operations',
  'edit_collection_layout',
  'set_selected_style',
  'set_selected_text',
  'update_selected_props',
  'edit_selected_list',
  'edit_selected_table',
  'style_selected_element',
  'style_definition_element',
  'edit_definition_node',
  'bind_definition_field',
  'edit_section',
  'update_page_seo',
  'upsert_page_with_sections'
]);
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
/** A value that is set as it is given. An engine leaves out a field of an object it doesn't know, and an empty one may set nothing. */
const plain = (v: unknown): boolean => (typeof v === 'string' ? v.trim() !== '' : typeof v === 'number' || typeof v === 'boolean');
/** One target for each field given, by its name and the parts of it that are set. */
const named = (on: unknown, fields: unknown): string[] =>
  Object.entries(isRecord(fields) ? fields : {})
    .map(([k, v]) => sorted([on, k, parts(v)]))
    .sort();
/** Fields whose value decides what else the change reaches: the page a translation is linked to, or whose noindex is set. */
const REACHES = new Set(['linkTranslationTo', 'visibility']);
/** One target for each field given, a value with parts of its own whole. */
const patched = (on: unknown, fields: Args): string[] =>
  Object.entries(fields)
    .map(([k, v]) => sorted([on, k, (v !== null && typeof v === 'object') || REACHES.has(k) ? v : null]))
    .sort();

/** What each operation of a batch sets, in order, since one may decide what the next finds, or null when any of them does something else. */
function batchTargets(ops: unknown): string[] | null {
  if (!Array.isArray(ops)) return null;
  const targets = ops.map(operationTargets);
  return targets.includes(null) ? null : targets.map(sorted);
}

function operationTargets(op: unknown): string[] | null {
  if (!isRecord(op)) return null;
  const type = String(op.type);
  switch (type) {
    case 'node.setStyle':
      return [sorted(without(op, 'value'))];
    case 'node.setContent':
      return [sorted([without(op, 'value'), parts(op.value)])];
    case 'instance.setProp':
    case 'token.set':
      return plain(op.value) ? [sorted(without(op, 'value'))] : null;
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
      if (!Object.values({ ...without(a, 'props', 'variant'), ...(isRecord(a.props) ? a.props : {}) }).every(plain)) return null;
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
  /** The refused page drafts held for repair, before the call and after it. */
  drafts?: { before: readonly object[]; after: readonly object[] };
}

/** Whether one value has the parts another had, whatever each is now. */
function sameParts(was: unknown, now: unknown): boolean {
  if (Array.isArray(was)) return Array.isArray(now) && now.length === was.length && was.every((w, i) => sameParts(w, now[i]));
  if (!isRecord(was)) return !Array.isArray(now) && !isRecord(now) && now !== undefined;
  return isRecord(now) && sorted(parts(was)) === sorted(parts(now)) && Object.entries(was).every(([k, w]) => sameParts(w, now[k]));
}
/**
 * Whether a repair changes nothing of its draft but the values in its sections' props. Each section it sends again
 * replaces the held one whole, but for the placement and sample prices the draft keeps (macros.ts). Only a new page's
 * can be told: on one that exists, what a section changes depends on what is stored there (its items, its locks).
 */
function onlyCorrects(draft: Args, repair: Args): boolean {
  const { sections, ...rest } = without(repair, 'repair', 'slug');
  const held = draft.sections;
  if (draft.pageId !== null || !Array.isArray(held) || !Array.isArray(sections)) return false;
  if (Object.entries(rest).some(([k, v]) => sorted([v]) !== sorted([draft[k]]))) return false;
  return sections.every((section) => {
    const was: unknown = isRecord(section) ? held[Number(section.index)] : undefined;
    if (!isRecord(section) || !isRecord(was)) return false;
    const kept = ['props', 'placement', 'samplePrices'];
    const placed = isRecord(was.placement) ? was.placement : {};
    if (Object.entries(section.placement ?? {}).some(([k, v]) => sorted([v]) !== sorted([placed[k]]))) return false;
    return sorted(without(section, 'index', ...kept)) === sorted(without(was, ...kept)) && sameParts(was.props ?? {}, section.props ?? {});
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
  if (!WHOLE.has(name)) return null;
  // Arguments nested too deeply to write out again are the tool's to refuse, never the end of the run.
  try {
    const parsed: unknown = JSON.parse(args);
    if (!isRecord(parsed)) return null;
    // A batch's `scope` is the reach it asks to be held to; a style tool's is the screen size, part of the target.
    const a = without(parsed, ...EXPECTATIONS, ...(name === 'apply_operations' ? ['scope'] : []));
    const targets = assigned(name, a);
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

/** Whether a repair is of the draft a refused change left, and only corrects it. */
function repairs(asked: Asked, { drafts }: RetryCall, { draft }: Refused): boolean {
  if (!asked.repair || !drafts || !draft) return false;
  return drafts.before.includes(draft) && !drafts.after.includes(draft) && onlyCorrects({ ...draft }, asked.args);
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
    // A repair refused in its turn leaves a new draft of the same page.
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
