/**
 * The words a site kit writes in text, heading, rich text and button elements of its own (#6939): Project health's
 * Sample content names them while the website shows them, on a page, in the shared footer and in a collection's entry
 * and archive layouts, as it names the copy in a section's fields.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { SiteKit } from '@catalogue/content';
import { collectionLayout, contentTree, kitPage, pageLink, siteKit, type ContentBuilder } from '@catalogue/content-dsl';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { adviceValidation, validateState, type Diagnostic } from '@pipeline/validate';
import { keptSampleKey, samplePlace, withoutKeptSamples } from '@pipeline/sample-content';
import { ValidationCache } from '@engine/validation-cache';
import { ELEMENT_STUBS } from '@shared/element-stubs';
import { SAMPLE_CONTACT } from '@shared/sample-contact';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';
import { P } from '@catalogue/dsl';
import { makeInstance } from '@engine/install';
import { projectDesign, restorePacks } from './fixtures/packs';

const entry = (field: string) => ({ $entry: field }) as never;
const item = (field: string) => ({ $item: field }) as never;

/** A list of the entries its archive page lists, or of a query's. */
function loop(b: ContentBuilder, id: string, list: unknown, children: string[]): string {
  (b as unknown as { nodes: Record<string, unknown> }).nodes[id] = { id, kind: 'repeat', list, children };
  return id;
}

const KIT: SiteKit = siteKit(
  {
    id: 'plain',
    name: 'Plain',
    description: 'A kit of elements.',
    siteTypes: ['business'],
    tags: [],
    pages: [
      kitPage({ key: 'home', title: 'Home', route: '/' }, (b) => [
        b.el('intro', 'section', {}, [
          b.text('title', 'h1', 'Marks made by {siteName}.'),
          b.text('name', 'p', '{siteName}'),
          b.text('mark', 'span', '→'),
          b.rich('story', ['One **bakery**, and what each service gives it.']),
          b.text('email', 'p', SAMPLE_CONTACT.email),
          b.text('stub', 'h2', ELEMENT_STUBS.heading),
          b.link('start', pageLink('start'), 'Start a project', 'primary'),
          b.link('nowhere', { type: 'none', target: '' }, 'Goes nowhere', 'primary'),
          b.link('plain', { type: 'none', target: '' }, 'A plain link', 'plain'),
          b.text('again', 'span', 'Tell us about it')
        ]),
        b.el('kept-back', 'section', { styles: { hidden: true } }, [b.text('hidden', 'p', 'Nobody sees this')]),
        loop(b, 'latest', { $query: { collectionId: '@collection:services' } }, [
          b.el('latest-row', 'div', {}, [
            b.text('latest-title', 'h3', item('title')),
            b.text('latest-note', 'p', 'Sample service'),
            b.text('latest-email', 'p', `Ask ${SAMPLE_CONTACT.email}`)
          ])
        ])
      ]),
      kitPage({ key: 'start', title: 'Start', route: '/start/' }, (b) => [
        b.text('start-title', 'h1', 'Tell us about it'),
        b.text('start-again', 'p', 'Tell us about it')
      ])
    ],
    collections: [
      {
        key: 'services',
        settings: { name: 'Services', route: '/services/', kind: 'editorial', pageSize: 1 },
        entryLayout: 'service',
        archiveLayout: 'services',
        entries: [
          { title: 'Naming', draft: false, publishedAt: '2026-02-02' },
          { title: 'Signs', excerpt: 'Yours to keep', draft: false, publishedAt: '2026-01-01' }
        ]
      },
      {
        key: 'notes',
        settings: {
          name: 'Notes',
          route: '/notes/',
          kind: 'structured',
          fields: { size: { type: 'string', label: 'Size', default: '' } },
          archiveTemplate: contentTree((b) => [b.text('notes-lead', 'p', 'Notes nobody took')]) as never
        },
        entries: [{ title: 'A note', values: { size: 'Small' }, draft: false } as never]
      }
    ]
  },
  {
    header: (b) => [b.place('shell.header'), b.text('notice', 'p', 'Open for new work')],
    footer: (b) => [b.place('shell.footer'), b.text('closing', 'p', 'The clients are fictional.')]
  }
);

const LAYOUTS = [
  collectionLayout({ id: 'service', name: 'Service', description: 'One service.', target: 'entry' }, (b) => [
    b.el('service', 'article', {}, [
      b.text('service-title', 'h1', entry('title')),
      b.text('service-excerpt', 'p', entry('excerpt')),
      b.text('keep', 'h2', 'Yours to keep'),
      b.text('short', 'p', 'In short, for this one', { when: entry('excerpt') }),
      b.text('picture-note', 'p', 'Beside its picture', { when: entry('featuredImage') }),
      b.link('next', entry('nextEntry'), 'Next service', 'primary'),
      b.link('ask', pageLink('start'), 'Start a project', 'primary'),
      b.text('layout-email', 'p', `Write to ${SAMPLE_CONTACT.email}`)
    ])
  ]),
  collectionLayout({ id: 'services', name: 'Services', description: 'Every service.', target: 'archive' }, (b) => [
    b.el('index', 'section', {}, [
      b.text('index-lead', 'p', 'Each mark, beside something it was put on.'),
      loop(b, 'cards', { $archive: true }, [
        b.el('card', 'div', {}, [
          b.text('card-title', 'h2', item('title')),
          b.text('card-short', 'p', 'Worth a look', { when: item('excerpt') }),
          b.link('card-more', item('entryLink'), 'Read about it', 'primary'),
          b.text('card-picture', 'p', 'Pictured here', { when: item('featuredImage') })
        ])
      ])
    ])
  ])
];

/** Another kit, with words of its own and one the first kit has only as a button's. */
const OTHER: SiteKit = siteKit(
  {
    id: 'other',
    name: 'Other',
    description: 'Another kit of elements.',
    siteTypes: ['business'],
    tags: [],
    pages: [
      kitPage({ key: 'home', title: 'Home', route: '/' }, (b) => [
        b.text('title', 'h1', 'Open all week'),
        b.text('start', 'p', 'Start a project'),
        b.text('mine', 'p', 'Yours to keep')
      ])
    ]
  },
  { header: (b) => [b.place('shell.header')], footer: (b) => [b.place('shell.footer')] }
);

beforeAll(() => {
  const foundation = getTheme('foundation');
  registerPacks(
    listThemes().map((p) =>
      p.id === foundation.id
        ? { ...p, siteKits: [...(p.siteKits ?? []), KIT, OTHER], collectionLayouts: [...(p.collectionLayouts ?? []), ...LAYOUTS] }
        : p
    )
  );
});
afterAll(async () => {
  await restorePacks();
});

const make = (name = 'Form & Signal') => createStarterState('plain', name, false, 'foundation');
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const copyIn = (found: Diagnostic[]) => found.filter((d) => d.code === 'SAMPLE_STARTER_COPY' && samplePlace(d)?.kind === 'element');
const copy = (s: ProjectState) => copyIn(validateState(s));
/** The element copy named in each place, in the order it is listed. */
function byPlace(found: Diagnostic[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const d of found)
    (out[`${d.owner!.kind}:${d.owner!.kind === 'page' ? d.message.split(':')[0] : d.owner!.id}`] ??= []).push(d.sample!.words!);
  return out;
}
const saying = (s: ProjectState, words: string, kind?: string) =>
  copy(s).find((d) => d.sample?.words === words && (!kind || d.owner?.kind === kind))!;
const write = (s: ProjectState, d: Diagnostic, field: 'text' | 'label', value: unknown) =>
  run(s, { type: 'node.setContent', owner: d.owner as OwnerRef, nodeId: d.nodeId!, field, value });

const entryNamed = (s: ProjectState, title: string) => Object.values(s.collections.services.entries).find((e) => e.title === title)!.id;
const updateEach = (s: ProjectState, fields: Record<string, unknown>) =>
  run(
    s,
    ...Object.keys(s.collections.services.entries).map(
      (entryId) => ({ type: 'entry.update', collectionId: 'services', entryId, ...fields }) as EditOperation
    )
  );

describe('the words a kit writes as elements', () => {
  it('names each one the website shows, where it shows it, and leads to the element', () => {
    const s = make();
    const found = copy(s);
    // Not the site's name alone, a mark, a button that goes nowhere, what is hidden, or the sample email the export
    // reviews on a page itself; a page's list of entries and a collection's layout it does not read.
    expect(byPlace(found)).toEqual({
      'page:Home': [
        'Marks made by Form & Signal.',
        'One bakery, and what each service gives it.',
        ELEMENT_STUBS.heading,
        'Start a project',
        'A plain link',
        'Tell us about it',
        'Sample service',
        `Ask ${SAMPLE_CONTACT.email}`
      ],
      'page:Start': ['Tell us about it', 'Tell us about it'],
      'shell:header': ['Open for new work'],
      'shell:footer': ['The clients are fictional.'],
      // Not the words bound to an entry's fields, nor those no entry shows: none has a picture.
      'template:services': [
        'Yours to keep',
        'In short, for this one',
        'Start a project',
        `Write to ${SAMPLE_CONTACT.email}`,
        'Next service'
      ],
      'archive:services': ['Each mark, beside something it was put on.', 'Worth a look', 'Read about it'],
      'archive:notes': ['Notes nobody took']
    });
    // Each once: an element that still says its first words is the kit's copy here, not named again as a new one's.
    expect(validateState(s).filter((d) => d.code === 'SAMPLE_ELEMENT_STUB')).toEqual([]);
    expect(saying(s, 'Yours to keep').message).toBe(
      'Services layout: a heading still shows sample text, “Yours to keep”. Write your own, or keep it as it is.'
    );
    const what = (words: string) => saying(s, words).sample!.what;
    expect(
      ['Yours to keep', 'Open for new work', 'One bakery, and what each service gives it.', 'Start a project', 'A plain link'].map(what)
    ).toEqual(['Heading', 'Paragraph', 'Text block', 'Button', 'Link']);
    // A layout opens on an entry whose page shows the words.
    expect(destinationForDiagnostic(s, saying(s, 'In short, for this one'))).toEqual({
      kind: 'element',
      owner: { kind: 'template', id: 'services' },
      nodeId: saying(s, 'In short, for this one').nodeId,
      entryId: entryNamed(s, 'Signs')
    });
    const footer = saying(s, 'The clients are fictional.');
    expect(destinationForDiagnostic(s, footer)).toEqual({ kind: 'element', owner: footer.owner, nodeId: footer.nodeId });
  });

  it('takes a layout the app made for a collection as no copy of the kit’s', () => {
    const s = make();
    // The record layout labels its fact "Size", shown for the note, which the kit did not write.
    const label = Object.values(s.collections.notes.settings.template!.nodes).find((n) => n.kind === 'text' && n.text === 'Size');
    expect(label).toBeDefined();
    expect(copy(s).filter((d) => d.owner?.kind === 'template' && d.owner.id === 'notes')).toEqual([]);
    // Nor once it says so on a page.
    const title = saying(s, 'Marks made by Form & Signal.');
    expect(saying(write(s, title, 'text', 'Size'), 'Size')).toBeUndefined();
  });

  it('stops naming one once its words change, not when they are only formatted, and not when the entries are rewritten', () => {
    const s = make();
    const keep = saying(s, 'Yours to keep');
    expect(copy(write(s, keep, 'text', 'Everything we hand over'))).toEqual(copy(s).filter((d) => d.nodeId !== keep.nodeId));
    const ask = saying(s, 'Start a project', 'template');
    expect(copy(write(s, ask, 'label', 'Book a repair')).some((d) => d.nodeId === ask.nodeId)).toBe(false);
    const story = saying(s, 'One bakery, and what each service gives it.');
    const rich = (text: string) => write(s, story, 'text', [{ type: 'p', spans: [{ text }] }]);
    expect(copy(rich('One bakery, and what each service gives it.')).map(keptSampleKey)).toContain(keptSampleKey(story));
    expect(copy(rich('One bike shop.')).some((d) => d.nodeId === story.nodeId)).toBe(false);
    const rewritten = updateEach(s, { title: 'Puncture repair', excerpt: 'Done today.' });
    expect(byPlace(copy(rewritten))).toEqual(byPlace(copy(s)));
  });

  it('keeps one as it is without quieting the same words beside it', () => {
    const s = make();
    const twice = copy(s).filter((d) => d.message.startsWith('Start:'));
    expect(twice).toHaveLength(2);
    const kept = new Set([keptSampleKey(twice[0])]);
    const left = (st: ProjectState) =>
      copyIn(withoutKeptSamples(validateState(st), kept, new Set())).filter((d) => d.message.startsWith('Start:'));
    expect(left(s)).toEqual([twice[1]]);
    // Other sample words in the one kept are named again.
    expect(left(write(s, twice[0], 'text', 'Open for new work'))).toHaveLength(2);
  });

  it('names a layout’s words only while a published entry shows them', () => {
    const s = make();
    const plain = byPlace(copy(updateEach(s, { excerpt: '' })));
    expect(plain['template:services']).not.toContain('In short, for this one');
    expect(plain['archive:services']).toEqual(['Each mark, beside something it was put on.', 'Read about it']);
    const places = byPlace(copy(updateEach(s, { draft: true })));
    expect(places['template:services']).toBeUndefined();
    expect(places['archive:services'] ?? []).not.toContain('Read about it');
    expect(places['page:Home']).not.toContain('Sample service');
  });

  it('reads a feed as the page shows it, leaving out what a feed above it lists', () => {
    const s = make();
    const posts = getTheme('foundation').components.find((c) => c.componentId === 'blog.posts')!;
    const def = projectDesign(s, {
      componentId: 'project.feed',
      name: 'Feed',
      properties: { ...structuredClone(posts.properties), skipShown: P.bool('Leave out entries shown above', false) },
      parts: { root: { nodeId: 'root', label: 'Section' } },
      slots: { note: { label: 'Note', description: 'Beside each post.' } },
      build: (b) => b.el('root', 'section', {}, [b.repeat('rows', 'items', [b.slot('note', 'note')])])
    });
    const page = s.pages[s.site.homePageId];
    const collection = { collection: 'services' };
    const first = makeInstance(def, collection);
    const second = { ...makeInstance(def, collection), slots: { note: ['n_note'] } };
    page.nodes[first.id] = first;
    page.nodes[second.id] = second;
    page.nodes.n_note = { id: 'n_note', kind: 'text', tag: 'p', text: 'Nobody sees this' };
    page.rootIds.push(first.id, second.id);
    const named = () => copy(s).some((d) => d.nodeId === 'n_note');
    expect(named()).toBe(true);
    // Every service is in the feed above, so the second shows no row, nor the words beside one.
    second.props.skipShown = true;
    expect(named()).toBe(false);
    delete page.nodes[first.id];
    page.rootIds = page.rootIds.filter((id) => id !== first.id);
    expect(named()).toBe(true);
  });

  it('reads the entries a password protected page lists', () => {
    const s = make();
    s.collections.services.settings.passwordProtected = true;
    expect(byPlace(copy(s))['page:Home']).not.toContain('Sample service');
    // Home is never protected itself: the page with the list is another one here.
    const listing = s.pages[s.site.homePageId];
    s.site.homePageId = s.site.pageOrder.find((id) => id !== listing.id)!;
    expect(byPlace(copy(s))['page:Home']).not.toContain('Sample service');
    listing.passwordProtected = true;
    expect(byPlace(copy(s))['page:Home']).toContain('Sample service');
  });

  it('knows them by the name the kit wrote and the site’s name now, one ending in a full stop included', () => {
    const renamed = run(make('Alder & Co.'), { type: 'site.update', name: 'Birch' });
    const title = saying(renamed, 'Marks made by Alder & Co.');
    expect(title).toBeDefined();
    expect(saying(write(renamed, title, 'text', 'Marks made by Birch.'), 'Marks made by Birch.')).toBeDefined();
    expect(saying(write(renamed, title, 'text', 'Marks made by Copper.'), 'Marks made by Copper.')).toBeUndefined();
  });

  it('says nothing of the same words on a site the kit did not make', () => {
    const s = make();
    const { starterKit: _kit, ...manifest } = s.manifest;
    void _kit;
    expect(copy({ ...s, manifest } as ProjectState)).toEqual([]);
    // Another kit's site: its own words alone, and a button's words in a button.
    const other = { ...s, manifest: { ...s.manifest, starterKit: { theme: 'foundation', kit: 'other' } } } as ProjectState;
    expect(byPlace(copy(other))).toEqual({ 'template:services': ['Yours to keep'] });
  });

  it('finds the same when validation keeps its parts from one edit to the next', () => {
    const cache = new ValidationCache();
    let s = make();
    const check = () => expect(copyIn(adviceValidation(s, cache)[1])).toEqual(copy(s));
    check();
    check();
    s = write(s, saying(s, 'Open for new work'), 'text', 'Say hello');
    check();
    s = write(s, saying(s, 'Yours to keep'), 'text', 'What you get');
    check();
    s = updateEach(s, { excerpt: '' });
    check();
    s = updateEach(s, { draft: true });
    check();
  });
});
