/**
 * Focus writing mode (#3028): while an article is written, the rails, the sidebar and the right side's panel go out of
 * sight and the writer takes the window's width, its prose still at its reading measure. It is only a view over the
 * panels: the sidebar's list, the right panel and the AI column keep their state (and the author's saved layout) the
 * whole time, so leaving the mode shows exactly what showed before it.
 *
 * Plain functions over the editor's state, so the store, the editor and the tests ask the same question.
 */
import { collectionKind } from '@shared/collections';
import type { PostRef } from './posts';
import { activeWorkspace } from './workspace';

/** The article focus writing mode was entered for, in the opening it was entered in. */
export type FocusWriting = { opening: string; post: PostRef };

type FocusState = Parameters<typeof activeWorkspace>[0] & {
  screen: string;
  focusWriting: FocusWriting | null;
  snapshot: {
    workspaceKey: string;
    state: { collections: Record<string, { settings: { kind?: unknown }; entries: Record<string, unknown> } | undefined> };
  } | null;
};

/** The article the writer shows now, when it is one focus writing mode can be entered for: a body to write, in the editor. */
export function focusWritingTarget(s: Omit<FocusState, 'focusWriting'>): FocusWriting | null {
  if (s.screen !== 'editor' || !s.snapshot || !s.post || activeWorkspace(s) !== 'write') return null;
  const c = s.snapshot.state.collections[s.post.collectionId];
  // A record's form has no body to write (#675): the mode is the article writer's alone.
  if (!c || !Object.hasOwn(c.entries, s.post.entryId) || collectionKind(c.settings) === 'structured') return null;
  return { opening: s.snapshot.workspaceKey, post: { collectionId: s.post.collectionId, entryId: s.post.entryId } };
}

/**
 * Whether focus writing mode shows now: entered, and the writer still shows the same article in the same opening. Leaving
 * the writer (a post's preview, a page, the SEO view, Site settings, another article, the project closed) or the article
 * going ends it (see the store, which then clears it).
 */
export function focusWritingShown(s: FocusState): boolean {
  const f = s.focusWriting;
  if (!f) return false;
  const now = focusWritingTarget(s);
  return !!now && now.opening === f.opening && now.post.collectionId === f.post.collectionId && now.post.entryId === f.post.entryId;
}

/**
 * Whether a write asks for a panel by name: the sidebar's list, the right panel or the AI column. While focus writing
 * mode shows, every panel is out of sight, so a panel asked for ends the mode and shows (store setState).
 */
export const asksForPanel = (p: object): boolean => 'leftTab' in p || 'dockOpen' in p || 'aiOpen' in p;
