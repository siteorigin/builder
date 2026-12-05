import type { ComponentCopy, HeldCopy } from '@shared/api';
import type { ComponentPackage } from '@shared/component-package';
import type { ProjectState } from '@shared/types';
import type { PackageCollection } from '@engine/component-package';
import { originOf } from '@shared/component-lineage';
import { definitionRole } from '@engine/insert-role';
import { newId } from '@shared/ids';

/**
 * What Copy component captured of one of a project's own components for a Paste into another project (#3475), kept
 * beside the copy and never sent to the editor: the package Export would write, made as the component was when it was
 * copied, with how many links to its site's own pages it left out and the collections its designs read (named as that
 * site names them). Or why it can't go into another project, when it can't travel.
 */
export type ComponentCapture = { ok: true; pkg: ComponentPackage; links: number; collections: PackageCollection[] } | { ok: false; message: string };

/**
 * The app's one clipboard for the editor's Copy (#3467), held here so it outlives the project it was copied in and the
 * editor showing it: a section or element copied from a page, or a component. The latest copy wins, whichever kind it
 * is. A copy is held once its project has taken it, which can take a moment, so each Copy takes its place in line when
 * it is asked for: one asked for earlier that is taken later never replaces it. A copy that is refused leaves the one
 * before it held. Text fields and other apps keep the system clipboard; nothing here touches it.
 */
export class AppClipboard {
  private asked = 0;
  private held: { seq: number; copy: HeldCopy; capture?: ComponentCapture } | null = null;

  /**
   * Take a Copy in its place in line: `run` takes it, and `toHold` says what of its answer to hold (null when it was
   * refused), `capture` what a component's copy captured for another project (#3475). Resolves to `run`'s answer.
   */
  async copy<R>(run: () => R | Promise<R>, toHold: (answer: R) => HeldCopy | null, capture?: (answer: R) => ComponentCapture | undefined): Promise<R> {
    const seq = ++this.asked;
    const answer = await run();
    const copy = toHold(answer);
    // One asked for after this one, and held already, stays.
    if (copy && !(this.held && this.held.seq > seq)) {
      const kept = capture?.(answer);
      this.held = { seq, copy, ...(kept ? { capture: kept } : {}) };
    }
    return answer;
  }

  /** What is held now, if anything. */
  get(): HeldCopy | null {
    return this.held?.copy ?? null;
  }

  /** The component copy `id`, with what it captured, while it is the one held (#3475); null once anything else is. */
  component(id: string): { copy: ComponentCopy; capture?: ComponentCapture } | null {
    const held = this.held;
    return held?.copy.kind === 'component' && held.copy.id === id ? { copy: held.copy, ...(held.capture ? { capture: held.capture } : {}) } : null;
  }
}

/**
 * The component `definitionId` of the project in `dir`, as the app's clipboard holds it: the definition itself, for a
 * Paste to place again (shared/api HeldCopy), with the role Insert places it by, which a project without it can't work
 * out. One the project does not have, or the shared header and footer (which no page places), is refused.
 */
export function componentCopy(state: ProjectState, dir: string, definitionId: string): { ok: true; copy: ComponentCopy } | { ok: false; message: string } {
  const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
  if (!def) return { ok: false, message: 'That component is no longer in this project.' };
  if (def.category === 'shell') return { ok: false, message: `The ${def.name.toLowerCase()} is shared by the pages that show it, so it isn’t copied.` };
  // Installed from a theme and unchanged: the theme's original, which a later paste into another project installs.
  const theme = def.owner === 'theme' && def.componentId ? { packId: def.provenance?.pack ?? state.site.themeId, componentId: def.componentId } : undefined;
  const origin = originOf(def, state.manifest.projectId);
  return {
    ok: true,
    copy: { kind: 'component', id: newId('cp', 12), dir, projectId: state.manifest.projectId, definitionId: def.id, label: def.name, role: definitionRole(state, def.id), ...(origin ? { origin } : {}), ...(theme ? { theme } : {}) }
  };
}
