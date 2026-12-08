import { describe, expect, it } from 'vitest';
import { createInvitation } from '../../src/shared/editorial/bootstrap';
import { issueBrief, type Brief, type SubmissionBody } from '../../src/shared/editorial/briefs';
import { fromBase64Url, newId, randomBytes, toBase64Url } from '../../src/shared/editorial/bytes';
import { decisionAuthorityProblem, sealDecision, sealSubmission, submissionDigest } from '../../src/shared/editorial/envelope';
import type { MailboxMessage, Receipt } from '../../src/shared/editorial/mailbox';
import { generateSigningKeyPair, signingKeyId, type SigningKeyPair } from '../../src/shared/editorial/signatures';
import type { SubmissionEnvelope } from '../../src/shared/editorial/wire';
import {
  changeCount,
  compareRevision,
  diffBlocks,
  diffSequence,
  diffText,
  type DiffRow,
  type DiffSection,
  type Revision
} from '../../src/shared/editorial/diff';
import { openForReview, type ReviewInput } from '../../relay/writer/review-open';
import { documentPageBrief, entryBody, makeWorld, NOW, pageCopyBrief, picture, type World } from './editorial-fixtures';
import { claimFor, frames64 } from './mailbox-fixtures';

/**
 * An Editor's review queue in the browser writer (relay/writer/), its pure parts: comparing a revision with what it is
 * reviewed against (diff.ts), and opening a submission the queue fetched only when the owner's records say this
 * Editor may (review-open.ts). The queue's screens and its decisions run in relay-writer-browser.test.ts.
 */

const same = (text: string) => ({ op: 'same', text });
const add = (text: string) => ({ op: 'add', text });
const del = (text: string) => ({ op: 'del', text });

/** Both sides of a comparison, read back from its operations. */
const sides = (ops: { op: string; text: string }[]) => [
  ops
    .filter((o) => o.op !== 'add')
    .map((o) => o.text)
    .join(''),
  ops
    .filter((o) => o.op !== 'del')
    .map((o) => o.text)
    .join('')
];

describe('comparing words', () => {
  it('marks only the words that changed, a rewritten phrase as one change', () => {
    expect(diffText('The gates opened at nine.', 'The gates opened at ten sharp.')).toEqual([
      same('The gates opened at '),
      del('nine'),
      add('ten sharp'),
      same('.')
    ]);
    expect(diffText('one two three', 'one four five three')).toEqual([same('one '), del('two'), add('four five'), same(' three')]);
    expect(diffText('', 'New')).toEqual([add('New')]);
    expect(diffText('Gone', '')).toEqual([del('Gone')]);
    expect(diffText('', '')).toEqual([]);
  });

  it('always reads back as both texts, whatever they are', () => {
    const words = ['a', 'b', 'c', 'the', ' ', '  ', ',', '.', '’', 'naïve', '😀', '\n'];
    let seed = 7;
    const pick = () => words[(seed = (seed * 1103515245 + 12345) % 2 ** 31) % words.length];
    for (let t = 0; t < 400; t++) {
      const a = Array.from({ length: t % 17 }, pick).join('');
      const b = Array.from({ length: (t * 7) % 19 }, pick).join('');
      expect(sides(diffText(a, b))).toEqual([a, b]);
    }
  });

  it('finds the shortest edit between two sequences, and gives up past its bound', () => {
    const steps = diffSequence(['a', 'b', 'c', 'a', 'b', 'b', 'a'], ['c', 'b', 'a', 'b', 'a', 'c'])!;
    expect(steps.filter((s) => s.op !== 'same')).toHaveLength(5);
    const long = Array.from({ length: 400 }, (_, i) => `w${i}`);
    expect(
      diffSequence(
        long,
        long.map((w) => `${w}x`),
        50
      )
    ).toBeNull();
    // The bound is the most edits it looks for: five edits are found within five, not within four.
    expect(diffSequence(['a', 'b', 'c'], ['x', 'y'], 5)).toHaveLength(5);
    expect(diffSequence(['a', 'b', 'c'], ['x', 'y'], 4)).toBeNull();
    // Only adding counts every token added against the bound too.
    expect(diffSequence([], ['a', 'b', 'c'], 3)).toHaveLength(3);
    expect(diffSequence([], ['a', 'b', 'c'], 2)).toBeNull();
    // Too different to compare in reasonable time: the whole of one removed, the whole of the other added.
    const many = Array.from({ length: 1000 }, (_, i) => `w${i}`);
    const [before, after] = [many.join(' '), many.map((w) => `${w}x`).join(' ')];
    expect(diffText(before, after)).toEqual([del(before), add(after)]);
    // A very long insertion is not a list of steps too long for the browser to handle.
    const appended = `Start.${' word'.repeat(200_000)}`;
    expect(sides(diffText('Start.', appended))).toEqual(['Start.', appended]);
  });
});

describe('comparing rich text', () => {
  const photo = (id: string) => `photo:${id}`;

  it('keeps what is the same, marks what was added or removed, and compares a block changed in place word by word', () => {
    const diff = diffBlocks(
      [
        { type: 'h2', spans: [{ text: 'Opening' }] },
        { type: 'p', spans: [{ text: 'The gates opened at nine.' }] },
        { type: 'p', spans: [{ text: 'Cut this.' }] },
        { type: 'hr' }
      ],
      [
        { type: 'h2', spans: [{ text: 'Opening' }] },
        { type: 'p', spans: [{ text: 'The gates opened at ten.' }] },
        { type: 'hr' },
        { type: 'p', spans: [{ text: 'A new ending.' }] }
      ],
      photo
    );
    expect(diff.map((d) => d.op)).toEqual(['same', 'change', 'del', 'same', 'add']);
    const changed = diff[1] as Extract<(typeof diff)[number], { op: 'change' }>;
    expect(changed.text).toEqual([same('The gates opened at '), del('nine'), add('ten'), same('.')]);
    expect(changed.retyped).toBe(false);
    expect(changed.formatting).toBe(false);
  });

  it('says when a block became another kind, was indented, gained a header row or changed its code language', () => {
    const [retyped] = diffBlocks([{ type: 'p', spans: [{ text: 'Title' }] }], [{ type: 'h2', spans: [{ text: 'Title' }] }], photo);
    expect(retyped).toMatchObject({ op: 'change', retyped: true, notes: [{ kind: 'type', was: 'p' }], text: [same('Title')] });
    const [indented] = diffBlocks(
      [{ type: 'ul', items: [[{ text: 'Tea' }]] }],
      [{ type: 'ul', items: [[{ text: 'Tea' }]], depth: 2 }],
      photo
    );
    expect(indented).toMatchObject({ op: 'change', retyped: false, notes: [{ kind: 'depth', was: 1, now: 2 }] });
    const [headed] = diffBlocks(
      [{ type: 'table', rows: [[[{ text: 'Day' }]], [[{ text: 'Monday' }]]] }],
      [{ type: 'table', head: true, rows: [[[{ text: 'Day' }]], [[{ text: 'Monday' }]]] }],
      photo
    );
    expect(headed).toMatchObject({ op: 'change', retyped: false, notes: [{ kind: 'header', now: true }] });
    const [code] = diffBlocks(
      [{ type: 'pre', lang: 'js', spans: [{ text: 'go()' }] }],
      [{ type: 'pre', lang: 'ts', spans: [{ text: 'go()' }] }],
      photo
    );
    expect(code).toMatchObject({ op: 'change', formatting: false, notes: [{ kind: 'language', was: 'js', now: 'ts' }] });
  });

  it('says when formatting or a link changed, with the words or without them', () => {
    const p = (...spans: { text: string; strong?: boolean; link?: { type: 'url'; target: string } }[]) => [{ type: 'p' as const, spans }];
    const [linked] = diffBlocks(
      p({ text: 'Read more' }),
      p({ text: 'Read more', link: { type: 'url', target: 'https://example.com/' } }),
      photo
    );
    expect(linked).toMatchObject({ op: 'change', formatting: true, text: [same('Read more')] });
    const [bolded] = diffBlocks(p({ text: 'Read more' }), p({ text: 'Read more', strong: true }), photo);
    expect(bolded).toMatchObject({ op: 'change', formatting: true, text: [same('Read more')] });
    // The words and where their link goes changed together: both are shown.
    const [both] = diffBlocks(
      p({ text: 'See ' }, { text: 'the guide', link: { type: 'url', target: 'https://a.example/' } }),
      p({ text: 'See ' }, { text: 'our guide', link: { type: 'url', target: 'https://b.example/' } }),
      photo
    );
    expect(both).toMatchObject({ op: 'change', formatting: true, text: [same('See '), del('the'), add('our'), same(' guide')] });
    // Only plain words changed: nothing more to say.
    const [words] = diffBlocks(
      p({ text: 'Open at nine ' }, { text: 'daily', strong: true }),
      p({ text: 'Open at ten ' }, { text: 'daily', strong: true }),
      photo
    );
    expect(words).toMatchObject({ op: 'change', formatting: false });
    // A link moved from one of two like words to the other: the words read the same, the link is elsewhere.
    const url = { type: 'url' as const, target: 'https://example.com/' };
    const [moved] = diffBlocks(
      p({ text: 'Read', link: url }, { text: ' or Read' }),
      p({ text: 'Read or ' }, { text: 'Read', link: url }),
      photo
    );
    expect(moved).toMatchObject({ op: 'change', formatting: true, text: [same('Read or Read')] });
    // The same words, linked somewhere else.
    const [retargeted] = diffBlocks(
      p({ text: 'Read', link: url }),
      p({ text: 'Read', link: { ...url, target: 'https://b.example/' } }),
      photo
    );
    expect(retargeted).toMatchObject({ op: 'change', formatting: true, text: [same('Read')] });
    // Words added beside a link that stayed: only the words are news.
    const [beside] = diffBlocks(
      p({ text: 'Read', link: url }, { text: ' more' }),
      p({ text: 'Do read ' }, { text: 'Read', link: url }, { text: ' more' }),
      photo
    );
    expect(beside).toMatchObject({ op: 'change', formatting: false });
  });

  it('compares a list’s items, a table’s cells and a picture’s file and caption', () => {
    const [list] = diffBlocks(
      [{ type: 'ul', items: [[{ text: 'Tea' }], [{ text: 'Cake' }]] }],
      [{ type: 'ul', items: [[{ text: 'Tea' }], [{ text: 'Scones' }], [{ text: 'Jam' }]] }],
      photo
    );
    expect(list.op).toBe('change');
    expect((list as { items: { op: string }[] }).items.map((i) => i.op)).toEqual(['same', 'change', 'add']);
    const [table] = diffBlocks(
      [{ type: 'table', rows: [[[{ text: 'a' }], [{ text: 'b' }]]] }],
      [{ type: 'table', rows: [[[{ text: 'a' }], [{ text: 'c' }]]] }],
      photo
    );
    expect((table as { cells: unknown }).cells).toMatchObject([
      [
        { text: [same('a')], formatting: false },
        { text: [del('b'), add('c')], formatting: false }
      ]
    ]);
    // The same attachment ID holding another file is another picture, its caption the same.
    const image = { type: 'image' as const, image: { source: { attachmentId: newId() }, alt: 'Hall' }, caption: 'Morning' };
    const [kept] = diffBlocks([image], [image], () => 'photo:same');
    expect(kept.op).toBe('same');
    const [swapped] = diffBlocks(
      [image],
      [image],
      () => 'photo:old',
      () => 'photo:new'
    );
    expect(swapped).toMatchObject({ op: 'change', picture: true, text: [same('Morning')] });
    // The same file with another caption: the picture is the same.
    const [recaptioned] = diffBlocks([image], [{ ...image, caption: 'Noon' }], () => 'photo:same');
    expect(recaptioned).toMatchObject({ op: 'change', picture: false, text: [del('Morning'), add('Noon')] });
  });
});

/** The world's brief with more fields: values that read alike, false and zero, a link and a gallery. */
async function widerBrief(world: World): Promise<Brief> {
  if (world.brief.target !== 'entry') throw new Error('An entry brief was expected.');
  const { baseSalt: _salt, baseDigest: _digest, ...brief } = world.brief;
  return issueBrief({
    ...brief,
    fields: [
      ...brief.fields,
      { name: 'featured', label: 'Featured', kind: 'boolean' },
      { name: 'guests', label: 'Guests', kind: 'number', min: 0 },
      {
        name: 'seeAlso',
        label: 'See also',
        kind: 'reference',
        collectionId: 'posts',
        choices: [
          { entryId: 'en_aaaa1111', label: 'Open day' },
          { entryId: 'en_bbbb2222', label: 'Open day' }
        ]
      },
      { name: 'more', label: 'More', kind: 'link' },
      { name: 'pictures', label: 'Pictures', kind: 'gallery' }
    ]
  });
}

/** The world's entry, its custom values changed, as a revision with no photos. */
function withValues(world: World, values: Record<string, unknown>): Revision {
  const body = entryBody(world, []);
  if (body.target === 'entry') body.draft.values = { ...body.draft.values, ...values };
  return { body, photos: [] };
}

const rows = (sections: DiffSection[]): Record<string, DiffRow> =>
  Object.fromEntries(sections.flatMap((s) => s.rows.map((r) => [`${s.title}/${r.label}`, r])));
const changed = (sections: DiffSection[]) => sections.flatMap((s) => s.rows.filter((r) => r.changed).map((r) => `${s.title}/${r.label}`));

describe('comparing a revision', () => {
  it('lists every field of an entry against its brief, marking what changed and keeping false and zero as values', async () => {
    const world = await makeWorld();
    const attachmentId = newId();
    const body = entryBody(world, [{ attachmentId, kind: 'png', bytes: 100 }]);
    const revision: Revision = { body, photos: [{ attachmentId, name: 'photo-0.png', key: 'photo:aaa' }] };
    const sections = compareRevision(world.brief, null, revision);
    expect(sections.map((s) => s.title)).toEqual(['Entry', 'Posts details', 'Search engines', 'Photos attached']);
    const all = rows(sections);
    expect(all['Entry/Title']).toMatchObject({ changed: true, value: { kind: 'text', ops: [add('Spring open day')] } });
    expect(all['Entry/Byline'].value).toEqual({ kind: 'text', ops: [add('Guest Writer, Jane Doe')] });
    expect(all['Entry/Categories'].value).toEqual({ kind: 'text', ops: [add('News, Events')] });
    expect(all['Entry/Tags'].changed).toBe(false);
    expect(all['Entry/Featured image']).toMatchObject({ changed: true, value: { kind: 'image', after: { source: { attachmentId } } } });
    expect(all['Posts details/Tone'].value).toEqual({ kind: 'text', ops: [add('Warm')] });
    expect(all['Posts details/Related'].value).toEqual({ kind: 'text', ops: [add('Last year')] });
    expect(all['Posts details/Key facts, Free entry: Text'].value).toEqual({ kind: 'text', ops: [add('Free entry')] });
    expect(all['Posts details/Hero'].changed).toBe(false);
    expect(all['Photos attached/photo-0.png']).toMatchObject({ changed: true, value: { before: null } });

    // Against itself, nothing changed; a later revision shows only what it changed.
    expect(changeCount(compareRevision(world.brief, revision, revision))).toBe(0);
    const rated = structuredClone(body);
    if (rated.target === 'entry') rated.draft.values.rating = 5;
    const next: Revision = { body: rated, photos: revision.photos };
    expect(changed(compareRevision(world.brief, revision, next))).toEqual(['Posts details/Rating']);
    expect(rows(compareRevision(world.brief, revision, next))['Posts details/Rating'].value).toEqual({
      kind: 'text',
      ops: [del('4'), add('5')]
    });
  });

  it('shows a change in a value that reads as the one before did, and keeps false and zero as values', async () => {
    const world = await makeWorld();
    const brief = await widerBrief(world);
    const first = withValues(world, {
      featured: true,
      guests: 5,
      seeAlso: 'en_aaaa1111',
      more: { type: 'url', target: 'https://example.com/' }
    });
    const second = withValues(world, {
      featured: false,
      guests: 0,
      seeAlso: 'en_bbbb2222',
      more: { type: 'url', target: 'https://example.com/', newTab: true }
    });
    const sections = compareRevision(brief, first, second);
    expect(changed(sections)).toEqual(['Posts details/Featured', 'Posts details/Guests', 'Posts details/See also', 'Posts details/More']);
    const all = rows(sections);
    expect(all['Posts details/Featured'].value).toEqual({ kind: 'text', ops: [del('Yes'), add('No')] });
    expect(all['Posts details/Guests'].value).toEqual({ kind: 'text', ops: [del('5'), add('0')] });
    expect(all['Posts details/More'].value).toEqual({ kind: 'text', ops: [same('https://example.com/'), add(', opens in a new tab')] });
    // Two entries of one name, told apart by which each is.
    expect(sides((all['Posts details/See also'].value as { ops: { op: string; text: string }[] }).ops)).toEqual([
      'en_aaaa1111',
      'en_bbbb2222'
    ]);
    // From nothing to false or zero is a value given; from nothing to an empty string is still nothing.
    const fromBrief = rows(compareRevision(brief, null, withValues(world, { featured: false, guests: 0 })));
    expect(fromBrief['Posts details/Featured']).toMatchObject({ changed: true, value: { ops: [add('No')] } });
    expect(fromBrief['Posts details/Guests']).toMatchObject({ changed: true, value: { ops: [add('0')] } });
    expect(changed(compareRevision(brief, withValues(world, { subtitle: '' }), withValues(world, { subtitle: undefined })))).toEqual([]);
  });

  it('shows items added, removed or moved in a gallery or a list, though no value of their own changed', async () => {
    const world = await makeWorld();
    const brief = await widerBrief(world);
    const hall = { id: 'g1', image: { source: { assetId: 'as_hall' }, alt: 'Hall' }, caption: 'Hall' };
    const gate = { id: 'g2', image: { source: { assetId: 'as_gate' }, alt: 'Gate' }, caption: 'Gate' };
    const facts = [
      { id: 'f1', values: { text: 'Free entry' } },
      { id: 'f2', values: { text: 'Cake' } }
    ];
    const first = withValues(world, { pictures: [hall, gate], facts });
    // The photos swapped, and a row added with nothing in it yet.
    const second = withValues(world, { pictures: [gate, hall], facts: [...facts, { id: 'f3', values: {} }] });
    const sections = compareRevision(brief, first, second);
    expect(changed(sections)).toEqual(['Posts details/Key facts, fact rows in order', 'Posts details/Pictures, photos in order']);
    const all = rows(sections);
    expect(all['Posts details/Key facts, fact rows in order'].value).toEqual({
      kind: 'text',
      ops: [same('Free entry, Cake'), add(', Fact 3')]
    });
    expect(sides((all['Posts details/Pictures, photos in order'].value as { ops: { op: string; text: string }[] }).ops)).toEqual([
      'Hall, Gate',
      'Gate, Hall'
    ]);
    // Unmoved, nothing is said of their order.
    expect(changed(compareRevision(brief, first, first))).toEqual([]);

    // Photos with no caption or description, or one caption twice: each keeps one name, on both sides, as it moves.
    const plain = (id: string, assetId: string, caption = '') => ({ id, image: { source: { assetId }, alt: '' }, caption });
    const [a, b] = [plain('g1', 'as_a'), plain('g2', 'as_b')];
    const unnamed = compareRevision(brief, withValues(world, { pictures: [a, b] }), withValues(world, { pictures: [b, a] }));
    expect(changed(unnamed)).toEqual(['Posts details/Pictures, photos in order']);
    expect(sides((rows(unnamed)['Posts details/Pictures, photos in order'].value as { ops: { op: string; text: string }[] }).ops)).toEqual([
      'Photo 1, Photo 2',
      'Photo 2, Photo 1'
    ]);
    expect(Object.keys(rows(unnamed))).toEqual(
      expect.arrayContaining(['Posts details/Pictures, Photo 1', 'Posts details/Pictures, Photo 2'])
    );
    const [c, d] = [plain('g1', 'as_a', 'Hall'), plain('g2', 'as_b', 'Hall')];
    const alike = rows(compareRevision(brief, withValues(world, { pictures: [c, d] }), withValues(world, { pictures: [d, c] })));
    expect(sides((alike['Posts details/Pictures, photos in order'].value as { ops: { op: string; text: string }[] }).ops)).toEqual([
      'Hall (1), Hall (2)',
      'Hall (2), Hall (1)'
    ]);
    // A name made up never reads as another item's own: here one photo is captioned “Hall (1)”, another “Photo 1”.
    const e = plain('g3', 'as_c', 'Hall (1)');
    const order = (pictures: unknown[], later: unknown[]) =>
      sides(
        (
          rows(compareRevision(brief, withValues(world, { pictures }), withValues(world, { pictures: later })))[
            'Posts details/Pictures, photos in order'
          ].value as { ops: { op: string; text: string }[] }
        ).ops
      );
    expect(order([c, d, e], [e, d, c])).toEqual(['Hall (2), Hall (3), Hall (1)', 'Hall (1), Hall (3), Hall (2)']);
    const f = plain('g4', 'as_d', 'Photo 1');
    expect(order([a, f], [f, a])).toEqual(['Photo 2, Photo 1', 'Photo 1, Photo 2']);
  });

  it('counts a second copy of one photo as a photo added, and one copy fewer as a photo removed', async () => {
    const world = await makeWorld();
    const body = entryBody(world, []);
    const one: Revision = { body, photos: [{ attachmentId: newId(), name: 'hall.jpg', key: 'photo:hall' }] };
    const two: Revision = { body, photos: [...one.photos, { attachmentId: newId(), name: 'hall copy.jpg', key: 'photo:hall' }] };
    expect(changed(compareRevision(world.brief, one, two))).toEqual(['Photos attached/hall copy.jpg']);
    expect(changed(compareRevision(world.brief, two, one))).toEqual(['Photos attached/hall copy.jpg']);
    expect(rows(compareRevision(world.brief, two, one))['Photos attached/hall copy.jpg'].value).toMatchObject({ after: null });
    // The first copy dropped and the second kept: the first is the one removed.
    const second: Revision = { body, photos: [two.photos[1]] };
    expect(changed(compareRevision(world.brief, two, second))).toEqual(['Photos attached/hall.jpg']);
    expect(rows(compareRevision(world.brief, two, second))['Photos attached/hall copy.jpg']).toMatchObject({
      changed: false,
      value: { before: { source: { attachmentId: two.photos[1].attachmentId } } }
    });
  });

  it('tells a new file under a photo’s old ID from the same file kept', async () => {
    const world = await makeWorld();
    const attachmentId = newId();
    const body = entryBody(world, [{ attachmentId, kind: 'png', bytes: 100 }]);
    const first: Revision = { body, photos: [{ attachmentId, name: 'photo-0.png', key: 'photo:one' }] };
    const kept: Revision = { body, photos: [{ attachmentId, name: 'photo-0.png', key: 'photo:one' }] };
    const replaced: Revision = { body, photos: [{ attachmentId, name: 'photo-0.png', key: 'photo:two' }] };
    expect(changed(compareRevision(world.brief, first, kept))).toEqual([]);
    const swapped = compareRevision(world.brief, first, replaced);
    expect(changed(swapped)).toEqual(['Entry/Body', 'Entry/Featured image', 'Photos attached/photo-0.png', 'Photos attached/photo-0.png']);
    // In the body, the picture block itself is the one changed, its caption kept.
    const blocks = (rows(swapped)['Entry/Body'].value as { blocks: { op: string }[] }).blocks;
    expect(blocks.filter((b) => b.op !== 'same')).toMatchObject([{ op: 'change', picture: true, text: [same('Morning')] }]);
    expect(rows(swapped)['Entry/Featured image'].value).toMatchObject({
      before: { source: { attachmentId } },
      after: { source: { attachmentId } }
    });
  });

  it('lays a prose page’s rewritten regions over its brief, so a later revision that leaves one out shows it restored', async () => {
    const brief = await documentPageBrief();
    const base = {
      v: 1 as const,
      target: 'document-page' as const,
      assignmentId: brief.assignmentId,
      baseDigest: brief.baseDigest,
      attachments: []
    };
    const first: SubmissionBody = {
      ...base,
      draft: {
        title: 'Privacy',
        routeHint: '/privacy-policy',
        seo: { title: 'Privacy', description: '' },
        regions: [{ regionId: 'body', blocks: [{ type: 'p', spans: [{ text: 'We keep nothing.' }] }] }]
      }
    };
    const second: SubmissionBody = { ...first, draft: { ...first.draft, title: 'Your privacy', regions: [] } } as SubmissionBody;
    const vsBrief = compareRevision(brief, null, { body: first, photos: [] });
    expect(changed(vsBrief)).toEqual(['Page/Policy text']);
    const region = rows(vsBrief)['Page/Policy text'].value as { kind: 'rich'; blocks: { op: string; text?: unknown }[] };
    expect(region.blocks).toMatchObject([{ op: 'change', text: [same('We keep '), del('little'), add('nothing'), same('.')] }]);
    const vsFirst = compareRevision(brief, { body: first, photos: [] }, { body: second, photos: [] });
    expect(changed(vsFirst)).toEqual(['Page/Title', 'Page/Policy text']);
    // The region left out reads as the brief had it again.
    expect((rows(vsFirst)['Page/Policy text'].value as { blocks: unknown }).blocks).toMatchObject([
      { op: 'change', text: [same('We keep '), del('nothing'), add('little'), same('.')] }
    ]);
  });

  it('compares a page’s copy field by field, section by section', async () => {
    const brief = await pageCopyBrief();
    const body: SubmissionBody = {
      v: 1,
      target: 'page-copy',
      assignmentId: brief.assignmentId,
      baseDigest: brief.baseDigest,
      attachments: [],
      draft: { changes: [{ fieldId: 'f1', value: 'Welcome home' }] }
    };
    const sections = compareRevision(brief, null, { body, photos: [] });
    expect(sections.map((s) => s.title)).toEqual(['Hero']);
    expect(rows(sections)['Hero/Heading']).toMatchObject({ changed: true, value: { kind: 'text', ops: [same('Welcome'), add(' home')] } });
    // A revision that drops a change puts the field back as the brief had it.
    const dropped = compareRevision(brief, { body, photos: [] }, { body: { ...body, draft: { changes: [] } }, photos: [] });
    expect(changeCount(dropped)).toBe(1);
    expect(rows(dropped)['Hero/Heading'].value).toEqual({ kind: 'text', ops: [same('Welcome'), del(' home')] });
  });

  it('compares a worksheet’s rich text, pictures and table cells', async () => {
    const brief = (await issueBrief({
      v: 1,
      assignmentId: newId(),
      target: 'page-copy',
      title: 'About page',
      instructions: '',
      pageId: 'pg_about',
      pageTitle: 'About',
      sections: [
        {
          sectionId: 's1',
          label: 'Story',
          fields: [
            {
              fieldId: 'r1',
              kind: 'richtext',
              label: 'Story',
              value: [{ type: 'p', spans: [{ text: 'Founded in 1990.' }] }],
              locator: { at: 'node', nodeId: 'n1' }
            },
            {
              fieldId: 'i1',
              kind: 'image',
              label: 'Portrait',
              value: { source: { assetId: 'as_1' }, alt: 'Founder' },
              locator: { at: 'prop', nodeId: 'n2', prop: 'image' }
            },
            {
              fieldId: 'c1',
              kind: 'cell',
              label: 'Price',
              value: [{ text: '$10' }],
              locator: { at: 'table-cell', nodeId: 'n3', prop: 'rows', rowId: 'r1', columnId: 'c1' }
            }
          ]
        }
      ]
    })) as Brief;
    const body: SubmissionBody = {
      v: 1,
      target: 'page-copy',
      assignmentId: brief.assignmentId,
      baseDigest: brief.baseDigest,
      attachments: [],
      draft: {
        changes: [
          { fieldId: 'r1', value: [{ type: 'p', spans: [{ text: 'Founded in 1991.' }] }] },
          { fieldId: 'i1', value: { source: { assetId: 'as_1' }, alt: 'Our founder' } },
          { fieldId: 'c1', value: [{ text: '$12', link: { type: 'url', target: 'https://shop.example/' } }] }
        ]
      }
    };
    const all = rows(compareRevision(brief, null, { body, photos: [] }));
    expect(all['Story/Story']).toMatchObject({
      changed: true,
      value: { kind: 'rich', blocks: [{ op: 'change', text: [same('Founded in '), del('1990'), add('1991'), same('.')] }] }
    });
    expect(all['Story/Portrait']).toMatchObject({
      changed: true,
      value: { kind: 'image', before: { alt: 'Founder' }, after: { alt: 'Our founder' } }
    });
    expect(all['Story/Price']).toMatchObject({
      changed: true,
      value: { kind: 'rich', blocks: [{ op: 'change', formatting: true, text: [same('$'), del('10'), add('12')] }] }
    });
  });
});

// ---- Opening what the queue fetched ----

/**
 * The writer's grant as the owner registered it and its link bound the writer's device: what the mailbox serves. With
 * `signedBy`, a registration of the same grant signed by another key, as no one but the owner should be able to make.
 */
async function writerProof(world: World, signedBy?: SigningKeyPair) {
  const invitation = signedBy
    ? { ...world.writer.invitation, owner: { ...world.writer.invitation.owner, signingKey: signedBy.publicKey } }
    : world.writer.invitation;
  const { fragment, header, registration } = await createInvitation(invitation, signedBy ?? world.owner.signing);
  const claim = await claimFor(
    fragment,
    {
      v: 1,
      mailboxId: world.mailboxId,
      grantId: header.grant.grantId,
      generation: header.grant.generation,
      lookupId: header.lookupId,
      inviteDigest: registration.inviteDigest,
      nonce: toBase64Url(randomBytes(32)),
      challengeExpiresAt: NOW + 60_000
    },
    world.writer.device
  );
  return { registration, claim };
}

/** A PNG whose header says it is `width` by `height`, `length` bytes in all: what a page checks before showing one. */
function png(width: number, height: number, length = 300_000, seed = 1): Uint8Array<ArrayBuffer> {
  const out = picture('png', length, seed);
  const view = new DataView(out.buffer);
  const ascii = (at: number, text: string) =>
    out.set(
      [...text].map((c) => c.charCodeAt(0)),
      at
    );
  view.setUint32(8, 13);
  ascii(12, 'IHDR');
  view.setUint32(16, width);
  view.setUint32(20, height);
  view.setUint32(33, 0);
  ascii(37, 'IDAT');
  return out;
}

/**
 * A submission as the review queue fetches it, with its photos. `sealWith` seals it under another copy of the writer's
 * invitation than the one the owner registered (another set of reviewers), as only a misbehaving writer would.
 */
async function fetched(world: World, options: { pictures?: Uint8Array<ArrayBuffer>[]; sealWith?: World['writer']['invitation'] } = {}) {
  const photos = (options.pictures ?? [png(640, 480)]).map((bytes) => ({ attachmentId: newId(), bytes }));
  const sealed = await sealSubmission({
    invitation: options.sealWith ?? world.writer.invitation,
    assignmentId: world.brief.assignmentId,
    device: world.writer.device,
    body: entryBody(
      world,
      photos.map((p) => ({ attachmentId: p.attachmentId, kind: 'png' as const, bytes: p.bytes.length }))
    ),
    attachments: photos,
    now: NOW
  });
  const receipt: Receipt = {
    kind: 'submission',
    messageId: sealed.envelope.context.submissionId,
    digest: await submissionDigest(sealed.envelope),
    seq: 3,
    acceptedAt: NOW,
    expiresAt: NOW + 30 * 86_400_000
  };
  const message: MailboxMessage = { receipt, envelope: sealed.envelope, body: frames64(sealed.body), signer: await writerProof(world) };
  const chunks = new Map(sealed.envelope.attachments.map((a, i) => [a.attachmentId, sealed.attachments[i]]));
  const input: ReviewInput = {
    invitation: world.editor.invitation,
    listed: receipt,
    message,
    reader: world.editor.reader.keyPair,
    chunk: async (attachmentId, index) => chunks.get(attachmentId)?.[index] ?? null
  };
  return { input, sealed, photos };
}

describe('opening a submission for review', () => {
  it('opens one sealed to the Editor for a brief it reviews, from a writer the owner registered, photos and all', async () => {
    const world = await makeWorld({ certified: true });
    const { input, photos } = await fetched(world);
    const opened = await openForReview(input);
    if (!opened.ok) throw new Error(opened.problem);
    expect(opened.value.body.target).toBe('entry');
    expect(opened.value.writer.scope.grantId).toBe(world.writer.scope.grantId);
    expect(opened.value.writer.encryptionKey).toBe(world.writer.publicKey);
    expect(opened.value.brief.assignmentId).toBe(world.brief.assignmentId);
    expect(Buffer.from(opened.value.attachments[0].bytes).equals(Buffer.from(photos[0].bytes))).toBe(true);
  });

  it('refuses one outside the Editor’s briefs, not naming it, not sealed to it, or not as listed, before fetching a photo', async () => {
    const world = await makeWorld({ certified: true });
    const { input } = await fetched(world);
    let fetchedChunks = 0;
    const counting = {
      ...input,
      chunk: async (id: string, i: number) => {
        fetchedChunks++;
        return input.chunk(id, i);
      }
    };
    // Lasting when it follows from the listed submission itself; otherwise the mailbox may answer better next time.
    const refused = async (change: Partial<ReviewInput>, problem: RegExp, lasting: boolean) => {
      const outcome = await openForReview({ ...counting, ...change });
      expect(outcome).toMatchObject({ ok: false, reason: 'refused', problem: expect.stringMatching(problem), lasting });
    };
    const editorScope = world.editor.invitation.grant.scope;
    const asEditor = (scope: typeof editorScope) => ({ ...world.editor.invitation, grant: { ...world.editor.invitation.grant, scope } });

    // A brief this Editor does not review, or the same assignment issued again on another base.
    await refused({ invitation: { ...world.editor.invitation, reviewing: [] } }, /does not review/, true);
    const other = { ...world.brief, baseDigest: toBase64Url(randomBytes(32)) };
    await refused({ invitation: { ...world.editor.invitation, reviewing: [other] } }, /does not review/, true);
    // Another Editor grant, or another generation or key of this one: not the reviewer the owner named.
    await refused({ invitation: asEditor({ ...editorScope, grantId: newId() }) }, /did not name this link/, true);
    await refused({ invitation: asEditor({ ...editorScope, generation: 2 }) }, /did not name this link/, true);
    await refused({ invitation: asEditor({ ...editorScope, keyId: toBase64Url(randomBytes(32)) }) }, /did not name this link/, true);
    // A writer the owner never registered: the registration is signed by another key.
    await refused(
      { message: { ...input.message, signer: await writerProof(world, await generateSigningKeyPair()) } },
      /not one the site owner registered/,
      false
    );
    await refused({ message: { ...input.message, signer: null } }, /not one the site owner registered/, false);
    // Another message than the one listed, or one whose envelope is not the one the receipt names.
    await refused({ listed: { ...input.listed, seq: input.listed.seq + 1 } }, /another message/, false);
    await refused({ listed: { ...input.listed, messageId: newId() } }, /another message/, false);
    await refused({ listed: { ...input.listed, digest: toBase64Url(randomBytes(32)) } }, /another message/, false);
    const elsewhere = toBase64Url(randomBytes(32));
    await refused(
      {
        listed: { ...input.listed, digest: elsewhere },
        message: { ...input.message, receipt: { ...input.message.receipt, digest: elsewhere } }
      },
      /not one the writer’s device signed/,
      false
    );
    // A link that is not an Editor's opens nothing for review.
    await refused({ invitation: world.writer.invitation }, /not an Editor/, true);
    expect(fetchedChunks).toBe(0);
  });

  it('refuses a submission whose writer’s grant does not name the Editor, or that is not sealed to it', async () => {
    const world = await makeWorld({ certified: true });
    // Sealed by a writer who left the Editor out, though the owner named it: no key for it to open.
    const unsealed = structuredClone(world.writer.invitation);
    unsealed.assignments[0].reviewers = [];
    const left = await fetched(world, { sealWith: unsealed });
    expect(await openForReview(left.input)).toMatchObject({
      ok: false,
      reason: 'refused',
      problem: expect.stringMatching(/not sealed to this link/),
      lasting: true
    });
    // Sealed to the Editor and to a reader the owner never named as well.
    const widened = structuredClone(world.writer.invitation);
    widened.assignments[0].reviewers.push({ grantId: newId(), generation: 1, encryptionKey: world.writer.publicKey });
    const extra = await fetched(world, { sealWith: widened });
    expect(await openForReview(extra.input)).toMatchObject({
      ok: false,
      reason: 'refused',
      problem: expect.stringMatching(/not sealed to exactly the recipients/),
      lasting: true
    });
    // The writer's assignment names no reviewer, so its submission is sealed to the owner alone.
    world.writer.scope.assignments[0].reviewers = [];
    world.writer.invitation.assignments[0].reviewers = [];
    const { input } = await fetched(world);
    expect(await openForReview(input)).toMatchObject({
      ok: false,
      reason: 'refused',
      problem: expect.stringMatching(/did not name this link/)
    });
  });

  it('refuses a photo too large to show without running this browser out of memory', async () => {
    const world = await makeWorld({ certified: true });
    // At the writer's own limit, 24 million pixels, it opens; one row more, and any later photo, is checked too.
    const { input: atLimit } = await fetched(world, { pictures: [png(6000, 4000)] });
    expect(await openForReview(atLimit)).toMatchObject({ ok: true });
    const { input } = await fetched(world, { pictures: [png(640, 480), png(6000, 4001, 300_000, 2)] });
    expect(await openForReview(input)).toMatchObject({
      ok: false,
      reason: 'refused',
      problem: expect.stringMatching(/photo-1.png is not a picture this page can show/),
      lasting: true
    });
  });

  it('stops, to be tried again, when a photo’s part cannot be fetched (the owner collected it meanwhile)', async () => {
    const world = await makeWorld({ certified: true });
    const { input } = await fetched(world);
    for (const missing of [0, 1]) {
      const outcome = await openForReview({ ...input, chunk: async (id, i) => (i === missing ? null : input.chunk(id, i)) });
      expect(outcome).toMatchObject({ ok: false, reason: 'unavailable' });
    }
  });

  it('refuses a damaged photo or body even when the envelope checks out', async () => {
    const world = await makeWorld({ certified: true });
    const { input, sealed } = await fetched(world);
    const flipped = new Uint8Array(sealed.attachments[0][0]);
    flipped[5] ^= 1;
    // A damaged part may be the mailbox's answer rather than the submission: it is tried again next time.
    expect(await openForReview({ ...input, chunk: async (id, i) => (i === 0 ? flipped : input.chunk(id, i)) })).toMatchObject({
      ok: false,
      reason: 'refused',
      lasting: false
    });
    const body = [...input.message.body];
    const bytes = fromBase64Url(body[0])!;
    bytes[3] ^= 1;
    body[0] = toBase64Url(bytes);
    let fetchedChunks = 0;
    const counting = async (id: string, i: number) => {
      fetchedChunks++;
      return input.chunk(id, i);
    };
    // A damaged body is refused before any photo is fetched for it.
    expect(await openForReview({ ...input, message: { ...input.message, body }, chunk: counting })).toMatchObject({
      ok: false,
      reason: 'refused',
      problem: expect.stringMatching(/damaged/),
      lasting: false
    });
    expect(fetchedChunks).toBe(0);
  });

  it('signs an approval for exactly the revision reviewed: it never stands for a later one', async () => {
    const world = await makeWorld({ certified: true });
    const first = await sealSubmission({
      invitation: world.writer.invitation,
      assignmentId: world.brief.assignmentId,
      device: world.writer.device,
      body: entryBody(world, []),
      attachments: [],
      now: NOW
    });
    const edited = entryBody(world, []);
    if (edited.target === 'entry') edited.draft.title = 'Spring open day, revised';
    const later = await sealSubmission({
      invitation: world.writer.invitation,
      assignmentId: world.brief.assignmentId,
      device: world.writer.device,
      body: edited,
      attachments: [],
      now: NOW + 1
    });
    const approval = await sealDecision({
      mailboxId: world.mailboxId,
      signer: { kind: 'grant', grantId: world.editor.scope.grantId, generation: 1, device: world.editor.device },
      subject: { submissionId: first.envelope.context.submissionId, envelopeDigest: await submissionDigest(first.envelope) },
      ownerKey: world.owner.publicKey,
      writer: { grantId: world.writer.scope.grantId, generation: 1, encryptionKey: world.writer.publicKey },
      body: { v: 1, decision: 'accept' }
    });
    const ownerKeyId = (world.owner.reader.recipient as { keyId: string }).keyId;
    const ownerSigningKeyId = await signingKeyId(world.owner.signing.publicKey);
    const check = (subject: SubmissionEnvelope) =>
      decisionAuthorityProblem(approval.envelope, subject, {
        ownerSigningKeyId,
        ownerKeyId,
        subjectGrant: world.writer.scope,
        signerGrant: world.editor.scope
      });
    expect(await check(first.envelope)).toBeNull();
    expect(await check(later.envelope)).toMatch(/another submission/);
    // Nor for the same submission with anything about it changed: its digest is another.
    const altered = { ...first.envelope, context: { ...first.envelope.context, createdAt: first.envelope.context.createdAt + 1 } };
    expect(await check(altered)).toMatch(/another version/);
  });
});
