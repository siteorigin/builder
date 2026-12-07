/**
 * A Sanity source whose drafts are edited from Builder (#4651): how it is set up and what it may edit. It edits with a
 * secret of its own that no read ever sends, only once the author approved those settings to edit (a save in Source
 * settings, never the assistant's approval), and only the details its query takes straight from the document.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import type { CollectionDoc, SourceDoc } from '@shared/types';
import { editsDrafts, sourceDocProblem, sourceReadSecretNames, sourceSecretNames, writeSecretName } from '@shared/sources';
import { groqProvenance, sanityDraftFields } from '@shared/sanity-drafts';
import { createApprovalStore } from '../../src/main/sources/approvals';
import { readSecretNames } from '../../src/main/sources/sync';
import { draftRequestOf } from '../../src/main/sources/draft-editing';
import { sourceDraft, sourceForm, sourceOfCollection, kindChange } from '../../src/renderer/src/lib/sources';
import { saveValues } from '../../src/renderer/src/lib/sanity-drafts';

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
    // Once approved to edit with, a secret never reads, even after the source that edited with it is gone.
    expect(readSecretNames({ sources: { other } }, other, ['editor'])).toMatchObject({ refused: expect.any(String) });
  });
});

describe('the approval to edit drafts', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const store = () => {
    const home = mkdtempSync(join(tmpdir(), 'sanity-approvals-'));
    dirs.push(home);
    return createApprovalStore(() => join(home, 'source-approvals.json')).in(join(home, 'project'));
  };

  it('is given only by a save that asks for it, and covers the settings and the mapping it was given with', async () => {
    const approvals = store();
    const source = editing();
    await approvals.approve('p1', source);
    expect(await approvals.approved('p1', source)).toBe(true);
    expect(await approvals.approved('p1', source, { write: true })).toBe(false);
    expect(await approvals.writeSecrets('p1')).toEqual([]);
    await approvals.approve('p1', source, { write: true });
    expect(await approvals.approved('p1', source, { write: true })).toBe(true);
    expect(await approvals.writeSecrets('p1')).toEqual(['editor']);
    // Mapped differently (another document path written as the title): no longer approved to edit.
    expect(await approvals.approved('p1', { ...source, mapping: { title: 'name' } }, { write: true })).toBe(false);
    expect(await approvals.approved('p1', { ...source, config: { ...source.config, projectId: 'other1' } }, { write: true })).toBe(false);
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
  });

  it('are none when the query’s records may not be its documents (an _id it makes up)', () => {
    const r = sanityDraftFields(editing({ groq: '*[_type == "post"]{ "_id": other._ref, title }' }), collection());
    expect(r.fields).toEqual([]);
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
  });

  it('sends only the details changed, as Sanity stores them, and says which cannot be', () => {
    const fields = [
      { key: 'title', label: 'Title', kind: 'text', path: 'title', required: true },
      { key: 'value:rating', label: 'Rating', kind: 'number', path: 'rating', required: false },
      { key: 'value:live', label: 'Live', kind: 'boolean', path: 'live', required: false },
      { key: 'slug', label: 'Slug', kind: 'slug', path: 'slug.current', required: false }
    ] as const;
    const was = { title: 'A', 'value:rating': '4', 'value:live': false, slug: 'a' };
    expect(saveValues([...fields], { ...was, title: 'B', 'value:rating': '', 'value:live': true }, was, [])).toEqual({
      values: { title: 'B', 'value:rating': null, 'value:live': true }
    });
    expect(saveValues([...fields], { ...was, 'value:rating': 'lots', slug: 'Not A Slug' }, was, [])).toEqual({
      errors: [
        { key: 'value:rating', message: 'Write a number, such as 12 or 4.5.' },
        { key: 'slug', message: 'Use lowercase letters, numbers and hyphens, such as spring-sale.' }
      ]
    });
    expect(saveValues([...fields], { ...was, title: 'B' }, was, ['title'])).toEqual({ values: {} });
  });
});
