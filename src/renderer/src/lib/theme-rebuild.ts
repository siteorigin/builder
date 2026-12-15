/**
 * Make it my own (#3478), the editor's side: offered on a theme's code section, in its Components preview and the
 * Inspector, wherever the AI is. A section a design of the author's own can't reproduce is shown disabled with its
 * reason (@engine/theme-rebuild), so the author learns why rather than finding nothing. The request is handed to the
 * chat, which sends it as its own Send would; the run builds a managed design of the author's own, recorded as made from
 * the original, which stays as it is.
 */
import type { ChatContext } from '@shared/api';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { PlacementRef } from '@engine/tree';
import { contentModeOn } from '@shared/content-mode';
import { newId } from '@shared/ids';
import { packsGeneration } from '@catalogue/index';
import { rebuildApplies, rebuildRefusal } from '@engine/theme-rebuild';
import { isVersionOf } from '@shared/component-lineage';
import { aiChatOffered, isRemoteShell } from './remote-session';
import { previewSubject } from './component-open';
import { getState, setState, type State } from '../store';

export const REBUILD_LABEL = 'Make it my own…';
/** The change the dialog's field holds at most: a sentence or two, as the chat's message would. */
export const REBUILD_CHANGE_MAX = 600;

/**
 * rebuildRefusal once for each definition a snapshot holds and the packs loaded: store selectors ask it on every change
 * to the editor, and it compares the whole definition, code included, with its theme's release.
 */
const refusals = new WeakMap<ComponentDefinition, { generation: number; refused: string | null }>();
function refusalOf(def: ComponentDefinition): string | null {
  const generation = packsGeneration();
  const known = refusals.get(def);
  if (known?.generation === generation) return known.refused;
  const refused = rebuildRefusal(def);
  refusals.set(def, { generation, refused });
  return refused;
}

/**
 * Whether Make it my own is shown for `def`, and why it can't be used now (`problem`, null when it can). Not shown for
 * what isn't a theme's code component (a design is duplicated instead), nor where the AI isn't offered, nor to a guest
 * of a live session, whose chat with the host's AI (RemoteChat) has no rebuild to send.
 */
export function rebuildOffer(
  s: Pick<State, 'remote' | 'snapshot' | 'settings'>,
  def: ComponentDefinition
): { problem: string | null } | null {
  const st = s.snapshot?.state;
  if (!st || !rebuildApplies(def) || !aiChatOffered(s) || isRemoteShell(s)) return null;
  const refused = refusalOf(def);
  if (refused) return { problem: refused };
  if (s.snapshot?.readOnly) return { problem: 'This project is read-only here, so nothing can be made your own.' };
  if (contentModeOn(st)) return { problem: 'Content mode protects the site’s design: unlock design editing to make a component your own.' };
  return { problem: null };
}

/**
 * rebuildOffer as a store selector can hold it: null when Make it my own isn't shown, '' when it can be used, else why
 * it can't.
 */
export function rebuildSaid(
  s: Pick<State, 'remote' | 'snapshot' | 'settings'>,
  def: ComponentDefinition | null | undefined
): string | null {
  const offer = def ? rebuildOffer(s, def) : null;
  return offer ? (offer.problem ?? '') : null;
}

/** What the chat shows the author asked for, in their own words. */
export function rebuildRequest(name: string, change: string): string {
  const said = change.trim().replace(/\s*\n\s*/g, ' ');
  return said ? `Make “${name}” my own: ${said}` : `Make “${name}” my own, matching it as it is.`;
}

/** The change a request made by rebuildRequest asked for: '' for none, or for text it didn't make. */
export function rebuildChangeOf(text: string, name: string): string {
  const head = `Make “${name}” my own: `;
  return text.startsWith(head) ? text.slice(head.length) : '';
}

/**
 * The context it is sent with: the whole site, on the page the author is on, nothing selected, and the theme component
 * it rebuilds, by its ID and the name it has now, with the placement it was asked from (`placement`, the Inspector's),
 * which the request's card switches first (#3479).
 */
export function rebuildRequestContext(
  state: ProjectState,
  def: Pick<ComponentDefinition, 'id' | 'name'>,
  view: { pageId: string | null; viewport: number },
  placement?: PlacementRef
): ChatContext {
  const pageId = view.pageId && Object.hasOwn(state.pages, view.pageId) ? view.pageId : state.site.homePageId;
  return {
    pageId,
    pageTitle: state.pages[pageId]?.title ?? '',
    selection: null,
    selectionLabel: null,
    viewport: view.viewport,
    mode: 'edit',
    task: 'rebuild',
    rebuild: { definitionId: def.id, name: def.name, ...(placement ? { placement } : {}) }
  };
}

/**
 * Open Make it my own for `def`, from its preview or the Inspector (with the placement it was opened on), or again
 * from its request with the change it asked for.
 */
export function openRebuild(def: Pick<ComponentDefinition, 'id'>, change = '', placement?: PlacementRef): void {
  setState({
    modal: {
      kind: 'rebuild-component',
      definitionId: def.id,
      workspaceKey: getState().snapshot?.workspaceKey,
      ...(change ? { change } : {}),
      ...(placement ? { placement } : {})
    }
  });
}

/**
 * Whether the design `definitionId` can be shown beside the theme component `from`: both still here, and the design still
 * recorded as made from it (an update from a component file can replace that record).
 */
export function comparable(state: ProjectState, from: string, definitionId: string): boolean {
  const made = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
  return !!made && !!previewSubject(state, from) && isVersionOf(state.components, made, from);
}

/**
 * Show the theme component `from` in Components with the design made from it (`definitionId`) beside it, from the
 * request's card, with the placement the request was asked from (`start`), which its Switch placements chooses first.
 * False when either is no longer in the project or its theme.
 */
export function openComparison(from: string, definitionId: string, start?: PlacementRef): boolean {
  const snap = getState().snapshot;
  if (!snap || !comparable(snap.state, from, definitionId)) return false;
  setState({
    leftTab: 'components',
    componentPreview: { opening: snap.workspaceKey, id: from, compare: definitionId, ...(start ? { start } : {}) }
  });
  return true;
}

/** Hand the request to the chat, which sends it once it can. False when there is no project to send it about. */
export function sendRebuild(def: Pick<ComponentDefinition, 'id' | 'name'>, change: string, placement?: PlacementRef): boolean {
  const s = getState();
  if (!s.snapshot) return false;
  setState({
    modal: null,
    chatRequest: {
      id: newId('req'),
      text: rebuildRequest(def.name, change),
      context: rebuildRequestContext(s.snapshot.state, def, { pageId: s.pageId, viewport: s.viewport }, placement),
      workspaceKey: s.snapshot.workspaceKey
    },
    aiOpen: true
  });
  return true;
}
