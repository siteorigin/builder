/**
 * Structured author bindings (#4338): a collection's layouts and loops read an entry's byline as it always did
 * (`author`, one line of text), its first author's details (`author.name`, `.role`, `.bio`, `.avatar`, `.url`), every
 * credit as links to their archives (`authors.links`) and as rows (`authors`) a repeat or a section's list shows; and
 * an article's structured data names each credit, in order, as a Person, the one its author's archive page is about.
 */
import { describe, expect, it } from 'vitest';
import type { AssetRecord, EntryDoc, InstanceNode, ListItem, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { entryNeighbours, materializeTemplate } from '@generator/entry-template';
import { resolveRichText } from '@generator/resolve';
import { documentGraph, archiveGraphScript } from '@generator/structured-data';
import { generateCollectionRssFeed } from '@generator/rss';
import { entryFieldSchemas, entryFieldValue } from '@shared/entry-fields';
import { rowFieldSchemas } from '@shared/collection-rows';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const errors = (s: ProjectState) => validateState(s).filter((d) => d.severity === 'error');
const POSTS: OwnerRef = { kind: 'template', id: 'posts' };
const SITE = 'https://example.com';

const portrait: AssetRecord = {
  id: 'img_ana',
  name: 'Ana',
  file: 'static/assets/ana-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 10,
  hash: 'hash-ana',
  kind: 'image',
  width: 400,
  height: 400,
  createdAt: '2026-01-01T00:00:00.000Z'
};

const post = (entryId: string, publishedAt: string, authors: unknown, extra: Record<string, unknown> = {}): EditOperation =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title: `Post ${entryId.slice(3)}`,
    slug: entryId.slice(3),
    publishedAt,
    draft: false,
    ...(authors ? { authors } : {}),
    ...extra
  }) as EditOperation;

/**
 * Foundation's blog: Ana (with every detail) and Sam co-write one post, a guest's name is written out after them; Sam
 * writes one alone, a guest one alone, and one credits no one. Dee is credited only on a draft, so has no archive.
 */
function blog(): ProjectState {
  const start = createStarterState('business', 'Riverside Studio', false);
  start.assets.assets.img_ana = portrait;
  return run(
    start,
    { type: 'theme.apply', themeId: 'foundation' } as EditOperation,
    { type: 'site.update', baseUrl: SITE } as EditOperation,
    {
      type: 'author.create',
      authorId: 'au_ana1',
      name: 'Ana Ruiz',
      slug: 'ana',
      role: 'Head potter',
      bio: 'Throws large bowls.',
      avatar: 'img_ana',
      url: 'https://ana.example/',
      sameAs: ['https://bsky.app/profile/ana', 'https://ana.example/']
    } as EditOperation,
    { type: 'author.create', authorId: 'au_sam1', name: 'Sam Lee', slug: 'sam' } as EditOperation,
    { type: 'author.create', authorId: 'au_dee1', name: 'Dee', slug: 'dee' } as EditOperation,
    { type: 'collection.create', collectionId: 'posts' } as EditOperation,
    post('en_joint', '2026-11-01', [{ authorId: 'au_ana1' }, { authorId: 'au_sam1' }, { credit: 'the Harbour & Trust' }]),
    post('en_sam1', '2026-11-02', [{ authorId: 'au_sam1' }]),
    post('en_guest', '2026-11-03', [{ credit: 'A guest' }]),
    post('en_none', '2026-11-04', null),
    post('en_dee1', '2026-11-05', [{ authorId: 'au_dee1' }], { draft: true })
  );
}

const entryOf = (s: ProjectState, id: string): EntryDoc => s.collections.posts.entries[id];
const read = (s: ProjectState, id: string, field: string) =>
  entryFieldValue({ state: s, collection: s.collections.posts, entry: entryOf(s, id), neighbours: {} }, field);
/** A rich text's runs as the site shows them: each one's words, and where its link goes; words with no link between them as one. */
const shownRuns = (s: ProjectState, value: unknown) => {
  const blocks = resolveRichText(value, { state: publishedState(s) }) as Array<{ spans: Array<{ text: string; link?: { href: string } }> }>;
  const out: string[][] = [];
  for (const sp of blocks.flatMap((b) => b.spans)) {
    const last = out.at(-1);
    if (!sp.link && last && last.length === 1) last[0] += sp.text;
    else out.push(sp.link ? [sp.text, sp.link.href] : [sp.text]);
  }
  return out;
};
const pageOf = (s: ProjectState, slug: string) => generateProject(publishedState(s)).get(`src/routes/blog/${slug}/+page.svelte`)!;

describe('the byline binding', () => {
  it('stays the byline as one line of text, empty without a credit, so Foundation’s own layout shows it unchanged', () => {
    const s = blog();
    expect(errors(s)).toEqual([]);
    // Foundation's committed layout reads `{ $entry: 'author' }`, as text and to show it at all.
    expect(JSON.stringify(s.collections.posts.settings.template)).toContain('{"$entry":"author"}');
    expect(read(s, 'en_none', 'author')).toBe('');
    expect(read(s, 'en_sam1', 'author')).toBe('Sam Lee');
    expect(read(s, 'en_joint', 'author')).toBe('Ana Ruiz, Sam Lee, the Harbour & Trust');
    expect(entryFieldSchemas(s.collections.posts).author).toMatchObject({ type: 'string' });
    expect(pageOf(s, 'sam1')).toContain('{"Sam Lee"}');
    expect(pageOf(s, 'joint')).toContain('{"Ana Ruiz, Sam Lee, the Harbour & Trust"}');
    expect(pageOf(s, 'none')).not.toMatch(/Ana Ruiz|Sam Lee/);
  });
});

describe('the first author’s details', () => {
  it('reads the first credit’s name, role, bio, portrait and website, and a name written out as its name alone', () => {
    const s = blog();
    const schemas = entryFieldSchemas(s.collections.posts);
    expect(
      Object.fromEntries(['author.name', 'author.role', 'author.bio', 'author.avatar', 'author.url'].map((f) => [f, schemas[f]?.type]))
    ).toEqual({
      'author.name': 'string',
      'author.role': 'string',
      'author.bio': 'string',
      'author.avatar': 'image',
      'author.url': 'link'
    });
    // A loop's rows read them too.
    expect(rowFieldSchemas(s.collections.posts)).toHaveProperty('author.avatar');
    expect(['name', 'role', 'bio', 'avatar', 'url'].map((f) => read(s, 'en_joint', `author.${f}`))).toEqual([
      'Ana Ruiz',
      'Head potter',
      'Throws large bowls.',
      // Described by whose portrait it is.
      { assetId: 'img_ana', alt: 'Ana Ruiz' },
      { type: 'url', target: 'https://ana.example/' }
    ]);
    expect(['name', 'role', 'avatar', 'url'].map((f) => read(s, 'en_guest', `author.${f}`))).toEqual([
      'A guest',
      '',
      { assetId: null, alt: '' },
      { type: 'none', target: '' }
    ]);
    expect(read(s, 'en_none', 'author.name')).toBe('');
  });
});

describe('the authors as links', () => {
  it('links each author to their archive in the collection while they have one, and shows the others as text', () => {
    let s = blog();
    expect(entryFieldSchemas(s.collections.posts)['authors.links']).toMatchObject({ type: 'richtext' });
    expect(shownRuns(s, read(s, 'en_joint', 'authors.links'))).toEqual([
      ['Ana Ruiz', '/blog/author/ana/'],
      [', '],
      ['Sam Lee', '/blog/author/sam/'],
      [', the Harbour & Trust']
    ]);
    // Dee's only post is a draft: no archive, so their name is text, until it is published.
    expect(shownRuns(s, read(s, 'en_dee1', 'authors.links'))).toEqual([['Dee']]);
    s = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_dee1', draft: false } as EditOperation);
    expect(shownRuns(s, read(s, 'en_dee1', 'authors.links'))).toEqual([['Dee', '/blog/author/dee/']]);
    // Without author archives, every name is text.
    const off = run(blog(), { type: 'collection.update', collectionId: 'posts', authorArchives: false } as EditOperation);
    expect(shownRuns(off, read(off, 'en_joint', 'authors.links'))).toEqual([['Ana Ruiz, Sam Lee, the Harbour & Trust']]);
    expect(read(s, 'en_none', 'authors.links')).toEqual([]);
  });
});

/** The ready-made Facts section placed in the posts' layout, its list reading each post's authors. */
function factsOfAuthors() {
  const r = applyOperations(blog(), [{ type: 'node.insert', owner: POSTS, parentId: null, componentId: 'block.facts' }]);
  const id = r.results[0].nodeId as string;
  const s = run(r.state, {
    type: 'node.setBinding',
    owner: POSTS,
    nodeId: id,
    field: 'prop',
    prop: 'items',
    binding: { $entry: 'authors' }
  } as EditOperation);
  return { s, id };
}

describe('the authors as rows', () => {
  it('reads every credit as a row, in order: an author with their details, a name written out with its name alone', () => {
    const s = blog();
    expect(entryFieldSchemas(s.collections.posts).authors).toMatchObject({ type: 'list', itemLabel: 'Author' });
    expect(read(s, 'en_joint', 'authors')).toEqual([
      {
        id: 'au_ana1',
        name: 'Ana Ruiz',
        role: 'Head potter',
        bio: 'Throws large bowls.',
        avatar: { assetId: 'img_ana', alt: 'Ana Ruiz' },
        url: { type: 'url', target: 'https://ana.example/' }
      },
      { id: 'au_sam1', name: 'Sam Lee', role: '', bio: '', avatar: { assetId: null, alt: '' }, url: { type: 'none', target: '' } },
      {
        id: 'credit-3',
        name: 'the Harbour & Trust',
        role: '',
        bio: '',
        avatar: { assetId: null, alt: '' },
        url: { type: 'none', target: '' }
      }
    ]);
    expect(read(s, 'en_none', 'authors')).toEqual([]);
  });

  it('fills a placed section’s list in the layout, one item for each author', () => {
    const { s, id } = factsOfAuthors();
    expect(errors(s)).toEqual([]);
    // The required item field takes the name, as a list field's first required text would; its link, the website.
    expect((s.collections.posts.settings.template.nodes[id] as InstanceNode).props.items).toEqual({
      $entry: 'authors',
      fields: { label: 'name', link: 'url' }
    });
    const items = (entryId: string) => {
      const c = s.collections.posts;
      return (
        (materializeTemplate(s, c, c.entries[entryId], entryNeighbours(s, 'posts', entryId)).nodes[id] as InstanceNode).props
          .items as ListItem[]
      ).map((i) => [i.id, i.label]);
    };
    expect(items('en_joint')).toEqual([
      ['au_ana1', 'Ana Ruiz'],
      ['au_sam1', 'Sam Lee'],
      ['credit-3', 'the Harbour & Trust']
    ]);
    expect(items('en_none')).toEqual([]);
    expect(pageOf(s, 'joint')).toContain('the Harbour & Trust');
  });

  it('repeats each author in the layout, each element showing a row’s field', () => {
    const r = applyOperations(blog(), [{ type: 'node.insert', owner: POSTS, parentId: null, primitive: 'stack' } as EditOperation]);
    const stack = r.results[0].nodeId as string;
    const r2 = applyOperations(r.state, [
      { type: 'node.insert', owner: POSTS, parentId: stack, primitive: 'repeat', entryList: 'authors' } as EditOperation
    ]);
    const loop = r2.results[0].nodeId as string;
    const r3 = applyOperations(r2.state, [
      { type: 'node.insert', owner: POSTS, parentId: loop, primitive: 'paragraph', text: 'Role' } as EditOperation
    ]);
    const role = r3.results[0].nodeId as string;
    const s = run(
      r3.state,
      { type: 'node.setBinding', owner: POSTS, nodeId: role, field: 'text', binding: { $item: 'role' } } as EditOperation,
      { type: 'node.setBinding', owner: POSTS, nodeId: role, field: 'when', binding: { $item: 'role' } } as EditOperation
    );
    expect(errors(s)).toEqual([]);
    const joint = pageOf(s, 'joint');
    expect(joint).toContain('Head potter');
    // One row for each credit, in the byline's order.
    const at = ['au_ana1', 'au_sam1', 'credit-3'].map((id) => joint.indexOf(`"${id}"`));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(pageOf(s, 'sam1')).not.toContain('Head potter');
    // A repeat over anything else of the entry is still refused.
    expect(() =>
      applyOperations(s, [
        { type: 'node.insert', owner: POSTS, parentId: stack, primitive: 'repeat', entryList: 'author' } as EditOperation
      ])
    ).toThrow(/list fields \("field.<name>"\), or its authors \("authors"\)/);
  });

  it('fills a section’s list in a collection loop from each entry’s authors, and cannot be compared with one value', () => {
    let s = blog();
    const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, primitive: 'stack' } as EditOperation]);
    const stack = r.results[0].nodeId as string;
    const r2 = applyOperations(r.state, [
      { type: 'node.insert', owner: home, parentId: stack, primitive: 'repeat', query: { collectionId: 'posts' } } as EditOperation
    ]);
    const loop = r2.results[0].nodeId as string;
    const r3 = applyOperations(r2.state, [
      { type: 'node.insert', owner: home, parentId: loop, componentId: 'block.facts' } as EditOperation
    ]);
    const facts = r3.results[0].nodeId as string;
    s = run(r3.state, {
      type: 'node.setBinding',
      owner: home,
      nodeId: facts,
      field: 'prop',
      prop: 'items',
      binding: { $item: 'authors' }
    } as EditOperation);
    expect(errors(s)).toEqual([]);
    const homePage = generateProject(publishedState(s)).get('src/routes/+page.svelte')!;
    // Ana is credited only on the joint post: its row's authors follow hers, in order.
    const ana = homePage.indexOf('"Ana Ruiz"');
    const at = ['Ana Ruiz', 'Sam Lee', 'the Harbour & Trust'].map((name) => homePage.indexOf(`"${name}"`, ana));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(homePage).toContain('A guest');
    expect(() =>
      applyOperations(s, [
        { type: 'node.setBinding', owner: home, nodeId: facts, field: 'when', binding: { $item: 'authors' }, eq: 'Ana' } as EditOperation
      ])
    ).toThrow(/equal no single value/);
  });
});

describe('the authors in structured data', () => {
  it('names each credit as a Person, in order: an author by their site-wide ID with their details, a name alone', () => {
    const s = blog();
    const graph = documentGraph(s, { kind: 'entry', collectionId: 'posts', entryId: 'en_joint' })!['@graph'];
    const posting = graph.find((n) => n['@type'] === 'BlogPosting')!;
    expect(posting.author).toEqual([
      { '@id': `${SITE}/#author-ana1` },
      { '@id': `${SITE}/#author-sam1` },
      { '@type': 'Person', name: 'the Harbour & Trust' }
    ]);
    expect(graph.find((n) => n['@id'] === `${SITE}/#author-ana1`)).toEqual({
      '@type': 'Person',
      '@id': `${SITE}/#author-ana1`,
      name: 'Ana Ruiz',
      url: `${SITE}/blog/author/ana/`,
      image: { '@type': 'ImageObject', url: `${SITE}/assets/ana-1a2b3c4d.jpg` },
      jobTitle: 'Head potter',
      // Their own website, since the archive is their address here, then their profiles, each once.
      sameAs: ['https://ana.example/', 'https://bsky.app/profile/ana']
    });
    expect(graph.find((n) => n['@id'] === `${SITE}/#author-sam1`)).toEqual({
      '@type': 'Person',
      '@id': `${SITE}/#author-sam1`,
      name: 'Sam Lee',
      url: `${SITE}/blog/author/sam/`
    });
    const none = documentGraph(s, { kind: 'entry', collectionId: 'posts', entryId: 'en_none' })!['@graph'];
    expect(none.find((n) => n['@type'] === 'BlogPosting')).not.toHaveProperty('author');
    expect(none.some((n) => n['@type'] === 'Person')).toBe(false);
  });

  it('gives an author without an archive their own website as their address', () => {
    const s = run(blog(), { type: 'collection.update', collectionId: 'posts', authorArchives: false } as EditOperation);
    const graph = documentGraph(s, { kind: 'entry', collectionId: 'posts', entryId: 'en_joint' })!['@graph'];
    expect(graph.find((n) => n['@id'] === `${SITE}/#author-ana1`)).toMatchObject({
      url: 'https://ana.example/',
      // Their address is not said again as a profile.
      sameAs: ['https://bsky.app/profile/ana']
    });
    expect(graph.find((n) => n['@id'] === `${SITE}/#author-sam1`)).not.toHaveProperty('url');
  });

  it('makes an author’s archive page their ProfilePage, about the same Person every post of theirs names', () => {
    const s = blog();
    const script = archiveGraphScript(publishedState(s), 'posts', '/blog/author/ana/');
    expect(script).not.toBeNull();
    const graph = (
      JSON.parse(script!.replace(/^<script type="application\/ld\+json">|<\/script>$/g, '')) as { '@graph': Array<Record<string, unknown>> }
    )['@graph'];
    const page = graph.find((n) => n['@id'] === `${SITE}/blog/author/ana/#webpage`)!;
    expect(page['@type']).toEqual(['WebPage', 'CollectionPage', 'ProfilePage']);
    expect(page.mainEntity).toEqual({ '@id': `${SITE}/#author-ana1` });
    expect(graph.find((n) => n['@id'] === `${SITE}/#author-ana1`)).toMatchObject({
      '@type': 'Person',
      name: 'Ana Ruiz',
      url: `${SITE}/blog/author/ana/`
    });
    // The blog's own index is a list, about no one.
    const index = archiveGraphScript(publishedState(s), 'posts', '/blog/')!;
    expect(index).toContain('"CollectionPage"');
    expect(index).not.toContain('ProfilePage');
  });
});

describe('the authors in a team’s cards', () => {
  it('fills a section’s own picture and link from each author’s portrait and website, whatever it calls them', () => {
    const r = applyOperations(blog(), [{ type: 'node.insert', owner: POSTS, parentId: null, componentId: 'team.grid' } as EditOperation]);
    const id = r.results[0].nodeId as string;
    const s = run(r.state, {
      type: 'node.setBinding',
      owner: POSTS,
      nodeId: id,
      field: 'prop',
      prop: 'people',
      binding: { $entry: 'authors' }
    } as EditOperation);
    expect(errors(s)).toEqual([]);
    expect((s.collections.posts.settings.template.nodes[id] as InstanceNode).props.people).toEqual({
      $entry: 'authors',
      fields: { name: 'name', role: 'role', bio: 'bio', portrait: 'avatar', link: 'url' }
    });
    const c = s.collections.posts;
    const people = (materializeTemplate(s, c, c.entries.en_joint, entryNeighbours(s, 'posts', 'en_joint')).nodes[id] as InstanceNode).props
      .people as ListItem[];
    expect(
      people.map((p) => [p.name, p.role, (p.portrait as { assetId: unknown }).assetId, (p.link as { target: string }).target])
    ).toEqual([
      ['Ana Ruiz', 'Head potter', 'img_ana', 'https://ana.example/'],
      ['Sam Lee', '', null, ''],
      ['the Harbour & Trust', '', null, '']
    ]);
  });
});

describe('the authors in structured data, at the edges', () => {
  it('names a credit written out first as the first author, and an author credited twice by hand once', () => {
    let s = run(blog(), {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_guest',
      authors: [{ credit: 'A guest' }, { authorId: 'au_ana1' }]
    } as EditOperation);
    expect(['name', 'role'].map((f) => read(s, 'en_guest', `author.${f}`))).toEqual(['A guest', '']);
    s = structuredClone(s);
    s.collections.posts.entries.en_sam1.authors = [{ authorId: 'au_sam1' }, { authorId: 'au_ana1' }, { authorId: 'au_sam1' }];
    const graph = documentGraph(s, { kind: 'entry', collectionId: 'posts', entryId: 'en_sam1' })!['@graph'];
    expect(graph.find((n) => n['@type'] === 'BlogPosting')!.author).toEqual([
      { '@id': `${SITE}/#author-sam1` },
      { '@id': `${SITE}/#author-ana1` }
    ]);
    expect(graph.filter((n) => n['@type'] === 'Person')).toHaveLength(2);
    // And one row, so a repeat's rows keep keys of their own.
    expect((read(s, 'en_sam1', 'authors') as ListItem[]).map((r) => r.id)).toEqual(['au_sam1', 'au_ana1']);
  });

  it('gives a Person the archive they have in another collection, under a site’s path, when this one has none', () => {
    const s = run(
      blog(),
      { type: 'site.update', baseUrl: `${SITE}/studio` } as EditOperation,
      { type: 'collection.create', collectionId: 'notes', route: '/notes/', authorArchives: false } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'notes',
        entryId: 'en_note',
        title: 'A note',
        slug: 'a-note',
        publishedAt: '2026-11-06',
        draft: false,
        authors: [{ authorId: 'au_sam1' }]
      } as EditOperation
    );
    const graph = documentGraph(s, { kind: 'entry', collectionId: 'notes', entryId: 'en_note' })?.['@graph'] ?? [];
    expect(graph.find((n) => n['@id'] === `${SITE}/studio/#author-sam1`)).toMatchObject({ url: `${SITE}/studio/blog/author/sam/` });
  });

  it('says a FAQ page that is an author’s archive is about the author, without claiming to be their profile', () => {
    const withLayout = run(blog(), { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation);
    const s = run(withLayout, {
      type: 'node.insert',
      owner: { kind: 'archive', id: 'posts' },
      parentId: null,
      componentId: 'faq.list'
    } as EditOperation);
    const graphAt = (route: string) =>
      (
        JSON.parse(
          archiveGraphScript(publishedState(s), 'posts', route)!.replace(/^<script type="application\/ld\+json">|<\/script>$/g, '')
        ) as {
          '@graph': Array<Record<string, unknown>>;
        }
      )['@graph'];
    const page = graphAt('/blog/author/ana/').find((n) => n['@id'] === `${SITE}/blog/author/ana/#webpage`)!;
    expect(page['@type']).toEqual(['WebPage', 'CollectionPage', 'FAQPage']);
    expect(page.about).toEqual({ '@id': `${SITE}/#author-ana1` });
    const questions = page.mainEntity as Array<Record<string, unknown>>;
    expect(questions.length).toBeGreaterThan(0);
    expect(questions.every((q) => q['@type'] === 'Question')).toBe(true);
  });

  it('writes a creator for each credit in a collection’s own feed too, in order', () => {
    const xml = generateCollectionRssFeed(blog(), 'posts')!;
    const item = /<item>((?:(?!<\/item>)[\s\S])*?Post joint[\s\S]*?)<\/item>/.exec(xml)![1];
    expect([...item.matchAll(/<dc:creator>([^<]*)<\/dc:creator>/g)].map((m) => m[1])).toEqual([
      'Ana Ruiz',
      'Sam Lee',
      'the Harbour &amp; Trust'
    ]);
  });
});
