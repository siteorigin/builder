// What a run is told of a conversation its request names with @ (#5174): its lineage, its latest requests since it was
// forked, and what its design changed, value by value, within a bound that a 12K window can afford.
import { describe, expect, it } from 'vitest';
import type { ChatMessage, Conversation } from '@shared/api';
import type { DesignDiff, DesignDiffResult, TokenChange } from '@shared/design-diff';
import { conversationDigests, DIGEST_CHARS, type BranchSource, type ConversationMention } from '@agent/conversation-digest';

const counts = { color: 0, typography: 0, spacing: 0, shape: 0, pages: 0, sections: 0, components: 0 };

function diff(over: Partial<DesignDiff> = {}): DesignDiffResult {
  const d: DesignDiff = {
    tokens: {
      color: [
        { id: 'color.brand', label: 'Brand', group: 'color', before: '#2563eb', after: '#1f1a17' },
        { id: 'color.brand', label: 'Brand', group: 'color', scheme: 'dark', before: '#60a5fa', after: '#f5efe6' }
      ],
      typography: [
        {
          id: 'font.display',
          label: 'Display font',
          group: 'font',
          before: 'Inter, sans-serif',
          after: '"Fraunces", serif',
          family: { before: 'Inter', after: 'Fraunces' }
        },
        {
          id: 'text.h1',
          label: 'Heading 1',
          group: 'text',
          before: 'Inter 700 3rem/1.1',
          after: 'Fraunces 480 4.5rem/1.03',
          family: { before: 'Inter', after: 'Fraunces' }
        }
      ],
      spacing: [],
      shape: []
    },
    pages: [
      {
        id: 'pg_home',
        title: 'Home',
        route: '/',
        change: 'modified',
        sections: [
          {
            id: 'n_hero',
            label: 'Hero',
            change: 'modified',
            index: 0,
            edits: 1,
            components: [
              {
                id: 'n_hero',
                label: 'Hero',
                definitionId: 'hero.split',
                change: 'modified',
                props: [{ name: 'heading', before: 'Solar for all', after: 'Light, editorial' }],
                variants: true
              }
            ]
          },
          {
            id: 'n_grid',
            label: 'Card grid',
            change: 'added',
            index: 2,
            edits: 0,
            components: [
              {
                id: 'n_grid',
                label: 'Card grid',
                definitionId: 'cards.grid',
                change: 'added',
                props: [{ name: 'columns', after: '3' }]
              }
            ]
          },
          { id: 'n_cta', label: 'Call to action', change: 'removed', index: 3, edits: 0, components: [] }
        ]
      }
    ],
    definitions: [],
    counts: { ...counts, color: 2, typography: 2, sections: 3 },
    ...over
  };
  return { ok: true, diff: d, swatches: { colors: [], fonts: ['Fraunces'], counts: d.counts } };
}

const msg = (id: string, role: 'user' | 'assistant', text: string, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, role, text, time: '2026-12-09T10:00:00Z', ...extra }) as ChatMessage;

function branch(id: string, title: string): Conversation {
  return {
    id,
    title,
    createdAt: '2026-12-09T09:00:00Z',
    lineage: {
      rootId: 'c_root',
      parentId: 'c_root',
      parentTitle: 'Site refresh',
      throughMessageId: 'm_2',
      turnNumber: 1,
      ancestorIds: ['c_root']
    },
    messages: [
      // The parent's, copied in when it was forked: never this branch's intent.
      msg('m_1', 'user', 'Refresh the whole site'),
      msg('m_2', 'assistant', 'Refreshed.', { result: { status: 'completed', summary: 'Refreshed the site.' } as never }),
      msg('m_3', 'user', 'Make the typography dark and editorial'),
      msg('m_4', 'assistant', '', {
        result: { status: 'completed', summary: 'Set Fraunces for headings on a near-black brand.' } as never
      }),
      msg('m_5', 'user', 'Swap the call to action for a card grid'),
      msg('m_6', 'assistant', '', { result: { status: 'completed', summary: 'Added a three-column card grid.' } as never })
    ]
  };
}

const mention = (conversationId: string, label = 'Editorial Dark'): ConversationMention => ({
  kind: 'conversation',
  conversationId,
  label
});

describe('a conversation named with @ (#5174)', () => {
  it('tells its lineage, its own latest requests and concrete design changes', () => {
    const sources = new Map<string, BranchSource>([['c_dark', { conversation: branch('c_dark', 'Editorial Dark'), diff: diff() }]]);
    const d = conversationDigests([mention('c_dark')], sources, { detail: 'full', currentId: 'c_open' }).get('c_dark')!;
    expect(d).toMatchObject({
      kind: 'conversation',
      conversationId: 'c_dark',
      title: 'Editorial Dark',
      lineage: { forkedFrom: { conversationId: 'c_root', title: 'Site refresh' }, atTurn: 1, rootId: 'c_root' },
      // After the fork only, oldest first, each with what it came to.
      recent: [
        {
          request: 'Make the typography dark and editorial',
          outcome: 'Set Fraunces for headings on a near-black brand.',
          status: 'completed'
        },
        { request: 'Swap the call to action for a card grid', outcome: 'Added a three-column card grid.', status: 'completed' }
      ]
    });
    const design = d.design as Record<string, any>;
    // Fonts first, then colours, each by ID with both sides' values, the dark palette marked.
    expect(design.tokens).toEqual([
      { id: 'font.display', label: 'Display font', before: 'Inter, sans-serif', after: '"Fraunces", serif' },
      { id: 'color.brand', label: 'Brand', before: '#2563eb', after: '#1f1a17' },
      { id: 'color.brand', label: 'Brand', scheme: 'dark', before: '#60a5fa', after: '#f5efe6' },
      { id: 'text.h1', label: 'Heading 1', before: 'Inter 700 3rem/1.1', after: 'Fraunces 480 4.5rem/1.03' }
    ]);
    // The pairing it moved to, each family change once.
    expect(design.fonts).toEqual([{ role: 'Display font', tokenId: 'font.display', before: 'Inter', after: 'Fraunces' }]);
    // A section that is one placed component is told as it, its ID once.
    expect(design.sections).toEqual([
      {
        pageId: 'pg_home',
        route: '/',
        id: 'n_hero',
        label: 'Hero',
        change: 'modified',
        index: 0,
        definitionId: 'hero.split',
        props: [{ name: 'heading', before: 'Solar for all', after: 'Light, editorial' }],
        variants: true,
        otherEdits: 1
      },
      {
        pageId: 'pg_home',
        route: '/',
        id: 'n_grid',
        label: 'Card grid',
        change: 'added',
        index: 2,
        definitionId: 'cards.grid',
        props: [{ name: 'columns', before: null, after: '3' }]
      },
      { pageId: 'pg_home', route: '/', id: 'n_cta', label: 'Call to action', change: 'removed', index: 3 }
    ]);
    // Only the kinds it changed.
    expect(design.counts).toEqual({ color: 2, typography: 2, sections: 3 });
    expect(design).not.toHaveProperty('omitted');
  });

  it('is the same every time for the same branch', () => {
    const sources = new Map<string, BranchSource>([['c_dark', { conversation: branch('c_dark', 'Editorial Dark'), diff: diff() }]]);
    const a = conversationDigests([mention('c_dark')], sources, { detail: 'full' });
    const b = conversationDigests([mention('c_dark')], new Map(sources), { detail: 'full' });
    expect(a.get('c_dark')).toMatchObject({ title: 'Editorial Dark', design: { compared: true } });
    expect(JSON.stringify([...a])).toBe(JSON.stringify([...b]));
  });

  it('says a deleted conversation is removed, names the open one, and says why a design could not be compared', () => {
    const root = { ...branch('c_root', 'Site refresh'), lineage: undefined };
    const sources = new Map<string, BranchSource>([
      ['c_gone', { conversation: null, diff: null }],
      ['c_root', { conversation: root, diff: null }],
      ['c_pruned', { conversation: branch('c_pruned', 'Pruned'), diff: { ok: false, unavailable: 'state-missing' } }]
    ]);
    const out = conversationDigests(
      [mention('c_gone', 'Warm Grid'), mention('c_open', 'This one'), mention('c_root', 'Site refresh'), mention('c_pruned', 'Pruned')],
      sources,
      { detail: 'full', currentId: 'c_open' }
    );
    expect(out.get('c_gone')).toEqual({ kind: 'conversation', conversationId: 'c_gone', name: 'Warm Grid', removed: true });
    expect(out.get('c_open')).toMatchObject({ conversationId: 'c_open', current: true });
    expect(out.get('c_root')).toMatchObject({
      lineage: expect.stringMatching(/not forked/),
      design: { compared: false, why: expect.stringMatching(/never forked/) },
      // Never forked: every request it holds is its own.
      recent: [{ request: 'Make the typography dark and editorial' }, { request: 'Swap the call to action for a card grid' }]
    });
    expect(out.get('c_pruned')).toMatchObject({ design: { compared: false, why: expect.stringMatching(/no longer in History/) } });
  });

  it('keeps several branches within the bound, each with fewer rows, and in short keeps the values without the prose', () => {
    const many: TokenChange[] = Array.from({ length: 30 }, (_, i) => ({
      id: `color.c${i}`,
      label: `Colour ${i} with a long descriptive label`,
      group: 'color',
      before: `#${String(i).padStart(6, '0')}`,
      after: `#${String(i + 100).padStart(6, '0')}`
    }));
    const big = diff({
      tokens: {
        color: many,
        typography: (diff() as Extract<DesignDiffResult, { ok: true }>).diff.tokens.typography,
        spacing: [],
        shape: []
      }
    });
    const ids = ['c_a', 'c_b', 'c_c', 'c_d', 'c_e', 'c_f'];
    const sources = new Map<string, BranchSource>(ids.map((id) => [id, { conversation: branch(id, `Branch ${id}`), diff: big }]));
    const mentions = ids.map((id) => mention(id, `Branch ${id}`));

    const full = conversationDigests(mentions, sources, { detail: 'full' });
    expect(JSON.stringify([...full.values()]).length).toBeLessThanOrEqual(DIGEST_CHARS.full);
    // Every branch is there, at the same detail, with how much was left out.
    for (const id of ids) {
      const design = full.get(id)!.design as Record<string, any>;
      expect(design.tokens.length).toBeGreaterThan(0);
      expect(design.omitted.tokens).toBeGreaterThan(0);
      expect(design.fonts).toEqual([expect.objectContaining({ before: 'Inter', after: 'Fraunces' })]);
    }

    const compact = conversationDigests(mentions, sources, { detail: 'compact' });
    const text = JSON.stringify([...compact.values()]);
    expect(text.length).toBeLessThanOrEqual(DIGEST_CHARS.compact);
    expect(text.length).toBeLessThan(JSON.stringify([...full.values()]).length);
    const one = compact.get('c_a')!;
    expect(one).not.toHaveProperty('recent');
    // The core structural changes stay: the fonts it moved to, and what changed in the design, counted.
    expect((one.design as Record<string, any>).fonts[0]).toMatchObject({ tokenId: 'font.display', before: 'Inter', after: 'Fraunces' });
    expect((one.design as Record<string, any>).counts).toMatchObject({ color: 2, typography: 2, sections: 3 });

    // One branch in short keeps concrete token values, without their labels.
    const single = conversationDigests([mentions[0]], sources, { detail: 'compact' }).get('c_a')!.design as Record<string, any>;
    expect(single.tokens[0]).toEqual({ id: 'font.display', before: 'Inter, sans-serif', after: '"Fraunces", serif' });
    expect(single.sections[0]).toMatchObject({ id: 'n_hero', change: 'modified', props: [{ name: 'heading' }] });
    expect(single.sections[0]).not.toHaveProperty('label');
  });

  it('tells a fork’s own requests only, the whole font pairing, and the variant and props a placement was set to', () => {
    const c = branch('c_one', 'One');
    // The parent's two requests, then one of its own.
    c.lineage = { ...c.lineage!, throughMessageId: 'm_4', turnNumber: 2 };
    const pairing = diff({
      fontFamilies: [
        { id: 'font.display', label: 'Display font', before: 'Inter', after: 'Fraunces' },
        { id: 'font.body', label: 'Body font', before: 'Inter', after: 'Inter' }
      ]
    });
    const d = (pairing as Extract<DesignDiffResult, { ok: true }>).diff;
    d.pages[0].sections[1].components[0].variantChoices = [{ name: 'layout', after: '"grid"' }];
    d.pages[0].sections[0].components[0].variantChoices = [{ name: 'tone', before: '"light"', after: '"dark"' }];
    const out = conversationDigests([mention('c_one')], new Map([['c_one', { conversation: c, diff: pairing }]]), { detail: 'full' });
    const one = out.get('c_one')!;
    expect(one.recent).toEqual([expect.objectContaining({ request: 'Swap the call to action for a card grid' })]);
    const design = one.design as Record<string, any>;
    expect(design.fonts).toEqual([
      { role: 'Display font', tokenId: 'font.display', before: 'Inter', after: 'Fraunces' },
      { role: 'Body font', tokenId: 'font.body', before: 'Inter', after: 'Inter', unchanged: true }
    ]);
    expect(design.sections[0].variants).toEqual([{ axis: 'tone', before: '"light"', after: '"dark"' }]);
    expect(design.sections[1]).toMatchObject({
      definitionId: 'cards.grid',
      props: [{ name: 'columns', after: '3' }],
      variants: [{ axis: 'layout', before: null, after: '"grid"' }]
    });
  });

  it('keeps concrete values for some branches rather than none, and never passes the bound however many are named', () => {
    const one = (i: number): DesignDiffResult =>
      diff({
        tokens: {
          color: [{ id: `color.c${i}`, label: 'Brand', group: 'color', before: '#000000', after: '#ffffff' }],
          typography: [],
          spacing: [],
          shape: []
        },
        pages: [],
        counts: { ...counts, color: 1 }
      });
    const long = (i: number) => `${'A long branch title that names its direction in full '.slice(0, 70)} ${i}`;
    const at = (n: number) => {
      const ids = Array.from({ length: n }, (_, i) => `c_b${i}`);
      const sources = new Map<string, BranchSource>(
        ids.map((id, i) => {
          const c = branch(id, long(i));
          c.lineage = { ...c.lineage!, parentTitle: long(99) };
          return [id, { conversation: c, diff: one(i) }];
        })
      );
      return { ids, sources, mentions: ids.map((id, i) => mention(id, long(i))) };
    };
    // Six in short: the bound holds every one, and some keep their values.
    const six = at(6);
    const compact = conversationDigests(six.mentions, six.sources, { detail: 'compact' });
    expect(JSON.stringify([...compact.values()]).length).toBeLessThanOrEqual(DIGEST_CHARS.compact);
    const valued = [...compact.values()].filter((d) => (d.design as Record<string, any>)?.tokens?.length);
    expect(valued.length).toBeGreaterThan(0);
    // The first named keep theirs longest.
    expect((compact.get('c_b0')!.design as Record<string, any>).tokens).toEqual([{ id: 'color.c0', before: '#000000', after: '#ffffff' }]);
    // Twenty, in full and in short: within the bound, the last named by name alone.
    const twenty = at(20);
    for (const detail of ['full', 'compact'] as const) {
      const out = conversationDigests(twenty.mentions, twenty.sources, { detail });
      expect(JSON.stringify([...out.values()]).length, detail).toBeLessThanOrEqual(DIGEST_CHARS[detail]);
      expect(out.size).toBe(20);
      expect(out.get('c_b19')).toMatchObject({ conversationId: 'c_b19', omitted: expect.anything() });
      expect(out.get('c_b0')).not.toHaveProperty('omitted');
    }
    // One a message sent into the run points to is never left out, however many are named.
    const kept = conversationDigests(twenty.mentions, twenty.sources, { detail: 'compact', keep: new Set(['c_b19']) });
    expect(kept.get('c_b19')).not.toHaveProperty('omitted');
    expect(kept.get('c_b19')).toHaveProperty('design');
  });

  it('keeps a text style moved to another font beside fonts that stayed as they were', () => {
    const moved = diff({
      tokens: {
        color: [],
        typography: [
          {
            id: 'text.h1',
            label: 'Heading 1',
            group: 'text',
            before: 'Fraunces 600 2rem',
            after: 'Inter 600 2rem',
            family: { before: 'Fraunces', after: 'Inter' }
          }
        ],
        spacing: [],
        shape: []
      },
      fontFamilies: [
        { id: 'font.display', label: 'Display font', before: 'Fraunces', after: 'Fraunces' },
        { id: 'font.body', label: 'Body font', before: 'Inter', after: 'Inter' }
      ],
      pages: [],
      counts: { ...counts, typography: 1 }
    });
    for (const detail of ['full', 'compact'] as const) {
      const out = conversationDigests([mention('c_one')], new Map([['c_one', { conversation: branch('c_one', 'One'), diff: moved }]]), {
        detail
      });
      const fonts = (out.get('c_one')!.design as Record<string, any>).fonts;
      expect(fonts[0], detail).toMatchObject({ tokenId: 'text.h1', before: 'Fraunces', after: 'Inter' });
      // Then the fonts it kept beside it.
      expect(fonts[1], detail).toMatchObject({ tokenId: 'font.display', unchanged: true });
    }
  });

  it('says a fork’s design could not be compared when its base has gone, never that it was not forked', () => {
    const out = conversationDigests([mention('c_old')], new Map([['c_old', { conversation: branch('c_old', 'Old'), diff: null }]]), {
      detail: 'full'
    });
    expect(out.get('c_old')!.design).toEqual({ compared: false, why: expect.stringMatching(/not available/) });
  });
});
