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

/**
 * Where a component came from, as provenance records it: the ID it first had and the project that made it, which an
 * imported one carries on through later exports, so a component reached by two routes is still one. A theme's own
 * component is the theme's in every project. Undefined for a project's own component from a package that doesn't say
 * which project (one made by hand): it shares an origin with nothing.
 */
export function originFields(def: Pick<ComponentDefinition, 'id' | 'owner' | 'provenance'>, projectId: string | undefined): { importedFrom: string; importedFromProject?: string } | undefined {
  const p = def.provenance;
  if (p?.importedFrom) return { importedFrom: p.importedFrom, ...(p.importedFromProject ? { importedFromProject: p.importedFromProject } : {}) };
  if (def.owner !== 'project') return { importedFrom: def.id };
  return projectId ? { importedFrom: def.id, importedFromProject: projectId } : undefined;
}

/** Where a component came from (see originFields), as one string to compare. `projectId` is the project it is in now. */
export function originOf(def: Pick<ComponentDefinition, 'id' | 'owner' | 'provenance'>, projectId: string | undefined): string | undefined {
  const o = originFields(def, projectId);
  return o && `${o.importedFromProject ?? ''}/${o.importedFrom}`;
}
