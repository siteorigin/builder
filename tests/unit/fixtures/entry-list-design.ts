/**
 * A list of posts drawn in the editor, for tests of the `entries` feed whose words the checks and search read:
 * Foundation's post sections are code. Each card is an entry's title linked to its page, its date and author, and its
 * excerpt.
 */
import type { ListProp, PropSchema, ProjectState } from '@shared/types';
import { POSTS_COLLECTION_ID } from '@shared/collections';
import { applyOperations } from '@pipeline/apply';
import { item, prop } from '@catalogue/dsl';
import { projectDesign, type DesignSpec } from './packs';

/** One row of an entry feed: the entry's page, its title, its date as stored and as shown, its author and excerpt. */
const ROW_FIELDS: Record<string, PropSchema> = {
  pageLink: { type: 'link', label: 'Post', default: { type: 'none', target: '' } },
  title: { type: 'string', label: 'Title', default: '' },
  date: { type: 'string', label: 'Date', default: '' },
  dateLabel: { type: 'string', label: 'Date as shown', default: '' },
  byline: { type: 'string', label: 'Byline', default: '' },
  excerpt: { type: 'string', label: 'Excerpt', default: '', multiline: true }
} as Record<string, PropSchema>;

/** The entry list: its heading over a card per post, each its title linked, its date and author, and its excerpt. */
export const entryListSpec = (componentId: string): DesignSpec => ({
  componentId,
  name: 'Entry list',
  description: "A collection's published entries.",
  category: 'content',
  tags: ['blog'],
  icon: 'square',
  properties: {
    heading: { type: 'string', label: 'Heading', default: 'Latest news' },
    items: { type: 'list', label: 'Posts', itemLabel: 'Post', fields: structuredClone(ROW_FIELDS), default: [], max: 12, min: 0, titleField: 'title', feed: 'entries' } as ListProp
  } as Record<string, PropSchema>,
  parts: { root: { nodeId: 'root', label: 'Section' }, heading: { nodeId: 'heading', label: 'Heading' }, card: { nodeId: 'card', label: 'Card' } },
  build: (b) =>
    b.el('root', 'section', { name: 'Section' }, [
      b.text('heading', 'h2', prop('heading'), { name: 'Heading', when: prop('heading') }),
      b.el('grid', 'ul', { name: 'Card grid', collapseEmpty: true }, [
        b.repeat('cards', 'items', [
          b.el('card', 'li', { name: 'Card' }, [
            b.link('card-title', item('pageLink'), item('title'), 'link', { name: 'Card title' }),
            b.el('card-meta', 'p', { name: 'Date and byline', collapseEmpty: true }, [
              b.text('card-date', 'span', item('dateLabel'), { name: 'Date', datetime: item('date'), when: item('dateLabel') }),
              b.text('card-byline', 'span', item('byline'), { name: 'Byline', when: item('byline') })
            ]),
            b.text('card-text', 'p', item('excerpt'), { name: 'Card excerpt', when: item('excerpt') })
          ])
        ])
      ])
    ])
});

/** Add the entry list to the project as its own design, and return its definition ID. */
export const addEntryList = (state: ProjectState): string => projectDesign(state, entryListSpec('test.entry-list')).id;

/** A published post, as `addPosts` takes it. */
export interface SamplePost {
  entryId: string;
  title: string;
  publishedAt: string;
  /** Its byline, one name written out. */
  author?: string;
  excerpt?: string;
  draft?: boolean;
}

/** The project with the blog (made when it has none) holding `posts`, published unless they say otherwise. */
export function addPosts(state: ProjectState, posts: readonly SamplePost[]): ProjectState {
  const blog = state.collections?.[POSTS_COLLECTION_ID] ? [] : [{ type: 'collection.create' as const, collectionId: POSTS_COLLECTION_ID }];
  return applyOperations(state, [...blog, ...posts.map(({ author, ...p }) => ({
      type: 'entry.create' as const,
      collectionId: POSTS_COLLECTION_ID,
      ...p,
      ...(author ? { authors: [{ credit: author }] } : {}),
      draft: p.draft ?? false
    }))]).state;
}
