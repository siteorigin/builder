/**
 * connect_collection_list (#679): show a collection's entries in a placed section's list (a Team grid's people from a
 * Team collection), or change which entries a collection loop repeats, in one call with a closed query a
 * grammar-constrained model can send. It compiles to instance.setListSource or node.setRepeatSource, which the engine
 * checks (the collection, its fields, which item fields an entry fills), applied with the run's scope check like any
 * other edit. The two operations are not offered as raw operations: this tool is the assistant's one way to them.
 */
import { z } from 'zod';
import type { OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { CURRENT_COLLECTION, QUERY_OPERATORS, TODAY } from '@shared/collection-query';
import { getTree, displayName } from '@engine/tree';
import { isCollectionLoop } from '@shared/types';
import { listEmptyMessage } from '@shared/collection-rows';
import { TEXT_LIMITS } from '@shared/text-limits';
import { fieldError, type FieldIssue } from './macros';
import type { JsonSchema } from './propschema';
import type { ToolHost, ToolOutcome } from './tools';
import type { AuthorityGrants } from './scope';
import { applyFailure } from './result';
import { OPEN_COLLECTION_ID } from './collection-tools';

/** The owner shape every tool shares, so a constrained grammar spells it once (see tools.ts). */
const owner = z.object({ kind: z.enum(['page', 'shell', 'component', 'template', 'archive']), id: z.string() });

// A synced entry's ID in its source (externalId) is up to 512 characters, and an exact query names it whole.
const scalar = z.union([z.string().max(512), z.number(), z.boolean()]);
export const COLLECTION_QUERY = z
  .object({
    collectionId: z
      .string()
      .min(1)
      .max(60)
      .describe(`A collection from read_project collections; "${CURRENT_COLLECTION}" in a collection's layout is its own.`),
    where: z
      .array(
        z
          .object({
            field: z
              .string()
              .min(1)
              .max(80)
              .describe(
                "title, publishedAt, terms.<grouping> (a term by name or ID), field.<name>, externalId (a synced entry's record ID in its source)..."
              ),
            op: z.enum(QUERY_OPERATORS),
            value: z
              .union([scalar, z.array(scalar).max(50)])
              .optional()
              .describe(
                `A list for in; true or false for exists (default true); one value for the rest. A date is YYYY-MM-DD, or "${TODAY}" with eq, ne, gt, gte, lt or lte for the date the list is seen on (the website keeps it to each visitor's date): upcoming events are gte "${TODAY}", past ones lt "${TODAY}". A date field with a time (YYYY-MM-DDTHH:MM) compares with a date by its day, and sorts to the minute.`
              )
          })
          .strict()
      )
      .max(10)
      .optional()
      .describe('Filters every entry must pass.'),
    sort: z
      .array(
        z
          .object({
            field: z.string().min(1).max(80).describe('A field, or "entryOrder" for the collection\'s own order.'),
            direction: z.enum(['asc', 'desc']).optional()
          })
          .strict()
      )
      .max(4)
      .optional(),
    limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).max(1000).optional(),
    excludeCurrent: z.boolean().optional().describe("In a collection's entry layout: leave out the entry the page is for.")
  })
  .strict();

export const CONNECT_LIST_ARGS = z
  .object({
    owner,
    nodeId: z.string().min(1).max(80).describe('A placed section with a list property (a Team grid, say), or a collection loop.'),
    prop: z.string().min(1).max(60).optional().describe('A placed section: the list property whose items the entries become.'),
    query: COLLECTION_QUERY.optional().describe('Which entries, in what order, and how many. Drafts are always left out.'),
    fields: z
      .array(
        z
          .object({
            itemField: z.string().min(1).max(60).describe("The list item's field."),
            entryField: z
              .string()
              .min(1)
              .max(80)
              .describe(
                'title, excerpt, publishedAt, featuredImage, categories, terms.<grouping>, field.<name>, id, slug or entryLink (a link to its page).'
              )
          })
          .strict()
      )
      .max(30)
      .optional()
      .describe(
        'A placed section: which entry field fills each item field. Every field an item needs must be filled; others show their default, or nothing where the default is sample copy.'
      ),
    disconnect: z.boolean().optional().describe('A placed section: show its own items again, as it kept them.'),
    archivePage: z
      .boolean()
      .optional()
      .describe(
        "A collection loop in a collection's index layout: repeat the entries of the index page shown (its share of the index or of one category, page by page) instead of a query."
      ),
    browse: z
      .boolean()
      .optional()
      .describe(
        "true lets visitors search, filter and sort the entries this list shows (only those: the query still decides which), with the controls the collection's browse setting offers (define_collection browse). false stops it; left out keeps what the list has. Not with archivePage, whose index browses by the collection's setting."
      ),
    empty: z
      .string()
      .max(TEXT_LIMITS.listEmpty)
      .optional()
      .describe(
        'Plain text visitors read in the list\'s place while its query finds no published entry, written in the page\'s own language ("No tours match these filters."). "" removes it (the list then shows nothing); left out keeps what the list has. On a list already connected, it may be sent alone to change only the message. Not with disconnect or archivePage.'
      )
  })
  .strict();
export type ConnectListArgs = z.infer<typeof CONNECT_LIST_ARGS>;

export const CONNECT_LIST_DESCRIPTION =
  "Show a collection's entries on the site: connect a placed section's list property to a collection (each entry one item, its fields mapped to the item's), or change which entries a collection loop repeats. query chooses the entries: filters, sort and how many. browse: true lets visitors search, filter and sort those entries on the site. empty is the message shown in the list's place while the query finds nothing. disconnect: true shows the section's own items again. Drafts never show.";
export const CONNECT_LIST_BRIEF =
  "A section's list from a collection (prop and fields map entry fields to item fields), or a collection loop's entries (query only).";

const schemaOf = (args: z.ZodType): JsonSchema & { properties: Record<string, unknown> } => {
  const schema = z.toJSONSchema(args, { unrepresentable: 'any', io: 'input' }) as JsonSchema & { properties: Record<string, unknown> };
  delete schema.$schema;
  return schema;
};

/**
 * connect_collection_list's schema for one run: the collections as a closed choice, with "$current" where the run is in
 * a collection's layout. `owner`: the one owner a run limited to a layout writes. `open`: any collection ID, in a run
 * offered define_collection, whose new collection a closed choice could not hold (#1952).
 */
export function connectListSchema(state: ProjectState, pinned?: OwnerRef, open = false): JsonSchema {
  const schema = schemaOf(CONNECT_LIST_ARGS);
  const ids = [
    ...Object.keys(state.collections ?? {}).sort(),
    ...(pinned?.kind === 'template' || pinned?.kind === 'archive' ? [CURRENT_COLLECTION] : [])
  ];
  const query = schema.properties.query as { properties: Record<string, Record<string, unknown>> };
  query.properties.collectionId = open
    ? {
        ...query.properties.collectionId,
        description: `${OPEN_COLLECTION_ID} "${CURRENT_COLLECTION}" in a collection's layout is its own.`
      }
    : { ...query.properties.collectionId, enum: ids };
  if (pinned)
    schema.properties.owner = {
      type: 'object',
      properties: { kind: { type: 'string', enum: [pinned.kind] }, id: { type: 'string', enum: [pinned.id] } },
      required: ['kind', 'id'],
      additionalProperties: false,
      description: 'This request may change only this layout.'
    };
  return schema;
}

/** `grants`: the one collection layout a whole-site run's call writes (#1408), never the model's. */
export async function runConnectList(
  args: ConnectListArgs,
  host: ToolHost,
  callId: string,
  grants?: AuthorityGrants
): Promise<ToolOutcome> {
  const state = host.state();
  const revision = host.revision();
  const issues: FieldIssue[] = [];
  let tree;
  try {
    tree = getTree(state, args.owner as OwnerRef);
  } catch {
    return fieldError([{ field: 'owner', message: `there is no ${args.owner.kind} "${args.owner.id}"` }], 'Nothing was applied.');
  }
  const node = Object.hasOwn(tree.nodes, args.nodeId) ? tree.nodes[args.nodeId] : undefined;
  if (!node)
    return fieldError(
      [{ field: 'nodeId', message: `there is no node "${args.nodeId}" in ${args.owner.kind} ${args.owner.id}` }],
      'Nothing was applied.'
    );
  let op: EditOperation;
  if (node.kind === 'instance') {
    if (!args.prop)
      issues.push({ field: 'prop', message: `${displayName(state, node)} is a placed section: name the list property to connect` });
    if (args.archivePage)
      issues.push({
        field: 'archivePage',
        message: "only a collection loop in a collection's index layout repeats the index page's entries"
      });
    const was =
      args.prop !== undefined && node.listSources && Object.hasOwn(node.listSources, args.prop) ? node.listSources[args.prop] : undefined;
    if (args.disconnect) {
      if (args.query || args.fields || args.browse !== undefined || args.empty !== undefined)
        issues.push({ field: 'disconnect', message: 'disconnect takes no query, fields, browse or empty' });
      if (issues.length) return fieldError(issues, 'Nothing was applied.');
      op = { type: 'instance.setListSource', owner: args.owner as OwnerRef, nodeId: node.id, prop: args.prop!, source: null };
    } else {
      // A call that only changes the message keeps the connection's query and fields.
      const only = !args.query && !args.fields && args.empty !== undefined && was ? was : undefined;
      if (!args.query && !only) issues.push({ field: 'query', message: 'name the collection whose entries the list shows' });
      const fields: Record<string, string> = only ? { ...only.fields } : {};
      for (const [i, f] of (args.fields ?? []).entries()) {
        if (Object.hasOwn(fields, f.itemField))
          issues.push({ field: `fields[${i}].itemField`, message: `“${f.itemField}” is filled twice` });
        else fields[f.itemField] = f.entryField;
      }
      if (issues.length) return fieldError(issues, 'Nothing was applied.');
      // Browsing and the message stay as the list has them unless the call says otherwise.
      const browse = args.browse ?? was?.browse === true;
      const empty = listEmptyMessage(args.empty ?? was?.empty);
      op = {
        type: 'instance.setListSource',
        owner: args.owner as OwnerRef,
        nodeId: node.id,
        prop: args.prop!,
        source: {
          query: (args.query ?? only!.query) as unknown as Record<string, unknown>,
          fields,
          ...(browse ? { browse: true as const } : {}),
          ...(empty ? { empty } : {})
        }
      };
    }
  } else if (node.kind === 'repeat' && isCollectionLoop(node)) {
    if (args.prop !== undefined || args.fields !== undefined)
      issues.push({
        field: args.prop !== undefined ? 'prop' : 'fields',
        message: `${displayName(state, node)} is a collection loop: its elements show the entry's fields themselves, so send only query`
      });
    if (args.disconnect)
      issues.push({ field: 'disconnect', message: 'a collection loop always repeats entries: remove it, or change its query' });
    const list = node.list as { $query?: unknown; browse?: unknown; empty?: unknown };
    // A call that only changes the message keeps the loop's query.
    const only =
      !args.query && !args.archivePage && args.empty !== undefined && Object.hasOwn(list, '$query')
        ? (list.$query as Record<string, unknown>)
        : undefined;
    if (args.archivePage && args.query)
      issues.push({ field: 'archivePage', message: "a loop repeats the index page's entries or a query's, not both" });
    if (!args.query && !args.archivePage && !only) issues.push({ field: 'query', message: 'say which entries the loop repeats' });
    if (args.archivePage && args.browse)
      issues.push({
        field: 'browse',
        message: "a loop over the index page's entries browses with the index, by the collection's browse setting (define_collection)"
      });
    if (args.archivePage && args.empty !== undefined)
      issues.push({
        field: 'empty',
        message: "a loop over the index page's entries always has some to show: give a query's loop the message"
      });
    if (issues.length) return fieldError(issues, 'Nothing was applied.');
    const browse = !args.archivePage && (args.browse ?? list.browse === true);
    const empty = listEmptyMessage(args.empty ?? list.empty);
    op = {
      type: 'node.setRepeatSource',
      owner: args.owner as OwnerRef,
      nodeId: node.id,
      source: args.archivePage
        ? { $archive: true }
        : {
            $query: (args.query as Record<string, unknown> | undefined) ?? only!,
            ...(browse ? { browse: true as const } : {}),
            ...(empty ? { empty } : {})
          }
    };
  } else {
    return fieldError(
      [{ field: 'nodeId', message: `${displayName(state, node)} is neither a placed section with a list nor a collection loop` }],
      'Nothing was applied.'
    );
  }
  const what = displayName(state, node);
  // Any ID reaches here in a run offered define_collection (#1952): only one of the project's own names its collection.
  const named = args.query?.collectionId;
  const collectionName =
    named !== undefined && Object.hasOwn(state.collections ?? {}, named) ? state.collections[named]?.settings.name : undefined;
  const label = args.disconnect
    ? `Disconnect ${what}`
    : !args.query && !args.archivePage
      ? `Change what ${what} says when nothing matches`
      : `Show ${named === CURRENT_COLLECTION ? 'entries' : (collectionName ?? 'entries')} in ${what}`;
  const res = await host.apply([op], revision, label.slice(0, 120), callId, grants);
  if (!res.ok) return applyFailure(res);
  return {
    ok: true,
    mutated: true,
    ops: [op],
    results: res.results,
    content: {
      ok: true,
      revision: res.revision,
      owner: args.owner,
      nodeId: node.id,
      ...(args.prop ? { prop: args.prop } : {}),
      connected: !args.disconnect
    }
  };
}
