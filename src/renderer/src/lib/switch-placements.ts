/**
 * Switch placements (#3479), the editor's side: once a theme component has a design of the author's own made from it
 * (Make it my own, #3478), its placements can switch to that design, from the request's card, the original's preview
 * in Components, or the Inspector of a placement. The dialog lists every placement (@pipeline/rebuilt-switch) with the
 * one the author started from chosen, and switches those chosen in one change.
 */
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import type { PlacementRef } from '@engine/tree';
import type { SwitchRow } from '@pipeline/rebuilt-switch';
import { versionsOf } from '@shared/component-lineage';
import { getState, setState } from '../store';
import { reachOf } from './component-reach';

export const SWITCH_LABEL = 'Switch placements…';

const OWNER_KINDS: ReadonlySet<string> = new Set(['page', 'template', 'archive', 'component', 'shell']);

/** A placement as a stored request or a dialog carries it, or undefined for anything else (a hand-edited conversation). */
export function placementRef(v: unknown): PlacementRef | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const { owner, nodeId } = v as { owner?: unknown; nodeId?: unknown };
  if (!owner || typeof owner !== 'object' || typeof nodeId !== 'string' || !nodeId) return undefined;
  const { kind, id } = owner as { kind?: unknown; id?: unknown };
  return typeof kind === 'string' && OWNER_KINDS.has(kind) && typeof id === 'string' && id
    ? { owner: { kind, id } as OwnerRef, nodeId }
    : undefined;
}

/** The designs of the author's own the placements of a theme component `def` can switch to: none for one of their own. */
export function switchVersions(state: ProjectState, def: Pick<ComponentDefinition, 'id' | 'owner'>): ComponentDefinition[] {
  return def.owner === 'project' ? [] : versionsOf(state.components, def.id);
}

/**
 * Open Switch placements for the theme component `from`, switching to the design `to` (the first of the author's own
 * when not named), with `start` chosen when it is still one of its placements.
 */
export function openSwitch(from: string, to?: string, start?: PlacementRef): void {
  setState({
    modal: {
      kind: 'switch-placements',
      from,
      workspaceKey: getState().snapshot?.workspaceKey,
      ...(to ? { to } : {}),
      ...(start ? { start } : {})
    }
  });
}

/** How far switching `rows` reaches: "2 placements on 2 pages", "1 placement shown on every page". */
export function switchReach(state: ProjectState, rows: readonly Pick<SwitchRow, 'owner' | 'nodeId' | 'where'>[]): string {
  const places: Array<{ owner: OwnerRef; label: string; nodeIds: string[] }> = [];
  for (const r of rows) {
    const same = places.find((p) => p.owner.kind === r.owner.kind && p.owner.id === r.owner.id);
    if (same) same.nodeIds.push(r.nodeId);
    else places.push({ owner: r.owner, label: r.where, nodeIds: [r.nodeId] });
  }
  return reachOf(state, places).text;
}
