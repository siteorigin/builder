/**
 * Components from outside the project's catalogue: the author's personal library (#1970) and one attached to a message.
 */
import type { z } from 'zod';
import type { ProjectState } from '@shared/types';
import type { SavedInsertPlace, SavedInsertResult } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import { attachedPlacement } from './copied-component';
import { pageIdFor } from './context';
import { contentModeRefusal } from '@pipeline/content-mode';
import { applyFailure, toolError, type ResultOutcome, type ToolOutcome } from './result';
import type { TOOL_ARGS } from './tool-args';
import { CONTENT_MODE_DETAILS } from './content-mode-tools';
import type { ToolHost } from './tool-host';

/** save_component_to_library: one of the project’s own components, kept in the author’s personal library. */
export async function saveComponentToLibrary(
  a: z.infer<(typeof TOOL_ARGS)['save_component_to_library']>,
  state: ProjectState,
  host: ToolHost
): Promise<ToolOutcome | ResultOutcome> {
  if (!host.saveToLibrary)
    return toolError(
      'SCOPE_MISMATCH',
      'A component cannot be saved to the personal library from this request. The author can save one with Save to personal library, on its menu in Insert.',
      { recoverable: false }
    );
  const def = Object.hasOwn(state.components, a.definitionId) ? state.components[a.definitionId] : undefined;
  if (!def)
    return toolError('INVALID_ARGUMENT', `No component "${a.definitionId}" in this project. Use search_components for its definitionId.`);
  if (def.owner !== 'project' || def.category === 'shell')
    return toolError(
      'INVALID_ARGUMENT',
      `"${def.name}" is not one of the project's own components, so it cannot be saved to the library: only a component made in this project can.`
    );
  const r = await host.saveToLibrary(def.id);
  if (!r.ok) return toolError('CONFLICT', r.message ?? `"${def.name}" was not saved to the library.`, { recoverable: false });
  return {
    ok: true,
    content: {
      saved: { savedId: r.id, name: r.name ?? def.name },
      replaced: !!r.replaced,
      ...(r.notes?.length ? { notes: r.notes } : {}),
      note: `${r.replaced ? 'It replaced the copy saved from this component before.' : 'It is new in the library.'} Insert offers it in every project on this computer. Nothing in the site changed.`
    }
  };
}

/** insert_saved_component: a component of the personal library, placed on a page. */
export async function insertSavedComponent(
  a: z.infer<(typeof TOOL_ARGS)['insert_saved_component']>,
  state: ProjectState,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome | ResultOutcome> {
  if (!host.insertSaved)
    return toolError(
      'SCOPE_MISMATCH',
      'A saved component cannot be inserted from this request. The author can insert it from Insert, where their saved components are listed.',
      { recoverable: false }
    );
  const pageId = pageIdFor(state, a.pageId);
  if (!pageId) return toolError('INVALID_ARGUMENT', `No page "${a.pageId}". Pages: ${state.site.pageOrder.join(', ')}`);
  const parentId = a.parentId ?? null;
  if (parentId !== null && !Object.hasOwn(state.pages[pageId].nodes, parentId))
    return toolError('INVALID_ARGUMENT', `No node "${parentId}" on page ${pageId}. Read the page for its node IDs.`);
  const place: SavedInsertPlace = {
    owner: { kind: 'page', id: pageId },
    parentId,
    ...(a.slot !== undefined ? { slot: a.slot } : {}),
    ...(a.index !== undefined ? { index: a.index } : {})
  };
  const r = await host.insertSaved({ id: a.savedId, digest: a.digest }, place, a.expectedRevision, callId);
  if ('error' in r && r.error) return { ok: false, content: { revision: host.revision(), error: r.error } };
  const done = r as SavedInsertResult & { stale?: boolean; rejected?: boolean; ops?: EditOperation[]; results?: unknown[] };
  if (!done.ok) {
    const message = done.message ?? 'The saved component was not inserted.';
    // Saved again or removed since it was listed, the project moved on since it was read, or the place was refused:
    // each can be put right. The author declining its code, Developer mode, or a stop cannot.
    if (done.gone) return toolError('INVALID_ARGUMENT', `${message} Nothing was inserted: search_components again for the copy saved now.`);
    if (done.stale) return toolError('STALE_REVISION', `${message} Nothing was inserted: read the project again and retry.`);
    if (done.rejected) return toolError('INVALID_ARGUMENT', `${message} Nothing was inserted: read the page and choose another place.`);
    return toolError('CONFLICT', `${message} Nothing was inserted.`, { recoverable: false });
  }
  return {
    ok: true,
    mutated: true,
    ops: done.ops ?? [],
    results: done.results ?? [],
    content: {
      ok: true,
      revision: done.revision ?? host.revision(),
      name: done.name,
      definitionId: done.definitionId,
      ...(done.nodeId ? { nodeId: done.nodeId } : {}),
      pageId,
      ...(done.notes?.length ? { notes: done.notes } : {})
    }
  };
}

/** place_attached_component: the copied component attached to the message, placed on a page. */
export async function placeAttachedComponent(
  a: z.infer<(typeof TOOL_ARGS)['place_attached_component']>,
  state: ProjectState,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome | ResultOutcome> {
  const attached = host.attachedComponent?.() ?? null;
  if (!attached)
    return toolError(
      'SCOPE_MISMATCH',
      'No component is attached to this message. A component is placed from the clipboard only when the author attaches it; otherwise use search_components and node.insert.',
      { recoverable: false }
    );
  if (a.nodeId !== undefined && a.index !== undefined) return toolError('INVALID_ARGUMENT', 'Give nodeId or index, not both.');
  if (a.slot !== undefined && a.nodeId === undefined)
    return toolError('INVALID_ARGUMENT', 'slot goes with the nodeId of the placed component that has it.');
  const pageId = pageIdFor(state, a.pageId);
  if (!pageId) return toolError('INVALID_ARGUMENT', `No page "${a.pageId}". Pages: ${state.site.pageOrder.join(', ')}`);
  const plan = attachedPlacement(
    state,
    attached,
    {
      pageId,
      ...(a.nodeId !== undefined ? { nodeId: a.nodeId } : {}),
      ...(a.slot !== undefined ? { slot: a.slot } : {}),
      ...(a.index !== undefined ? { index: a.index } : {})
    },
    `${callId}@${a.expectedRevision}:${JSON.stringify([pageId, a.nodeId ?? null, a.slot ?? null, a.index ?? null, attached.definitionId])}`
  );
  if (!plan.ok)
    return toolError('INVALID_ARGUMENT', `${plan.message} Nothing was placed.`, {
      recoverable: Object.hasOwn(state.components, attached.definitionId)
    });
  // Made already by this same call: what it placed, with nothing changed again.
  if (!plan.ops.length)
    return {
      ok: true,
      content: {
        ok: true,
        revision: host.revision(),
        nodeId: plan.nodeId,
        name: plan.name,
        definitionId: attached.definitionId,
        pageId,
        placedAlready: true
      }
    };
  const locked = contentModeRefusal(state, plan.ops);
  if (locked) return toolError('SCOPE_MISMATCH', locked.message, { recoverable: false, details: CONTENT_MODE_DETAILS });
  const res = await host.apply(plan.ops, a.expectedRevision, `Place ${plan.name}`, callId);
  if (!res.ok) return applyFailure(res);
  // The same call answered again once what it placed has been removed: nothing is there to report.
  const after = host.state().pages[pageId];
  if (!after || !Object.hasOwn(after.nodes, plan.nodeId))
    return toolError(
      'CONFLICT',
      `The ${plan.name} this call placed has been removed since. Nothing was placed: read the page and place it again with a new call.`,
      { revision: host.revision() }
    );
  return {
    ok: true,
    mutated: true,
    ops: plan.ops,
    results: res.results ?? [],
    content: { ok: true, revision: res.revision, nodeId: plan.nodeId, name: plan.name, definitionId: attached.definitionId, pageId }
  };
}
