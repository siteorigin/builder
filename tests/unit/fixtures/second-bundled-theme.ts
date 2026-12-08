/**
 * Another theme the app bundles beside Foundation, for a test of a Builder feature that must read every bundled
 * theme's sections, not only Foundation's (#3794): Acme, whose sections are Foundation's code under Acme's own IDs
 * (`acme.<componentId>`). Nothing in the Builder names Acme or its sections, so what a feature does with them it does
 * with any bundled theme's.
 */
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import { findTheme, listThemes, registerPacks } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { releaseAs, restorePacks, type ReleaseKind } from './packs';

export const SECOND_THEME = 'acme';

/** Acme, with Foundation's sections of these component IDs as its own: committed with the app unless `kind` says otherwise. */
export function secondTheme(componentIds: readonly string[], kind: ReleaseKind = 'committed'): ThemePack {
  const foundation = findTheme('foundation')!;
  const components: ComponentDefinition[] = foundation.components
    .filter((c) => componentIds.includes(c.componentId))
    .map((c) => ({ ...structuredClone(c), id: `${SECOND_THEME}.${c.componentId}`, provenance: { ...c.provenance, pack: SECOND_THEME } }));
  return { ...foundation, id: SECOND_THEME, name: 'Acme', devOnly: undefined, ...releaseAs(kind), components };
}

/** Run `run` with `pack` registered beside the committed releases, and only them again after. */
export async function withSecondTheme<T>(pack: ThemePack, run: () => T): Promise<T> {
  try {
    registerPacks([...listThemes().filter((p) => p.id !== pack.id), pack]);
    return run();
  } finally {
    await restorePacks();
  }
}

/** A blank site with `pack`'s sections installed as installing copies them, and a placement of each on Home, by component ID. */
export function placedOn(pack: ThemePack, props: Record<string, Record<string, unknown>> = {}): { state: ProjectState; owner: OwnerRef; placed: Record<string, string> } {
  let state = createStarterState('blank', 'Acme', false);
  state = { ...state, components: { ...state.components, ...Object.fromEntries(pack.components.map((c) => [c.id, structuredClone(c)])) } };
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const placed: Record<string, string> = {};
  for (const def of pack.components) {
    const r = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, definitionId: def.id, ...(props[def.componentId] ? { props: props[def.componentId] } : {}) }]);
    state = r.state;
    placed[def.componentId] = r.results[0].nodeId as string;
  }
  return { state, owner, placed };
}
