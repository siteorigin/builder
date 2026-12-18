/**
 * The words a site kit writes in text, heading, rich text and button elements of its own (#6939): Project health's
 * Sample content names them while the website shows them, on a page, in the shared footer and in a collection's entry
 * and archive layouts, as it names the copy in a section's fields.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { SiteKit } from '@catalogue/content';
import { collectionLayout, kitPage, pageLink, siteKit, type ContentBuilder } from '@catalogue/content-dsl';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState, type Diagnostic } from '@pipeline/validate';
import { keptSampleKey, samplePlace, withoutKeptSamples } from '@pipeline/sample-content';
import { ValidationCache } from '@engine/validation-cache';
import { ELEMENT_STUBS } from '@shared/element-stubs';
import { SAMPLE_CONTACT } from '@shared/sample-contact';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';
import { restorePacks } from './fixtures/packs';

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
          b.link('nowhere', { type: 'none', target: '' }, 'Goes nowhere', 'primary')
        ]),
        loop(b, 'latest', { $query: { collectionId: '@collection:services' } }, [
          b.el('latest-row', 'div', {}, [b.text('latest-title', 'h3', item('title')), b.text('latest-note', 'p', 'Sample service')])
        ])
      ]),
      kitPage({ key: 'start', title: 'Start', route: '/start/' }, (b) => [b.text('start-title', 'h1', 'Tell us about it')])
    ],
    collections: [
      {
        key: 'services',
        settings: { name: 'Services', route: '/services/', kind: 'editorial' },
        entryLayout: 'service',
        archiveLayout: 'services',
        entries: [
          { title: 'Naming', excerpt: 'Yours to keep', draft: false },
          { title: 'Signs', draft: false }
        ]
      },
      {
        key: 'notes',
        settings: { name: 'Notes', route: '/notes/', kind: 'structured', fields: { size: { type: 'string', label: 'Size', default: '' } } },
        entries: [{ title: 'A note', fields: { size: 'Small' }, draft: false } as never]
      }
    ]
  },
  {
    header: (b) => [b.place('shell.header')],
    footer: (b) => [b.place('shell.footer'), b.text('closing', 'p', 'The clients are fictional.')]
  }
);

const LAYOUTS = [
  collectionLayout({ id: 'service', name: 'Service', description: 'One service.' } as never, (b) => [
    b.el('service', 'article', {}, [
      b.text('service-title', 'h1', entry('title')),
      b.text('service-excerpt', 'p', entry('excerpt')),
      b.text('keep', 'h2', 'Yours to keep'),
      b.text('short', 'p', 'In short, for this one', { when: entry('excerpt') }),
      b.text('picture-note', 'p', 'Beside its picture', { when: entry('featuredImage') }),
      b.link('next', entry('nextEntry'), 'Next service', 'primary'),
      b.link('ask', pageLink('start'), 'Start a project', 'primary')
    ])
  ]),
  collectionLayout({ id: 'services', name: 'Services', description: 'Every service.', use: 'archive' } as never, (b) => [
    b.el('index', 'section', {}, [
      b.text('index-lead', 'p', 'Each mark, beside something it was put on.'),
      loop(b, 'cards', { $archive: true }, [
        b.el('card', 'div', {}, [
          b.text('card-title', 'h2', item('title')),
          b.text('card-more', 'p', 'Read about it'),
          b.text('card-picture', 'p', 'Pictured here', { when: item('featuredImage') })
        ])
      ])
    ])
  ])
];

beforeAll(() => {
  const foundation = getTheme('foundation');
  registerPacks(
    listThemes().map((p) =>
      p.id === foundation.id
        ? { ...p, siteKits: [...(p.siteKits ?? []), KIT], collectionLayouts: [...(p.collectionLayouts ?? []), ...LAYOUTS] }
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

describe('the words a kit writes as elements', () => {
  it('names each one the website shows, where it shows it, and leads to the element', () => {
    const s = make();
    const found = copy(s);
    expect(byPlace(found)).toEqual({
      'page:Home': [
        'Marks made by Form & Signal.',
        'One bakery, and what each service gives it.',
        ELEMENT_STUBS.heading,
        'Start a project',
        'Sample service'
      ],
      'page:Start': ['Tell us about it'],
      'shell:footer': ['The clients are fictional.'],
      // Not the words bound to an entry's fields, nor those no entry shows: none has a picture.
      'template:services': ['Yours to keep', 'In short, for this one', 'Start a project', 'Next service'],
      'archive:services': ['Each mark, beside something it was put on.', 'Read about it']
    });
    // Each once: an element that still says its first words is the kit's copy here, not named again as a new one's.
    expect(validateState(s).filter((d) => d.code === 'SAMPLE_ELEMENT_STUB')).toEqual([]);
    const keep = saying(s, 'Yours to keep');
    expect(keep.message).toBe('Services layout: a heading still shows sample text, “Yours to keep”. Write your own, or keep it as it is.');
    expect(keep.sample).toEqual({ what: 'Heading', words: 'Yours to keep' });
    for (const d of found) expect(destinationForDiagnostic(s, d)).toEqual({ kind: 'element', owner: d.owner, nodeId: d.nodeId });
  });

  it('stops naming one once its words change, not when they are only formatted, and not when the entries are rewritten', () => {
    const s = make();
    const keep = saying(s, 'Yours to keep');
    expect(copy(write(s, keep, 'text', 'Everything we hand over'))).toEqual(copy(s).filter((d) => d.nodeId !== keep.nodeId));
    const ask = saying(s, 'Start a project', 'template');
    expect(copy(write(s, ask, 'label', 'Book a repair')).some((d) => d.nodeId === ask.nodeId)).toBe(false);
    const story = saying(s, 'One bakery, and what each service gives it.');
    const formatted = copy(write(s, story, 'text', [{ type: 'p', spans: [{ text: 'One bakery, and what each service gives it.' }] }]));
    expect(formatted.map(keptSampleKey)).toContain(keptSampleKey(story));
    const rewritten = run(
      s,
      ...Object.keys(s.collections.services.entries).map((entryId): EditOperation => ({
        type: 'entry.update',
        collectionId: 'services',
        entryId,
        title: 'Puncture repair',
        excerpt: 'Done today.'
      }))
    );
    expect(byPlace(copy(rewritten))).toEqual(byPlace(copy(s)));
  });

  it('keeps one as it is without quieting the same words elsewhere', () => {
    const s = make();
    const starts = copy(s).filter((d) => d.sample?.words === 'Start a project');
    expect(starts).toHaveLength(2);
    const left = copyIn(withoutKeptSamples(validateState(s), new Set([keptSampleKey(starts[0])]), new Set()));
    expect(left.filter((d) => d.sample?.words === 'Start a project')).toEqual([starts[1]]);
  });

  it('names a layout’s words only while a published entry shows them', () => {
    const s = make();
    const ids = Object.keys(s.collections.services.entries);
    const plain = run(
      s,
      ...ids.map((entryId): EditOperation => ({ type: 'entry.update', collectionId: 'services', entryId, excerpt: '' }))
    );
    expect(byPlace(copy(plain))['template:services']).not.toContain('In short, for this one');
    const drafts = run(
      s,
      ...ids.map((entryId): EditOperation => ({ type: 'entry.update', collectionId: 'services', entryId, draft: true }))
    );
    const places = byPlace(copy(drafts));
    expect(places['template:services']).toBeUndefined();
    expect(places['page:Home']).not.toContain('Sample service');
  });

  it('knows them by the name the kit wrote and the site’s name now, one ending in a full stop included', () => {
    const renamed = run(make('Alder & Co.'), { type: 'site.update', name: 'Birch' });
    const title = saying(renamed, 'Marks made by Alder & Co.');
    expect(title).toBeDefined();
    expect(saying(write(renamed, title, 'text', 'Marks made by Birch.'), 'Marks made by Birch.')).toBeDefined();
  });

  it('says nothing of the same words on a site the kit did not make', () => {
    const s = make();
    const { starterKit: _kit, ...manifest } = s.manifest;
    void _kit;
    expect(copy({ ...s, manifest } as ProjectState)).toEqual([]);
    expect(copy({ ...s, manifest: { ...s.manifest, starterKit: { theme: 'foundation', kit: 'journal' } } } as ProjectState)).toEqual([]);
  });

  it('finds the same when validation keeps its parts from one edit to the next', () => {
    const cache = new ValidationCache();
    let s = make();
    const check = () => expect(copyIn(validateState(s, cache))).toEqual(copy(s));
    check();
    check();
    s = write(s, saying(s, 'Tell us about it'), 'text', 'Say hello');
    check();
    s = write(s, saying(s, 'Yours to keep'), 'text', 'What you get');
    check();
    const [first] = Object.keys(s.collections.services.entries);
    s = run(s, { type: 'entry.update', collectionId: 'services', entryId: first, excerpt: '' });
    check();
  });
});
