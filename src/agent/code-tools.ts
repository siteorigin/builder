/**
 * A code component's source: read_source and apply_source_patch.
 */
import type { z } from 'zod';
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import { type ApplyResult, type EditOperation, propertiesHash } from '@shared/ops';
import { sourceHash } from '@pipeline/apply';
import { getTree, instancesOf, subtreeIds } from '@engine/tree';
import { handleOf } from '@engine/layout-controls';
import { applyFailure, toolError, type ResultOutcome, type ToolOutcome } from './result';
import type { TOOL_ARGS } from './tool-args';
import type { ToolHost } from './tool-host';

/**
 * Send warnings with the result that saved the code so the next step can address them.
 */
export const codeWarnings = (res: { codeWarnings?: ApplyResult['codeWarnings'] }) =>
  res.codeWarnings?.length ? { codeWarnings: res.codeWarnings } : {};

/**
 * A project code component's layout controls (#6333) as component.setPartVariable declares them, so one read can be sent
 * back changed: each variable with its part, its declaration and the handle bound to it.
 */
function layoutControls(def: ComponentDefinition): { layoutControls?: unknown[] } {
  const controls = Object.entries(def.parts).flatMap(([partId, part]) =>
    Object.entries(part.variables ?? {}).map(([variable, declaration]) => {
      const bound = handleOf(def, variable);
      if (!bound) return { partId, variable, declaration };
      const { part: _part, variable: _variable, ...handle } = bound;
      return { partId, variable, declaration, handle };
    })
  );
  return controls.length ? { layoutControls: controls } : {};
}

/**
 * How a theme's code is changed: on a project copy for the placements the request covers, which then reads and
 * patches like any project code, while the theme's own stays for every other placement, for inserting and for theme
 * switches. Says which copy this run may make, and lists the placements it may move to one.
 */
function themeCodeCopy(
  state: ProjectState,
  def: ComponentDefinition,
  host: ToolHost
): { note: string; placements?: Array<{ owner: OwnerRef; nodeId: string; where: string }>; morePlacements?: number } {
  const shared = `“${def.name}” is the theme's code, shared by every placement of it: it is never patched.`;
  const then = 'Then read_source the definitionId it returns, and patch that.';
  // A copy adds a component to the site: more than a page, a selected part or a selection inside a design can change.
  const widen = (label: string) => ({
    note: `${shared} Changing it needs a project copy, which adds a component to the site: more than ${label}. Ask the user to allow a wider change first.`
  });
  const page = host.pageLimit?.();
  if (page) return widen(page.label);
  if (host.componentLimited?.()) return widen('this component’s design');
  const selected = host.selectionLimited?.() ? host.selection?.() : null;
  if (selected && host.selectionNarrow?.()) return widen('the selection');
  let inside: Set<string> | null = null;
  if (selected) {
    try {
      inside = new Set(subtreeIds(getTree(state, selected.owner), selected.nodeId));
    } catch {
      inside = new Set();
    }
  }
  // Only placements a fork can move: never a collection layout's (the editor's) or one inside a theme's own design.
  const movable = (o: OwnerRef) =>
    o.kind !== 'template' && o.kind !== 'archive' && (o.kind !== 'component' || state.components[o.id]?.owner === 'project');
  const all = instancesOf(state, def.id)
    .filter(
      (p) =>
        movable(p.owner) &&
        (!selected || (p.owner.kind === selected.owner.kind && p.owner.id === selected.owner.id && inside!.has(p.node.id)))
    )
    .map((p) => ({ owner: p.owner, nodeId: p.node.id, where: p.label }));
  const placements = all.slice(0, 40);
  const listed = { placements, ...(all.length > placements.length ? { morePlacements: all.length - placements.length } : {}) };
  if (selected)
    return {
      note: `${shared} Patch a project copy instead: component.makeUnique { owner, nodeId } copies it for the selected placement, or component.fork { definitionId, placements: [{ owner, nodeId }] } for several of the placements inside the selection (listed here), which share the copy. ${then}`,
      ...listed
    };
  return {
    note: `${shared} Patch a project copy instead: component.fork { definitionId, placements: [{ owner, nodeId }] } copies it for the placements the request covers (listed here), which share the copy while every other keeps the theme's; without placements, every placement the project can change moves to it. ${then}`,
    ...listed
  };
}

/** read_source: a code component’s source, a range of lines at a time. */
export function readSource(
  a: z.infer<(typeof TOOL_ARGS)['read_source']>,
  state: ProjectState,
  host: ToolHost
): ToolOutcome | ResultOutcome {
  const def = Object.hasOwn(state.components, a.definitionId) ? state.components[a.definitionId] : undefined;
  if (!def) return toolError('INVALID_ARGUMENT', 'Unknown component.');
  if (def.kind !== 'code')
    return {
      ok: true,
      content: {
        definitionId: def.id,
        revision: host.revision(),
        editable: false,
        note: 'This is a managed component. Its source is generated: read_component with structure shows its design, and operations edit it. A copy can be converted to code with component.convertToCode.'
      }
    };
  const lines = (def.source ?? '').split('\n');
  const start = (a.startLine ?? 1) - 1;
  const end = Math.min(lines.length, a.endLine ?? start + 400);
  const editable = def.owner === 'project';
  // A patch replaces the whole property schema with the code, so the code that can be patched is read with it; a
  // theme's code says how to get a copy that can.
  const manifest = editable
    ? start === 0
      ? { properties: def.properties, propertiesHash: propertiesHash(def.properties), ...layoutControls(def) }
      : {}
    : themeCodeCopy(state, def, host);
  return {
    ok: true,
    content: {
      definitionId: def.id,
      revision: host.revision(),
      editable,
      hash: sourceHash(def.source ?? ''),
      totalLines: lines.length,
      startLine: start + 1,
      endLine: end,
      source: lines.slice(start, end).join('\n'),
      ...manifest
    }
  };
}

/** apply_source_patch: a project code component’s source changed, against the revision and hash it was read at. */
export async function applySourcePatch(
  a: z.infer<(typeof TOOL_ARGS)['apply_source_patch']>,
  state: ProjectState,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome | ResultOutcome> {
  const def = Object.hasOwn(state.components, a.definitionId) ? state.components[a.definitionId] : undefined;
  if (def?.kind === 'code' && def.owner !== 'project') return toolError('PATH_DENIED', themeCodeCopy(state, def, host).note);
  if (!def || def.kind !== 'code') return toolError('PATH_DENIED', 'Only project code components can be patched.');
  let src = def.source ?? '';
  // Bound to the project as it was read, like any other change: an edit in between (to this component's contract,
  // say) can make a patch written against the old one wrong even when the source itself did not change.
  if (a.expectedRevision !== host.revision())
    return toolError(
      'STALE_REVISION',
      `This patch was written against revision ${a.expectedRevision}, but the project is at ${host.revision()}. Call read_source again and write the patch against what it returns.`,
      { revision: host.revision() }
    );
  if (sourceHash(src) !== a.expectedHash)
    return toolError('STALE_REVISION', 'The source changed. Call read_source again.', { revision: host.revision() });
  // New properties replace the whole schema, so they are bound to the one they were written from, as the code is.
  if (a.properties && a.expectedPropertiesHash === undefined)
    return toolError('INVALID_ARGUMENT', 'properties needs expectedPropertiesHash: the propertiesHash read_source returned.');
  if (a.properties && a.expectedPropertiesHash !== propertiesHash(def.properties))
    return toolError('STALE_REVISION', 'The properties changed. Call read_source again.', { revision: host.revision() });
  if (a.source !== undefined && a.edits !== undefined)
    return toolError('INVALID_ARGUMENT', 'Send either source or edits. Omit the other field.');
  if (a.source === undefined && !a.edits?.length && !a.properties)
    return toolError('INVALID_ARGUMENT', 'Supply replacement source, at least one edit or a new property schema.');
  if (a.source !== undefined) src = a.source;
  else
    for (const e of a.edits ?? []) {
      if (!e.find) return toolError('INVALID_ARGUMENT', 'Each edit needs nonempty text to find.');
      const count = src.split(e.find).length - 1;
      if (count !== 1) return toolError('INVALID_ARGUMENT', `"${e.find.slice(0, 60)}" matched ${count} times; it must match exactly once.`);
      // Inserted as written: a replacement holding $& or $1 is code, never a pattern.
      src = src.replace(e.find, () => e.replace);
    }
  if (!src.trim()) return toolError('INVALID_ARGUMENT', 'The patch would leave an empty component. Supply the complete code.');
  // The properties travel in the same operation, so the code is checked against the contract it lands with.
  const ops: EditOperation[] = [
    {
      type: 'component.updateSource',
      definitionId: def.id,
      source: src,
      expectedHash: a.expectedHash,
      ...(a.properties ? { properties: a.properties, expectedPropertiesHash: a.expectedPropertiesHash } : {}),
      ...(a.renames?.length ? { renames: a.renames } : {})
    }
  ];
  const res = await host.apply(ops, a.expectedRevision, `Edit ${def.name} source`, callId, undefined, a.scope);
  if (!res.ok) return applyFailure(res);
  const compile = (await host.compileAll()).filter((d) => d.severity === 'error');
  return {
    ok: true,
    mutated: true,
    ops,
    content: {
      ok: true,
      revision: res.revision,
      hash: sourceHash(src),
      compileErrors: compile.map((d) => d.message),
      ...codeWarnings(res)
    }
  };
}
