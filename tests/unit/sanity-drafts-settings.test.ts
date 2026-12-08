/**
 * A Sanity source whose drafts are edited from Builder (#4651): how it is set up and what it may edit. It edits with a
 * secret of its own that no read ever sends, only once the author approved those settings to edit (a save in Source
 * settings, never the assistant's approval), and only the details its query takes straight from the document.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import type { CollectionDoc, SourceDoc } from '@shared/types';
import { editsDrafts, sourceDocProblem, sourceReadSecretNames, sourceSecretNames, writeSecretName } from '@shared/sources';
import { groqProvenance, sanityDraftFields } from '@shared/sanity-drafts';
import { sanityAssetLabel, sanityAssetUrl, sanityPreviewUrl } from '@shared/sanity-assets';
import { createApprovalStore } from '../../src/main/sources/approvals';
import { createSecretStore } from '../../src/main/sources/secrets';
import { readSecretNames } from '../../src/main/sources/sync';
import { draftRequestOf } from '../../src/main/sources/draft-editing';
import { mapRecord } from '../../src/main/sources/mapping';
import { sourceDraft, sourceForm, sourceOfCollection, kindChange } from '../../src/renderer/src/lib/sources';
import {
  asideOf,
  asideWords,
  changedKeys,
  leftAside,
  draftStatus,
  formText,
  formValue,
  putBackValue,
  saveValues,
  sameLayout
} from '../../src/renderer/src/lib/sanity-drafts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const home = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
};

const editing = (over: Partial<SourceDoc['config']> = {}, more: Partial<SourceDoc> = {}): SourceDoc => ({
  schemaVersion: 1,
  id: 'posts',
  name: 'Posts',
  adapter: 'sanity',
  collectionId: 'posts',
  config: {
    projectId: 'abc123',
    dataset: 'production',
    groq: '*[_type == "post"]',
    editing: 'drafts',
    credentials: { token: { $secret: 'reader' }, writeToken: { $secret: 'editor' } },
    ...over
  },
  ...more
});

describe('a source whose drafts are edited', () => {
  it('is a Sanity source with a write secret of its own, matched by _id and read detail by detail', () => {
    expect(sourceDocProblem(editing())).toBeNull();
    expect(editsDrafts(editing())).toBe(true);
    expect(sourceDocProblem(editing({ credentials: { token: { $secret: 'reader' } } }))).toMatch(/needs a secret to edit them/);
    expect(sourceDocProblem(editing({ credentials: { token: { $secret: 'same' }, writeToken: { $secret: 'same' } } }))).toMatch(
      /reads with the secret it edits drafts with/
    );
    expect(sourceDocProblem(editing({ editing: undefined }))).toMatch(/does not edit them/);
    expect(sourceDocProblem(editing({}, { converter: { language: 'javascript', code: 'x' } as never }))).toMatch(/converter/);
    expect(sourceDocProblem(editing({}, { mapping: { externalId: 'slug.current' } }))).toMatch(/_id/);
    expect(sourceDocProblem(editing({ projectId: 'evil.example.com/x' }))).toBeTruthy();
    // The same secret spelled as the environment spells it, where the sources are synced without the app.
    expect(
      sourceDocProblem(editing({ credentials: { token: { $secret: 'sanity-token' }, writeToken: { $secret: 'SANITY_TOKEN' } } }))
    ).toMatch(/reads with the secret it edits drafts with/);
    // An unpublished document makes its entry a draft: nothing else may be set.
    expect(sourceDocProblem(editing({}, { removal: 'keep' }))).toMatch(/removal setting is “unpublish”/);
    expect(sourceDocProblem(editing({}, { removal: 'unpublish' }))).toBeNull();
    expect(
      sourceDocProblem({ ...editing(), adapter: 'contentful', config: { ...editing().config, spaceId: 's', contentType: 't' } })
    ).toBeTruthy();
  });

  it('never reads with its write secret, nor with any secret a source of the project edits with', () => {
    const source = editing();
    expect(sourceSecretNames(source)).toEqual(['editor', 'reader']);
    expect(sourceReadSecretNames(source)).toEqual(['reader']);
    expect(writeSecretName(source)).toBe('editor');
    const other: SourceDoc = {
      ...editing(),
      id: 'other',
      config: { projectId: 'p', dataset: 'd', groq: '*', credentials: { token: { $secret: 'editor' } } }
    };
    const sources = { posts: source, other };
    expect(readSecretNames({ sources }, source)).toEqual({ names: ['reader'] });
    expect(readSecretNames({ sources }, other)).toMatchObject({ refused: expect.stringContaining('editor') });
    // Spelled another way, it is the same variable where the sources are synced without the app.
    const spelled: SourceDoc = { ...other, config: { ...other.config, credentials: { token: { $secret: 'Editor' } } } };
    expect(readSecretNames({ sources: { posts: source, other: spelled } }, spelled)).toMatchObject({ refused: expect.any(String) });
  });
});

describe('the secret drafts are edited with', () => {
  const READ = 'sk-read-0a1b2c3d4e5f6a7b';
  const EDIT = 'sk-edit-9f8e7d6c5b4a3f2e';
  const store = () => {
    const h = home('sanity-secrets-');
    return createSecretStore(() => join(h, 'source-secrets.json')).in(h);
  };

  it('is refused to a read while settings being tested edit with it, before it is saved to', async () => {
    const secrets = store();
    await secrets.set('p1', 'editor', EDIT);
    await secrets.set('p1', 'copy', EDIT);
    await expect(secrets.resolve('p1', ['copy'], 'read', ['editor'])).rejects.toThrow(/only editing a draft sends/);
    await expect(secrets.resolve('p1', ['editor'], 'read', ['editor'])).rejects.toThrow(/only editing a draft sends/);
    expect(await secrets.resolve('p1', ['copy'])).toEqual({ copy: EDIT });
  });

  it('never edits linked to an endpoint variable, however the file came to say so', async () => {
    const h = home('sanity-secrets-');
    writeFileSync(
      join(h, 'source-secrets.json'),
      JSON.stringify({ p1: { [h]: { editor: { env: 'SANITY_EDITOR' }, $write: ['editor'] } } }),
      { mode: 0o600 }
    );
    writeFileSync(join(h, '.env'), `SANITY_EDITOR=${EDIT}\n`);
    const secrets = createSecretStore(() => join(h, 'source-secrets.json')).in(h);
    await expect(secrets.resolve('p1', ['editor'], 'write')).rejects.toThrow(/endpoint variable/);
  });

  it('is sent only to edit, once marked; marked, it never reads, nor does the same credential under another name', async () => {
    const secrets = store();
    await secrets.set('p1', 'reader', READ);
    await secrets.set('p1', 'editor', EDIT);
    // Not marked: never sent to edit.
    await expect(secrets.resolve('p1', ['editor'], 'write')).rejects.toThrow(/not saved here to edit/);
    await secrets.markWrite('p1', 'editor');
    expect(await secrets.writeNames('p1')).toEqual(['editor']);
    expect(await secrets.resolve('p1', ['editor'], 'write')).toEqual({ editor: EDIT });
    await expect(secrets.resolve('p1', ['reader'], 'write')).rejects.toThrow(/not saved here to edit/);
    expect(await secrets.resolve('p1', ['reader'])).toEqual({ reader: READ });
    await expect(secrets.resolve('p1', ['editor'])).rejects.toThrow(/only editing a draft sends/);
    // The same value under another name is the same credential.
    await secrets.set('p1', 'copy', EDIT);
    await expect(secrets.resolve('p1', ['copy'])).rejects.toThrow(/only editing a draft sends/);
    // Never linked to an endpoint variable, which the site's code reads; nor is a linked one marked.
    await expect(secrets.set('p1', 'editor', { env: 'SANITY_EDITOR' })).rejects.toThrow(/never linked/);
    await secrets.set('p1', 'linked', { env: 'SANITY_TOKEN' });
    await expect(secrets.markWrite('p1', 'linked')).rejects.toThrow(/endpoint variable/);
    // The marks are no secret of their own, and outlast the secret they mark.
    expect(await secrets.names('p1')).not.toContain('$write');
    expect(await secrets.values('p1')).toEqual(expect.arrayContaining([READ, EDIT]));
    await secrets.set('p1', 'editor', null);
    expect(await secrets.writeNames('p1')).toEqual(['editor']);
  });
});

describe('the approval to edit drafts', () => {
  const store = () => {
    const h = home('sanity-approvals-');
    return createApprovalStore(() => join(h, 'source-approvals.json')).in(join(h, 'project'));
  };

  it('is given only by a save that asks for it, and covers the settings and the mapping it was given with', async () => {
    const approvals = store();
    const source = editing();
    await approvals.approve('p1', source);
    expect(await approvals.approved('p1', source)).toBe(true);
    expect(await approvals.approved('p1', source, { write: true })).toBe(false);
    await approvals.approve('p1', source, { write: true });
    expect(await approvals.approved('p1', source, { write: true })).toBe(true);
    // Mapped differently (another document path written as the title): no longer approved to edit.
    expect(await approvals.approved('p1', { ...source, mapping: { title: 'name' } }, { write: true })).toBe(false);
    expect(await approvals.approved('p1', { ...source, config: { ...source.config, projectId: 'other1' } }, { write: true })).toBe(false);
  });

  it('is one at most, the latest: settings put back, or that stopped editing, never edit again without a save', async () => {
    const approvals = store();
    const source = editing();
    const mapped = { ...source, mapping: { title: 'name' } };
    await approvals.approve('p1', source, { write: true });
    await approvals.approve('p1', mapped, { write: true });
    expect(await approvals.approved('p1', mapped, { write: true })).toBe(true);
    expect(await approvals.approved('p1', source, { write: true })).toBe(false);
    // The assistant's approval (no scope) keeps it while it is still these settings' own: a rename edits on.
    await approvals.approve('p1', { ...mapped, name: 'Renamed' });
    expect(await approvals.approved('p1', mapped, { write: true })).toBe(true);
    // Not its own (another mapping): it goes.
    await approvals.approve('p1', { ...mapped, mapping: { title: 'heading' } });
    expect(await approvals.approved('p1', mapped, { write: true })).toBe(false);
    // Saved to stop editing: gone, and putting the settings back does not bring it back.
    await approvals.approve('p1', source, { write: true });
    await approvals.approve('p1', source, { write: false });
    expect(await approvals.approved('p1', source, { write: true })).toBe(false);
    expect(await approvals.approved('p1', source)).toBe(true);
  });
});

const collection = (fields: CollectionDoc['fields'] = {}): Pick<CollectionDoc, 'fields'> => ({ fields });

describe('the details edited', () => {
  it('traces each key of a query’s records to the document, or to nothing known', () => {
    expect(groqProvenance('*[_type == "post"] | order(_createdAt desc)')).toEqual({ whole: true });
    const p = groqProvenance('*[_type == "post"]{ ...seo, _id, title, "slug": slug.current, "author": author->name }');
    expect(p).toMatchObject({ whole: false, rest: 'none' });
    if (!p || p.whole) return;
    expect(Object.fromEntries(p.keys)).toEqual({ _id: '_id', title: 'title', slug: 'slug.current', author: null });
    expect(groqProvenance('*[_type == "post"]{ ..., "summary": excerpt }')).toMatchObject({ rest: 'document' });
    // A spread after a key may give that key from elsewhere: nothing listed before it is known.
    const late = groqProvenance('*[_type == "post"]{ _id, title, ...seo }');
    expect(late && !late.whole && Object.fromEntries(late.keys)).toEqual({ _id: null, title: null });
    expect(groqProvenance('count(*)')).toBeNull();
    expect(groqProvenance('*[_type == "post"]{ title }.title')).toBeNull();
    // A conditional may give any key from anywhere: the query is not traced at all.
    expect(groqProvenance('*[_type == "post"]{ _id, title, _type == "post" => { "title": internalNotes } }')).toBeNull();
    expect(groqProvenance('*[_type == "post"]{ _id, title, defined(seo) => seo }')).toBeNull();
    expect(groqProvenance('*[_type == "post"]{ _id, coalesce(title, name) }')).toBeNull();
    // Rows that are not the documents: an element, an attribute, a flattened array a document holds.
    expect(groqProvenance('*[_type == "bundle"][0]["items"][]')).toBeNull();
    expect(groqProvenance('*[_type == "bundle"][0]')).toBeNull();
    expect(groqProvenance('*[_type == "post"][$which]')).toBeNull();
    // A comment names nothing, whatever it says.
    expect(groqProvenance('*[_type == "bundle"][0 // the first\n]["items" // its items\n][]')).toBeNull();
    expect(groqProvenance('*[_type == "bundle"][0 // it\'s the first\n]')).toBeNull();
    expect(groqProvenance('*[_type == "post"][@["featured"] == true]{ _id, title }')).toMatchObject({ whole: false });
    // Filters and a slice keep them the documents.
    expect(groqProvenance('*[_type == "post"][defined(slug)][0...10]{ _id, title }')).toMatchObject({ whole: false });
  });

  it('are the mapped details read straight from the document, by kind; the rest say why they are not', () => {
    const fields = sanityDraftFields(
      editing(
        { groq: '*[_type == "post"]{ _id, title, "slug": slug.current, "author": author->name, rating, live, kind, tags }' },
        {
          mapping: { slug: 'slug', author: 'author', values: { rating: 'rating', live: 'live', kind: 'kind', tags: 'tags' } }
        }
      ),
      collection({
        rating: { type: 'number', label: 'Rating', required: true },
        live: { type: 'boolean', label: 'Live' },
        kind: { type: 'enum', label: 'Kind', options: [{ value: 'a', label: 'A' }] },
        tags: { type: 'list', label: 'Tags', fields: {} }
      } as never)
    );
    expect(fields.fields).toEqual([
      { key: 'title', label: 'Title', kind: 'text', path: 'title', required: true },
      { key: 'slug', label: 'Address (slug)', kind: 'slug', path: 'slug.current', required: false },
      { key: 'value:rating', label: 'Rating', kind: 'number', path: 'rating', required: true },
      { key: 'value:live', label: 'Live', kind: 'boolean', path: 'live', required: false },
      { key: 'value:kind', label: 'Kind', kind: 'enum', path: 'kind', required: false, options: ['a'] }
    ]);
    expect(fields.skipped.map((s) => s.label)).toEqual(['Author', 'Tags']);
    expect(fields).toMatchObject({ traced: true, unchecked: [] });
  });

  it('carry their collection’s bounds, and name what publishing needs that is not edited here', () => {
    const r = sanityDraftFields(
      editing(
        { groq: '*[_type == "post"]{ _id, title, rating, blurb, "author": author->name }' },
        {
          mapping: { values: { rating: 'rating', blurb: 'blurb', author: 'author' } }
        }
      ),
      collection({
        rating: { type: 'number', label: 'Rating', min: 1, max: 5 },
        blurb: { type: 'string', label: 'Blurb', maxLength: 80 },
        author: { type: 'string', label: 'Author', required: true },
        sku: { type: 'string', label: 'SKU', required: true }
      } as never)
    );
    expect(r.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'value:rating', min: 1, max: 5 }),
        expect.objectContaining({ key: 'value:blurb', maxLength: 80 })
      ])
    );
    // Author is made from another document; SKU is not read at all: neither can be checked before publishing.
    expect(r.unchecked).toEqual(['Author', 'SKU']);
    const rating = r.fields.find((f) => f.key === 'value:rating')!;
    const blurb = r.fields.find((f) => f.key === 'value:blurb')!;
    expect(saveValues([rating, blurb], { 'value:rating': '6', 'value:blurb': 'x'.repeat(81) }, {}, [])).toEqual({
      errors: [
        { key: 'value:rating', message: 'It is at most 5.' },
        { key: 'value:blurb', message: 'It is longer than 80 characters.' }
      ]
    });
    expect(saveValues([rating], { 'value:rating': '0' }, {}, [])).toEqual({
      errors: [{ key: 'value:rating', message: 'It is at least 1.' }]
    });
  });

  it('include the text, when it is Portable Text read straight from the document, as formatted text', () => {
    const text = sanityDraftFields(editing({}, { mapping: { body: 'body' } }), collection());
    expect(text.fields).toContainEqual({ key: 'body', label: 'Text', kind: 'richtext', path: 'body', required: false });
    const said = sanityDraftFields(editing({}, { mapping: { body: 'content', bodyFormat: 'portabletext' } }), collection());
    // Said to be Portable Text, a text can be started in a document that has none.
    expect(said.fields).toContainEqual({ key: 'body', label: 'Text', kind: 'richtext', path: 'content', required: false, startable: true });
    const html = sanityDraftFields(editing({}, { mapping: { body: 'body', bodyFormat: 'html' } }), collection());
    expect(html.fields.some((f) => f.key === 'body')).toBe(false);
    expect(html.skipped).toContainEqual({ label: 'Text', why: 'Its kind of value is edited in Sanity Studio.' });
    const made = sanityDraftFields(
      editing({ groq: '*[_type == "post"]{ _id, title, "body": pt::text(body) }' }, { mapping: { body: 'body' } }),
      collection()
    );
    expect(made.fields.some((f) => f.key === 'body')).toBe(false);
    expect(made.skipped.map((x) => x.label)).toContain('Text');
  });

  it('are none when the query’s records may not be its documents (an _id it makes up)', () => {
    const r = sanityDraftFields(editing({ groq: '*[_type == "post"]{ "_id": other._ref, title }' }), collection());
    expect(r.fields).toEqual([]);
    expect(r.traced).toBe(false);
    expect(r.skipped).toEqual([{ label: 'Every detail', why: expect.stringContaining('_id') }]);
  });
});

describe('what the editor may ask', () => {
  it('is exactly one of the requests, with its own keys and nothing else', () => {
    const base = { published: 'p1', draft: null };
    expect(draftRequestOf({ kind: 'list' })).toEqual({ kind: 'list' });
    expect(draftRequestOf({ kind: 'save', id: 'post-1', base, values: { title: 'T' } })).toEqual({
      kind: 'save',
      id: 'post-1',
      base,
      values: { title: 'T' }
    });
    expect(draftRequestOf({ kind: 'list', id: 'x' })).toBeNull();
    expect(draftRequestOf({ kind: 'publish', id: 'drafts.post-1', base })).toBeNull();
    expect(draftRequestOf({ kind: 'publish', id: 'post-1', base: { published: null, draft: null } })).toBeNull();
    expect(draftRequestOf({ kind: 'save', id: 'post-1', base, values: { title: { $secret: 'x' } } })).toBeNull();
    expect(draftRequestOf({ kind: 'revision', id: 'post-1', variant: 'both', revision: 'r1' })).toBeNull();
    expect(draftRequestOf({ kind: 'delete', id: 'post-1' })).toBeNull();
    // A document's text, only as Portable Text's words hold it and within its bounds.
    const text = { runs: [[{ type: 'p', spans: [{ text: 'Words' }] }], []], kept: [{ key: 'img', label: 'Picture' }] };
    expect(draftRequestOf({ kind: 'save', id: 'post-1', base, values: { body: text } })).toEqual({
      kind: 'save',
      id: 'post-1',
      base,
      values: { body: text }
    });
    for (const bad of [
      { runs: [[]], kept: [{ key: 'img', label: 'Picture' }] },
      { runs: [[{ type: 'table', rows: [[[{ text: 'x' }]]] }]], kept: [] },
      { runs: [[{ type: 'p', spans: [{ text: 'x', link: { type: 'page', target: 'home' } }] }]], kept: [] },
      { runs: [Array.from({ length: 2001 }, () => ({ type: 'p', spans: [{ text: 'x' }] }))], kept: [] },
      { runs: [[]], kept: [], extra: true }
    ])
      expect(draftRequestOf({ kind: 'save', id: 'post-1', base, values: { body: bad } })).toBeNull();
  });
});

describe('the settings form', () => {
  const project = () =>
    applyOperations(createStarterState('blank', 'Forms', false), [
      {
        type: 'collection.create',
        collectionId: 'posts',
        name: 'Posts',
        kind: 'structured',
        pages: { detail: false, archive: false },
        fields: {}
      } as EditOperation
    ]).state;

  it('turns on draft editing with its own secret, keeps both secrets, and reads back into the same form', () => {
    const state = project();
    const form = {
      ...sourceForm(state, state.collections.posts.settings, undefined),
      ...kindChange(sourceForm(state, state.collections.posts.settings, undefined), 'sanity')
    };
    const filled = {
      ...form,
      projectId: 'abc123',
      dataset: 'production',
      groq: '*[_type == "post"]',
      token: 'reader',
      editing: true,
      writeToken: 'editor'
    };
    const draft = sourceDraft(filled, 'posts');
    expect(draft).toMatchObject({
      adapter: 'sanity',
      config: { editing: 'drafts', credentials: { token: { $secret: 'reader' }, writeToken: { $secret: 'editor' } } }
    });
    if (typeof draft === 'string') return;
    const saved = applyOperations(state, [{ ...draft, type: 'source.upsert' } as EditOperation]).state;
    expect(sourceDocProblem(saved.sources!.posts, 'posts')).toBeNull();
    const again = sourceForm(saved, saved.collections.posts.settings, sourceOfCollection(saved, 'posts'));
    expect(again).toMatchObject({ editing: true, writeToken: 'editor', token: 'reader' });
    expect(sourceDraft(again, 'posts')).toEqual(draft);
    expect(sourceDraft({ ...filled, writeToken: '' }, 'posts')).toMatch(/Name the secret/);
    expect(sourceDraft({ ...filled, writeToken: 'reader' }, 'posts')).toMatch(/secret of their own/);
    // Another kind of source edits nothing.
    expect(kindChange(filled, 'rest')).toMatchObject({ editing: false, writeToken: '' });
    // Its removal setting is “unpublish”, whatever the form held.
    expect(sourceDraft({ ...filled, removal: 'keep' }, 'posts')).not.toHaveProperty('removal');
    expect(sourceDraft({ ...filled, editing: false, removal: 'keep' }, 'posts')).toMatchObject({ removal: 'keep' });
  });

  it('sends only the details changed, as Sanity stores them, and says which cannot be', () => {
    const fields = [
      { key: 'title', label: 'Title', kind: 'text', path: 'title', required: true },
      { key: 'value:rating', label: 'Rating', kind: 'number', path: 'rating', required: false },
      { key: 'value:live', label: 'Live', kind: 'boolean', path: 'live', required: false },
      { key: 'slug', label: 'Slug', kind: 'slug', path: 'slug.current', required: false }
    ] as const;
    const was = { title: 'A', 'value:rating': '4', 'value:live': 'no', slug: 'a' };
    expect(saveValues([...fields], { ...was, title: 'B', 'value:rating': '', 'value:live': 'yes' }, was, [])).toEqual({
      values: { title: 'B', 'value:rating': null, 'value:live': true }
    });
    // A yes-or-no detail may be not set, which is neither.
    expect(saveValues([...fields], { ...was, 'value:live': '' }, was, [])).toEqual({ values: { 'value:live': null } });
    expect(saveValues([...fields], { ...was, 'value:live': 'no' }, { ...was, 'value:live': 'yes' }, [])).toEqual({
      values: { 'value:live': false }
    });
    // A stored number is shown as one an author writes, which a Save takes back as it was, never rounded.
    expect(formValue(fields[1], 0.0000001)).toBe('0.0000001');
    for (const n of [1e-21, 1.2345678901234567e-8, 1.5e21, -2.5e-9, 4.5]) expect(Number(formValue(fields[1], n))).toBe(n);
    expect(formValue(fields[1], 1e-21)).toBe('0.000000000000000000001');
    expect(Object.is(Number(formValue(fields[1], -0)), -0)).toBe(true);
    expect(saveValues([...fields], { ...was, 'value:rating': formValue(fields[1], 0.0000001) }, was, [])).toEqual({
      values: { 'value:rating': 0.0000001 }
    });
    expect(saveValues([...fields], { ...was, 'value:rating': ' 4.5 ' }, was, [])).toEqual({ values: { 'value:rating': 4.5 } });
    // Only a number as an author writes one, and one Sanity keeps exactly.
    for (const typed of ['0x10', '1e3', '9007199254740993', 'Infinity', '.5'])
      expect(saveValues([...fields], { ...was, 'value:rating': typed }, was, [])).toEqual({
        errors: [{ key: 'value:rating', message: 'Write a number, such as 12 or 4.5.' }]
      });
    expect(saveValues([...fields], { ...was, 'value:rating': 'lots', slug: 'Not A Slug' }, was, [])).toEqual({
      errors: [
        { key: 'value:rating', message: 'Write a number, such as 12 or 4.5.' },
        { key: 'slug', message: 'Use lowercase letters, numbers and hyphens, such as spring-sale.' }
      ]
    });
    expect(saveValues([...fields], { ...was, title: 'B' }, was, ['title'])).toEqual({ values: {} });
  });

  it('holds a document’s text as a box a run, and sends it as Portable Text’s words with the blocks kept between them', () => {
    const field = { key: 'body', label: 'Text', kind: 'richtext', path: 'body', required: false } as const;
    const kept = [{ key: 'img', label: 'Picture: A heron' }];
    const held = formValue(field, {
      runs: [[{ type: 'p', spans: [{ text: 'Before', strong: true }] }], [{ type: 'ul', items: [[{ text: 'One' }]] }]],
      kept
    });
    expect(held).toEqual({ runs: ['**Before**', '- One'], kept });
    expect(formValue(field, null)).toEqual({ runs: [''], kept: [] });
    expect(formText(held)).toBe('Before\n\n[Picture: A heron]\n\nOne');
    const edited = { runs: ['**Before**, and [more](https://example.com)', '- One\n- Two'], kept };
    expect(changedKeys([field], { body: edited }, { body: held })).toEqual(['body']);
    expect(
      changedKeys(
        [field],
        { body: { ...(held as { runs: string[]; kept: typeof kept }), runs: [...(held as { runs: string[] }).runs] } },
        { body: held }
      )
    ).toEqual([]);
    expect(saveValues([field], { body: edited }, { body: held }, [])).toEqual({
      values: {
        body: {
          runs: [
            [
              {
                type: 'p',
                spans: [
                  { text: 'Before', strong: true },
                  { text: ', and ' },
                  { text: 'more', link: { type: 'url', target: 'https://example.com' } }
                ]
              }
            ],
            [{ type: 'ul', items: [[{ text: 'One' }], [{ text: 'Two' }]] }]
          ],
          kept
        }
      }
    });
    // A table far too long to show is said to be a table, not a failure.
    expect(saveValues([field], { body: { runs: ['| a |\n'.repeat(150_000), ''], kept } }, { body: held }, [])).toEqual({
      errors: [{ key: 'body', message: expect.stringContaining('no tables') }]
    });
    // What Portable Text’s words cannot hold is said before anything is sent.
    expect(saveValues([field], { body: { runs: ['| a | b |\n| --- | --- |\n| 1 | 2 |', ''], kept } }, { body: held }, [])).toEqual({
      errors: [{ key: 'body', message: expect.stringContaining('no tables') }]
    });
    // Set-aside words go back only into the same blocks kept, in the same places.
    expect(sameLayout(edited, held as never)).toBe(true);
    expect(sameLayout(edited, { runs: ['', '', ''], kept: [...kept, { key: 'code', label: 'Code' }] })).toBe(false);
    expect(sameLayout(edited, { runs: ['', ''], kept: [{ key: 'other', label: 'Picture' }] })).toBe(false);
    expect(sameLayout(edited, { runs: ['', ''], kept: [{ key: 'img', label: 'Picture: Another caption' }] })).toBe(true);
    // A change to the second box alone is a change.
    expect(changedKeys([field], { body: { runs: ['**Before**', '- One\n- Two'], kept } }, { body: held })).toEqual(['body']);
    const two = [
      { key: 'a', label: 'Picture' },
      { key: 'b', label: 'Picture' }
    ];
    expect(sameLayout({ runs: ['', '', ''], kept: two }, { runs: ['', '', ''], kept: [two[1], two[0]] })).toBe(false);
  });

  it('sets aside only the boxes of a text the author changed, and puts back only those', () => {
    const kept = [{ key: 'img', label: 'Picture' }];
    const was = { runs: ['Before', 'After'], kept };
    const mine = { runs: ['Before, mine', 'After'], kept };
    const aside = asideOf(mine, was);
    expect(aside).toEqual({ runs: ['Before, mine', null], kept });
    // Sanity changed the other box meanwhile: it stays as Sanity holds it now.
    const now = { runs: ['Before', 'After, theirs'], kept };
    expect(putBackValue(aside, now)).toEqual({ runs: ['Before, mine', 'After, theirs'], kept });
    // Set aside again later, the boxes changed before still go back with the ones changed since.
    const later = asideOf({ runs: ['Before', 'After, theirs, mine'], kept }, now, aside);
    expect(later).toEqual({ runs: ['Before, mine', 'After, theirs, mine'], kept });
    // Its kept blocks changed: it cannot go back, and its words are there to copy.
    const moved = { runs: ['Before', '', 'After'], kept: [...kept, { key: 'code', label: 'Code' }] };
    expect(putBackValue(aside, moved)).toBeNull();
    expect(asideWords(aside)).toBe('Before, mine');
    // Set aside again once the kept blocks changed: the words set aside before stay, to copy.
    const again = asideOf({ runs: ['Before', '', 'After, again'], kept: moved.kept }, moved, aside);
    expect(again).toEqual({ runs: [null, null, 'After, again'], kept: moved.kept, earlier: 'Before, mine' });
    expect(putBackValue(again, moved)).toEqual({ runs: ['Before', '', 'After, again'], kept: moved.kept });
    expect(leftAside(again)).toEqual({ runs: [null, null, null], kept: moved.kept, earlier: 'Before, mine' });
    expect(asideWords(again)).toBe('Before, mine\n\nAfter, again');
    expect(leftAside(aside)).toBeNull();
    expect(asideOf('A title', 'Old title')).toBe('A title');
    expect(putBackValue('A title', 'Theirs')).toBe('A title');
  });

  it('says a document never published is not published, and one with changes has them', () => {
    expect(draftStatus({ published: false, draft: true })).toBe('Draft, not published');
    expect(draftStatus({ published: true, draft: true })).toBe('Published, with unpublished changes');
    expect(draftStatus({ published: true, draft: false })).toBe('Published');
  });
});

describe('pictures and files (#4653)', () => {
  it('reads a picture or file whose asset was removed, its description kept, as none: never a record that fails the sync', () => {
    const item = {
      _id: 'p1',
      title: 'A post',
      mainImage: { _type: 'image', alt: 'Kept', caption: 'Kept too' },
      hero: { _type: 'heroImage', alt: 'A type of the schema’s own' },
      projected: { _type: 'image', url: 'https://cdn.sanity.io/images/p/d/abc-800x600.jpg' },
      episode: { _type: 'file', asset: null },
      noType: { alt: 'x' },
      named: { _type: 'person', name: 'Ann' }
    };
    const fields = { episode: { type: 'audio' }, photo: { type: 'image' }, who: { type: 'text' } } as unknown as Parameters<
      typeof mapRecord
    >[2];
    const map = (mapping: Partial<Parameters<typeof mapRecord>[1]>) =>
      mapRecord(item, { externalId: '_id', title: 'title', ...mapping }, fields, 0);
    const none = map({ featuredImageUrl: 'mainImage', values: { episode: 'episode', photo: 'hero' } });
    expect(none.featuredImage).toBeUndefined();
    expect(none.values).toBeUndefined();
    expect(map({ featuredImageUrl: 'hero' }).featuredImage).toBeUndefined();
    // A picture read by its address is still that picture.
    expect(map({ featuredImageUrl: 'projected', values: { photo: 'projected' } })).toMatchObject({
      featuredImage: { $image: { url: 'https://cdn.sanity.io/images/p/d/abc-800x600.jpg' } },
      values: { photo: { $image: { url: 'https://cdn.sanity.io/images/p/d/abc-800x600.jpg' } } }
    });
    // Anything else there that is no picture is still said, and a detail that is no picture or recording is read as ever.
    expect(() => map({ featuredImageUrl: 'noType' })).toThrow(/featured image/);
    expect(() => map({ values: { photo: 'noType' } })).toThrow(/photo/);
    expect(() => map({ values: { who: 'named' } })).toThrow(/who/);
  });

  it('are the featured image and the image and audio fields, edited at the object holding their asset', () => {
    const r = sanityDraftFields(
      editing({}, { mapping: { featuredImageUrl: 'mainImage.asset.url', values: { hero: 'hero', episode: 'episode.asset' } } }),
      collection({ hero: { type: 'image', label: 'Hero', required: true }, episode: { type: 'audio', label: 'Episode' } } as never)
    );
    expect(r.fields.filter((f) => f.kind === 'image' || f.kind === 'file')).toEqual([
      { key: 'value:hero', label: 'Hero', kind: 'image', path: 'hero', required: true },
      { key: 'value:episode', label: 'Episode', kind: 'file', path: 'episode', required: false },
      { key: 'featuredImage', label: 'Featured image', kind: 'image', path: 'mainImage', required: false }
    ]);
    expect(r.skipped).toEqual([]);
  });

  it('are edited only where the query reads them straight from the document', () => {
    const r = sanityDraftFields(
      editing(
        { groq: '*[_type == "post"]{ _id, title, "photo": mainImage.asset->url, "cover": cover.asset.url }' },
        { mapping: { featuredImageUrl: 'photo', values: { cover: 'cover' } } }
      ),
      collection({ cover: { type: 'image', label: 'Cover' } } as never)
    );
    expect(r.fields.find((f) => f.key === 'value:cover')).toMatchObject({ kind: 'image', path: 'cover' });
    expect(r.fields.some((f) => f.key === 'featuredImage')).toBe(false);
    expect(r.skipped.find((s) => s.label === 'Featured image')?.why).toMatch(/makes it from photo/);
  });

  it('are asked to upload by exactly a document and a detail, and saved by the asset alone', () => {
    expect(draftRequestOf({ kind: 'upload', id: 'post-1', key: 'featuredImage' })).toEqual({
      kind: 'upload',
      id: 'post-1',
      key: 'featuredImage'
    });
    expect(draftRequestOf({ kind: 'upload', id: 'post-1', key: 'featuredImage', path: '/etc/passwd' })).toBeNull();
    expect(draftRequestOf({ kind: 'upload', id: 'post-1' })).toBeNull();
    const base = { published: 'p1', draft: null };
    const ref = 'image-abc123-800x600-jpg';
    expect(draftRequestOf({ kind: 'save', id: 'post-1', base, values: { featuredImage: { ref } } })).toMatchObject({
      values: { featuredImage: { ref } }
    });
    expect(draftRequestOf({ kind: 'save', id: 'post-1', base, values: { featuredImage: { ref, url: 'https://x' } } })).toBeNull();
    expect(draftRequestOf({ kind: 'save', id: 'post-1', base, values: { featuredImage: { ref: 'image-../x' } } })).toBeNull();
  });

  it('are held in the form as their asset’s ID, and sent as it, or as none when removed', () => {
    const image = { key: 'featuredImage', label: 'Featured image', kind: 'image', path: 'mainImage', required: false } as const;
    const file = { key: 'value:episode', label: 'Episode', kind: 'file', path: 'episode', required: false } as const;
    const ref = 'image-abc123-800x600-jpg';
    expect(formValue(image, { ref })).toBe(ref);
    expect(formValue(image, null)).toBe('');
    const was = { featuredImage: ref, 'value:episode': 'file-f00d-mp3' };
    expect(saveValues([image, file], { featuredImage: 'image-def456-10x20-png', 'value:episode': '' }, was, [])).toEqual({
      values: { featuredImage: { ref: 'image-def456-10x20-png' }, 'value:episode': null }
    });
    expect(saveValues([image], { featuredImage: 'file-f00d-mp3' }, was, [])).toEqual({
      errors: [{ key: 'featuredImage', message: 'It is not a picture.' }]
    });
  });

  it('preview a raster picture made small, an SVG drawing as it is, and a file not at all', () => {
    expect(sanityPreviewUrl('image-abc123-800x600-jpg', 'abc123', 'production')).toBe(
      'https://cdn.sanity.io/images/abc123/production/abc123-800x600.jpg?w=640&h=360&fit=max&auto=format'
    );
    expect(sanityPreviewUrl('image-abc123-800x600-svg', 'abc123', 'production')).toBe(
      'https://cdn.sanity.io/images/abc123/production/abc123-800x600.svg'
    );
    expect(sanityPreviewUrl('file-f00d-mp3', 'abc123', 'production')).toBeNull();
    expect(sanityAssetUrl('file-f00d-mp3', 'abc123', 'production')).toBe('https://cdn.sanity.io/files/abc123/production/f00d.mp3');
    expect(sanityAssetLabel('image-abc123-800x600-jpg')).toBe('JPG picture, 800 × 600 pixels');
    expect(sanityAssetLabel('image-abc123-800x600-svg')).toBe('SVG drawing');
    expect(sanityAssetLabel('file-f00d-mp3')).toBe('MP3 file');
  });
});
