/**
 * Search and replace across the site's content for the assistant (#1948), on the engine the editor's Find and replace
 * uses: the site's name and description, every page and its search settings, the shared header and footer, table cells,
 * collection layouts and entries. A search lists each match where it is, a page at a time; a replacement is one batch of
 * the same edits Find and replace makes, kept to what the run may change, so it undoes in one step.
 */
import { z } from 'zod';
import type { EditOperation } from '@shared/ops';
import { findContent, planReplace, type ContentChange, type ContentMatch } from '../renderer/src/lib/find-content';
import { applyFailure, toolError, type ToolOutcome } from './result';
import type { ToolHost } from './tools';

/** The most matches one search returns; the rest are read from nextOffset. */
export const MAX_SEARCH_HITS = 40;
const DEFAULT_SEARCH_HITS = 20;
/** The most changed places a replacement lists, and matches it names as left alone; the counts are always whole. */
const MAX_LISTED = 30;
const MAX_NOT_REPLACED = 10;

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
  matchIds: z.array(z.string().min(1).max(1000)).min(1).max(200).optional().describe('Only these search_site_content ids.'),
  expectedRevision: z.number().int().optional()
});

export const SEARCH_CONTENT_DESCRIPTION =
  'Find words anywhere in the site, as written: its name and description, pages (sections, table cells, search settings), header, footer, collection layouts and entries, and link destinations. Use it rather than reading pages and entries one by one. Returns total and matches, each with id, the words around it and where: owner and nodeId with prop, itemId, field or rowId and columnId; entry; or setting. blocked: why it cannot be replaced. More: offset=nextOffset.';
export const SEARCH_CONTENT_BRIEF = 'Find words across the site (pages, header, footer, tables, search settings, entries): each match with its id, where it is and the words around it. More: offset=nextOffset.';
export const REPLACE_TEXT_DESCRIPTION =
  'Replace words wherever they appear in what this request may change, as one undoable step: text, rich text (formatting and links kept), lists, table cells, site and page settings, and entries. Matches as search_site_content does; includeLinks also changes destinations. Returns how many it replaced and where, and what it left alone, with why. Call it once, not once per page.';
export const REPLACE_TEXT_BRIEF = 'Replace words everywhere this request may change, in one undoable step. Returns how many it replaced and where, and what it left alone, with why.';

type Located = Record<string, unknown>;

/** Where a match is, as the other tools name it: a node's field, an entry's field, or a site or page setting. */
function located(m: ContentMatch): Located {
  const f = m.field;
  const out: Located = { where: f.where, ...(f.section !== f.where ? { section: f.section } : {}), label: f.label };
  if (f.sharedPages) out.sharedPages = f.sharedPages;
  if (f.setting) return { ...out, setting: f.setting };
  if (f.entry) return { ...out, entry: { collectionId: f.entry.collectionId, entryId: f.entry.entryId, field: f.entry.field, ...(f.entry.valueName ? { valueName: f.entry.valueName } : {}) } };
  out.owner = f.owner;
  out.nodeId = f.nodeId;
  const s = f.source;
  if (!s) {
    // Fixed in a component's design: the node in that design it comes from.
    if (f.defNodeId) out.designNodeId = f.defNodeId;
  } else if (s.kind === 'node') out.field = s.field;
  else if (s.kind === 'tableColumn') Object.assign(out, { prop: s.prop, columnId: s.columnId });
  else if (s.kind === 'tableCell') Object.assign(out, { prop: s.prop, rowId: s.rowId, columnId: s.columnId });
  else Object.assign(out, { prop: s.prop, ...(s.itemId ? { itemId: s.itemId } : {}), ...(s.field !== undefined ? { field: s.field } : {}) });
  return out;
}

const hit = (m: ContentMatch) => ({ id: m.id, kind: m.kind, ...located(m), before: m.before, match: m.match, after: m.after, ...(m.blocked ? { blocked: m.blocked } : {}) });

export function runSearchContent(args: z.infer<typeof SEARCH_CONTENT_ARGS>, host: ToolHost): ToolOutcome {
  if (!args.query.trim()) return toolError('INVALID_ARGUMENT', 'query: give the words to find.');
  const matches = findContent(host.state(), args.query, { matchCase: args.matchCase, wholeWord: args.wholeWord });
  const offset = Math.min(args.offset ?? 0, matches.length);
  const page = matches.slice(offset, offset + (args.limit ?? DEFAULT_SEARCH_HITS));
  const next = offset + page.length < matches.length ? offset + page.length : null;
  return { ok: true, content: { total: matches.length, offset, nextOffset: next, hits: page.map(hit), ...(!matches.length ? { note: 'Nothing in the site matches. Check the spelling, or search for fewer words.' } : {}) } };
}

/**
 * What a planned edit changes, named the same way for a match: the site's details, a page's settings, an entry, or one
 * field (a list item's, when it is one) of one node. An edit the run may not make leaves the matches it was for alone.
 */
function opTarget(op: EditOperation): string {
  switch (op.type) {
    case 'site.update':
      return 'site';
    case 'page.update':
      return `page:${op.pageId}`;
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
  if (f.setting) return f.setting.kind === 'site' ? 'site' : `page:${f.setting.pageId}`;
  if (f.entry) return `entry:${f.entry.collectionId}:${f.entry.entryId}`;
  const s = f.source;
  const node = `node:${f.owner.kind}:${f.owner.id}:${f.nodeId}`;
  if (!s || s.kind === 'node') return `${node}::`;
  if (s.kind === 'tableColumn' || s.kind === 'tableCell') return `${node}:${s.prop}:`;
  // A list item's field is changed with the rest of its item; any other property alone.
  return `${node}:${s.prop}:${s.itemId && s.field ? s.itemId : ''}`;
}

const clip = (t: string, max = 160) => (t.length > max ? `${t.slice(0, max)}…` : t);
const changeRow = (c: ContentChange) => ({ where: c.field.where, label: c.field.label, kind: c.kind, before: clip(c.before), after: clip(c.after) });

export async function runReplaceText(args: z.infer<typeof REPLACE_TEXT_ARGS>, host: ToolHost, callId: string): Promise<ToolOutcome> {
  if (!args.query.trim()) return toolError('INVALID_ARGUMENT', 'query: give the words to replace.');
  const revision = host.revision();
  if (args.expectedRevision !== undefined && args.expectedRevision !== revision) return toolError('STALE_REVISION', `The site changed since revision ${args.expectedRevision} (now ${revision}). Search again with search_site_content, then replace.`, { revision });
  const state = host.state();
  const found = findContent(state, args.query, { matchCase: args.matchCase, wholeWord: args.wholeWord });
  let chosen = found;
  if (args.matchIds) {
    const byId = new Map(found.map((m) => [m.id, m]));
    const unknown = args.matchIds.filter((id) => !byId.has(id));
    if (unknown.length) return toolError('INVALID_ARGUMENT', `No match of "${clip(args.query, 60)}" has the id ${unknown.slice(0, 3).map((id) => JSON.stringify(id)).join(', ')} at revision ${revision}. Nothing was replaced. Search again and use the ids it returns.`);
    chosen = [...new Set(args.matchIds)].map((id) => byId.get(id)!);
  }
  const notReplaced: Array<{ m: ContentMatch; reason: string }> = [];
  // Destinations change only when asked: replacing a name never moves where a link goes.
  const links = args.includeLinks ? [] : chosen.filter((m) => m.kind === 'link');
  for (const m of links) notReplaced.push({ m, reason: 'A link destination: send includeLinks to change destinations too.' });
  let usable = chosen.filter((m) => (args.includeLinks || m.kind !== 'link') && !m.blocked);
  for (const m of chosen) if (m.blocked && (args.includeLinks || m.kind !== 'link')) notReplaced.push({ m, reason: m.blocked });
  let plan = planReplace(state, usable, args.replacement);
  // Kept to what the run may change: an edit outside its selection, page, post or layout leaves its matches as they are.
  if (!plan.error && plan.operations.length && host.outsideReach) {
    const refused = new Map<string, string>();
    for (const op of plan.operations) {
      const why = host.outsideReach([op]);
      if (why) refused.set(opTarget(op), why);
    }
    if (refused.size) {
      for (const m of usable) {
        const why = refused.get(matchTarget(m));
        if (why) notReplaced.push({ m, reason: `Outside what this request may change: ${why}` });
      }
      usable = usable.filter((m) => !refused.has(matchTarget(m)));
      plan = planReplace(state, usable, args.replacement);
    }
  }
  if (plan.error) return toolError('VALIDATION_FAILED', `${plan.error} Nothing was replaced. Narrow it with matchIds, or use other words.`);
  const left = {
    notReplaced: notReplaced.length,
    ...(notReplaced.length
      ? {
          notReplacedExamples: notReplaced.slice(0, MAX_NOT_REPLACED).map(({ m, reason }) => ({ id: m.id, ...located(m), match: m.match, reason })),
          ...(notReplaced.length > MAX_NOT_REPLACED ? { notReplacedMore: notReplaced.length - MAX_NOT_REPLACED } : {})
        }
      : {})
  };
  if (!plan.operations.length) {
    const note = !found.length ? 'Nothing in the site matches. Check the spelling, or search with search_site_content.' : usable.length ? 'Every match already reads as the replacement.' : 'No match could be replaced here: see notReplaced.';
    return { ok: true, content: { replaced: 0, total: found.length, ...left, note } };
  }
  const operations = plan.operations;
  // An entry's words, or a collection layout's, are written only through the grant for exactly this batch.
  const reachesCollections = operations.some((o) => o.type.startsWith('entry.') || ['template', 'archive'].includes((o as { owner?: { kind?: string } }).owner?.kind ?? ''));
  const label = `Replace “${clip(args.query.trim(), 40)}” with “${clip(args.replacement, 40)}”`;
  const res = await host.apply(operations, args.expectedRevision ?? revision, label, callId, reachesCollections ? { collectionWrite: { kind: 'textReplace', operations } } : undefined);
  if (!res.ok) return applyFailure(res, res.error?.code === 'STALE_REVISION' ? 'Nothing was replaced. Search again, then replace.' : 'Nothing was replaced.');
  const changed = plan.changes.filter((c) => !c.knockOn);
  const knockOn = plan.changes.filter((c) => c.knockOn);
  return {
    ok: true,
    mutated: true,
    ops: operations,
    results: res.results,
    content: {
      revision: res.revision,
      replaced: plan.replaced?.length ?? 0,
      total: found.length,
      fieldsChanged: changed.length,
      changed: changed.slice(0, MAX_LISTED).map(changeRow),
      ...(changed.length > MAX_LISTED ? { changedMore: changed.length - MAX_LISTED } : {}),
      ...(knockOn.length ? { alsoChanged: knockOn.slice(0, MAX_NOT_REPLACED).map(changeRow) } : {}),
      ...left,
      ...(plan.notice ? { notice: plan.notice } : {})
    }
  };
}
