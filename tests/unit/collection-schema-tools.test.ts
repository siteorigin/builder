/**
 * The assistant's collection schema, value and list tools, and a request sent while a collection's layout is open
 * (#679): a Team made, filled with the author's photos and shown on Home in one undoable turn; a layout edited without
 * touching the pages behind it; every new schema closed for a grammar-constrained model; and a synced collection's
 * entries refused with a clear read-only error.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import type { AssetRecord, CollectionFieldSchema, InstanceNode, ProjectState, RepeatNode, SourceDoc } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { asksForCollection, executeTool, toolsForRun, type ToolHost } from '@agent/tools';
import { checkAuthority, requestAuthority, type Authority, type AuthorityGrants } from '@agent/scope';
import { findForbiddenShapes, toStrictSchema } from '@agent/strict-schema';
import { envelopeSchema } from '@agent/constrained';
import { collectionsSummary, compactNode, layoutGlance, projectSummary } from '@agent/context';
import { selectionTools } from '@agent/selection';
import { collectionGrantRefusal } from '@shared/collection-grant';
import { ProjectSession } from '../../src/main/project/session';

const photo = (id: string, name: string): AssetRecord => ({
  id,
  name,
  file: `static/assets/${name.toLowerCase()}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  width: 800,
  height: 1000,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  description: `A portrait of ${name}`,
  altSuggestion: `${name} smiling`
});
const ANA = photo('a_ana', 'Ana');
const BO = photo('a_bo', 'Bo');

/** The business starter with two portraits in Assets, as two files dropped on Chat leave it, and no collections. */
function studio(): ProjectState {
  const s = structuredClone(createStarterState('business', 'Riverside Studio', false));
  s.assets.assets[ANA.id] = ANA;
  s.assets.assets[BO.id] = BO;
  return s;
}

/** A Team with entry pages, a role field, a departments grouping and one member. */
function team(): ProjectState {
  return applyOperations(studio(), [
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      singularName: 'Team member',
      kind: 'structured',
      pages: { detail: true, archive: false },
      route: '/team/',
      fields: {
        role: { type: 'string', label: 'Role' },
        level: {
          type: 'enum',
          label: 'Level',
          options: [
            { value: 'junior', label: 'Junior' },
            { value: 'senior', label: 'Senior' }
          ]
        }
      },
      taxonomies: { departments: { label: 'Departments', terms: { studio: { label: 'Studio' } } } }
    },
    {
      type: 'entry.create',
      collectionId: 'team',
      entryId: 'en_ana',
      title: 'Ana Ruiz',
      draft: false,
      values: { role: 'Potter', level: 'senior' },
      terms: { departments: ['studio'] }
    }
  ] as EditOperation[]).state;
}

/** Listings at /properties/, with an index, entry pages, a price field and one listing (#1408). */
function listings(): ProjectState {
  return applyOperations(studio(), [
    {
      type: 'collection.create',
      collectionId: 'listings',
      name: 'Listings',
      singularName: 'Listing',
      kind: 'structured',
      pages: { detail: true, archive: true },
      route: '/properties/',
      fields: { price: { type: 'string', label: 'Price' } }
    },
    { type: 'entry.create', collectionId: 'listings', entryId: 'en_loft', title: 'Harbour loft', draft: false, values: { price: 'R2.4m' } }
  ] as EditOperation[]).state;
}

/** A host like the orchestrator's over a real session, which holds each batch to the call's grant. */
function sessionHost(session: ProjectSession, siteWide = true): ToolHost {
  return {
    state: () => session.state,
    revision: () => session.revision,
    diagnostics: () => session.diagnostics(),
    apply: (operations, expectedRevision, label, key, grants) =>
      session.apply(
        { operations, expectedRevision },
        { label, source: 'ai', idempotencyKey: key, ...(grants?.collectionWrite ? { collectionWrite: grants.collectionWrite } : {}) }
      ),
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => '',
    layoutLimit: () => null,
    siteWide: () => siteWide
  };
}

/** A host over a project in memory that holds each batch to the run's authority and its grant, as the session does. */
function host(start: ProjectState, authority: Authority = { kind: 'site' }) {
  let state = start;
  let revision = 1;
  const h: ToolHost = {
    state: () => state,
    revision: () => revision,
    diagnostics: () => [],
    apply: async (ops, expected, _label, _key, grants?: AuthorityGrants) => {
      if (expected !== revision) return { ok: false, revision, error: { code: 'STALE_REVISION', message: 'stale', recoverable: true } };
      const denied = checkAuthority(state, ops, authority, grants);
      if (denied) return { ok: false, revision, error: { code: 'SCOPE_MISMATCH', message: denied, recoverable: true } };
      const grant = authority.kind === 'template' ? ({ kind: 'layout', owner: authority.owner } as const) : grants?.collectionWrite;
      const touches = ops.some((o) => o.type.startsWith('collection.') || o.type.startsWith('entry.'));
      const refused = grant ? collectionGrantRefusal(ops, grant, state.collections) : touches ? 'no grant' : null;
      if (refused) return { ok: false, revision, error: { code: 'SCOPE_MISMATCH', message: refused, recoverable: true } };
      try {
        const r = applyOperations(state, ops);
        state = r.state;
        revision++;
        return { ok: true, revision, results: r.results };
      } catch (e) {
        return { ok: false, revision, error: { code: 'VALIDATION_FAILED', message: (e as Error).message, recoverable: true } };
      }
    },
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => '',
    layoutLimit: () => (authority.kind === 'template' ? { owner: authority.owner, label: authority.label } : null)
  };
  return { h, now: () => state };
}

const tool = (h: ToolHost, name: string, args: unknown) => executeTool(name, JSON.stringify(args), h, `call_${name}`);
const homeGrid = (s: ProjectState) => s.pages[s.site.homePageId].rootIds[2];
const constrained = { toolCalling: 'constrained-json' as const, contextWindowTokens: 8000 };
const native = { toolCalling: 'native' as const, contextWindowTokens: 100000 };

describe('define_collection', () => {
  it('comes with the tools that fill, show and lay out a collection it makes, from the first step of a project with none (#1952)', async () => {
    const s = studio();
    expect(Object.keys(s.collections ?? {})).toEqual([]);
    const downstream = [
      'upsert_collection_entry',
      'list_collection_entries',
      'read_collection_entry',
      'connect_collection_list',
      'read_layout',
      'edit_collection_layout'
    ];
    const runs = [
      toolsForRun({ state: s, selection: null, capabilities: native, codeEnabled: false, definitionOps: true }),
      toolsForRun({
        state: s,
        selection: null,
        capabilities: constrained,
        codeEnabled: false,
        definitionOps: false,
        collectionEntriesRequest: true,
        collectionSchemaRequest: true,
        collectionLayoutRequest: true
      })
    ];
    for (const run of runs) {
      const names = run.tools.map((t) => t.name);
      expect(names, `${run.focused}`).toContain('define_collection');
      for (const n of downstream) expect(names, `${n} (focused ${run.focused})`).toContain(n);
      // Each names a collection by any ID, as the one define_collection makes in this request has none to choose from yet.
      const params = (n: string) =>
        run.tools.find((t) => t.name === n)!.parameters as {
          properties: Record<string, { type?: string; enum?: unknown; properties?: Record<string, { type?: string; enum?: unknown }> }>;
        };
      const ids = [
        ...['upsert_collection_entry', 'list_collection_entries', 'read_collection_entry'].map(
          (n) => [n, params(n).properties.collectionId] as const
        ),
        ['connect_collection_list', params('connect_collection_list').properties.query.properties!.collectionId] as const,
        ...['read_layout', 'edit_collection_layout'].map((n) => [n, params(n).properties.owner.properties!.id] as const)
      ];
      for (const [n, id] of ids) {
        expect(id.type, n).toBe('string');
        expect(id.enum, n).toBeUndefined();
      }
      for (const t of run.tools.filter((x) => downstream.includes(x.name)))
        expect(findForbiddenShapes(toStrictSchema(t.parameters)), t.name).toEqual([]);
      if (run.focused)
        for (const compact of [false, true]) expect(findForbiddenShapes(envelopeSchema(run.tools, { compact })), 'envelope').toEqual([]);
    }
    // A small model not asked for a collection keeps its window for pages: none of them.
    const plain = toolsForRun({ state: s, selection: null, capabilities: constrained, codeEnabled: false, definitionOps: false }).tools.map(
      (t) => t.name
    );
    for (const n of ['define_collection', ...downstream]) expect(plain, n).not.toContain(n);
    // Made, filled and read in one go, with the tools the run started with.
    const { h, now } = host(s);
    expect(
      (
        await tool(h, 'define_collection', {
          action: 'create',
          collectionId: 'team',
          name: 'Team',
          kind: 'structured',
          pages: { detail: true, archive: true },
          fields: [{ name: 'role', type: 'string' }]
        })
      ).ok
    ).toBe(true);
    const wrote = await tool(h, 'upsert_collection_entry', {
      collectionId: 'team',
      title: 'Ana',
      values: [{ field: 'role', value: 'Designer' }]
    });
    expect(wrote.ok, JSON.stringify(wrote.content)).toBe(true);
    expect(Object.values(now().collections.team.entries).map((e) => e.title)).toEqual(['Ana']);
    // An ID no collection has is still refused, with the ones there are.
    expect((await tool(h, 'list_collection_entries', { collectionId: 'nope' })).content).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/there is no collection "nope"\. Collections: team/) }
    });
    // So is one only an object's prototype has: refused as a tool error, never thrown out of the run.
    for (const collectionId of ['nope', 'constructor', '__proto__', 'toString']) {
      const nowhere = await tool(h, 'connect_collection_list', {
        owner: { kind: 'page', id: now().site.homePageId },
        nodeId: homeGrid(now()),
        prop: 'items',
        query: { collectionId },
        fields: [{ itemField: 'title', entryField: 'title' }]
      });
      expect(nowhere.ok, `${collectionId}: ${JSON.stringify(nowhere.content)}`).toBe(false);
      expect((now().pages[now().site.homePageId].nodes[homeGrid(now())] as InstanceNode).listSources, collectionId).toBeUndefined();
    }
    // Once the project has collections, a small model asked for one still names any: the one it is about to make too,
    // with the same tools as before it made it.
    const populated = (state: ProjectState) =>
      toolsForRun({
        state,
        selection: null,
        capabilities: constrained,
        codeEnabled: false,
        definitionOps: false,
        collectionEntriesRequest: true,
        collectionSchemaRequest: true,
        collectionLayoutRequest: true
      }).tools.filter((t) => downstream.includes(t.name));
    expect(populated(now())).toEqual(populated(s));
    expect(populated(team())).toEqual(populated(s));
  });

  it('names the actual invalid field settings, including false and zero, so a correction can omit them', async () => {
    const { h, now } = host(studio());
    const before = now();
    const define = (settings: Record<string, unknown>) =>
      tool(h, 'define_collection', {
        action: 'create',
        collectionId: 'team',
        name: 'Team',
        singularName: 'Member',
        kind: 'structured',
        pages: { detail: false, archive: false },
        fields: [
          { name: 'role', type: 'string' },
          { name: 'notes', type: 'string', ...settings }
        ]
      });
    const extras = {
      collection: 'team',
      multiple: false,
      min: 0,
      max: 3,
      titleField: 'title',
      itemLabel: 'Note',
      cells: [{ name: 'title', type: 'string' }]
    };
    for (const [key, value] of Object.entries(extras)) {
      const result = await define({ [key]: value });
      const field = `fields[1].${key}`;
      expect(result.content).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_FAILED', message: expect.stringContaining(field), details: { fields: [{ field }] } }
      });
      expect(now()).toBe(before);
    }
    const both = await define({ collection: 'team', multiple: false });
    expect(both.content).toMatchObject({
      error: { details: { fields: [{ field: 'fields[1].collection' }, { field: 'fields[1].multiple' }] } }
    });
    expect(now()).toBe(before);
    expect((await define({})).ok).toBe(true);
    expect(now().collections.team.settings.fields.notes.type).toBe('string');
  });

  it('defines a numeric range independently of row counts, reports the bounds and protects existing values', async () => {
    const { h, now } = host(team());
    const add = (range: Record<string, number>, type = 'number', name = 'width') =>
      tool(h, 'define_collection', { action: 'update', collectionId: 'team', fields: [{ name, type, numberRange: range }] });
    const before = now();
    expect((await add({ min: 2, max: 1 })).ok).toBe(false);
    expect((await add({})).ok).toBe(false);
    expect((await add({ min: 0 }, 'string')).ok).toBe(false);
    expect((await add({ min: 0 }, 'list')).ok).toBe(false);
    expect(now()).toBe(before);
    const numberRange = { min: 0, max: 1000 };
    expect((await add(numberRange)).ok).toBe(true);
    expect(now().collections.team.settings.fields.width).toMatchObject({ type: 'number', default: 0, ...numberRange });
    expect(projectSummary(now(), 1).collections?.find((c) => c.id === 'team')?.fields).toContainEqual(
      expect.objectContaining({ name: 'width', numberRange })
    );
    const write = (value: number) =>
      tool(h, 'upsert_collection_entry', {
        collectionId: 'team',
        entryId: 'en_ana',
        values: [{ field: 'width', value }]
      });
    expect((await write(1000)).ok).toBe(true);
    const stored = now();
    expect((await write(1001)).ok).toBe(false);
    expect((await write(-1)).ok).toBe(false);
    expect((await add({ max: 42 })).ok).toBe(false);
    expect(now()).toBe(stored);
    expect((await add(numberRange)).ok).toBe(true);
    expect((await add({ min: -5.5, max: 5.5 }, 'number', 'offset')).ok).toBe(true);
    expect(now().collections.team.settings.fields.offset).toMatchObject({ min: -5.5, max: 5.5 });
  });

  it('distinguishes a numeric list cell limit from the number of rows', async () => {
    const { h, now } = host(team());
    const add = (max: number, type = 'number') =>
      tool(h, 'define_collection', {
        action: 'update',
        collectionId: 'team',
        fields: [
          {
            name: 'stages',
            type: 'list',
            max: 5,
            cells: [{ name: 'hours', type, numberRange: { min: 0, max } }]
          }
        ]
      });
    expect((await add(200, 'string')).ok).toBe(false);
    expect((await add(200)).ok).toBe(true);
    expect(now().collections.team.settings.fields.stages).toMatchObject({
      max: 5,
      fields: { hours: { type: 'number', min: 0, max: 200 } }
    });
    expect(projectSummary(now(), 1).collections?.find((c) => c.id === 'team')?.fields).toContainEqual(
      expect.objectContaining({
        name: 'stages',
        max: 5,
        cells: [expect.objectContaining({ name: 'hours', numberRange: { min: 0, max: 200 } })]
      })
    );
    const before = now();
    expect((await add(120)).ok).toBe(false);
    expect(now()).toBe(before);
  });

  it('points to multiple when changing the number of entries in an existing reference', async () => {
    const { h, now } = host(team());
    const update = (settings: Record<string, unknown>) =>
      tool(h, 'define_collection', {
        action: 'update',
        collectionId: 'team',
        fields: [{ name: 'manager', type: 'reference', ...settings }]
      });
    expect((await update({ collection: 'team' })).ok).toBe(true);
    const before = now();
    const change = await update({ multiple: true });
    expect(change.content).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('fields[0].multiple'), details: { fields: [{ field: 'fields[0].multiple' }] } }
    });
    expect(now()).toBe(before);
    expect((await update({ collection: 'other' })).content).toMatchObject({
      ok: false,
      error: { details: { fields: [{ field: 'fields[0].collection' }] } }
    });
    expect(now()).toBe(before);
  });

  it('creates a structured collection with custom fields and groupings, and refuses a mistyped action', async () => {
    const { h, now } = host(studio());
    const made = await tool(h, 'define_collection', {
      action: 'create',
      collectionId: 'team',
      name: 'Team',
      singularName: 'Team member',
      kind: 'structured',
      pages: { detail: false, archive: false },
      fields: [
        { name: 'role', type: 'string', label: 'Role' },
        { name: 'photo', type: 'image', label: 'Photo' },
        { name: 'level', type: 'enum', options: ['Junior', 'Senior'] }
      ],
      taxonomies: [{ id: 'departments', label: 'Departments' }]
    });
    expect(made.ok, JSON.stringify(made.content)).toBe(true);
    const settings = now().collections.team.settings;
    expect(settings).toMatchObject({
      name: 'Team',
      singularName: 'Team member',
      kind: 'structured',
      pages: { detail: false, archive: false },
      taxonomies: { departments: { label: 'Departments', terms: {} } }
    });
    expect(Object.keys(settings.fields)).toEqual(['role', 'photo', 'level']);
    expect(settings.fields.level).toMatchObject({
      type: 'enum',
      options: [
        { value: 'Junior', label: 'Junior' },
        { value: 'Senior', label: 'Senior' }
      ]
    });
    // The collection's own summary now says what each entry fills in.
    expect(projectSummary(now(), 1).collections).toContainEqual(
      expect.objectContaining({
        id: 'team',
        kind: 'structured',
        singularName: 'Team member',
        pages: { detail: false, archive: false },
        fields: [
          { name: 'role', type: 'string', label: 'Role' },
          { name: 'photo', type: 'image', label: 'Photo' },
          { name: 'level', type: 'enum', label: 'level', options: ['Junior', 'Senior'] }
        ]
      })
    );
    // Creating one that exists, or updating one that does not, is refused rather than taken for the other.
    expect((await tool(h, 'define_collection', { action: 'create', collectionId: 'team', name: 'Again' })).content).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/already a collection "team": use action "update"/) }
    });
    expect((await tool(h, 'define_collection', { action: 'update', collectionId: 'staff', name: 'Staff' })).content).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/no collection "staff"\. Collections: team/) }
    });
    expect((await tool(h, 'define_collection', { action: 'create', collectionId: 'Team Members' })).content).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/is not a collection ID/) }
    });
    expect((await tool(h, 'define_collection', { action: 'rename', collectionId: 'team', name: 'Staff' })).content).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' }
    });
    expect(
      (
        await tool(h, 'define_collection', {
          action: 'update',
          collectionId: 'team',
          taxonomies: [
            { id: 'skills', label: 'Skills' },
            { id: 'skills', label: 'Abilities' }
          ]
        })
      ).content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/“skills” is listed twice/) } });
    expect(now().collections.team.settings.name).toBe('Team');
  });

  it('chooses the facts on a records collection’s cards, says which they are, drops a removed one and goes back with null (#2165)', async () => {
    const { h, now } = host(team());
    const chosen = () => projectSummary(now(), 1).collections?.find((c: { id: string }) => c.id === 'team')?.cardFields;
    const set = await tool(h, 'define_collection', { action: 'update', collectionId: 'team', cardFields: ['level', 'role'] });
    expect(set.content, JSON.stringify(set.content)).toMatchObject({ ok: true, cardFields: ['role', 'level'] });
    expect(chosen()).toEqual(['role', 'level']);
    const removed = await tool(h, 'define_collection', { action: 'update', collectionId: 'team', removeFields: ['level'] });
    expect(removed.content, JSON.stringify(removed.content)).toMatchObject({ ok: true, cardFields: ['role'] });
    expect((await tool(h, 'define_collection', { action: 'update', collectionId: 'team', cardFields: ['level'] })).ok).toBe(false);
    const none = await tool(h, 'define_collection', { action: 'update', collectionId: 'team', cardFields: [] });
    expect(none.content, JSON.stringify(none.content)).toMatchObject({ ok: true, cardFields: [] });
    expect(chosen()).toEqual([]);
    expect((await tool(h, 'define_collection', { action: 'update', collectionId: 'team', cardFields: null })).ok).toBe(true);
    expect(now().collections.team.settings.cardFields).toBeUndefined();
    expect(chosen()).toBeUndefined();
  });

  it('puts a collection in or out of the RSS feed, records out by default, and says which it is', async () => {
    const { h, now } = host(team());
    const inRss = () => projectSummary(now(), 1).collections?.find((c: { id: string }) => c.id === 'team')?.inRss;
    expect(inRss()).toBe(false);
    const opted = await tool(h, 'define_collection', { action: 'update', collectionId: 'team', rss: true });
    expect(opted.content).toMatchObject({ ok: true, inRss: true });
    expect(now().collections.team.settings.rss).toBe(true);
    expect(inRss()).toBe(true);
    // null leaves it to its kind again.
    expect((await tool(h, 'define_collection', { action: 'update', collectionId: 'team', rss: null })).content).toMatchObject({
      ok: true,
      inRss: false
    });
    expect(Object.hasOwn(now().collections.team.settings, 'rss')).toBe(false);
    // A blog taken out of the feed, and records opted in without pages of their own: neither is in it.
    expect(
      (await tool(h, 'define_collection', { action: 'create', collectionId: 'posts', name: 'Posts', rss: false })).content
    ).toMatchObject({ ok: true, inRss: false });
    expect(now().collections.posts.settings.rss).toBe(false);
    expect(
      (await tool(h, 'define_collection', { action: 'update', collectionId: 'team', rss: true, pages: { detail: false, archive: false } }))
        .content
    ).toMatchObject({ ok: true, inRss: false });
    expect(now().collections.team.settings.rss).toBe(true);
    expect(inRss()).toBe(false);
  });

  it('only adds and relabels on update: every field, option, grouping, term and entry value stays', async () => {
    const start = team();
    const { h, now } = host(start);
    const r = await tool(h, 'define_collection', {
      action: 'update',
      collectionId: 'team',
      fields: [
        { name: 'level', type: 'enum', label: 'Seniority', options: ['lead'] },
        { name: 'photo', type: 'image', label: 'Photo' }
      ],
      taxonomies: [
        { id: 'departments', label: 'Teams' },
        { id: 'skills', label: 'Skills' }
      ]
    });
    expect(r.ok, JSON.stringify(r.content)).toBe(true);
    const s = now().collections.team.settings;
    expect(Object.keys(s.fields)).toEqual(['role', 'level', 'photo']);
    expect(s.fields.role).toEqual(start.collections.team.settings.fields.role);
    expect(s.fields.level).toMatchObject({ label: 'Seniority', options: [{ value: 'junior' }, { value: 'senior' }, { value: 'lead' }] });
    expect(s.taxonomies).toEqual({
      departments: { label: 'Teams', terms: { studio: { label: 'Studio' } } },
      skills: { label: 'Skills', terms: {} }
    });
    expect(now().collections.team.entries.en_ana).toMatchObject({
      values: { role: 'Potter', level: 'senior' },
      terms: { departments: ['studio'] }
    });
    // A field keeps its type, and a field or grouping listed twice is refused, applying nothing.
    const after = now();
    expect(
      (await tool(h, 'define_collection', { action: 'update', collectionId: 'team', fields: [{ name: 'role', type: 'number' }] })).content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/“role” is a string field, and its type stays/) } });
    expect(
      (
        await tool(h, 'define_collection', {
          action: 'update',
          collectionId: 'team',
          fields: [
            { name: 'bio', type: 'string' },
            { name: 'bio', type: 'richtext' }
          ]
        })
      ).content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/“bio” is listed twice/) } });
    expect(now()).toBe(after);
  });

  it('is held by the project to one collection, never losing a field, option or term, nor detaching a source', () => {
    const s = team();
    const grant = { kind: 'schema' as const, collectionId: 'team', action: 'update' as const };
    const fields = s.collections.team.settings.fields as unknown as Record<string, Record<string, unknown>>;
    const update = (extra: Record<string, unknown>) => [{ type: 'collection.update', collectionId: 'team', ...extra }] as EditOperation[];
    expect(
      collectionGrantRefusal(update({ fields: { ...fields, bio: { type: 'string', label: 'Bio' } } }), grant, s.collections)
    ).toBeNull();
    expect(collectionGrantRefusal(update({ fields: { level: fields.level } }), grant, s.collections)).toMatch(
      /removes only the fields it was asked to: Team would lose “role”/
    );
    expect(
      collectionGrantRefusal(
        update({ fields: { ...fields, level: { ...fields.level, options: [{ value: 'junior', label: 'Junior' }] } } }),
        grant,
        s.collections
      )
    ).toMatch(/removes no choice of “level” but those it was asked to/);
    // What its index and archives are titled in search results is the archive tool's (#5949).
    const titled = { departments: { label: 'Departments', terms: { studio: { label: 'Studio', seoTitle: 'Mine' } } } };
    expect(collectionGrantRefusal(update({ taxonomies: titled }), grant, s.collections)).toMatch(/never changes a term's search title/);
    const added = {
      departments: { label: 'Departments', terms: { studio: { label: 'Studio' }, kiln: { label: 'Kiln', seoTitle: 'Mine' } } }
    };
    expect(collectionGrantRefusal(update({ taxonomies: added }), grant, s.collections)).toMatch(/never gives a term a search title/);
    const create = [{ type: 'collection.create', collectionId: 'new', name: 'New', seoTitle: 'Mine' }] as unknown as EditOperation[];
    expect(collectionGrantRefusal(create, { kind: 'schema', collectionId: 'new', action: 'create' }, s.collections)).toMatch(
      /never sets what an index or archive tells/
    );
    for (const extra of [{ seoTitle: 'Mine' }, { termSearch: { taxonomyId: 'departments', termId: 'studio', seoTitle: 'Mine' } }])
      expect(collectionGrantRefusal(update(extra), grant, s.collections)).toMatch(/never sets what an index or archive tells/);
    expect(
      collectionGrantRefusal(update({ taxonomies: { departments: { label: 'Departments', terms: {} } } }), grant, s.collections)
    ).toMatch(/never removes a term: “departments” would lose “studio”/);
    expect(
      collectionGrantRefusal(update({ fields: { ...fields, role: { type: 'number', label: 'Role' } } }), grant, s.collections)
    ).toMatch(/never changes a field’s type: “role” is string/);
    expect(
      collectionGrantRefusal(update({ fields: { ...fields, role: { ...fields.role, default: 'Potter' } } }), grant, s.collections)
    ).toMatch(/changes no more of “role” than its label and its choices/);
    expect(
      collectionGrantRefusal(
        update({
          fields: {
            ...fields,
            role: { ...fields.role, label: 'Job' },
            level: { ...fields.level, options: [...(fields.level.options as unknown[]), { value: 'lead', label: 'Lead' }] }
          }
        }),
        grant,
        s.collections
      )
    ).toBeNull();
    expect(
      collectionGrantRefusal(
        update({ taxonomies: { departments: { label: 'Departments', terms: { studio: { label: 'Workshop' } } } } }),
        grant,
        s.collections
      )
    ).toMatch(/never renames a term: “studio” of “departments” is “Studio”/);
    expect(collectionGrantRefusal(update({ sourceId: null }), grant, s.collections)).toMatch(/never detaches a collection from its source/);
    expect(collectionGrantRefusal(update({ bringLinksHome: true }), grant, s.collections)).toMatch(/never detaches a collection/);
    expect(
      collectionGrantRefusal([...update({ name: 'Staff' }), { type: 'site.update', name: 'Other' } as EditOperation], grant, s.collections)
    ).toMatch(/only the one collection/);
    expect(collectionGrantRefusal([{ type: 'collection.create', collectionId: 'team' }] as EditOperation[], grant, s.collections)).toMatch(
      /only the one collection/
    );
  });
});

describe('cleaning up a collection with define_collection and upsert_collection_entry (#1909)', () => {
  /** The Team with a fax field Ana has a value for. */
  const withFax = () =>
    applyOperations(team(), [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: { ...team().collections.team.settings.fields, fax: { type: 'string', label: 'Fax' } }
      },
      { type: 'entry.update', collectionId: 'team', entryId: 'en_ana', values: { fax: '555-0100' } }
    ] as EditOperation[]).state;

  it('removes the fields, choices and groupings an update names, with their values, and reorders the fields', async () => {
    const { h, now } = host(withFax());
    const fax = await tool(h, 'define_collection', { action: 'update', collectionId: 'team', removeFields: ['fax'] });
    expect(fax.content, JSON.stringify(fax.content)).toMatchObject({ ok: true, fields: ['role', 'level'] });
    expect(now().collections.team.entries.en_ana.values).toEqual({ role: 'Potter', level: 'senior' });
    // A choice no entry has goes, and the default it was moves to the first choice left.
    const junior = await tool(h, 'define_collection', {
      action: 'update',
      collectionId: 'team',
      removeOptions: [{ field: 'level', options: ['junior'] }]
    });
    expect(junior.content).toMatchObject({ ok: true, defaultsMoved: [{ field: 'level', default: 'senior' }] });
    expect(now().collections.team.settings.fields.level).toMatchObject({
      options: [{ value: 'senior', label: 'Senior' }],
      default: 'senior'
    });
    // Added and removed in one call: the choice Ana has stays refused, applying nothing.
    const before = now();
    const inUse = await tool(h, 'define_collection', {
      action: 'update',
      collectionId: 'team',
      fields: [{ name: 'level', type: 'enum', options: ['lead'] }],
      removeOptions: [{ field: 'level', options: ['senior'] }]
    });
    expect(inUse.content).toMatchObject({ ok: false, error: { message: expect.stringMatching(/“Ana Ruiz” has a value for Level/) } });
    expect(now()).toBe(before);
    const order = await tool(h, 'define_collection', { action: 'update', collectionId: 'team', fieldOrder: ['level', 'role'] });
    expect(order.content).toMatchObject({ ok: true, fields: ['level', 'role'] });
    expect(Object.keys(now().collections.team.settings.fields)).toEqual(['level', 'role']);
    const grouping = await tool(h, 'define_collection', { action: 'update', collectionId: 'team', removeTaxonomies: ['departments'] });
    expect(grouping.content).toMatchObject({ ok: true, taxonomies: [] });
    expect(now().collections.team.entries.en_ana.terms).toEqual({});
  });

  it('refuses a removal or order it cannot make as asked, applying nothing', async () => {
    const { h, now } = host(withFax());
    const start = now();
    const refused = async (args: Record<string, unknown>, message: RegExp) =>
      expect((await tool(h, 'define_collection', { action: 'update', collectionId: 'team', ...args })).content).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(message) }
      });
    await refused({ removeFields: ['phone'] }, /Team has no field "phone"\. Its fields: role, level, fax/);
    await refused({ removeFields: ['fax'], fields: [{ name: 'fax', type: 'string', label: 'Fax number' }] }, /“fax” is also in fields/);
    await refused({ removeOptions: [{ field: 'role', options: ['Potter'] }] }, /“role” is a string field: only an enum field has choices/);
    await refused({ removeOptions: [{ field: 'level', options: ['lead'] }] }, /“level” has no choice "lead"\. Its choices: junior, senior/);
    await refused(
      { removeOptions: [{ field: 'level', options: ['junior', 'Senior'] }] },
      /“level” keeps at least one choice: remove the field in removeFields instead/
    );
    await refused({ fieldOrder: ['fax', 'role'] }, /list every field the collection will have, each once: missing level/);
    await refused({ removeFields: ['fax'], fieldOrder: ['fax', 'level', 'role'] }, /no field "fax"/);
    await refused({ removeTaxonomies: ['skills'] }, /Team has no grouping "skills"\. Its groupings: departments/);
    expect((await tool(h, 'define_collection', { action: 'create', collectionId: 'staff', removeFields: ['fax'] })).content).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/a new collection has nothing to remove or reorder/) }
    });
    expect(now()).toBe(start);
  });

  it('deletes a whole collection with every entry in it, and only with nothing else sent', async () => {
    const { h, now } = host(team());
    expect((await tool(h, 'define_collection', { action: 'delete', collectionId: 'team', name: 'Staff' })).content).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/delete takes only the collectionId/) }
    });
    expect((await tool(h, 'define_collection', { action: 'delete', collectionId: 'staff' })).content).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/no collection "staff"/) }
    });
    const gone = await tool(h, 'define_collection', { action: 'delete', collectionId: 'team' });
    expect(gone.content, JSON.stringify(gone.content)).toMatchObject({ ok: true, collectionId: 'team', deleted: true, removedEntries: 1 });
    expect(Object.hasOwn(now().collections, 'team')).toBe(false);
  });

  it('deletes one entry by its ID with action "delete", never from a run limited to it', async () => {
    const { h, now } = host(team());
    expect((await tool(h, 'upsert_collection_entry', { action: 'delete', collectionId: 'team' })).content).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/name the entry to delete by its entryId/) }
    });
    expect(
      (await tool(h, 'upsert_collection_entry', { action: 'delete', collectionId: 'team', entryId: 'en_ana', title: 'Ana' })).content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/a delete takes only collectionId and entryId/) } });
    expect((await tool(h, 'upsert_collection_entry', { action: 'delete', collectionId: 'team', entryId: 'en_gone' })).ok).toBe(false);
    const gone = await tool(h, 'upsert_collection_entry', { action: 'delete', collectionId: 'team', entryId: 'en_ana' });
    expect(gone.content, JSON.stringify(gone.content)).toMatchObject({ ok: true, collectionId: 'team', entryId: 'en_ana', deleted: true });
    expect(now().collections.team.entries).toEqual({});
    // A run limited to the post is never offered the delete, and a delete it sends anyway is refused.
    const pinned = toolsForRun({
      state: team(),
      selection: null,
      capabilities: native,
      codeEnabled: false,
      definitionOps: false,
      entry: { collectionId: 'team', entryId: 'en_ana' }
    });
    const upsert = pinned.tools.find((t) => t.name === 'upsert_collection_entry')!.parameters as { properties: Record<string, unknown> };
    expect(upsert.properties.action).toBeUndefined();
    const one = host(team(), { kind: 'entry', collectionId: 'team', entryId: 'en_ana', label: 'the post “Ana Ruiz”' });
    expect(
      (await tool(one.h, 'upsert_collection_entry', { action: 'delete', collectionId: 'team', entryId: 'en_ana' })).content
    ).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(one.now().collections.team.entries.en_ana).toBeDefined();
    // Refused before anything says whether another entry is there.
    one.h.entryLimit = () => ({ collectionId: 'team', entryId: 'en_ana', label: 'the post “Ana Ruiz”' });
    expect(
      (await tool(one.h, 'upsert_collection_entry', { action: 'delete', collectionId: 'staff', entryId: 'en_gone' })).content
    ).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/Deleting an entry is more than this request may change/) }
    });
  });

  it('refuses an ambiguous or contradictory choice, keeps a required default off nothing, and spares a grouping a post feed lists by', async () => {
    // Three levels, two labelled alike, a "" choice first, required, defaulting to junior.
    const levels = applyOperations(team(), [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          ...team().collections.team.settings.fields,
          level: {
            type: 'enum',
            label: 'Level',
            required: true,
            default: 'junior',
            options: [
              { value: '', label: 'None' },
              { value: 'junior', label: 'Starter' },
              { value: 'trainee', label: 'Starter' },
              { value: 'senior', label: 'Senior' }
            ]
          }
        }
      }
    ] as EditOperation[]).state;
    const { h, now } = host(levels);
    expect(
      (
        await tool(h, 'define_collection', {
          action: 'update',
          collectionId: 'team',
          removeOptions: [{ field: 'level', options: ['Starter'] }]
        })
      ).content
    ).toMatchObject({
      ok: false,
      error: {
        message: expect.stringMatching(/several choices of “level” are labeled "Starter": name one by its value \(junior, trainee\)/)
      }
    });
    expect(
      (
        await tool(h, 'define_collection', {
          action: 'update',
          collectionId: 'team',
          fields: [{ name: 'level', type: 'enum', options: ['junior'] }],
          removeOptions: [{ field: 'level', options: ['junior'] }]
        })
      ).content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/"junior" is also added in fields/) } });
    const moved = await tool(h, 'define_collection', {
      action: 'update',
      collectionId: 'team',
      removeOptions: [{ field: 'level', options: ['junior'] }]
    });
    expect(moved.content, JSON.stringify(moved.content)).toMatchObject({
      ok: true,
      defaultsMoved: [{ field: 'level', default: 'trainee' }]
    });
    expect(now().collections.team.settings.fields.level).toMatchObject({ default: 'trainee' });
    // A blog whose Home grid lists Craft, its second category: its categories stay until that grid chooses something else.
    const posts = (categories: Record<string, { label: string }>) =>
      applyOperations(studio(), [
        {
          type: 'collection.create',
          collectionId: 'posts',
          taxonomies: { categories: { label: 'Categories', terms: categories }, tags: { label: 'Tags', terms: {} } }
        },
        {
          type: 'entry.create',
          collectionId: 'posts',
          entryId: 'en_kiln',
          title: 'New kiln',
          publishedAt: '2026-04-01',
          draft: false,
          ...(Object.keys(categories).length ? { terms: { categories: Object.keys(categories) } } : {})
        }
      ] as EditOperation[]).state;
    const grid = (st: ProjectState, owner: { kind: 'page' | 'template'; id: string }, props: Record<string, unknown>, bind?: string) => {
      const r = applyOperations(st, [
        { type: 'node.insert', owner, ...(owner.kind === 'template' ? { parentId: null } : {}), componentId: 'blog.posts', props }
      ] as EditOperation[]);
      return bind
        ? applyOperations(r.state, [
            { type: 'node.setBinding', owner, nodeId: r.results[0].nodeId, field: 'prop', prop: 'category', binding: { $entry: bind } }
          ] as EditOperation[]).state
        : r.state;
    };
    const two = posts({ news: { label: 'News' }, craft: { label: 'Craft' } });
    const blog = grid(two, { kind: 'page', id: two.site.homePageId }, { category: 'Craft' });
    const b = host(blog);
    expect(
      (await tool(b.h, 'define_collection', { action: 'update', collectionId: 'posts', removeTaxonomies: ['categories'] })).content
    ).toMatchObject({
      ok: false,
      error: {
        message: expect.stringMatching(/“Posts” in Home lists entries by “Categories”\. Choose something else there before removing it/)
      }
    });
    expect(b.now()).toBe(blog);
    expect(
      (await tool(b.h, 'define_collection', { action: 'update', collectionId: 'posts', removeTaxonomies: ['tags'] })).content
    ).toMatchObject({ ok: true, taxonomies: ['categories'] });
    // Related posts under each post follow its own categories, and would list every post once they go.
    const related = grid(posts({ news: { label: 'News' } }), { kind: 'template', id: 'posts' }, {}, 'categories');
    expect(
      (await tool(host(related).h, 'define_collection', { action: 'update', collectionId: 'posts', removeTaxonomies: ['categories'] }))
        .content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/“Posts” in Posts layout lists entries by “Categories”/) } });
    // With no post filed under a category any more, the list shows the same once they go.
    const unfiled = applyOperations(related, [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', terms: { categories: [] } }
    ] as EditOperation[]).state;
    expect(
      (await tool(host(unfiled).h, 'define_collection', { action: 'update', collectionId: 'posts', removeTaxonomies: ['categories'] }))
        .content
    ).toMatchObject({ ok: true, taxonomies: ['tags'] });
    // A grouping with no terms chooses nothing, whatever reads it from each entry.
    const empty = grid(posts({}), { kind: 'template', id: 'posts' }, {}, 'excerpt');
    expect(
      (await tool(host(empty).h, 'define_collection', { action: 'update', collectionId: 'posts', removeTaxonomies: ['categories'] }))
        .content,
      'an empty grouping goes'
    ).toMatchObject({ ok: true, taxonomies: ['tags'] });
    // A field, choice or grouping named as such asks for the collection tool, without naming the collection.
    expect(asksForCollection('Remove the Fax field', withFax())).toBe(true);
    expect(asksForCollection('Remove the fax number from the footer', withFax())).toBe(false);
  });

  it('is held by the project to exactly the removals, order and deletion the call was granted', () => {
    const s = withFax();
    const c = s.collections;
    const fields = c.team.settings.fields as unknown as Record<string, Record<string, unknown>>;
    const update = (extra: Record<string, unknown>) => [{ type: 'collection.update', collectionId: 'team', ...extra }] as EditOperation[];
    const { fax: _fax, ...noFax } = fields;
    const schema = (extra: Record<string, unknown> = {}) => ({
      kind: 'schema' as const,
      collectionId: 'team',
      action: 'update' as const,
      ...extra
    });
    // Only the field named goes: another one dropped with it is refused.
    expect(collectionGrantRefusal(update({ fields: noFax }), schema({ remove: { fields: ['fax'] } }), c)).toBeNull();
    expect(collectionGrantRefusal(update({ fields: { level: fields.level } }), schema({ remove: { fields: ['fax'] } }), c)).toMatch(
      /would lose “role”/
    );
    // Only the choice named goes, and the default it was moves to the first choice left, never elsewhere.
    const senior = { ...fields.level, options: [{ value: 'senior', label: 'Senior' }], default: 'senior' };
    expect(
      collectionGrantRefusal(
        update({ fields: { ...fields, level: senior } }),
        schema({ remove: { options: [{ field: 'level', values: ['junior'] }] } }),
        c
      )
    ).toBeNull();
    expect(
      collectionGrantRefusal(
        update({ fields: { ...fields, level: senior } }),
        schema({ remove: { options: [{ field: 'level', values: ['senior'] }] } }),
        c
      )
    ).toMatch(/removes no choice of “level” but those it was asked to/);
    expect(
      collectionGrantRefusal(
        update({ fields: { ...fields, level: { ...fields.level, options: [{ value: 'junior', label: 'Junior' }] } } }),
        schema({ remove: { options: [{ field: 'level', values: ['senior'] }] } }),
        c
      )
    ).toBeNull();
    expect(
      collectionGrantRefusal(
        update({
          fields: { ...fields, level: { ...senior, default: 'lead', options: [...senior.options, { value: 'lead', label: 'Lead' }] } }
        }),
        schema({ remove: { options: [{ field: 'level', values: ['junior'] }] } }),
        c
      )
    ).toMatch(/changes no more of “level”/);
    // A choice removed never comes back in the same change, under another label or at all.
    expect(
      collectionGrantRefusal(
        update({ fields: { ...fields, level: { ...senior, options: [...senior.options, { value: 'junior', label: 'Starter' }] } } }),
        schema({ remove: { options: [{ field: 'level', values: ['junior'] }] } }),
        c
      )
    ).toMatch(/never adds back a choice of “level”/);
    expect(
      collectionGrantRefusal(
        update({ fields: { ...fields, level: { ...senior, options: [...senior.options, 'junior'] } } }),
        schema({ remove: { options: [{ field: 'level', values: ['junior'] }] } }),
        c
      )
    ).toMatch(/never adds back a choice of “level”/);
    // Fields keep their order unless the call asked for one, and then take exactly it.
    const swapped = { level: fields.level, role: fields.role, fax: fields.fax };
    expect(collectionGrantRefusal(update({ fields: swapped }), schema(), c)).toMatch(
      /moves the fields of Team only when asked for their order/
    );
    expect(collectionGrantRefusal(update({ fields: swapped }), schema({ fieldOrder: ['level', 'role', 'fax'] }), c)).toBeNull();
    expect(collectionGrantRefusal(update({ fields: swapped }), schema({ fieldOrder: ['fax', 'level', 'role'] }), c)).toMatch(
      /only in the order it was asked to/
    );
    expect(collectionGrantRefusal(update({ fields: { ...fields, bio: { type: 'string', label: 'Bio' } } }), schema(), c)).toBeNull();
    // A grouping goes only when named, with its terms.
    expect(collectionGrantRefusal(update({ taxonomies: {} }), schema(), c)).toMatch(
      /removes only the groupings it was asked to: Team would lose “departments”/
    );
    expect(collectionGrantRefusal(update({ taxonomies: {} }), schema({ remove: { taxonomies: ['departments'] } }), c)).toBeNull();
    // A delete is the one collection.remove, and nothing else's grant lets one through.
    const remove = [{ type: 'collection.remove', collectionId: 'team' }] as EditOperation[];
    expect(collectionGrantRefusal(remove, { kind: 'schema', collectionId: 'team', action: 'delete' }, c)).toBeNull();
    expect(collectionGrantRefusal(remove, schema({ remove: { fields: ['fax'] } }), c)).toMatch(/only the one collection/);
    expect(collectionGrantRefusal(update({ name: 'Staff' }), { kind: 'schema', collectionId: 'team', action: 'delete' }, c)).toMatch(
      /only the one collection/
    );
    expect(
      collectionGrantRefusal(
        [{ type: 'collection.remove', collectionId: 'posts' }] as EditOperation[],
        { kind: 'schema', collectionId: 'team', action: 'delete' },
        c
      )
    ).toMatch(/only the one collection/);
    // An entry's delete is that one entry removed, pointing nothing elsewhere; a write's grant never deletes.
    const entry = { kind: 'entry' as const, collectionId: 'team', entryId: 'en_ana', remove: true as const };
    const drop = (extra: Record<string, unknown> = {}) =>
      [{ type: 'entry.remove', collectionId: 'team', entryId: 'en_ana', ...extra }] as EditOperation[];
    expect(collectionGrantRefusal(drop(), entry, c)).toBeNull();
    expect(collectionGrantRefusal(drop({ replacementPageId: s.site.homePageId }), entry, c)).toMatch(
      /never points links to a deleted entry elsewhere/
    );
    expect(collectionGrantRefusal(drop({ replacementEntryId: 'en_bo' }), entry, c)).toMatch(
      /never points links to a deleted entry elsewhere/
    );
    expect(collectionGrantRefusal(drop({ entryId: 'en_bo' }), entry, c)).toMatch(/only the one entry/);
    expect(
      collectionGrantRefusal([{ type: 'entry.update', collectionId: 'team', entryId: 'en_ana', title: 'Ana' }] as EditOperation[], entry, c)
    ).toMatch(/only the one entry/);
    expect(collectionGrantRefusal([...drop(), ...drop()], entry, c)).toMatch(/only the one entry/);
    expect(collectionGrantRefusal(drop(), { kind: 'entry', collectionId: 'team', entryId: 'en_ana' }, c)).toMatch(
      /only the one entry it was asked to/
    );
  });
});

describe('what entries are for search engines, through the collection tools (#1913)', () => {
  it('sets a collection’s type and the fields its facts are read from, and one entry’s own type', async () => {
    const { h, now } = host(studio());
    const made = await tool(h, 'define_collection', {
      action: 'create',
      collectionId: 'shop',
      kind: 'structured',
      route: '/shop/',
      fields: [
        { name: 'cost', type: 'number', label: 'Cost' },
        { name: 'starts', type: 'date', label: 'Starts' }
      ],
      structuredData: { type: 'Product', currency: 'USD', fields: { Product: { price: 'cost' }, Event: { startDate: 'starts' } } }
    });
    expect(made.ok, JSON.stringify(made.content)).toBe(true);
    expect(made.content).toMatchObject({
      entryType: 'Product',
      structuredData: { type: 'Product', currency: 'USD', fields: { Product: { price: 'cost' }, Event: { startDate: 'starts' } } }
    });
    expect(projectSummary(now(), 1).collections?.find((c) => c.id === 'shop')).toMatchObject({ entryType: 'Product' });
    const refused = await tool(h, 'define_collection', {
      action: 'update',
      collectionId: 'shop',
      structuredData: { fields: { Product: { price: 'starts' } } }
    });
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused.content)).toMatch(/can’t be read from Starts, a date field/);
    const r = await tool(h, 'upsert_collection_entry', {
      collectionId: 'shop',
      title: 'Pop-up',
      structuredType: 'Event',
      values: [{ field: 'starts', value: '2027-06-01' }]
    });
    expect(r.ok, JSON.stringify(r.content)).toBe(true);
    const entry = Object.values(now().collections.shop.entries)[0];
    expect(entry.seo?.structuredType).toBe('Event');
    const read = await tool(h, 'read_collection_entry', { collectionId: 'shop', entryId: entry.id });
    expect(read.content).toMatchObject({ structuredType: 'Event', ownStructuredType: true });
    expect((await tool(h, 'upsert_collection_entry', { collectionId: 'shop', entryId: entry.id, structuredType: null })).ok).toBe(true);
    expect(now().collections.shop.entries[entry.id].seo?.structuredType).toBeUndefined();
  });
});

describe('upsert_collection_entry with custom fields and groupings', () => {
  it('writes custom values by their field type and files the entry under any grouping, adding the terms it lacks', async () => {
    const { h, now } = host(team());
    const r = await tool(h, 'upsert_collection_entry', {
      collectionId: 'team',
      title: 'Bo Chen',
      draft: false,
      featuredImage: BO.id,
      values: [
        { field: 'role', value: 'Glaze chemist' },
        { field: 'level', value: 'junior' }
      ],
      terms: [{ taxonomyId: 'departments', names: ['Studio', 'Lab'] }]
    });
    expect(r.ok, JSON.stringify(r.content)).toBe(true);
    expect(r.content).toMatchObject({ ok: true, addedTerms: { departments: ['Lab'] } });
    const bo = Object.values(now().collections.team.entries).find((e) => e.title === 'Bo Chen')!;
    expect(bo).toMatchObject({
      draft: false,
      featuredImage: BO.id,
      values: { role: 'Glaze chemist', level: 'junior' },
      terms: { departments: ['studio', 'lab'] }
    });
    // Read back as it is written, with every field it can fill in, so a run limited to it can name them.
    const read = await tool(h, 'read_collection_entry', { collectionId: 'team', entryId: bo.id });
    expect(read.content).toMatchObject({
      featuredImage: BO.id,
      terms: [{ taxonomyId: 'departments', names: ['Studio', 'Lab'] }],
      values: [
        { field: 'role', value: 'Glaze chemist' },
        { field: 'level', value: 'junior' }
      ],
      fields: [
        { name: 'role', type: 'string' },
        { name: 'level', type: 'enum' }
      ]
    });
  });

  it('reads and writes the byline and the revision date, setting or clearing each while the draft state and text stay', async () => {
    const { h, now } = host(team());
    const before = now().collections.team.entries.en_ana;
    expect(
      (
        await tool(h, 'upsert_collection_entry', {
          collectionId: 'team',
          entryId: 'en_ana',
          authors: [{ credit: ' Ana Reyes ' }],
          updatedAt: '2026-03-04'
        })
      ).ok
    ).toBe(true);
    expect(now().collections.team.entries.en_ana).toMatchObject({
      authors: [{ credit: 'Ana Reyes' }],
      updatedAt: '2026-03-04',
      draft: before.draft,
      body: before.body,
      title: before.title
    });
    expect((await tool(h, 'read_collection_entry', { collectionId: 'team', entryId: 'en_ana' })).content).toMatchObject({
      byline: 'Ana Reyes',
      authors: [{ credit: 'Ana Reyes' }],
      updatedAt: '2026-03-04'
    });
    expect((await tool(h, 'upsert_collection_entry', { collectionId: 'team', entryId: 'en_ana', authors: [], updatedAt: '' })).ok).toBe(
      true
    );
    const cleared = now().collections.team.entries.en_ana;
    expect(cleared).not.toHaveProperty('authors');
    expect(cleared).not.toHaveProperty('updatedAt');
    expect(cleared).toMatchObject({ draft: before.draft, body: before.body });
    const read = (await tool(h, 'read_collection_entry', { collectionId: 'team', entryId: 'en_ana' })).content as Record<string, unknown>;
    expect(read).not.toHaveProperty('byline');
    expect(read).not.toHaveProperty('authors');
    expect(read).not.toHaveProperty('updatedAt');
    const bad = await tool(h, 'upsert_collection_entry', { collectionId: 'team', entryId: 'en_ana', updatedAt: 'yesterday' });
    expect(bad.content).toMatchObject({ ok: false, error: { message: expect.stringMatching(/YYYY-MM-DD/) } });
  });

  it('refuses a value of the wrong kind, a field or grouping the collection lacks, and categories sent as terms, applying nothing', async () => {
    const { h, now } = host(team());
    const before = now();
    const bad = async (args: Record<string, unknown>, message: RegExp) => {
      const r = await tool(h, 'upsert_collection_entry', { collectionId: 'team', entryId: 'en_ana', ...args });
      expect(r.content, JSON.stringify(args)).toMatchObject({ ok: false, error: { message: expect.stringMatching(message) } });
    };
    await bad({ values: [{ field: 'role', value: 3 }] }, /“role” is a string field: send text/);
    await bad({ values: [{ field: 'level', value: true }] }, /send one of its options \(junior, senior\)/);
    await bad({ values: [{ field: 'level', value: 'principal' }] }, /must be one of junior, senior/);
    await bad({ values: [{ field: 'nickname', value: 'A' }] }, /has no field "nickname"\. Its fields: role, level/);
    await bad({ terms: [{ taxonomyId: 'skills', names: ['Throwing'] }] }, /has no grouping "skills"/);
    await bad({ terms: [{ taxonomyId: 'categories', names: ['News'] }] }, /categories are sent as categories, by name/);
    await bad({ featuredImage: 'a_missing' }, /not in the library/);
    await bad(
      {
        values: [
          { field: 'role', value: 'Potter' },
          { field: 'role', value: 'Glazer' }
        ]
      },
      /“role” is given twice/
    );
    expect(now()).toBe(before);
    // Clearing categories or tags the collection does not have yet changes nothing, and is no error.
    expect(
      (
        await tool(h, 'upsert_collection_entry', {
          collectionId: 'team',
          entryId: 'en_ana',
          categories: [],
          terms: [{ taxonomyId: 'tags', names: [] }],
          values: [{ field: 'role', value: 'Kiln lead' }]
        })
      ).ok
    ).toBe(true);
    expect(now().collections.team.entries.en_ana).toMatchObject({ values: { role: 'Kiln lead' }, terms: { departments: ['studio'] } });
  });

  it('writes and reads a custom picture description or decorative flag without changing the library', async () => {
    const s = applyOperations(team(), [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          ...structuredClone(team().collections.team.settings.fields),
          photo: { type: 'image', label: 'Photo' },
          episode: { type: 'audio', label: 'Episode' }
        }
      }
    ] as EditOperation[]).state;
    const { h, now } = host(s);
    const who = { collectionId: 'team', entryId: 'en_ana' };
    const set = (value: unknown, field = 'photo') => tool(h, 'upsert_collection_entry', { ...who, values: [{ field, value }] });
    const photo = { assetId: ANA.id, alt: 'Ana turns the rim of the bowl' };
    expect((await set(photo)).ok).toBe(true);
    expect(now().collections.team.entries.en_ana.values.photo).toEqual(photo);
    expect((await tool(h, 'read_collection_entry', { ...who, field: 'photo' })).content).toMatchObject({ value: photo });
    expect((await set({ assetId: ANA.id, decorative: true })).ok).toBe(true);
    expect(now().collections.team.entries.en_ana.values.photo).toEqual({ ...photo, decorative: true });
    expect((await set({ assetId: ANA.id, alt: '', decorative: false })).ok).toBe(true);
    expect(now().collections.team.entries.en_ana.values.photo).toEqual({ assetId: ANA.id, alt: '' });
    expect(now().assets.assets[ANA.id].altSuggestion).toBe('Ana smiling');
    const before = now();
    expect((await set({ ...photo, assetId: 'a_missing' })).ok).toBe(false);
    expect((await set({ ...photo, caption: 'A gallery only field' })).ok).toBe(false);
    expect((await set({ ...photo, assetId: '   ' })).ok).toBe(false);
    expect((await set({ url: 'https://example.com/photo.jpg' })).ok).toBe(false);
    expect((await set(photo, 'episode')).ok).toBe(false);
    expect((await set(photo, 'role')).ok).toBe(false);
    expect(now()).toBe(before);
  });

  it('writes every kind of custom value, and reads long text and links back as they can be written', async () => {
    const s = applyOperations(team(), [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          ...structuredClone(team().collections.team.settings.fields),
          active: { type: 'boolean', label: 'Active', default: true },
          bio: { type: 'string', label: 'Bio', multiline: true },
          story: { type: 'richtext', label: 'Story' },
          site: { type: 'link', label: 'Website' },
          photo: { type: 'image', label: 'Photo' }
        }
      }
    ] as EditOperation[]).state;
    const { h, now } = host(s);
    const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
    const bio = `${'Thrown by hand. '.repeat(60)}The end.`;
    // Longer than one part of a read, so reading it whole takes the offsets the reads return.
    const story = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}: ${'clay and glaze '.repeat(14)}`.trim());
    const r = await tool(h, 'upsert_collection_entry', {
      collectionId: 'team',
      entryId: 'en_ana',
      values: [
        { field: 'active', value: false },
        { field: 'bio', value: bio },
        { field: 'story', value: story },
        { field: 'site', value: `${about.route}#team` },
        { field: 'photo', value: ANA.id }
      ]
    });
    expect(r.ok, JSON.stringify(r.content)).toBe(true);
    expect(now().collections.team.entries.en_ana.values).toMatchObject({
      active: false,
      bio,
      site: { type: 'page', target: about.id, anchor: 'team' },
      photo: { assetId: ANA.id, alt: 'Ana smiling' }
    });
    const read = (await tool(h, 'read_collection_entry', { collectionId: 'team', entryId: 'en_ana' })).content as unknown as {
      values: Array<{ field: string; value: unknown; clipped?: true; editorOnly?: true }>;
    };
    const shown = Object.fromEntries(read.values.map((v) => [v.field, v]));
    expect(shown.active.value).toBe(false);
    expect(shown.site.value).toBe(`${about.route}#team`);
    expect(shown.photo.value).toBe(ANA.id);
    expect(shown.bio).toMatchObject({ clipped: true });
    expect(shown.story).toMatchObject({ clipped: true });
    // Read whole with field, a part at a time.
    const readWhole = async (field: string) => {
      let whole = '';
      let parts = 0;
      for (let offset: number | null = 0; offset !== null && parts < 10; parts++) {
        const part = (await tool(h, 'read_collection_entry', { collectionId: 'team', entryId: 'en_ana', field, offset }))
          .content as unknown as { text: string; next: number | null };
        whole += part.text;
        offset = part.next;
      }
      return { whole, parts };
    };
    expect((await readWhole('bio')).whole).toBe(bio);
    const told = await readWhole('story');
    expect(told.parts).toBeGreaterThan(1);
    expect(told.whole).toBe(story.join('\n\n'));
    // A link opening in a new tab, with a rel, reads as { link, newTab, rel }, which writes it back as it was (#1953).
    const tab = structuredClone(now());
    tab.collections.team.entries.en_ana.values.site = { type: 'url', target: 'https://example.com', newTab: true, rel: ['sponsored'] };
    const { h: h2, now: now2 } = host(tab);
    const again = (await tool(h2, 'read_collection_entry', { collectionId: 'team', entryId: 'en_ana' })).content as unknown as {
      values: Array<{ field: string; value: unknown; editorOnly?: true }>;
    };
    const siteRead = again.values.find((v) => v.field === 'site')!;
    expect(siteRead).toEqual({ field: 'site', value: { link: 'https://example.com', newTab: true, rel: ['sponsored'] } });
    expect(
      (
        await tool(h2, 'upsert_collection_entry', {
          collectionId: 'team',
          entryId: 'en_ana',
          values: [{ field: 'site', value: siteRead.value }]
        })
      ).ok
    ).toBe(true);
    expect(now2().collections.team.entries.en_ana.values.site).toEqual({
      type: 'url',
      target: 'https://example.com',
      newTab: true,
      rel: ['sponsored']
    });
    // A picture with the author's own alt text, sent back as read, keeps it; "" empties the field.
    const alt = structuredClone(now());
    alt.collections.team.entries.en_ana.values.photo = { assetId: ANA.id, alt: 'Ana at the wheel', decorative: false };
    const { h: h4, now: now4 } = host(alt);
    expect(
      (
        await tool(h4, 'upsert_collection_entry', {
          collectionId: 'team',
          entryId: 'en_ana',
          values: [
            { field: 'photo', value: ANA.id },
            { field: 'role', value: 'Thrower' }
          ]
        })
      ).ok
    ).toBe(true);
    expect(now4().collections.team.entries.en_ana.values.photo).toMatchObject({ assetId: ANA.id, alt: 'Ana at the wheel' });
    // One the library no longer has is checked as any other, never kept.
    const gone = structuredClone(alt);
    delete gone.assets.assets[ANA.id];
    const { h: h5 } = host(gone);
    expect(
      (await tool(h5, 'upsert_collection_entry', { collectionId: 'team', entryId: 'en_ana', values: [{ field: 'photo', value: ANA.id }] }))
        .content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/does not exist/) } });
    expect(
      (await tool(h4, 'upsert_collection_entry', { collectionId: 'team', entryId: 'en_ana', values: [{ field: 'photo', value: '' }] })).ok
    ).toBe(true);
    expect(now4().collections.team.entries.en_ana.values.photo).toMatchObject({ assetId: null });
    expect(
      (
        (await tool(h4, 'read_collection_entry', { collectionId: 'team', entryId: 'en_ana' })).content as unknown as {
          values: Array<{ field: string; value: unknown }>;
        }
      ).values.find((v) => v.field === 'photo')?.value
    ).toBe('');
    // Any other field is read whole with field too.
    expect((await tool(h4, 'read_collection_entry', { collectionId: 'team', entryId: 'en_ana', field: 'active' })).content).toMatchObject({
      ok: true,
      field: 'active',
      type: 'boolean',
      value: false
    });
    // Rich text sent as one Markdown string reads as its blocks, as the field writes them back.
    expect(
      (
        await tool(h, 'upsert_collection_entry', {
          collectionId: 'team',
          entryId: 'en_ana',
          values: [{ field: 'story', value: 'Early days.\n\nFirst **kiln**.\n\n- Clay\n- Glaze' }]
        })
      ).ok
    ).toBe(true);
    expect((now().collections.team.entries.en_ana.values.story as Array<{ type: string }>).map((b) => b.type)).toEqual(['p', 'p', 'ul']);
  });

  it('returns a clear read-only error for a synced collection, before anything is planned', async () => {
    const synced = structuredClone(team());
    synced.collections.team.settings.sourceId = 'airtable';
    const { h, now } = host(synced);
    for (const args of [
      { collectionId: 'team', entryId: 'en_ana', values: [{ field: 'role', value: 'Kiln lead' }] },
      { collectionId: 'team', title: 'New member', terms: [{ taxonomyId: 'departments', names: ['Lab'] }] }
    ]) {
      const r = await tool(h, 'upsert_collection_entry', args);
      expect(r.content).toMatchObject({
        ok: false,
        error: {
          code: 'SCOPE_MISMATCH',
          message: expect.stringMatching(
            /The Team collection is synced from an external source, so its entries are read-only here and it can't be deleted until the author detaches it from its source in the editor\. Its index settings, fields and groupings can still be changed with define_collection\./
          )
        }
      });
    }
    // Deleting it is refused while it is synced: the author detaches it first.
    const d = await tool(h, 'define_collection', { action: 'delete', collectionId: 'team' });
    expect(d.content).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/synced from an external source/) }
    });
    expect(now()).toBe(synced);
    // The project holds an entry grant to the same rule.
    expect(
      collectionGrantRefusal(
        [{ type: 'entry.update', collectionId: 'team', entryId: 'en_ana', title: 'X' }] as EditOperation[],
        { kind: 'entry', collectionId: 'team', entryId: 'en_ana' },
        synced.collections
      )
    ).toMatch(/read-only/);
    // read_project says so before any write is tried.
    expect(projectSummary(synced, 1).collections).toContainEqual(
      expect.objectContaining({ id: 'team', sourceId: 'airtable', readOnly: true })
    );
  });

  it('changes the local settings and schema of a synced collection, keeping it synced and its entries as they are (#2804)', async () => {
    const synced = structuredClone(listings());
    synced.collections.listings.settings.fields = {
      ...synced.collections.listings.settings.fields,
      beds: { type: 'number', label: 'Beds' } as CollectionFieldSchema
    };
    synced.collections.listings.settings.taxonomies = { areas: { label: 'Areas', terms: { harbour: { label: 'Harbour' } } } };
    synced.collections.listings.settings.sourceId = 'catalog-api';
    const entries = structuredClone(synced.collections.listings.entries);
    const { h, now } = host(synced);
    const r = await tool(h, 'define_collection', {
      action: 'update',
      collectionId: 'listings',
      browse: { search: true, filters: ['terms.areas'], sort: ['field.beds', 'title'] },
      cardFields: ['beds'],
      pageSize: 12,
      description: 'Every listing we have.',
      fields: [{ name: 'garden', type: 'boolean', label: 'Garden' }],
      taxonomies: [{ id: 'areas', label: 'Neighbourhoods' }]
    });
    expect(r.content).toMatchObject({
      ok: true,
      collectionId: 'listings',
      browse: { search: true, filters: ['terms.areas'], sort: ['field.beds', 'title'] }
    });
    const after = now().collections.listings;
    expect(after.settings).toMatchObject({
      sourceId: 'catalog-api',
      browse: { search: true, filters: ['terms.areas'], sort: ['field.beds', 'title'] },
      cardFields: ['beds'],
      pageSize: 12,
      description: 'Every listing we have.',
      taxonomies: { areas: { label: 'Neighbourhoods', terms: { harbour: { label: 'Harbour' } } } }
    });
    expect(Object.keys(after.settings.fields ?? {})).toEqual(['price', 'beds', 'garden']);
    expect(after.entries).toEqual(entries);
    // Its entries stay the source's, and deleting it is still refused while it is synced.
    const w = await tool(h, 'upsert_collection_entry', {
      collectionId: 'listings',
      entryId: 'en_loft',
      values: [{ field: 'price', value: 'R1m' }]
    });
    expect(w.content).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    const d = await tool(h, 'define_collection', { action: 'delete', collectionId: 'listings' });
    expect(d.content).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/synced from an external source/) }
    });
    expect(now().collections.listings).toBe(after);
    // The project holds the collection tool's grant to the same rule: an update is allowed, a delete is not.
    expect(
      collectionGrantRefusal(
        [{ type: 'collection.update', collectionId: 'listings', pageSize: 5 }] as EditOperation[],
        { kind: 'schema', collectionId: 'listings', action: 'update' },
        now().collections
      )
    ).toBeNull();
    expect(
      collectionGrantRefusal(
        [{ type: 'collection.remove', collectionId: 'listings' }] as EditOperation[],
        { kind: 'schema', collectionId: 'listings', action: 'delete' },
        now().collections
      )
    ).toMatch(/synced from an external source/);
    expect(
      collectionGrantRefusal(
        [{ type: 'collection.update', collectionId: 'listings', sourceId: null }] as EditOperation[],
        { kind: 'schema', collectionId: 'listings', action: 'update' },
        now().collections
      )
    ).toMatch(/never detaches/);
  });

  it('refuses to remove from a synced collection a field or grouping its source writes, and the text it reads (#2804)', async () => {
    const synced = structuredClone(listings());
    synced.collections.listings.settings.fields = {
      ...synced.collections.listings.settings.fields,
      beds: { type: 'number', label: 'Beds' } as CollectionFieldSchema
    };
    synced.collections.listings.settings.taxonomies = { areas: { label: 'Areas', terms: {} }, extras: { label: 'Extras', terms: {} } };
    synced.collections.listings.settings.hasBody = true;
    synced.collections.listings.settings.sourceId = 'catalog';
    synced.sources = {
      catalog: {
        schemaVersion: 1,
        id: 'catalog',
        name: 'Catalog API',
        adapter: 'rest',
        collectionId: 'listings',
        config: { url: 'https://example.com/api' },
        mapping: { externalId: 'id', title: 'name', body: 'details', values: { price: 'price' }, terms: { areas: 'area' } }
      } as unknown as SourceDoc
    };
    const { h, now } = host(synced);
    const r = await tool(h, 'define_collection', {
      action: 'update',
      collectionId: 'listings',
      removeFields: ['beds', 'price'],
      removeTaxonomies: ['extras', 'areas'],
      hasBody: false
    });
    expect(r.content).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    const message = JSON.stringify(r.content);
    expect(message).toMatch(/removeFields\[1\][^]*Catalog API[^]*“price”/);
    expect(message).toMatch(/removeTaxonomies\[1\][^]*“areas”/);
    expect(message).toMatch(/hasBody[^]*each entry's text/);
    expect(message).not.toMatch(/removeFields\[0\]|removeTaxonomies\[0\]/);
    expect(now()).toBe(synced);
    // What the source never writes can go, with the values it held.
    const ok = await tool(h, 'define_collection', {
      action: 'update',
      collectionId: 'listings',
      removeFields: ['beds'],
      removeTaxonomies: ['extras']
    });
    expect(ok.content).toMatchObject({ ok: true, fields: ['price'], taxonomies: ['areas'] });
    expect(now().collections.listings.settings.sourceId).toBe('catalog');
  });

  it("reads what a synced collection's source writes from its kind's own mapping, or from its entries when a converter reads it (#2804)", async () => {
    const start = () => {
      const s = structuredClone(listings());
      const c = s.collections.listings;
      c.settings.fields = {
        ...c.settings.fields,
        beds: { type: 'number', label: 'Beds' } as CollectionFieldSchema,
        tier: {
          type: 'enum',
          label: 'Tier',
          default: 'basic',
          options: [
            { value: 'basic', label: 'Basic' },
            { value: 'gold', label: 'Gold' }
          ]
        } as CollectionFieldSchema
      };
      c.settings.taxonomies = {
        areas: { label: 'Areas', terms: { harbour: { label: 'Harbour' } } },
        extras: { label: 'Extras', terms: {} }
      };
      c.settings.hasBody = true;
      c.settings.sourceId = 'catalog';
      c.entries.en_loft.terms = { areas: ['harbour'] };
      return s;
    };
    // A WordPress source reads each entry's text by its kind's own mapping, which names no body of its own here.
    const wp = start();
    wp.sources = {
      catalog: {
        schemaVersion: 1,
        id: 'catalog',
        name: 'Blog',
        adapter: 'wordpress',
        collectionId: 'listings',
        config: { url: 'https://example.com' },
        mapping: { values: { tier: 'meta.tier' } }
      } as unknown as SourceDoc
    };
    const a = host(wp);
    const refused = await tool(a.h, 'define_collection', {
      action: 'update',
      collectionId: 'listings',
      hasBody: false,
      removeOptions: [{ field: 'tier', options: ['gold'] }]
    });
    expect(JSON.stringify(refused.content)).toMatch(/removeOptions\[0\]\.field[^]*“tier”[^]*hasBody[^]*each entry's text/);
    expect(a.now()).toBe(wp);
    // A converter writes what its entries hold: the price and the area the listing has, never the beds no entry has.
    const conv = start();
    conv.sources = {
      catalog: {
        schemaVersion: 1,
        id: 'catalog',
        name: 'Catalog',
        adapter: 'wordpress',
        collectionId: 'listings',
        config: { url: 'https://example.com' },
        converter: { file: 'converter.mjs', code: 'export default (r) => r;' }
      } as unknown as SourceDoc
    };
    const b = host(conv);
    const no = await tool(b.h, 'define_collection', {
      action: 'update',
      collectionId: 'listings',
      removeFields: ['price', 'beds'],
      removeTaxonomies: ['areas', 'extras']
    });
    const said = JSON.stringify(no.content);
    expect(said).toMatch(/removeFields\[0\][^]*its converter[^]*removeTaxonomies\[0\]/);
    expect(said).not.toMatch(/removeFields\[1\]|removeTaxonomies\[1\]/);
    expect(b.now()).toBe(conv);
    const yes = await tool(b.h, 'define_collection', {
      action: 'update',
      collectionId: 'listings',
      removeFields: ['beds'],
      removeTaxonomies: ['extras']
    });
    expect(yes.content).toMatchObject({ ok: true, fields: ['price', 'tier'], taxonomies: ['areas'] });
    // Its text is the converter's to send: turning it off is the engine's to judge (here, by the layout showing it).
    const text = await tool(b.h, 'define_collection', { action: 'update', collectionId: 'listings', hasBody: false });
    expect(JSON.stringify(text.content)).toMatch(/layout shows the entries' text/);
    expect(JSON.stringify(text.content)).not.toMatch(/each entry's text/);
  });

  it('matches each new term to the grouping the entry is filed under it in', () => {
    const s = team();
    const grant = { kind: 'entry' as const, collectionId: 'team', entryId: 'en_ana' };
    const term = { type: 'collection.createTerm', collectionId: 'team', taxonomyId: 'departments', label: 'Lab', termId: 'lab' };
    expect(
      collectionGrantRefusal(
        [term, { type: 'entry.update', collectionId: 'team', entryId: 'en_ana', terms: { departments: ['lab'] } }] as EditOperation[],
        grant,
        s.collections
      )
    ).toBeNull();
    // Made in one grouping and filed in another: a term the entry was never filed under.
    expect(
      collectionGrantRefusal(
        [term, { type: 'entry.update', collectionId: 'team', entryId: 'en_ana', terms: { tags: ['lab'] } }] as EditOperation[],
        grant,
        s.collections
      )
    ).toMatch(/adds a term only to file the entry under it/);
  });
});

describe('connect_collection_list', () => {
  async function connectedGrid() {
    const { h, now } = host(team());
    const owner = { kind: 'page' as const, id: now().site.homePageId };
    const nodeId = homeGrid(now());
    const connect = await tool(h, 'connect_collection_list', {
      owner,
      nodeId,
      prop: 'items',
      query: { collectionId: 'team' },
      fields: [{ itemField: 'title', entryField: 'title' }]
    });
    expect(connect.ok, JSON.stringify(connect.content)).toBe(true);
    const grid = now().pages[owner.id].nodes[nodeId] as InstanceNode;
    const items = grid.props.items as Array<{ id: string; title: string }>;
    expect(items.length).toBeGreaterThan(1);
    const target = { owner, nodeId };
    h.selection = () => target;
    return { h: { ...h, deviceSections: { canMove: true } }, now, grid, items, target };
  }

  it('describes the collection in place of the inactive manual list in reads and tool schemas', async () => {
    const { h, now, grid, target, items } = await connectedGrid();
    const whole = await tool(h, 'read_page', { pageId: target.owner.id });
    const section = await tool(h, 'read_page', { pageId: target.owner.id, nodeId: grid.id });
    const inspected = await tool(h, 'inspect_element', target);
    if (!whole.content.ok || !section.content.ok || !inspected.content.ok) throw Error('Expected successful page and element reads');
    const { sections } = whole.content;
    const displayed = [sections.find((node: { id: string }) => node.id === grid.id), section.content.node, inspected.content.node];
    for (const node of displayed) {
      expect(node.listSources.items).toEqual(grid.listSources!.items);
      expect(node.props).not.toHaveProperty('items');
      expect(node.itemOrder).toBeUndefined();
    }
    const direct = await tool(h, 'inspect_element', { ...target, prop: 'items', itemId: items[0].id, field: 'title' });
    expect(direct).toMatchObject({ ok: false, content: { error: { message: expect.stringMatching(/collection/) } } });
    const tools = selectionTools(now(), target)!;
    expect(tools.map((x) => x.name)).not.toContain('edit_selected_list');
    expect(tools.find((x) => x.name === 'update_selected_props')!.parameters).not.toHaveProperty('properties.props.properties.items');
  });

  it.each(['edit_selected_list', 'update_selected_props', 'upsert_page_with_sections'])(
    '%s refuses a write to inactive items and leaves the collection and all manual values alone',
    async (name) => {
      const { h, now, grid, items } = await connectedGrid();
      const before = structuredClone(now());
      const props = { items: items.map((item, i) => (i ? item : { ...item, title: 'Changed' })) };
      const componentId = now().components[grid.definitionId].componentId;
      const args =
        name === 'edit_selected_list'
          ? { prop: 'items', action: 'update', itemId: items[0].id, fields: { title: 'Changed' } }
          : name === 'update_selected_props'
            ? { props }
            : { slug: '/', sections: [{ componentId, props }] };
      const result = await tool(h, name, args);
      expect(result, JSON.stringify(result.content)).toMatchObject({
        ok: false,
        content: { error: { message: expect.stringMatching(/collection/) } }
      });
      expect(now()).toEqual(before);
    }
  );

  it('refuses a missing destination and reports the actual zero-based index and position after a move', async () => {
    const { h, now } = host(studio());
    const owner = { kind: 'page' as const, id: now().site.homePageId };
    const nodeId = homeGrid(now());
    h.selection = () => ({ owner, nodeId });
    const rows = () => ((now().pages[owner.id].nodes[nodeId] as InstanceNode).props.items as { id: string }[]).map((i) => i.id);
    const ids = rows();
    const move = { prop: 'items', action: 'move', itemId: ids[0] };
    const revision = h.revision();
    for (const args of [
      { ...move, index: ids.length },
      { prop: 'items', action: 'insert', index: ids.length + 1, fields: { title: 'Last' } }
    ])
      expect(await tool(h, 'edit_selected_list', args)).toMatchObject({ ok: false });
    expect(await tool(h, 'edit_selected_list', { ...move, index: 0 })).toMatchObject({
      ok: true,
      content: { changed: false, index: 0, position: 1 }
    });
    expect(h.revision()).toBe(revision);
    expect(rows()).toEqual(ids);
    expect(await tool(h, 'edit_selected_list', { ...move, index: 1 })).toMatchObject({ ok: true, content: { index: 1, position: 2 } });
    expect(rows()).toEqual([ids[1], ids[0], ...ids.slice(2)]);
  });

  it("connects a placed section's list to a collection, and is the assistant's only way to do it", async () => {
    const { h, now } = host(team());
    const owner = { kind: 'page', id: now().site.homePageId };
    const r = await tool(h, 'connect_collection_list', {
      owner,
      nodeId: homeGrid(now()),
      prop: 'items',
      query: { collectionId: 'team', sort: [{ field: 'title' }], limit: 6 },
      fields: [
        { itemField: 'title', entryField: 'title' },
        { itemField: 'description', entryField: 'field.role' }
      ]
    });
    expect(r.ok, JSON.stringify(r.content)).toBe(true);
    const grid = now().pages[now().site.homePageId].nodes[homeGrid(now())] as InstanceNode;
    expect(grid.listSources?.items).toMatchObject({
      query: { collectionId: 'team', sort: [{ field: 'title' }], limit: 6 },
      fields: { title: 'title', description: 'field.role' }
    });
    // A field mapped twice, a section without the list named, or a missing node: refused with what to send.
    expect(
      (
        await tool(h, 'connect_collection_list', {
          owner,
          nodeId: homeGrid(now()),
          prop: 'items',
          query: { collectionId: 'team' },
          fields: [
            { itemField: 'title', entryField: 'title' },
            { itemField: 'title', entryField: 'field.role' }
          ]
        })
      ).content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/“title” is filled twice/) } });
    expect(
      (await tool(h, 'connect_collection_list', { owner, nodeId: homeGrid(now()), query: { collectionId: 'team' } })).content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/name the list property to connect/) } });
    // Disconnecting shows its own items again.
    expect((await tool(h, 'connect_collection_list', { owner, nodeId: homeGrid(now()), prop: 'items', disconnect: true })).ok).toBe(true);
    expect((now().pages[now().site.homePageId].nodes[homeGrid(now())] as InstanceNode).listSources).toBeUndefined();
    // The raw operations are not offered, and refused if sent anyway.
    const raw = await tool(h, 'apply_operations', {
      expectedRevision: h.revision(),
      operations: [{ type: 'instance.setListSource', owner, nodeId: homeGrid(now()), prop: 'items', source: null }]
    });
    expect(raw.content).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/connect_collection_list/) }
    });
    const site = toolsForRun({ state: now(), selection: null, capabilities: native, codeEnabled: false, definitionOps: true });
    const ops = JSON.stringify(site.tools.find((t) => t.name === 'apply_operations')!.parameters);
    expect(ops).not.toContain('instance.setListSource');
    expect(ops).not.toContain('node.setRepeatSource');
    // A whole placement selected on a page connects its own list; a part of it never offers it.
    const selected = toolsForRun({
      state: now(),
      selection: { owner: owner as never, nodeId: homeGrid(now()) },
      capabilities: native,
      codeEnabled: false,
      definitionOps: false,
      selectionPart: false
    });
    expect(selected.tools.map((t) => t.name)).toContain('connect_collection_list');
    expect(
      toolsForRun({
        state: now(),
        selection: { owner: owner as never, nodeId: homeGrid(now()) },
        capabilities: native,
        codeEnabled: false,
        definitionOps: false,
        selectionPart: true
      }).tools.map((t) => t.name)
    ).not.toContain('connect_collection_list');
  });

  it('sets, keeps, changes alone and clears what a list says while its query finds nothing (#2870)', async () => {
    const { h, now } = host(team());
    const owner = { kind: 'page', id: now().site.homePageId };
    const grid = () => now().pages[now().site.homePageId].nodes[homeGrid(now())] as InstanceNode;
    const query = { collectionId: 'team', sort: [{ field: 'title' }] };
    const fields = [{ itemField: 'title', entryField: 'title' }];
    expect(
      (
        await tool(h, 'connect_collection_list', {
          owner,
          nodeId: homeGrid(now()),
          prop: 'items',
          query,
          fields,
          browse: true,
          empty: ' Aucun membre pour le moment. '
        })
      ).ok
    ).toBe(true);
    expect(grid().listSources?.items).toEqual({ query, fields: { title: 'title' }, browse: true, empty: 'Aucun membre pour le moment.' });
    // A new query keeps it, as it keeps browsing; the message alone changes only the message, the whole query kept.
    const next = {
      collectionId: 'team',
      where: [{ field: 'title', op: 'exists' }],
      sort: [{ field: 'title', direction: 'desc' }],
      limit: 4
    };
    expect((await tool(h, 'connect_collection_list', { owner, nodeId: homeGrid(now()), prop: 'items', query: next, fields })).ok).toBe(
      true
    );
    expect(grid().listSources?.items).toEqual({
      query: next,
      fields: { title: 'title' },
      browse: true,
      empty: 'Aucun membre pour le moment.'
    });
    expect((await tool(h, 'connect_collection_list', { owner, nodeId: homeGrid(now()), prop: 'items', empty: 'No one yet.' })).ok).toBe(
      true
    );
    expect(grid().listSources?.items).toEqual({ query: next, fields: { title: 'title' }, browse: true, empty: 'No one yet.' });
    expect((await tool(h, 'connect_collection_list', { owner, nodeId: homeGrid(now()), prop: 'items', empty: '' })).ok).toBe(true);
    expect(grid().listSources?.items).toEqual({ query: next, fields: { title: 'title' }, browse: true });
    // Not with disconnect, and not alone on a list that shows no collection.
    expect(
      (await tool(h, 'connect_collection_list', { owner, nodeId: homeGrid(now()), prop: 'items', disconnect: true, empty: 'x' })).content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/disconnect takes no query, fields, browse or empty/) } });
    expect((await tool(h, 'connect_collection_list', { owner, nodeId: homeGrid(now()), prop: 'items', disconnect: true })).ok).toBe(true);
    expect((await tool(h, 'connect_collection_list', { owner, nodeId: homeGrid(now()), prop: 'items', empty: 'x' })).content).toMatchObject(
      { ok: false, error: { message: expect.stringMatching(/name the collection whose entries the list shows/) } }
    );
  });

  it("sets a collection loop's message alone, and refuses one on a loop over the index page's entries (#2870)", async () => {
    const s = applyOperations(team(), [
      { type: 'collection.update', collectionId: 'team', pages: { detail: true, archive: true }, archiveTemplate: 'start' }
    ] as EditOperation[]).state;
    const owner = { kind: 'archive' as const, id: 'team' };
    const loop = Object.values(s.collections.team.settings.archiveTemplate!.nodes).find((n) => n.kind === 'repeat')!.id;
    const { h, now } = host(s, { kind: 'template', owner, label: 'the Team index layout' });
    expect((await tool(h, 'connect_collection_list', { owner, nodeId: loop, empty: 'Nothing here yet.' })).content).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/say which entries the loop repeats/) }
    });
    expect(
      (await tool(h, 'connect_collection_list', { owner, nodeId: loop, archivePage: true, empty: 'Nothing here yet.' })).content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/always has some to show/) } });
    const query = { collectionId: '$current', sort: [{ field: 'title' }], limit: 3 };
    expect((await tool(h, 'connect_collection_list', { owner, nodeId: loop, query, browse: true })).ok).toBe(true);
    expect((await tool(h, 'connect_collection_list', { owner, nodeId: loop, empty: 'Nothing here yet.' })).ok).toBe(true);
    expect((now().collections.team.settings.archiveTemplate!.nodes[loop] as RepeatNode).list).toEqual({
      $query: query,
      browse: true,
      empty: 'Nothing here yet.'
    });
    expect((await tool(h, 'connect_collection_list', { owner, nodeId: loop, empty: '' })).ok).toBe(true);
    expect((now().collections.team.settings.archiveTemplate!.nodes[loop] as RepeatNode).list).toEqual({ $query: query, browse: true });
  });

  it("changes which entries a collection loop repeats, and returns an index loop to the index page's own", async () => {
    const s = applyOperations(team(), [
      { type: 'collection.update', collectionId: 'team', pages: { detail: true, archive: true }, archiveTemplate: 'start' }
    ] as EditOperation[]).state;
    const owner = { kind: 'archive' as const, id: 'team' };
    const tree = s.collections.team.settings.archiveTemplate!;
    const loop = Object.values(tree.nodes).find((n) => n.kind === 'repeat')!.id;
    const { h, now } = host(s, { kind: 'template', owner, label: 'the Team index layout' });
    const queried = await tool(h, 'connect_collection_list', {
      owner,
      nodeId: loop,
      query: { collectionId: '$current', sort: [{ field: 'title' }] }
    });
    expect(queried.ok, JSON.stringify(queried.content)).toBe(true);
    expect(now().collections.team.settings.archiveTemplate!.nodes[loop]).toMatchObject({
      list: { $query: { collectionId: '$current', sort: [{ field: 'title' }] } }
    });
    // A loop's elements show its rows themselves: no list or field mapping is taken.
    expect(
      (await tool(h, 'connect_collection_list', { owner, nodeId: loop, prop: 'items', query: { collectionId: 'team' } })).content
    ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/is a collection loop/) } });
    expect((await tool(h, 'connect_collection_list', { owner, nodeId: loop, archivePage: true })).ok).toBe(true);
    expect(now().collections.team.settings.archiveTemplate!.nodes[loop]).toMatchObject({ list: { $archive: true } });
    // Pinned to the layout: another owner is refused before anything is planned.
    expect(
      (await tool(h, 'connect_collection_list', { owner: { kind: 'template', id: 'team' }, nodeId: loop, archivePage: true })).content
    ).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
  });
});

describe('the schemas a grammar-constrained model is offered', () => {
  it('are closed and plain for every new tool, wherever each is offered, and inside the envelope the local model answers in', () => {
    const s = team();
    const runs = [
      toolsForRun({ state: studio(), selection: null, capabilities: native, codeEnabled: false, definitionOps: true }),
      toolsForRun({
        state: s,
        selection: null,
        capabilities: constrained,
        codeEnabled: false,
        definitionOps: false,
        collectionEntriesRequest: true,
        collectionSchemaRequest: true,
        collectionLayoutRequest: true
      }),
      toolsForRun({
        state: s,
        selection: null,
        capabilities: constrained,
        codeEnabled: false,
        definitionOps: false,
        page: { route: '/' },
        collectionSchemaRequest: true
      }),
      toolsForRun({
        state: s,
        selection: null,
        capabilities: constrained,
        codeEnabled: false,
        definitionOps: false,
        layout: { owner: { kind: 'template', id: 'team' } }
      }),
      toolsForRun({
        state: s,
        selection: null,
        capabilities: native,
        codeEnabled: false,
        definitionOps: false,
        layout: { owner: { kind: 'template', id: 'team' } }
      })
    ];
    const names = new Set(runs.flatMap((r) => r.tools.map((t) => t.name)));
    for (const n of ['define_collection', 'connect_collection_list', 'upsert_collection_entry', 'read_layout', 'edit_collection_layout'])
      expect(names, n).toContain(n);
    expect(runs.map((r) => [r.mode, r.focused])).toEqual([
      ['site', false],
      ['site', true],
      ['page', true],
      ['layout', true],
      ['layout', false]
    ]);
    for (const run of runs) {
      for (const t of run.tools.filter((x) =>
        ['define_collection', 'connect_collection_list', 'upsert_collection_entry', 'read_collection_entry', 'read_layout'].includes(x.name)
      )) {
        const strict = toStrictSchema(t.parameters);
        expect(findForbiddenShapes(strict), t.name).toEqual([]);
        expect(JSON.stringify(strict), t.name).not.toContain('$json');
        expect(t.brief, t.name).toBeTruthy();
      }
      if (run.focused)
        for (const compact of [false, true])
          expect(findForbiddenShapes(envelopeSchema(run.tools, { compact })), `${run.mode} envelope`).toEqual([]);
    }
    // The index layout's and a question's constrained runs too.
    for (const extra of [
      toolsForRun({
        state: s,
        selection: null,
        capabilities: constrained,
        codeEnabled: false,
        definitionOps: false,
        layout: { owner: { kind: 'archive', id: 'team' } }
      }),
      toolsForRun({
        state: s,
        selection: null,
        capabilities: constrained,
        codeEnabled: false,
        definitionOps: false,
        ask: true,
        layout: { owner: { kind: 'template', id: 'team' } }
      })
    ]) {
      expect(extra.tools.map((t) => t.name)).toContain('read_layout');
      for (const compact of [false, true])
        expect(findForbiddenShapes(envelopeSchema(extra.tools, { compact })), `${extra.mode} envelope`).toEqual([]);
    }
    // A small model's site run keeps its window for pages unless the request asks for a collection, in so many words or
    // by naming one the project has.
    const plain = toolsForRun({ state: s, selection: null, capabilities: constrained, codeEnabled: false, definitionOps: false });
    expect(plain.tools.map((t) => t.name)).not.toContain('define_collection');
    expect(asksForCollection('Add a Role field to Team', s)).toBe(true);
    expect(asksForCollection('Show our team members on Home')).toBe(true);
    expect(asksForCollection('Make the hero teal', s)).toBe(false);
    expect(asksForCollection('Add a Role field to Team')).toBe(false);
    // Names in scripts written without spaces, and composed the other way, are found too.
    const named = {
      collections: { team: { settings: { name: 'チーム' } }, cafe: { settings: { name: 'Caf\u00e9' } } }
    } as unknown as ProjectState;
    expect(asksForCollection('チームに役割を追加して', named)).toBe(true);
    expect(asksForCollection('Show the Cafe\u0301 menu', named)).toBe(true);
    // A page run connects lists on its own page alone.
    const page = runs[2].tools.find((t) => t.name === 'connect_collection_list')!.parameters as {
      properties: { owner: { properties: { id: { enum: string[] } } } };
    };
    expect(page.properties.owner.properties.id.enum).toEqual([s.site.homePageId]);
  });
});

describe('a request sent while a collection layout is open', () => {
  it('is limited to that layout: entry bindings are offered there alone, and nothing reaches a page or the other layout', async () => {
    const s = team();
    const authority = requestAuthority(
      {
        pageId: s.site.homePageId,
        pageTitle: 'Home',
        selection: null,
        selectionLabel: null,
        template: { collectionId: 'team', name: 'Team' }
      },
      s
    );
    expect(authority).toEqual({ kind: 'template', owner: { kind: 'template', id: 'team' }, label: 'the Team layout' });
    // The whole site, chosen with a layout, a post or a component open, is the whole site (#1961).
    const sent = { pageId: s.site.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, scope: 'site' as const };
    expect(requestAuthority({ ...sent, template: { collectionId: 'team', name: 'Team' } }, s)).toEqual({ kind: 'site' });
    expect(requestAuthority({ ...sent, post: { collectionId: 'team', entryId: 'en_ana', title: 'Ana Ruiz' } }, s)).toEqual({
      kind: 'site'
    });
    expect(requestAuthority({ ...sent, component: { id: 'any', name: 'Any' } }, s)).toEqual({ kind: 'site' });
    expect(requestAuthority({ ...sent, scope: undefined, component: { id: 'any', name: 'Any' } }, s)).toMatchObject({ kind: 'component' });
    const run = toolsForRun({
      state: s,
      selection: null,
      capabilities: native,
      codeEnabled: false,
      definitionOps: false,
      layout: { owner: { kind: 'template', id: 'team' } }
    });
    expect(run.mode).toBe('layout');
    const names = run.tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['read_layout', 'inspect_element', 'apply_operations', 'connect_collection_list', 'request_clarification'])
    );
    for (const n of ['upsert_page_with_sections', 'read_page', 'upsert_collection_entry', 'define_collection', 'update_site_brand'])
      expect(names).not.toContain(n);
    expect(JSON.stringify(run.tools.find((t) => t.name === 'apply_operations')!.parameters)).toContain('"$entry"');
    // The author may let it change more (#1961).
    expect(JSON.stringify(run.tools.find((t) => t.name === 'request_clarification')!.parameters)).toContain('widenScope');
    // The index layout's elements show their loop's rows, never one entry; a general run is never offered $entry.
    const index = toolsForRun({
      state: s,
      selection: null,
      capabilities: native,
      codeEnabled: false,
      definitionOps: false,
      layout: { owner: { kind: 'archive', id: 'team' } }
    });
    expect(JSON.stringify(index.tools.find((t) => t.name === 'apply_operations')!.parameters)).not.toContain('"$entry"');
    expect(
      JSON.stringify(
        toolsForRun({ state: s, selection: null, capabilities: native, codeEnabled: false, definitionOps: true }).tools.find(
          (t) => t.name === 'apply_operations'
        )!.parameters
      )
    ).not.toContain('"$entry"');

    const { h, now } = host(s, authority);
    const owner = { kind: 'template', id: 'team' };
    const added = await tool(h, 'apply_operations', {
      expectedRevision: h.revision(),
      operations: [{ type: 'node.insert', owner, primitive: 'paragraph', text: 'Role' }]
    });
    expect(added.ok, JSON.stringify(added.content)).toBe(true);
    const nodeId = (added.results![0] as { nodeId: string }).nodeId;
    const bound = await tool(h, 'apply_operations', {
      expectedRevision: h.revision(),
      operations: [{ type: 'node.setBinding', owner, nodeId, field: 'text', binding: { $entry: 'field.role' } }]
    });
    expect(bound.ok, JSON.stringify(bound.content)).toBe(true);
    expect(now().collections.team.settings.template.nodes[nodeId]).toMatchObject({ text: { $entry: 'field.role' } });
    expect(now().pages).toEqual(s.pages);
    // A batch that edits the layout and then a page, or reads the page through inspect_element, is refused whole.
    const at = now();
    const home = s.pages[s.site.homePageId];
    const mixed = await tool(h, 'apply_operations', {
      expectedRevision: h.revision(),
      operations: [
        { type: 'node.setContent', owner, nodeId, field: 'anchor', value: 'role' },
        { type: 'node.setContent', owner: { kind: 'page', id: home.id }, nodeId: home.rootIds[0], field: 'anchor', value: 'top' }
      ]
    });
    expect(mixed.content).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/outside the Team layout/) }
    });
    expect(now()).toBe(at);
    expect((await tool(h, 'inspect_element', { owner: { kind: 'page', id: home.id }, nodeId: home.rootIds[0] })).content).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH' }
    });
    expect((await tool(h, 'read_layout', {})).content).toMatchObject({ ok: true, owner, collectionId: 'team' });
  });

  it('is held by the project to that one layout, whatever the batch names', () => {
    const s = team();
    const grant = { kind: 'layout' as const, owner: { kind: 'template' as const, id: 'team' } };
    const tpl = s.collections.team.settings.template;
    const node = tpl.rootIds[0];
    const home = s.pages[s.site.homePageId];
    const edit = (owner: unknown, nodeId = node) =>
      ({ type: 'node.setContent', owner, nodeId, field: 'anchor', value: 'x' }) as EditOperation;
    expect(collectionGrantRefusal([edit({ kind: 'template', id: 'team' })], grant)).toBeNull();
    expect(collectionGrantRefusal([edit({ kind: 'page', id: home.id }, home.rootIds[0])], grant)).toMatch(/outside the layout/);
    expect(collectionGrantRefusal([edit({ kind: 'template', id: 'team' }), edit({ kind: 'archive', id: 'team' })], grant)).toMatch(
      /outside the layout/
    );
    expect(
      collectionGrantRefusal([edit({ kind: 'template', id: 'team' }), { type: 'site.update', name: 'Other' } as EditOperation], grant)
    ).toMatch(/outside the layout/);
    expect(
      collectionGrantRefusal([{ type: 'entry.update', collectionId: 'team', entryId: 'en_ana', title: 'X' } as EditOperation], grant)
    ).toMatch(/changes the collection itself/);
    // Only what an operation targets counts: a page's sharing image among an image's uses, a new component made from a
    // placement, and another collection's layout are refused; a value that merely reads like an owner is not.
    expect(
      collectionGrantRefusal(
        [
          {
            type: 'asset.replace',
            assetId: 'a_ana',
            replacementId: 'a_bo',
            uses: [
              { kind: 'node', owner: { kind: 'template', id: 'team' }, nodeId: node, path: ['image'] },
              { kind: 'pageSharing', pageId: home.id }
            ]
          } as unknown as EditOperation
        ],
        grant
      )
    ).toMatch(/outside the layout/);
    expect(
      collectionGrantRefusal(
        [{ type: 'component.makeUnique', owner: { kind: 'template', id: 'team' }, nodeId: node } as unknown as EditOperation],
        grant
      )
    ).toMatch(/outside the layout/);
    expect(collectionGrantRefusal([edit({ kind: 'template', id: 'posts' })], grant)).toMatch(/outside the layout/);
    expect(
      collectionGrantRefusal(
        [
          {
            type: 'instance.setProp',
            owner: { kind: 'template', id: 'team' },
            nodeId: node,
            prop: 'items',
            value: [{ id: 'i_1', kind: 'page', title: 'x' }]
          } as unknown as EditOperation
        ],
        grant
      )
    ).toBeNull();
  });

  it('is refused by the project itself: a granted batch that also reaches a page, and a synced entry, change nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-layout-grant-'));
    try {
      const start = team();
      start.collections.posts = structuredClone(start.collections.team);
      start.collections.posts.settings = { ...start.collections.posts.settings, id: 'posts', name: 'Posts', route: '/blog/' };
      start.collections.posts.entries = {};
      const session = await ProjectSession.create(dir, start);
      const before = structuredClone(session.state);
      const revision = session.revision;
      const tpl = session.state.collections.team.settings.template;
      const home = session.state.pages[session.state.site.homePageId];
      const ai = {
        label: 'AI',
        source: 'ai' as const,
        collectionWrite: { kind: 'layout' as const, owner: { kind: 'template' as const, id: 'team' } }
      };
      const mixed = await session.apply(
        {
          operations: [
            { type: 'node.setContent', owner: { kind: 'template', id: 'team' }, nodeId: tpl.rootIds[0], field: 'anchor', value: 'top' },
            { type: 'node.setContent', owner: { kind: 'page', id: home.id }, nodeId: home.rootIds[0], field: 'anchor', value: 'top' }
          ] as EditOperation[]
        },
        ai
      );
      expect(mixed).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
      const other = await session.apply(
        {
          operations: [
            {
              type: 'node.setContent',
              owner: { kind: 'template', id: 'posts' },
              nodeId: session.state.collections.posts.settings.template.rootIds[0],
              field: 'anchor',
              value: 'top'
            }
          ] as EditOperation[]
        },
        ai
      );
      expect(other).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
      // A layout edit without the grant is refused as before.
      expect(
        await session.apply(
          {
            operations: [
              { type: 'node.setContent', owner: { kind: 'template', id: 'team' }, nodeId: tpl.rootIds[0], field: 'anchor', value: 'top' }
            ] as EditOperation[]
          },
          { label: 'AI', source: 'ai' }
        )
      ).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
      expect(session.revision).toBe(revision);
      expect(session.state.pages).toEqual(before.pages);
      expect(session.state.collections).toEqual(before.collections);
      await session.close();
      // A synced collection's entry, written with the entry tool's grant, is refused as read-only by the project.
      const synced = structuredClone(team());
      synced.collections.team.settings.sourceId = 'airtable';
      const dir2 = mkdtempSync(join(tmpdir(), 'so-synced-grant-'));
      try {
        const s2 = await ProjectSession.create(dir2, synced);
        const r = await s2.apply(
          { operations: [{ type: 'entry.update', collectionId: 'team', entryId: 'en_ana', title: 'By the AI' }] as EditOperation[] },
          { label: 'AI', source: 'ai', collectionWrite: { kind: 'entry', collectionId: 'team', entryId: 'en_ana' } }
        );
        expect(r).toMatchObject({
          ok: false,
          error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/synced from an external source.*read-only/) }
        });
        expect(s2.state.collections.team.entries.en_ana.title).toBe('Ana Ruiz');
        await s2.close();
      } finally {
        rmSync(dir2, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('shows a layout too long for the window by its sections, which read_layout reads whole', () => {
    const s = team();
    const owner = { kind: 'template' as const, id: 'team' };
    const whole = layoutGlance(s, owner, 'the Team layout', 1_000_000);
    expect(whole).toMatchObject({ owner, label: 'the Team layout', collection: { id: 'team' } });
    expect(whole).not.toHaveProperty('shortened');
    const short = layoutGlance(s, owner, 'the Team layout', 900);
    expect(short).toMatchObject({
      owner,
      shortened: expect.stringMatching(/read_layout/),
      collection: { fields: ['role:string', 'level:enum'], taxonomies: ['departments'] }
    });
    expect((short.sections as Array<{ id: string }>).map((x) => x.id)).toEqual(s.collections.team.settings.template.rootIds);
    // However many sections it has, it fits: those that do not are counted.
    const many = structuredClone(s);
    const tpl = many.collections.team.settings.template;
    for (let i = 0; i < 60; i++) {
      tpl.nodes[`n_extra${i}`] = { ...structuredClone(tpl.nodes[tpl.rootIds[0]]), id: `n_extra${i}` } as never;
      tpl.rootIds.push(`n_extra${i}`);
    }
    const fitted = layoutGlance(many, owner, 'the Team layout', 900);
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(900);
    expect(fitted.omittedSections).toBeGreaterThan(0);
    // With no room at all, the owner alone, and how many sections it has.
    expect(layoutGlance(many, owner, 'the Team layout', 0)).toEqual({
      owner,
      collectionId: 'team',
      label: 'the Team layout',
      sectionCount: tpl.rootIds.length,
      shortened: expect.stringMatching(/read_layout/)
    });
  });
});

describe("a whole-site request and a collection's own layouts (#1408)", () => {
  const dirs: string[] = [];
  const sessions: ProjectSession[] = [];
  afterEach(async () => {
    for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  });
  let calls = 0;
  /** Each call its own ID, as a model's calls have. */
  const tool = (h: ToolHost, name: string, args: unknown) => executeTool(name, JSON.stringify(args), h, `call_${++calls}`);
  async function open(start: ProjectState) {
    const dir = mkdtempSync(join(tmpdir(), 'so-site-layout-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, start);
    sessions.push(session);
    return session;
  }

  it('offers the layout tools to a whole-site run alone, and finds a collection by its address', async () => {
    const s = listings();
    const site = toolsForRun({ state: s, selection: null, capabilities: native, codeEnabled: false, definitionOps: true });
    expect(site.mode).toBe('site');
    const edit = site.tools.find((t) => t.name === 'edit_collection_layout')!;
    expect(site.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['read_layout', 'edit_collection_layout']));
    const params = edit.parameters as {
      properties: { owner: { properties: { id: { type: string; enum?: string[] } } }; operations: unknown };
    };
    // Any collection's ID, as the run may make the one it lays out (#1952); one without such a layout is refused when named.
    expect(params.properties.owner.properties.id).toMatchObject({ type: 'string' });
    expect(params.properties.owner.properties.id.enum).toBeUndefined();
    // Each operation names no owner (the call's is theirs), and the entry layout's elements may read the entry.
    expect(JSON.stringify(params.properties.operations)).not.toContain('"owner"');
    expect(JSON.stringify(params.properties.operations)).toContain('"$entry"');
    expect(findForbiddenShapes(toStrictSchema(edit.parameters))).toEqual([]);
    // The general operations still never offer an entry's field.
    expect(JSON.stringify(site.tools.find((t) => t.name === 'apply_operations')!.parameters)).not.toContain('"$entry"');
    // Narrower runs, a question and an open layout's run are offered no layout tool of the site's.
    const home = s.site.homePageId;
    const narrower = [
      toolsForRun({ state: s, selection: null, capabilities: native, codeEnabled: false, definitionOps: false, page: { route: '/' } }),
      toolsForRun({
        state: s,
        selection: { owner: { kind: 'page', id: home }, nodeId: s.pages[home].rootIds[0] },
        capabilities: native,
        codeEnabled: false,
        definitionOps: false
      }),
      toolsForRun({ state: s, selection: null, capabilities: native, codeEnabled: false, definitionOps: false, ask: true }),
      toolsForRun({
        state: s,
        selection: null,
        capabilities: native,
        codeEnabled: false,
        definitionOps: false,
        entry: { collectionId: 'listings', entryId: 'en_loft' }
      }),
      toolsForRun({
        state: s,
        selection: null,
        capabilities: native,
        codeEnabled: false,
        definitionOps: false,
        layout: { owner: { kind: 'archive', id: 'listings' } }
      })
    ];
    for (const run of narrower)
      expect(
        run.tools.map((t) => t.name),
        run.mode
      ).not.toContain('edit_collection_layout');
    // A layout's own run reads its layout without naming it.
    expect(JSON.stringify(narrower[4].tools.find((t) => t.name === 'read_layout')!.parameters)).not.toContain('"owner"');
    // A small model gets them when the request asks for a collection, by its address too, with the small set's operations.
    expect(
      toolsForRun({ state: s, selection: null, capabilities: constrained, codeEnabled: false, definitionOps: false }).tools.map(
        (t) => t.name
      )
    ).not.toContain('edit_collection_layout');
    const small = toolsForRun({
      state: s,
      selection: null,
      capabilities: constrained,
      codeEnabled: false,
      definitionOps: false,
      collectionLayoutRequest: true
    });
    expect(small.mode).toBe('site');
    expect(small.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['read_layout', 'edit_collection_layout']));
    // The collection's shape alone brings none of its layouts (#5496): they are a group of their own.
    expect(
      toolsForRun({
        state: s,
        selection: null,
        capabilities: constrained,
        codeEnabled: false,
        definitionOps: false,
        collectionSchemaRequest: true
      }).tools.map((t) => t.name)
    ).not.toContain('edit_collection_layout');
    expect((small.tools.find((t) => t.name === 'read_layout')!.parameters as { required?: string[] }).required).toContain('owner');
    expect(JSON.stringify(small.tools.find((t) => t.name === 'edit_collection_layout')!.parameters)).not.toContain('"node.wrap"');
    for (const compact of [false, true]) expect(findForbiddenShapes(envelopeSchema(small.tools, { compact }))).toEqual([]);
    for (const t of small.tools.filter((x) => x.name === 'read_layout' || x.name === 'edit_collection_layout')) {
      expect(findForbiddenShapes(toStrictSchema(t.parameters)), t.name).toEqual([]);
      expect(t.brief, t.name).toBeTruthy();
    }
    for (const text of [
      'Add a search intro to /properties/',
      'Customise the /properties page',
      'Show the price on /properties/harbour-loft/',
      'Change /properties/page/2/',
      'Tidy up `/properties/`',
      'Link to /properties/#featured',
      'Open /properties/?sort=new'
    ])
      expect(asksForCollection(text, s), text).toBe(true);
    for (const text of [
      'Move /properties-old/ to the footer',
      'Change the /about/ page',
      'Make the hero teal',
      'Like https://example.com/properties/ does',
      'See //properties/',
      'Show the price on /properties/no-such-home/',
      'Compare https://example.com/x_/properties/'
    ])
      expect(asksForCollection(text, s), text).toBe(false);
    // A component's design widened to the whole site can reach a collection's layouts too.
    const design = Object.keys(s.components)[0];
    expect(
      toolsForRun({
        state: s,
        selection: null,
        capabilities: native,
        codeEnabled: false,
        definitionOps: true,
        definition: true,
        definitionTarget: null
      }).tools.map((t) => t.name)
    ).toEqual(expect.arrayContaining(['read_layout', 'edit_collection_layout']));
    expect(
      toolsForRun({
        state: s,
        selection: null,
        capabilities: native,
        codeEnabled: false,
        definitionOps: true,
        definition: true,
        definitionTarget: { definitionId: design }
      }).tools.map((t) => t.name)
    ).not.toContain('edit_collection_layout');
    // A collection with no pages of its own has no layout to change: named anyway, it is refused.
    const data = studio();
    data.collections = team().collections;
    data.collections.team.settings.pages = { detail: false, archive: false };
    const refused = await tool(sessionHost(await open(data)), 'read_layout', { owner: { kind: 'template', id: 'team' } });
    expect(refused.content).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/no entry pages of its own/) }
    });
  });

  it('points from pageIndex to collection routes without miscounting them as ordinary pages', async () => {
    const { h } = host(listings());
    const search = { sections: ['pageIndex'], pageQuery: '/properties/' };
    const scope = expect.stringMatching(/ordinary pages only.*read_project.*read_collection_entry/i);
    for (const args of [search, { sections: ['pageIndex'] }]) {
      const index = await tool(h, 'read_project', args);
      expect(index.content).toMatchObject({ pageIndex: { scope } });
    }
    expect((await tool(h, 'read_project', search)).content).toMatchObject({ pageIndex: { total: 0, items: [] } });
    expect((await tool(h, 'read_project', {})).content).toMatchObject({ collections: [{ id: 'listings', route: '/properties/' }] });
    expect((await tool(h, 'read_collection_entry', { collectionId: 'listings', entryId: 'en_loft' })).content).toMatchObject({
      route: '/properties/harbour-loft/'
    });
    expect((await tool(host(studio()).h, 'read_project', search)).content).not.toHaveProperty('pageIndex.scope');
  });

  it('shows icon, divider and button settings in full and focused layout reads', async () => {
    const state = listings();
    const owner = { kind: 'template', id: 'listings' } as const;
    const styles = { base: { color: '#294278' } };
    state.collections.listings.settings.template = {
      rootIds: ['section'],
      nodes: {
        section: { id: 'section', kind: 'element', tag: 'section', children: ['symbol', 'rule', 'cta'] },
        symbol: { id: 'symbol', kind: 'icon', icon: 'home', ariaLabel: 'Home', styles },
        rule: { id: 'rule', kind: 'divider', shape: 'icon', icon: 'star', styles },
        cta: {
          id: 'cta',
          kind: 'link',
          link: { type: 'none', target: '' },
          label: 'Visit',
          appearance: 'primary',
          icon: 'arrow-right',
          iconPosition: 'end',
          ariaLabel: { $entry: 'title' },
          styles
        }
      }
    };
    const expected = [
      { id: 'symbol', kind: 'icon', icon: 'home', ariaLabel: 'Home', styles },
      { id: 'rule', kind: 'divider', shape: 'icon', icon: 'star', styles },
      { id: 'cta', kind: 'button', icon: 'arrow-right', iconPosition: 'end', ariaLabel: { $entry: 'title' }, styles }
    ];
    const h: ToolHost = { ...host(state).h, siteWide: () => true };
    const result = await tool(h, 'read_layout', { owner });
    expect(result.content).toHaveProperty('ok', true);
    expect(result.content).toMatchObject({ ok: true, sections: [{ children: expected }] });
    for (const node of expected)
      expect((await tool(h, 'read_layout', { owner, nodeId: node.id })).content).toMatchObject({ ok: true, node });
  });

  it('returns the index loop, card and row bindings on start and on whole and focused layout reads', async () => {
    const session = await open(listings());
    const h = sessionHost(session);
    const owner = { kind: 'archive', id: 'listings' } as const;
    const started = await tool(h, 'edit_collection_layout', { owner, expectedRevision: h.revision(), action: 'start' });
    const tree = session.state.collections.listings.settings.archiveTemplate!;
    const loop = Object.values(tree.nodes).find((n) => n.kind === 'repeat')!;
    const title = expect.objectContaining({ kind: 'text', text: { $item: 'title' }, link: { $item: 'entryLink' } });
    const card = expect.objectContaining({ id: loop.children[0], tag: 'article', children: expect.arrayContaining([title]) });
    const expected = { id: loop.id, kind: 'repeat', list: { $archive: true }, children: [card] };
    const whole = {
      owner,
      layout: expect.stringMatching(
        /supplies the H1 and any enabled browse controls above.*Controls require entries and usable options.*custom loop renders nothing.*ready-made index adds the archiveEmpty message/
      ),
      sections: [{ children: [{ children: [expected] }] }]
    };
    expect(started.content).toMatchObject(whole);
    expect((await tool(h, 'read_layout', { owner })).content).toMatchObject(whole);
    const entry = await tool(h, 'read_layout', { owner: { kind: 'template', id: 'listings' } });
    expect(entry.content).toMatchObject({ ok: true, layout: expect.not.stringMatching(/supplies the H1/) });
    const focused = await tool(h, 'read_layout', { owner, nodeId: loop.id });
    expect(focused.content).toMatchObject({ owner, node: expected });
    expect(JSON.stringify(focused.content)).toContain('"when":{"$item":"field.price"}');
    expect(JSON.stringify(focused.content)).toContain('"text":{"$item":"field.price"}');
    // At the depth limit, every omitted subtree can still be requested by ID.
    for (const id of [loop.id, loop.children[0]]) {
      const node = tree.nodes[id];
      if (node.kind !== 'element' && node.kind !== 'repeat') throw new Error('Expected a card or loop');
      const limited = compactNode(session.state, tree, id, 5);
      expect(limited).not.toHaveProperty('children');
      expect(limited.childIds).toEqual(node.children);
    }
  });

  it('starts the index layout of a collection, changes it, and never starts it twice', async () => {
    const session = await open(listings());
    const h = sessionHost(session);
    const owner = { kind: 'archive', id: 'listings' };
    const before = structuredClone(session.state);
    // Still the ready-made cards: nothing to change until it has a layout of its own.
    expect((await tool(h, 'read_layout', { owner })).content).toMatchObject({
      ok: true,
      owner,
      custom: false,
      note: expect.stringMatching(/ready-made cards.*"start"/)
    });
    expect(
      (
        await tool(h, 'edit_collection_layout', {
          owner,
          expectedRevision: h.revision(),
          action: 'edit',
          operations: [{ type: 'node.insert', primitive: 'paragraph', text: 'Hi' }]
        })
      ).content
    ).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/"start" first/) } });
    const started = await tool(h, 'edit_collection_layout', { owner, expectedRevision: h.revision(), action: 'start' });
    expect(started.content, JSON.stringify(started.content).slice(0, 300)).toMatchObject({
      ok: true,
      started: true,
      owner,
      sections: [expect.objectContaining({ kind: 'element' })]
    });
    const tree = () => session.state.collections.listings.settings.archiveTemplate!;
    const sections = tree().rootIds.slice();
    const added = await tool(h, 'edit_collection_layout', {
      owner,
      expectedRevision: h.revision(),
      action: 'edit',
      operations: [{ type: 'node.insert', primitive: 'paragraph', index: 0, text: 'Explore our properties.' }]
    });
    expect(added.content, JSON.stringify(added.content).slice(0, 300)).toMatchObject({ ok: true, owner });
    const intro = (added.content as unknown as { results: Array<{ nodeId: string }> }).results[0].nodeId;
    expect(tree().rootIds).toEqual([intro, ...sections]);
    expect(tree().nodes[intro]).toMatchObject({ text: 'Explore our properties.' });
    // Started again, by a retry or a model that forgot: the layout and its intro stay, and nothing lands.
    const revision = session.revision;
    const kept = structuredClone(tree());
    expect((await tool(h, 'edit_collection_layout', { owner, expectedRevision: revision, action: 'start' })).content).toMatchObject({
      ok: true,
      revision,
      started: false,
      sections: expect.arrayContaining([expect.objectContaining({ id: intro })])
    });
    expect(session.revision).toBe(revision);
    expect(tree()).toEqual(kept);
    // A node of it is read by its ID; the ready-made cards have none.
    expect((await tool(h, 'read_layout', { owner, nodeId: intro })).content).toMatchObject({
      ok: true,
      node: expect.objectContaining({ id: intro })
    });
    // Its loop is connected as the layout tool changes it: in that one layout.
    const loop = Object.values(tree().nodes).find((n) => n.kind === 'repeat')!;
    expect(loop).toMatchObject({ list: { $archive: true } });
    const connected = await tool(h, 'connect_collection_list', { owner, nodeId: loop.id, query: { collectionId: 'listings', limit: 3 } });
    expect(connected.content, JSON.stringify(connected.content).slice(0, 300)).toMatchObject({ ok: true });
    expect(tree().nodes[loop.id]).toMatchObject({ list: { $query: { collectionId: 'listings', limit: 3 } } });
    // Nothing reaches beyond the layout: another owner, a collection change, a list source, or a run that is not the whole site's.
    const home = session.state.pages[session.state.site.homePageId];
    const refused = async (args: unknown, h2 = h) => (await tool(h2, 'edit_collection_layout', args)).content;
    expect(
      await refused({
        owner,
        expectedRevision: session.revision,
        action: 'edit',
        operations: [
          { type: 'node.setContent', owner: { kind: 'page', id: home.id }, nodeId: home.rootIds[0], field: 'anchor', value: 'x' }
        ]
      })
    ).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/another owner/) } });
    expect(
      await refused({
        owner,
        expectedRevision: session.revision,
        action: 'edit',
        operations: [{ type: 'collection.update', collectionId: 'listings', name: 'Other' }]
      })
    ).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(
      await refused({
        owner,
        expectedRevision: session.revision,
        action: 'edit',
        operations: [{ type: 'node.setRepeatSource', nodeId: loop.id, source: { $archive: true } }]
      })
    ).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/connect_collection_list/) } });
    expect(await refused({ owner, expectedRevision: session.revision, action: 'start' }, sessionHost(session, false))).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH' }
    });
    expect((await tool(sessionHost(session, false), 'read_layout', { owner })).content).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' }
    });
    expect(await refused({ owner: { kind: 'archive', id: 'nope' }, expectedRevision: session.revision, action: 'start' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/no collection "nope"/) }
    });
    expect(session.state.pages).toEqual(before.pages);
    expect(session.state.collections.listings.entries).toEqual(before.collections.listings.entries);
    expect(session.state.collections.listings.settings.template).toEqual(before.collections.listings.settings.template);
    // With its index turned off, the layout it keeps for when it comes back is nobody's to change meanwhile.
    const off = await open(listings());
    const ho = sessionHost(off);
    expect((await tool(ho, 'read_layout', { owner, nodeId: 'n_any' })).content).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/ready-made cards/) }
    });
    expect((await tool(ho, 'edit_collection_layout', { owner, expectedRevision: ho.revision(), action: 'start' })).content).toMatchObject({
      ok: true,
      started: true
    });
    expect(
      await off.apply(
        {
          operations: [{ type: 'collection.update', collectionId: 'listings', pages: { detail: true, archive: false } }] as EditOperation[]
        },
        { label: 'Author' }
      )
    ).toMatchObject({ ok: true });
    const retained = structuredClone(off.state.collections.listings.settings.archiveTemplate);
    const offLoop = Object.values(retained!.nodes).find((n) => n.kind === 'repeat')!;
    expect(
      (await tool(ho, 'connect_collection_list', { owner, nodeId: offLoop.id, query: { collectionId: 'listings', limit: 3 } })).content
    ).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/no index page/) } });
    expect(
      (
        await tool(ho, 'edit_collection_layout', {
          owner,
          expectedRevision: ho.revision(),
          action: 'edit',
          operations: [{ type: 'node.remove', nodeId: offLoop.id }]
        })
      ).content
    ).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(off.state.collections.listings.settings.archiveTemplate).toEqual(retained);
  });

  it("changes a collection's entry layout, binding an element to the entry's field", async () => {
    const session = await open(listings());
    const h = sessionHost(session);
    const owner = { kind: 'template', id: 'listings' };
    const read = (await tool(h, 'read_layout', { owner })).content as unknown as { sections: Array<{ id: string }> };
    expect(read).toMatchObject({ ok: true, owner });
    expect(read.sections.map((x) => x.id)).toEqual(session.state.collections.listings.settings.template.rootIds);
    expect((await tool(h, 'edit_collection_layout', { owner, expectedRevision: h.revision(), action: 'start' })).content).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/always there/) }
    });
    const added = await tool(h, 'edit_collection_layout', {
      owner,
      expectedRevision: h.revision(),
      action: 'edit',
      operations: [{ type: 'node.insert', primitive: 'paragraph', text: 'Price' }]
    });
    expect(added.content, JSON.stringify(added.content).slice(0, 300)).toMatchObject({ ok: true });
    const nodeId = (added.content as unknown as { results: Array<{ nodeId: string }> }).results[0].nodeId;
    const bound = await tool(h, 'edit_collection_layout', {
      owner,
      expectedRevision: h.revision(),
      action: 'edit',
      operations: [{ type: 'node.setBinding', nodeId, field: 'text', binding: { $entry: 'field.price' } }]
    });
    expect(bound.content, JSON.stringify(bound.content).slice(0, 300)).toMatchObject({ ok: true });
    expect(session.state.collections.listings.settings.template.nodes[nodeId]).toMatchObject({ text: { $entry: 'field.price' } });
    expect(session.state.collections.listings.settings.archiveTemplate).toBeUndefined();
  });

  it('reads a layout too long for one result by its sections, every one of them by its ID', async () => {
    const big = listings();
    const tpl = big.collections.listings.settings.template;
    const first = tpl.rootIds[0];
    for (let i = 0; i < 150; i++) {
      tpl.nodes[`n_more${i}`] = { ...structuredClone(tpl.nodes[first]), id: `n_more${i}` } as never;
      tpl.rootIds.push(`n_more${i}`);
    }
    const session = await open(big);
    const owner = { kind: 'template', id: 'listings' };
    const read = (await tool(sessionHost(session), 'read_layout', { owner })).content as unknown as {
      sections: Array<{ id: string }>;
      shortened?: string;
    };
    expect(read).toMatchObject({ ok: true, owner, shortened: expect.stringMatching(/nodeId/) });
    expect(read.sections.map((x) => x.id)).toEqual(tpl.rootIds);
    expect((await tool(sessionHost(session), 'read_layout', { owner, nodeId: 'n_more149' })).content).toMatchObject({
      ok: true,
      node: expect.objectContaining({ id: 'n_more149' })
    });
  });

  it('is held by the project: a start changes nothing else, and only while the index has no layout of its own', async () => {
    const s = listings();
    const grant = { kind: 'indexLayout' as const, collectionId: 'listings' };
    const start = { type: 'collection.update', collectionId: 'listings', archiveTemplate: 'start' } as EditOperation;
    expect(collectionGrantRefusal([start], grant, s.collections)).toBeNull();
    expect(collectionGrantRefusal([{ ...start, name: 'Homes' } as EditOperation], grant, s.collections)).toMatch(/nothing else/);
    expect(collectionGrantRefusal([{ ...start, archiveTemplate: null } as EditOperation], grant, s.collections)).toMatch(/nothing else/);
    expect(collectionGrantRefusal([start, start], grant, s.collections)).toMatch(/only that collection/);
    expect(collectionGrantRefusal([{ ...start, collectionId: 'team' } as EditOperation], grant, s.collections)).toMatch(
      /only that collection/
    );
    expect(collectionGrantRefusal([], grant, s.collections)).toMatch(/only that collection/);
    expect(
      collectionGrantRefusal(
        [{ type: 'collection.create', collectionId: 'listings', archiveTemplate: 'start' } as EditOperation],
        grant,
        s.collections
      )
    ).toMatch(/only that collection/);
    expect(
      collectionGrantRefusal(
        [{ ...start, collectionId: 'gone' } as EditOperation],
        { kind: 'indexLayout', collectionId: 'gone' },
        s.collections
      )
    ).toMatch(/no collection "gone"/);
    const noIndex = structuredClone(s);
    noIndex.collections.listings.settings.pages = { detail: true, archive: false };
    expect(collectionGrantRefusal([start], grant, noIndex.collections)).toMatch(/no index page/);
    const session = await open(s);
    const ai = (collectionWrite?: { kind: 'indexLayout'; collectionId: string }) => ({
      label: 'AI',
      source: 'ai' as const,
      ...(collectionWrite ? { collectionWrite } : {})
    });
    expect(await session.apply({ operations: [start] }, ai())).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(
      await session.apply({ operations: [{ ...start, pages: { detail: true, archive: false } } as EditOperation] }, ai(grant))
    ).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    const settings = structuredClone(session.state.collections.listings.settings);
    expect(await session.apply({ operations: [start] }, ai(grant))).toMatchObject({ ok: true });
    const tree = structuredClone(session.state.collections.listings.settings.archiveTemplate);
    // Only the index layout is new.
    const { archiveTemplate: _started, ...rest } = session.state.collections.listings.settings;
    expect(rest).toEqual(settings);
    expect(tree?.rootIds.length).toBeGreaterThan(0);
    // A second start would put a new layout in place of the one there.
    expect(await session.apply({ operations: [start] }, ai(grant))).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/already has its own index layout/) }
    });
    expect(session.state.collections.listings.settings.archiveTemplate).toEqual(tree);
  });
});

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>,
    private caps: Partial<ReturnType<AgentModelAdapter['capabilities']>> = {}
  ) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000,
      ...this.caps
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : [{ type: 'done' as const, stopReason: 'end' as const, text: 'Done.', toolCalls: [] }]) yield ev;
  }
}
const call = (id: string, name: string, args: unknown): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }]
});
const finish = (text: string): ModelEvent[] => [{ type: 'done', stopReason: 'end', text, toolCalls: [] }];
/** The last tool result a request carries, parsed. */
const lastResult = (req: CanonicalModelRequest) => {
  const item = req.items.at(-1) as { content?: string };
  return JSON.parse(item.content ?? '{}') as Record<string, any>;
};
const editorContext = (req: CanonicalModelRequest) => {
  const user = req.items.find((i) => i.kind === 'user' && i.text.includes('<editor_context>')) as { text: string };
  return JSON.parse(user.text.split('<editor_context>\n')[1].split('\n</editor_context>')[0]) as Record<string, any>;
};

describe('in an AI turn', () => {
  const dirs: string[] = [];
  const sessions: ProjectSession[] = [];
  afterEach(async () => {
    for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  });
  async function setup(
    start: ProjectState,
    turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>,
    caps: Partial<ReturnType<AgentModelAdapter['capabilities']>> = {}
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'so-team-turn-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, start);
    sessions.push(session);
    const adapter = new FakeAdapter(turns, caps);
    const events: AiEvent[] = [];
    let busy = false;
    const orch = new Orchestrator({
      session: () => session,
      adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
      emit: (e) => events.push(e),
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: (b) => (busy = b)
    });
    const home = session.state.site.homePageId;
    const send = async (text: string, extra: Partial<ChatContext> = {}) => {
      const r = await orch.send(text, { pageId: home, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280, ...extra });
      expect(r.message).toBeUndefined();
      while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
      return r.runId!;
    };
    return { session, adapter, send, home, orch, events };
  }
  const ok = (req: CanonicalModelRequest) =>
    expect(lastResult(req), JSON.stringify(lastResult(req)).slice(0, 300)).toMatchObject({ ok: true });

  it('makes a Team from two dropped photos, fills two members, shows them on Home, and is undone in one step', async () => {
    const attached = (i: number) => (editorContext(env.adapter.requests[0]).attachedImages as Array<{ assetId: string }>)[i].assetId;
    const env = await setup(studio(), [
      () => [
        call('c1', 'define_collection', {
          action: 'create',
          collectionId: 'team',
          name: 'Team',
          singularName: 'Team member',
          kind: 'structured',
          pages: { detail: false, archive: false },
          fields: [
            { name: 'role', type: 'string', label: 'Role' },
            { name: 'photo', type: 'image', label: 'Photo' }
          ]
        })
      ],
      // Each member's photo is the one the request attached, as the model is told it.
      (req) => (
        ok(req),
        [
          call('c2', 'upsert_collection_entry', {
            collectionId: 'team',
            title: 'Ana Ruiz',
            draft: false,
            values: [
              { field: 'role', value: 'Potter' },
              { field: 'photo', value: attached(0) }
            ]
          })
        ]
      ),
      (req) => (
        ok(req),
        [
          call('c3', 'upsert_collection_entry', {
            collectionId: 'team',
            title: 'Bo Chen',
            draft: false,
            values: [
              { field: 'role', value: 'Glaze chemist' },
              { field: 'photo', value: attached(1) }
            ]
          })
        ]
      ),
      (req) => (
        ok(req),
        [
          call('c4', 'connect_collection_list', {
            owner: { kind: 'page', id: env.home },
            nodeId: homeGrid(env.session.state),
            prop: 'items',
            query: { collectionId: 'team' },
            fields: [
              { itemField: 'title', entryField: 'title' },
              { itemField: 'description', entryField: 'field.role' }
            ]
          })
        ]
      ),
      (req) => (ok(req), finish('Made a Team with Ana and Bo, and showed them on Home.'))
    ]);
    const before = structuredClone(env.session.state);
    const groups = env.session.historyInfo().entries.length;
    const runId = await env.send(
      'Make a Team collection with a role and a photo, add Ana (Potter) and Bo (Glaze chemist) with these photos, and show them in the services grid on Home.',
      { scope: 'site', assetIds: [ANA.id, BO.id] }
    );
    expect(env.adapter.requests).toHaveLength(5);
    // The model is told each photo's name and asset ID, and nothing else about it.
    expect(editorContext(env.adapter.requests[0]).attachedImages).toEqual([
      { assetId: ANA.id, name: 'Ana' },
      { assetId: BO.id, name: 'Bo' }
    ]);
    // The collection tools are there from the start, each the same once Team exists (#1952).
    const collectionTools = (i: number) =>
      env.adapter.requests[i].tools.filter((t) =>
        [
          'define_collection',
          'upsert_collection_entry',
          'list_collection_entries',
          'read_collection_entry',
          'connect_collection_list',
          'read_layout',
          'edit_collection_layout'
        ].includes(t.name)
      );
    expect(
      collectionTools(0)
        .map((t) => t.name)
        .sort()
    ).toEqual([
      'connect_collection_list',
      'define_collection',
      'edit_collection_layout',
      'list_collection_entries',
      'read_collection_entry',
      'read_layout',
      'upsert_collection_entry'
    ]);
    expect(collectionTools(1)).toEqual(collectionTools(0));
    const team = env.session.state.collections.team;
    const members = Object.values(team.entries).sort((a, b) => a.title.localeCompare(b.title));
    expect(members.map((e) => [e.title, e.values.role, (e.values.photo as { assetId: string }).assetId])).toEqual([
      ['Ana Ruiz', 'Potter', ANA.id],
      ['Bo Chen', 'Glaze chemist', BO.id]
    ]);
    expect((env.session.state.pages[env.home].nodes[homeGrid(env.session.state)] as InstanceNode).listSources?.items).toMatchObject({
      query: { collectionId: 'team' }
    });
    // One step undoes the whole turn; the photos the drop imported stay in Assets.
    expect(
      env.session
        .historyInfo()
        .entries.slice(groups)
        .map((e) => e.runId)
    ).toEqual([runId]);
    expect((await env.session.undoGroup(runId)).ok).toBe(true);
    expect(env.session.state.collections).toEqual(before.collections);
    expect(env.session.state.pages[env.home]).toEqual(before.pages[env.home]);
    expect(Object.keys(env.session.state.assets.assets)).toEqual(expect.arrayContaining([ANA.id, BO.id]));
  });

  it("edits only the open layout, binding an element to the entry's field, with the pages behind it unchanged", async () => {
    let nodeId = '';
    const owner = { kind: 'template', id: 'team' };
    const env = await setup(team(), [
      // Called once the request is sent, when env is set: the revision it names is the project's.
      () => [
        call('c1', 'apply_operations', {
          expectedRevision: env.session.revision,
          operations: [{ type: 'node.insert', owner, primitive: 'paragraph', text: 'Role' }]
        })
      ],
      (req) => {
        const r = lastResult(req);
        expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true });
        nodeId = r.results[0].nodeId;
        return [
          call('c2', 'apply_operations', {
            expectedRevision: r.revision,
            operations: [{ type: 'node.setBinding', owner, nodeId, field: 'text', binding: { $entry: 'field.role' } }]
          })
        ];
      },
      (req) => {
        ok(req);
        const home = env.session.state.pages[env.home];
        return [
          call('c3', 'apply_operations', {
            expectedRevision: lastResult(req).revision,
            operations: [
              { type: 'node.setContent', owner: { kind: 'page', id: env.home }, nodeId: home.rootIds[0], field: 'anchor', value: 'top' }
            ]
          })
        ];
      },
      (req) => {
        expect(lastResult(req)).toMatchObject({
          ok: false,
          error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/sent with the Team layout open/) }
        });
        return finish('Added the role under each member’s name.');
      }
    ]);
    const before = structuredClone(env.session.state);
    await env.send('Show each member’s role under their name', { template: { collectionId: 'team', entryId: 'en_ana', name: 'Team' } });
    const first = env.adapter.requests[0];
    const context = editorContext(first);
    // Whole while it fits the window's room for it, else by its sections: either way the owner and the entry's fields.
    expect(context.currentLayout).toMatchObject({ owner, collectionId: 'team', label: 'the Team layout', collection: { id: 'team' } });
    expect(JSON.stringify(context.currentLayout.collection.fields)).toMatch(/role.*level/);
    expect(context.allowedScope).toMatch(/only the Team layout \(owner template:team\)/);
    expect(context).not.toHaveProperty('currentPage');
    expect(first.system).toMatch(/\{ "\$entry": field \}/);
    expect(first.tools.map((t) => t.name)).not.toContain('upsert_page_with_sections');
    expect(env.session.state.collections.team.settings.template.nodes[nodeId]).toMatchObject({ text: { $entry: 'field.role' } });
    expect(env.session.state.pages).toEqual(before.pages);
    expect(env.session.state.collections.team.entries).toEqual(before.collections.team.entries);
    // The finished card says the layout was checked on the Team's published entry's page (#2738), never "posts" (#2695).
    const checks = env.events.filter((e) => e.kind === 'message' && e.message?.result).at(-1)!.message!.result!.checks ?? [];
    expect(checks).toContainEqual({ status: 'pass', text: 'Fits the screen at desktop width on Ana Ruiz.' });
    expect(checks.filter((c) => c.status === 'unverified')).toEqual([]);
    expect(checks.map((c) => c.text).join(' ')).not.toMatch(/post/);
  });

  it('asks to change more than the open layout, and once allowed adds the field, sets it on an entry and shows it there (#1961)', async () => {
    const owner = { kind: 'template', id: 'team' };
    const env = await setup(team(), [
      // Limited to the layout: a new field is the collection's, so the run asks first.
      (req) => {
        expect(req.tools.map((t) => t.name)).not.toContain('define_collection');
        expect(JSON.stringify(req.tools.find((t) => t.name === 'request_clarification')!.parameters)).toContain('widenScope');
        expect(req.system).toMatch(/request_clarification \(widenScope: true\)/);
        return [
          call('w1', 'request_clarification', {
            question: 'Adding a Client field changes the Team collection. Allow it?',
            widenScope: true
          })
        ];
      },
      // Allowed: the whole site's collection and layout tools, with the layout still the one in view.
      (req) => {
        expect(JSON.stringify(req.items.at(-1))).toMatch(/You may now change anything needed/);
        // The request says so too, with the layout still the one in view.
        expect(editorContext(req)).toMatchObject({ allowedScope: 'whole site', currentLayout: { owner, collectionId: 'team' } });
        expect(req.tools.map((t) => t.name)).toEqual(
          expect.arrayContaining(['define_collection', 'upsert_collection_entry', 'edit_collection_layout'])
        );
        return [
          call('c1', 'define_collection', {
            action: 'update',
            collectionId: 'team',
            fields: [{ name: 'client', type: 'string', label: 'Client' }]
          })
        ];
      },
      (req) => (
        ok(req),
        [
          call('c2', 'upsert_collection_entry', {
            collectionId: 'team',
            entryId: 'en_ana',
            title: 'Ana Ruiz',
            values: [{ field: 'client', value: 'Harbour Café' }]
          })
        ]
      ),
      (req) => (
        ok(req),
        [
          call('c3', 'edit_collection_layout', {
            owner,
            expectedRevision: env.session.revision,
            action: 'edit',
            operations: [{ type: 'node.insert', primitive: 'paragraph', text: 'Client' }]
          })
        ]
      ),
      (req) => {
        ok(req);
        const nodeId = (lastResult(req) as { results: Array<{ nodeId: string }> }).results[0].nodeId;
        return [
          call('c4', 'edit_collection_layout', {
            owner,
            expectedRevision: env.session.revision,
            action: 'edit',
            operations: [{ type: 'node.setBinding', nodeId, field: 'text', binding: { $entry: 'field.client' } }]
          })
        ];
      },
      (req) => (ok(req), finish('Added a Client field, set it for Ana, and showed it on each member’s page.'))
    ]);
    const before = structuredClone(env.session.state);
    const r = await env.orch.send('Add a Client field to Team, set Ana’s to Harbour Café, and show it on this layout', {
      pageId: env.home,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      template: { collectionId: 'team', name: 'Team' }
    });
    expect(r.message).toBeUndefined();
    for (let i = 0; i < 200 && !env.events.some((e) => e.message?.questions); i++) await new Promise((res) => setTimeout(res, 10));
    const q = env.events.find((e) => e.message?.questions)!.message!.questions![0];
    expect(q).toMatchObject({ widen: true, choices: ['Yes, allow changes across the whole site', 'No, only change the Team layout'] });
    expect(env.orch.answer(r.runId!, q.id!, q.choices[0])).toBe(true);
    while (env.orch.busy) await new Promise((res) => setTimeout(res, 10));
    expect(env.adapter.requests).toHaveLength(6);
    const t = env.session.state.collections.team;
    expect(t.settings.fields.client).toMatchObject({ type: 'string', label: 'Client' });
    expect(t.entries.en_ana.values).toMatchObject({ role: 'Potter', client: 'Harbour Café' });
    expect(Object.values(t.settings.template.nodes).some((n) => JSON.stringify(n).includes('"$entry":"field.client"'))).toBe(true);
    expect(env.session.state.pages).toEqual(before.pages);
  });

  it('asks to widen a Posts layout chat for new posts, never saying it cannot, and writes them once allowed (#2607)', async () => {
    const blog = applyOperations(studio(), [
      {
        type: 'collection.create',
        collectionId: 'posts',
        name: 'Posts',
        singularName: 'Post',
        kind: 'structured',
        pages: { detail: true, archive: true },
        route: '/blog/',
        fields: {}
      }
    ] as EditOperation[]).state;
    const env = await setup(blog, [
      (req) => {
        // Limited to the layout: no entry tool, but the guidance says widening brings it, and posts are entries.
        expect(req.tools.map((t) => t.name)).not.toContain('upsert_collection_entry');
        expect(req.system).toMatch(/widening does help[^\n]*never answer that you cannot/);
        expect(req.system).toMatch(
          /Posts, blog posts and news items are entries of the "posts" collection[^\n]*widen[^\n]*upsert_collection_entry/
        );
        expect(JSON.stringify(req.tools.find((t) => t.name === 'request_clarification')!.parameters)).toMatch(/entries and posts too/);
        return [
          call('w1', 'request_clarification', {
            question: 'Writing posts changes the Posts collection, beyond this layout. Allow it?',
            widenScope: true
          })
        ];
      },
      (req) => {
        expect(req.tools.map((t) => t.name)).toContain('upsert_collection_entry');
        return [call('c1', 'upsert_collection_entry', { collectionId: 'posts', title: 'Hello world', draft: true })];
      },
      (req) => (ok(req), finish('Added a draft post.'))
    ]);
    const r = await env.orch.send('Add some example posts so we can check the editing posts screen.', {
      pageId: env.home,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      template: { collectionId: 'posts', name: 'Posts' }
    });
    for (let i = 0; i < 200 && !env.events.some((e) => e.message?.questions); i++) await new Promise((res) => setTimeout(res, 10));
    const q = env.events.find((e) => e.message?.questions)!.message!.questions![0];
    expect(q.widen).toBe(true);
    expect(env.orch.answer(r.runId!, q.id!, q.choices[0])).toBe(true);
    while (env.orch.busy) await new Promise((res) => setTimeout(res, 10));
    expect(Object.values(env.session.state.collections.posts.entries).map((e) => e.title)).toEqual(['Hello world']);
  });

  it('keeps to the open layout when the author says no, and says so to the run (#1961)', async () => {
    const env = await setup(team(), [
      () => [
        call('w1', 'request_clarification', { question: 'Adding a Client field changes the Team collection. Allow it?', widenScope: true })
      ],
      (req) => {
        expect(JSON.stringify(req.items.at(-1))).toMatch(/Keep changes within the Team layout/);
        expect(req.tools.map((t) => t.name)).not.toContain('define_collection');
        return [
          call('c1', 'apply_operations', {
            expectedRevision: env.session.revision,
            operations: [{ type: 'collection.update', collectionId: 'team', fields: { client: { type: 'string', label: 'Client' } } }]
          })
        ];
      },
      (req) => {
        expect(lastResult(req)).toMatchObject({
          ok: false,
          error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/Ask the user with request_clarification \(widenScope: true\)/) }
        });
        return finish('Kept to the layout.');
      }
    ]);
    const before = structuredClone(env.session.state);
    const r = await env.orch.send('Add a Client field and show it', {
      pageId: env.home,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      template: { collectionId: 'team', name: 'Team' }
    });
    for (let i = 0; i < 200 && !env.events.some((e) => e.message?.questions); i++) await new Promise((res) => setTimeout(res, 10));
    const q = env.events.find((e) => e.message?.questions)!.message!.questions![0];
    expect(env.orch.answer(r.runId!, q.id!, q.choices[1])).toBe(true);
    while (env.orch.busy) await new Promise((res) => setTimeout(res, 10));
    expect(env.session.state.collections).toEqual(before.collections);
  });

  it('changes the whole site from an open layout when the author chose it, with the layout still in view (#1961)', async () => {
    const owner = { kind: 'template', id: 'team' };
    const env = await setup(team(), [
      (req) => {
        const context = editorContext(req);
        expect(context.allowedScope).toBe('whole site');
        expect(context.currentLayout).toMatchObject({ owner, collectionId: 'team' });
        expect(context).not.toHaveProperty('currentPage');
        expect(req.tools.map((t) => t.name)).toEqual(
          expect.arrayContaining(['define_collection', 'upsert_collection_entry', 'edit_collection_layout', 'upsert_page_with_sections'])
        );
        return [
          call('c1', 'define_collection', {
            action: 'update',
            collectionId: 'team',
            fields: [{ name: 'client', type: 'string', label: 'Client' }]
          })
        ];
      },
      (req) => (ok(req), finish('Added a Client field.'))
    ]);
    await env.send('Add a Client field', { scope: 'site', template: { collectionId: 'team', entryId: 'en_ana', name: 'Team' } });
    expect(env.events.some((e) => e.message?.questions?.length)).toBe(false);
    expect(env.session.state.collections.team.settings.fields.client).toMatchObject({ type: 'string' });
    // A small model sent from the layout gets the layout tools too, whatever the request's words (#5496): the collection's
    // shape stays on the request_tools menu.
    const small = await setup(team(), [() => finish('Looked.')], { contextWindowTokens: 12_000, maxOutputTokens: 2000 });
    await small.send('Put the client under the name', {
      scope: 'site',
      template: { collectionId: 'team', entryId: 'en_ana', name: 'Team' }
    });
    const first = small.adapter.requests[0].tools;
    expect(first.map((t) => t.name)).toEqual(expect.arrayContaining(['read_layout', 'edit_collection_layout']));
    expect(first.map((t) => t.name)).not.toContain('define_collection');
    const menu = (
      first.find((t) => t.name === 'request_tools')?.parameters.properties as { groups: { items: { enum: string[] } } } | undefined
    )?.groups.items.enum;
    expect(menu).toContain('collection_schema');
    expect(menu).not.toContain('collection_layouts');
    // Its words alone would not have offered them.
    expect(asksForCollection('Put the client under the name', team())).toBe(false);
  });

  it('refuses a layout request whose layout has gone, or that also names a page target', async () => {
    const env = await setup(team(), []);
    const s = new Orchestrator({
      session: () => env.session,
      adapter: async () => ({ adapter: env.adapter, model: 'fake', provider: 'openai' }),
      emit: () => undefined,
      compileAll: async () => [],
      inspectLayout: async () => ({}),
      onBusyChange: () => undefined
    });
    const base = { pageId: env.home, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 };
    expect((await s.send('Change it', { ...base, template: { collectionId: 'team', archive: true, name: 'Team' } })).message).toMatch(
      /The Team index layout is no longer in the site/
    );
    expect((await s.send('Change it', { ...base, scope: 'page', template: { collectionId: 'team', name: 'Team' } })).message).toMatch(
      /could not be read/
    );
    expect(
      (await s.send('Change it', { ...base, scope: 'site', mode: 'ask', template: { collectionId: 'team', name: 'Team' } })).message
    ).toMatch(/could not be read/);
    expect(
      (
        await s.send('Change it', {
          ...base,
          scope: 'site',
          template: { collectionId: 'team', name: 'Team' },
          post: { collectionId: 'team', entryId: 'en_ana', title: 'Ana' }
        })
      ).message
    ).toMatch(/could not be read/);
    expect((await s.send('Change it', { ...base, template: { collectionId: 'team', name: 'Team', entryId: 7 } as never })).message).toMatch(
      /could not be read/
    );
  });

  it('changes /properties/ from Home in a whole-site request: starts its index layout and adds an intro, undone in one step', async () => {
    const owner = { kind: 'archive', id: 'listings' };
    let intro = '';
    const env = await setup(listings(), [
      () => [call('c1', 'read_layout', { owner })],
      (req) => {
        expect(lastResult(req)).toMatchObject({ ok: true, custom: false });
        return [call('c2', 'edit_collection_layout', { owner, expectedRevision: lastResult(req).revision, action: 'start' })];
      },
      (req) => {
        expect(lastResult(req), JSON.stringify(lastResult(req)).slice(0, 300)).toMatchObject({
          ok: true,
          started: true,
          sections: expect.any(Array)
        });
        return [
          call('c3', 'edit_collection_layout', {
            owner,
            expectedRevision: lastResult(req).revision,
            action: 'edit',
            operations: [{ type: 'node.insert', primitive: 'paragraph', index: 0, text: 'Explore our properties.' }]
          })
        ];
      },
      (req) => {
        const r = lastResult(req);
        expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true });
        intro = r.results[0].nodeId;
        return finish('Gave /properties/ its own layout with an intro above the listings, on every page of the index.');
      }
    ]);
    const before = structuredClone(env.session.state);
    const groups = env.session.historyInfo().entries.length;
    const runId = await env.send('Add an intro above the listings on /properties/', { scope: 'site' });
    const first = env.adapter.requests[0];
    expect(first.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['read_layout', 'edit_collection_layout']));
    expect(first.system).toMatch(/edit_collection_layout/);
    const tree = env.session.state.collections.listings.settings.archiveTemplate!;
    expect(tree.rootIds[0]).toBe(intro);
    expect(tree.nodes[intro]).toMatchObject({ text: 'Explore our properties.' });
    expect(env.session.state.pages).toEqual(before.pages);
    expect(env.session.state.collections.listings.entries).toEqual(before.collections.listings.entries);
    // One step undoes the whole turn: the index shows the ready-made cards again.
    expect(
      env.session
        .historyInfo()
        .entries.slice(groups)
        .map((e) => e.runId)
    ).toEqual([runId]);
    expect((await env.session.undoGroup(runId)).ok).toBe(true);
    expect(env.session.state.collections).toEqual(before.collections);
  });
});

describe('define_collection archivePreset (#2621)', () => {
  const made = async () => {
    const run = host(studio());
    expect((await tool(run.h, 'define_collection', { action: 'create', collectionId: 'posts' })).ok).toBe(true);
    return run;
  };

  it('chooses the index’s ready-made layout, says it in read_project, and goes back with null', async () => {
    const { h, now } = await made();
    const chosen = await tool(h, 'define_collection', {
      action: 'update',
      collectionId: 'posts',
      archivePreset: { layout: 'grid', columns: 4, show: { author: false } }
    });
    expect(chosen.content).toMatchObject({ ok: true, archivePreset: { layout: 'grid', columns: 4, show: { author: false } } });
    expect(now().collections.posts.settings.archivePreset).toEqual({ layout: 'grid', columns: 4, show: { author: false } });
    expect(collectionsSummary(now())).toMatchObject([{ id: 'posts', archivePreset: { layout: 'grid', columns: 4 } }]);
    expect((await tool(h, 'define_collection', { action: 'update', collectionId: 'posts', archivePreset: null })).ok).toBe(true);
    expect(now().collections.posts.settings.archivePreset).toBeUndefined();
  });

  it('never replaces a design of the index’s own, which only the author gives up', async () => {
    const { now } = await made();
    const designed = applyOperations(now(), [
      { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation
    ]).state;
    const run = host(designed);
    const refused = await tool(run.h, 'define_collection', { action: 'update', collectionId: 'posts', archivePreset: { layout: 'grid' } });
    expect(refused.content).toMatchObject({ ok: false, error: { message: expect.stringMatching(/only the author|Only the author/) } });
    expect(run.now().collections.posts.settings).toEqual(designed.collections.posts.settings);
  });

  it('is offered to a request that names only the index layout', async () => {
    const state = (await made()).now();
    for (const text of [
      'Set the index layout to Masonry',
      'Change the layout of the index to a grid',
      'Change the layout on the index to a grid',
      'Use Masonry on the index',
      'Make the index text only'
    ])
      expect(asksForCollection(text, state), text).toBe(true);
    for (const text of ['Change the layout of this section', 'Give the grid a higher z-index', 'Make these cards a grid'])
      expect(asksForCollection(text, state), text).toBe(false);
    // Nothing to lay out in a project with no collection.
    expect(asksForCollection('Use Masonry on the index', studio())).toBe(false);
  });
});
