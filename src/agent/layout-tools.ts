/**
 * A collection's own layouts as a whole-site run reads and changes them (#1408), and lists connected to a collection.
 */
import { z } from 'zod';
import type { ProjectState } from '@shared/types';
import { type EditOperation, EditOperationSchema } from '@shared/ops';
import { layoutDetail, layoutGlance, layoutTree } from './context';
import { type CONNECT_LIST_ARGS, runConnectList } from './collection-lists';
import { layoutLabel } from './scope';
import { hasArchivePages, hasDetailPages } from '@shared/collections';
import type { LayoutOwner } from '@shared/collection-grant';
import { applyFailure, MAX_RESULT_CHARS, toolError, type ResultOutcome, type ToolOutcome } from './result';
import type { TOOL_ARGS } from './tool-args';
import { SITE_LAYOUT_TYPES } from './tool-operations';
import type { ToolHost } from './tool-host';
import { labelForOps } from './operation-tools';

/** Room a whole layout leaves in a result for what goes beside it (the revision, a note). */
const LAYOUT_RESULT_ROOM = MAX_RESULT_CHARS - 1000;

/**
 * A collection layout read whole by a whole-site run (#1408): every section as read_page shows a page's while it fits a
 * result, else each section by its ID, kind and name (a layout run's first look), each then read whole with nodeId.
 */
function wholeLayout(state: ProjectState, owner: LayoutOwner, label: string): Record<string, unknown> {
  const detail = layoutDetail(state, owner);
  if (detail && JSON.stringify(detail).length <= LAYOUT_RESULT_ROOM) return detail;
  return layoutGlance(state, owner, label, LAYOUT_RESULT_ROOM);
}

/** Capitalised, as a sentence starts with it: "The Team index layout". */
const sentence = (label: string) => `${label[0].toUpperCase()}${label.slice(1)}`;

/**
 * A collection layout a whole-site run names (#1408), and how it is named, or why it has none: the collection must be
 * there, with the pages that layout makes (an index needs entry pages too).
 */
function siteLayout(state: ProjectState, owner: LayoutOwner): { owner: LayoutOwner; label: string } | { error: string } {
  const c = Object.hasOwn(state.collections ?? {}, owner.id) ? state.collections[owner.id] : undefined;
  if (!c) return { error: `There is no collection "${owner.id}": read_project lists the collections by ID.` };
  const at: LayoutOwner = { kind: owner.kind, id: owner.id };
  if (owner.kind === 'archive' ? !hasArchivePages(c.settings) : !hasDetailPages(c.settings))
    return {
      error: `The ${c.settings.name} collection has no ${owner.kind === 'archive' ? 'index page' : 'entry pages'} of its own (read_project collections pages), so there is no such layout to change.`
    };
  return { owner: at, label: layoutLabel(state, at) };
}

/** read_layout: the collection layout a run limited to one reads, as it is now (#679), or one a whole-site run names (#1408). */
export function readLayout(args: { owner?: LayoutOwner; nodeId?: string }, host: ToolHost): ToolOutcome {
  const pinned = host.layoutLimit?.() ?? null;
  if (pinned && args.owner && (args.owner.kind !== pinned.owner.kind || args.owner.id !== pinned.owner.id))
    return toolError('SCOPE_MISMATCH', `This request may read and change only ${pinned.label}.`);
  let layout = pinned;
  if (!layout) {
    if (!args.owner || !host.siteWide?.())
      return toolError(
        'INVALID_ARGUMENT',
        'read_layout reads the collection layout a request was sent from while it was open, or one named by its owner in a request that may change the whole site; this request is neither.'
      );
    const found = siteLayout(host.state(), args.owner);
    if ('error' in found) return toolError('INVALID_ARGUMENT', found.error);
    layout = found;
    // An index still shows the ready-made cards until it has a layout of its own, which the run may start.
    if (!layoutTree(host.state(), found.owner)) {
      if (args.nodeId !== undefined)
        return toolError(
          'INVALID_ARGUMENT',
          `${sentence(found.label)} shows the ready-made cards, which have no node "${args.nodeId}": read it without nodeId.`
        );
      return {
        ok: true,
        content: {
          revision: host.revision(),
          owner: found.owner,
          collectionId: found.owner.id,
          custom: false,
          note: `${sentence(found.label)} shows the ready-made cards, which have no sections to change: define_collection's archivePreset chooses how they are laid out. edit_collection_layout with action "start" begins its own layout in their place, which you can then change.`
        }
      };
    }
    if (args.nodeId === undefined)
      return { ok: true, content: { revision: host.revision(), ...wholeLayout(host.state(), found.owner, found.label) } };
  }
  const detail = layoutDetail(host.state(), layout.owner, args.nodeId);
  if (!detail)
    return toolError(
      'INVALID_ARGUMENT',
      args.nodeId !== undefined && layoutTree(host.state(), layout.owner)
        ? `No node "${args.nodeId}" in ${layout.label}.`
        : `${sentence(layout.label)} is no longer in the site.`
    );
  return { ok: true, content: { revision: host.revision(), ...detail } };
}

/**
 * edit_collection_layout (#1408): a whole-site run starts a collection's index layout, or changes one of its layouts
 * with a layout run's operations. The grant each batch carries is this call's, for the one layout it names, never the
 * model's: the project holds the batch to it (see shared/collection-grant).
 */
export async function runEditLayout(
  a: z.infer<(typeof TOOL_ARGS)['edit_collection_layout']>,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome> {
  if (host.layoutLimit?.() || !host.siteWide?.())
    return toolError(
      'SCOPE_MISMATCH',
      'edit_collection_layout changes a collection layout in a request that may change the whole site; this request may not.'
    );
  const state = host.state();
  const found = siteLayout(state, a.owner);
  if ('error' in found) return toolError('INVALID_ARGUMENT', found.error);
  const { owner, label } = found;
  if (a.action === 'start') {
    if (a.operations !== undefined)
      return toolError(
        'INVALID_ARGUMENT',
        'start takes no operations: change the layout it begins in your next step, with the IDs it returns.'
      );
    if (owner.kind === 'template')
      return toolError('INVALID_ARGUMENT', `${sentence(label)} is always there: change it with action "edit".`);
    // Started already (by the author, or by a call before this one): never replaced with a new one.
    if (layoutTree(state, owner))
      return {
        ok: true,
        content: {
          revision: host.revision(),
          started: false,
          note: `${sentence(label)} is already its own: change it with action "edit".`,
          ...wholeLayout(state, owner, label)
        }
      };
    const op = { type: 'collection.update', collectionId: owner.id, archiveTemplate: 'start' } as EditOperation;
    const res = await host.apply([op], a.expectedRevision, `Start ${label}`.slice(0, 120), callId, {
      collectionWrite: { kind: 'indexLayout', collectionId: owner.id }
    });
    if (!res.ok) return applyFailure(res);
    return {
      ok: true,
      mutated: true,
      ops: [op],
      results: res.results,
      content: { ok: true, revision: res.revision, started: true, ...layoutDetail(host.state(), owner) }
    };
  }
  if (!a.operations?.length) return toolError('INVALID_ARGUMENT', 'edit needs operations: the changes to make to the layout.');
  if (!layoutTree(state, owner))
    return toolError(
      'INVALID_ARGUMENT',
      `${sentence(label)} shows the ready-made cards: begin its own layout with action "start" first, then change it.`
    );
  for (const [i, o] of a.operations.entries()) {
    const named = o.owner as { kind?: unknown; id?: unknown } | undefined;
    if (named !== undefined && (named?.kind !== owner.kind || named?.id !== owner.id))
      return toolError(
        'INVALID_ARGUMENT',
        `operations[${i}] names another owner: every operation changes ${label}, which the call names once.`
      );
  }
  const parsed = z.array(EditOperationSchema).safeParse(a.operations.map((o) => ({ ...o, owner })));
  if (!parsed.success)
    return toolError(
      'INVALID_ARGUMENT',
      parsed.error.issues
        .slice(0, 8)
        .map((i) => `operations.${i.path.join('.')}: ${i.message}`)
        .join('; ')
    );
  const ops = parsed.data as EditOperation[];
  const outside = ops.find((o) => !SITE_LAYOUT_TYPES.has(o.type));
  if (outside)
    return toolError(
      'INVALID_ARGUMENT',
      `${outside.type} is not a change to a layout's sections and elements.${outside.type === 'instance.setListSource' || outside.type === 'node.setRepeatSource' ? " Connect a list, or change a collection loop's entries, with connect_collection_list." : ''}`
    );
  // As apply_operations holds them: the app allocates node IDs, a copy goes right after its original, and a swap keeps every piece of content.
  if (ops.some((o) => o.type === 'node.insert' && o.newNodeId !== undefined))
    return toolError('INVALID_ARGUMENT', 'node.insert does not take a newNodeId.');
  if (ops.some((o) => o.type === 'node.insert' && o.startStyles !== undefined))
    return toolError('INVALID_ARGUMENT', 'node.insert does not take startStyles: set styles with node.setStyle.');
  if (ops.some((o) => (o.type === 'node.insert' || o.type === 'instance.setProp') && o.samplePrices !== undefined))
    return toolError('INVALID_ARGUMENT', 'Operations do not take samplePrices.');
  if (ops.some((o) => o.type === 'node.duplicate' && o.index !== undefined))
    return toolError('INVALID_ARGUMENT', 'node.duplicate does not take an index.');
  if (ops.some((o) => o.type === 'node.duplicate' && o.newNodeId !== undefined))
    return toolError('INVALID_ARGUMENT', 'node.duplicate does not take a newNodeId.');
  if (ops.some((o) => o.type === 'instance.swapComponent' && o.allowDrops !== undefined))
    return toolError('INVALID_ARGUMENT', 'instance.swapComponent does not take allowDrops.');
  const res = await host.apply(ops, a.expectedRevision, labelForOps(ops, state), callId, { collectionWrite: { kind: 'layout', owner } });
  if (!res.ok) return applyFailure(res);
  return { ok: true, mutated: true, ops, results: res.results, content: { ok: true, revision: res.revision, owner, results: res.results } };
}

/** connect_collection_list: a list connected to a collection, on a page or in the layout the run may change. */
export async function connectCollectionList(
  a: z.infer<typeof CONNECT_LIST_ARGS>,
  state: ProjectState,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome | ResultOutcome> {
  const layout = host.layoutLimit?.() ?? null;
  if (layout && (a.owner.kind !== layout.owner.kind || a.owner.id !== layout.owner.id))
    return toolError('SCOPE_MISMATCH', `This request may change only ${layout.label}. Nothing was applied.`);
  // A whole-site run connects a list in a collection's layout as its layout tool changes it: that one layout (#1408).
  // A layout whose pages are turned off is kept for when they come back, and is not the run's to change meanwhile.
  const inLayout =
    !layout && (a.owner.kind === 'template' || a.owner.kind === 'archive') && !!host.siteWide?.()
      ? siteLayout(state, { kind: a.owner.kind as LayoutOwner['kind'], id: a.owner.id })
      : null;
  if (inLayout && 'error' in inLayout) return toolError('INVALID_ARGUMENT', `${inLayout.error} Nothing was applied.`);
  return runConnectList(a, host, callId, inLayout ? { collectionWrite: { kind: 'layout', owner: inLayout.owner } } : undefined);
}
