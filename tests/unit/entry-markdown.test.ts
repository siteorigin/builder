/**
 * Copy as Markdown (#3034): an article as Markdown with YAML front matter, in the keys the Markdown folder import reads.
 */
import { describe, expect, it } from 'vitest';
import { load } from 'js-yaml';
import type { EntryDoc, ProjectState, RichText } from '@shared/types';
import { seoSite } from './fixtures/seo-site';
import { entryRoute } from '@shared/collections';
import { entryMarkdown, yamlString } from '@generator/entry-markdown';
import { readFrontmatter } from '../../src/main/posts-import/markdown';

/** The SEO fixture, whose Posts holds `entry` (ID en_copy) beside its own, filed under groupings of its own. */
function withEntry(entry: Partial<EntryDoc>): ProjectState {
  const state = structuredClone(seoSite().state);
  const posts = state.collections.posts;
  posts.settings.taxonomies = {
    categories: { label: 'Categories', terms: { news: { label: 'News: "Latest"' }, guides: { label: 'Guides' } } },
    tags: { label: 'Tags', terms: { clay: { label: 'clay' }, yes: { label: 'yes' } } }
  };
  posts.entries.en_copy = {
    schemaVersion: 1,
    id: 'en_copy',
    slug: 'copy-me',
    title: 'Copy me',
    publishedAt: '2026-03-04',
    draft: false,
    terms: {},
    values: {},
    body: [],
    ...entry
  };
  return state;
}

const copy = (entry: Partial<EntryDoc>, state = withEntry(entry)) => entryMarkdown(state, 'posts', 'en_copy')!;
/** The front matter as YAML reads it, and as the Builder's own import reads it. */
const front = (text: string) => {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  expect(m).not.toBeNull();
  return { yaml: load(m![1]) as Record<string, unknown>, builder: readFrontmatter(text).data };
};

describe('entryMarkdown', () => {
  it('writes a published article’s standard fields in the keys the folder import reads', () => {
    const { text, mediaOmitted } = copy({ updatedAt: '2026-03-09', author: 'Ana Ruiz', excerpt: 'A short summary.', terms: { categories: ['news', 'guides'], tags: ['clay'] } });
    expect(text.startsWith('---\ntitle: "Copy me"\nslug: "copy-me"\ndate: "2026-03-04"\ndraft: false\n')).toBe(true);
    const expected = { title: 'Copy me', slug: 'copy-me', date: '2026-03-04', draft: false, updated: '2026-03-09', author: 'Ana Ruiz', excerpt: 'A short summary.', categories: ['News: "Latest"', 'Guides'], tags: ['clay'] };
    const { yaml, builder } = front(text);
    expect(yaml).toEqual(expected);
    expect(builder).toEqual(expected);
    expect(mediaOmitted).toBe(false);
  });

  it('marks a draft, and leaves out what is not set', () => {
    const { yaml, builder } = front(copy({ draft: true }).text);
    expect(yaml).toEqual({ title: 'Copy me', slug: 'copy-me', date: '2026-03-04', draft: true });
    expect(builder.draft).toBe(true);
  });

  it('keeps a term whose label reads as YAML’s true a word', () => {
    const { yaml, builder } = front(copy({ terms: { tags: ['yes', 'clay'] } }).text);
    expect(yaml.tags).toEqual(['yes', 'clay']);
    expect(builder.tags).toEqual(['yes', 'clay']);
  });

  it('escapes YAML’s special characters and keeps multiline values whole', () => {
    const title = `"Hello": it's #1 — {a} [b] & *c* | d > e % @f \`g\` \\ back\u00a0slash\u2028next\u0085end`;
    const excerpt = 'First line\n---\n  indented: true\n\nlast\ttab';
    const author = 'yes';
    const { text } = copy({ title, excerpt, author });
    // Nothing in a value closes the front matter early.
    expect(text.split('\n').filter((l) => l === '---')).toHaveLength(2);
    const { yaml, builder } = front(text);
    expect(yaml).toMatchObject({ title, excerpt, author });
    expect(builder).toMatchObject({ title, excerpt, author });
    expect(yamlString('\ufeffx\u007f')).toBe('"\\ufeffx\\u007f"');
  });

  it('writes the text: headings, marks, links, nested and check lists, quotes, code, tables and rules', () => {
    const body: RichText = [
      { type: 'h2', spans: [{ text: 'Section' }] },
      { type: 'p', spans: [{ text: 'Some ' }, { text: 'bold', strong: true }, { text: ', ' }, { text: 'italic', em: true }, { text: ' and ' }, { text: 'code', code: true }, { text: ' and ' }, { text: 'a site', link: { type: 'url', target: 'https://example.org/x' } }, { text: '.' }] },
      { type: 'ul', items: [[{ text: 'one' }], [{ text: 'two' }]] },
      { type: 'ol', depth: 1, items: [[{ text: 'inner' }]] },
      { type: 'check', items: [[{ text: 'done' }]] },
      { type: 'blockquote', spans: [{ text: 'Quoted' }] },
      { type: 'pre', lang: 'js', spans: [{ text: 'const a = 1;' }] },
      { type: 'table', head: true, rows: [[[{ text: 'A' }], [{ text: 'B' }]], [[{ text: '1' }], [{ text: '2' }]]] },
      { type: 'hr' }
    ];
    expect(copy({ body }).text.split('\n---\n').slice(1).join('\n---\n')).toBe(
      [
        '',
        '## Section',
        '',
        'Some **bold**, *italic* and `code` and [a site](https://example.org/x).',
        '',
        '- one\n- two\n\n  1. inner',
        '',
        '- [x] done',
        '',
        '> Quoted',
        '',
        '```js\nconst a = 1;\n```',
        '',
        '| A | B |\n| --- | --- |\n| 1 | 2 |',
        '',
        '---',
        ''
      ].join('\n')
    );
  });

  it('writes links inside the site as the site’s paths, never as targets or the preview’s address', () => {
    const state = withEntry({});
    const other = Object.values(state.collections.posts.entries).find((e) => e.id !== 'en_copy')!;
    const page = state.pages.pg_services;
    state.collections.posts.entries.en_copy.body = [
      {
        type: 'p',
        spans: [
          { text: 'post', link: { type: 'entry', target: other.id } },
          { text: ' page', link: { type: 'page', target: page.id, anchor: 'top' } },
          { text: ' here', link: { type: 'anchor', target: 'part' } },
          { text: ' dev', link: { type: 'url', target: 'http://127.0.0.1:5173/about/' } },
          { text: ' local', link: { type: 'url', target: 'http://localhost:4321/' } },
          { text: ' room', link: { type: 'url', target: 'http://p-abc.relay.localhost:8787/x' } },
          { text: ' gone', link: { type: 'entry', target: 'en_missing' } },
          { text: ' mail', link: { type: 'email', target: 'a@example.org' } }
        ]
      }
    ];
    const { text } = copy({}, state);
    const route = entryRoute(state.collections.posts, state.collections.posts.entries.en_copy)!;
    expect(text).toContain(`[post](${entryRoute(state.collections.posts, other)})`);
    expect(text).toContain(`[page](${page.route}#top)`);
    expect(text).toContain(`[here](${route}#part)`);
    expect(text).toContain(' dev local room gone [mail](mailto:a@example.org)');
    expect(text).not.toMatch(/entry:|page:|en_|localhost|127\.0\.0\.1/);
  });

  it('writes pictures as their captions or descriptions, never their asset IDs or addresses, and says they were left out', () => {
    const body: RichText = [
      { type: 'image', assetId: 'asset_one', alt: 'Three bowls', caption: 'Bowls from the spring class' },
      { type: 'image', assetId: 'asset_two', alt: 'A kiln at night' },
      { type: 'image', assetId: 'asset_three', alt: 'Hidden words', decorative: true },
      { type: 'p', spans: [{ text: 'After.' }] }
    ];
    const { text, mediaOmitted } = copy({ body });
    expect(text).toContain('*Bowls from the spring class*\n\n*Image: A kiln at night*\n\nAfter.');
    expect(text).not.toMatch(/asset_|Hidden words|!\[|localhost|127\.0\.0\.1|static\//);
    expect(mediaOmitted).toBe(true);
    expect(copy({ featuredImage: 'asset_four' }).mediaOmitted).toBe(true);
  });

  it('is null for an entry that is not there', () => {
    expect(entryMarkdown(withEntry({}), 'posts', 'en_none')).toBeNull();
    expect(entryMarkdown(withEntry({}), 'nope', 'en_copy')).toBeNull();
  });
});
