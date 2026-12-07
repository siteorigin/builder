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

/** The ID a definition records it was copied from, when it records one as words (a hand edit can leave anything there). */
const forkOf = (def: ComponentDefinition): string | undefined => {
  const from: unknown = def.provenance?.forkedFrom;
  return typeof from === 'string' && from ? from : undefined;
};

/** Where a definition came from, read from its provenance; the original a copy was made from is looked up among `components`. */
export function lineageOf(components: ProjectState['components'], def: ComponentDefinition): ComponentLineage {
  const p = def.provenance;
  const fork = forkOf(def);
  const from = fork && Object.hasOwn(components, fork) ? components[fork] : undefined;
  return {
    ...(fork ? { copyOf: from ? { id: from.id, name: from.name, owner: from.owner } : { id: fork } } : {}),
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
  if (
    c !== undefined &&
    (!c ||
      typeof c !== 'object' ||
      !text(c.id, 200) ||
      (c.name !== undefined && !text(c.name, 200)) ||
      (c.owner !== undefined && c.owner !== 'theme' && c.owner !== 'project'))
  )
    return null;
  if ((l.importedFrom !== undefined && !text(l.importedFrom, 200)) || (l.ai !== undefined && l.ai !== true)) return null;
  return {
    ...(c
      ? {
          copyOf: {
            id: c.id as string,
            ...(c.name ? { name: c.name as string } : {}),
            ...(c.owner ? { owner: c.owner as ComponentDefinition['owner'] } : {})
          }
        }
      : {}),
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
export function originFields(
  def: Pick<ComponentDefinition, 'id' | 'owner' | 'provenance'>,
  projectId: string | undefined
): { importedFrom: string; importedFromProject?: string } | undefined {
  const p = def.provenance;
  if (p?.importedFrom)
    return { importedFrom: p.importedFrom, ...(p.importedFromProject ? { importedFromProject: p.importedFromProject } : {}) };
  if (def.owner !== 'project') return { importedFrom: def.id };
  return projectId ? { importedFrom: def.id, importedFromProject: projectId } : undefined;
}

/** Where a component came from (see originFields), as one string to compare. `projectId` is the project it is in now. */
export function originOf(def: Pick<ComponentDefinition, 'id' | 'owner' | 'provenance'>, projectId: string | undefined): string | undefined {
  const o = originFields(def, projectId);
  return o && `${o.importedFromProject ?? ''}/${o.importedFrom}`;
}

/** What a copy of a theme's component names (#3480; shared/api ThemeOrigin), as far as these checks read it. */
type ThemeCopy = { definitionId: string; label: string; theme?: { packId: string; packName: string; componentId: string } };

/**
 * The theme component a copy names (#3480) as the project `state` has it: installed from that same theme, under the
 * same ID (a theme's definition IDs carry the theme's), whichever theme the site itself uses.
 */
export function themeCopyHere(state: ProjectState, copy: ThemeCopy): ComponentDefinition | undefined {
  const theme = copy.theme;
  const def = theme && Object.hasOwn(state.components, copy.definitionId) ? state.components[copy.definitionId] : undefined;
  return def && theme && def.componentId === theme.componentId && (def.provenance?.pack ?? state.site.themeId) === theme.packId
    ? def
    : undefined;
}

/**
 * Why a theme component's copy can't be pasted in the project `state` (#3480): it uses another theme, and has none of
 * this one's version of the component already. Null when it can, or the copy is not a theme's.
 */
export function themeCopyRefusal(state: ProjectState, copy: ThemeCopy): string | null {
  if (!copy.theme || state.site.themeId === copy.theme.packId || themeCopyHere(state, copy)) return null;
  return `Nothing was pasted. ${copy.label} comes with the ${copy.theme.packName} theme, which this project doesn’t use.`;
}

/**
 * Whether `def` is a version of the component `originalId` of the author's own (#3473): a copy of it, or a copy of a
 * copy, through the components a project has (an editable copy of a theme's code component, #3463, or a design rebuilt
 * from a theme's, #3478, each recording the one it came from). A step the project no longer has still counts, as the ID
 * recorded is matched before it is looked up.
 */
export function isVersionOf(components: ProjectState['components'], def: ComponentDefinition, originalId: string): boolean {
  if (def.owner !== 'project' || def.id === originalId) return false;
  const seen = new Set<string>();
  for (let from = forkOf(def); from && !seen.has(from); from = Object.hasOwn(components, from) ? forkOf(components[from]) : undefined) {
    if (from === originalId) return true;
    seen.add(from);
  }
  return false;
}

/**
 * The author's own versions of every component that has any (see isVersionOf), by the original's ID, each list by name:
 * read once for a whole list of cards.
 */
export function versionIndex(components: ProjectState['components']): Map<string, ComponentDefinition[]> {
  const out = new Map<string, ComponentDefinition[]>();
  for (const def of Object.values(components)) {
    if (def.owner !== 'project') continue;
    const seen = new Set<string>([def.id]);
    for (let from = forkOf(def); from && !seen.has(from); from = Object.hasOwn(components, from) ? forkOf(components[from]) : undefined) {
      seen.add(from);
      out.set(from, [...(out.get(from) ?? []), def]);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return out;
}

/** The author's own versions of the component `originalId` (see isVersionOf), by name. */
export const versionsOf = (components: ProjectState['components'], originalId: string): ComponentDefinition[] =>
  versionIndex(components).get(originalId) ?? [];
