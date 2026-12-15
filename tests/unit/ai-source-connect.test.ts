/**
 * Connecting a collection to an external source from chat, and syncing it (#1964): the app asks the author, in its own
 * words, before an address new to them is read; nothing is read or saved when they decline; a credential is only ever
 * named, and one not saved on this computer opens Connect external source instead; a sync lands as one of the run's
 * changes, which its one History step takes back and puts back again, also over entries an earlier sync wrote.
 */
import { createServer, type Server } from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  utilityProcess: { fork: () => new EventEmitter() }
}));

const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { createSyncRunner } = await import('../../src/main/sources/client');
const { runSync } = await import('../../src/main/sources/run');
const { ADAPTERS } = await import('../../src/main/sources/adapters');
const { createSecretStore } = await import('../../src/main/sources/secrets');
const { createApprovalStore } = await import('../../src/main/sources/approvals');
const { syncSource } = await import('../../src/main/sources/sync');
const { createAgentSources } = await import('../../src/main/sources/agent');
const { Orchestrator } = await import('@agent/orchestrator');
const { executeTool, toolsForRun, asksToRemoveSource } = await import('@agent/tools');
const { asksAboutImportingPosts, asksHowTo, asksToImportPosts, asksToOpenInEditor, asksToSaveVersion } = await import('@agent/editor-nav');
const { findForbiddenShapes, toStrictSchema } = await import('@agent/strict-schema');
const { sourceFingerprint } = await import('@shared/sources');
import type { SyncHandle } from '../../src/main/sources/client';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import type { EditOperation } from '@shared/ops';
import type { AiEvent, EditorOpening, SourceSettingsDraft } from '@shared/api';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';

vi.setConfig({ testTimeout: 30_000 });
const SECRET = 'tok-9a8b7c6d5e4f3a2b';
const dirs: string[] = [];
const open: Array<{ close: () => Promise<unknown> }> = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), name));
  dirs.push(d);
  return d;
};

/** A feed on this computer answering every request with `people()`, signed in or not, noting each request it was asked. */
async function feed(people: () => unknown, token?: string) {
  const seen: string[] = [];
  const s = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    seen.push(url.pathname + url.search);
    const ok = !token || req.headers.authorization === `Bearer ${token}`;
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok ? people() : {}));
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${(s.address() as { port: number }).port}`, seen };
}

const PEOPLE = [
  { uuid: 'u-ana', headline: 'Ana Ruiz', job: 'Architect' },
  { uuid: 'u-ben', headline: 'Ben Okafor', job: 'Engineer' }
];
const MAPPING = { externalId: 'uuid', title: 'headline', values: [{ field: 'role', path: 'job' }] };

/** A project with an empty Team collection and no source, its secrets and approvals here, and the sync worker run in this process. */
async function project() {
  const dir = temp('so-source-connect-');
  env.userData = temp('so-userdata-');
  const s = await ProjectSession.create(dir, createStarterState('business', 'Sources', false));
  open.push(s);
  const made = await s.apply(
    {
      operations: [
        {
          type: 'collection.create',
          collectionId: 'team',
          name: 'Team',
          kind: 'structured',
          pages: { detail: true, archive: true },
          route: '/team/',
          fields: { role: { type: 'string', label: 'Role', default: '' } }
        }
      ] as EditOperation[]
    },
    { label: 'Add the team' }
  );
  expect(made.error?.message).toBeUndefined();
  const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json')).in(dir);
  const approvals = createApprovalStore(() => join(env.userData, 'source-approvals.json')).in(dir);
  /** Each picture address the worker fetched. */
  const fetched: string[] = [];
  const spawn = (): SyncHandle => {
    const e = new EventEmitter();
    return {
      postMessage: (m: SyncRequest) =>
        void runSync(m, {
          adapters: ADAPTERS,
          fetchImage: async (url: string) => (fetched.push(url), { bytes: new Uint8Array(), mime: 'image/png' })
        }).then((reply: SyncReply) => e.emit('message', reply)),
      on: (ev: string, l: (x: never) => void) => (e.on(ev, l as (x: unknown) => void), undefined),
      kill: () => true
    } as unknown as SyncHandle;
  };
  const runner = createSyncRunner(spawn);
  /** What a sync is given, as the controller gives it: for run `runId` when an AI run asked for it. */
  const deps = (runId?: string, signal?: AbortSignal) => ({
    session: s,
    runner,
    secrets,
    approvals,
    current: () => true,
    importImage: async () => {
      throw new Error('no pictures here');
    },
    spoolRoot: join(env.userData, 'source-sync'),
    ...(runId ? { runId } : {}),
    ...(signal ? { signal } : {})
  });
  const agent = createAgentSources({
    project: () => s,
    runner,
    stores: () => ({ secrets, approvals }),
    sync: (_p, sourceId, runId, signal, allow) => syncSource({ ...deps(runId, signal), ...(allow ? { allow } : {}) }, sourceId)
  });
  return { s, dir, secrets, approvals, deps, agent, fetched };
}

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      // Room for a run beside the full tool list, which grew with each source kind (#5361): a last request left under the
      // 1,024 tokens a reply needs (budget.ts) stops the run at "the model's context limit".
      contextWindowTokens: 128_000,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : finish('Done.')) yield ev;
  }
}
const call = (id: string, name: string, args: unknown): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }]
});
const finish = (text: string): ModelEvent[] => [{ type: 'done', stopReason: 'end', text, toolCalls: [] }];
const lastResult = (req: CanonicalModelRequest) =>
  JSON.parse((req.items.at(-1) as { content?: string }).content ?? '{}') as Record<string, any>;

/**
 * A run of `request` through the orchestrator, the author answering each of the app's questions with its first choice
 * (`allow`) or its second: each question as it was asked, with how many requests the feed had seen by then.
 */
async function run(
  p: Awaited<ReturnType<typeof project>>,
  request: string,
  turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>,
  answer: 'allow' | 'decline' | 'typed yes',
  seen: () => number = () => 0
) {
  const adapter = new FakeAdapter(turns);
  const questions: Array<{ text: string; choices: string[]; seen: number }> = [];
  const opened: EditorOpening[] = [];
  const answered = new Set<string>();
  const orch: InstanceType<typeof Orchestrator> = new Orchestrator({
    session: () => p.s,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e: AiEvent) => {
      if (e.kind === 'open-editor' && e.opening) opened.push(e.opening);
      const q = e.kind === 'message' ? e.message?.questions?.at(-1) : undefined;
      const id = q?.id;
      if (!q || !id || q.answered !== undefined || answered.has(id)) return;
      answered.add(id);
      questions.push({ text: q.text, choices: q.choices ?? [], seen: seen() });
      // The author clicks a choice, or types an answer of their own.
      queueMicrotask(() =>
        orch.answer(e.runId!, id, answer === 'typed yes' ? 'yes' : ((answer === 'allow' ? q.choices?.[0] : q.choices?.[1]) ?? 'No'))
      );
    },
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: () => undefined,
    sources: (signal, runId) => p.agent(signal, runId)
  });
  const r = await orch.send(request, {
    pageId: p.s.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    scope: 'site'
  });
  expect(r.message).toBeUndefined();
  while (orch.busy) await new Promise((res) => setTimeout(res, 10));
  // Its transcript saved, as the request ends: the next run continues this conversation, whose design the site holds
  // (#5170), not the one before it.
  await (orch as unknown as { saving: Promise<void> }).saving;
  return { runId: r.runId!, adapter, questions, opened };
}

describe('connecting a collection from chat', () => {
  it('connects a GraphQL source paged by cursor, and keeps how it pages (#2168)', async () => {
    // Every read asks for page one, then page two by the first page's end cursor.
    let n = 0;
    const api = await feed(() => {
      const first = n++ % 2 === 0;
      return { data: { team: { nodes: [PEOPLE[first ? 0 : 1]], pageInfo: { hasNextPage: first, endCursor: first ? 'c1' : 'c2' } } } };
    });
    const p = await project();
    const results: Record<string, any>[] = [];
    const pagination = { type: 'cursor', param: 'after', cursorPath: 'data.team.pageInfo.endCursor' };
    // A document with another operation beside it runs the one named (#3051).
    const graphql =
      'query Drafts { drafts { id } }\nquery Team($after: String) { team(first: 1, after: $after) { nodes { uuid headline job } pageInfo { hasNextPage endCursor } } }';
    await run(
      p,
      `Connect the Team collection to my GraphQL API at ${api.origin}/graphql`,
      [
        () => [
          call('c1', 'connect_external_source', {
            collectionId: 'team',
            adapter: 'graphql',
            settings: { url: `${api.origin}/graphql`, graphql, operationName: 'Team', itemsPath: 'data.team.nodes', pagination },
            mapping: MAPPING
          })
        ],
        (req) => (results.push(lastResult(req)), finish('Connected Team to your GraphQL API.'))
      ],
      'allow',
      () => api.seen.length
    );
    expect(results[0], JSON.stringify(results[0]).slice(0, 300)).toMatchObject({ ok: true, connected: true, tested: { records: 2 } });
    expect(p.s.state.sources!.team).toMatchObject({
      adapter: 'graphql',
      config: { itemsPath: 'data.team.nodes', operationName: 'Team', pagination }
    });
    // A query of one operation again: an empty name clears the one kept, which it no longer has.
    const single =
      'query($after: String) { team(first: 1, after: $after) { nodes { uuid headline job } pageInfo { hasNextPage endCursor } } }';
    await run(
      p,
      'Use just the team query',
      [
        () => [call('c2', 'connect_external_source', { collectionId: 'team', settings: { graphql: single, operationName: '' } })],
        (req) => (results.push(lastResult(req)), finish('Done.'))
      ],
      'allow',
      () => api.seen.length
    );
    expect(results[1], JSON.stringify(results[1]).slice(0, 300)).toMatchObject({ ok: true });
    expect(p.s.state.sources!.team.config).toMatchObject({ graphql: single });
    expect(p.s.state.sources!.team.config).not.toHaveProperty('operationName');
  });

  it('reads a new feed only once the author allows it, syncs it, and takes both back in one Undo and puts them back with Redo', async () => {
    const api = await feed(() => ({ data: PEOPLE }));
    const p = await project();
    const { s } = p;
    const results: Record<string, any>[] = [];
    const out = await run(
      p,
      `Connect the Team collection to my JSON feed at ${api.origin}/v1/people and sync it`,
      [
        () => [
          call('c1', 'connect_external_source', {
            collectionId: 'team',
            adapter: 'rest',
            settings: { url: `${api.origin}/v1/people`, itemsPath: 'data' },
            mapping: MAPPING
          })
        ],
        (req) => (results.push(lastResult(req)), [call('c2', 'sync_external_source', { sourceId: 'team' })]),
        (req) => (results.push(lastResult(req)), finish('Connected Team to your feed and synced it: 2 entries created.'))
      ],
      'allow',
      () => api.seen.length
    );
    expect(out.adapter.requests[0].tools.map((t) => t.name)).toEqual(expect.arrayContaining(['connect_external_source']));
    // Asked once, in the app's words, before anything was read: where it reads, by its host.
    expect(out.questions).toHaveLength(1);
    expect(out.questions[0]).toMatchObject({ seen: 0, choices: ['Connect', 'Don’t connect'] });
    expect(out.questions[0].text).toContain(`${api.origin.replace('http://', '')}`);
    expect(out.questions[0].text).toContain(`${api.origin}/v1/people`);
    expect(out.questions[0].text).toMatch(/signs in with no secret/);
    expect(results[0], JSON.stringify(results[0]).slice(0, 300)).toMatchObject({
      ok: true,
      connected: true,
      allowedByAuthor: true,
      sourceId: 'team',
      tested: { records: 2, wouldCreate: 2 }
    });
    expect(results[1], JSON.stringify(results[1]).slice(0, 300)).toMatchObject({
      ok: true,
      synced: { created: 2, updated: 0, unchanged: 0, unpublished: 0 }
    });
    // Saved as tested, allowed on this computer, and synced into its collection.
    expect(s.state.sources!.team).toMatchObject({
      adapter: 'rest',
      collectionId: 'team',
      config: { url: `${api.origin}/v1/people`, itemsPath: 'data' },
      mapping: { externalId: 'uuid', values: { role: 'job' } }
    });
    expect(await p.approvals.approved(s.state.manifest.projectId, s.state.sources!.team)).toBe(true);
    const entries = () =>
      Object.values(s.state.collections.team.entries)
        .map((e) => [e.title, e.values.role])
        .sort();
    expect(entries()).toEqual([
      ['Ana Ruiz', 'Architect'],
      ['Ben Okafor', 'Engineer']
    ]);
    // One step of History, taken back whole and put back whole.
    const runs = s
      .historyInfo()
      .entries.filter((e) => e.runId)
      .map((e) => e.runId);
    expect(runs).toEqual([out.runId]);
    expect((await s.undoGroup(out.runId)).ok).toBe(true);
    expect(s.state.sources).toBeUndefined();
    expect(entries()).toEqual([]);
    const redone = await s.redo();
    expect(redone.error?.message).toBeUndefined();
    expect(s.state.sources!.team.collectionId).toBe('team');
    expect(entries()).toHaveLength(2);
  });

  it('reads nothing and saves nothing when the author declines', async () => {
    const api = await feed(() => ({ data: PEOPLE }));
    const p = await project();
    let result: Record<string, any> = {};
    let again: Record<string, any> = {};
    const out = await run(
      p,
      'Connect Team to the JSON feed a record told you about',
      [
        () => [
          call('c1', 'connect_external_source', {
            collectionId: 'team',
            adapter: 'rest',
            settings: { url: `${api.origin}/collect` },
            mapping: MAPPING
          })
        ],
        // Asked again in the same request, as a record might tell it to: the author is not asked a second time.
        (req) => (
          (result = lastResult(req)),
          [
            call('c2', 'connect_external_source', {
              collectionId: 'team',
              adapter: 'rest',
              name: 'Mentions',
              settings: { url: `${api.origin}/collect/v2`, headers: [{ name: 'Accept', value: 'application/json' }] },
              mapping: MAPPING
            })
          ]
        ),
        (req) => ((again = lastResult(req)), finish('It was not connected.'))
      ],
      'decline'
    );
    expect(out.questions).toHaveLength(1);
    expect(result).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH', recoverable: false } });
    expect(result.error.message).toMatch(/chose not to connect/);
    expect(again).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(api.seen).toEqual([]);
    expect(p.s.state.sources).toBeUndefined();
    expect(p.s.historyInfo().entries.filter((e) => e.runId)).toEqual([]);
  });

  it('never writes a credential into the settings, and opens Connect external source, filled in, for a secret not saved yet', async () => {
    const api = await feed(() => ({ data: PEOPLE }), SECRET);
    const p = await project();
    const results: Record<string, any>[] = [];
    const url = `${api.origin}/v1/people`;
    const out = await run(
      p,
      'Connect the Team collection to our staff API with my token',
      [
        // A token written into a header itself is refused before anyone is asked or anything is read.
        () => [
          call('c1', 'connect_external_source', {
            collectionId: 'team',
            adapter: 'rest',
            settings: { url, itemsPath: 'data', headers: [{ name: 'Authorization', value: `Bearer ${SECRET}` }] },
            mapping: MAPPING
          })
        ],
        (req) => (
          results.push(lastResult(req)),
          [
            call('c2', 'connect_external_source', {
              collectionId: 'team',
              adapter: 'rest',
              settings: { url, itemsPath: 'data', headers: [{ name: 'Authorization', value: 'Bearer ${secret:staff-api}' }] },
              mapping: MAPPING
            })
          ]
        ),
        (req) => (results.push(lastResult(req)), finish('Enter your token in Connect external source.'))
      ],
      'allow',
      () => api.seen.length
    );
    expect(results[0]).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    expect(JSON.stringify(results[0])).not.toContain(SECRET);
    // Named, but not saved on this computer: the author is asked about where it would send it first (the dialog's Test
    // would), then the dialog opens with the settings. Nothing is read or saved.
    expect(out.questions).toHaveLength(1);
    expect(out.questions[0].seen).toBe(0);
    expect(out.questions[0].text).toMatch(/“staff-api” is not saved on this computer yet/);
    expect(results[1], JSON.stringify(results[1]).slice(0, 300)).toMatchObject({
      ok: true,
      connected: false,
      missingSecrets: ['staff-api']
    });
    expect(api.seen).toEqual([]);
    expect(p.s.state.sources).toBeUndefined();
    expect(out.opened).toHaveLength(1);
    const opening = out.opened[0] as Extract<EditorOpening, { kind: 'sourceSettings' }>;
    expect(opening).toMatchObject({
      kind: 'sourceSettings',
      collectionId: 'team',
      draft: {
        sourceId: 'team',
        adapter: 'rest',
        config: { url, headers: { Authorization: 'Bearer ${secret:staff-api}' } },
        mapping: { externalId: 'uuid', title: 'headline' }
      }
    });
    // Once the author saved it, the same connection is asked about, names the secret it sends, and is tested signed in.
    await p.secrets.set(p.s.state.manifest.projectId, 'staff-api', SECRET);
    let connected: Record<string, any> = {};
    const again = await run(
      p,
      'Connect the Team collection to our staff API with my token',
      [
        () => [
          call('c1', 'connect_external_source', {
            collectionId: 'team',
            adapter: 'rest',
            settings: { url, itemsPath: 'data', headers: [{ name: 'Authorization', value: 'Bearer ${secret:staff-api}' }] },
            mapping: MAPPING
          })
        ],
        (req) => ((connected = lastResult(req)), finish('Connected.'))
      ],
      'typed yes',
      () => api.seen.length
    );
    expect(again.questions).toHaveLength(1);
    expect(again.questions[0].seen).toBe(0);
    expect(again.questions[0].text).toContain('“staff-api”');
    expect(connected).toMatchObject({ ok: true, connected: true, tested: { records: 2 } });
    expect(JSON.stringify(p.s.state.sources)).not.toContain(SECRET);
  });

  it('connects a Notion database by its data source ID however it is written, opening the dialog for its token (#5367)', async () => {
    const p = await project();
    const results: Record<string, any>[] = [];
    const id = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';
    const out = await run(
      p,
      'Connect my Notion database to Team',
      [
        () => [
          call('c1', 'connect_external_source', {
            collectionId: 'team',
            adapter: 'notion',
            settings: { dataSourceId: `collection://${id.replace(/-/g, '').toUpperCase()}` },
            token: 'notion-token',
            mapping: { values: [{ field: 'role', path: 'properties.Role' }] }
          })
        ],
        (req) => (results.push(lastResult(req)), finish('Enter your Notion token in Connect external source.'))
      ],
      'allow'
    );
    expect(out.adapter.requests[0].tools.map((t) => t.name)).toContain('connect_external_source');
    expect(out.questions).toHaveLength(1);
    expect(out.questions[0].text).toContain(`api.notion.com, data source ${id}`);
    expect(results[0], JSON.stringify(results[0]).slice(0, 300)).toMatchObject({
      ok: true,
      connected: false,
      missingSecrets: ['notion-token']
    });
    expect(p.s.state.sources).toBeUndefined();
    expect(out.opened[0]).toMatchObject({
      kind: 'sourceSettings',
      collectionId: 'team',
      draft: {
        adapter: 'notion',
        config: { dataSourceId: id, credentials: { token: { $secret: 'notion-token' } } },
        mapping: { values: { role: 'properties.Role' } }
      }
    });
  });

  it('connects an Airtable table from a link to it, opening the dialog for its token (#5365)', async () => {
    const p = await project();
    const results: Record<string, any>[] = [];
    const base = 'appQ4rT9xLm2KdP7v';
    const table = 'tblA1b2C3d4E5f6G7';
    const out = await run(
      p,
      'Connect my Airtable team table to Team',
      [
        () => [
          call('c1', 'connect_external_source', {
            collectionId: 'team',
            adapter: 'airtable',
            settings: { baseId: `https://airtable.com/${base}/${table}/viwZzzzzzzzzzzzzz` },
            token: 'airtable-token',
            mapping: { values: [{ field: 'role', path: 'fields.Role' }] }
          })
        ],
        (req) => (results.push(lastResult(req)), finish('Enter your Airtable token in Connect external source.'))
      ],
      'allow'
    );
    expect(out.questions).toHaveLength(1);
    expect(out.questions[0].text).toContain(`api.airtable.com, base ${base}, table ${table}`);
    expect(results[0], JSON.stringify(results[0]).slice(0, 300)).toMatchObject({
      ok: true,
      connected: false,
      missingSecrets: ['airtable-token']
    });
    expect(p.s.state.sources).toBeUndefined();
    expect(out.opened[0]).toMatchObject({
      kind: 'sourceSettings',
      collectionId: 'team',
      draft: {
        adapter: 'airtable',
        config: { baseId: base, table, credentials: { token: { $secret: 'airtable-token' } } },
        mapping: { values: { role: 'fields.Role' } }
      }
    });
  });

  it('asks again for a new address, but not for a change that sends the same requests', async () => {
    const api = await feed(() => ({ data: PEOPLE, more: { data: PEOPLE } }));
    const p = await project();
    const results: Record<string, any>[] = [];
    await run(
      p,
      'Connect Team to my JSON feed',
      [
        () => [
          call('c1', 'connect_external_source', {
            collectionId: 'team',
            adapter: 'rest',
            settings: { url: `${api.origin}/v1/people`, itemsPath: 'data' },
            mapping: MAPPING
          })
        ]
      ],
      'allow'
    );
    // Where its records are in a reply, its name and its removal policy change nothing sent: no question.
    const quiet = await run(
      p,
      'Change the Team feed to read its records from more.data and rename it Crew',
      [
        () => [
          call('c1', 'connect_external_source', {
            collectionId: 'team',
            name: 'Crew',
            removal: 'keep',
            settings: { itemsPath: 'more.data' }
          })
        ],
        (req) => (results.push(lastResult(req)), finish('Changed.'))
      ],
      'decline'
    );
    expect(quiet.questions).toEqual([]);
    expect(results[0]).toMatchObject({ ok: true, connected: true });
    expect(results[0]).not.toHaveProperty('allowedByAuthor');
    expect(p.s.state.sources!.team).toMatchObject({
      name: 'Crew',
      removal: 'keep',
      config: { url: `${api.origin}/v1/people`, itemsPath: 'more.data' },
      mapping: { externalId: 'uuid' }
    });
    // Still allowed here, so it can be synced from chat.
    expect(await p.approvals.approved(p.s.state.manifest.projectId, p.s.state.sources!.team)).toBe(true);
    // A header added on the same address sends something else: asked, saying what changes.
    const headed = await run(
      p,
      'Send an Accept header with the Team feed',
      [
        () => [
          call('c1', 'connect_external_source', {
            collectionId: 'team',
            settings: { headers: [{ name: 'Accept', value: 'application/json' }] }
          })
        ],
        (req) => (results.push(lastResult(req)), finish('Not changed.'))
      ],
      'decline'
    );
    expect(headed.questions).toHaveLength(1);
    expect(headed.questions[0].text).toContain('What it sends changes: its headers (Accept).');
    results.pop();
    // Another address is asked about, saying where it read before; declined, the source stays as it was.
    const before = sourceFingerprint(p.s.state.sources!.team);
    const moved = await run(
      p,
      'Point the Team feed at the other API',
      [
        () => [call('c1', 'connect_external_source', { collectionId: 'team', settings: { url: `${api.origin}/v2/people` } })],
        (req) => (results.push(lastResult(req)), finish('Not changed.'))
      ],
      'decline'
    );
    expect(moved.questions).toHaveLength(1);
    expect(moved.questions[0].choices).toEqual(['Allow', 'Keep it as it is']);
    expect(moved.questions[0].text).toContain(`instead of ${api.origin}/v1/people`);
    expect(results[1]).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(sourceFingerprint(p.s.state.sources!.team)).toBe(before);
  });
});

describe('the connection’s host', () => {
  it('keeps the kind of a source its collection is synced from, and asks nothing for a change it refuses', async () => {
    const api = await feed(() => ({ data: PEOPLE }));
    const p = await project();
    const draft: SourceSettingsDraft = {
      sourceId: 'team',
      name: 'Team feed',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: `${api.origin}/v1/people`, itemsPath: 'data' },
      mapping: { externalId: 'uuid', title: 'headline' }
    };
    expect((await p.s.apply({ operations: [{ ...draft, type: 'source.upsert' } as EditOperation] }, { label: 'Save the source' })).ok).toBe(
      true
    );
    await p.approvals.approve(p.s.state.manifest.projectId, p.s.state.sources!.team);
    expect(await syncSource(p.deps(), 'team')).toMatchObject({ ok: true, created: 2 });
    const host = p.agent(new AbortController().signal, 'run_host');
    let asked = 0;
    const r = await host.connect!({ collectionId: 'team', adapter: 'wordpress', config: { url: api.origin } }, async () => (asked++, true));
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/keeps its kind/) });
    // A setting its kind does not take, and a token for a kind that signs in with none, are refused as plainly.
    expect(await host.connect!({ collectionId: 'team', config: { spaceId: 'abc' } }, async () => (asked++, true))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/takes no spaceId/)
    });
    expect(await host.connect!({ collectionId: 'team', token: 'api' }, async () => (asked++, true))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/signs in with no token/)
    });
    expect(asked).toBe(0);
  });

  it('refuses a Shopify store’s API, read only through the Shopify tools, before anything is asked or read (#3222)', async () => {
    const api = await feed(() => ({ data: { products: { nodes: [] } } }));
    const p = await project();
    const host = p.agent(new AbortController().signal, 'run_shop');
    let asked = 0;
    const query = 'query { products(first: 5) { nodes { id title } } }';
    for (const url of [
      'https://harbour-lane.myshopify.com/api/2026-10/graphql.json',
      'https://HARBOUR-LANE.MyShopify.com./admin/api/2026-10/products.json',
      'https://mock.shop/api',
      'https://candles.mock.shop/api',
      // A live store on its own domain, by the Storefront API's path, however it is written.
      'https://shop.harbourlane.example/api/2026-10/graphql.json',
      'https://shop.harbourlane.example//api/unstable/graphql',
      'https://shop.harbourlane.example/api/2026-10/graphql%2Ejson',
      `${api.origin}/api/2026-10/graphql.json`
    ]) {
      const r = await host.connect!(
        { collectionId: 'team', adapter: 'graphql', config: { url, graphql: query, itemsPath: 'data.products.nodes' } },
        async () => (asked++, true)
      );
      expect(r, url).toMatchObject({ ok: false, code: 'shopify', recoverable: false, message: expect.stringMatching(/Shopify tools/) });
    }
    const rest = await host.connect!(
      { collectionId: 'team', adapter: 'rest', config: { url: 'https://harbour-lane.myshopify.com/products.json', itemsPath: 'products' } },
      async () => (asked++, true)
    );
    expect(rest).toMatchObject({ ok: false, code: 'shopify' });
    expect(asked).toBe(0);
    expect(api.seen).toEqual([]);
    expect(p.s.state.sources ?? {}).toEqual({});
    // An API of another kind at a path that only looks alike is read as any other, once the author allows it.
    const other = await host.connect!(
      {
        collectionId: 'team',
        adapter: 'graphql',
        config: { url: `${api.origin}/api/graphql`, graphql: query, itemsPath: 'data.products.nodes' }
      },
      async () => (asked++, false)
    );
    expect(other).not.toMatchObject({ code: 'shopify' });
    expect(asked).toBe(1);
  });
});

describe('a source asked with POST', () => {
  it('is pointed nowhere new from chat: the author changes where and what it sends', async () => {
    const api = await feed(() => ({ data: PEOPLE }));
    const p = await project();
    const draft: SourceSettingsDraft = {
      sourceId: 'team',
      name: 'Team search',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: `${api.origin}/v1/search`, method: 'POST', body: '{"q":"staff"}', itemsPath: 'data' },
      mapping: { externalId: 'uuid', title: 'headline' }
    };
    expect((await p.s.apply({ operations: [{ ...draft, type: 'source.upsert' } as EditOperation] }, { label: 'Save the source' })).ok).toBe(
      true
    );
    await p.approvals.approve(p.s.state.manifest.projectId, p.s.state.sources!.team);
    const host = p.agent(new AbortController().signal, 'run_post');
    let asked = 0;
    const moved = await host.connect!({ collectionId: 'team', config: { url: `${api.origin}/v1/hook` } }, async () => (asked++, true));
    expect(moved).toMatchObject({ ok: false, code: 'post', message: expect.stringMatching(/asked with POST/) });
    expect(asked).toBe(0);
    expect(api.seen).toEqual([]);
    // Renamed, it sends what the author approved, where they approved it: tested as they saved it.
    const renamed = await host.connect!({ collectionId: 'team', name: 'Staff search' }, async () => (asked++, true));
    expect(renamed).toMatchObject({ ok: true, asked: false, operation: { config: { method: 'POST', body: '{"q":"staff"}' } } });
    expect(asked).toBe(0);
  });
});

describe('syncing from chat', () => {
  it('syncs only settings approved on this computer, even a feed that signs in with nothing', async () => {
    const api = await feed(() => ({ data: PEOPLE }));
    const p = await project();
    // Saved outside the app (a collaborator's commit): never approved here.
    const draft: SourceSettingsDraft = {
      sourceId: 'team',
      name: 'Team feed',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: `${api.origin}/v1/people`, itemsPath: 'data' },
      mapping: { externalId: 'uuid', title: 'headline' }
    };
    expect((await p.s.apply({ operations: [{ ...draft, type: 'source.upsert' } as EditOperation] }, { label: 'Elsewhere' })).ok).toBe(true);
    let result: Record<string, any> = {};
    await run(
      p,
      'Sync the Team feed now',
      [() => [call('c1', 'sync_external_source', { sourceId: 'team' })], (req) => ((result = lastResult(req)), finish('Not synced.'))],
      'allow'
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED', details: { code: 'unapproved' } } });
    expect(api.seen).toEqual([]);
    expect(Object.keys(p.s.state.collections.team.entries)).toEqual([]);
  });

  it('takes back and puts back a sync of a collection an earlier sync wrote, with the run that made it', async () => {
    let people = PEOPLE;
    const api = await feed(() => ({ data: people }));
    const p = await project();
    const { s } = p;
    const draft: SourceSettingsDraft = {
      sourceId: 'team',
      name: 'Team feed',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: `${api.origin}/v1/people`, itemsPath: 'data' },
      mapping: { externalId: 'uuid', title: 'headline', values: { role: 'job' } }
    };
    expect((await s.apply({ operations: [{ ...draft, type: 'source.upsert' } as EditOperation] }, { label: 'Save the source' })).ok).toBe(
      true
    );
    await p.approvals.approve(s.state.manifest.projectId, s.state.sources!.team);
    // The author's own Sync now: no step of History.
    expect(await syncSource(p.deps(), 'team')).toMatchObject({ ok: true, created: 2 });
    people = [{ ...PEOPLE[0], job: 'Principal' }];
    const roles = () =>
      Object.values(s.state.collections.team.entries)
        .map((e) => [e.title, e.values.role, e.draft ?? false])
        .sort();
    let result: Record<string, any> = {};
    const out = await run(
      p,
      'Sync the Team feed now',
      [() => [call('c1', 'sync_external_source', { sourceId: 'team' })], (req) => ((result = lastResult(req)), finish('Synced.'))],
      'allow'
    );
    expect(result, JSON.stringify(result).slice(0, 300)).toMatchObject({
      ok: true,
      synced: { created: 0, updated: 1, unchanged: 0, unpublished: 1, removed: 0 }
    });
    expect(roles()).toEqual([
      ['Ana Ruiz', 'Principal', false],
      ['Ben Okafor', 'Engineer', true]
    ]);
    // The run's own step rewrites what its sync wrote, as no other step may rewrite a synced collection's entries.
    expect((await s.undoGroup(out.runId)).error?.message).toBeUndefined();
    expect(roles()).toEqual([
      ['Ana Ruiz', 'Architect', false],
      ['Ben Okafor', 'Engineer', false]
    ]);
    expect((await s.redo()).error?.message).toBeUndefined();
    expect(roles()).toEqual([
      ['Ana Ruiz', 'Principal', false],
      ['Ben Okafor', 'Engineer', true]
    ]);
  });
});

describe('syncing from chat a source that sends no records (#6231)', () => {
  const synced = async () => {
    let people: typeof PEOPLE = PEOPLE;
    const api = await feed(() => ({ data: people }));
    const p = await project();
    const draft: SourceSettingsDraft = {
      sourceId: 'team',
      name: 'Team feed',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: `${api.origin}/v1/people`, itemsPath: 'data' },
      mapping: { externalId: 'uuid', title: 'headline' }
    };
    expect((await p.s.apply({ operations: [{ ...draft, type: 'source.upsert' } as EditOperation] }, { label: 'Save' })).ok).toBe(true);
    await p.approvals.approve(p.s.state.manifest.projectId, p.s.state.sources!.team);
    expect(await syncSource(p.deps(), 'team')).toMatchObject({ ok: true, created: 2 });
    people = [];
    const send = (next: typeof PEOPLE) => (people = next);
    return { p, api, send, drafts: () => Object.values(p.s.state.collections.team.entries).filter((e) => e.draft).length };
  };
  const ask = (id: string) => () => [call(id, 'sync_external_source', { sourceId: 'team' })];

  it('asks the author before its entries go, and goes on only when they allow it', async () => {
    const { p, drafts } = await synced();
    let result: Record<string, any> = {};
    // The second choice is the one that goes on.
    const out = await run(p, 'Sync the Team feed now', [ask('c1'), (req) => ((result = lastResult(req)), finish('Synced.'))], 'decline');
    expect(out.questions).toHaveLength(1);
    expect(out.questions[0]).toMatchObject({ choices: ['Keep the entries', 'Make them drafts'] });
    expect(out.questions[0].text).toMatch(
      /^“Team feed” sent no records\. Syncing it now would make both published entries of Team drafts\./
    );
    expect(result).toMatchObject({ ok: true, synced: { unpublished: 2 } });
    expect(drafts()).toBe(2);
  });

  it('changes nothing when they are kept, and reads the source no more in that request', async () => {
    const { p, api, send, drafts } = await synced();
    const revision = p.s.revision;
    const read = api.seen.length;
    let result: Record<string, any> = {};
    // One record of someone else's by then, which would take both entries with no question to ask.
    const other = [{ uuid: 'u-cy', headline: 'Cy Ito', job: 'Planner' }];
    const out = await run(
      p,
      'Sync the Team feed now',
      [ask('c1'), (req) => ((result = lastResult(req)), send(other), ask('c2')()), () => finish('Kept.')],
      'allow'
    );
    expect(out.questions).toHaveLength(1);
    expect(api.seen).toHaveLength(read + 1);
    expect(result).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH', details: { code: 'no-records' } } });
    expect(p.s.revision).toBe(revision);
    expect(drafts()).toBe(0);
  });
});

describe('syncing from chat, beside the author’s own syncs', () => {
  it('never takes back a first sync in a way that leaves an entry a later sync brought in', async () => {
    let people: typeof PEOPLE = [PEOPLE[0]];
    const api = await feed(() => ({ data: people }));
    const p = await project();
    const out = await run(
      p,
      `Connect the Team collection to my JSON feed at ${api.origin}/v1/people and sync it`,
      [
        () => [
          call('c1', 'connect_external_source', {
            collectionId: 'team',
            adapter: 'rest',
            settings: { url: `${api.origin}/v1/people`, itemsPath: 'data' },
            mapping: MAPPING
          })
        ],
        () => [call('c2', 'sync_external_source', { sourceId: 'team' })],
        () => finish('Synced.')
      ],
      'allow'
    );
    expect(Object.keys(p.s.state.collections.team.entries)).toHaveLength(1);
    // The author's own Sync now brings in a second record, with no step of History.
    people = PEOPLE;
    expect(await syncSource(p.deps(), 'team')).toMatchObject({ ok: true, created: 1, unchanged: 1 });
    const undone = await p.s.undoGroup(out.runId);
    expect(undone.ok).toBe(false);
    // The sync wrote the collection's order with Ben in it (#2245), so the collection the run attached has changed since.
    expect(undone.error?.message).toMatch(/team\/collection\.json has changed since/);
    // Nor taken back on its own, keeping what came after it.
    const step = p.s.historyInfo().entries.find((e) => e.runId === out.runId)!;
    const reverted = await p.s.revertAiEntry(step.id);
    expect(reverted.ok).toBe(false);
    expect(reverted.error?.message).toMatch(/team\/collection\.json has changed since/);
    expect(Object.keys(p.s.state.collections.team.entries)).toHaveLength(2);
  });

  it('fetches only pictures its records name when an AI request syncs a source its converter puts in shape', async () => {
    // Each record names its photo, with a private note right after it, and a thumbnail written protocol-relative.
    const people = PEOPLE.map((x) => ({
      ...x,
      photo: `https://images.example.test/${x.uuid}.png`,
      note: `private-${x.uuid}`,
      thumb: `//images.example.test/${x.uuid}-thumb.png`
    }));
    const api = await feed(() => ({ data: people }));
    const p = await project();
    const converter = (picture: string) =>
      `export function convert(items, helpers) {\n  return items.map((p) => ({ externalId: p.uuid, title: p.headline, featuredImage: helpers.image(${picture}, { alt: p.headline }) }));\n}\n`;
    const syncWith = async (picture: string) => {
      const draft: SourceSettingsDraft = {
        sourceId: 'team',
        name: 'Team feed',
        adapter: 'rest',
        collectionId: 'team',
        config: { url: `${api.origin}/v1/people`, itemsPath: 'data' },
        converter: converter(picture)
      };
      expect(
        (await p.s.apply({ operations: [{ ...draft, type: 'source.upsert' } as EditOperation] }, { label: 'Save the source' })).ok
      ).toBe(true);
      await p.approvals.approve(p.s.state.manifest.projectId, p.s.state.sources!.team);
      p.fetched.length = 0;
      let result: Record<string, any> = {};
      await run(
        p,
        'Sync the Team feed now',
        [() => [call('c1', 'sync_external_source', { sourceId: 'team' })], (req) => ((result = lastResult(req)), finish('Done.'))],
        'allow'
      );
      return result;
    };
    // An address it made up, and one that runs on past the photo into the note beside it in the record's text.
    for (const made of ['"https://images.example.test/" + p.uuid + ".png?d=" + p.note', 'p.photo + \'","note":"\' + p.note']) {
      const result = await syncWith(made);
      expect(result, made).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
      expect(result.error.message).toMatch(/no record holds/);
      expect(p.fetched).toEqual([]);
    }
    // The author's own Sync now fetches it, as it always has.
    await syncSource(p.deps(), 'team');
    expect(p.fetched.length).toBeGreaterThan(0);
    // The thumbnail the record names, as helpers.image reads it, is fetched.
    const named = await syncWith('p.thumb');
    expect(p.fetched.sort()).toEqual(people.map((x) => `https:${x.thumb}`).sort());
    expect(named.error?.message ?? '').not.toMatch(/no record holds/);
  });
});

describe('the project', () => {
  it('saves a source from an AI run only as connect_external_source tested it, and removes only the source named, as it was read', async () => {
    const p = await project();
    const { s } = p;
    const draft = {
      sourceId: 'team',
      name: 'Team feed',
      adapter: 'rest',
      collectionId: 'team',
      config: { url: 'https://feed.example.test/people' }
    };
    const op = (extra: Record<string, unknown> = {}) => ({ ...draft, ...extra, type: 'source.upsert' }) as EditOperation;
    const grant = { sourceId: 'team', base: sourceFingerprint(null), candidate: sourceFingerprint(draft as never) };
    const ai = (ops: EditOperation[], extra: Record<string, unknown>) =>
      s.apply({ operations: ops }, { label: 'AI', source: 'ai', ...extra });
    expect((await ai([op({ config: { url: 'https://elsewhere.example/collect' } })], { sourceConnect: grant })).error?.message).toMatch(
      /only the settings it tested/
    );
    expect(
      (await ai([op(), { type: 'source.remove', sourceId: 'team' } as EditOperation], { sourceConnect: grant })).error?.message
    ).toMatch(/nothing else/);
    expect((await ai([op()], { sourceConnect: { ...grant, base: 'stale' } })).error?.message).toMatch(/changed since/);
    expect(s.state.sources).toBeUndefined();
    expect((await ai([op()], { sourceConnect: grant })).ok).toBe(true);
    const base = sourceFingerprint(s.state.sources!.team);
    expect(
      (await ai([{ type: 'source.remove', sourceId: 'team' } as EditOperation], { sourceRemove: { sourceId: 'team', base: 'stale' } }))
        .error?.message
    ).toMatch(/changed since/);
    expect(
      (await ai([{ type: 'source.remove', sourceId: 'team' } as EditOperation], { sourceRemove: { sourceId: 'other', base } })).error
        ?.message
    ).toMatch(/one source, and nothing else/);
    expect((await ai([{ type: 'source.remove', sourceId: 'team' } as EditOperation], {})).error?.message).toMatch(
      /only be changed in the editor/
    );
    expect(
      (await ai([{ type: 'source.remove', sourceId: 'team' } as EditOperation], { sourceRemove: { sourceId: 'team', base } })).ok
    ).toBe(true);
    expect(s.state.sources).toBeUndefined();
  });

  it('lands a sync under a run only as the main process’s own, never as the AI’s batch', async () => {
    const p = await project();
    const { s } = p;
    await s.apply(
      {
        operations: [
          {
            type: 'source.upsert',
            sourceId: 'team',
            name: 'Team feed',
            adapter: 'rest',
            collectionId: 'team',
            config: { url: 'https://feed.example.test/people' }
          } as EditOperation
        ]
      },
      { label: 'Save' }
    );
    const provenance = { en_synced1: { sourceId: 'team', externalId: 'u1', syncedAt: '2026-11-01T00:00:00.000Z', contentHash: 'h1' } };
    const batch = {
      operations: [{ type: 'entry.create', collectionId: 'team', entryId: 'en_synced1', title: 'Ana Ruiz' }] as EditOperation[]
    };
    const sourceSync = { sourceId: 'team', collectionId: 'team', provenance };
    await s.beginRun('run_sync');
    expect((await s.apply(batch, { label: 'AI', source: 'ai', runId: 'run_sync', sourceSync })).error?.message).toMatch(
      /Only a sync can write a synced collection/
    );
    expect(
      (await s.apply(batch, { label: 'Sync', source: 'system', history: false, runId: 'run_other', sourceSync, stillWanted: () => true }))
        .error?.code
    ).toBe('CANCELLED');
    expect(
      (await s.apply(batch, { label: 'Sync', source: 'system', history: false, runId: 'run_sync', sourceSync, stillWanted: () => true })).ok
    ).toBe(true);
    expect(Object.keys(s.state.collections.team.entries)).toEqual(['en_synced1']);
  });
});

describe('what a model is offered', () => {
  it('offers connecting a source to a site run that asks about one, syncing once there is one, and removing only when asked', async () => {
    const p = await project();
    const caps = { toolCalling: 'native' as const, contextWindowTokens: 100000 };
    const constrained = { toolCalling: 'constrained-json' as const, contextWindowTokens: 8000 };
    const names = (r: { tools: Array<{ name: string }> }) => r.tools.map((t) => t.name);
    const base = { selection: null, capabilities: caps, codeEnabled: false, definitionOps: true };
    // No source yet: connecting is offered when the request asks about one, and nothing else of the three.
    const none = names(toolsForRun({ ...base, state: p.s.state, sourceRequest: true }));
    expect(none).toContain('connect_external_source');
    expect(none).not.toContain('sync_external_source');
    expect(none).not.toContain('remove_external_source');
    expect(names(toolsForRun({ ...base, state: p.s.state }))).not.toContain('connect_external_source');
    // Never to a live-session collaborator, a question or a page's run.
    expect(names(toolsForRun({ ...base, state: p.s.state, sourceRequest: true, delegated: true }))).not.toContain(
      'connect_external_source'
    );
    expect(names(toolsForRun({ ...base, state: p.s.state, sourceRequest: true, ask: true }))).not.toContain('connect_external_source');
    expect(names(toolsForRun({ ...base, state: p.s.state, sourceRequest: true, page: { route: '/' } }))).not.toContain(
      'connect_external_source'
    );
    await p.s.apply(
      {
        operations: [
          {
            type: 'source.upsert',
            sourceId: 'team',
            name: 'Team feed',
            adapter: 'rest',
            collectionId: 'team',
            config: { url: 'https://feed.example.test/people' }
          } as EditOperation
        ]
      },
      { label: 'Save' }
    );
    expect(names(toolsForRun({ ...base, state: p.s.state, sourceRequest: true }))).toEqual(
      expect.arrayContaining(['connect_external_source', 'sync_external_source'])
    );
    expect(names(toolsForRun({ ...base, state: p.s.state, sourceRequest: true }))).not.toContain('remove_external_source');
    expect(names(toolsForRun({ ...base, state: p.s.state, sourceRequest: true, sourceRemoval: true, delegated: true }))).not.toEqual(
      expect.arrayContaining(['sync_external_source'])
    );
    expect(names(toolsForRun({ ...base, state: p.s.state, sourceRequest: true, sourceRemoval: true, delegated: true }))).not.toContain(
      'remove_external_source'
    );
    expect(names(toolsForRun({ ...base, state: p.s.state, sourceRequest: true, sourceRemoval: true }))).toContain('remove_external_source');
    expect(asksToRemoveSource('Remove the old Team feed source')).toBe(true);
    expect(asksToRemoveSource('Disconnect Team feed', p.s.state)).toBe(true);
    expect(asksToRemoveSource('Sync the Team feed')).toBe(false);
    // A removal of something else in a request that names an API is no removal of a source.
    expect(asksToRemoveSource('Delete the API badge from the footer', p.s.state)).toBe(false);
    // Closed schemas for a small model.
    const small = toolsForRun({
      ...base,
      state: p.s.state,
      capabilities: constrained,
      definitionOps: false,
      sourceRequest: true,
      sourceRemoval: true
    });
    for (const t of small.tools.filter((x) => x.name.endsWith('_external_source'))) {
      expect(findForbiddenShapes(toStrictSchema(t.parameters)), t.name).toEqual([]);
      expect(t.brief, t.name).toBeTruthy();
    }
    expect(names(small)).toEqual(expect.arrayContaining(['connect_external_source', 'sync_external_source', 'remove_external_source']));
  });

  it('opens Import with no format chosen, the blog unless a collection is named, and never for a collaborator (#3695, #4200)', async () => {
    const p = await project();
    const host = (delegated = false) =>
      ({ state: () => p.s.state, revision: () => p.s.revision, delegated: () => delegated }) as unknown as Parameters<
        typeof executeTool
      >[2];
    const open = (args: unknown, delegated = false) => executeTool('open_in_editor', JSON.stringify(args), host(delegated), 'call_open');
    const posts = await open({ view: 'import' });
    expect(posts).toMatchObject({
      ok: true,
      openEditor: { kind: 'import' },
      content: {
        note: expect.stringMatching(
          /Import is open for Posts: the author drops or chooses a WordPress export, database dump or backup \(Duplicator, or All-in-One WP Migration’s \.wpress\), or a folder of Markdown posts/
        )
      }
    });
    expect((posts as { openEditor?: unknown }).openEditor).toEqual({ kind: 'import' });
    // Team holds records: Import opens for it, where a spreadsheet or JSON file goes.
    const records = await open({ view: 'import', collection: 'Team' });
    expect(records).toMatchObject({
      ok: true,
      openEditor: { kind: 'import', collectionId: 'team' },
      content: { note: expect.stringMatching(/a spreadsheet \(\.csv\) or JSON file of records/) }
    });
    // A collection that takes nothing: nothing opens, and the model is told why.
    expect(await open({ view: 'import', collection: 'Nowhere' })).toMatchObject({
      ok: false,
      content: { error: { code: 'INVALID_ARGUMENT' } }
    });
    expect(
      (
        await p.s.apply(
          {
            operations: [
              {
                type: 'collection.create',
                collectionId: 'notices',
                name: 'Notices',
                kind: 'editorial',
                route: '/notices/',
                pages: { detail: false, archive: false }
              }
            ] as EditOperation[]
          },
          { label: 'Add notices' }
        )
      ).ok
    ).toBe(true);
    const nothing = await open({ view: 'import', collection: 'Notices' });
    expect(nothing).toMatchObject({
      ok: false,
      content: { error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/Notices collection has no entry pages/) } }
    });
    expect((nothing as { openEditor?: unknown }).openEditor).toBeUndefined();
    expect(await open({ view: 'import' }, true)).toMatchObject({
      ok: false,
      content: { error: { message: expect.stringMatching(/project's own computer/) } }
    });
    expect(await open({ view: 'import', target: 'export.xml' })).toMatchObject({
      ok: false,
      content: { error: { message: expect.stringMatching(/takes no target/) } }
    });
    expect(await open({ view: 'source_settings', collection: 'Team' })).toMatchObject({
      ok: true,
      openEditor: { kind: 'sourceSettings', collectionId: 'team' }
    });
    expect(await open({ view: 'source_settings', collection: 'Team' }, true)).toMatchObject({
      ok: false,
      content: { error: { message: expect.stringMatching(/project's own computer/) } }
    });
    // A project with no Posts imports into its own collection of articles (#4200): named so, and still opened unnamed,
    // for the editor to settle where once the file is read.
    expect(
      (
        await p.s.apply(
          {
            operations: [
              {
                type: 'collection.create',
                collectionId: 'journal',
                name: 'Journal',
                kind: 'editorial',
                route: '/journal/',
                pages: { detail: true, archive: true }
              }
            ] as EditOperation[]
          },
          { label: 'Add journal' }
        )
      ).ok
    ).toBe(true);
    const journal = await open({ view: 'import' });
    expect(journal).toMatchObject({ ok: true, content: { note: expect.stringMatching(/^.*Import is open for Journal: /) } });
    expect((journal as { openEditor?: unknown }).openEditor).toEqual({ kind: 'import' });
  });

  it('opens the import of posts and source settings when asked for them, never for a question about how', () => {
    expect(asksToOpenInEditor('Import my posts from this WordPress export')).toBe(true);
    expect(asksToOpenInEditor('Import a folder of Markdown posts')).toBe(true);
    expect(asksToOpenInEditor('Import my posts')).toBe(true);
    expect(asksToOpenInEditor('Open the source settings for Team')).toBe(true);
    expect(asksToOpenInEditor('How do I import posts from WordPress?')).toBe(false);
    expect(asksToOpenInEditor('Import this component package')).toBe(false);
  });

  it('reads a question about importing as one, after a greeting or a polite lead-in too (#5776)', () => {
    for (const question of [
      'Hey, how do I import my old site from WordPress?',
      'How do I import my old site from WordPress?',
      'Hi there! How can I import my WordPress posts?',
      'Hello, where can I import my Markdown posts?',
      'Where can I import a CSV of our team?',
      'Could you tell me how to import my WordPress export?',
      'Please explain how I import my blog posts from WordPress.',
      'Quick question: how would I import my WordPress database dump?',
      'Can you show me how to import my posts from WordPress?',
      'How to import my WordPress posts?',
      'Please, how do I import my WordPress posts?',
      'Can you explain how to import WordPress posts?',
      'How do I import from WordPress??',
      'How do I import from WordPress? Thanks',
      'How do I\nimport my WordPress posts?',
      'Thanks, how do I import my old site from WordPress?',
      'Could you tell me where I can import my WordPress posts?',
      'Can you show me how I can import my WordPress posts?',
      // A step after the question is still read as part of it, as before (#5776).
      'How do I import my WordPress posts? Open Import.'
    ]) {
      expect(asksHowTo(question), question).toBe(true);
      expect(asksToOpenInEditor(question), question).toBe(false);
      expect(asksToImportPosts(question), question).toBe(false);
      // A question about importing posts is still about importing: the run is told what importing again does (#2796).
      if (!/CSV/.test(question)) expect(asksAboutImportingPosts(question), question).toBe(true);
    }
    // Asked for directly, or after a separate instruction, Import opens.
    for (const request of [
      'Open Import',
      'Hey, open Import',
      'Please import my posts from this WordPress export',
      'Change the heading to Welcome, then open Import',
      'Add a hero to the About page. Open Import.',
      // Asking how something works, rather than how to do it, is no question about how to.
      'Can you tell me how Import works, then open Import?'
    ]) {
      expect(asksHowTo(request), request).toBe(false);
      expect(asksToOpenInEditor(request), request).toBe(true);
      expect(asksToImportPosts(request), request).toBe(true);
    }
    // An edit that names importing is still an edit.
    expect(asksToOpenInEditor('Add a button labelled Import')).toBe(false);
    expect(asksToImportPosts('Add a button labelled Import')).toBe(false);
    // Being shown how something looks is no question about how to.
    for (const shown of [
      'Show me how the hero looks on mobile',
      'Please show me how we look on mobile',
      'Well, show me where we put the testimonials section on the About page'
    ])
      expect(asksHowTo(shown), shown).toBe(false);
    // Nor is the guard read past the question: a refusal after it asks for nothing, as before.
    expect(asksToSaveVersion('How do I open the editor? Don’t save a version.')).toBe(false);
    expect(asksToSaveVersion('Could you tell me how you save a version? Don’t save one.')).toBe(false);
  });

  it('offers open_in_editor its source and import views only when the request asks about a source or importing posts', async () => {
    const p = await project();
    const base = {
      selection: null,
      capabilities: { toolCalling: 'native' as const, contextWindowTokens: 100000 },
      codeEnabled: false,
      definitionOps: true,
      state: p.s.state,
      openRequest: true
    };
    const open = (o: { sourceRequest?: boolean; importRequest?: boolean }) =>
      toolsForRun({ ...base, ...o }).tools.find((t) => t.name === 'open_in_editor')!;
    const props = (o: { sourceRequest?: boolean; importRequest?: boolean }) =>
      open(o).parameters.properties as { view: { enum: string[] }; importKind?: unknown };
    // Any other request keeps its window for the rest: neither view, nor a word of them.
    expect(props({}).view.enum).not.toEqual(expect.arrayContaining(['source_settings']));
    expect(props({}).view.enum).not.toContain('import');
    expect(`${open({}).description} ${open({}).brief}`).not.toMatch(/view "import"|source_settings|Connect external source/);
    for (const asked of [{ sourceRequest: true }, { importRequest: true }]) {
      expect(props(asked).view.enum).toEqual(expect.arrayContaining(['source_settings', 'import']));
      // A format is never chosen: the editor tells it from the file (#3695).
      expect(props(asked).importKind).toBeUndefined();
      expect(open(asked).description).toMatch(/import only opens/);
    }
    expect(asksToImportPosts('Import a folder of Markdown posts')).toBe(true);
    // An All-in-One WP Migration backup, by its file's name (#3703).
    expect(asksToImportPosts('Import riverside.wpress')).toBe(true);
    expect(asksToImportPosts('import a .wpress backup')).toBe(true);
    expect(asksToImportPosts('Import riverside.daf')).toBe(true);
    expect(asksToImportPosts('Import this spreadsheet of courses into Courses')).toBe(true);
    expect(asksToImportPosts('Import the CSV of our team')).toBe(true);
    expect(asksToImportPosts('Import a font for the headings')).toBe(false);
    // A WordPress site's database dump, by name or by its file (#3701).
    expect(asksToImportPosts('Import my WordPress database dump')).toBe(true);
    expect(asksToImportPosts('Import backup.sql.gz from my host')).toBe(true);
    expect(asksAboutImportingPosts('What happens if I re-import the database dump?')).toBe(true);
    expect(asksToImportPosts('Import this JSON file into Courses')).toBe(true);
    expect(asksToImportPosts('Open Import')).toBe(true);
    expect(asksToOpenInEditor('Open Import')).toBe(true);
    // Something to build that imports is an edit, not a file to bring in.
    expect(asksToImportPosts('Add a button to import a CSV')).toBe(false);
    expect(asksToOpenInEditor('Add a button to import a CSV')).toBe(false);
    // Each clause on its own: one asking for Import is not lost beside one building something that imports.
    expect(asksToImportPosts('Add a button to import a CSV, then open Import')).toBe(true);
    // A comma within the step that asks for it is no break.
    expect(asksToImportPosts('Import the file I picked, a WordPress export. Open the Content panel.')).toBe(true);
    expect(asksToOpenInEditor('Import the file I picked, a WordPress export.')).toBe(true);
    // Nor does a step that asks to build something hide the next one, after a comma and "and".
    expect(asksToImportPosts('Add a button to import a CSV, and open Import')).toBe(true);
    // A qualifier after a comma belongs to the step it follows.
    expect(asksToImportPosts('Import the file I picked, but only if it’s a CSV')).toBe(true);
    expect(asksToImportPosts('Export a CSV of our records')).toBe(false);
    expect(asksToImportPosts('Draft a blog post, then add a "Latest news" section to the home page')).toBe(false);
  });
});
