/**
 * The Connect external source dialog's settings (#678): what the author types becomes the source's whole
 * `source.upsert`, and a saved source reads back into the same form; a sync's result is said in a sentence; and
 * Detach is one step that drops the collection's source and the source's settings together.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { droppedLinksText, missingPicturesText, sourceDocProblem, sourceEndpoint, sourceRequestChanges } from '@shared/sources';
import type { EditOperation } from '@shared/ops';
import {
  addressProblem,
  bodyFormatChoices,
  bodyFormatShown,
  converterTemplate,
  detachOps,
  draftSecretNames,
  freeSourceId,
  kindChange,
  possessive,
  sourceDraft,
  sourceForm,
  sourceOfCollection,
  syncSummary,
  textChange
} from '../../src/renderer/src/lib/sources';
import { converterProblems } from '../../src/main/sources/converter';

function project() {
  return applyOperations(createStarterState('blank', 'Forms', false), [
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      pages: { detail: false, archive: false },
      fields: { role: { type: 'string', label: 'Role', default: '' } }
    } as EditOperation
  ]).state;
}

describe('the Connect dialog’s settings', () => {
  it('make a REST source with its headers, pages and mapping, and read back into the same form', () => {
    const state = project();
    const form = sourceForm(state, state.collections.team.settings, undefined);
    expect(form).toMatchObject({
      sourceId: 'team',
      name: 'Team source',
      adapter: 'rest',
      shape: 'mapping',
      removal: 'unpublish',
      converter: converterTemplate(state.collections.team.settings)
    });
    const draft = sourceDraft(
      {
        ...form,
        url: ' https://api.example/team ',
        headers: [
          { name: 'Authorization', value: 'Bearer ${secret:team-token}' },
          { name: '', value: 'ignored' }
        ],
        itemsPath: 'data.items',
        paging: 'page',
        pageParam: 'page',
        pageSizeParam: 'per_page',
        pageSize: '50',
        mapping: { title: 'fields.fullName', featuredImageUrl: ' fields.avatar.url ', 'values.role': 'fields.jobTitle', slug: '' },
        removal: 'keep'
      },
      'team'
    );
    expect(draft).toEqual({
      sourceId: 'team',
      name: 'Team source',
      adapter: 'rest',
      collectionId: 'team',
      config: {
        url: 'https://api.example/team',
        headers: { Authorization: 'Bearer ${secret:team-token}' },
        itemsPath: 'data.items',
        pagination: { type: 'page', param: 'page', size: 50, sizeParam: 'per_page' }
      },
      mapping: { title: 'fields.fullName', featuredImageUrl: 'fields.avatar.url', values: { role: 'fields.jobTitle' } },
      removal: 'keep'
    });
    if (typeof draft === 'string') return;
    expect(draftSecretNames(draft)).toEqual(['team-token']);
    const saved = applyOperations(state, [{ ...draft, type: 'source.upsert' } as EditOperation]).state;
    expect(sourceDocProblem(saved.sources!.team, 'team')).toBeNull();
    const again = sourceForm(saved, saved.collections.team.settings, sourceOfCollection(saved, 'team'));
    expect(sourceDraft(again, 'team')).toEqual(draft);
  });

  it('keep where groupings, search settings and Portable Text are read, and read them back (#2169)', () => {
    const state = project();
    const form = sourceForm(state, state.collections.team.settings, undefined);
    const draft = sourceDraft(
      {
        ...form,
        adapter: 'sanity',
        projectId: 'abc123',
        dataset: 'production',
        groq: '*[_type == "post"]',
        bodyFormat: 'portabletext',
        mapping: {
          body: 'content',
          'terms.categories': ' categories ',
          'terms.tags': '',
          seoTitle: 'seo.title',
          description: 'seo.summary',
          canonical: 'seo.canonical',
          noindex: 'seo.hidden'
        }
      },
      'team'
    );
    expect(draft).toMatchObject({
      mapping: {
        body: 'content',
        bodyFormat: 'portabletext',
        seoTitle: 'seo.title',
        description: 'seo.summary',
        canonical: 'seo.canonical',
        noindex: 'seo.hidden',
        terms: { categories: 'categories' }
      }
    });
    expect(typeof draft !== 'string' && Object.keys(draft.mapping ?? {}).sort()).toEqual([
      'body',
      'bodyFormat',
      'canonical',
      'description',
      'noindex',
      'seoTitle',
      'terms'
    ]);
    if (typeof draft === 'string') return;
    const saved = applyOperations(state, [{ ...draft, type: 'source.upsert' } as EditOperation]).state;
    expect(sourceDocProblem(saved.sources!.team, 'team')).toBeNull();
    const again = sourceForm(saved, saved.collections.team.settings, sourceOfCollection(saved, 'team'));
    expect(again.mapping).toMatchObject({ 'terms.categories': 'categories', seoTitle: 'seo.title' });
    expect(sourceDraft(again, 'team')).toEqual(draft);
  });

  it('keep a first page numbered 0, and every setting they do not show, when a source is changed', () => {
    const state = project();
    const form = sourceForm(state, state.collections.team.settings, undefined);
    const zero = sourceDraft(
      { ...form, url: 'https://api.example/team', paging: 'page', pageParam: 'p', pageSize: '20', pageStart: '0' },
      'team'
    );
    expect(zero).toMatchObject({ config: { pagination: { type: 'page', param: 'p', size: 20, start: 0 } } });
    if (typeof zero === 'string') return;
    const saved = applyOperations(state, [{ ...zero, type: 'source.upsert' } as EditOperation]).state;
    const renamed = sourceDraft({ ...sourceForm(saved, saved.collections.team.settings, saved.sources!.team), name: 'Renamed' }, 'team');
    expect(renamed).toEqual({ ...zero, name: 'Renamed' });
    expect(
      sourceDraft({ ...form, url: 'https://a.example', paging: 'page', pageParam: 'p', pageSize: '20', pageStart: 'one' }, 'team')
    ).toMatch(/whole number/);
  });

  it('make each kind’s own settings, a converter instead of a mapping, and say what is missing', () => {
    const state = project();
    const form = sourceForm(state, state.collections.team.settings, undefined);
    expect(
      sourceDraft({ ...form, adapter: 'sanity', projectId: 'abc', dataset: 'production', groq: '*[_type=="p"]', token: 'sn' }, 'team')
    ).toMatchObject({
      config: { projectId: 'abc', dataset: 'production', groq: '*[_type=="p"]', credentials: { token: { $secret: 'sn' } } }
    });
    expect(sourceDraft({ ...form, adapter: 'strapi', url: 'https://cms.example', resource: 'articles' }, 'team')).toMatchObject({
      config: { url: 'https://cms.example', resource: 'articles' }
    });
    // Directus (#5362): its address with the path it is served under, its collection, the field it is read in order of
    // and its token, each read back into the same form; none of them a setting of any other kind.
    const directus = sourceDraft(
      { ...form, adapter: 'directus', url: ' https://example.com/cms ', resource: 'articles', sortField: 'article_uuid', token: 'dx' },
      'team'
    );
    expect(directus).toMatchObject({
      adapter: 'directus',
      config: { url: 'https://example.com/cms', resource: 'articles', sortField: 'article_uuid', credentials: { token: { $secret: 'dx' } } }
    });
    if (typeof directus === 'string') return;
    const saved = applyOperations(state, [{ ...directus, type: 'source.upsert' } as EditOperation]).state;
    expect(sourceDocProblem(saved.sources![directus.sourceId])).toBeNull();
    expect(sourceForm(saved, saved.collections.team.settings, saved.sources![directus.sourceId])).toMatchObject({
      adapter: 'directus',
      url: 'https://example.com/cms',
      resource: 'articles',
      sortField: 'article_uuid',
      token: 'dx'
    });
    // Where it is read, as the author is asked about it: the collection's own address under the path it is served at.
    expect(sourceEndpoint(directus)).toEqual({ host: 'example.com', where: 'https://example.com/cms/items/articles' });
    expect(sourceRequestChanges(directus, { ...directus, config: { ...directus.config, sortField: 'id' } })).toEqual([
      'the field it is read in order of'
    ]);
    expect(
      sourceDraft({ ...form, adapter: 'directus', url: 'https://example.com', resource: 'articles', sortField: ' article_uuid ' }, 'team')
    ).toMatchObject({ config: { sortField: 'article_uuid' } });
    expect(
      sourceDraft({ ...form, adapter: 'directus', url: 'https://example.com', resource: 'articles', sortField: '   ' }, 'team')
    ).not.toHaveProperty('config.sortField');
    expect(sourceDraft({ ...form, adapter: 'directus', url: 'https://example.com', resource: 'articles' }, 'team')).not.toHaveProperty(
      'config.sortField'
    );
    expect(
      sourceDraft({ ...form, adapter: 'strapi', url: 'https://cms.example', resource: 'articles', sortField: 'x' }, 'team')
    ).not.toHaveProperty('config.sortField');
    const wp = sourceDraft({ ...form, adapter: 'wordpress', url: 'https://blog.example', token: 'ignored' }, 'team');
    expect(wp).toMatchObject({ config: { url: 'https://blog.example' } });
    expect(wp).not.toHaveProperty('config.credentials');
    expect(sourceDraft({ ...form, adapter: 'contentful', spaceId: 'sp1', contentType: 'person', token: 'cda' }, 'team')).toMatchObject({
      config: { spaceId: 'sp1', contentType: 'person', credentials: { token: { $secret: 'cda' } } }
    });
    // Storyblok (#5366): Europe is saved as no region, and blank filters are no filters.
    const sb = sourceDraft(
      {
        ...form,
        adapter: 'storyblok',
        region: 'us',
        contentType: ' article ',
        startsWith: 'blog/',
        resolveRelations: ' post.authors , post.categories,post.authors ',
        token: 'sb'
      },
      'team'
    );
    expect(sb).toMatchObject({
      config: {
        region: 'us',
        contentType: 'article',
        startsWith: 'blog/',
        resolveRelations: 'post.authors,post.categories',
        credentials: { token: { $secret: 'sb' } }
      }
    });
    expect(
      sourceDocProblem({
        schemaVersion: 1,
        id: 's',
        name: 'S',
        adapter: 'storyblok',
        collectionId: 'team',
        config: (sb as { config: object }).config
      } as never)
    ).toBeNull();
    const eu = sourceDraft(
      { ...form, adapter: 'storyblok', region: 'eu', contentType: '', startsWith: '  ', resolveRelations: ' ', token: 'sb' },
      'team'
    );
    expect(eu).toMatchObject({ config: { credentials: { token: { $secret: 'sb' } } } });
    expect(Object.keys((eu as { config: object }).config)).toEqual(['credentials']);
    const back = sourceForm(state, state.collections.team.settings, {
      adapter: 'storyblok',
      config: { region: 'ap', startsWith: 'news/', resolveRelations: 'post.authors', credentials: { token: { $secret: 'sb' } } }
    } as never);
    expect([back.adapter, back.region, back.startsWith, back.contentType, back.resolveRelations, back.token]).toEqual([
      'storyblok',
      'ap',
      'news/',
      '',
      'post.authors',
      'sb'
    ]);
    // A kind of source that takes no relations is never sent them.
    const other = sourceDraft(
      { ...form, adapter: 'contentful', spaceId: 'sp1', contentType: 'person', resolveRelations: 'post.authors', token: 'cda' },
      'team'
    );
    expect(other).toMatchObject({ config: { spaceId: 'sp1', contentType: 'person' } });
    expect(other).not.toHaveProperty('config.resolveRelations');
    expect(sourceForm(state, state.collections.team.settings, undefined).region).toBe('eu');
    // Contentful's content type and token are never carried to Storyblok's server, or back.
    expect(kindChange({ ...form, adapter: 'contentful', contentType: 'teamMember', token: 'cda' }, 'storyblok')).toMatchObject({
      contentType: '',
      token: ''
    });
    expect(kindChange({ ...form, adapter: 'storyblok', contentType: 'article', token: 'sb' }, 'contentful')).toMatchObject({
      contentType: '',
      token: ''
    });
    expect(kindChange({ ...form, adapter: 'sanity', token: 'sn' }, 'strapi')).not.toHaveProperty('token');
    expect(
      sourceDraft(
        { ...form, adapter: 'graphql', url: 'https://api.example/gql', graphql: '{ people { id } }', variables: '{ "first": 5 }' },
        'team'
      )
    ).toMatchObject({ config: { graphql: '{ people { id } }', variables: { first: 5 } } });
    expect(sourceDraft({ ...form, adapter: 'graphql', url: 'https://api.example/gql', graphql: '{ a }', variables: '[1]' }, 'team')).toBe(
      'The variables are a JSON object: { "first": 50 }.'
    );
    const named = sourceDraft(
      { ...form, adapter: 'graphql', url: 'https://api.example/gql', graphql: 'query A { a } query B { b }', operationName: ' B ' },
      'team'
    );
    expect(named).toMatchObject({ config: { operationName: 'B' } });
    expect(
      sourceDraft({ ...form, adapter: 'graphql', url: 'https://api.example/gql', graphql: '{ a }', operationName: '  ' }, 'team')
    ).not.toHaveProperty('config.operationName');
    expect(
      sourceForm(state, state.collections.team.settings, {
        adapter: 'graphql',
        config: { url: 'https://api.example/gql', graphql: '{ a }', operationName: 'B' }
      } as never).operationName
    ).toBe('B');
    expect(sourceDraft({ ...form, paging: 'cursor', pageParam: 'after' }, 'team')).toMatch(/where each reply gives the next one/);
    // A GraphQL source pages by cursor only, its variable named with or without its $ (#2168); a REST way of paging
    // left in the form from another kind is no setting of a GraphQL source.
    const gql = {
      ...form,
      adapter: 'graphql' as const,
      url: 'https://api.example/gql',
      graphql: 'query($after: String) { posts(after: $after) { nodes { id } } }',
      itemsPath: 'data.posts.nodes'
    };
    const cursor = sourceDraft({ ...gql, paging: 'cursor', pageParam: '$after', cursorPath: 'data.posts.pageInfo.endCursor' }, 'team');
    expect(cursor).toMatchObject({
      config: { pagination: { type: 'cursor', param: 'after', cursorPath: 'data.posts.pageInfo.endCursor' } }
    });
    if (typeof cursor !== 'string') {
      const saved = applyOperations(state, [{ ...cursor, type: 'source.upsert' } as EditOperation]).state;
      expect(sourceDraft(sourceForm(saved, saved.collections.team.settings, saved.sources!.team), 'team')).toEqual(cursor);
    }
    expect(sourceDraft({ ...gql, paging: 'cursor', pageParam: 'after' }, 'team')).toMatch(/which variable takes the cursor/);
    expect(sourceDraft({ ...gql, paging: 'cursor', cursorPath: 'data.posts.pageInfo.endCursor' }, 'team')).toMatch(
      /which variable takes the cursor/
    );
    for (const paging of ['page', 'offset', 'nextLink'] as const) {
      const rest = sourceDraft({ ...gql, paging, pageParam: 'p', pageSize: '20' }, 'team');
      expect(rest).toMatchObject({ config: { url: 'https://api.example/gql' } });
      expect(rest).not.toHaveProperty('config.pagination');
    }
    // Another kind of source starts its paging again: a REST query parameter is no GraphQL variable.
    const restCursor = {
      ...form,
      url: 'https://api.example/team',
      paging: 'cursor' as const,
      pageParam: 'cursor',
      pageSizeParam: 'n',
      pageSize: '20',
      pageStart: '0',
      cursorPath: 'meta.next',
      nextPath: 'links.next'
    };
    expect(kindChange(restCursor, 'graphql')).toEqual({
      adapter: 'graphql',
      paging: 'none',
      pageParam: '',
      pageSizeParam: '',
      pageSize: '',
      pageStart: '',
      cursorPath: '',
      nextPath: ''
    });
    expect(kindChange(restCursor, 'rest')).toEqual({});
    expect(sourceDraft({ ...form, name: ' ' }, 'team')).toBe('Give the source a name.');
    const converted = sourceDraft({ ...form, url: 'https://api.example/team', shape: 'converter', mapping: { title: 'x' } }, 'team');
    expect(converted).toMatchObject({ converter: converterTemplate(state.collections.team.settings) });
    expect(converted).not.toHaveProperty('mapping');
    // The converter it starts from is one that may run.
    expect(converterProblems(form.converter)).toEqual([]);
  });

  it('make a Notion source from its data source ID however it is pasted, and read it back (#5367)', () => {
    const state = project();
    const form = sourceForm(state, state.collections.team.settings, undefined);
    const id = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';
    const draft = sourceDraft(
      { ...form, adapter: 'notion', dataSourceId: ` collection://${id.replace(/-/g, '').toUpperCase()} `, token: 'notion-token' },
      'team'
    );
    expect(draft).toMatchObject({ adapter: 'notion', config: { dataSourceId: id, credentials: { token: { $secret: 'notion-token' } } } });
    if (typeof draft === 'string') return;
    const { sourceId, ...rest } = draft;
    const doc = { schemaVersion: 1, id: sourceId, ...rest };
    expect(sourceDocProblem(doc)).toBeNull();
    expect(sourceForm(state, state.collections.team.settings, doc as never)).toMatchObject({
      adapter: 'notion',
      dataSourceId: id,
      token: 'notion-token'
    });
    expect(sourceDraft({ ...form, adapter: 'notion', dataSourceId: '9A8B7C6D5E4F43219ABCDEF012345678', token: 'n' }, 'team')).toMatchObject(
      { config: { dataSourceId: '9a8b7c6d-5e4f-4321-9abc-def012345678' } }
    );
    expect(sourceDraft({ ...form, adapter: 'notion', dataSourceId: 'https://www.notion.so/Team-abc', token: 'n' }, 'team')).toMatch(
      /^The data source ID is not one Notion gives/
    );
  });

  it('make an Airtable source from its base and table, or a link to the table pasted into either, and read it back (#5365)', () => {
    const state = project();
    const form = {
      ...sourceForm(state, state.collections.team.settings, undefined),
      adapter: 'airtable' as const,
      token: 'airtable-token'
    };
    const base = 'appQ4rT9xLm2KdP7v';
    const table = 'tblA1b2C3d4E5f6G7';
    const link = `https://airtable.com/${base}/${table}/viwZzzzzzzzzzzzzz?blocks=hide`;
    const draft = sourceDraft({ ...form, baseId: ` ${base} `, table: ' Team members ' }, 'team');
    expect(draft).toMatchObject({
      adapter: 'airtable',
      config: { baseId: base, table: 'Team members', credentials: { token: { $secret: 'airtable-token' } } }
    });
    if (typeof draft === 'string') return;
    const { sourceId, ...rest } = draft;
    const doc = { schemaVersion: 1, id: sourceId, ...rest };
    expect(sourceDocProblem(doc)).toBeNull();
    expect(sourceForm(state, state.collections.team.settings, doc as never)).toMatchObject({
      adapter: 'airtable',
      baseId: base,
      table: 'Team members',
      token: 'airtable-token'
    });
    // A link pasted into either field fills in both, so the dialog has both to test with.
    expect(textChange(form, 'baseId', link)).toEqual({ baseId: base, table });
    expect(textChange({ ...form, table: 'Old' }, 'table', link)).toEqual({ baseId: base, table });
    // A link to no table, or one typed letter by letter, stays as it is typed.
    expect(textChange({ ...form, table: 'Kept' }, 'baseId', `https://airtable.com/${base}`)).toEqual({
      baseId: `https://airtable.com/${base}`
    });
    expect(textChange({ ...form, baseId: link.slice(0, -1) }, 'baseId', link)).toEqual({ baseId: link });
    // Pasted into the table beside another base's ID, it stays as pasted, and the draft says they disagree.
    const otherBase = { ...form, baseId: 'appOtherBase00000' };
    expect(textChange(otherBase, 'table', link)).toEqual({ table: link });
    const otherLink = { ...form, baseId: 'https://airtable.com/appOtherBase00000/tblOther000000000' };
    expect(textChange(otherLink, 'table', link)).toEqual({ table: link });
    expect(textChange(form, 'baseId', 'app')).toEqual({ baseId: 'app' });
    // Another kind's fields are its own.
    expect(textChange({ ...form, adapter: 'rest' }, 'url', link)).toEqual({ url: link });
    // Saved as the IDs the link names, however it reaches the draft.
    expect(sourceDraft({ ...form, baseId: link, table: '' }, 'team')).toMatchObject({ config: { baseId: base, table } });
    expect(sourceDraft({ ...form, baseId: base, table: link }, 'team')).toMatchObject({ config: { baseId: base, table } });
    expect(sourceDraft({ ...form, baseId: '', table: link }, 'team')).toMatchObject({ config: { baseId: base, table } });
    expect(sourceDraft({ ...form, baseId: link, table: 'Team' }, 'team')).toMatchObject({ config: { baseId: base, table: 'Team' } });
    expect(sourceDraft({ ...form, baseId: 'appOtherBase00000', table: link }, 'team')).toMatch(
      /^The table’s link is to a table in another base/
    );
    expect(sourceDraft({ ...form, baseId: 'base', table }, 'team')).toMatch(/^The base ID is not one Airtable gives/);
    expect(sourceDraft({ ...form, baseId: base, table: '..' }, 'team')).toMatch(/^The table is not/);
    // An Airtable token is sent to Airtable alone.
    expect({ ...form, ...kindChange(form, 'notion') }.token).toBe('');
    const notion = { ...form, adapter: 'notion' as const, token: 'notion-token' };
    expect({ ...notion, ...kindChange(notion, 'airtable') }.token).toBe('');
  });

  it('make a Ghost source of its posts or its pages, signed in with its Content API key, and read it back (#5361)', () => {
    const state = project();
    const form = sourceForm(state, state.collections.team.settings, undefined);
    const posts = sourceDraft({ ...form, adapter: 'ghost', url: 'https://blog.example', token: 'ghost-key' }, 'team');
    expect(posts).toMatchObject({
      adapter: 'ghost',
      config: { url: 'https://blog.example', credentials: { token: { $secret: 'ghost-key' } } }
    });
    expect(posts).not.toHaveProperty('config.resource');
    const pages = sourceDraft({ ...form, adapter: 'ghost', url: 'https://blog.example', resource: 'pages', token: 'ghost-key' }, 'team');
    expect(pages).toMatchObject({ config: { resource: 'pages' } });
    // What one kind reads is never taken over by another: a WordPress source's pages are no Ghost setting, nor a Ghost
    // source's pages a Strapi collection.
    const wp = { ...form, adapter: 'wordpress' as const, url: 'https://blog.example', resource: 'pages', token: 'ghost-key' };
    const ghost = { ...wp, ...kindChange(wp, 'ghost') };
    expect(ghost.resource).toBe('');
    // Nor a token named for another kind sent to Ghost as its key, or the other way.
    expect(ghost.token).toBe('');
    const notion = { ...form, adapter: 'notion' as const, token: 'notion-token' };
    expect({ ...notion, ...kindChange(notion, 'ghost') }.token).toBe('');
    const fromWp = sourceDraft({ ...ghost, token: 'ghost-key' }, 'team');
    expect(typeof fromWp === 'object' && fromWp.config).toEqual({
      url: 'https://blog.example',
      credentials: { token: { $secret: 'ghost-key' } }
    });
    const pagesGhost = { ...ghost, resource: 'pages', token: 'ghost-key' };
    expect({ ...pagesGhost, ...kindChange(pagesGhost, 'strapi') }).toMatchObject({ resource: '', token: '' });
    for (const draft of [posts, pages]) {
      if (typeof draft === 'string') throw new Error(draft);
      const saved = applyOperations(state, [{ ...draft, type: 'source.upsert' } as EditOperation]).state;
      const doc = saved.sources![draft.sourceId];
      expect(sourceDocProblem(doc)).toBeNull();
      expect(sourceDraft(sourceForm(saved, saved.collections.team.settings, doc), 'team')).toEqual(draft);
    }
    // Its posts saved by name (as the AI tool may) read back as the same choice the dialog makes for them.
    const named = applyOperations(state, [
      {
        type: 'source.upsert',
        sourceId: 'g',
        name: 'G',
        adapter: 'ghost',
        collectionId: 'team',
        config: { url: 'https://blog.example', resource: 'posts', credentials: { token: { $secret: 'k' } } }
      } as EditOperation
    ]).state;
    expect(sourceForm(named, named.collections.team.settings, named.sources!.g).resource).toBe('');
    expect(addressProblem({ ...form, adapter: 'ghost', url: 'blog.example' })).toMatch(/such as https:\/\/blog\.example\.com/);
  });

  it('give a new source an ID no other source has', () => {
    const state = project();
    expect(freeSourceId(state, 'team')).toBe('team');
    state.sources = {
      team: { schemaVersion: 1, id: 'team', name: 'Old', adapter: 'rest', collectionId: 'other', config: { url: 'https://a.example' } }
    };
    expect(freeSourceId(state, 'team')).toBe('team-2');
    state.sources['team-2'] = { ...state.sources.team, id: 'team-2' };
    expect(freeSourceId(state, 'team')).toBe('team-3');
  });
});

describe('what the Connect dialog says of its address and text format (#4202)', () => {
  it('says at the address what is wrong with it and what a usable one looks like, and nothing of one not yet given', () => {
    const state = project();
    const form = sourceForm(state, state.collections.team.settings, undefined);
    expect(addressProblem({ ...form, adapter: 'wordpress', url: 'not-a-url' })).toBe(
      'This address cannot be read. A usable one is a full web address, such as https://blog.example.com.'
    );
    expect(addressProblem({ ...form, adapter: 'rest', url: 'ftp://files.example.com/team' })).toBe(
      'This address is not a web address. A usable one is a full web address, such as https://api.example.com/team.'
    );
    expect(addressProblem({ ...form, adapter: 'graphql', url: 'api.example.com/graphql' })).toBe(
      'This address cannot be read. A usable one is a full web address, such as https://api.example.com/graphql.'
    );
    expect(addressProblem({ ...form, adapter: 'strapi', url: 'https://cms.example.com/#top' })).toMatch(
      /^This address has a # part, which a server never reads\. A usable one is a full web address, such as https:\/\/cms\.example\.com\.$/
    );
    // Empty is a setting still to give; a usable one, and a kind with no address, have nothing wrong.
    expect(addressProblem({ ...form, adapter: 'wordpress', url: '  ' })).toBeNull();
    expect(addressProblem({ ...form, adapter: 'wordpress', url: ' https://blog.example.com ' })).toBeNull();
    expect(addressProblem({ ...form, adapter: 'contentful', url: 'not-a-url' })).toBeNull();
  });

  it('offers each text format once by its name, the kind’s default first', () => {
    const labels = (f: Parameters<typeof bodyFormatChoices>[0]) => bodyFormatChoices(f).map((c) => c.label);
    // No default: the text is read as plain text, so Plain text is the default and is listed once.
    expect(bodyFormatChoices(undefined)).toEqual([
      { value: '', label: 'Plain text' },
      { value: 'html', label: 'HTML' },
      { value: 'markdown', label: 'Markdown' },
      { value: 'contentful', label: 'Contentful Rich Text' },
      { value: 'portabletext', label: 'Sanity Portable Text' },
      { value: 'strapi-blocks', label: 'Strapi Blocks' }
    ]);
    expect(labels('html')).toEqual([
      'As the source writes it (HTML)',
      'Plain text',
      'HTML',
      'Markdown',
      'Contentful Rich Text',
      'Sanity Portable Text',
      'Strapi Blocks'
    ]);
    expect(bodyFormatChoices('html')[0]).toEqual({ value: '', label: 'As the source writes it (HTML)' });
    expect(bodyFormatChoices('html')[1]).toEqual({ value: 'text', label: 'Plain text' });
    expect(labels('contentful')[0]).toBe('As the source writes it (Contentful Rich Text)');
    for (const f of [undefined, 'text', 'html', 'markdown', 'contentful', 'portabletext', 'strapi-blocks'] as const)
      expect(new Set(labels(f)).size, String(f)).toBe(labels(f).length);
    // Plain text chosen outright shows as the default where that is plain text, and as itself where it is not.
    expect(bodyFormatShown('text', undefined)).toBe('');
    expect(bodyFormatShown('text', 'html')).toBe('text');
    expect(bodyFormatShown('html', undefined)).toBe('html');
    expect(bodyFormatShown('', 'html')).toBe('');
  });
});

describe('a sync, and detaching', () => {
  it('says what a sync changed', () => {
    const base = { ok: true as const, revision: 2, created: 0, updated: 0, unchanged: 0, unpublished: 0, removed: 0, kept: 0, images: 0 };
    expect(syncSummary('Team CMS', { ...base, created: 3, images: 1, unchanged: 2 })).toBe(
      'Synced “Team CMS”: 3 added, 1 picture added to the library; 2 unchanged.'
    );
    expect(syncSummary('Team CMS', { ...base, updated: 1, unpublished: 2 })).toBe('Synced “Team CMS”: 1 changed, 2 made drafts.');
    expect(syncSummary('Team CMS', { ...base, unpublished: 1 })).toBe('Synced “Team CMS”: 1 made a draft.');
    expect(syncSummary('Team CMS', { ...base, unpublished: 3 })).toBe('Synced “Team CMS”: 3 made drafts.');
    expect(syncSummary('Team CMS', { ...base, unchanged: 1 })).toBe('“Team CMS” is up to date: 1 entry unchanged.');
    // Only the order changed (#2245); with anything else, what else changed says it.
    expect(syncSummary('Team CMS', { ...base, unchanged: 3, reordered: true })).toBe(
      'Synced “Team CMS”: its entries now follow the source’s order; 3 unchanged.'
    );
    expect(syncSummary('Team CMS', { ...base, created: 1, unchanged: 3, reordered: true })).toBe(
      'Synced “Team CMS”: 1 added; 3 unchanged.'
    );
    expect(syncSummary('Team CMS', { ...base, removed: 2, kept: 1, images: 2 })).toBe(
      'Synced “Team CMS”: 2 deleted, 1 kept that the source no longer has, 2 pictures added to the library.'
    );
    // Then the links that kept only their words, whether or not the sync changed anything (#1426).
    expect(syncSummary('Old blog', { ...base, unchanged: 4, droppedLinks: { count: 1, records: 1, titles: ['Tickets'] } })).toBe(
      '“Old blog” is up to date: 4 entries unchanged. A link keeps only its words, with no address an entry can keep (in “Tickets”). Change it at the source if it should go somewhere.'
    );
    expect(syncSummary('Old blog', { ...base, created: 2, droppedLinks: { count: 3, records: 2, titles: ['Tickets', 'Hours'] } })).toBe(
      'Synced “Old blog”: 2 added. 3 links keep only their words, with no address an entry can keep (in “Tickets” and “Hours”). Change them at the source if they should go somewhere.'
    );
    expect(syncSummary('Crew API', { ...base, unchanged: 2, droppedLinks: { count: 1, records: 0, titles: [] } })).toBe(
      '“Crew API” is up to date: 2 entries unchanged. The converter read a link with no address an entry can keep, so any entry given it keeps only its words. Change it at the source or in the converter if it should go somewhere.'
    );
  });

  it('says which records were synced without a picture, the rest by how many, and that each sync tries again (#5636)', () => {
    expect(missingPicturesText({ count: 1, records: 1, titles: ['Polytunnel'] })).toBe(
      'A picture in “Polytunnel” could not be brought in, so its entry was synced without it. Each sync tries again: if it is still left out, check it loads at the source and is a JPEG, PNG, WebP, GIF or AVIF image.'
    );
    expect(missingPicturesText({ count: 5, records: 4, titles: ['Polytunnel', 'New logo', 'Seed swap'] })).toBe(
      '5 pictures in “Polytunnel”, “New logo”, “Seed swap” and 1 more could not be brought in, so their entries were synced without them. Each sync tries again: if they are still left out, check they load at the source and are JPEG, PNG, WebP, GIF or AVIF images.'
    );
    // One picture two records show, and titles left out (they would spell a secret together).
    expect(missingPicturesText({ count: 1, records: 2, titles: [] })).toBe(
      'A picture in 2 records could not be brought in, so their entries were synced without it. Each sync tries again: if it is still left out, check it loads at the source and is a JPEG, PNG, WebP, GIF or AVIF image.'
    );
    expect(missingPicturesText({ count: 1, records: 1, titles: [] })).toMatch(
      /^A picture in a record could not be brought in, so its entry was/
    );
    // Two pictures of one record.
    expect(missingPicturesText({ count: 2, records: 1, titles: ['Seed swap'] })).toBe(
      '2 pictures in “Seed swap” could not be brought in, so its entry was synced without them. Each sync tries again: if they are still left out, check they load at the source and are JPEG, PNG, WebP, GIF or AVIF images.'
    );
    const base = { ok: true as const, revision: 1, created: 0, updated: 0, unchanged: 0, unpublished: 0, removed: 0, kept: 0, images: 0 };
    expect(
      syncSummary('Replay', { ...base, created: 15, images: 12, missingPictures: { count: 1, records: 1, titles: ['Polytunnel'] } })
    ).toBe(
      'Synced “Replay”: 15 added, 12 pictures added to the library. A picture in “Polytunnel” could not be brought in, so its entry was synced without it. Each sync tries again: if it is still left out, check it loads at the source and is a JPEG, PNG, WebP, GIF or AVIF image.'
    );
  });

  it('says which records have links that kept only their words, the rest by how many (#1426)', () => {
    const tail = 'Change them at the source if they should go somewhere.';
    expect(droppedLinksText({ count: 9, records: 5, titles: ['A', 'B', 'C'] })).toBe(
      `9 links keep only their words, with no address an entry can keep (in “A”, “B”, “C” and 2 more). ${tail}`
    );
    expect(droppedLinksText({ count: 9, records: 4, titles: ['A', 'B', 'C'] })).toBe(
      `9 links keep only their words, with no address an entry can keep (in “A”, “B”, “C” and 1 more). ${tail}`
    );
    // Titles left out (they would spell a secret together): only how many records.
    expect(droppedLinksText({ count: 2, records: 2, titles: [] })).toBe(
      `2 links keep only their words, with no address an entry can keep (in 2 records). ${tail}`
    );
    expect(droppedLinksText({ count: 1, records: 1, titles: [] })).toBe(
      'A link keeps only its words, with no address an entry can keep (in a record). Change it at the source if it should go somewhere.'
    );
    // A converter's are counted only, and need not be in any entry it gives.
    expect(droppedLinksText({ count: 2, records: 0, titles: [] })).toBe(
      'The converter read 2 links with no address an entry can keep, so any entry given them keeps only their words. Change them at the source or in the converter if they should go somewhere.'
    );
    expect(droppedLinksText({ count: 1, records: 0, titles: [] })).toBe(
      'The converter read a link with no address an entry can keep, so any entry given it keeps only its words. Change it at the source or in the converter if it should go somewhere.'
    );
    // A long title is cut at a character, never inside one, nor the sentence; nothing a terminal acts on is quoted.
    expect(droppedLinksText({ count: 1, records: 1, titles: ['x'.repeat(200)] })).toContain(`(in “${'x'.repeat(59)}…”)`);
    expect(droppedLinksText({ count: 1, records: 1, titles: [`${'x'.repeat(58)}😀😀😀`] })).toContain(`(in “${'x'.repeat(58)}😀…”)`);
    expect(droppedLinksText({ count: 1, records: 1, titles: ['Red\u001b[31m alert\u0007\u0085'] })).toContain('(in “Red [31m alert”)');
  });

  it('drops the collection’s source and the source’s settings in one step, or only the settings before a first sync', () => {
    const state = project();
    state.sources = {
      'team-cms': {
        schemaVersion: 1,
        id: 'team-cms',
        name: 'Team CMS',
        adapter: 'rest',
        collectionId: 'team',
        config: { url: 'https://a.example' }
      }
    };
    expect(detachOps(state, 'team')).toEqual([{ type: 'source.remove', sourceId: 'team-cms' }]);
    state.collections.team.settings.sourceId = 'team-cms';
    expect(detachOps(state, 'team')).toEqual([
      { type: 'collection.update', collectionId: 'team', sourceId: null },
      { type: 'source.remove', sourceId: 'team-cms' }
    ]);
    expect(detachOps(state, 'nothing')).toEqual([]);
  });
});

describe('a collection’s name owning its fields and groupings (#3064)', () => {
  it('takes ’s, or only ’ when it ends in s', () => {
    expect(possessive('Team')).toBe('Team’s');
    expect(possessive('Instructors')).toBe('Instructors’');
    expect(possessive('NEWS')).toBe('NEWS’');
    expect(possessive('Staff')).toBe('Staff’s');
    expect(possessive('Classes 2026')).toBe('Classes 2026’s');
  });
});
