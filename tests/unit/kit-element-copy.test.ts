// A site kit's own words written as elements rather than a section's properties (#6939): plain text, a heading, rich
// text and a button, on a page, in the shared footer, and in a collection's entry layout. Sample content names each
// while the site still shows it, as it names the kit's other copy.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GraphNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import type { ThemeContent } from '@catalogue/content';
import { collectionLayout, kitPage, pageLink, siteKit } from '@catalogue/content-dsl';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState, type Diagnostic } from '@pipeline/validate';
import { isStarterTagline, keptSampleKey, samplePlace, withoutKeptSamples } from '@pipeline/sample-content';
import { allTrees } from '@engine/tree';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';
import { restorePacks } from './fixtures/packs';

const CONTENT: Partial<ThemeContent> = {
  collectionLayouts: [
    collectionLayout({ id: 'service-page', name: 'Service', description: 'One service.', target: 'entry' }, (b) => [
      b.el('svc', 'article', {}, [
        b.text('svc-title', 'h1', { $entry: 'title' }),
        b.text('svc-eyebrow', 'h2', 'Yours to keep'),
        b.text('svc-lead', 'p', 'Argue with us about yours.'),
        b.link('svc-cta', pageLink('contact'), 'Start a project', 'primary'),
        // A button of the kit's words to wherever the entry leads: the website shows it where the entry has a next one.
        b.link('svc-next', { $entry: 'nextEntry' }, 'The next service', 'secondary'),
        // Shown only for an entry with an excerpt, which none of them has.
        b.text('svc-summary', 'p', 'Read the short version first.', { when: { $entry: 'excerpt' } })
      ])
    ]),
    // The index: a heading over the entries, and in each entry's card its title and a button of the kit's words.
    collectionLayout({ id: 'service-index', name: 'Services', description: 'Every service.', target: 'archive' }, (b) => {
      const card = b.el('card', 'div', {}, [
        b.link('card-title', { $item: 'entryLink' }, { $item: 'title' }, 'plain'),
        b.text('card-note', 'p', 'Each one priced in advance.'),
        b.link('card-more', { $item: 'entryLink' }, 'See what you keep', 'secondary')
      ]);
      (b.nodes as Record<string, GraphNode>).loop = { id: 'loop', kind: 'repeat', list: { $archive: true }, children: [card] } as GraphNode;
      return [b.el('index', 'section', {}, [b.text('index-heading', 'h1', 'What each service gives a bakery.'), 'loop'])];
    })
  ],
  siteKits: [
    siteKit(
      {
        id: 'signal',
        name: 'Signal',
        description: 'A studio with services.',
        siteTypes: ['business'],
        siteDescription: '{siteName} makes marks.',
        pages: [
          kitPage({ key: 'home', title: 'Home', route: '/' }, (b) => [
            b.el('intro', 'section', {}, [
              b.text('intro-heading', 'h2', 'Each mark, beside something it was put on.'),
              b.text('intro-note', 'p', 'The clients are fictional.'),
              b.rich('intro-body', ['One bakery, Kettle & Fold, and what each service gives it.']),
              b.text('intro-name', 'p', 'Made by {siteName}.'),
              b.link('intro-more', pageLink('contact'), 'Read the whole story', 'plain')
            ])
          ]),
          kitPage({ key: 'contact', title: 'Contact', route: '/contact/' }, (b) => [b.place('intro.page', { heading: 'Contact' })])
        ],
        collections: [
          {
            key: 'services',
            settings: { name: 'Services', route: '/services/', kind: 'editorial' },
            entryLayout: 'service-page',
            archiveLayout: 'service-index',
            entries: [
              { title: 'Identity', draft: false },
              { title: 'Signage', draft: false },
              // A title that says the kit's words: the entry's, wherever a layout shows it.
              { title: 'Yours to keep', draft: false }
            ]
          }
        ]
      },
      {
        header: (b) => [b.place('shell.header'), b.text('header-note', 'p', 'The bakery is fictional.')],
        footer: (b) => [b.place('shell.footer'), b.text('footer-note', 'p', 'The bakery is fictional.')]
      }
    ),
    // A kit whose footer tagline says its description, which a full stop ends after the site's name.
    siteKit(
      {
        id: 'named',
        name: 'Named',
        description: 'A kit that ends on its name.',
        siteTypes: ['business'],
        siteDescription: 'Made by {siteName}.',
        pages: [kitPage({ key: 'home', title: 'Home', route: '/' }, (b) => [b.text('hello', 'h2', 'Hello')])]
      },
      { header: (b) => [b.place('shell.header')], footer: (b) => [b.place('shell.footer', { tagline: 'Made by {siteName}' })] }
    ),
    // Another kit, which writes none of those words.
    siteKit(
      {
        id: 'quiet',
        name: 'Quiet',
        description: 'One page.',
        siteTypes: ['business'],
        pages: [kitPage({ key: 'home', title: 'Home', route: '/' }, (b) => [b.text('hello', 'h2', 'Hello')])]
      },
      { header: (b) => [b.place('shell.header')], footer: (b) => [b.place('shell.footer')] }
    )
  ]
};

let original: ThemePack[];
beforeAll(() => {
  original = listThemes();
  const foundation = getTheme('foundation');
  registerPacks(
    original.map((p) =>
      p.id === foundation.id
        ? {
            ...p,
            ...CONTENT,
            collectionLayouts: [...(p.collectionLayouts ?? []), ...CONTENT.collectionLayouts!],
            siteKits: CONTENT.siteKits
          }
        : p
    )
  );
});
afterAll(async () => {
  await restorePacks();
});

const run = (s: ProjectState, ...ops: Parameters<typeof applyOperations>[1]) => applyOperations(s, ops).state;
const copyOf = (s: ProjectState) => validateState(s).filter((d) => d.code === 'SAMPLE_STARTER_COPY');
const quotedIn = (d: Diagnostic) => d.message.match(/“([^”]+)”/)?.[1];
/** The tree and owner a finding is in. */
const treeOf = (s: ProjectState, owner: OwnerRef): NodeTree =>
  allTrees(s).find((t) => t.owner.kind === owner.kind && t.owner.id === owner.id)!.tree;
/** The node that says `words` in the made site, in whichever tree holds it. */
function nodeSaying(s: ProjectState, words: string, ownerId?: string): { owner: OwnerRef; nodeId: string } {
  for (const t of allTrees(s).filter((x) => ownerId === undefined || x.owner.id === ownerId))
    for (const n of Object.values(t.tree.nodes))
      if ((n.kind === 'text' && JSON.stringify(n.text).includes(words)) || (n.kind === 'link' && n.label === words))
        return { owner: t.owner, nodeId: n.id };
  throw new Error(`No node says ${words}`);
}

describe('a kit’s words written as elements (#6939)', () => {
  it('are named where the site shows them, leading to the element, and not where an entry’s field fills one', () => {
    const s = createStarterState('signal', 'Harbor Marks', false, 'foundation');
    const named = copyOf(s).filter((d) => samplePlace(d)?.kind === 'element');
    expect(named.map(quotedIn).sort()).toEqual(
      [
        'Argue with us about yours.',
        'Each mark, beside something it was put on.',
        'Made by Harbor Marks.',
        'Read the whole story',
        'One bakery, Kettle & Fold, and what each service gives it.',
        'Start a project',
        'The next service',
        'The bakery is fictional.',
        'The bakery is fictional.',
        'The clients are fictional.',
        'Yours to keep',
        'What each service gives a bakery.',
        'Each one priced in advance.',
        'See what you keep'
      ].sort()
    );
    for (const d of named) {
      const place = samplePlace(d) as { kind: 'element'; nodeId: string };
      expect(Object.hasOwn(treeOf(s, d.owner as OwnerRef).nodes, place.nodeId)).toBe(true);
      // #6958 also names the entry whose page shows an entry-layout element.
      expect(destinationForDiagnostic(s, d)).toMatchObject({ kind: 'element', owner: d.owner, nodeId: place.nodeId });
    }
    // In the collection's layout, in its index's, once each though every entry's card shows them, and in the footer.
    expect(
      named
        .filter((d) => d.owner?.kind === 'template')
        .map(quotedIn)
        .sort()
    ).toEqual(['Argue with us about yours.', 'Start a project', 'The next service', 'Yours to keep'].sort());
    expect(
      named
        .filter((d) => d.owner?.kind === 'archive')
        .map(quotedIn)
        .sort()
    ).toEqual(['Each one priced in advance.', 'See what you keep', 'What each service gives a bakery.'].sort());
    expect(named.find((d) => quotedIn(d) === 'See what you keep')!.message).toBe(
      'Services archive layout: a button still shows sample text, “See what you keep”. Write your own, or keep it as it is.'
    );
    expect(named.find((d) => d.owner?.kind === 'shell' && d.owner.id === 'footer')!.message).toBe(
      'Footer: a paragraph still shows sample text, “The bakery is fictional.”. Write your own, or keep it as it is.'
    );
    expect(named.find((d) => quotedIn(d) === 'Read the whole story')!.message).toBe(
      'Home: a link still shows sample text, “Read the whole story”. Write your own, or keep it as it is.'
    );
    // Each finding is at the very element that says its words: the entry titled with the kit's words is not one.
    for (const d of named) {
      const n = treeOf(s, d.owner as OwnerRef).nodes[d.nodeId!];
      expect(n.kind === 'text' ? JSON.stringify(n.text) : n.kind === 'link' ? n.label : null).toContain(quotedIn(d)!.split(',')[0]);
    }
  });

  it('are named only where an entry’s page shows them, and with a site name ending its sentence', () => {
    const s = createStarterState('signal', 'Crumb & Co.', false, 'foundation');
    const words = copyOf(s).map(quotedIn);
    expect(words).toContain('Made by Crumb & Co.');
    // The summary shows only for an entry with an excerpt.
    expect(words).not.toContain('Read the short version first.');
    const entry = Object.values(s.collections.services.entries)[0];
    const shown = run(s, { type: 'entry.update', collectionId: 'services', entryId: entry.id, excerpt: 'Our marks, in brief.' });
    expect(copyOf(shown).map(quotedIn)).toContain('Read the short version first.');
  });

  it('stop being named once their words change, and one kept stays kept without quieting another', () => {
    let s = createStarterState('signal', 'Harbor Marks', false, 'foundation');
    const note = nodeSaying(s, 'The clients are fictional.');
    s = run(s, { type: 'node.setContent', owner: note.owner, nodeId: note.nodeId, field: 'text', value: 'Our clients are real.' });
    expect(copyOf(s).map(quotedIn)).not.toContain('The clients are fictional.');
    expect(copyOf(s).map(quotedIn)).not.toContain('Our clients are real.');
    const cta = nodeSaying(s, 'Start a project');
    s = run(s, { type: 'node.setContent', owner: cta.owner, nodeId: cta.nodeId, field: 'label', value: 'Book a call' });
    expect(copyOf(s).map(quotedIn)).not.toContain('Start a project');
    expect(copyOf(s).map(quotedIn)).not.toContain('Book a call');
    const all = copyOf(s).filter((d) => samplePlace(d)?.kind === 'element');
    // The same words in the header and the footer: keeping the footer's leaves the header's named.
    const kept = all.find((d) => quotedIn(d) === 'The bakery is fictional.' && d.owner?.id === 'footer')!;
    expect(all.some((d) => quotedIn(d) === 'The bakery is fictional.' && d.owner?.id === 'header')).toBe(true);
    const left = withoutKeptSamples(validateState(s), new Set([keptSampleKey(kept)]), new Set()).filter(
      (d) => d.code === 'SAMPLE_STARTER_COPY' && samplePlace(d)?.kind === 'element'
    );
    // The kept place saying another of the kit's sentences is named again.
    const footer = nodeSaying(s, 'The bakery is fictional.', 'footer');
    const rewritten = run(s, {
      type: 'node.setContent',
      owner: footer.owner,
      nodeId: footer.nodeId,
      field: 'text',
      value: 'Yours to keep'
    });
    expect(
      withoutKeptSamples(validateState(rewritten), new Set([keptSampleKey(kept)]), new Set()).some(
        (d) => d.owner?.id === 'footer' && quotedIn(d) === 'Yours to keep'
      )
    ).toBe(true);
    expect(left.map(quotedIn).sort()).toEqual(
      all
        .filter((d) => d !== kept)
        .map(quotedIn)
        .sort()
    );
  });

  it('leave a footer tagline that says the description alone, when the site name ends with a full stop', () => {
    const s = createStarterState('named', 'Crumb & Co.', false, 'foundation');
    const tagline = Object.values(s.site.shell.footer.nodes)
      .map((n) => (n as unknown as { props?: Record<string, unknown> }).props?.tagline)
      .find((t) => typeof t === 'string');
    expect(tagline).toBe('Made by Crumb & Co.');
    expect(s.site.description).toBe('Made by Crumb & Co.');
    expect(isStarterTagline(s, tagline)).toBe(false);
  });

  it('are the author’s own on a site the kit did not make', () => {
    const blank = createStarterState('blank', 'Harbor Marks', false, 'foundation');
    const home = { kind: 'page', id: blank.site.homePageId } as const;
    const s = run(
      blank,
      { type: 'node.insert', owner: home, parentId: null, newNodeId: 'n_section01', componentId: 'layout.section' },
      {
        type: 'node.insert',
        owner: home,
        parentId: 'n_section01',
        slot: 'content',
        primitive: 'paragraph',
        text: 'The clients are fictional.'
      }
    );
    expect(copyOf(s)).toEqual([]);
    // Nor on a site another kit made.
    const quiet = createStarterState('quiet', 'Harbor Marks', false, 'foundation');
    const qhome = { kind: 'page', id: quiet.site.homePageId } as const;
    const typed = run(
      quiet,
      { type: 'node.insert', owner: qhome, parentId: null, newNodeId: 'n_section01', componentId: 'layout.section' },
      {
        type: 'node.insert',
        owner: qhome,
        parentId: 'n_section01',
        slot: 'content',
        primitive: 'paragraph',
        text: 'The clients are fictional.'
      }
    );
    expect(copyOf(typed).map(quotedIn)).not.toContain('The clients are fictional.');
    expect(copyOf(quiet).map(quotedIn)).toContain('Hello');
  });
});
