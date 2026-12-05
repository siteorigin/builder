import type { ComponentCopy, HeldCopy } from '@shared/api';
import type { ProjectState } from '@shared/types';

/**
 * The app's one clipboard for the editor's Copy (#3467), held here so it outlives the project it was copied in and the
 * editor showing it: a section or element copied from a page, or a component. The latest copy wins, whichever kind it
 * is. A copy is held once its project has taken it, which can take a moment, so each Copy takes its place in line when
 * it is asked for: one asked for earlier that is taken later never replaces it. A copy that is refused leaves the one
 * before it held. Text fields and other apps keep the system clipboard; nothing here touches it.
 */
export class AppClipboard {
  private asked = 0;
  private held: { seq: number; copy: HeldCopy } | null = null;

  /**
   * Take a Copy in its place in line: `run` takes it, and `toHold` says what of its answer to hold (null when it was
   * refused). Resolves to `run`'s answer.
   */
  async copy<R>(run: () => R | Promise<R>, toHold: (answer: R) => HeldCopy | null): Promise<R> {
    const seq = ++this.asked;
    const answer = await run();
    const copy = toHold(answer);
    // One asked for after this one, and held already, stays.
    if (copy && !(this.held && this.held.seq > seq)) this.held = { seq, copy };
    return answer;
  }

  /** What is held now, if anything. */
  get(): HeldCopy | null {
    return this.held?.copy ?? null;
  }
}

/**
 * The component `definitionId` of the project in `dir`, as the app's clipboard holds it: the definition itself, for a
 * Paste to place again (shared/api HeldCopy). One the project does not have, or the shared header and footer (which no
 * page places), is refused.
 */
export function componentCopy(state: ProjectState, dir: string, definitionId: string): { ok: true; copy: ComponentCopy } | { ok: false; message: string } {
  const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
  if (!def) return { ok: false, message: 'That component is no longer in this project.' };
  if (def.category === 'shell') return { ok: false, message: `The ${def.name.toLowerCase()} is shared by the pages that show it, so it isn’t copied.` };
  // Installed from a theme and unchanged: the theme's original, which a later paste into another project installs.
  const theme = def.owner === 'theme' && def.componentId ? { packId: def.provenance?.pack ?? state.site.themeId, componentId: def.componentId } : undefined;
  return { ok: true, copy: { kind: 'component', dir, projectId: state.manifest.projectId, definitionId: def.id, label: def.name, ...(theme ? { theme } : {}) } };
}
