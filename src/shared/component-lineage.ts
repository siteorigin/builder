/**
 * Where a component came from (#3460), read from its provenance: the component library lists it for each component a
 * project has, and a saved component's card keeps it as it was in the project it was saved from.
 */
import type { ComponentDefinition, ProjectState } from './types';

/** Where a component came from, as far as its project knows. More than one can hold: an imported copy the assistant made. */
export interface ComponentLineage {
  /**
   * The component it is a separate copy of (Make unique, Duplicate, a theme design edited everywhere), by ID, with its
   * name and owner while the project still has it.
   */
  copyOf?: { id: string; name?: string; owner?: ComponentDefinition['owner'] };
  /** Brought in from a component package (or the personal library): the ID it had in the project it came from. */
  importedFrom?: string;
  /** Made by the assistant. */
  ai?: true;
}

/** Where a definition came from, read from its provenance; the original a copy was made from is looked up among `components`. */
export function lineageOf(components: ProjectState['components'], def: ComponentDefinition): ComponentLineage {
  const p = def.provenance;
  const from = p?.forkedFrom && Object.hasOwn(components, p.forkedFrom) ? components[p.forkedFrom] : undefined;
  return {
    ...(p?.forkedFrom ? { copyOf: from ? { id: from.id, name: from.name, owner: from.owner } : { id: p.forkedFrom } } : {}),
    ...(p?.importedFrom ? { importedFrom: p.importedFrom } : {}),
    ...(p?.createdBy === 'ai' ? { ai: true as const } : {})
  };
}

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** A lineage as stored outside its project (a saved component's card), or null when it isn't one. */
export function readLineage(v: unknown): ComponentLineage | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const l = v as Record<string, unknown>;
  const c = l.copyOf as Record<string, unknown> | undefined;
  if (c !== undefined && (!c || typeof c !== 'object' || !text(c.id, 200) || (c.name !== undefined && !text(c.name, 200)) || (c.owner !== undefined && c.owner !== 'theme' && c.owner !== 'project'))) return null;
  if ((l.importedFrom !== undefined && !text(l.importedFrom, 200)) || (l.ai !== undefined && l.ai !== true)) return null;
  return {
    ...(c ? { copyOf: { id: c.id as string, ...(c.name ? { name: c.name as string } : {}), ...(c.owner ? { owner: c.owner as ComponentDefinition['owner'] } : {}) } } : {}),
    ...(l.importedFrom ? { importedFrom: l.importedFrom as string } : {}),
    ...(l.ai ? { ai: true as const } : {})
  };
}
