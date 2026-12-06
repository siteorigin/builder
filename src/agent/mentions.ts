import type { ChatMention } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { entryRoute } from '@shared/collections';
import { displayName } from '@engine/tree';
import { libraryAttachment } from './tools';
import { liveEntry } from './scope';

/** The guidance a run hears when its request names items with `@` (#1999). */
export const MENTION_GUIDANCE =
  '\n\nThe user named items in their message with @, written as @[Name](kind:ids). Each is that exact item: <editor_context> mentioned lists them with their IDs and current names (removed: true for one no longer in the site). Use those IDs instead of searching for an item by name, and never guess between items that share a name. Naming an item never widens what this request may change.';

const own = <T>(record: Record<string, T> | undefined, id: string): T | undefined =>
  record && Object.hasOwn(record, id) ? record[id] : undefined;

/**
 * The items a request names, as the AI is told them in <editor_context>: each by its IDs, with its name, address or
 * page as the project has them now, or `removed` with the name it had when the author named it.
 */
export function mentionedNow(state: ProjectState, mentions: ChatMention[]): Array<Record<string, unknown>> {
  return mentions.map((m) => {
    switch (m.kind) {
      case 'page': {
        const page = own(state.pages, m.pageId);
        if (!page) return { kind: m.kind, pageId: m.pageId, name: m.label, removed: true };
        return {
          kind: m.kind,
          pageId: m.pageId,
          title: page.title,
          route: page.route,
          ...(state.site.homePageId === m.pageId ? { home: true } : {})
        };
      }
      case 'section': {
        const page = own(state.pages, m.pageId);
        const node = page ? own(page.nodes, m.nodeId) : undefined;
        if (!page || !node) return { kind: m.kind, pageId: m.pageId, nodeId: m.nodeId, name: m.label, removed: true };
        const def = node.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
        return {
          kind: m.kind,
          pageId: m.pageId,
          nodeId: m.nodeId,
          name: displayName(state, node),
          page: { title: page.title, route: page.route },
          ...(def ? { component: def.name, definitionId: def.id } : {})
        };
      }
      case 'component': {
        const def = own(state.components, m.definitionId);
        if (!def) return { kind: m.kind, definitionId: m.definitionId, name: m.label, removed: true };
        return {
          kind: m.kind,
          definitionId: m.definitionId,
          name: def.name,
          design: def.kind,
          ...(def.owner === 'theme' ? { theme: true } : {})
        };
      }
      case 'collection': {
        const c = own(state.collections, m.collectionId);
        if (!c) return { kind: m.kind, collectionId: m.collectionId, name: m.label, removed: true };
        return { kind: m.kind, collectionId: m.collectionId, name: c.settings.name, entries: Object.keys(c.entries).length };
      }
      case 'entry': {
        const c = own(state.collections, m.collectionId);
        const e = liveEntry(state, m.collectionId, m.entryId);
        if (!c || !e) return { kind: m.kind, collectionId: m.collectionId, entryId: m.entryId, title: m.label, removed: true };
        const route = entryRoute(c, e);
        return {
          kind: m.kind,
          collectionId: m.collectionId,
          entryId: m.entryId,
          title: e.title,
          collection: c.settings.name,
          ...(route ? { route } : {})
        };
      }
      case 'asset': {
        const a = libraryAttachment(state, m.assetId);
        if (!a) return { kind: m.kind, assetId: m.assetId, name: m.label, removed: true };
        const name = (typeof a.name === 'string' && a.name.trim()) || (a.kind === 'document' ? 'Untitled document' : 'Untitled image');
        return { kind: m.kind, assetId: m.assetId, name, type: a.kind };
      }
    }
  });
}
