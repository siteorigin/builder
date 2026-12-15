/**
 * Collection entry briefs and the proposals that answer them (#4336): a brief offers only the collection's writable
 * fields, its allowed terms and credits, and for an assigned revision the entry as it is, with a base digest that
 * stays the same until something it shows changes; a proposal is read three ways (what the writer started from, what
 * the entry holds now, what they propose), so a change the host made elsewhere is kept, one to the same place is a
 * conflict, and one already landed lands no second time. Only the main process's grant lands it, and only the one entry.
 */
import { describe, expect, it } from 'vitest';
import type { EntryDoc, ProjectState, RichText } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { newId, toBase64Url, randomBytes } from '@shared/editorial/bytes';
import { BRIEF_SCHEMA, checkBriefDigest, type EntryBrief, type EntryDraft } from '@shared/editorial/briefs';
import {
  currentBaseDigest,
  EditorialEntryError,
  entryBriefOf,
  entryBriefProblem,
  issueEntryBrief,
  planEntryProposal,
  type EntryProposalInput,
  type ProposalPicture
} from '@pipeline/editorial-entries';
import { editorialSyncRefusal, type EditorialSyncGrant } from '@engine/editorial-sync';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const CREATED = '2026-01-01T00:00:00.000Z';

/** A site with two authors, a photo and a recording in its library, and a Stories collection of every kind of field. */
function storyState(): ProjectState {
  return run(
    createStarterState('business', 'Harbour', false),
    {
      type: 'asset.add',
      asset: {
        id: 'as_photo',
        name: 'Photo',
        file: 'static/assets/photo.jpg',
        mime: 'image/jpeg',
        bytes: 1000,
        width: 100,
        height: 80,
        hash: 'a'.repeat(64),
        kind: 'image',
        createdAt: CREATED
      }
    },
    {
      type: 'asset.add',
      asset: {
        id: 'as_song',
        name: 'Song',
        file: 'static/assets/song.mp3',
        mime: 'audio/mpeg',
        bytes: 1000,
        hash: 'b'.repeat(64),
        kind: 'audio',
        createdAt: CREATED
      }
    },
    { type: 'author.create', authorId: 'au_ana1', name: 'Ana Diaz' },
    { type: 'author.create', authorId: 'au_ben1', name: 'Ben Ito' },
    {
      type: 'collection.create',
      collectionId: 'stories',
      name: 'Stories',
      route: '/stories/',
      defaultAuthorId: 'au_ana1',
      taxonomies: {
        categories: { label: 'Categories', terms: { news: { label: 'News' }, events: { label: 'Events' } } },
        tags: { label: 'Tags', terms: { garden: { label: 'Garden' } } }
      },
      fields: {
        subtitle: { type: 'string', label: 'Subtitle', default: 'A story', required: true },
        rating: { type: 'number', label: 'Rating', default: 3, min: 1, max: 5 },
        pinned: { type: 'boolean', label: 'Pinned', default: false },
        tone: {
          type: 'enum',
          label: 'Tone',
          default: 'warm',
          options: [
            { value: 'warm', label: 'Warm' },
            { value: 'formal', label: 'Formal' }
          ]
        },
        eventDate: { type: 'date', label: 'Date', default: '' },
        cover: { type: 'image', label: 'Cover', default: { assetId: null, alt: '' } },
        more: { type: 'link', label: 'More', default: { type: 'none', target: '' } },
        notes: { type: 'richtext', label: 'Notes', default: [] },
        related: { type: 'reference', label: 'Related', collection: 'stories', multiple: true, default: [] },
        photos: { type: 'gallery', label: 'Photos', default: [] },
        episode: { type: 'audio', label: 'Episode', default: { url: '' } },
        facts: {
          type: 'list',
          label: 'Key facts',
          itemLabel: 'Fact',
          default: [],
          fields: {
            text: { type: 'string', label: 'Text', default: '' },
            photo: { type: 'image', label: 'Photo', default: { assetId: null, alt: '' } }
          }
        }
      }
    } as EditOperation,
    { type: 'entry.create', collectionId: 'stories', entryId: 'en_other1', title: 'Last year', draft: false, publishedAt: '2025-04-01' },
    { type: 'entry.create', collectionId: 'stories', entryId: 'en_hidden1', title: 'Secret plan', draft: true },
    {
      type: 'entry.create',
      collectionId: 'stories',
      entryId: 'en_story1',
      title: 'Spring open day',
      slug: 'spring-open-day',
      draft: false,
      publishedAt: '2026-03-01',
      excerpt: 'What we saw.',
      authors: [{ authorId: 'au_ana1' }, { credit: 'The Harbour Trust' }],
      featuredImage: 'as_photo',
      featuredImageAlt: 'The hall',
      body: [
        { type: 'p', spans: [{ text: 'Hello ' }, { text: 'world', strong: true, link: { type: 'url', target: 'https://example.com/' } }] },
        { type: 'image', assetId: 'as_photo', alt: 'The hall at nine', caption: 'Morning' }
      ],
      terms: { categories: ['news', 'events'], tags: ['garden'] },
      values: {
        subtitle: 'A morning out',
        rating: 4,
        tone: 'formal',
        related: ['en_other1'],
        photos: [{ id: 'g1', image: { assetId: 'as_photo', alt: 'Stalls' }, caption: 'Stalls' }],
        episode: { assetId: 'as_song' },
        facts: [{ id: 'r1', text: 'Free entry', photo: { assetId: 'as_photo', alt: '' } }]
      },
      seoTitle: 'Spring open day at the harbour',
      description: 'Our spring open day.',
      noindex: true,
      canonical: 'https://elsewhere.example/spring/'
    } as EditOperation
  );
}

const request = (over: Partial<Parameters<typeof entryBriefOf>[1]> = {}) => ({
  assignmentId: newId(),
  title: 'A post on the spring open day',
  instructions: 'About 600 words.',
  collectionId: 'stories',
  ...over
});

const entry = (s: ProjectState, id: string): EntryDoc => s.collections.stories.entries[id];

/** The proposal of `draft` for `brief`, with no pictures unless given. */
const input = (brief: EntryBrief, draft: EntryDraft, over: Partial<EntryProposalInput> = {}): EntryProposalInput => ({
  brief,
  draft,
  decision: 'approve',
  newEntryId: 'en_0123456789abcdef0123456789abcdef',
  pictures: [],
  ...over
});

const picture = (attachmentId: string): ProposalPicture => ({
  attachmentId,
  name: 'hall.jpg',
  mediaType: 'image/jpeg',
  hash: 'c'.repeat(64),
  bytes: 2000,
  width: 120,
  height: 90
});

describe('a collection entry brief', () => {
  it('offers a new entry’s writable fields, published references, allowed terms and credits, salted and digested', async () => {
    const state = storyState();
    const brief = (await issueEntryBrief(
      state,
      request({ authorId: 'au_ben1', credits: ['Guest post by the Harbour Trust'], terms: { categories: ['news'] } })
    )) as EntryBrief;
    expect(BRIEF_SCHEMA.safeParse(brief).success).toBe(true);
    expect(await checkBriefDigest(brief)).toBe(true);
    expect(brief).toMatchObject({ target: 'entry', mode: 'create', entryId: null, collection: { id: 'stories', name: 'Stories' } });
    expect(brief.fields.map((f) => [f.name, f.kind])).toEqual([
      ['subtitle', 'string'],
      ['rating', 'number'],
      ['pinned', 'boolean'],
      ['tone', 'enum'],
      ['eventDate', 'date'],
      ['cover', 'image'],
      ['more', 'link'],
      ['notes', 'richtext'],
      ['related', 'reference'],
      ['photos', 'gallery'],
      ['episode', 'audio'],
      ['facts', 'list']
    ]);
    expect(brief.fields[0]).toEqual({ name: 'subtitle', label: 'Subtitle', required: true, kind: 'string', maxLength: 2000 });
    // Only published entries can be named, and a new entry plays no recording yet.
    const related = brief.fields.find((f) => f.name === 'related');
    expect(related).toMatchObject({ kind: 'reference', collectionId: 'stories', multiple: true });
    expect(related?.kind === 'reference' && related.choices.map((c) => c.entryId).sort()).toEqual(['en_other1', 'en_story1']);
    expect(brief.fields.find((f) => f.name === 'episode')).toMatchObject({ kind: 'audio', choices: [] });
    // Only the terms asked for.
    expect(brief.taxonomies).toEqual([{ id: 'categories', label: 'Categories', terms: [{ id: 'news', label: 'News' }] }]);
    // The grant's author first, then the collection's default, then what the host writes out.
    expect(brief.credits).toEqual([
      { authorId: 'au_ben1', name: 'Ben Ito' },
      { authorId: 'au_ana1', name: 'Ana Diaz' },
      { credit: 'Guest post by the Harbour Trust' }
    ]);
    expect(brief.snapshot).toEqual({
      title: '',
      excerpt: '',
      body: [],
      featuredImage: null,
      credits: [{ authorId: 'au_ben1' }],
      terms: {},
      values: {},
      seo: { title: '', description: '' }
    });
    // Nothing of a draft entry goes out.
    expect(JSON.stringify(brief)).not.toContain('Secret plan');
  });

  it('shows an assigned entry as it is, without what the host keeps to itself, under a digest only its content moves', async () => {
    const state = storyState();
    const brief = (await issueEntryBrief(state, request({ entryId: 'en_story1' }))) as EntryBrief;
    expect(BRIEF_SCHEMA.safeParse(brief).success).toBe(true);
    expect(brief).toMatchObject({ mode: 'assigned', entryId: 'en_story1' });
    expect(brief.snapshot).toMatchObject({
      title: 'Spring open day',
      excerpt: 'What we saw.',
      featuredImage: { source: { assetId: 'as_photo' }, alt: 'The hall' },
      credits: [{ authorId: 'au_ana1' }, { credit: 'The Harbour Trust' }],
      terms: { categories: ['news', 'events'], tags: ['garden'] },
      seo: { title: 'Spring open day at the harbour', description: 'Our spring open day.' }
    });
    expect(brief.snapshot.body).toEqual([
      { type: 'p', spans: [{ text: 'Hello ' }, { text: 'world', strong: true, link: { type: 'url', target: 'https://example.com/' } }] },
      { type: 'image', image: { source: { assetId: 'as_photo' }, alt: 'The hall at nine' }, caption: 'Morning' }
    ]);
    expect(brief.snapshot.values).toMatchObject({
      subtitle: 'A morning out',
      rating: 4,
      tone: 'formal',
      related: ['en_other1'],
      photos: [{ id: 'g1', image: { source: { assetId: 'as_photo' }, alt: 'Stalls' }, caption: 'Stalls' }],
      episode: { assetId: 'as_song' },
      facts: [{ id: 'r1', values: { text: 'Free entry', photo: { source: { assetId: 'as_photo' }, alt: '' } } }]
    });
    // The recording the entry plays is the one offered; the byline it has is offered as it is.
    expect(brief.fields.find((f) => f.name === 'episode')).toMatchObject({ choices: [{ assetId: 'as_song', label: 'Song' }] });
    expect(brief.credits).toEqual([{ authorId: 'au_ana1', name: 'Ana Diaz' }, { credit: 'The Harbour Trust' }]);
    // Its address, dates, indexing and canonical address stay the host's.
    const text = JSON.stringify(brief);
    for (const hostOnly of ['spring-open-day', '2026-03-01', 'noindex', 'elsewhere.example']) expect(text).not.toContain(hostOnly);

    // The same entry under the same salt is the same digest; what the host alone keeps never moves it.
    const again = entryBriefOf(state, request({ entryId: 'en_story1' }));
    expect(await currentBaseDigest(brief, again.snapshot)).toBe(brief.baseDigest);
    const hostEdit = run(state, {
      type: 'entry.update',
      collectionId: 'stories',
      entryId: 'en_story1',
      slug: 'spring-day',
      noindex: false,
      publishedAt: '2026-03-02'
    });
    expect(await currentBaseDigest(brief, entryBriefOf(hostEdit, request({ entryId: 'en_story1' })).snapshot)).toBe(brief.baseDigest);
    const retitled = run(state, { type: 'entry.update', collectionId: 'stories', entryId: 'en_story1', title: 'Spring fair' });
    expect(await currentBaseDigest(brief, entryBriefOf(retitled, request({ entryId: 'en_story1' })).snapshot)).not.toBe(brief.baseDigest);
  });

  it('leaves out a field whose value it cannot carry, and an entry the writer may not see', async () => {
    const state = run(storyState(), {
      type: 'entry.update',
      collectionId: 'stories',
      entryId: 'en_story1',
      values: { related: ['en_hidden1'], episode: { url: 'https://cdn.example/ep1.mp3' } }
    });
    const brief = entryBriefOf(state, request({ entryId: 'en_story1' }));
    // A reference to a draft and a recording on the web stay the host's for this assignment.
    expect(brief.fields.map((f) => f.name)).not.toContain('related');
    expect(brief.fields.map((f) => f.name)).not.toContain('episode');
    expect(brief.snapshot.values).not.toHaveProperty('related');
    expect(JSON.stringify(brief)).not.toContain('Secret plan');
    expect(BRIEF_SCHEMA.safeParse({ ...brief, baseSalt: toBase64Url(randomBytes(32)), baseDigest: 'A'.repeat(43) }).success).toBe(true);
  });

  it('leaves out a list whose new rows would take a default no brief can show', () => {
    const state = run(storyState(), {
      type: 'collection.update',
      collectionId: 'stories',
      fields: {
        ...storyState().collections.stories.settings.fields,
        clips: {
          type: 'list',
          label: 'Clips',
          itemLabel: 'Clip',
          default: [],
          fields: {
            text: { type: 'string', label: 'Text', default: '' },
            sound: { type: 'audio', label: 'Sound', default: { url: 'https://cdn.example/jingle.mp3' } }
          }
        }
      }
    } as EditOperation);
    const names = entryBriefOf(state, request({ entryId: 'en_story1' })).fields.map((f) => f.name);
    expect(names).toContain('facts');
    expect(names).not.toContain('clips');
  });

  it('refuses a collection a contributor cannot write, and an entry it does not have', () => {
    const state = storyState();
    const synced = structuredClone(state);
    synced.collections.stories.settings.sourceId = 'feed';
    expect(entryBriefProblem(synced, 'stories')).toMatch(/synced from an external source/);
    const dataOnly = run(state, {
      type: 'collection.update',
      collectionId: 'stories',
      pages: { detail: false, archive: false }
    } as EditOperation);
    expect(entryBriefProblem(dataOnly, 'stories')).toMatch(/no page or text/);
    expect(entryBriefProblem(state, 'stories', 'en_missing1')).toMatch(/has no entry/);
    expect(() => entryBriefOf(state, request({ collectionId: 'nope' }))).toThrow(EditorialEntryError);
  });
});

describe('planning a proposal', () => {
  /** The assigned brief for the story, and a draft starting from its snapshot. */
  async function assigned(state = storyState()) {
    const brief = (await issueEntryBrief(state, request({ entryId: 'en_story1' }))) as EntryBrief;
    return { state, brief, draft: structuredClone(brief.snapshot) as EntryDraft };
  }

  it('writes a new entry with the credits, terms and fields given, its attachments promoted where they are placed', async () => {
    const state = storyState();
    const brief = (await issueEntryBrief(state, request({ authorId: 'au_ben1' }))) as EntryBrief;
    const draft: EntryDraft = {
      ...structuredClone(brief.snapshot),
      title: 'Autumn fair',
      body: [{ type: 'image', image: { source: { attachmentId: 'att-1' }, alt: 'Stalls' } }],
      terms: { categories: ['events'] },
      values: { subtitle: 'Apples', cover: { source: { attachmentId: 'att-1' }, alt: 'Apples' } }
    };
    const plan = await planEntryProposal(
      state,
      input(brief, draft, { decision: 'accept-draft', pictures: [picture('att-1'), picture('att-2')] })
    );
    expect(plan.status).toBe('apply');
    if (plan.status !== 'apply') return;
    // Only the attachment the draft places.
    expect(plan.attachments).toEqual(['att-1']);
    expect(plan.target).toEqual({ kind: 'entry', collectionId: 'stories', entryId: 'en_0123456789abcdef0123456789abcdef', mode: 'create' });
    const op = plan.operation(new Map([['att-1', 'as_new']]));
    expect(op).toMatchObject({
      type: 'entry.create',
      title: 'Autumn fair',
      draft: true,
      authors: [{ authorId: 'au_ben1' }],
      terms: { categories: ['events'] },
      body: [{ type: 'image', assetId: 'as_new', alt: 'Stalls' }],
      values: { subtitle: 'Apples', cover: { assetId: 'as_new', alt: 'Apples' } }
    });
    // Nothing the host keeps to itself.
    for (const k of ['slug', 'publishedAt', 'noindex', 'canonical', 'socialImage', 'redirectFrom', 'imported'])
      expect(op).not.toHaveProperty(k);
    // An empty byline credits no one, never the collection's default.
    const anonymous = await planEntryProposal(state, input(brief, { ...draft, credits: [] }, { pictures: [picture('att-1')] }));
    expect(anonymous.status).toBe('apply');
    // Approved, it goes straight onto the website.
    expect(anonymous.status === 'apply' && anonymous.operation(new Map())).toMatchObject({ authors: null, draft: false });
    // Two attachments of the same bytes are one picture.
    const twin = { ...picture('att-2'), hash: picture('att-1').hash };
    const both = await planEntryProposal(
      state,
      input(brief, { ...draft, featuredImage: { source: { attachmentId: 'att-2' }, alt: 'Twin' } }, { pictures: [picture('att-1'), twin] })
    );
    expect(both.status === 'apply' && both.attachments).toEqual(['att-1', 'att-2']);
    // A new entry needs a title.
    expect(await planEntryProposal(state, input(brief, { ...draft, title: '  ' }))).toEqual({
      status: 'refused',
      reason: 'The submission has no title.'
    });
  });

  it('counts an entry scheduled for later as published, so what is accepted into it waits for approval (#5504)', async () => {
    const state = run(storyState(), {
      type: 'entry.update',
      collectionId: 'stories',
      entryId: 'en_story1',
      publishAt: '2999-01-01T00:00:00Z'
    } as EditOperation);
    const brief = (await issueEntryBrief(state, request({ entryId: 'en_story1' }))) as EntryBrief;
    const draft = structuredClone(brief.snapshot) as EntryDraft;
    draft.title = 'Spring open day, scheduled';
    const plan = await planEntryProposal(state, input(brief, draft));
    expect(plan.status).toBe('apply');
    // Out of drafts, waiting for its time: accepted as a draft, the revision is staged, never written into it.
    expect(plan.status === 'apply' && plan.published).toBe(true);
  });

  it('changes only what the writer changed, keeping terms the brief did not offer', async () => {
    const state = storyState();
    const brief = (await issueEntryBrief(state, request({ entryId: 'en_story1', terms: { categories: ['news'] } }))) as EntryBrief;
    expect(brief.snapshot.terms).toEqual({ categories: ['news'] });
    const draft = structuredClone(brief.snapshot) as EntryDraft;
    draft.title = 'Spring open day, 2026';
    draft.terms = { categories: [] };
    draft.values = { ...draft.values, rating: 5 };
    const plan = await planEntryProposal(state, input(brief, draft));
    expect(plan.status).toBe('apply');
    if (plan.status !== 'apply') return;
    expect(plan.published).toBe(true);
    const op = plan.operation(new Map());
    // Its category the brief never showed stays; the one offered is taken off.
    expect(op).toEqual({
      type: 'entry.update',
      collectionId: 'stories',
      entryId: 'en_story1',
      title: 'Spring open day, 2026',
      terms: { categories: ['events'] },
      values: { rating: 5 }
    });
  });

  it('keeps the places links go to in text the writer changed (#6187)', async () => {
    const body: RichText = [
      { type: 'h2', id: 'plans', spans: [{ text: 'Plans' }] },
      { type: 'p', spans: [{ text: 'Two notes: ' }, { text: 'one and ', id: 'fnref-1' }, { text: 'two', id: 'fnref-2' }] },
      { type: 'ul', items: [[{ text: 'A note.', id: 'fn-1' }]] }
    ];
    const state = applyOperations(storyState(), [{ type: 'entry.update', collectionId: 'stories', entryId: 'en_story1', body }]).state;
    const brief = (await issueEntryBrief(state, request({ entryId: 'en_story1' }))) as EntryBrief;
    const draft = structuredClone(brief.snapshot) as EntryDraft;
    expect(draft.body).toEqual(body);
    draft.body = [...draft.body!, { type: 'p', spans: [{ text: 'Added by the writer.' }] }];
    const plan = await planEntryProposal(state, input(brief, draft));
    expect(plan.status).toBe('apply');
    if (plan.status !== 'apply') return;
    const landed = applyOperations(state, [plan.operation(new Map())]).state.collections.stories.entries.en_story1.body;
    expect(landed).toEqual([...body, { type: 'p', spans: [{ text: 'Added by the writer.' }] }]);
  });

  it('keeps what the host changed elsewhere since the brief, and flags a place both changed', async () => {
    const { state, brief, draft } = await assigned();
    draft.title = 'Spring open day, 2026';
    const hostEdit = run(state, { type: 'entry.update', collectionId: 'stories', entryId: 'en_story1', excerpt: 'What the host wrote.' });
    const merged = await planEntryProposal(hostEdit, input(brief, draft));
    expect(merged.status).toBe('apply');
    if (merged.status !== 'apply') return;
    expect(merged.operation(new Map())).toEqual({
      type: 'entry.update',
      collectionId: 'stories',
      entryId: 'en_story1',
      title: 'Spring open day, 2026'
    });
    expect(merged.drift).toEqual([
      { path: 'excerpt', base: 'What we saw.', current: 'What the host wrote.', proposed: 'What we saw.', conflict: false }
    ]);

    const both = run(state, { type: 'entry.update', collectionId: 'stories', entryId: 'en_story1', title: 'Spring fair' });
    expect(await planEntryProposal(both, input(brief, draft))).toEqual({
      status: 'conflict',
      conflicts: [{ path: 'title', base: 'Spring open day', current: 'Spring fair', proposed: 'Spring open day, 2026', conflict: true }]
    });

    // The title the writer left as it was, only spaced another way, is no change of theirs: the host's stands.
    const respaced = { ...structuredClone(brief.snapshot), title: ' Spring open day ', excerpt: 'What the writer saw.' } as EntryDraft;
    const kept = await planEntryProposal(both, input(brief, respaced));
    expect(kept.status === 'apply' && kept.operation(new Map())).toEqual({
      type: 'entry.update',
      collectionId: 'stories',
      entryId: 'en_story1',
      excerpt: 'What the writer saw.'
    });
    expect(kept.status === 'apply' && kept.drift).toEqual([
      { path: 'title', base: 'Spring open day', current: 'Spring fair', proposed: ' Spring open day ', conflict: false }
    ]);
  });

  it('finds a proposal already landed and changes nothing again', async () => {
    const { state, brief, draft } = await assigned();
    draft.title = '  Spring open day, 2026 ';
    draft.values = { ...draft.values, notes: [{ type: 'p', spans: [{ text: 'Bring a hat.' }] }] };
    const plan = await planEntryProposal(state, input(brief, draft));
    if (plan.status !== 'apply') throw new Error(plan.status);
    const landed = run(state, plan.operation(new Map()));
    expect(entry(landed, 'en_story1').title).toBe('Spring open day, 2026');
    expect(entry(landed, 'en_story1').values.notes).toEqual([{ type: 'p', spans: [{ text: 'Bring a hat.' }] }]);
    expect(await planEntryProposal(landed, input(brief, draft))).toEqual({
      status: 'unchanged',
      target: { kind: 'entry', collectionId: 'stories', entryId: 'en_story1', mode: 'update' }
    });
  });

  it('publishes a draft entry it approves, keeps it a draft when accepted as one, and refuses a field that changed kind', async () => {
    const state = storyState();
    const brief = (await issueEntryBrief(state, request({ entryId: 'en_hidden1' }))) as EntryBrief;
    const draft = { ...structuredClone(brief.snapshot), title: 'Open plan' } as EntryDraft;
    const approved = await planEntryProposal(state, input(brief, draft));
    expect(approved.status === 'apply' && approved.operation(new Map())).toMatchObject({ title: 'Open plan', draft: false });
    const accepted = await planEntryProposal(state, input(brief, draft, { decision: 'accept-draft' }));
    expect(accepted.status).toBe('apply');
    expect(accepted.status === 'apply' && accepted.operation(new Map())).not.toHaveProperty('draft');
    // Approving a draft that holds the proposal already still publishes it.
    const same = await planEntryProposal(state, input(brief, structuredClone(brief.snapshot) as EntryDraft));
    expect(same.status === 'apply' && same.operation(new Map())).toEqual({
      type: 'entry.update',
      collectionId: 'stories',
      entryId: 'en_hidden1',
      draft: false
    });

    const rated = (await issueEntryBrief(state, request({ entryId: 'en_story1' }))) as EntryBrief;
    const retyped = run(state, {
      type: 'collection.update',
      collectionId: 'stories',
      fields: { ...state.collections.stories.settings.fields, pinned: { type: 'string', label: 'Pinned', default: '' } }
    } as EditOperation);
    const rerated = { ...structuredClone(rated.snapshot), values: { ...rated.snapshot.values, pinned: true } } as EntryDraft;
    expect(await planEntryProposal(retyped, input(rated, rerated))).toEqual({
      status: 'refused',
      reason: 'The field “Pinned” has changed since the brief was written.'
    });

    // A list whose cells only moved round still takes the rows it offered.
    const facts = state.collections.stories.settings.fields.facts as { fields: Record<string, unknown> };
    const reordered = run(state, {
      type: 'collection.update',
      collectionId: 'stories',
      fields: {
        ...state.collections.stories.settings.fields,
        facts: { ...facts, fields: { photo: facts.fields.photo, text: facts.fields.text } }
      }
    } as EditOperation);
    const refacted = structuredClone(rated.snapshot) as EntryDraft;
    refacted.values = { ...refacted.values, facts: [{ id: 'r1', values: { text: 'Free entry, all day' } }] };
    expect((await planEntryProposal(reordered, input(rated, refacted))).status).toBe('apply');
  });

  it('refuses what the project would refuse, before anything lands', async () => {
    const { state, brief, draft } = await assigned();
    draft.excerpt = 'x'.repeat(400);
    const plan = await planEntryProposal(state, input(brief, draft));
    expect(plan.status).toBe('refused');
  });

  it('publishes as it is what was accepted as a draft before, writing the proposal over nothing', async () => {
    const state = storyState();
    const brief = (await issueEntryBrief(state, request({ entryId: 'en_hidden1' }))) as EntryBrief;
    const draft = { ...structuredClone(brief.snapshot), title: 'Open plan' } as EntryDraft;
    // Accepted into the draft, which the host then retitled.
    const polished = run(state, { type: 'entry.update', collectionId: 'stories', entryId: 'en_hidden1', title: 'The open plan' });
    const plan = await planEntryProposal(polished, input(brief, draft, { accepted: true }));
    expect(plan.status === 'apply' && plan.operation(new Map())).toEqual({
      type: 'entry.update',
      collectionId: 'stories',
      entryId: 'en_hidden1',
      draft: false
    });
    const live = run(polished, { type: 'entry.update', collectionId: 'stories', entryId: 'en_hidden1', draft: false });
    expect((await planEntryProposal(live, input(brief, draft, { accepted: true }))).status).toBe('unchanged');

    // A new entry this submission made already: published when approved, left as it is when accepted again.
    const fresh = (await issueEntryBrief(state, request())) as EntryBrief;
    const made = run(state, {
      type: 'entry.create',
      collectionId: 'stories',
      entryId: 'en_0123456789abcdef0123456789abcdef',
      title: 'Autumn fair',
      draft: true
    });
    const newDraft = { ...structuredClone(fresh.snapshot), title: 'Autumn fair' } as EntryDraft;
    expect(await planEntryProposal(made, input(fresh, newDraft))).toMatchObject({
      status: 'apply',
      target: { mode: 'update', entryId: 'en_0123456789abcdef0123456789abcdef' }
    });
    expect((await planEntryProposal(made, input(fresh, newDraft, { decision: 'accept-draft' }))).status).toBe('unchanged');
  });

  it('reads the writer’s places as the project keeps them even when another field changed since the brief', async () => {
    const { state, brief } = await assigned();
    const moved = run(state, { type: 'entry.update', collectionId: 'stories', entryId: 'en_story1', title: 'Spring fair' }, {
      type: 'collection.update',
      collectionId: 'stories',
      fields: Object.fromEntries(Object.entries(state.collections.stories.settings.fields).filter(([k]) => k !== 'pinned'))
    } as unknown as EditOperation);
    const respaced = { ...structuredClone(brief.snapshot), title: ' Spring open day ', excerpt: 'What the writer saw.' } as EntryDraft;
    const plan = await planEntryProposal(moved, input(brief, respaced));
    expect(plan.status === 'apply' && plan.operation(new Map())).toEqual({
      type: 'entry.update',
      collectionId: 'stories',
      entryId: 'en_story1',
      excerpt: 'What the writer saw.'
    });
  });

  it('refuses text the project would keep in a form no brief can show, rather than landing it unseen', async () => {
    const { state, brief, draft } = await assigned();
    // Each run fits a brief; joined up as the editor joins them, the one run they make does not.
    draft.body = [{ type: 'p', spans: [{ text: 'a'.repeat(11_000) }, { text: 'b'.repeat(11_000) }] }];
    const plan = await planEntryProposal(state, input(brief, draft));
    expect(plan).toMatchObject({ status: 'refused', reason: expect.stringMatching(/could not be checked/) });
  });
});

describe('the editorial grant', () => {
  const grant = (over: Partial<EditorialSyncGrant['target']> = {}, assets: string[] = ['as_new']): EditorialSyncGrant => ({
    target: { kind: 'entry', collectionId: 'stories', entryId: 'en_story1', mode: 'update', ...over },
    assets
  });
  const image = (id: string): EditOperation => ({
    type: 'asset.add',
    asset: {
      id,
      name: 'Hall',
      file: `static/assets/${id}.jpg`,
      mime: 'image/jpeg',
      bytes: 10,
      hash: 'd'.repeat(64),
      kind: 'image',
      createdAt: CREATED
    }
  });
  const update = (over: Record<string, unknown> = {}): EditOperation =>
    ({ type: 'entry.update', collectionId: 'stories', entryId: 'en_story1', title: 'New', ...over }) as EditOperation;

  it('lets through its promoted pictures and the one entry, with nothing the host keeps to itself', () => {
    const state = storyState();
    expect(editorialSyncRefusal(state, [image('as_new'), update({ featuredImage: 'as_new' })], grant())).toBeNull();
    expect(editorialSyncRefusal(state, [image('as_other'), update()], grant())).toMatch(/only the pictures it promoted/);
    expect(editorialSyncRefusal(state, [image('as_new'), image('as_new'), update()], grant())).toMatch(/only the pictures it promoted/);
    expect(editorialSyncRefusal(state, [update(), update()], grant())).toMatch(/cannot entry\.update/);
    expect(editorialSyncRefusal(state, [update({ entryId: 'en_other1' })], grant())).toMatch(/only the entry its brief named/);
    expect(editorialSyncRefusal(state, [update({ slug: 'elsewhere' })], grant())).toMatch(/slug/);
    expect(editorialSyncRefusal(state, [update({ noindex: false })], grant())).toMatch(/noindex/);
    expect(editorialSyncRefusal(state, [update({ draft: true })], grant())).toMatch(/never takes a published entry off the website/);
    expect(
      editorialSyncRefusal(
        state,
        [{ type: 'entry.create', collectionId: 'stories', entryId: 'en_story1', title: 'New' } as EditOperation],
        grant()
      )
    ).toMatch(/changes one entry/);
    expect(editorialSyncRefusal(state, [{ type: 'page.remove', pageId: 'home' } as EditOperation], grant())).toMatch(/changes one entry/);
    const recording = { type: 'asset.add', asset: { ...(image('as_new') as { asset: object }).asset, kind: 'audio', mime: 'audio/mpeg' } };
    expect(editorialSyncRefusal(state, [recording as EditOperation, update()], grant())).toMatch(/only pictures/);
    // A new entry's byline is always named, so the collection's default author is never added by omission.
    const created = (over: Record<string, unknown> = {}) => [
      { type: 'entry.create', collectionId: 'stories', entryId: 'en_new1', title: 'New', ...over } as EditOperation
    ];
    const newGrant = grant({ entryId: 'en_new1', mode: 'create' });
    expect(editorialSyncRefusal(state, created(), newGrant)).toMatch(/byline/);
    expect(editorialSyncRefusal(state, created({ authors: null }), newGrant)).toBeNull();
  });
});
