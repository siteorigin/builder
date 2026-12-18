/**
 * Live writing (#5505): which elements of a collection's layout the post is written in on its page, when Live is
 * offered, what of the text the page hands back whole, and how the page's copy of the text reads back as the post
 * stores it.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { Collection, GraphNode, ProjectState, RichText } from '@shared/types';
import { entryRoute } from '@shared/collections';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import {
  layoutCtx,
  liveBodyFromCopy,
  LIVE_LIST_DEPTH,
  liveBodyProblem,
  liveComparable,
  liveAddressesMoved,
  liveExcerptProblem,
  liveDetailNodes,
  liveFieldAt,
  liveFieldNodes,
  liveHiddenFields,
  liveUnavailable
} from '../../src/renderer/src/lib/post-live';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

function blog(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2027-03-02',
      draft: false
    },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_winter', title: 'Winter hours', publishedAt: '2026-11-14' }
  );
}

/** The collection with its layout's nodes replaced by `nodes` (all at the top of its tree). */
function withLayout(c: Collection, nodes: Record<string, GraphNode>): Collection {
  return {
    ...c,
    settings: { ...c.settings, template: { rootIds: Object.keys(nodes), nodes } }
  };
}

const text = (id: string, bound: Record<string, unknown>, rich = false) =>
  ({ id, kind: 'text', tag: rich ? 'div' : 'p', text: bound, ...(rich ? { rich: true } : {}) }) as unknown as GraphNode;

describe('the fields Live writes in a layout', () => {
  it('are the layout’s own elements showing the title, excerpt, text and featured image', () => {
    const c = blog().collections.posts;
    const fields = [...liveFieldNodes(c).values()].sort();
    // The blog's own layout (the theme's article layout) shows all four.
    expect(fields).toEqual(['body', 'excerpt', 'featuredImage', 'title']);
  });

  it('leaves out a field shown as another kind of text, one field of a list, and anything else the entry has', () => {
    const c = withLayout(blog().collections.posts, {
      title: text('title', { $entry: 'title' }),
      richTitle: text('richTitle', { $entry: 'title' }, true),
      plainBody: text('plainBody', { $entry: 'body' }),
      body: text('body', { $entry: 'body' }, true),
      tags: text('tags', { $entry: 'tags.links' }),
      author: text('author', { $entry: 'author' }),
      field: text('field', { $entry: 'excerpt', fields: { a: 'b' } }),
      image: { id: 'image', kind: 'image', image: { $entry: 'featuredImage' } } as unknown as GraphNode,
      literal: text('literal', 'Hello' as never)
    });
    expect([...liveFieldNodes(c)].sort()).toEqual([
      ['body', 'body'],
      ['image', 'featuredImage'],
      ['title', 'title']
    ]);
  });

  it('is found from the innermost element a press names that is the layout’s own, never a list row or a placement', () => {
    const c = blog().collections.posts;
    const ids = [...liveFieldNodes(c)];
    const [titleId] = ids.find(([, f]) => f === 'title')!;
    const [bodyId] = ids.find(([, f]) => f === 'body')!;
    const ctx = layoutCtx('posts');
    // A press on a word of the text: the word's own element first, then the text, then the page around it.
    expect(
      liveFieldAt(c, [
        { ctx: 'component:x', node: 'n1', items: '' },
        { ctx, node: bodyId, items: '' },
        { ctx, node: 'root', items: '' }
      ])
    ).toEqual({ field: 'body', desc: { ctx, node: bodyId, items: '' } });
    expect(liveFieldAt(c, [{ ctx, node: titleId, items: '' }])?.field).toBe('title');
    // The same element in a list's row is that row's entry, and through a placement it is the placement's.
    expect(liveFieldAt(c, [{ ctx, node: titleId, items: 'en_winter' }])).toBeNull();
    expect(liveFieldAt(c, [{ ctx: `${ctx}|placement`, node: titleId, items: '' }])).toBeNull();
    expect(liveFieldAt(c, [{ ctx, node: titleId, items: '', bind: 'x' }])).toBeNull();
    // The site's header, another collection's layout, and a chain that is not one.
    expect(liveFieldAt(c, [{ ctx: 'shell:header', node: titleId, items: '' }])).toBeNull();
    expect(liveFieldAt(c, [{ ctx: layoutCtx('other'), node: titleId, items: '' }])).toBeNull();
    expect(liveFieldAt(c, [null, 'x', 3])).toBeNull();
  });
});

describe('the entry’s other fields a layout shows (#6932)', () => {
  /** The blog with fields of its own, a layout showing them, and the fields Live writes beside them. */
  function service(): Collection {
    const c = blog().collections.posts;
    const own = withLayout(c, {
      title: text('title', { $entry: 'title' }),
      scope: text('scope', { $entry: 'field.scope' }),
      story: text('story', { $entry: 'field.story' }, true),
      photo: { id: 'photo', kind: 'image', image: { $entry: 'field.photo' } } as unknown as GraphNode,
      crew: text('crew', { $entry: 'field.crew.links' }, true),
      cta: { id: 'cta', kind: 'link', label: { $entry: 'field.scope' } } as unknown as GraphNode,
      gone: text('gone', { $entry: 'field.removed' }),
      rows: text('rows', { $entry: 'field.scope', fields: { a: 'b' } }),
      author: text('author', { $entry: 'author' }),
      literal: text('literal', 'Scope' as never)
    });
    return {
      ...own,
      settings: {
        ...own.settings,
        fields: {
          scope: { type: 'string', label: 'Scope' },
          story: { type: 'richtext', label: 'Story' },
          photo: { type: 'image', label: 'Photo' },
          crew: { type: 'reference', label: 'Crew', collection: 'posts', multiple: true }
        } as never
      }
    };
  }

  it('are the layout’s own texts and pictures bound whole to a field the collection declares', () => {
    expect([...liveDetailNodes(service())].sort()).toEqual([
      ['crew', 'crew'],
      ['cta', 'scope'],
      ['photo', 'photo'],
      ['scope', 'scope'],
      ['story', 'story']
    ]);
    // Never one Live writes in place.
    expect(liveFieldNodes(service()).get('title')).toBe('title');
    expect(liveDetailNodes(service()).has('title')).toBe(false);
  });

  it('is found from the innermost element a press names that is the layout’s own, never a list row or a placement', () => {
    const c = service();
    const ctx = layoutCtx('posts');
    const at = (...chain: unknown[]) => liveFieldAt(c, chain)?.detail ?? null;
    expect(at({ ctx: 'component:x', node: 'n1', items: '' }, { ctx, node: 'story', items: '' }, { ctx, node: 'root', items: '' })).toBe(
      'story'
    );
    expect(liveFieldAt(c, [{ ctx, node: 'photo', items: '' }])).toEqual({ detail: 'photo' });
    // The innermost of the two wins, whichever kind it is.
    expect(at({ ctx, node: 'scope', items: '' }, { ctx, node: 'title', items: '' })).toBe('scope');
    expect(
      liveFieldAt(c, [
        { ctx, node: 'title', items: '' },
        { ctx, node: 'scope', items: '' }
      ])?.field
    ).toBe('title');
    expect(at({ ctx, node: 'scope', items: 'en_winter' })).toBeNull();
    expect(at({ ctx: `${ctx}|placement`, node: 'scope', items: '' })).toBeNull();
    expect(at({ ctx, node: 'scope', items: '', part: 'x' })).toBeNull();
    expect(liveFieldAt(c, [{ ctx, node: 'scope', items: '', bind: 'x' }])).toBeNull();
    expect(liveFieldAt(c, [{ ctx, node: 'scope', items: 'en_winter' }])).toBeNull();
    expect(at({ ctx, node: 'cta', items: '' })).toBe('scope');
    expect(at({ ctx, node: 'scope', items: '', slot: 'x' })).toBeNull();
    expect(at({ ctx: layoutCtx('other'), node: 'scope', items: '' })).toBeNull();
    expect(at({ ctx, node: 'gone', items: '' }, { ctx, node: 'rows', items: '' })).toBeNull();
  });
});

describe('when Live is offered', () => {
  it('needs a page of its own, an address, and a layout showing a field Live writes', () => {
    const s = blog();
    const c = s.collections.posts;
    const e = c.entries.en_spring;
    expect(liveUnavailable(c, e)).toBeNull();
    expect(liveUnavailable({ ...c, settings: { ...c.settings, pages: { detail: false, archive: false } } } as Collection, e)).toMatch(
      /no page of their own/
    );
    expect(liveUnavailable(withLayout(c, { author: text('author', { $entry: 'author' }) }), e)).toMatch(/none of the fields/);
  });

  it('says which fields the page leaves off while they are empty', () => {
    const c = blog().collections.posts;
    const e = c.entries.en_spring;
    expect(liveHiddenFields(c, { ...e, excerpt: undefined, featuredImage: undefined, body: [] })).toEqual([
      'excerpt',
      'body',
      'featuredImage'
    ]);
    expect(
      liveHiddenFields(c, { ...e, excerpt: 'A line.', featuredImage: 'as_1', body: [{ type: 'p', spans: [{ text: 'Hi' }] }] })
    ).toEqual([]);
    // A field the layout has no place for is never said to be missing from it.
    const titleOnly = withLayout(c, { title: text('title', { $entry: 'title' }) });
    expect(liveHiddenFields(titleOnly, { ...e, excerpt: undefined, body: [] })).toEqual([]);
  });
});

describe('what of the text the page hands back whole', () => {
  it('is words, marks, links, headings, quotes, lists, rules and tables, never pictures or blocks of code', () => {
    const fine: RichText = [
      { type: 'h2', spans: [{ text: 'Part one' }] },
      { type: 'p', spans: [{ text: 'Bold', strong: true }, { text: ' and ' }, { text: 'code', code: true }] },
      { type: 'ul', items: [[{ text: 'One' }], [{ text: 'Two' }]] },
      { type: 'hr' },
      { type: 'table', rows: [[[{ text: 'A' }], [{ text: 'B' }]]] }
    ];
    expect(liveBodyProblem(fine)).toBeNull();
    expect(liveBodyProblem([...fine, { type: 'image', assetId: 'as_1', alt: '' }])).toBe('it has pictures');
    expect(liveBodyProblem([{ type: 'pre', spans: [{ text: 'x' }], lang: 'bash' }])).toBe('it has blocks of code');
    expect(liveBodyProblem([{ type: 'pre', spans: [{ text: 'x' }] }])).toBe('it has blocks of code');
    // A list inside lists as deep as the page hands back, and one past it.
    const nested = (depth: number): RichText => [
      { type: 'ul', items: [[{ text: 'Top' }]] },
      ...Array.from({ length: depth }, (_, i) => ({
        type: 'ul' as const,
        items: [[{ text: `Level ${i + 1}`, strong: true, em: true }]],
        depth: i + 1
      }))
    ];
    expect(LIVE_LIST_DEPTH).toBe(3);
    expect(liveBodyProblem(nested(3))).toBeNull();
    expect(liveBodyProblem(nested(4))).toBe('it has lists nested too deeply');
    expect(liveBodyProblem([{ type: 'p', spans: [{ text: 'x'.repeat(60_000) }] }])).toBe('it is too long');
  });

  it('compares text as the page hands it back, whatever spelling it was saved with', () => {
    const page: RichText = [
      { type: 'p', spans: [{ text: '10 kg' }, { text: 'Call', link: { type: 'tel', target: '+14155550123' } }] },
      { type: 'p', spans: [{ text: 'London', link: { type: 'tel', target: '+442071234567' } }] },
      { type: 'ul', items: [[{ text: 'A' }]] }
    ];
    const saved: RichText = [
      { type: 'p', spans: [{ text: '10\u00a0kg' }, { text: 'Call', link: { type: 'tel', target: '+1 (415) 555-0123' } }] },
      { type: 'p', spans: [{ text: 'London', link: { type: 'tel', target: '+44 (0)20 7123 4567' } }] },
      { type: 'ul', items: [[{ text: 'A' }], []] }
    ];
    expect(liveComparable(saved)).toBe(liveComparable(page));
    // Other words, another link, other marks, another kind of block or a link the page leaves off are not the same text.
    const p = (span: RichText[number] extends infer B ? (B extends { spans: (infer S)[] } ? S : never) : never): RichText => [
      { type: 'p', spans: [span] }
    ];
    expect(liveComparable(p({ text: '10 kg', strong: true }))).not.toBe(liveComparable(p({ text: '10 kg' })));
    expect(liveComparable([{ type: 'h2', spans: [{ text: 'A' }] }])).not.toBe(liveComparable(p({ text: 'A' })));
    expect(liveComparable(p({ text: 'A', link: { type: 'url', target: 'https://a.test' } }))).not.toBe(
      liveComparable(p({ text: 'A', link: { type: 'url', target: 'https://b.test' } }))
    );
    expect(liveComparable(p({ text: 'Blog', link: { type: 'collection', target: 'posts' } }))).not.toBe(
      liveComparable(p({ text: 'Blog' }))
    );
    expect(liveComparable(p({ text: 'Blog', link: { type: 'collection', target: 'posts' } }))).not.toBe(
      liveComparable(p({ text: 'Blog', link: { type: 'collection', target: 'news' } }))
    );
  });

  it('keeps an excerpt to one line', () => {
    expect(liveExcerptProblem(undefined)).toBeNull();
    expect(liveExcerptProblem('One line, ends with a newline.\n')).toBeNull();
    expect(liveExcerptProblem('\nOne line, starts with a newline.')).toBeNull();
    expect(liveExcerptProblem('Two\nlines')).toBe('it has more than one line');
  });
});

describe('the text the page hands back', () => {
  it('reads as the post stores it: an article’s sections, lists and links to its entries by address', () => {
    const s = blog();
    const c = s.collections.posts;
    const winter = entryRoute(c, c.entries.en_winter)!;
    const body = liveBodyFromCopy(
      [
        { tag: 'h2', children: ['Opening times'] },
        { tag: 'p', children: ['See ', { tag: 'a', href: winter, children: ['winter hours'] }, ' for more.'] },
        {
          tag: 'ul',
          children: [
            { tag: 'li', children: ['Tea'] },
            { tag: 'li', children: [{ tag: 'strong', children: ['Cake'] }] }
          ]
        }
      ],
      s,
      []
    );
    expect(body).toEqual([
      { type: 'h2', spans: [{ text: 'Opening times' }] },
      {
        type: 'p',
        spans: [{ text: 'See ' }, { text: 'winter hours', link: { type: 'entry', target: 'en_winter' } }, { text: ' for more.' }]
      },
      { type: 'ul', items: [[{ text: 'Tea' }], [{ text: 'Cake', strong: true }]] }
    ]);
  });

  it('reads links as the page showed their addresses as the edit began, and an address it had not as it goes now', () => {
    const began = blog();
    const c = began.collections.posts;
    const old = entryRoute(c, c.entries.en_winter)!;
    // Winter hours moves, Spring open studio takes its old address, and a new post has an address of its own.
    const now = run(
      began,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', slug: 'winter-opening' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', slug: c.entries.en_winter.slug },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_summer', title: 'Summer hours', publishedAt: '2027-06-01' }
    );
    expect(entryRoute(now.collections.posts, now.collections.posts.entries.en_spring)).toBe(old);
    const summer = entryRoute(now.collections.posts, now.collections.posts.entries.en_summer)!;
    const copy = [
      { tag: 'p', children: [{ tag: 'a', href: old, children: ['Then'] }, ' and ', { tag: 'a', href: summer, children: ['new'] }] }
    ];
    expect(liveBodyFromCopy(copy, now, [], began)).toEqual([
      {
        type: 'p',
        spans: [
          { text: 'Then', link: { type: 'entry', target: 'en_winter' } },
          { text: ' and ' },
          { text: 'new', link: { type: 'entry', target: 'en_summer' } }
        ]
      }
    ]);
    // Read with the project as it is alone, the old address goes to Spring.
    expect(liveBodyFromCopy(copy, now, [])).not.toEqual(liveBodyFromCopy(copy, now, [], began));
  });

  it('reads an address first given a page during the edit as the latest project with every address unmoved had it', () => {
    const began = blog();
    const summerAt = run(began, {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_summer',
      title: 'Summer hours',
      publishedAt: '2027-06-01'
    });
    const summer = entryRoute(summerAt.collections.posts, summerAt.collections.posts.entries.en_summer)!;
    // Summer moves on, and a new post takes the address it had.
    const now = run(
      summerAt,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_summer', slug: 'summer-opening' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_autumn', title: 'Autumn hours', publishedAt: '2027-09-01' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_autumn', slug: summerAt.collections.posts.entries.en_summer.slug }
    );
    expect(entryRoute(now.collections.posts, now.collections.posts.entries.en_autumn)).toBe(summer);
    expect(liveAddressesMoved(began, now)).toBe(false);
    expect(liveAddressesMoved(summerAt, now)).toBe(true);
    const copy = [{ tag: 'p', children: [{ tag: 'a', href: summer, children: ['Summer'] }] }];
    expect(liveBodyFromCopy(copy, now, [], began, summerAt)).toEqual([
      { type: 'p', spans: [{ text: 'Summer', link: { type: 'entry', target: 'en_summer' } }] }
    ]);
  });

  it('says when an address a page showed goes elsewhere, and not for a new one', () => {
    const began = blog();
    const c = began.collections.posts;
    expect(liveAddressesMoved(began, began)).toBe(false);
    // A new post adds an address; a title typed changes none once an export delivered it.
    expect(
      liveAddressesMoved(
        began,
        run(began, { type: 'entry.create', collectionId: 'posts', entryId: 'en_summer', title: 'Summer hours', publishedAt: '2027-06-01' })
      )
    ).toBe(false);
    const delivered: ProjectState = { ...began, published: { pages: {}, entries: { [entryRoute(c, c.entries.en_winter)!]: 'en_winter' } } };
    expect(
      liveAddressesMoved(delivered, run(delivered, { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', title: 'Winter' }))
    ).toBe(false);
    // Before any export, the address follows the title (#6936).
    expect(
      liveAddressesMoved(began, run(began, { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', title: 'Winter' }))
    ).toBe(true);
    // Moved, removed, or another taking its address.
    expect(
      liveAddressesMoved(began, run(began, { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', slug: 'moved' }))
    ).toBe(true);
    expect(liveAddressesMoved(began, run(began, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_winter' }))).toBe(true);
    const moved = run(
      began,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', slug: 'moved' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', slug: c.entries.en_winter.slug }
    );
    expect(liveAddressesMoved(began, moved)).toBe(true);
  });

  it('keeps a link shown as words alone as the edit began, though its destination has a page since', () => {
    const began = run(
      blog(),
      { type: 'collection.create', collectionId: 'team' },
      { type: 'entry.create', collectionId: 'team', entryId: 'en_ana', title: 'Ana' }
    );
    began.collections.team.settings.pages = { detail: false, archive: false };
    const now = structuredClone(began);
    now.collections.team.settings.pages = { detail: true, archive: false };
    const ana = { type: 'entry', target: 'en_ana' } as const;
    const before: RichText = [{ type: 'p', spans: [{ text: 'Meet ' }, { text: 'Ana', link: ana }] }];
    const copy = [{ tag: 'p', children: ['Meet Ana today.'] }];
    expect(liveBodyFromCopy(copy, now, before, began)).toEqual([
      { type: 'p', spans: [{ text: 'Meet ' }, { text: 'Ana', link: ana }, { text: ' today.' }] }
    ]);
  });

  it('keeps a link the page shows as words alone on those words, and refuses a copy that is not one', () => {
    const s = run(
      blog(),
      { type: 'collection.create', collectionId: 'team' },
      { type: 'entry.create', collectionId: 'team', entryId: 'en_ana', title: 'Ana' }
    );
    // Team members have no page of their own: a link to one shows on the page as its words alone.
    s.collections.team.settings.pages = { detail: false, archive: false };
    const before: RichText = [{ type: 'p', spans: [{ text: 'Meet ' }, { text: 'Ana', link: { type: 'entry', target: 'en_ana' } }] }];
    expect(liveBodyFromCopy([{ tag: 'p', children: ['Meet Ana today.'] }], s, before)).toEqual([
      { type: 'p', spans: [{ text: 'Meet ' }, { text: 'Ana', link: { type: 'entry', target: 'en_ana' } }, { text: ' today.' }] }
    ]);
    expect(liveBodyFromCopy('not a copy', s, [])).toBeNull();
  });
});
