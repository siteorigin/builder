/**
 * Opening a component from the Components tab (#3470): the author's own opens in Component Studio, the shared header
 * and footer are selected where a page shows them (as Layers and the Edit header menu select them), and a theme
 * component, installed or still only in the theme's catalogue, is shown on its own over the canvas, read-only, with its
 * variants, where it is used, Insert here and an editable copy (#3463). A saved one is only chosen.
 *
 * The theme component shown is held by its definition ID, which is the same before and after the project installs it,
 * so inserting a catalogue entry (which installs it) keeps showing the same component.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { ComponentPreviewSpec } from '@shared/component-preview';
import { pageShowing } from '@shared/page-shell';
import { axesOf } from '@shared/variants';
import { placesOf } from '@engine/tree';
import { themeDefinition } from '@engine/install';
import type { InsertSpec } from '@shared/insert-search';
import type { LibraryEntry } from './component-library';
import { definitionActionsOffered } from './components-view';
import { getState, setState, toast, type State } from '../store';
import { goToShellPart, insert, openComponentStudio } from './actions';

/** What opening a card does. */
export type OpenTarget =
  /** One of the project's own: Component Studio. */
  | { kind: 'studio'; definitionId: string }
  /** The shared header or footer a page shows: that placement, selected on the page. */
  | { kind: 'shell'; part: string; nodeId: string }
  /** A header or footer no page shows: said, as the other ways to it say it. */
  | { kind: 'unshown' }
  /** A theme component, installed or not: shown on its own, by its definition ID. */
  | { kind: 'theme'; id: string }
  /** A saved one: chosen in the tab, and nothing else. */
  | { kind: 'none' };

/**
 * The shared header or footer placement of `definitionId` a page shows, the page on screen (`preferred`) first: its
 * part and node. Undefined when none of its placements is in the shared header or footer, or no page shows one.
 */
export function shellPlacement(
  st: ProjectState,
  definitionId: string,
  preferred?: string | null
): { part: string; nodeId: string } | undefined {
  let first: { part: string; nodeId: string } | undefined;
  for (const p of placesOf(st, definitionId)) {
    if (p.owner.kind !== 'shell') continue;
    for (const nodeId of p.nodeIds) {
      const page = pageShowing(st, p.owner.id, preferred, nodeId);
      if (!page) continue;
      if (preferred && page === preferred) return { part: p.owner.id, nodeId };
      first ??= { part: p.owner.id, nodeId };
    }
  }
  return first;
}

/**
 * What opening `entry` does in the project as `st` has it, with `pageId` the page on screen. `guest`: a live session's
 * guest, who browses the host's components read-only (#3472): the shared header and footer are on the host's pages and
 * go there as for the host, but Component Studio is the host's, and a theme component's preview offers Insert here and
 * an editable copy, so any other card is only chosen, its places listed beside it.
 */
export function openTarget(st: ProjectState, entry: LibraryEntry, pageId?: string | null, guest = false): OpenTarget {
  if (entry.source === 'saved') return { kind: 'none' };
  const def = entry.def;
  if (entry.source === 'shell') {
    const shell = shellPlacement(st, def.id, pageId);
    return shell ? { kind: 'shell', ...shell } : { kind: 'unshown' };
  }
  if (guest) return { kind: 'none' };
  if (entry.source !== 'catalog' && def.owner === 'project') return { kind: 'studio', definitionId: def.id };
  return { kind: 'theme', id: def.id };
}

/** The theme component shown under definition ID `id`: the project's installed copy, else the theme's catalogue entry. Never one of the project's own. */
export function previewSubject(st: ProjectState, id: string): { def: ComponentDefinition; installed: boolean } | null {
  if (Object.hasOwn(st.components, id)) {
    const def = st.components[id];
    return def.owner === 'project' ? null : { def, installed: true };
  }
  const def = themeDefinition(st, id);
  return def && def.owner !== 'project' ? { def, installed: false } : null;
}

/** The variant options chosen that `def` still offers: an axis or option gone since (an update) shows the default. */
export function previewVariants(
  def: Pick<ComponentDefinition, 'variantAxes'>,
  variants: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!variants) return undefined;
  const axes = new Map(axesOf(def));
  const kept = Object.entries(variants).filter(([axis, option]) => {
    const a = axes.get(axis);
    return !!a && typeof option === 'string' && Object.hasOwn(a.options, option) && option !== a.default;
  });
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/**
 * The options a design compared with `def` (#3478) is shown with: those `def` is shown with, its defaults included,
 * where the design has the same ones. A design whose own default differs then still shows what `def` shows.
 */
export function comparedVariants(
  def: Pick<ComponentDefinition, 'variantAxes'>,
  other: Pick<ComponentDefinition, 'variantAxes'>,
  variants: Record<string, string> | undefined
): Record<string, string> | undefined {
  const chosen = previewVariants(def, variants) ?? {};
  return previewVariants(other, Object.fromEntries(axesOf(def).map(([axis, a]) => [axis, chosen[axis] ?? a.default])));
}

/** The isolated preview of the subject with those options: an installed one by its definition, the catalogue's by its component ID. */
export function subjectSpec(
  subject: { def: ComponentDefinition; installed: boolean },
  variants?: Record<string, string>
): ComponentPreviewSpec & InsertSpec {
  const v = previewVariants(subject.def, variants);
  return {
    ...(subject.installed ? { definitionId: subject.def.id } : { componentId: subject.def.componentId }),
    ...(v ? { variants: v } : {})
  };
}

/**
 * The key a theme component is listed under once the project has installed it, or before (`def:` and `theme:` name the
 * same definition ID): Insert here installs one, and undoing that takes it back to the catalogue.
 */
const otherKey = (key: string): string | null =>
  key.startsWith('theme:') ? `def:${key.slice('theme:'.length)}` : key.startsWith('def:') ? `theme:${key.slice('def:'.length)}` : null;

/** The entry a card chosen under `key` is listed as now: the same key, or the same theme component installed or taken back since. */
export function pickedEntry<E extends { key: string }>(library: readonly E[], key: string): E | undefined {
  const other = otherKey(key);
  return library.find((e) => e.key === key) ?? (other ? library.find((e) => e.key === other) : undefined);
}

/** The card a key chose, as the tab draws it now (see pickedEntry). */
const cardFor = (key: string): HTMLElement | null => {
  const shown = (k: string) =>
    document.querySelector<HTMLElement>(`.side-panel-view:not([hidden]) .components-panel .cmp-card[data-key="${CSS.escape(k)}"]`);
  const other = otherKey(key);
  return shown(key) ?? (other ? shown(other) : null);
};

/** Focus the card chosen in the Components tab, while it is listed in the project open (a theme component's preview closing). */
export function focusPickedCard(): void {
  const s = getState();
  const picked = s.componentsPicked;
  if (picked && picked.opening === s.snapshot?.workspaceKey) cardFor(picked.key)?.focus();
}

/**
 * Where focus goes back to as Component Studio, entered from a card of the Components tab, is left (Done editing in the
 * band or the Inspector, or Escape): that card, chosen again, while the tab still lists it in the same project. Null
 * for a studio entered any other way. Call it before leaving.
 */
export function cardToReturnTo(definitionId: string): HTMLElement | null {
  const s = getState();
  const from = s.componentsStudio;
  if (!from || from.opening !== s.snapshot?.workspaceKey || from.definitionId !== definitionId || s.leftTab !== 'components') return null;
  const card = cardFor(from.key);
  if (card) setState({ componentsPicked: { opening: from.opening, key: from.key } });
  return card;
}

/**
 * Open `entry`, chosen in the tab: the card is drawn chosen, and what it opens (see openTarget) opens. A theme
 * component's preview replaces the one shown; anything else lets that one go.
 */
export function openComponentEntry(entry: LibraryEntry): void {
  const s = getState();
  const snap = s.snapshot;
  if (!snap) return;
  const picked = { opening: snap.workspaceKey, key: entry.key };
  const target = openTarget(snap.state, entry, s.definitionMode?.returnPageId ?? s.pageId, !definitionActionsOffered(snap));
  if (target.kind === 'theme') {
    const same = s.componentPreview?.opening === snap.workspaceKey && s.componentPreview.id === target.id;
    setState({ componentsPicked: picked, componentPreview: same ? s.componentPreview : { opening: snap.workspaceKey, id: target.id } });
    return;
  }
  setState({ componentsPicked: picked, componentPreview: null });
  if (target.kind === 'studio') {
    if (!openComponentStudio(target.definitionId, { keepList: true }))
      return void toast(`${entry.name} can’t be opened in Component Studio now.`, 'info');
    setState({ componentsStudio: { opening: snap.workspaceKey, definitionId: target.definitionId, key: entry.key } });
    return;
  }
  if (target.kind === 'unshown')
    return void toast(`No page shows ${entry.name}. Turn the header or footer on in a page’s settings to see it.`, 'info');
  if (target.kind === 'shell') {
    if (!goToShellPart(target.part, target.nodeId)) return void toast(`No page shows the shared ${target.part}.`, 'info');
    setState({
      selection: { owner: { kind: 'shell', id: target.part }, instancePath: [], nodeId: target.nodeId },
      rightTab: 'inspect',
      dockOpen: true,
      definitionMode: null
    });
  }
}

/**
 * Show the theme component previewed with `option` on `axis`, the other options it is shown with kept. Only the
 * preview changes: nothing reaches the project until Insert here adds it with what is chosen.
 */
export function choosePreviewVariant(axis: string, option: string): void {
  const s = getState();
  const now = s.componentPreview;
  const subject = now && s.snapshot ? previewSubject(s.snapshot.state, now.id) : null;
  if (!now || !subject) return;
  setState({ componentPreview: { ...now, variants: { ...(previewVariants(subject.def, now.variants) ?? {}), [axis]: option } } });
}

/** Show a design of the author's own (#3478) beside the theme component previewed, or none (`''`). */
export function comparePreviewWith(id: string): void {
  const now = getState().componentPreview;
  if (!now) return;
  const { compare: _, ...rest } = now;
  setState({ componentPreview: id ? { ...rest, compare: id } : rest });
}

/** Put away the theme component shown, keeping its card chosen. */
export function closeComponentPreview(): void {
  if (getState().componentPreview) setState({ componentPreview: null });
}

/**
 * Insert the theme component shown, with the options chosen, where Insert would put it now (the selection, or a slot
 * picked for Insert), as one change. Once it lands, the preview goes, so the canvas shows it arriving. Resolves to
 * whether it was inserted.
 */
export async function insertPreviewed(): Promise<boolean> {
  const s = getState();
  const shown = s.componentPreview;
  const snap = s.snapshot;
  if (!shown || !snap || shown.opening !== snap.workspaceKey) return false;
  const subject = previewSubject(snap.state, shown.id);
  if (!subject) return false;
  // Checked against the project the place beside the button was worked out on: refused if it has moved on since.
  const entry = await insert(subjectSpec(subject, shown.variants), subject.def.name, undefined, true);
  if (!entry) return false;
  // Still the same preview, in the same project: it goes, so the canvas under it shows what landed.
  if (getState().componentPreview === shown) setState({ componentPreview: null });
  return true;
}

/** Whether a theme component from the Components tab is shown over the canvas now. */
export const componentPreviewShown = (s: Pick<State, 'componentPreview' | 'leftTab' | 'snapshot'>): boolean =>
  !!s.componentPreview && s.leftTab === 'components' && s.componentPreview.opening === s.snapshot?.workspaceKey;
