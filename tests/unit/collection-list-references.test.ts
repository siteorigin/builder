/**
 * List fields' pictures, recordings and links (#2935): what an entry's rows hold is counted, listed, guarded, replaced,
 * checked and published as the same value in a field of its kind is.
 */
import { describe, expect, it } from 'vitest';
import type { AssetRecord, ListItem, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, assetUsages } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { assetPlaceLabel, assetPlaces } from '@engine/asset-places';
import { entryLinkUses, pageLinkUses } from '@engine/page-links';
import { syncedDependencyLoss } from '@engine/sources';
import { publicationPlan } from '@generator/checks';
import { imageUseRows } from '../../src/renderer/src/lib/asset-uses';
import { draftLinksStop, publishedGalleryFiles } from '../../src/main/export';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

function refusal(s: ProjectState, ...ops: EditOperation[]): string {
  try {
    applyOperations(s, ops);
  } catch (e) {
    return (e as Error).message;
  }
  return '';
}

const image = (id: string, altSuggestion = 'A freshly painted room'): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id.slice(2)}-1a2b3c4d.jpg`,
  variants: [{ width: 480, file: `static/assets/${id.slice(2)}-1a2b3c4d-480w.jpg` }],
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  width: 1200,
  height: 800,
  altSuggestion,
  createdAt: '2026-01-01T00:00:00.000Z'
});
const document = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id.slice(2)}-1a2b3c4d.pdf`,
  mime: 'application/pdf',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'document',
  createdAt: '2026-01-01T00:00:00.000Z'
});
const recording = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id.slice(2)}-1a2b3c4d.mp3`,
  mime: 'audio/mpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'audio',
  duration: 3,
  createdAt: '2026-01-01T00:00:00.000Z'
});

const FAQ = {
  type: 'list',
  label: 'Questions',
  itemLabel: 'Question',
  titleField: 'question',
  fields: {
    question: { type: 'string', label: 'Question' },
    answer: { type: 'richtext', label: 'Answer' },
    photo: { type: 'image', label: 'Photo' },
    guide: { type: 'link', label: 'Guide' },
    clip: { type: 'audio', label: 'Clip' }
  }
};

/** The page only a row's text links to. */
const otherPage = (s: ProjectState) => s.pages.pg_visit;

/**
 * A collection of services whose questions hold the only uses of a picture, a document, a recording and a page: the
 * published Painting answers with all of them, the draft Plastering with a picture of its own.
 */
function studio(): ProjectState {
  const base = run(createStarterState('business', 'Harbour Studio', false), {
    type: 'page.create',
    pageId: 'pg_visit',
    title: 'Visit',
    route: '/visit/'
  });
  const page = otherPage(base);
  return run(
    base,
    { type: 'asset.add', asset: image('a_room') },
    { type: 'asset.add', asset: image('a_wall') },
    { type: 'asset.add', asset: document('d_guide') },
    { type: 'asset.add', asset: recording('r_clip') },
    {
      type: 'collection.create',
      collectionId: 'services',
      kind: 'structured',
      singularName: 'Service',
      route: '/services/',
      fields: { faqs: FAQ }
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'services',
      entryId: 'en_paint',
      title: 'Painting',
      draft: false,
      values: {
        faqs: [
          {
            id: 'i_cost',
            question: 'What does it cost?',
            answer: [{ type: 'p', spans: [{ text: 'Ask us', link: { type: 'page', target: page.id } }] }],
            photo: { assetId: 'a_room', alt: 'The living room, freshly painted' },
            guide: 'document:d_guide',
            clip: { assetId: 'r_clip' }
          },
          { id: 'i_time', question: 'How long does it take?' }
        ]
      }
    },
    {
      type: 'entry.create',
      collectionId: 'services',
      entryId: 'en_plaster',
      title: 'Plastering',
      draft: true,
      values: { faqs: [{ id: 'i_wall', question: 'Is it dusty?', photo: 'a_wall' }] }
    }
  );
}

const rows = (s: ProjectState, entryId = 'en_paint') => s.collections.services.entries[entryId].values.faqs as ListItem[];
const entryDiagnostics = (s: ProjectState, entryId = 'en_paint') =>
  validateState(s).filter((d) => d.owner?.kind === 'entry' && d.owner.id === entryId);

describe("a list field's rows and the library", () => {
  it('count each picture, document and recording a row holds, drafts included, so none can be removed', () => {
    const s = studio();
    const uses = assetUsages(s);
    expect([uses.a_room, uses.a_wall, uses.d_guide, uses.r_clip]).toEqual([1, 1, 1, 1]);
    expect(refusal(s, { type: 'asset.remove', assetId: 'a_room' })).toMatch(/used 1 time/);
    expect(refusal(s, { type: 'asset.remove', assetId: 'a_wall' })).toMatch(/used 1 time/);
    expect(refusal(s, { type: 'asset.remove', assetId: 'd_guide' })).toMatch(/linked 1 time/);
    expect(refusal(s, { type: 'asset.remove', assetId: 'r_clip' })).toMatch(/recording is used 1 time/);
    // Once the rows let go of them, they can go.
    const cleared = run(s, { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', values: { faqs: [] } });
    expect(
      refusal(
        cleared,
        { type: 'asset.remove', assetId: 'd_guide' },
        { type: 'asset.remove', assetId: 'r_clip' },
        { type: 'asset.remove', assetId: 'a_room' }
      )
    ).toBe('');
  });

  it('names the entry and the list where each is used, and each picture by its row', () => {
    const s = studio();
    expect(assetPlaces(s, 'd_guide').map(assetPlaceLabel)).toEqual(['"Painting" in Services: Questions']);
    expect(assetPlaces(s, 'r_clip').map(assetPlaceLabel)).toEqual(['"Painting" in Services: Questions']);
    const used = imageUseRows(s, 'a_room');
    expect(used.map((r) => [r.where, r.what])).toEqual([['Painting', 'Questions › Photo: row 1']]);
    expect(used[0].post).toEqual({ collectionId: 'services', entryId: 'en_paint' });
    // The row keeps its place in Assets however the rows are reordered.
    const moved = run(s, { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', values: { faqs: [...rows(s)].reverse() } });
    expect(imageUseRows(moved, 'a_room').map((r) => [r.key, r.what])).toEqual([[used[0].key, 'Questions › Photo: row 2']]);
  });

  it("replaces a picture in each row, keeping the row's ID, place, other cells and its own description", () => {
    const s = run(
      studio(),
      { type: 'asset.add', asset: image('a_new') },
      { type: 'asset.replace', assetId: 'a_room', withAssetId: 'a_new' }
    );
    expect(rows(s)[0]).toMatchObject({
      id: 'i_cost',
      question: 'What does it cost?',
      photo: { assetId: 'a_new', alt: 'The living room, freshly painted' },
      guide: { type: 'document', target: 'd_guide' }
    });
    expect(rows(s).map((r) => r.id)).toEqual(['i_cost', 'i_time']);
    expect(assetUsages(s).a_room ?? 0).toBe(0);
    // A picture whose description was the library's suggestion takes the new picture's.
    const suggested = run(
      studio(),
      { type: 'asset.add', asset: image('a_new', 'A plastered wall') },
      { type: 'asset.replace', assetId: 'a_wall', withAssetId: 'a_new' }
    );
    expect(rows(suggested, 'en_plaster')[0].photo).toEqual({ assetId: 'a_new', alt: 'A plastered wall' });
  });

  it('replaces a document a row links to, and a recording a row plays', () => {
    const s = run(
      studio(),
      { type: 'asset.add', asset: document('d_new') },
      { type: 'asset.add', asset: recording('r_new') },
      { type: 'asset.replace', assetId: 'd_guide', withAssetId: 'd_new' },
      { type: 'asset.replace', assetId: 'r_clip', withAssetId: 'r_new' }
    );
    expect(rows(s)[0]).toMatchObject({ guide: { type: 'document', target: 'd_new' }, clip: { assetId: 'r_new' } });
    expect([assetUsages(s).d_guide ?? 0, assetUsages(s).r_clip ?? 0]).toEqual([0, 0]);
  });
});

describe("a list field's rows and the site's pages and entries", () => {
  it('hold a link a page needs a replacement for, and follow the replacement', () => {
    const s = studio();
    const page = otherPage(s);
    const uses = pageLinkUses(s, page.id);
    expect(uses.map((u) => [u.where, u.label])).toEqual([['Painting (Services)', 'Ask us']]);
    expect(refusal(s, { type: 'page.remove', pageId: page.id })).toMatch(/1 link point/);
    const home = s.site.pageOrder.find((id) => s.pages[id].route === '/')!;
    const moved = run(s, { type: 'page.remove', pageId: page.id, replacementPageId: home });
    expect(rows(moved)[0].answer).toEqual([{ type: 'p', spans: [{ text: 'Ask us', link: { type: 'page', target: home } }] }]);
  });

  it('hold a link to another entry, named by its row and cell', () => {
    const s = run(studio(), {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: [{ id: 'i_more', question: 'Plaster too?', guide: { type: 'entry', target: 'en_plaster' } }] }
    });
    expect(entryLinkUses(s, 'en_plaster').map((u) => [u.where, u.label])).toEqual([
      ['Painting (Services)', 'Questions › Question 1 › Guide']
    ]);
    expect(refusal(s, { type: 'entry.remove', collectionId: 'services', entryId: 'en_plaster' })).toMatch(/link/i);
  });
});

describe("Project health and a list field's rows", () => {
  it('says nothing of rows whose pictures, recordings and links all go somewhere', () => {
    expect(entryDiagnostics(studio())).toEqual([]);
    expect(entryDiagnostics(studio(), 'en_plaster')).toEqual([]);
  });

  it("reports a row's picture, recording or link that goes nowhere on its entry, by its row and cell", () => {
    const hand = structuredClone(studio());
    const [cost] = rows(hand);
    cost.photo = { assetId: 'a_gone', alt: 'Gone' };
    cost.clip = { assetId: 'a_room' };
    cost.guide = { type: 'page', target: 'p_gone' };
    cost.answer = [{ type: 'p', spans: [{ text: 'Guide', link: { type: 'document', target: 'a_room' } }] }];
    rows(hand)[1].photo = { assetId: 'd_guide', alt: 'A guide' };
    rows(hand)[1].clip = { assetId: 'r_gone' };
    const found = entryDiagnostics(hand).map((d) => [d.code, d.message, d.site]);
    // Each that leaves something showing nothing is an error.
    expect(new Set(entryDiagnostics(hand).map((d) => d.severity))).toEqual(new Set(['error']));
    expect(found).toEqual([
      [
        'LINK_BROKEN',
        'Services: “Painting”: Questions › Question 1 › Answer goes to a document that is no longer in Assets.',
        'values|faqs|i_cost|answer|a document that is no longer in Assets'
      ],
      [
        'ASSET_MISSING',
        'Services: “Painting”: Questions › Question 1 › Photo shows an image that is not in the library.',
        'values|faqs|i_cost|photo'
      ],
      [
        'LINK_BROKEN',
        'Services: “Painting”: Questions › Question 1 › Guide goes to a page that no longer exists.',
        'values|faqs|i_cost|guide|a page that no longer exists'
      ],
      [
        'ASSET_NOT_AUDIO',
        'Services: “Painting”: Questions › Question 1 › Clip plays “a_room”, which is a image, not a recording.',
        'values|faqs|i_cost|clip|a_room'
      ],
      [
        'ASSET_NOT_IMAGE',
        'Services: “Painting”: Questions › Question 2 › Photo shows “d_guide”, which is a document, not a picture.',
        'values|faqs|i_time|photo|d_guide'
      ],
      [
        'ASSET_MISSING',
        'Services: “Painting”: Questions › Question 2 › Clip plays a recording that is not in the library.',
        'values|faqs|i_time|clip'
      ]
    ]);
    // Each is the same problem however the rows are reordered.
    const moved = structuredClone(hand);
    (moved.collections.services.entries.en_paint.values.faqs as ListItem[]).reverse();
    expect(
      entryDiagnostics(moved)
        .map((d) => d.site)
        .sort()
    ).toEqual(found.map(([, , site]) => site).sort());
    // Each names the row by its place now.
    expect(entryDiagnostics(moved).find((d) => d.site === 'values|faqs|i_time|clip')?.message).toMatch(/Questions › Question 1 › Clip/);
  });

  it("reports a row's picture with no description of its own or from the library, unless it is decorative", () => {
    const s = run(
      studio(),
      { type: 'asset.add', asset: image('a_bare', '') },
      {
        type: 'entry.update',
        collectionId: 'services',
        entryId: 'en_paint',
        values: { faqs: [{ id: 'i_bare', question: 'Before?', photo: { assetId: 'a_bare', alt: '' } }] }
      }
    );
    expect(entryDiagnostics(s).map((d) => [d.code, d.severity, d.site])).toEqual([
      ['ALT_MISSING', 'warning', 'values|faqs|i_bare|photo|alt']
    ]);
    const decorative = run(s, {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: [{ id: 'i_bare', question: 'Before?', photo: { assetId: 'a_bare', alt: '', decorative: true } }] }
    });
    expect(entryDiagnostics(decorative)).toEqual([]);
    // A picture without words of its own shows the library's suggestion.
    const suggested = run(s, {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: [{ id: 'i_room', question: 'After?', photo: { assetId: 'a_room', alt: '' } }] }
    });
    expect(entryDiagnostics(suggested)).toEqual([]);
    // Nor one with words of its own.
    const described = run(s, {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: [{ id: 'i_bare', question: 'Before?', photo: { assetId: 'a_bare', alt: 'The bare wall' } }] }
    });
    expect(entryDiagnostics(described)).toEqual([]);
  });

  it('reports a section heading or a picture in a rich text cell, which the row leaves out, and reads damaged text without stopping', () => {
    const hand = structuredClone(studio());
    rows(hand)[0].answer = [{ type: 'image', assetId: 'a_room', alt: 'A room' }];
    expect(entryDiagnostics(hand).map((d) => [d.code, d.site])).toEqual([['FIELD_VALUE_INVALID', 'values|faqs']]);
    // A list block with a damaged item is read past, not tripped on.
    const damaged = structuredClone(studio());
    rows(damaged)[0].answer = [
      { type: 'ul', items: [null] },
      { type: 'ul', items: [[{ text: 'Guide', link: { type: 'document', target: 'd_guide' } }]] }
    ];
    rows(damaged)[0].guide = { type: 'none', target: '' };
    // The list item it can read still links to the document the website keeps.
    expect([...publishedGalleryFiles(damaged)]).toContain('static/assets/guide-1a2b3c4d.pdf');
    expect(() => publicationPlan(run(damaged, { type: 'page.update', pageId: 'pg_visit', draft: true } as EditOperation))).not.toThrow();
  });

  it("reports a broken link in a list cell's default on its collection", () => {
    const hand = structuredClone(studio());
    const f = hand.collections.services.settings.fields.faqs;
    if (f.type !== 'list') throw new Error('not a list');
    f.fields.guide.default = { type: 'entry', target: 'en_gone' };
    expect(
      validateState(hand)
        .filter((d) => d.owner?.kind === 'collection')
        .map((d) => [d.code, d.site])
    ).toEqual([['LINK_BROKEN', 'default|faqs|guide|an entry that no longer exists']]);
  });

  it('stops the website export on a published row linking to a draft, and not on a draft row', () => {
    const s = run(studio(), {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: [{ id: 'i_more', question: 'Plaster too?', guide: { type: 'entry', target: 'en_plaster' } }] }
    });
    const drafts = publicationPlan(s).draftLinks;
    expect(drafts).toEqual([
      {
        owner: { kind: 'entry', id: 'en_paint' },
        nodeId: '',
        label: 'Questions › Question 1 › Guide',
        key: 'list:faqs:i_more:guide',
        inText: false,
        entryId: 'en_plaster'
      }
    ]);
    expect(
      validateState(s)
        .filter((d) => d.code === 'LINK_TO_DRAFT')
        .map((d) => [d.owner, d.message])
    ).toEqual([
      [
        { kind: 'entry', id: 'en_paint' },
        'Painting (Services): “Questions › Question 1 › Guide” goes to Plastering (/services/plastering/), a draft the website leaves out. The website export stops until the link is changed or the entry is published.'
      ]
    ]);
    expect(draftLinksStop(s)?.message).toMatch(/^A published entry links to Plastering/);
    // A published entry of a collection without entry pages is the website's too.
    const listed = run(studio(), {
      type: 'collection.update',
      collectionId: 'services',
      pages: { detail: false, archive: false }
    } as EditOperation);
    expect(
      publicationPlan(run(listed, { type: 'page.update', pageId: 'pg_visit', draft: true } as EditOperation)).draftLinks.map((l) => [
        l.owner,
        l.pageId
      ])
    ).toEqual([[{ kind: 'entry', id: 'en_paint' }, 'pg_visit']]);
    // A link cell is found there too.
    const direct = run(
      listed,
      {
        type: 'entry.update',
        collectionId: 'services',
        entryId: 'en_paint',
        values: { faqs: [{ id: 'i_go', question: 'Where?', guide: { type: 'page', target: 'pg_visit' } }] }
      },
      { type: 'page.update', pageId: 'pg_visit', draft: true } as EditOperation
    );
    expect(publicationPlan(direct).draftLinks.map((l) => l.key)).toEqual(['list:faqs:i_go:guide']);
    // A heading in a cell's text, which the row leaves out, links nowhere.
    const heading = structuredClone(run(studio(), { type: 'page.update', pageId: 'pg_visit', draft: true } as EditOperation));
    rows(heading)[0].answer = [{ type: 'h2', spans: [{ text: 'Visit', link: { type: 'page', target: 'pg_visit' } }] }];
    expect(publicationPlan(heading).draftLinks).toEqual([]);
    // Published, the link goes somewhere; a draft's own rows are not the website's.
    expect(
      publicationPlan(run(s, { type: 'entry.update', collectionId: 'services', entryId: 'en_plaster', draft: false })).draftLinks
    ).toEqual([]);
    expect(
      publicationPlan(run(s, { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', draft: true })).draftLinks
    ).toEqual([]);
  });

  it("stops the export on a link in a published row's text to a draft page", () => {
    const s = studio();
    const page = otherPage(s);
    const drafted = run(s, { type: 'page.update', pageId: page.id, draft: true } as EditOperation);
    expect(publicationPlan(drafted).draftLinks).toEqual([
      {
        owner: { kind: 'entry', id: 'en_paint' },
        nodeId: '',
        label: 'Ask us (Questions › Question 1 › Answer)',
        key: 'list:faqs:i_cost:answer:0',
        inText: true,
        pageId: page.id
      }
    ]);
    // The same words in another row are named by that row.
    const twice = run(drafted, {
      type: 'entry.update',
      collectionId: 'services',
      entryId: 'en_paint',
      values: { faqs: [rows(drafted)[1], rows(drafted)[0]] }
    });
    expect(publicationPlan(twice).draftLinks.map((l) => l.label)).toEqual(['Ask us (Questions › Question 2 › Answer)']);
  });
});

describe("the website and a list field's rows", () => {
  it("keeps every file of each published entry's rows, responsive copies too, and none of a draft's", () => {
    const s = studio();
    expect([...publishedGalleryFiles(s)].sort()).toEqual([
      'static/assets/clip-1a2b3c4d.mp3',
      'static/assets/guide-1a2b3c4d.pdf',
      'static/assets/room-1a2b3c4d-480w.jpg',
      'static/assets/room-1a2b3c4d.jpg'
    ]);
    // Once Painting goes back to draft, none of its rows' files are the website's.
    expect(publishedGalleryFiles(run(s, { type: 'entry.update', collectionId: 'services', entryId: 'en_paint', draft: true })).size).toBe(
      0
    );
  });

  it("protects what a synced entry's rows use from an undo that would take it", () => {
    const before = structuredClone(studio());
    before.collections.services.settings.sourceId = 'src_feed';
    for (const [id, what] of [
      ['a_room', 'would take “a_room” from the library'],
      ['d_guide', 'would take “d_guide” from the library'],
      ['r_clip', 'would take “r_clip” from the library']
    ] as const) {
      const after = structuredClone(before);
      delete after.assets.assets[id];
      expect(syncedDependencyLoss(before, after)).toMatch(what);
    }
    const page = otherPage(before);
    const after = structuredClone(before);
    delete after.pages[page.id];
    expect(syncedDependencyLoss(before, after)).toMatch(/would remove a page “Painting” in the Services collection links to/);
    // A plain cell naming the same ID is no use of it.
    const plain = structuredClone(before);
    plain.collections.services.entries.en_paint.values.faqs = [{ id: 'i_plain', question: 'a_room' }] as never;
    const gone = structuredClone(plain);
    delete gone.assets.assets.a_room;
    expect(syncedDependencyLoss(plain, gone)).toBeNull();
  });
});
