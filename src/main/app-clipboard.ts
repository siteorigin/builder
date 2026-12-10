import type { ComponentCopy, HeldCopy, ThemeOrigin } from '@shared/api';
import type { ComponentPackage } from '@shared/component-package';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { PackageCollection } from '@engine/component-package';
import { originOf } from '@shared/component-lineage';
import { catalogueRole, definitionRole } from '@engine/insert-role';
import { catalogueDefinition } from '@engine/install';
import { placementInline } from '@engine/semantic-tags';
import { WEBFLOW_UNREAD } from '@engine/webflow-paste';
import { newId } from '@shared/ids';
import { definitionHash } from '@shared/definition-hash';
import { findTheme } from '@catalogue/index';

/**
 * What Copy component captured of one of a project's own components for a Paste into another project (#3475), kept
 * beside the copy and never sent to the editor: the package Export would write, made as the component was when it was
 * copied, with how many links to its site's own pages it left out and the collections its designs read (named as that
 * site names them). Or why it can't go into another project, when it can't travel.
 */
export type ComponentCapture =
  { ok: true; pkg: ComponentPackage; links: number; collections: PackageCollection[] } | { ok: false; message: string };

/**
 * The app's one clipboard for the editor's Copy (#3467), held here so it outlives the project it was copied in and the
 * editor showing it: a section or element copied from a page, or a component. The latest copy wins, whichever kind it
 * is. A copy is held once its project has taken it, which can take a moment, so each Copy takes its place in line when
 * it is asked for: one asked for earlier that is taken later never replaces it. A copy that is refused leaves the one
 * before it held. Text fields and other apps keep the system clipboard; nothing here touches it.
 */
export class AppClipboard {
  private asked = 0;
  private held: { seq: number; copy: HeldCopy; stamp: Promise<string | null>; capture?: ComponentCapture } | null = null;

  /**
   * `stampNow`: the stamp of the Webflow copy on the system clipboard now (webflow-clipboard.ts), taken as each Copy is
   * asked for, so a Paste in an editor loaded since can still tell a Webflow copy made after it (#5387).
   */
  constructor(private readonly stampNow: () => Promise<string | null> = () => Promise.resolve(null)) {}

  /**
   * Take a Copy in its place in line: `run` takes it, and `toHold` says what of its answer to hold (null when it was
   * refused), `capture` what a component's copy captured for another project (#3475). Resolves to `run`'s answer.
   */
  async copy<R>(
    run: () => R | Promise<R>,
    toHold: (answer: R) => HeldCopy | null,
    capture?: (answer: R) => ComponentCapture | undefined
  ): Promise<R> {
    const seq = ++this.asked;
    // As it is asked for, not once it is taken: a Webflow copy made meanwhile is newer than this Copy.
    const stamp = Promise.resolve()
      .then(this.stampNow)
      .catch(() => WEBFLOW_UNREAD);
    const answer = await run();
    const copy = toHold(answer);
    // One asked for after this one, and held already, stays.
    if (copy && !(this.held && this.held.seq > seq)) {
      const kept = capture?.(answer);
      this.held = { seq, copy, stamp, ...(kept ? { capture: kept } : {}) };
    }
    return answer;
  }

  /** What is held now, if anything. */
  get(): HeldCopy | null {
    return this.held?.copy ?? null;
  }

  /** What is held now, with the stamp of the Webflow copy on the system clipboard when it was asked for (#5387). */
  async getStamped(): Promise<(HeldCopy & { stamp: string | null }) | null> {
    const held = this.held;
    return held ? { ...held.copy, stamp: await held.stamp } : null;
  }

  /** The component copy `id`, with what it captured, while it is the one held (#3475); null once anything else is. */
  component(id: string): { copy: ComponentCopy; capture?: ComponentCapture } | null {
    const held = this.held;
    return held?.copy.kind === 'component' && held.copy.id === id
      ? { copy: held.copy, ...(held.capture ? { capture: held.capture } : {}) }
      : null;
  }
}

/**
 * The component `definitionId` of the project in `dir`, as the app's clipboard holds it: the definition itself, for a
 * Paste to place again (shared/api HeldCopy), with the role Insert places it by, which a project without it can't work
 * out. One the project does not have, or the shared header and footer (which no page places), is refused.
 */
export function componentCopy(
  state: ProjectState,
  dir: string,
  definitionId: string
): { ok: true; copy: ComponentCopy } | { ok: false; message: string } {
  const installed = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
  // One of the site's theme the project hasn't installed yet, from the Components tab (#3473): a paste installs the
  // theme's original with its placement.
  const listed = installed ? undefined : catalogueDefinition(state, definitionId);
  const def = installed ?? listed;
  if (!def) return { ok: false, message: 'That component is no longer in this project.' };
  if (def.category === 'shell')
    return { ok: false, message: `The ${def.name.toLowerCase()} is shared by the pages that show it, so it isn’t copied.` };
  // Installed from a theme: the theme's original, which a paste into another project using that theme places as that
  // project's own version of it (#3480).
  const theme = listed?.componentId
    ? catalogueOrigin(state, listed, listed.componentId)
    : def.owner === 'theme' && def.componentId
      ? themeOrigin(state, def, def.componentId)
      : undefined;
  const origin = originOf(def, state.manifest.projectId);
  return {
    ok: true,
    copy: {
      kind: 'component',
      id: newId('cp', 12),
      dir,
      projectId: state.manifest.projectId,
      definitionId: def.id,
      label: def.name,
      role: listed?.componentId ? catalogueRole(state, listed.componentId) : definitionRole(state, def.id),
      ...(placementInline(state, def) ? { inline: true as const } : {}),
      ...(origin ? { origin } : {}),
      ...(theme ? { theme: theme.origin } : {}),
      ...(theme?.stays ? { stays: theme.stays } : {})
    }
  };
}

/** Where a component of the site's theme the project hasn't installed comes from (#3473): the theme's own, as it ships now. */
function catalogueOrigin(state: ProjectState, def: ComponentDefinition, componentId: string): { origin: ThemeOrigin; stays?: string } {
  const packId = state.site.themeId;
  const pack = findTheme(packId);
  return { origin: { packId, packName: pack?.name ?? packId, componentId, version: pack?.version ?? '', hash: definitionHash(def) } };
}

/**
 * Where the theme component `def` came from, as a copy of it names it (#3480), and why it can't go into another
 * project when its definition was changed outside the theme (as theme updates tell it): it is no longer the theme's
 * original, and a paste elsewhere would place that project's own version, not this one.
 */
function themeOrigin(state: ProjectState, def: ComponentDefinition, componentId: string): { origin: ThemeOrigin; stays?: string } {
  const packId = def.provenance?.pack ?? state.site.themeId;
  const lock = Object.hasOwn(state.themeLock.components, def.id) ? state.themeLock.components[def.id] : undefined;
  const hash = definitionHash(def);
  const origin: ThemeOrigin = {
    packId,
    packName: findTheme(packId)?.name ?? packId,
    componentId,
    version: lock?.version ?? def.provenance?.packVersion ?? '',
    hash
  };
  return lock?.hash === hash
    ? { origin }
    : { origin, stays: `Its design was changed outside the ${origin.packName} theme, so it is no longer the theme’s own ${def.name}.` };
}
