/**
 * Designs that show dated articles, for the tests of the `articles` and `currentPage` feeds: an article list (a card
 * per article, newest first) and an article header (the page's own title, date, byline and excerpt). Foundation no
 * longer ships sections that read these feeds (#2319), so the tests draw their own, built in the editor, whose words
 * the checks and search read.
 *
 * - `articleListSpec` and `articleHeaderSpec` are the designs, for `projectDesign` to add to a project;
 * - `registerArticlesTheme` registers a theme of Foundation's sections with the two designs and a managed Text beside
 *   them, for a test that inserts them by component ID.
 */
import type { ListProp, PropSchema, ProjectState } from '@shared/types';
import { getTheme } from '@catalogue/index';
import { item, prop, type ComponentSpec } from '@catalogue/dsl';
import { projectDesign, registerBeside, testPack, type DesignSpec } from './packs';

export const ARTICLES_THEME = 'articles-theme';

/** The article list's and the article header's component IDs. */
export const ARTICLE_LIST = 'articles.list';
export const ARTICLE_HEADER = 'articles.header';

/** One row of an article feed: the page linked, its title, its date as stored and as shown, its byline and excerpt. */
const ROW_FIELDS: Record<string, PropSchema> = {
  pageLink: { type: 'link', label: 'Article', default: { type: 'none', target: '' } },
  title: { type: 'string', label: 'Title', default: '' },
  date: { type: 'string', label: 'Date', default: '' },
  dateLabel: { type: 'string', label: 'Date as shown', default: '' },
  byline: { type: 'string', label: 'Byline', default: '' },
  excerpt: { type: 'string', label: 'Excerpt', default: '', multiline: true }
} as Record<string, PropSchema>;

const feedList = (label: string, feed: 'articles' | 'currentPage', max: number): ListProp =>
  ({ type: 'list', label, itemLabel: 'Article', fields: structuredClone(ROW_FIELDS), default: [], max, min: 0, titleField: 'title', feed }) as ListProp;

const HEADING_LEVEL = {
  type: 'enum',
  label: 'Heading level',
  default: 'h2',
  options: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((value) => ({ value, label: value.toUpperCase() }))
} as PropSchema;

/** The article list: its heading over a card per article, each its title linked, its date and byline, and its excerpt. */
export const articleListSpec = (componentId = ARTICLE_LIST): DesignSpec => ({
  componentId,
  name: 'Article list',
  description: "The site's dated articles, newest first.",
  category: 'content',
  tags: ['news'],
  icon: 'square',
  properties: {
    eyebrow: { type: 'string', label: 'Eyebrow', default: '' },
    heading: { type: 'string', label: 'Heading', default: 'Latest news' },
    headingLevel: HEADING_LEVEL,
    lead: { type: 'string', label: 'Supporting text', default: '', multiline: true },
    items: feedList('Articles', 'articles', 12)
  } as Record<string, PropSchema>,
  parts: { root: { nodeId: 'root', label: 'Section' }, heading: { nodeId: 'heading', label: 'Heading' }, card: { nodeId: 'card', label: 'Card' } },
  build: (b) =>
    b.el('root', 'section', { name: 'Section' }, [
      b.text('eyebrow', 'p', prop('eyebrow'), { name: 'Eyebrow', when: prop('eyebrow') }),
      b.text('heading', prop('headingLevel'), prop('heading'), { name: 'Heading', when: prop('heading') }),
      b.text('lead', 'p', prop('lead'), { name: 'Supporting text', when: prop('lead') }),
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

/** The article header: its page's own row, as the title (the page's Heading 1), the date and byline, and the excerpt. */
export const articleHeaderSpec = (componentId = ARTICLE_HEADER): DesignSpec => ({
  componentId,
  name: 'Article header',
  description: "The top of a dated article: the page's title, date, byline and excerpt.",
  category: 'content',
  tags: ['news'],
  icon: 'square',
  properties: { eyebrow: { type: 'string', label: 'Eyebrow', default: '' }, article: feedList('Article', 'currentPage', 1) } as Record<string, PropSchema>,
  parts: { root: { nodeId: 'root', label: 'Section' }, heading: { nodeId: 'heading', label: 'Title' }, lead: { nodeId: 'lead', label: 'Excerpt' } },
  build: (b) =>
    b.el('root', 'header', { name: 'Section' }, [
      b.text('eyebrow', 'p', prop('eyebrow'), { name: 'Eyebrow', when: prop('eyebrow') }),
      b.repeat('rows', 'article', [
        b.text('heading', 'h1', item('title'), { name: 'Title' }),
        b.el('meta', 'p', { name: 'Date and byline', collapseEmpty: true }, [
          b.text('date', 'span', item('dateLabel'), { name: 'Date', datetime: item('date'), when: item('dateLabel') }),
          b.text('byline', 'span', item('byline'), { name: 'Byline', when: item('byline') })
        ]),
        b.text('lead', 'p', item('excerpt'), { name: 'Excerpt', when: item('excerpt') })
      ])
    ])
});

/** Add the article list to the project as its own design, and return its definition ID. */
export const addArticleList = (state: ProjectState): string => projectDesign(state, articleListSpec('test.article-list')).id;

/** Add the article header to the project as its own design, and return its definition ID. */
export const addArticleHeader = (state: ProjectState): string => projectDesign(state, articleHeaderSpec('test.article-header')).id;

/** The text section: its eyebrow and heading over rich text, on the release's properties. */
function text(): ComponentSpec {
  const release = getTheme('foundation').components.find((c) => c.componentId === 'content.text')!;
  const { componentId, name, description, category, tags, icon } = release;
  return {
    componentId,
    name,
    description,
    category,
    tags: [...tags],
    icon: icon ?? 'square',
    properties: structuredClone(release.properties),
    parts: { root: { nodeId: 'root', label: 'Section' }, heading: { nodeId: 'heading', label: 'Heading' }, body: { nodeId: 'body', label: 'Text' } },
    build: (b) =>
      b.el('root', 'section', { name: 'Section' }, [
        b.text('eyebrow', 'p', prop('eyebrow'), { name: 'Eyebrow', when: prop('eyebrow') }),
        b.text('heading', prop('headingLevel'), prop('heading'), { name: 'Heading', when: prop('heading') }),
        b.rich('body', prop('body'), { name: 'Text' })
      ])
  };
}

const spec = (d: DesignSpec): ComponentSpec => ({ category: 'content', tags: [], icon: 'square', description: '', ...d });

/**
 * Register a theme of Foundation's sections, with its Text drawn as a design built in the editor (Foundation's are
 * code, whose words the checks and search do not read) and the article list and header beside them (restorePacks
 * takes it away again).
 */
export function registerArticlesTheme() {
  const foundation = getTheme('foundation');
  const author = testPack(ARTICLES_THEME);
  const others = foundation.components.filter((c) => c.componentId !== 'content.text').map((c) => author.adopt(c));
  registerBeside(author.define([...others, author.managed(spec(articleListSpec())), author.managed(spec(articleHeaderSpec())), author.managed(text())]));
}
