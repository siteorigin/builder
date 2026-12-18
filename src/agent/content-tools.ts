/**
 * Search and replace across the site's content for the assistant (#1948), on the engine the editor's Find and replace
 * uses: the site's name and description, every page and its search settings, the shared header and footer, table cells,
 * collection layouts and entries. A search lists each match where it is, a page at a time; a replacement is one batch of
 * the same edits Find and replace makes, kept to what the run may change, so it undoes in one step.
 */
import { z } from 'zod';
import type { EditOperation } from '@shared/ops';
import type { OwnerRef } from '@shared/types';
import { isAuthorOp } from '@shared/authors';
import { findContent, planReplace, storedFieldValue, type ContentChange, type ContentField, type ContentMatch } from '@shared/find-content';
import { applyFailure, toolError, type ToolOutcome } from './result';
import type { ToolHost } from './tools';

/** The most matches one search returns; the rest are read from nextOffset. */
export const MAX_SEARCH_HITS = 40;
const DEFAULT_SEARCH_HITS = 20;
/** The most changed places a replacement lists, and matches it names as left alone; the counts are always whole. */
const MAX_LISTED = 30;
const MAX_NOT_REPLACED = 10;
/** The most matches one replacement changes: more is a word too short to mean one thing, and its plan too slow to make. */
export const MAX_REPLACE_MATCHES = 2000;
/** The most matches either tool finds: a word this common is too short to search for, and listing it all would hold up the app. */
export const MAX_FOUND = 10000;
const TOO_COMMON = (query: string) =>
  `"${clip(query, 60)}" matches more than ${MAX_FOUND} times. Use longer words, wholeWord or matchCase.`;

const QUERY = z.string().min(1).max(200).describe('Literal words.');
const MATCH_CASE = z.boolean().optional();
const WHOLE_WORD = z.boolean().optional().describe('Never inside a longer word.');

export const SEARCH_CONTENT_ARGS = z.object({
  query: QUERY,
  matchCase: MATCH_CASE,
  wholeWord: WHOLE_WORD,
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(MAX_SEARCH_HITS).optional()
});

export const REPLACE_TEXT_ARGS = z.object({
  query: QUERY,
  replacement: z.string().max(2000).describe('"" removes the words.'),
  matchCase: MATCH_CASE,
  wholeWord: WHOLE_WORD,
  includeLinks: z.boolean().optional().describe('Also link destinations.'),
  matchIds: z
    .array(z.string().min(1).max(1000))
    .min(1)
    .max(200)
    .optional()
    .describe('Only these search_site_content ids, with its revision.'),
  expectedRevision: z.number().int().optional()
});

export const SEARCH_CONTENT_DESCRIPTION =
  'Find words anywhere in the site, as written: its name, description and publisher details (Published by), the title and message of its holding or lock page while the site shows one, its authors\' names, roles and bios (setting kind "author": a rename changes every post crediting them), pages (sections, table cells, search settings), header, footer, collection layouts and entries, link destinations, and images’ alt text (altText). Use it rather than reading pages and entries one by one. Returns total and matches, each with id, the words around it and where: owner and nodeId with prop, itemId, field or rowId and columnId; entry; or setting. blocked: why it cannot be replaced. More: offset=nextOffset.';
export const SEARCH_CONTENT_BRIEF =
  'Find words across the site (pages, header, footer, tables, search settings, entries): each match with its id, where it is and the words around it. More: offset=nextOffset.';
export const REPLACE_TEXT_DESCRIPTION =
  "Replace words wherever they appear in what this request may change, as one undoable step: text, rich text (formatting and links kept), lists, table cells, images’ alt text, site and page settings, entries and their bylines, and the site's authors (renamed where the directory keeps them, so the posts crediting them keep the credit). Matches as search_site_content does; includeLinks also changes destinations. Returns how many it replaced and where, and what it left alone, with why. Call it once, not once per page.";
export const REPLACE_TEXT_BRIEF =
  'Replace words everywhere this request may change, in one undoable step. Returns how many it replaced and where, and what it left alone, with why.';

type Located = Record<string, unknown>;

/** Where a field is, as the other tools name it: a node's field, an entry's field, or a site or page setting. */
function located(f: ContentField): Located {
  const out: Located = {
    where: clip(f.where, 80),
    ...(f.section !== f.where ? { section: clip(f.section, 80) } : {}),
    label: clip(f.label, 120)
  };
  if (f.alt) out.altText = true;
  if (f.sharedPages !== undefined) out.sharedPages = f.sharedPages;
  if (f.sharedCollections?.length) out.sharedCollections = f.sharedCollections;
  if (f.setting) return { ...out, setting: f.setting };
  if (f.entry)
    return {
      ...out,
      entry: {
        collectionId: f.entry.collectionId,
        entryId: f.entry.entryId,
        field: f.entry.field,
        ...(f.entry.valueName ? { valueName: f.entry.valueName } : {}),
        ...(f.entry.row ? { row: f.entry.row } : {})
      }
    };
  out.owner = f.owner;
  out.nodeId = f.nodeId;
  const s = f.source;
  if (!s) {
    // Fixed in a component's design: the node in that design it comes from.
    if (f.defNodeId) out.designNodeId = f.defNodeId;
  } else if (s.kind === 'node') out.field = s.field;
  else if (s.kind === 'tableColumn') Object.assign(out, { prop: s.prop, columnId: s.columnId });
  else if (s.kind === 'tableCell') Object.assign(out, { prop: s.prop, rowId: s.rowId, columnId: s.columnId });
  else
    Object.assign(out, { prop: s.prop, ...(s.itemId ? { itemId: s.itemId } : {}), ...(s.field !== undefined ? { field: s.field } : {}) });
  return out;
}

const clip = (t: string, max = 160) => (t.length > max ? `${t.slice(0, max)}…` : t);
const hit = (m: ContentMatch) => ({
  id: m.id,
  kind: m.kind,
  ...located(m.field),
  before: clip(m.before, 60),
  match: clip(m.match, 200),
  after: clip(m.after, 80),
  ...(m.blocked ? { blocked: clip(m.blocked, 200) } : {})
});
const changeRow = (c: ContentChange) => ({ ...located(c.field), kind: c.kind, before: clip(c.before), after: clip(c.after) });
const size = (v: unknown) => JSON.stringify(v).length;

/** As many rows as fit in `room` characters, at least one: a result never grows past what one tool result holds. */
function fitting<T>(rows: T[], room: number): T[] {
  const out: T[] = [];
  let used = 0;
  for (const r of rows) {
    used += size(r) + 1;
    if (out.length && used > room) break;
    out.push(r);
  }
  return out;
}
/** The room a page of rows takes, well inside MAX_RESULT_CHARS with the counts beside it. */
const ROWS_ROOM = 16000;

export function runSearchContent(args: z.infer<typeof SEARCH_CONTENT_ARGS>, host: ToolHost): ToolOutcome {
  if (!args.query.trim()) return toolError('INVALID_ARGUMENT', 'query: give the words to find.');
  const matches = findContent(host.state(), args.query, { matchCase: args.matchCase, wholeWord: args.wholeWord, limit: MAX_FOUND + 1 });
  // Counted as far as the cap: past it, the search names no total and lists the first ones.
  const more = matches.length > MAX_FOUND;
  if (more) matches.length = MAX_FOUND;
  const offset = Math.min(args.offset ?? 0, matches.length);
  // Paged by what fits as well as by limit, and on from the last match returned, so none is skipped.
  const page = fitting(matches.slice(offset, offset + (args.limit ?? DEFAULT_SEARCH_HITS)).map(hit), ROWS_ROOM);
  const next = offset + page.length < matches.length ? offset + page.length : null;
  return {
    ok: true,
    content: {
      total: matches.length,
      ...(more ? { totalIsAtLeast: true, note: TOO_COMMON(args.query) } : {}),
      offset,
      nextOffset: next,
      hits: page,
      ...(!matches.length ? { note: 'Nothing in the site matches. Check the spelling, or search for fewer words.' } : {})
    }
  };
}

/**
 * A change to one field of a match's place, as small as the run's reach is asked about: its own field alone (one field
 * of a list item, one cell of a table), holding the value it has. Asked before planning, so a match the run may not
 * change never keeps one it may from being replaced.
 */
function reachProbe(f: ContentField): EditOperation | null {
  if (f.setting?.kind === 'author')
    return { type: 'author.update', authorId: f.setting.authorId, [f.setting.field]: f.value } as EditOperation;
  if (f.setting?.kind === 'identity') return { type: 'site.update', identity: { [f.setting.field]: f.value } } as EditOperation;
  if (f.setting)
    return f.setting.kind === 'site'
      ? ({ type: 'site.update', [f.setting.field]: f.value } as EditOperation)
      : ({ type: 'page.update', pageId: f.setting.pageId, [f.setting.field]: f.value } as EditOperation);
  if (f.entry) return { type: 'entry.update', collectionId: f.entry.collectionId, entryId: f.entry.entryId, title: 'x' } as EditOperation;
  const s = f.source;
  const owner = f.owner as OwnerRef;
  if (!s) return null;
  // An image's alt text goes with its image.
  const value = storedFieldValue(f);
  if (s.kind === 'node') return { type: 'node.setContent', owner, nodeId: f.nodeId, field: s.field, value } as EditOperation;
  if (s.kind === 'tableColumn')
    return {
      type: 'instance.editTable',
      owner,
      nodeId: f.nodeId,
      prop: s.prop,
      action: 'renameColumn',
      columnId: s.columnId,
      value: String(f.value ?? '')
    } as EditOperation;
  if (s.kind === 'tableCell')
    return {
      type: 'instance.editTable',
      owner,
      nodeId: f.nodeId,
      prop: s.prop,
      action: 'setCell',
      rowId: s.rowId,
      columnId: s.columnId,
      value: []
    } as EditOperation;
  if (s.itemId && s.field)
    return {
      type: 'instance.setProp',
      owner,
      nodeId: f.nodeId,
      prop: s.prop,
      itemId: s.itemId,
      value: { [s.field]: value }
    } as EditOperation;
  return {
    type: 'instance.setProp',
    owner,
    nodeId: f.nodeId,
    prop: s.prop,
    ...(s.field !== undefined ? { field: s.field } : {}),
    value
  } as EditOperation;
}

/**
 * What a planned edit changes, named the same way for a match: the site's details, a page's settings, an entry, or one
 * field (a list item's, when it is one) of one node. A planned edit the run may not make leaves its matches alone.
 */
function opTarget(op: EditOperation): string {
  switch (op.type) {
    case 'site.update':
      return 'site';
    case 'page.update':
      return `page:${op.pageId}`;
    case 'author.update':
      return `author:${op.authorId}`;
    case 'entry.update':
      return `entry:${op.collectionId}:${op.entryId}`;
    case 'node.setContent':
      return `node:${op.owner.kind}:${op.owner.id}:${op.nodeId}::`;
    case 'instance.editTable':
      return `node:${op.owner.kind}:${op.owner.id}:${op.nodeId}:${op.prop}:`;
    case 'instance.setProp':
      return `node:${op.owner.kind}:${op.owner.id}:${op.nodeId}:${op.prop}:${op.itemId ?? ''}`;
    default:
      return `op:${op.type}`;
  }
}

function matchTarget(m: ContentMatch): string {
  const f = m.field;
  if (f.setting?.kind === 'author') return `author:${f.setting.authorId}`;
  if (f.setting) return f.setting.kind === 'page' ? `page:${f.setting.pageId}` : 'site';
  if (f.entry) return `entry:${f.entry.collectionId}:${f.entry.entryId}`;
  const s = f.source;
  const node = `node:${f.owner.kind}:${f.owner.id}:${f.nodeId}`;
  if (!s || s.kind === 'node') return `${node}::`;
  if (s.kind === 'tableColumn' || s.kind === 'tableCell') return `${node}:${s.prop}:`;
  // A list item's field is changed with the rest of its item; any other property alone.
  return `${node}:${s.prop}:${s.itemId && s.field ? s.itemId : ''}`;
}

/** Build the review from the plan after scope, locked fields and unchanged matches have been accounted for. */
function replacementReview(args: z.infer<typeof REPLACE_TEXT_ARGS>, changes: ContentChange[]): string {
  const find = JSON.stringify(args.query);
  const lines = [
    args.replacement ? `Replace ${find} with ${JSON.stringify(args.replacement)}.` : `Remove ${find}.`,
    changes.length === 1 ? 'This changes one field.' : `This changes ${changes.length} fields.`
  ];
  const links = changes.filter((c) => c.kind === 'link').length;
  if (links) lines.push(links === 1 ? 'One link destination will change.' : `${links} link destinations will change.`);
  const shown = changes.slice(0, 12);
  for (const { field, before, after } of shown) {
    let start = 0;
    while (start < before.length && before[start] === after[start]) start++;
    const excerpt = (value: string) => JSON.stringify((start > 30 ? '…' : '') + clip(value.slice(Math.max(0, start - 30)), 100));
    const place = [...new Set([field.where, field.section, field.label])].filter(Boolean).map((s) => clip(s.replace(/\s+/g, ' '), 70));
    lines.push(`${place.join(', ')} from ${excerpt(before)} to ${excerpt(after)}`);
  }
  if (changes.length > shown.length) lines.push(`Showing the first ${shown.length} of ${changes.length} fields.`);
  return lines.join('\n');
}

export async function runReplaceText(args: z.infer<typeof REPLACE_TEXT_ARGS>, host: ToolHost, callId: string): Promise<ToolOutcome> {
  if (!args.query.trim()) return toolError('INVALID_ARGUMENT', 'query: give the words to replace.');
  // A match's id names where it was at the search's revision: the words there may have moved since.
  if (args.matchIds && args.expectedRevision === undefined)
    return toolError('INVALID_ARGUMENT', 'expectedRevision: send the revision search_site_content returned with the matchIds.');
  const revision = host.revision();
  if (args.expectedRevision !== undefined && args.expectedRevision !== revision)
    return toolError(
      'STALE_REVISION',
      `The site changed since revision ${args.expectedRevision} (now ${revision}). Search again with search_site_content, then replace.`,
      { revision }
    );
  const state = host.state();
  const found = findContent(state, args.query, { matchCase: args.matchCase, wholeWord: args.wholeWord, limit: MAX_FOUND + 1 });
  if (found.length > MAX_FOUND) return toolError('INVALID_ARGUMENT', `${TOO_COMMON(args.query)} Nothing was replaced.`);
  let chosen = found;
  if (args.matchIds) {
    const byId = new Map(found.map((m) => [m.id, m]));
    const unknown = args.matchIds.filter((id) => !byId.has(id));
    if (unknown.length)
      return toolError(
        'INVALID_ARGUMENT',
        `No match of "${clip(args.query, 60)}" has the id ${unknown
          .slice(0, 3)
          .map((id) => JSON.stringify(clip(id, 120)))
          .join(', ')} at revision ${revision}. Nothing was replaced. Search again and use the ids it returns.`
      );
    chosen = [...new Set(args.matchIds)].map((id) => byId.get(id)!);
  }
  const notReplaced: Array<{ m: ContentMatch; reason: string }> = [];
  const outside = (m: ContentMatch, why: string) => notReplaced.push({ m, reason: `Outside what this request may change: ${why}` });
  // Destinations change only when asked: replacing a name never moves where a link goes.
  let usable: ContentMatch[] = [];
  // The site's authors are the host's (#4332): a live session guest's request never renames or rewrites one.
  const guest = !!host.delegated?.();
  for (const m of chosen) {
    if (guest && m.field.setting?.kind === 'author') notReplaced.push({ m, reason: 'Only the host can change the site’s authors.' });
    else if (m.kind === 'link' && !args.includeLinks)
      notReplaced.push({ m, reason: 'A link destination: send includeLinks to change destinations too.' });
    else if (m.blocked) notReplaced.push({ m, reason: m.blocked });
    else usable.push(m);
  }
  // Kept to what the run may change, field by field, before anything is planned.
  if (host.outsideReach) {
    const asked = new Map<string, string | null>();
    usable = usable.filter((m) => {
      // Asked once for each field, however many matches it holds.
      if (!asked.has(m.field.key)) {
        const probe = reachProbe(m.field);
        asked.set(m.field.key, probe ? host.outsideReach!([probe]) : null);
      }
      const why = asked.get(m.field.key);
      if (why) outside(m, why);
      return !why;
    });
  }
  // Counted once the run's reach is known: matches it may not change cost no planning.
  if (usable.length > MAX_REPLACE_MATCHES)
    return toolError(
      'INVALID_ARGUMENT',
      `"${clip(args.query, 60)}" matches ${usable.length} times this request may change, more than ${MAX_REPLACE_MATCHES} one replacement changes. Nothing was replaced. Use longer words, wholeWord or matchCase, or choose matches with matchIds.`
    );
  let plan = planReplace(state, usable, args.replacement);
  // And edit by edit as planned (a list item's fields go together): one the run may not make leaves its matches alone.
  if (!plan.error && plan.operations.length && host.outsideReach) {
    const refused = new Map<string, string>();
    for (const op of plan.operations) {
      const why = host.outsideReach([op]);
      if (why) refused.set(opTarget(op), why);
    }
    if (refused.size) {
      for (const m of usable) {
        const why = refused.get(matchTarget(m));
        if (why) outside(m, why);
      }
      usable = usable.filter((m) => !refused.has(matchTarget(m)));
      plan = planReplace(state, usable, args.replacement);
    }
  }
  if (plan.error) return toolError('VALIDATION_FAILED', `${plan.error} Nothing was replaced. Narrow it with matchIds, or use other words.`);
  // A match the edits leave as it was: it already read as the replacement, or the project stores it so.
  const replaced = new Set(plan.replaced ?? []);
  for (const m of usable) if (!replaced.has(m.id)) notReplaced.push({ m, reason: 'Already reads as the replacement.' });
  const examples = fitting(
    notReplaced
      .slice(0, MAX_NOT_REPLACED)
      .map(({ m, reason }) => ({ id: m.id, ...located(m.field), match: clip(m.match, 120), reason: clip(reason, 240) })),
    ROWS_ROOM / 3
  );
  const left = {
    notReplaced: notReplaced.length,
    ...(notReplaced.length
      ? {
          notReplacedExamples: examples,
          ...(notReplaced.length > examples.length ? { notReplacedMore: notReplaced.length - examples.length } : {})
        }
      : {})
  };
  if (!plan.operations.length) {
    const note = !found.length
      ? 'Nothing in the site matches. Check the spelling, or search with search_site_content.'
      : usable.length
        ? 'Every match already reads as the replacement.'
        : 'No match could be replaced here: see notReplaced.';
    return { ok: true, content: { replaced: 0, total: found.length, ...left, note } };
  }
  if (host.reviewReplacement && !(await host.reviewReplacement(replacementReview(args, plan.changes))))
    return toolError('SCOPE_MISMATCH', 'The author did not confirm replacing text. Nothing was replaced. Stop editing.', {
      recoverable: false
    });
  // Never apply the preview to newer content. The original revision accompanies this exact batch.
  const operations = plan.operations;
  // An entry's words, or a collection layout's, are written only through the grant for exactly this batch.
  const reachesCollections = operations.some(
    (o) => o.type.startsWith('entry.') || ['template', 'archive'].includes((o as { owner?: { kind?: string } }).owner?.kind ?? '')
  );
  // And an author's name, role or bio only through the grant for exactly the changes planned (#4332).
  const authorOps = operations.filter(isAuthorOp);
  const label = `Replace “${clip(args.query.trim(), 40)}” with “${clip(args.replacement, 40)}”`;
  const grants = {
    ...(reachesCollections ? { collectionWrite: { kind: 'textReplace' as const, operations } } : {}),
    ...(authorOps.length ? { authorWrite: { operations: authorOps } } : {})
  };
  const res = await host.apply(
    operations,
    args.expectedRevision ?? revision,
    label,
    callId,
    Object.keys(grants).length ? grants : undefined
  );
  if (!res.ok)
    return applyFailure(
      res,
      res.error?.code === 'STALE_REVISION' ? 'Nothing was replaced. Search again, then replace.' : 'Nothing was replaced.'
    );
  const changed = plan.changes.filter((c) => !c.knockOn);
  const knockOn = plan.changes.filter((c) => c.knockOn);
  // Listed as far as fits beside the counts, which are always whole.
  const rows = fitting(changed.slice(0, MAX_LISTED).map(changeRow), ROWS_ROOM - size(left));
  const also = fitting(knockOn.slice(0, MAX_NOT_REPLACED).map(changeRow), Math.max(0, ROWS_ROOM - size(left) - size(rows)));
  return {
    ok: true,
    mutated: true,
    ops: operations,
    results: res.results,
    content: {
      revision: res.revision,
      replaced: replaced.size,
      total: found.length,
      fieldsChanged: changed.length,
      changed: rows,
      ...(changed.length > rows.length ? { changedMore: changed.length - rows.length } : {}),
      ...(knockOn.length
        ? { alsoChanged: also, ...(knockOn.length > also.length ? { alsoChangedMore: knockOn.length - also.length } : {}) }
        : {}),
      ...left,
      ...(plan.notice ? { notice: plan.notice } : {})
    }
  };
}
