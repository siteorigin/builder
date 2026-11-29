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

const QUERY = z.string().min(1).max(200).describe('The words to find, exactly as written: literal characters, any spacing between words.');
const MATCH_CASE = z.boolean().optional().describe('Only where the capitals match. Default false.');
const WHOLE_WORD = z.boolean().optional().describe('Only where the words stand on their own, never inside a longer word. Default false.');

export const SEARCH_CONTENT_ARGS = z.object({
  query: QUERY,
  matchCase: MATCH_CASE,
  wholeWord: WHOLE_WORD,
  offset: z.number().int().min(0).optional().describe('The match to start from: 0, or the nextOffset a search returned.'),
  limit: z.number().int().min(1).max(MAX_SEARCH_HITS).optional().describe(`How many matches (default ${DEFAULT_SEARCH_HITS}).`)
});

export const REPLACE_TEXT_ARGS = z.object({
  query: QUERY,
  replacement: z.string().max(2000).describe('The words to put in place of each match, exactly as they should read; "" removes them.'),
  matchCase: MATCH_CASE,
  wholeWord: WHOLE_WORD,
  includeLinks: z.boolean().optional().describe('Also change the destinations (link addresses, emails, phone numbers) the words are found in. Default false: only the words visitors read.'),
  matchIds: z.array(z.string().min(1).max(1000)).min(1).max(200).optional().describe('Only these matches, by the ids search_site_content returned at this revision. Omitted: every match.'),
  expectedRevision: z.number().int().optional().describe('The revision your search read. Mismatches are rejected; search again.')
});

export const SEARCH_CONTENT_DESCRIPTION =
  'Find words anywhere in the site, exactly as written: the site name and default description, every page (its sections, table cells and its own search title and description), the shared header and footer, collection layouts and every collection entry (title, excerpt, text, search settings and custom fields), and the destinations links go to. Use it to find where a phrase, name, phone number, email or address appears instead of reading pages and entries one by one. Returns the total and a page of matches, each with its id, the words around it and where it is: owner and nodeId with prop, itemId, field, rowId or columnId for page content; entry with collectionId, entryId and field; or setting for the site or a page. blocked says why a match cannot be replaced from chat. More: offset=nextOffset.';
export const SEARCH_CONTENT_BRIEF = 'Find words across the whole site (pages, header, footer, tables, search settings, entries), each match with its id, where it is and the words around it. More: offset=nextOffset.';
export const REPLACE_TEXT_DESCRIPTION =
  'Replace words wherever they appear in what this request may change, in one step the author can undo: page text, rich text (its formatting and links kept), list items, table cells, the site name and description, pages\' and entries\' search titles and descriptions, and collection entries. Literal text, the same matching as search_site_content; includeLinks also changes destinations; matchIds narrows it to chosen matches. Matches it cannot change (in a component\'s design, a synced collection, part of a link, or outside what this request may change) are left as they are and listed with why. Returns how many matches it replaced and where. Call it once with every match rather than once per page.';
export const REPLACE_TEXT_BRIEF = 'Replace words everywhere this request may change (text, rich text, tables, search settings, entries) in one undoable step. Returns how many it replaced and where, and any it could not, with why.';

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
