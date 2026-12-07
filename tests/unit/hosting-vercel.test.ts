/**
 * Vercel's hosting adapter (#2496) against a fake Vercel API, with no live network: a token checked and refused, the
 * personal account and teams it reaches and their projects listed across pages, a project made in a team, and a
 * production deployment that names every file by its SHA1, uploads only the contents Vercel says are missing, waits
 * until it is ready and its domains point at it, and returns its production address. Called off, cut off, refused and
 * slow deployments each end as what they can be known to be, and no message ever holds the token.
 *
 * A full site (#2527) goes as `vercel deploy --prebuilt` sends one: its Build Output API folder under .vercel/output/,
 * with `prebuilt=1`, a function's second name as a link, and no build settings; a build Vercel could not run is refused
 * before anything is sent. The project's production variables are named and set, and no value is ever said.
 */
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createVercelAdapter,
  deployedPath,
  PREVIEW_FIRST,
  productionUrl,
  VERCEL_API,
  type VercelAdapterOptions
} from '../../src/main/hosting/vercel';
import {
  HostingError,
  HostingUnreachable,
  type DeployFile,
  type DeployRequest,
  type EnvTarget,
  type ServerBuildArtifact,
  type ServerDeployRequest,
  type StagedServerBuild
} from '../../src/main/hosting/provider';
import { deployBuilt } from '../../src/main/hosting/publish';

const TOKEN = 'vcp_SecretVercelToken0123456789abcdef';
const sha1 = (b: Buffer | string) => createHash('sha1').update(b).digest('hex');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

interface Req {
  method: string;
  path: string;
  query: URLSearchParams;
  auth: string | null;
  digest: string | null;
  json: unknown;
  bytes: Buffer | null;
}

type Reply = { status: number; json?: unknown; headers?: Record<string, string> } | 'lost' | 'hang' | 'cut-off';

interface FakeDeployment {
  id: string;
  name: string;
  projectId: string;
  teamId: string | null;
  body: Record<string, unknown>;
  readyState: string;
  polls: number;
  aliasAssigned: boolean;
  /** Removed (#3882): Vercel finds it no more. */
  deleted?: true;
  /** Domains given it by hand at Vercel, in place of those its target gives it. */
  aliases?: string[];
  /** Domains pointed at it at Vercel since, which only its list of aliases says (#3882). */
  assigned?: string[];
}

/**
 * A Vercel API in memory: a user whose personal account is a default team, another team, their projects, and
 * deployments that build and then get their production domains. `intercept` answers a request in its place (a refusal,
 * a lost answer, one that never comes); after a 'lost' reply the request still took effect.
 */
function fakeVercel() {
  const requests: Req[] = [];
  const user: Record<string, unknown> = {
    id: 'user_sam',
    username: 'sam',
    name: 'Sam Example',
    email: 'sam@example.com',
    defaultTeamId: 'team_sam'
  };
  const teams = [
    { id: 'team_books', slug: 'bookshop', name: 'Bookshop team' },
    { id: 'team_sam', slug: 'sam-projects', name: 'Sam’s projects' },
    { id: 'team_empty', slug: 'empty', name: 'No projects yet' }
  ];
  /** Projects by team ID ('' for the user's own scope). */
  const projects: Record<string, Record<string, unknown>[]> = {
    team_books: [
      {
        id: 'prj_books',
        name: 'bookshop',
        targets: { production: { alias: ['bookshop-team.vercel.app', 'bookshop.vercel.app', 'books.example'] } }
      },
      { id: 'prj_draft', name: 'draft-site' }
    ],
    team_sam: [{ id: 'prj_folio', name: 'folio', alias: [{ domain: 'folio.vercel.app', target: 'PRODUCTION' }] }],
    team_empty: [],
    '': []
  };
  /** Contents Vercel already has, by SHA1. */
  const has = new Set<string>();
  const deployments = new Map<string, FakeDeployment>();
  /** Each project's variable records, by project ID, values and all. */
  const envs: Record<string, FakeEnv[]> = {};
  const net = {
    envs,
    envPerPage: 100,
    requests,
    user,
    teams,
    projects,
    has,
    deployments,
    uploads: [] as { sha: string; bytes: Buffer; teamId: string | null }[],
    intercept: null as null | ((req: Req) => Reply | undefined | Promise<Reply | undefined>),
    teamsPerPage: 100,
    projectsPerPage: 100,
    /** Polls a deployment stays building for, and READY without its domains for. */
    buildPolls: 1,
    aliasPolls: 1,
    /** What a deployment ends as once built. */
    finish: 'READY' as 'READY' | 'ERROR' | 'ALIAS_ERROR',
    fetch: async (url: string, init: RequestInit): Promise<Response> => {
      expect(url.startsWith(`${VERCEL_API}/`)).toBe(true);
      expect(init.redirect).toBe('error');
      const u = new URL(url);
      const headers = init.headers as Record<string, string>;
      const body = init.body as Uint8Array | string | undefined;
      const req: Req = {
        method: init.method ?? 'GET',
        path: u.pathname,
        query: u.searchParams,
        auth: headers.Authorization ?? null,
        digest: headers['x-vercel-digest'] ?? null,
        json: typeof body === 'string' ? JSON.parse(body) : null,
        bytes: body instanceof Uint8Array ? Buffer.from(body) : null
      };
      requests.push(req);
      const custom = await net.intercept?.(req);
      if (custom === 'hang')
        return new Promise((_, reject) => {
          const signal = init.signal!;
          if (signal.aborted) reject(signal.reason);
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      const reply = custom && custom !== 'lost' && custom !== 'cut-off' ? custom : handle(req);
      if (custom === 'lost') throw new TypeError('fetch failed');
      // Taken, and its answer's headers arrived, but its body was cut off on the way.
      if (custom === 'cut-off')
        return new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) }), { status: reply.status });
      return new Response(reply.json === undefined ? null : JSON.stringify(reply.json), { status: reply.status, headers: reply.headers });
    }
  };
  const page = <T>(list: T[], per: number, q: URLSearchParams) => {
    // `until` is the index the next page starts at, standing in for Vercel's timestamps.
    const from = Number(q.get('until') ?? 0);
    const items = list.slice(from, from + per);
    return { items, pagination: { count: items.length, next: from + per < list.length ? from + per : null, prev: null } };
  };
  const deploymentJson = (d: FakeDeployment) => ({
    id: d.id,
    name: d.name,
    url: `${d.name}-abc123-sam.vercel.app`,
    readyState: d.readyState,
    projectId: d.projectId,
    // A preview (#3882) is made for no target.
    target: (d.body.target as string | undefined) ?? null,
    aliasAssigned: d.aliasAssigned,
    alias:
      d.aliases ??
      (d.aliasAssigned
        ? ((projects[d.teamId ?? '']!.find((p) => p.id === d.projectId)?.targets as { production?: { alias?: string[] } } | undefined)
            ?.production?.alias ?? [`${d.name}.vercel.app`])
        : []),
    aliasError:
      net.finish === 'ALIAS_ERROR' && d.readyState === 'READY'
        ? { code: 'domain_not_verified', message: 'The domain books.example is not verified' }
        : null,
    errorMessage: d.readyState === 'ERROR' ? 'The deployment could not be prepared' : null
  });
  const advance = (d: FakeDeployment) => {
    if (BUILD.has(d.readyState) && ++d.polls > net.buildPolls) {
      d.readyState = net.finish === 'ERROR' ? 'ERROR' : 'READY';
      d.polls = 0;
      // Only a deployment made for production (#3882) is given the project's domains.
    } else if (
      d.readyState === 'READY' &&
      !d.aliasAssigned &&
      d.body.target === 'production' &&
      net.finish === 'READY' &&
      ++d.polls > net.aliasPolls
    )
      d.aliasAssigned = true;
  };
  function handle(req: Req): { status: number; json?: unknown; headers?: Record<string, string> } {
    if (req.auth !== `Bearer ${TOKEN}`)
      return { status: 403, json: { error: { code: 'forbidden', message: 'Not authorized', invalidToken: true } } };
    const teamId = req.query.get('teamId');
    const scope = teamId ?? (user.defaultTeamId as string | null) ?? '';
    if (teamId && !teams.some((t) => t.id === teamId))
      return { status: 403, json: { error: { code: 'forbidden', message: 'You don’t have permission to access this team' } } };
    const p = req.path;
    if (req.method === 'GET' && p === '/v2/user') return { status: 200, json: { user } };
    if (req.method === 'GET' && p === '/v2/teams') {
      const { items, pagination } = page(teams, net.teamsPerPage, req.query);
      return { status: 200, json: { teams: items, pagination } };
    }
    if (req.method === 'GET' && p === '/v10/projects') {
      const { items, pagination } = page(projects[scope] ?? [], net.projectsPerPage, req.query);
      return { status: 200, json: { projects: items, pagination } };
    }
    if (req.method === 'POST' && p === '/v11/projects') {
      const name = (req.json as { name: string }).name;
      const list = projects[scope]!;
      if (list.some((x) => x.name === name))
        return { status: 409, json: { error: { code: 'conflict', message: `Project "${name}" already exists, please use a new name.` } } };
      const made = { id: `prj_${list.length + 10}`, name, framework: null };
      list.push(made);
      return { status: 200, json: made };
    }
    const project = /^\/v9\/projects\/([^/]+)$/.exec(p);
    if (req.method === 'GET' && project) {
      const key = decodeURIComponent(project[1]!);
      const found = (projects[scope] ?? []).find((x) => x.id === key || x.name === key);
      return found
        ? { status: 200, json: { accountId: scope || user.id, ...found } }
        : { status: 404, json: { error: { code: 'not_found', message: 'Project not found' } } };
    }
    if (req.method === 'POST' && p === '/v2/files') {
      const bytes = req.bytes!;
      if (sha1(bytes) !== req.digest) return { status: 400, json: { error: { code: 'invalid_digest', message: 'Wrong digest' } } };
      has.add(req.digest!);
      net.uploads.push({ sha: req.digest!, bytes, teamId });
      return { status: 200, json: { urls: [] } };
    }
    if (req.method === 'POST' && p === '/v13/deployments') {
      const body = req.json as { name: string; project: string; files: { file: string; sha: string; size: number }[] };
      if (!(projects[scope] ?? []).some((x) => x.id === body.project))
        return { status: 404, json: { error: { code: 'not_found', message: 'Project not found' } } };
      const missing = [...new Set(body.files.map((f) => f.sha).filter((s) => !has.has(s)))];
      if (missing.length) return { status: 400, json: { error: { code: 'missing_files', message: 'Missing files', missing } } };
      const d: FakeDeployment = {
        id: `dpl_${deployments.size + 1}`,
        name: body.name,
        projectId: body.project,
        teamId: scope || null,
        body: req.json as Record<string, unknown>,
        readyState: 'QUEUED',
        polls: 0,
        aliasAssigned: false
      };
      deployments.set(d.id, d);
      return { status: 200, json: { ...deploymentJson(d), status: 'QUEUED' } };
    }
    const one = /^\/v13\/deployments\/([^/]+)$/.exec(p);
    if (req.method === 'GET' && one) {
      const d = deployments.get(decodeURIComponent(one[1]!));
      // A deployment is found only in its own scope.
      if (!d || d.deleted || (scope || null) !== d.teamId)
        return { status: 404, json: { error: { code: 'not_found', message: 'Deployment not found' } } };
      advance(d);
      return { status: 200, json: deploymentJson(d) };
    }
    // What points at a deployment now: its own address, and any domain pointed at it since.
    const aliasesOf = /^\/v2\/deployments\/([^/]+)\/aliases$/.exec(p);
    if (req.method === 'GET' && aliasesOf) {
      const d = deployments.get(decodeURIComponent(aliasesOf[1]!));
      if (!d || d.deleted || (scope || null) !== d.teamId)
        return { status: 404, json: { error: { code: 'not_found', message: 'Deployment not found' } } };
      const json = deploymentJson(d);
      const names = [json.url, ...(Array.isArray(json.alias) ? json.alias : []), ...(d.assigned ?? [])];
      return { status: 200, json: { aliases: names.map((alias, i) => ({ uid: `al_${i}`, alias })) } };
    }
    // A deployment removed (#3882): never the one a project's live site serves, which Vercel refuses.
    if (req.method === 'DELETE' && one) {
      const d = deployments.get(decodeURIComponent(one[1]!));
      if (!d || d.deleted || (scope || null) !== d.teamId)
        return { status: 404, json: { error: { code: 'not_found', message: 'Deployment not found' } } };
      const live = (projects[scope] ?? []).find((x) => x.id === d.projectId) as { targets?: { production?: { id?: string } } } | undefined;
      if (live?.targets?.production?.id === d.id)
        return { status: 400, json: { error: { code: 'bad_request', message: 'Cannot delete the current production deployment' } } };
      // Kept as removed, so the next deployment never takes its ID.
      d.deleted = true;
      return { status: 200, json: { uid: d.id, state: 'DELETED' } };
    }
    const cancel = /^\/v12\/deployments\/([^/]+)\/cancel$/.exec(p);
    if (req.method === 'PATCH' && cancel) {
      const d = deployments.get(decodeURIComponent(cancel[1]!));
      if (!d || (scope || null) !== d.teamId) return { status: 404 };
      if (!BUILD.has(d.readyState))
        return { status: 400, json: { error: { code: 'bad_request', message: 'Cannot cancel a deployment that is not building' } } };
      d.readyState = 'CANCELED';
      return { status: 200, json: deploymentJson(d) };
    }
    const env = /^\/v10\/projects\/([^/]+)\/env$/.exec(p);
    const envOne = /^\/v9\/projects\/([^/]+)\/env\/([^/]+)$/.exec(p);
    const envProject = env ?? envOne;
    if (envProject) {
      const id = decodeURIComponent(envProject[1]!);
      if (!(projects[scope] ?? []).some((x) => x.id === id))
        return { status: 404, json: { error: { code: 'not_found', message: 'Project not found' } } };
      const list = (envs[id] ??= []);
      if (env && req.method === 'GET') {
        // Values are never sent decrypted here, as decrypt=false asks; `until` is the index the next page starts at.
        const { items, pagination } = page(list, net.envPerPage, req.query);
        return {
          status: 200,
          json: { envs: items.map((e) => ({ ...e, value: req.query.get('decrypt') === 'false' ? `enc:${e.id}` : e.value })), pagination }
        };
      }
      if (env && req.method === 'POST') {
        const b = req.json as { key: string; value: string; type: string; target: string[] };
        if (list.some((e) => e.key === b.key && !e.gitBranch && e.target.some((t) => b.target.includes(t))))
          return {
            status: 400,
            json: {
              error: {
                code: 'ENV_CONFLICT',
                message: `A variable with the name ${b.key} already exists for the target production (value ${b.value})`
              }
            }
          };
        const made: FakeEnv = { id: `env_${list.length + 1}`, key: b.key, value: b.value, type: b.type, target: b.target };
        list.push(made);
        return { status: 201, json: { created: { ...made, value: '' }, failed: [] } };
      }
      if (envOne && req.method === 'PATCH') {
        const e = list.find((x) => x.id === decodeURIComponent(envOne[2]!));
        if (!e) return { status: 404, json: { error: { code: 'not_found', message: 'Environment variable not found' } } };
        const b = req.json as { value: string; target?: string[] };
        e.value = b.value;
        if (b.target) e.target = b.target;
        return { status: 200, json: { ...e, value: '' } };
      }
      if (envOne && req.method === 'DELETE') {
        const i = list.findIndex((x) => x.id === decodeURIComponent(envOne[2]!));
        if (i < 0) return { status: 404, json: { error: { code: 'not_found', message: 'Environment variable not found' } } };
        const [gone] = list.splice(i, 1);
        return { status: 200, json: { ...gone, value: '' } };
      }
    }
    return { status: 404, json: { error: { code: 'not_found', message: `No route for ${req.method} ${p}` } } };
  }
  return net;
}

interface FakeEnv {
  id: string;
  key: string;
  value: string;
  type: string;
  target: string[];
  gitBranch?: string;
  customEnvironmentIds?: string[];
}

const BUILD = new Set(['QUEUED', 'INITIALIZING', 'ANALYZING', 'BUILDING', 'DEPLOYING']);

const immediate: VercelAdapterOptions['sleep'] = (_ms, signal) => (signal.aborted ? Promise.reject(signal.reason) : Promise.resolve());

function adapterFor(net: ReturnType<typeof fakeVercel>, extra: VercelAdapterOptions = {}) {
  return createVercelAdapter({ fetch: net.fetch, sleep: immediate, pollMs: 0, ...extra });
}

/** Files as deployManifest lists them, read from memory; `reads` counts reads, `gate` holds each read until released. */
function filesOf(contents: Record<string, string | Buffer>, gate?: (path: string) => Promise<void> | undefined) {
  const reads: string[] = [];
  const files: DeployFile[] = Object.entries(contents).map(([path, c]) => {
    const bytes = Buffer.isBuffer(c) ? c : Buffer.from(c);
    return {
      path,
      size: bytes.length,
      sha1: sha1(bytes),
      sha256: sha256(bytes),
      read: async () => {
        reads.push(path);
        await gate?.(path);
        return bytes;
      }
    };
  });
  return { files, reads };
}

const SITE = {
  'index.html': '<!doctype html><title>Books</title>',
  'about/index.html': '<!doctype html><title>About</title>',
  'vercel.json': '{"redirects":[{"source":"/old","destination":"/about/","statusCode":301}]}\n',
  '_app/immutable/app.js': 'console.log("app")',
  /** The same content as index.html: uploaded once. */
  'copy/index.html': '<!doctype html><title>Books</title>'
};

function request(files: DeployFile[], over: Partial<DeployRequest> = {}): DeployRequest & { progress: Array<[number, number]> } {
  const progress: Array<[number, number]> = [];
  return {
    accountId: 'team_books',
    siteId: 'prj_books',
    files,
    signal: new AbortController().signal,
    onProgress: (d, t) => progress.push([d, t]),
    progress,
    ...over
  };
}

async function rejection(p: Promise<unknown>): Promise<HostingError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(HostingError);
    return e as HostingError;
  }
  throw new Error('expected a rejection');
}

describe('Vercel: connecting', () => {
  it('checks the token and names the personal account first, then every team it reaches across pages', async () => {
    const net = fakeVercel();
    net.teamsPerPage = 2;
    const { accounts } = await adapterFor(net).verifyToken(TOKEN);
    expect(accounts).toEqual([
      { id: 'team_sam', name: 'Sam’s projects' },
      { id: 'team_books', name: 'Bookshop team' },
      { id: 'team_empty', name: 'No projects yet' }
    ]);
    expect(net.requests.map((r) => `${r.path}?${r.query}`)).toEqual(['/v2/user?', '/v2/teams?limit=100', '/v2/teams?limit=100&until=2']);
    expect(net.requests.every((r) => r.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('names an account with no default team by its user, whose projects are listed with no team', async () => {
    const net = fakeVercel();
    net.user.defaultTeamId = null;
    net.teams.splice(1, 1);
    net.projects[''] = [{ id: 'prj_own', name: 'own-site', targets: { production: { alias: ['own-site.vercel.app'] } } }];
    const adapter = adapterFor(net);
    const listed = await adapter.listSites(TOKEN);
    expect(listed.accounts).toEqual([
      { id: 'user_sam', name: 'sam' },
      { id: 'team_books', name: 'Bookshop team' },
      { id: 'team_empty', name: 'No projects yet' }
    ]);
    expect(listed.sites).toContainEqual({
      id: 'prj_own',
      name: 'own-site',
      accountId: 'user_sam',
      kind: 'site',
      url: 'https://own-site.vercel.app/'
    });
    const own = net.requests.filter((r) => r.path === '/v10/projects' && !r.query.has('teamId'));
    expect(own).toHaveLength(1);
  });

  it('says a refused or revoked token, a token without the right, and an unreachable Vercel, without the token', async () => {
    const net = fakeVercel();
    const wrong = `${TOKEN}-wrong`;
    const refused = await rejection(adapterFor(net).verifyToken(wrong));
    expect(refused.code).toBe('auth-rejected');
    expect(refused.message).not.toContain(wrong);

    net.intercept = (r) =>
      r.path === '/v2/user' ? { status: 401, json: { error: { code: 'unauthorized', message: `Token ${TOKEN} has expired` } } } : undefined;
    const expired = await rejection(adapterFor(net).verifyToken(TOKEN));
    expect(expired).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('expired or been revoked') });
    expect(JSON.stringify({ ...expired, message: expired.message })).not.toContain(TOKEN);

    const down = fakeVercel();
    down.intercept = () => 'lost';
    expect(await rejection(adapterFor(down).verifyToken(TOKEN))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('could not be reached')
    });
    // A lost answer is asked again, three times in all.
    expect(down.requests.map((r) => r.path)).toEqual(['/v2/user', '/v2/user', '/v2/user']);
  });

  it('stops at its signal', async () => {
    const net = fakeVercel();
    net.intercept = () => 'hang';
    const ac = new AbortController();
    const run = adapterFor(net).verifyToken(TOKEN, ac.signal);
    await Promise.resolve();
    ac.abort();
    expect(await rejection(run)).toMatchObject({ code: 'cancelled' });
  });
});

describe('Vercel: projects', () => {
  it('says a list of projects cut short by the pages it reads is partial, so one left out may still be there (#3073)', async () => {
    const net = fakeVercel();
    net.projectsPerPage = 1;
    for (let i = 0; i < 100; i++) net.projects.team_sam!.push({ id: `prj_more_${i}`, name: `more-${i}` });
    const listed = await adapterFor(net).listSites(TOKEN);
    expect(listed.partial).toBe(true);
    expect(listed.sites.filter((s) => s.accountId === 'team_sam')).toHaveLength(100);
    // Exactly a hundred pages, the last with nothing after it: every one read.
    net.projects.team_sam!.pop();
    expect((await adapterFor(net).listSites(TOKEN)).partial).toBeUndefined();
  });

  it('lists every page of projects in every account, with its production address, and every account, projects or not', async () => {
    const net = fakeVercel();
    net.projectsPerPage = 1;
    const listed = await adapterFor(net).listSites(TOKEN);
    expect(listed.accounts.map((a) => a.id)).toEqual(['team_sam', 'team_books', 'team_empty']);
    expect(listed.sites).toEqual([
      { id: 'prj_folio', name: 'folio', accountId: 'team_sam', kind: 'site', url: 'https://folio.vercel.app/' },
      // A custom domain ahead of the .vercel.app addresses; none at all before a first deployment.
      { id: 'prj_books', name: 'bookshop', accountId: 'team_books', kind: 'site', url: 'https://books.example/' },
      { id: 'prj_draft', name: 'draft-site', accountId: 'team_books', kind: 'site', url: null }
    ]);
    // Every page read: nothing past them (#3073).
    expect(listed.partial).toBeUndefined();
    const pages = net.requests
      .filter((r) => r.path === '/v10/projects' && r.query.get('teamId') === 'team_books')
      .map((r) => r.query.get('until'));
    expect(pages).toEqual([null, '1']);
  });

  it('leaves out a team the token cannot list projects in, and lists the rest', async () => {
    const net = fakeVercel();
    net.intercept = (r) =>
      r.path === '/v10/projects' && r.query.get('teamId') === 'team_books'
        ? { status: 403, json: { error: { code: 'forbidden', message: 'SSO required' } } }
        : undefined;
    const listed = await adapterFor(net).listSites(TOKEN);
    expect(listed.accounts.map((a) => a.id)).toEqual(['team_sam', 'team_empty']);
    expect(listed.sites.map((s) => s.id)).toEqual(['prj_folio']);
    // A team gone since it was listed is left out the same way.
    net.intercept = (r) =>
      r.path === '/v10/projects' && r.query.get('teamId') === 'team_empty'
        ? { status: 404, json: { error: { code: 'not_found' } } }
        : undefined;
    expect((await adapterFor(net).listSites(TOKEN)).accounts.map((a) => a.id)).toEqual(['team_sam', 'team_books']);
    // Every team refused: said as the refusal, never as a token that reaches nothing.
    net.intercept = (r) => (r.path === '/v10/projects' ? { status: 403, json: { error: { code: 'forbidden' } } } : undefined);
    expect(await rejection(adapterFor(net).listSites(TOKEN))).toMatchObject({ code: 'auth-rejected' });
    // A token refused while projects are listed is still said as one, not left out.
    net.intercept = (r) =>
      r.path === '/v10/projects' && r.query.get('teamId') === 'team_books'
        ? { status: 401, json: { error: { code: 'unauthorized' } } }
        : undefined;
    expect(await rejection(adapterFor(net).listSites(TOKEN))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('expired or been revoked')
    });
  });

  it('picks the production address to show: a custom domain, then the project’s own .vercel.app, then the shortest', () => {
    expect(productionUrl(['shop-team.vercel.app', 'shop.vercel.app', 'www.shop.example'], 'shop')).toBe('https://www.shop.example/');
    expect(productionUrl(['shop-team-x.vercel.app', 'x.vercel.app', 'shop.vercel.app'], 'shop')).toBe('https://shop.vercel.app/');
    expect(productionUrl(['shop-git-main-team.vercel.app', 'shop-team.vercel.app'], 'shop')).toBe('https://shop-team.vercel.app/');
    expect(productionUrl(['https://evil.example/x', 'no spaces.example', 42], 'shop')).toBeNull();
    expect(productionUrl(undefined, 'shop')).toBeNull();
  });

  it('makes a project in the team’s scope, as a folder of plain files', async () => {
    const net = fakeVercel();
    const site = await adapterFor(net).createSite(TOKEN, { accountId: 'team_books', name: ' New-Shop ', kind: 'site' });
    expect(site).toEqual({ id: 'prj_12', name: 'new-shop', accountId: 'team_books', kind: 'site', url: null });
    const made = net.requests.find((r) => r.method === 'POST')!;
    expect(made.path).toBe('/v11/projects');
    expect(made.query.get('teamId')).toBe('team_books');
    expect(made.json).toEqual({ name: 'new-shop', framework: null });
  });

  it('makes a project in the user’s own scope with no team', async () => {
    const net = fakeVercel();
    net.user.defaultTeamId = null;
    const site = await adapterFor(net).createSite(TOKEN, { accountId: 'user_sam', name: 'mine', kind: 'site' });
    expect(site).toMatchObject({ name: 'mine', accountId: 'user_sam' });
    expect(net.requests.find((r) => r.method === 'POST')!.query.has('teamId')).toBe(false);
  });

  it('refuses a name that is no project name, a name taken, and a team out of reach, saying what to do', async () => {
    const net = fakeVercel();
    const adapter = adapterFor(net);
    for (const name of ['', 'two words', 'a---b', 'x'.repeat(101), 'café'])
      expect(await rejection(adapter.createSite(TOKEN, { accountId: 'team_books', name, kind: 'site' }))).toMatchObject({
        code: 'invalid'
      });
    expect(net.requests).toEqual([]);
    // The token pasted as a name is never sent, nor said back.
    const pasted = await rejection(adapter.createSite(TOKEN, { accountId: 'team_books', name: TOKEN, kind: 'site' }));
    expect(pasted).toMatchObject({ code: 'invalid' });
    expect(pasted.message.toLowerCase()).not.toContain(TOKEN.toLowerCase());
    expect(net.requests).toEqual([]);
    const taken = await rejection(adapter.createSite(TOKEN, { accountId: 'team_books', name: 'bookshop', kind: 'site' }));
    expect(taken).toMatchObject({ code: 'invalid', message: expect.stringContaining('already has a project named bookshop') });
    const away = await rejection(adapter.createSite(TOKEN, { accountId: 'team_other', name: 'shop', kind: 'site' }));
    expect(away).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('scope') });
    // A made project is never asked for twice: a lost answer may mean it was made.
    net.intercept = (r) => (r.path === '/v11/projects' ? 'lost' : undefined);
    expect(await rejection(adapter.createSite(TOKEN, { accountId: 'team_books', name: 'lost-one', kind: 'site' }))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('Look for lost-one')
    });
    expect(net.requests.filter((r) => r.path === '/v11/projects' && (r.json as { name: string }).name === 'lost-one')).toHaveLength(1);
  });
});

describe('Vercel: checking the target before a publish builds (#2652)', () => {
  const target = { accountId: 'team_books', kind: 'site' as const, siteId: 'prj_books' };
  const signal = () => new AbortController().signal;

  it('asks for the project in its team once, and in the user’s own scope after asking who the user is', async () => {
    const net = fakeVercel();
    await adapterFor(net).checkTarget!(TOKEN, target, signal());
    expect(net.requests.map((r) => `${r.path}?${r.query}`)).toEqual(['/v9/projects/prj_books?teamId=team_books']);
    const own = fakeVercel();
    own.user.defaultTeamId = null;
    own.projects[''] = [{ id: 'prj_own', name: 'own-site' }];
    await adapterFor(own).checkTarget!(TOKEN, { ...target, accountId: 'user_sam', siteId: 'prj_own' }, signal());
    expect(own.requests.map((r) => `${r.path}?${r.query}`)).toEqual(['/v2/user?', '/v9/projects/prj_own?']);
  });

  it('says a connection that failed outright as unreachable, asking once, even for who the user is', async () => {
    const net = fakeVercel();
    net.intercept = () => 'lost';
    const offline = await rejection(adapterFor(net).checkTarget!(TOKEN, target, signal()));
    expect(offline).toBeInstanceOf(HostingUnreachable);
    expect(offline.message).toBe('Vercel could not be reached. Check your internet connection, then try again.');
    const personal = await rejection(adapterFor(net).checkTarget!(TOKEN, { ...target, accountId: 'user_sam' }, signal()));
    expect(personal).toBeInstanceOf(HostingUnreachable);
    expect(net.requests.map((r) => r.path)).toEqual(['/v9/projects/prj_books', '/v2/user']);
    net.intercept = () => 'hang';
    const before = net.requests.length;
    const slow = await rejection(adapterFor(net, { requestMs: 20 }).checkTarget!(TOKEN, target, signal()));
    expect(slow).not.toBeInstanceOf(HostingUnreachable);
    expect(slow.code).toBe('failed');
    expect(net.requests.length - before).toBe(1);
    // An answer cut off on the way came from Vercel, so it was reached.
    net.intercept = () => 'cut-off';
    const cut = await rejection(adapterFor(net).checkTarget!(TOKEN, target, signal()));
    expect(cut).not.toBeInstanceOf(HostingUnreachable);
    expect(cut.code).toBe('failed');
  });

  it('calls the request off with the publish, and finds a personal binding gone once the account keeps its projects in a team', async () => {
    const net = fakeVercel();
    net.intercept = () => 'hang';
    const off = new AbortController();
    const check = adapterFor(net).checkTarget!(TOKEN, target, off.signal);
    await expect.poll(() => net.requests.length).toBe(1);
    off.abort();
    expect(await rejection(check)).toMatchObject({ code: 'cancelled' });
    const moved = fakeVercel();
    expect(
      await rejection(adapterFor(moved).checkTarget!(TOKEN, { ...target, accountId: 'user_sam', siteId: 'prj_folio' }, signal()))
    ).toMatchObject({ code: 'not-found', message: expect.stringContaining('team') });
    expect(moved.requests.map((r) => r.path)).toEqual(['/v2/user']);
  });

  it('says a refused token, a project gone or in another account, and nothing definite for a busy Vercel', async () => {
    const net = fakeVercel();
    const a = adapterFor(net);
    const refused = await rejection(a.checkTarget!('vcp_revoked', target, signal()));
    expect(refused.code).toBe('auth-rejected');
    net.intercept = (r) => (r.path === '/v9/projects/prj_books' ? { status: 401, json: { error: { code: 'unauthorized' } } } : undefined);
    expect(await rejection(a.checkTarget!(TOKEN, target, signal()))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Connect Vercel again')
    });
    net.intercept = null;
    expect(await rejection(a.checkTarget!(TOKEN, { ...target, siteId: 'prj_gone' }, signal()))).toMatchObject({ code: 'not-found' });
    net.intercept = (r) =>
      r.path === '/v9/projects/prj_books'
        ? { status: 200, json: { id: 'prj_books', name: 'bookshop', accountId: 'team_other' } }
        : undefined;
    expect(await rejection(a.checkTarget!(TOKEN, target, signal()))).toMatchObject({ code: 'not-found' });
    net.intercept = () => ({ status: 502 });
    const before = net.requests.length;
    const busy = await rejection(a.checkTarget!(TOKEN, target, signal()));
    expect(busy.code).toBe('failed');
    expect(busy).not.toBeInstanceOf(HostingUnreachable);
    expect(net.requests.length - before).toBe(1);
  });
});

describe('Vercel: deploying', () => {
  it('names every SHA1, uploads only the missing contents once each, deploys to production and returns the live address', async () => {
    const net = fakeVercel();
    net.has.add(sha1(SITE['_app/immutable/app.js']));
    const { files } = filesOf(SITE);
    const req = request(files);
    const out = await adapterFor(net).deployFiles(TOKEN, req);
    expect(out).toEqual({ deployId: 'dpl_1', url: 'https://books.example/' });

    // Asked once, told what is missing, uploaded, asked again.
    const asks = net.requests.filter((r) => r.path === '/v13/deployments' && r.method === 'POST');
    expect(asks).toHaveLength(2);
    expect(asks.every((r) => r.query.get('teamId') === 'team_books' && r.query.get('skipAutoDetectionConfirmation') === '1')).toBe(true);
    expect(asks[1]!.json).toEqual({
      name: 'bookshop',
      project: 'prj_books',
      target: 'production',
      files: files.map((f) => ({ file: f.path === 'vercel.json' ? 'vercel.json' : `site/${f.path}`, sha: f.sha1, size: f.size })),
      projectSettings: {
        framework: null,
        installCommand: '',
        buildCommand: '',
        devCommand: null,
        outputDirectory: 'site',
        rootDirectory: null
      }
    });
    // vercel.json stays at the deployment's root, for Vercel to read its redirects and headers; the rest is served from site/.
    expect((asks[1]!.json as { files: { file: string }[] }).files.map((f) => f.file)).toEqual([
      'site/index.html',
      'site/about/index.html',
      'vercel.json',
      'site/_app/immutable/app.js',
      'site/copy/index.html'
    ]);
    expect(net.uploads.map((u) => u.sha).sort()).toEqual(
      [sha1(SITE['index.html']), sha1(SITE['about/index.html']), sha1(SITE['vercel.json'])].sort()
    );
    expect(net.uploads.every((u) => u.teamId === 'team_books' && sha1(u.bytes) === u.sha)).toBe(true);
    // Progress counts the website's files Vercel has: the app.js it had, then each upload (index.html twice over).
    expect(req.progress[0]).toEqual([1, 5]);
    expect(req.progress.at(-1)).toEqual([5, 5]);
    expect(req.progress.every(([d], i) => i === 0 || d >= req.progress[i - 1]![0])).toBe(true);
    // Followed until ready, and until its domains point at it.
    expect(net.requests.filter((r) => r.path === '/v13/deployments/dpl_1').length).toBeGreaterThanOrEqual(3);
    expect(net.requests.every((r) => r.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('uploads nothing when Vercel has every content, and returns the project’s .vercel.app address without a custom domain', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    net.has.add(files[0]!.sha1);
    const req = request(files, { accountId: 'team_sam', siteId: 'prj_folio' });
    expect(await adapterFor(net).deployFiles(TOKEN, req)).toEqual({ deployId: 'dpl_1', url: 'https://folio.vercel.app/' });
    expect(net.uploads).toEqual([]);
    expect(req.progress).toEqual([[1, 1]]);
  });

  it('deploys in the user’s own scope with no team', async () => {
    const net = fakeVercel();
    net.user.defaultTeamId = null;
    net.projects[''] = [{ id: 'prj_own', name: 'own-site' }];
    const { files } = filesOf({ 'index.html': 'hello' });
    expect(await adapterFor(net).deployFiles(TOKEN, request(files, { accountId: 'user_sam', siteId: 'prj_own' }))).toEqual({
      deployId: 'dpl_1',
      url: 'https://own-site.vercel.app/'
    });
    expect(net.requests.filter((r) => r.path !== '/v2/user').every((r) => !r.query.has('teamId'))).toBe(true);
  });

  it('says what Vercel said of a deployment that failed, and that one whose domains it could not all point at it may be live', async () => {
    const net = fakeVercel();
    net.finish = 'ERROR';
    const { files } = filesOf({ 'index.html': 'hello' });
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('could not be prepared')
    });
    const again = fakeVercel();
    again.finish = 'ALIAS_ERROR';
    expect(await rejection(adapterFor(again).deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'outcome-unknown',
      message: expect.stringContaining('not verified')
    });
    // Nothing to call off: it is ready.
    expect(again.requests.filter((r) => r.path.endsWith('/cancel'))).toEqual([]);
  });

  it('returns a live deployment that names no domain at the project’s address only while the project serves it', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    net.has.add(files[0]!.sha1);
    net.buildPolls = 0;
    net.aliasPolls = 0;
    // Vercel's answer leaves out the domains; the project says which deployment it serves.
    net.intercept = (r) => {
      if (r.method === 'GET' && r.path === '/v13/deployments/dpl_1') {
        const d = net.deployments.get('dpl_1')!;
        d.readyState = 'READY';
        d.aliasAssigned = true;
        return {
          status: 200,
          json: { id: 'dpl_1', name: 'bookshop', url: 'bookshop-abc123.vercel.app', readyState: 'READY', aliasAssigned: true, alias: [] }
        };
      }
      if (r.method === 'GET' && r.path === '/v9/projects/bookshop')
        return {
          status: 200,
          json: { id: 'prj_books', name: 'bookshop', targets: { production: { id: served, alias: ['books.example'] } } }
        };
      return undefined;
    };
    let served = 'dpl_1';
    expect(await adapterFor(net).deployFiles(TOKEN, request(files))).toEqual({ deployId: 'dpl_1', url: 'https://books.example/' });
    // A project serving another deployment says nothing of this one, and its own address may be protected: unknown.
    net.deployments.clear();
    served = 'dpl_older';
    // It names the deployment it made, which Check what's live looks for (#2656).
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'outcome-unknown',
      deployId: expect.stringMatching(/^dpl_/)
    });
  });

  it('refuses a binding to the user’s own scope once the account has a default team, and a project in another account', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    expect(
      await rejection(adapterFor(net).deployFiles(TOKEN, request(files, { accountId: 'user_sam', siteId: 'prj_folio' })))
    ).toMatchObject({ code: 'not-found', message: expect.stringContaining('team') });
    net.intercept = (r) =>
      r.path === '/v9/projects/prj_books'
        ? { status: 200, json: { id: 'prj_books', name: 'bookshop', accountId: 'team_other' } }
        : undefined;
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files)))).toMatchObject({ code: 'not-found' });
    expect(net.requests.filter((r) => r.path === '/v13/deployments' || r.path === '/v2/files')).toEqual([]);
  });

  it('refuses outright, before anything is sent, a project gone and a revoked token, without the token', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files, { siteId: 'prj_gone' })))).toMatchObject({
      code: 'not-found'
    });
    const wrong = `${TOKEN}x`;
    const revoked = await rejection(adapterFor(net).deployFiles(wrong, request(files)));
    expect(revoked.code).toBe('auth-rejected');
    expect(revoked.message).not.toContain(wrong);
    expect(net.requests.filter((r) => r.path === '/v13/deployments' || r.path === '/v2/files')).toEqual([]);
  });

  it('says a refused deployment as Vercel said it, with the token taken out, and a plan limit as one', async () => {
    const net = fakeVercel();
    net.intercept = (r) =>
      r.path === '/v13/deployments' && r.method === 'POST'
        ? { status: 400, json: { error: { code: 'too_many_files', message: 'Too many files: 20000 is more than 15000' } } }
        : undefined;
    const { files } = filesOf({ 'index.html': 'hello' });
    const refused = await rejection(adapterFor(net).deployFiles(TOKEN, request(files)));
    expect(refused).toMatchObject({ code: 'failed', message: expect.stringContaining('Too many files') });
    expect(refused.message).not.toContain(TOKEN);
    // The token escaped, or a part of it, is no safer: Vercel's words are left out.
    for (const echo of [
      TOKEN,
      `%${TOKEN.charCodeAt(0).toString(16)}${TOKEN.slice(1)}`,
      `\\u00${TOKEN.charCodeAt(0).toString(16)}${TOKEN.slice(1)}`,
      TOKEN.slice(5, 25)
    ]) {
      net.intercept = (r) =>
        r.path === '/v13/deployments' && r.method === 'POST'
          ? { status: 400, json: { error: { code: 'bad_request', message: `Bad token ${echo}` } } }
          : undefined;
      const hidden = await rejection(adapterFor(net).deployFiles(TOKEN, request(files)));
      expect(hidden.message).not.toContain('Bad token');
      expect(hidden.message).not.toContain(TOKEN.slice(5, 25));
    }
    net.intercept = (r) =>
      r.path === '/v13/deployments' && r.method === 'POST'
        ? { status: 402, json: { error: { code: 'payment_required', message: 'Upgrade to Pro' } } }
        : undefined;
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('plan')
    });
  });

  it('never asks again for a deployment whose answer was lost: it may be live', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    net.has.add(files[0]!.sha1);
    net.intercept = (r) => (r.path === '/v13/deployments' && r.method === 'POST' ? 'lost' : undefined);
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files)))).toMatchObject({ code: 'outcome-unknown' });
    expect(net.requests.filter((r) => r.path === '/v13/deployments')).toHaveLength(1);
    // A server error may also have made it.
    const again = fakeVercel();
    again.has.add(files[0]!.sha1);
    again.intercept = (r) => (r.path === '/v13/deployments' && r.method === 'POST' ? { status: 502 } : undefined);
    expect(await rejection(adapterFor(again).deployFiles(TOKEN, request(files)))).toMatchObject({ code: 'outcome-unknown' });
  });

  it('calls off a deployment Vercel refused for too many requests while it waits to ask again: nothing went live', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    net.has.add(files[0]!.sha1);
    net.intercept = (r) =>
      r.path === '/v13/deployments' && r.method === 'POST'
        ? { status: 429, json: { error: { code: 'rate_limit_exceeded' } }, headers: { 'retry-after': '5' } }
        : undefined;
    const ac = new AbortController();
    const waiting: VercelAdapterOptions['sleep'] = (_ms, signal) => {
      ac.abort();
      return Promise.reject(signal.reason);
    };
    expect(await rejection(adapterFor(net, { sleep: waiting }).deployFiles(TOKEN, request(files, { signal: ac.signal })))).toMatchObject({
      code: 'cancelled'
    });
    expect(net.requests.filter((r) => r.path === '/v13/deployments')).toHaveLength(1);
  });

  it('asks again before it sends a limited deployment request a second time, and sends none once it may not (#2620)', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    net.has.add(files[0]!.sha1);
    net.intercept = (r) =>
      r.path === '/v13/deployments' && r.method === 'POST'
        ? { status: 429, json: { error: { code: 'rate_limit_exceeded' } }, headers: { 'retry-after': '1' } }
        : undefined;
    const stop = new HostingError('failed', 'Password protected is on.');
    const beforeRetry = () => {
      throw stop;
    };
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files, { beforeRetry })))).toBe(stop);
    expect(net.requests.filter((r) => r.path === '/v13/deployments')).toHaveLength(1);
  });

  it('tries an upload again when its answer is lost or Vercel limits it, and says nothing went live when it is refused', async () => {
    const net = fakeVercel();
    let lost = 0;
    let limited = 0;
    net.intercept = (r) => {
      if (r.path !== '/v2/files') return undefined;
      if (r.digest === sha1(SITE['index.html']) && lost++ === 0) return 'lost';
      if (r.digest === sha1(SITE['vercel.json']) && limited++ === 0)
        return { status: 429, json: { error: { code: 'rate_limit_exceeded' } }, headers: { 'retry-after': '1' } };
      return undefined;
    };
    const { files } = filesOf(SITE);
    expect(await adapterFor(net).deployFiles(TOKEN, request(files))).toMatchObject({ deployId: 'dpl_1' });
    expect(lost).toBe(2);
    expect(limited).toBe(2);

    const refused = fakeVercel();
    refused.intercept = (r) =>
      r.path === '/v2/files' ? { status: 400, json: { error: { code: 'file_too_large', message: 'File too large' } } } : undefined;
    expect(await rejection(adapterFor(refused).deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('File too large')
    });
    // Nothing was asked for after the refusal: no deployment was made.
    expect(refused.deployments.size).toBe(0);

    // A file Vercel can't find names no project: never said as the project being gone (#3073).
    const lostFile = fakeVercel();
    lostFile.intercept = (r) => (r.path === '/v2/files' ? { status: 404, json: { error: { code: 'not_found' } } } : undefined);
    expect(await rejection(adapterFor(lostFile).deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('error 404')
    });
  });

  it('says a file changed after it was checked, and uploads none of it', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    const changed = [
      {
        ...files[0]!,
        read: async () =>
          Promise.reject(
            new (await import('../../src/main/hosting/publish')).DeployListError(
              'index.html changed after the website was checked, so it was not uploaded.'
            )
          )
      }
    ];
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(changed)))).toMatchObject({
      code: 'failed',
      message: 'index.html changed after the website was checked, so it was not uploaded.'
    });
    expect(net.uploads).toEqual([]);
    expect(net.deployments.size).toBe(0);
  });

  it('calls off before anything is sent, and mid-upload once every read under way ends, with no deployment', async () => {
    const net = fakeVercel();
    const ac = new AbortController();
    ac.abort();
    const { files } = filesOf(SITE);
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files, { signal: ac.signal })))).toMatchObject({ code: 'cancelled' });
    expect(net.requests).toEqual([]);

    // Each upload's read held on its own: vercel.json, read first to be checked, is not held.
    const gates = new Map<string, () => void>();
    const held = filesOf(SITE, (path) => (path === 'vercel.json' ? undefined : new Promise<void>((r) => gates.set(path, r))));
    const mid = new AbortController();
    const run = adapterFor(net, { concurrency: 2 }).deployFiles(TOKEN, request(held.files, { signal: mid.signal }));
    let settled = false;
    void run.catch(() => (settled = true));
    await expect.poll(() => gates.size).toBe(2);
    mid.abort();
    await new Promise((r) => setTimeout(r, 10));
    // Still waiting on both reads under way, and on the second once the first ends; no more read starts.
    expect(settled).toBe(false);
    const [first, second] = [...gates.values()];
    first!();
    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBe(false);
    second!();
    expect(await rejection(run)).toMatchObject({ code: 'cancelled' });
    expect(gates.size).toBe(2);
    expect(net.uploads).toEqual([]);
    expect(net.deployments.size).toBe(0);
    expect(net.requests.filter((r) => r.path === '/v13/deployments' && r.method === 'POST')).toHaveLength(1);
  });

  it('calls off a deployment it is following only when Vercel confirms it, and returns one that went live meanwhile', async () => {
    const { files } = filesOf({ 'index.html': 'hello' });
    // Called off while it builds: Vercel cancels it, so nothing went live.
    const net = fakeVercel();
    net.has.add(files[0]!.sha1);
    net.buildPolls = 100;
    const ac = new AbortController();
    net.intercept = (r) => {
      if (r.path === '/v13/deployments/dpl_1' && r.method === 'GET') ac.abort();
      return undefined;
    };
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files, { signal: ac.signal })))).toMatchObject({ code: 'cancelled' });
    expect(net.deployments.get('dpl_1')!.readyState).toBe('CANCELED');

    // The call-off fails: it may still go live.
    const lost = fakeVercel();
    lost.has.add(files[0]!.sha1);
    lost.buildPolls = 100;
    const ac2 = new AbortController();
    lost.intercept = (r) => {
      if (r.path === '/v13/deployments/dpl_1' && r.method === 'GET') ac2.abort();
      if (r.path.endsWith('/cancel')) return 'lost';
      return undefined;
    };
    expect(await rejection(adapterFor(lost).deployFiles(TOKEN, request(files, { signal: ac2.signal })))).toMatchObject({
      code: 'outcome-unknown'
    });

    // Too late to call off: it is ready and live, so it is returned.
    const live = fakeVercel();
    live.has.add(files[0]!.sha1);
    live.buildPolls = 0;
    live.aliasPolls = 0;
    const ac3 = new AbortController();
    live.intercept = (r) => {
      if (r.path === '/v13/deployments/dpl_1' && r.method === 'GET' && live.deployments.get('dpl_1')!.aliasAssigned) ac3.abort();
      return undefined;
    };
    let polls = 0;
    const slowFirst: VercelAdapterOptions['sleep'] = (_ms, signal) => {
      if (polls++ === 1) ac3.abort();
      return signal.aborted ? Promise.reject(signal.reason) : Promise.resolve();
    };
    expect(
      await adapterFor(live, { sleep: slowFirst }).deployFiles(TOKEN, request(files, { siteId: 'prj_books', signal: ac3.signal }))
    ).toEqual({ deployId: 'dpl_1', url: 'https://books.example/' });
  });

  it('calls off a deployment that takes too long, and says so', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    net.has.add(files[0]!.sha1);
    net.buildPolls = Infinity;
    const adapter = adapterFor(net, {
      deployMs: 30,
      sleep: (ms, signal) =>
        new Promise((res, rej) =>
          signal.aborted ? rej(signal.reason) : signal.addEventListener('abort', () => rej(signal.reason), { once: true })
        )
    });
    expect(await rejection(adapter.deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('took too long')
    });
    expect(net.deployments.get('dpl_1')!.readyState).toBe('CANCELED');
  });
});

describe('Vercel: what a project serves (#2656)', () => {
  const target = { accountId: 'team_books', kind: 'site' as const, siteId: 'prj_books' };
  /** A project whose production domains point at `aliases` (by domain), each deployment made at `made`. */
  const serving = (
    net: ReturnType<typeof fakeVercel>,
    aliases: Record<string, string | null>,
    extra: Array<Record<string, unknown>> = []
  ) => {
    net.intercept = (r) => {
      if (r.method === 'GET' && r.path === '/v9/projects/prj_books/domains')
        return {
          status: 200,
          json: {
            domains: [...Object.keys(aliases).map((name) => ({ name, verified: true, redirect: null, gitBranch: null })), ...extra],
            pagination: { next: null }
          }
        };
      const alias = /^\/v4\/aliases\/(.+)$/.exec(r.path);
      if (r.method === 'GET' && alias) {
        const to = aliases[decodeURIComponent(alias[1])];
        return to
          ? { status: 200, json: { alias: alias[1], deploymentId: to, projectId: 'prj_books' } }
          : { status: 404, json: { error: { code: 'not_found' } } };
      }
      const d = /^\/v13\/deployments\/(dpl_[a-z0-9]+)$/.exec(r.path);
      if (r.method === 'GET' && d)
        return {
          status: 200,
          json: {
            id: d[1],
            name: 'bookshop',
            readyState: 'READY',
            createdAt: Date.UTC(2026, 10, 20, 9, 30),
            ready: Date.UTC(2026, 10, 20, 9, 31)
          }
        };
      return undefined;
    };
  };

  it('names the deployment its production domains point at, followed through a rollback, with its address', async () => {
    const net = fakeVercel();
    serving(net, { 'books.example': 'dpl_rolled', 'bookshop.vercel.app': 'dpl_rolled' }, [
      { name: 'old.books.example', redirect: 'books.example' },
      { name: 'preview.books.example', gitBranch: 'dev' }
    ]);
    expect(await adapterFor(net).liveDeployment(TOKEN, target)).toEqual({
      deployId: 'dpl_rolled',
      deployedAt: '2026-11-20T09:31:00.000Z',
      url: 'https://books.example/'
    });
    // Only production domains of the project, in its team, and no redirect or branch domain is asked about.
    const asked = net.requests.filter((r) => r.path.startsWith('/v4/aliases/')).map((r) => r.path);
    expect(asked).toEqual(['/v4/aliases/books.example', '/v4/aliases/bookshop.vercel.app']);
    expect(net.requests.every((r) => r.path === '/v2/user' || r.query.get('teamId') === 'team_books')).toBe(true);
  });

  it('names the project’s production deployment when no domain can be asked about, as a wildcard domain alone', async () => {
    const net = fakeVercel();
    net.intercept = (r) => {
      if (r.method === 'GET' && r.path === '/v9/projects/prj_books/domains')
        return { status: 200, json: { domains: [{ name: '*.books.example', verified: true }], pagination: { next: null } } };
      if (r.method === 'GET' && r.path === '/v9/projects/prj_books')
        return {
          status: 200,
          json: { id: 'prj_books', name: 'bookshop', targets: { production: { id: 'dpl_wild', alias: ['bookshop.vercel.app'] } } }
        };
      if (r.method === 'GET' && r.path === '/v13/deployments/dpl_wild')
        return { status: 200, json: { id: 'dpl_wild', readyState: 'READY', createdAt: Date.UTC(2026, 10, 20, 9, 30) } };
      return undefined;
    };
    expect(await adapterFor(net).liveDeployment(TOKEN, target)).toEqual({
      deployId: 'dpl_wild',
      deployedAt: '2026-11-20T09:30:00.000Z',
      url: 'https://bookshop.vercel.app/'
    });
  });

  it('says nothing is live when no domain points anywhere, and refuses domains that disagree', async () => {
    const net = fakeVercel();
    serving(net, { 'bookshop.vercel.app': null });
    expect(await adapterFor(net).liveDeployment(TOKEN, target)).toBeNull();
    serving(net, { 'books.example': 'dpl_a', 'bookshop.vercel.app': 'dpl_b' });
    expect(await rejection(adapterFor(net).liveDeployment(TOKEN, target))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('point at different deployments')
    });
    net.intercept = (r) =>
      r.path === '/v9/projects/prj_books/domains' ? { status: 404, json: { error: { code: 'not_found' } } } : undefined;
    expect(await rejection(adapterFor(net).liveDeployment(TOKEN, target))).toMatchObject({ code: 'not-found' });
  });

  it('asks before each deployment round whether the project is still what it was, and makes none when it is not', async () => {
    const net = fakeVercel();
    const { files } = filesOf(SITE);
    const stop = new HostingError('failed', 'The project changed.');
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files, { beforeLive: () => Promise.reject(stop) })))).toBe(stop);
    expect(net.requests.filter((r) => r.path === '/v13/deployments' && r.method === 'POST')).toEqual([]);
  });

  it('says a paused project serves its deployment, though not wholly as published (#2651)', async () => {
    const net = fakeVercel();
    serving(net, { 'books.example': 'dpl_live' });
    const serve = net.intercept!;
    let paused = false;
    net.intercept = (r) =>
      r.method === 'GET' && r.path === '/v9/projects/prj_books'
        ? {
            status: 200,
            json: { id: 'prj_books', name: 'bookshop', paused, targets: { production: { id: 'dpl_live', alias: ['books.example'] } } }
          }
        : serve(r);
    expect(await adapterFor(net).liveDeployment(TOKEN, target)).toEqual({
      deployId: 'dpl_live',
      deployedAt: '2026-11-20T09:31:00.000Z',
      url: 'https://books.example/'
    });
    // Paused: visitors get Vercel's error, whatever deployment its domains point at.
    paused = true;
    expect(await adapterFor(net).liveDeployment(TOKEN, target)).toEqual({
      deployId: 'dpl_live',
      deployedAt: '2026-11-20T09:31:00.000Z',
      url: 'https://books.example/',
      whole: false
    });
  });

  it('asks for a new deployment, never one Vercel has of the same files, only when published anyway (#2651)', async () => {
    const { files } = filesOf({ 'index.html': 'hello' });
    const asked = async (force: boolean) => {
      const net = fakeVercel();
      await adapterFor(net).deployFiles(TOKEN, request(files, force ? { force: true } : {}));
      return net.requests.filter((r) => r.path === '/v13/deployments' && r.method === 'POST').map((r) => r.query.get('forceNew'));
    };
    expect(new Set(await asked(false))).toEqual(new Set([null]));
    expect(new Set(await asked(true))).toEqual(new Set(['1']));
  });
});

describe('Vercel: what is refused before anything is sent, and answers read leniently', () => {
  it('refuses a vercel.json that would build or serve something else, and one Vercel could not read', async () => {
    for (const [config, said] of [
      ['{"outputDirectory":"."}', 'sets outputDirectory'],
      ['{"redirects":[],"buildCommand":"npm run build"}', 'sets buildCommand'],
      ['{"functions":{"api/*.js":{}}}', 'sets functions'],
      ['{ not json', 'not valid JSON'],
      ['[]', 'not a JSON object']
    ]) {
      const net = fakeVercel();
      const { files } = filesOf({ 'index.html': 'hello', 'vercel.json': config! });
      expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files)))).toMatchObject({
        code: 'failed',
        message: expect.stringContaining(said!)
      });
      expect(net.requests).toEqual([]);
    }
    // Routing alone is what it is for; a vercel.json further down is a file of the site.
    const net = fakeVercel();
    const { files } = filesOf({
      'index.html': 'hello',
      'vercel.json': '{"cleanUrls":true,"headers":[],"rewrites":[]}',
      'docs/vercel.json': '{"outputDirectory":"x"}'
    });
    expect(await adapterFor(net).deployFiles(TOKEN, request(files))).toMatchObject({ deployId: 'dpl_1' });
  });

  it('refuses an empty website, and a list of missing files it cannot trust, uploading nothing', async () => {
    const net = fakeVercel();
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request([])))).toMatchObject({ code: 'failed' });
    expect(net.requests).toEqual([]);
    const { files } = filesOf({ 'index.html': 'hello' });
    for (const missing of [['f'.repeat(40)], ['not-a-sha'], []]) {
      const odd = fakeVercel();
      odd.intercept = (r) =>
        r.path === '/v13/deployments' && r.method === 'POST'
          ? { status: 400, json: { error: { code: 'missing_files', missing } } }
          : undefined;
      expect(await rejection(adapterFor(odd).deployFiles(TOKEN, request(files)))).toMatchObject({ code: 'failed' });
      expect(odd.requests.filter((r) => r.path === '/v2/files')).toEqual([]);
      expect(odd.requests.filter((r) => r.path === '/v13/deployments')).toHaveLength(1);
    }
    // Still missing once uploaded: asked twice in all, uploaded once.
    const stuck = fakeVercel();
    stuck.intercept = (r) =>
      r.path === '/v13/deployments' && r.method === 'POST'
        ? { status: 400, json: { error: { code: 'missing_files', missing: [files[0]!.sha1] } } }
        : undefined;
    expect(await rejection(adapterFor(stuck).deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('still said files were missing')
    });
    expect(stuck.requests.filter((r) => r.path === '/v13/deployments')).toHaveLength(2);
    expect(stuck.uploads).toHaveLength(1);
  });

  it('reads a state said as `state`, an assignment said as a time, and keeps asking through a state it does not know', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    net.has.add(files[0]!.sha1);
    const replies = [
      { state: 'BUILDING' },
      { readyState: 'SOMETHING_NEW' },
      { state: 'READY', aliasAssigned: 1764500000000, alias: ['bookshop.vercel.app'] }
    ];
    net.intercept = (r) =>
      r.method === 'GET' && r.path === '/v13/deployments/dpl_1'
        ? { status: 200, json: { id: 'dpl_1', name: 'bookshop', ...replies.shift() } }
        : undefined;
    expect(await adapterFor(net).deployFiles(TOKEN, request(files))).toEqual({ deployId: 'dpl_1', url: 'https://bookshop.vercel.app/' });
    expect(net.requests.filter((r) => r.path.endsWith('/cancel'))).toEqual([]);
  });

  it('ends at a failed state of any kind, without waiting for the deadline', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    net.has.add(files[0]!.sha1);
    net.intercept = (r) =>
      r.method === 'GET' && r.path === '/v13/deployments/dpl_1'
        ? { status: 200, json: { id: 'dpl_1', readyState: 'BUILD_ERROR', errorMessage: 'Output folder missing' } }
        : undefined;
    expect(await rejection(adapterFor(net, { deployMs: 60_000 }).deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('Output folder missing')
    });
  });

  it('takes the address from the project only from its production target, never a domain it merely has', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'index.html': 'hello' });
    net.has.add(files[0]!.sha1);
    net.intercept = (r) => {
      if (r.method === 'GET' && r.path === '/v13/deployments/dpl_1')
        return { status: 200, json: { id: 'dpl_1', name: 'bookshop', readyState: 'READY', aliasAssigned: true, alias: [] } };
      if (r.method === 'GET' && r.path === '/v9/projects/bookshop')
        return {
          status: 200,
          json: {
            id: 'prj_books',
            name: 'bookshop',
            targets: { production: { id: 'dpl_1', alias: [] } },
            alias: [{ domain: 'old.example', target: 'PRODUCTION' }]
          }
        };
      return undefined;
    };
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files)))).toMatchObject({ code: 'outcome-unknown' });
  });

  it('says a publish called off while its vercel.json is checked was called off', async () => {
    const net = fakeVercel();
    const ac = new AbortController();
    const { files } = filesOf({ 'index.html': 'hello', 'vercel.json': '{ broken' }, (path) => {
      if (path === 'vercel.json') ac.abort();
      return undefined;
    });
    expect(await rejection(adapterFor(net).deployFiles(TOKEN, request(files, { signal: ac.signal })))).toMatchObject({ code: 'cancelled' });
    expect(net.requests).toEqual([]);
  });

  it('stops every upload under way at the first refusal, and settles without waiting for them to time out', async () => {
    const net = fakeVercel();
    const { files } = filesOf({ 'a.html': 'a', 'b.html': 'b' });
    net.intercept = (r) =>
      r.path !== '/v2/files'
        ? undefined
        : r.digest === files[0]!.sha1
          ? { status: 413, json: { error: { code: 'file_too_large' } } }
          : 'hang';
    const started = Date.now();
    expect(await rejection(adapterFor(net, { concurrency: 2, uploadMs: 60_000 }).deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'failed'
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(net.requests.filter((r) => r.path === '/v13/deployments')).toHaveLength(1);
  });
});

describe('Vercel: a built website published end to end', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('lists, searches and deploys the build folder, vercel.json and a public/ folder in it, and keeps no secret', async () => {
    const root = mkdtempSync(join(tmpdir(), 'so-vercel-'));
    dirs.push(root);
    const put = (rel: string, text: string) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    };
    for (const [rel, text] of Object.entries(SITE)) put(rel, text);
    put('public/notes.txt', 'served at /public/notes.txt');
    put('api/data.js', 'export const data = 1;');
    put('package.json', '{"scripts":{"build":"rm -rf /"}}');
    const net = fakeVercel();
    const stages: Array<[string, number?, number?]> = [];
    const out = await deployBuilt({
      root,
      adapter: adapterFor(net),
      token: TOKEN,
      accountId: 'team_books',
      siteId: 'prj_books',
      secrets: [],
      signal: new AbortController().signal,
      stage: (s, d, t) => stages.push([s, d, t])
    });
    expect(out).toEqual({
      ok: true,
      outcome: { deployId: 'dpl_1', url: 'https://books.example/' },
      files: 8,
      digest: expect.stringMatching(/^[0-9a-f]{64}$/)
    });
    const sent = net.deployments.get('dpl_1')!.body as { files: { file: string }[]; projectSettings: { outputDirectory: string } };
    expect(sent.files.map((f) => f.file)).toEqual([
      'site/_app/immutable/app.js',
      'site/about/index.html',
      'site/api/data.js',
      'site/copy/index.html',
      'site/index.html',
      'site/package.json',
      'site/public/notes.txt',
      'vercel.json'
    ]);
    // Served from site/, so public/, api/ and package.json are files of the site rather than Vercel's conventions.
    expect(sent.projectSettings.outputDirectory).toBe('site');
    expect(deployedPath('vercel.json')).toBe('vercel.json');
    expect(deployedPath('about/vercel.json')).toBe('site/about/vercel.json');
    expect(stages[0]).toEqual(['upload', 0, 8]);
    expect(stages.at(-1)).toEqual(['upload', 8, 8]);
    expect(JSON.stringify(net.requests.map((r) => ({ ...r, auth: null, bytes: r.bytes?.toString('utf8') })))).not.toContain(TOKEN);
  });
});

const FN_CONFIG = JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.js', launcherType: 'Nodejs', framework: { slug: 'sveltekit' } });
const OUTPUT_CONFIG = JSON.stringify({ version: 3, routes: [{ handle: 'filesystem' }, { src: '/.*', dest: '/fn' }] });

/** A full site's build for Vercel, as serverArtifact hands it over: `over` replaces any file by its place in the output. */
function vercelArtifact(over: Record<string, string | null> = {}): ServerBuildArtifact {
  const output: Record<string, string | null> = {
    'static/index.html': '<!doctype html><title>Books</title>',
    'static/404.html': '<!doctype html><title>Not found</title>',
    'static/_app/immutable/app.js': 'console.log("app")',
    'functions/fn.func/.vc-config.json': FN_CONFIG,
    'functions/fn.func/index.js': 'export default { fetch: () => new Response(process.env.GREETING) };',
    'functions/fn.func/package.json': '{"type":"module"}',
    'config.json': OUTPUT_CONFIG,
    ...over
  };
  const part = (dir: string) => {
    const at = dir ? `${dir}/` : '';
    return filesOf(
      Object.fromEntries(
        Object.entries(output)
          .filter(([k, v]) => v !== null && (dir ? k.startsWith(at) : !k.includes('/')))
          .map(([k, v]) => [k.slice(at.length), v!])
      )
    ).files;
  };
  const links = filesOf({ 'api/hello.func': '../fn.func' }).files.map((f) => ({ ...f, link: true as const }));
  return {
    provider: 'vercel',
    assets: { dir: 'static', files: part('static') },
    server: { dir: 'functions', entries: ['fn.func/index.js'], files: part('functions'), links },
    config: { dir: '', files: part('') }
  };
}

function serverRequest(
  artifact: ServerBuildArtifact,
  over: Partial<ServerDeployRequest> = {}
): ServerDeployRequest & { progress: Array<[number, number]> } {
  const progress: Array<[number, number]> = [];
  return {
    accountId: 'team_books',
    siteId: 'prj_books',
    kind: 'site',
    artifact,
    signal: new AbortController().signal,
    onProgress: (d, t) => progress.push([d, t]),
    progress,
    ...over
  };
}

describe('Vercel: a full site', () => {
  it('declares full sites and their variables for a project', () => {
    expect(adapterFor(fakeVercel()).capabilities).toEqual({
      targets: { site: { modes: ['static', 'full'], env: true, domains: true, previews: true } }
    });
  });

  it('deploys the build as a prebuilt Build Output API folder, uploads what is missing, follows it to READY and returns the live address', async () => {
    const net = fakeVercel();
    const artifact = vercelArtifact();
    const req = serverRequest(artifact);
    const out = await adapterFor(net).deployServer!(TOKEN, req);
    expect(out).toEqual({ deployId: 'dpl_1', url: 'https://books.example/' });
    const creates = net.requests.filter((r) => r.method === 'POST' && r.path === '/v13/deployments');
    expect(creates).toHaveLength(2);
    for (const c of creates) {
      expect(Object.fromEntries(c.query)).toEqual({
        skipAutoDetectionConfirmation: '1',
        prebuilt: '1',
        forceNew: '1',
        teamId: 'team_books'
      });
      expect((c.json as { projectSettings?: unknown }).projectSettings).toBeUndefined();
      expect((c.json as { files: { mode?: number }[] }).files.filter((f) => f.mode !== undefined)).toHaveLength(1);
    }
    const body = net.deployments.get('dpl_1')!.body as {
      name: string;
      project: string;
      target: string;
      files: { file: string; sha: string; size: number; mode?: number }[];
      projectSettings?: unknown;
    };
    expect(body).toMatchObject({ name: 'bookshop', project: 'prj_books', target: 'production' });
    // Built already: the project's build settings are left as they are.
    expect(body.projectSettings).toBeUndefined();
    expect(body.files.map((f) => f.file).sort()).toEqual(
      [
        '.vercel/output/config.json',
        '.vercel/output/functions/api/hello.func',
        '.vercel/output/functions/fn.func/.vc-config.json',
        '.vercel/output/functions/fn.func/index.js',
        '.vercel/output/functions/fn.func/package.json',
        '.vercel/output/static/404.html',
        '.vercel/output/static/_app/immutable/app.js',
        '.vercel/output/static/index.html'
      ].sort()
    );
    // The function's second name goes as the link it is: its bytes the path it leads to, its mode a link's.
    const link = body.files.find((f) => f.file.endsWith('api/hello.func'))!;
    expect(link).toMatchObject({ sha: sha1('../fn.func'), size: '../fn.func'.length, mode: 0o120777 });
    expect(body.files.filter((f) => f.mode !== undefined)).toHaveLength(1);
    expect(net.uploads.map((u) => u.sha).sort()).toEqual([...new Set(body.files.map((f) => f.sha))].sort());
    expect(net.uploads.find((u) => u.sha === link.sha)!.bytes.toString('utf8')).toBe('../fn.func');
    expect(req.progress.at(-1)).toEqual([8, 8]);
    // Polled until it was ready and its domains pointed at it.
    expect(net.requests.filter((r) => r.method === 'GET' && r.path === '/v13/deployments/dpl_1').length).toBeGreaterThanOrEqual(2);
  });

  it('refuses, before anything is sent, a build Vercel could not run', async () => {
    const cases: Array<[string, ServerBuildArtifact, string]> = [
      ['no config.json', vercelArtifact({ 'config.json': null }), 'has no config.json'],
      ['another version', vercelArtifact({ 'config.json': '{"version":2}' }), 'config.json’s version is not 3'],
      ['config.json that is no JSON', vercelArtifact({ 'config.json': '{' }), 'config.json that is not valid JSON'],
      [
        'a function without its settings',
        vercelArtifact({ 'functions/fn.func/.vc-config.json': null }),
        'functions/fn.func without its .vc-config.json'
      ],
      [
        'a handler that is not there',
        vercelArtifact({ 'functions/fn.func/index.js': null }),
        'whose handler index.js is not among its files'
      ],
      [
        'settings naming no runtime',
        vercelArtifact({ 'functions/fn.func/.vc-config.json': '{"handler":"index.js"}' }),
        'names no runtime or handler'
      ],
      [
        'settings naming no handler',
        vercelArtifact({ 'functions/fn.func/.vc-config.json': '{"runtime":"nodejs22.x"}' }),
        'names no runtime or handler'
      ],
      ['config.json that is no object', vercelArtifact({ 'config.json': '[3]' }), 'config.json that is not a JSON object'],
      ['links and no function', { ...vercelArtifact(), server: { ...vercelArtifact().server, files: [] } }, 'has no functions'],
      // Server code where Vercel would serve it to anyone, said as a server file of a part with no folder.
      [
        'server code among the served files',
        {
          ...vercelArtifact(),
          server: {
            ...vercelArtifact().server,
            dir: '',
            files: [
              ...vercelArtifact().server.files.map((f) => ({ ...f, path: `functions/${f.path}` })),
              ...filesOf({ 'static/server.mjs': 'export const db = 1;' }).files
            ],
            links: []
          }
        },
        'has static/server.mjs where Vercel would not read it'
      ],
      [
        'the host’s settings among the served files',
        {
          ...vercelArtifact(),
          config: { dir: '', files: [...vercelArtifact().config.files, ...filesOf({ 'static/settings.json': '{}' }).files] }
        },
        'has static/settings.json where'
      ],
      [
        'a server link among the served files',
        {
          ...vercelArtifact(),
          server: {
            ...vercelArtifact().server,
            dir: '',
            files: vercelArtifact().server.files.map((f) => ({ ...f, path: `functions/${f.path}` })),
            links: filesOf({ 'static/fn.func': '../functions/fn.func' }).files.map((f) => ({ ...f, link: true as const }))
          }
        },
        'has static/fn.func where'
      ],
      [
        'a served file among the functions',
        { ...vercelArtifact(), assets: { dir: '', files: filesOf({ 'functions/page.html': 'x' }).files } },
        'has functions/page.html where'
      ],
      [
        'a link to a folder with no function',
        {
          ...vercelArtifact({ 'functions/shared/readme.txt': 'notes' }),
          server: {
            ...vercelArtifact({ 'functions/shared/readme.txt': 'notes' }).server,
            links: filesOf({ 'api/hello.func': '../shared' }).files.map((f) => ({ ...f, link: true as const }))
          }
        },
        'a link that does not lead to one of its functions'
      ],
      ['no functions', { ...vercelArtifact(), server: { dir: 'functions', entries: [], files: [], links: [] } }, 'has no functions'],
      ['a file outside the output', vercelArtifact({ 'builds.json': '{}' }), 'has builds.json, which is no part'],
      [
        'a link that is no function',
        {
          ...vercelArtifact(),
          server: {
            ...vercelArtifact().server,
            links: filesOf({ 'api/hello.func/x': '../fn.func' }).files.map((f) => ({ ...f, link: true as const }))
          }
        },
        'a link that is not a function'
      ]
    ];
    for (const [what, artifact, message] of cases) {
      const net = fakeVercel();
      const e = await rejection(adapterFor(net).deployServer!(TOKEN, serverRequest(artifact)));
      expect(e, what).toMatchObject({ code: 'failed', message: expect.stringContaining(message) });
      expect(net.requests, what).toEqual([]);
    }
    const net = fakeVercel();
    expect(
      await rejection(adapterFor(net).deployServer!(TOKEN, serverRequest({ ...vercelArtifact(), provider: 'netlify' })))
    ).toMatchObject({ code: 'failed', message: expect.stringContaining('not built for Vercel') });
    expect(await rejection(adapterFor(net).deployServer!(TOKEN, serverRequest(vercelArtifact(), { kind: 'worker' })))).toMatchObject({
      code: 'unsupported-target'
    });
    expect(net.requests).toEqual([]);
  });

  it('says a team out of the token’s scope, a build Vercel refused, functions it could not set up, and a plan limit, without the token', async () => {
    const scoped = fakeVercel();
    scoped.intercept = (r) =>
      r.path === '/v9/projects/prj_books'
        ? { status: 403, json: { error: { code: 'forbidden', message: `Not authorized: ${TOKEN}` } } }
        : undefined;
    const scope = await rejection(adapterFor(scoped).deployServer!(TOKEN, serverRequest(vercelArtifact())));
    expect(scope).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('scope may not include this team') });
    expect(scope.message).not.toContain(TOKEN);
    expect(scoped.requests.some((r) => r.path === '/v13/deployments')).toBe(false);

    const refused = fakeVercel();
    refused.intercept = (r) =>
      r.method === 'POST' && r.path === '/v13/deployments'
        ? { status: 400, json: { error: { code: 'bad_request', message: 'Invalid runtime "nodejs9.x" in functions/fn.func' } } }
        : undefined;
    expect(await rejection(adapterFor(refused).deployServer!(TOKEN, serverRequest(vercelArtifact())))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/did not accept the website’s server build.*Invalid runtime/)
    });

    const broken = fakeVercel();
    broken.finish = 'ERROR';
    const failed = await rejection(adapterFor(broken).deployServer!(TOKEN, serverRequest(vercelArtifact())));
    expect(failed).toMatchObject({ code: 'failed', message: expect.stringContaining('could not set up the website’s server functions') });
    expect(failed.message).toContain('The deployment could not be prepared');
    // What Vercel said is left out when it holds any of the token.
    const echoing = fakeVercel();
    echoing.intercept = (r) =>
      r.method === 'POST' && r.path === '/v13/deployments'
        ? { status: 400, json: { error: { code: 'bad_request', message: `Bad function for ${TOKEN}` } } }
        : undefined;
    const echoed = await rejection(adapterFor(echoing).deployServer!(TOKEN, serverRequest(vercelArtifact())));
    expect(echoed.message).toContain('did not accept');
    expect(echoed.message).not.toContain(TOKEN.slice(4, 20));

    const plan = fakeVercel();
    plan.intercept = (r) =>
      r.method === 'POST' && r.path === '/v13/deployments'
        ? { status: 402, json: { error: { code: 'payment_required', message: 'Functions need a paid plan' } } }
        : undefined;
    expect(await rejection(adapterFor(plan).deployServer!(TOKEN, serverRequest(vercelArtifact())))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('team’s plan or its limits')
    });
  });

  it('calls off before anything is sent', async () => {
    const net = fakeVercel();
    const ctl = new AbortController();
    ctl.abort();
    expect(await rejection(adapterFor(net).deployServer!(TOKEN, serverRequest(vercelArtifact(), { signal: ctl.signal })))).toMatchObject({
      code: 'cancelled'
    });
    expect(net.requests).toEqual([]);
  });
});

describe('Vercel: production environment variables', () => {
  const TARGET: EnvTarget = { accountId: 'team_books', kind: 'site', siteId: 'prj_books' };
  const VALUE = 'postgres://live-user:Sup3rSecretPassw0rd@db.example/books';
  const withEnvs = () => {
    const net = fakeVercel();
    net.envs.prj_books = [
      { id: 'env_a', key: 'API_KEY', value: 'old-api-key-value', type: 'encrypted', target: ['production'] },
      { id: 'env_b', key: 'PREVIEW_ONLY', value: 'p', type: 'encrypted', target: ['preview'] },
      { id: 'env_c', key: 'BRANCH_ONLY', value: 'b', type: 'encrypted', target: ['production'], gitBranch: 'staging' },
      { id: 'env_d', key: 'SHARED', value: 'shared-old', type: 'encrypted', target: ['production', 'preview', 'development'] },
      { id: 'env_e', key: 'UNASKED', value: 'u', type: 'sensitive', target: ['production'] },
      { id: 'env_f', key: 'AS_STRING', value: 's', type: 'encrypted', target: 'production' as unknown as string[] },
      { id: 'env_g', key: 'CUSTOM_ONLY', value: 'c', type: 'encrypted', target: [], customEnvironmentIds: ['env_staging'] },
      { id: 'env_h', key: 'WITH_CUSTOM', value: 'w', type: 'encrypted', target: ['production'], customEnvironmentIds: ['env_staging'] },
      { id: 'env_i', key: 'VERCEL_URL', value: 'v', type: 'system', target: ['production'] }
    ];
    return net;
  };
  const mutations = (net: ReturnType<typeof fakeVercel>) => net.requests.filter((r) => r.method !== 'GET');

  it('names which of the asked names production has, across pages, never asking for a value', async () => {
    const net = withEnvs();
    net.envPerPage = 2;
    const names = await adapterFor(net).listEnv!(TOKEN, TARGET, [
      'SHARED',
      'API_KEY',
      'PREVIEW_ONLY',
      'BRANCH_ONLY',
      'MISSING',
      'AS_STRING',
      'CUSTOM_ONLY',
      'WITH_CUSTOM',
      'VERCEL_URL'
    ]);
    expect(names).toEqual(['SHARED', 'API_KEY', 'AS_STRING', 'WITH_CUSTOM', 'VERCEL_URL']);
    const reads = net.requests.filter((r) => r.path === '/v10/projects/prj_books/env');
    expect(reads.map((r) => `${r.query}`)).toEqual([
      'decrypt=false&teamId=team_books',
      'decrypt=false&until=2&teamId=team_books',
      'decrypt=false&until=4&teamId=team_books',
      'decrypt=false&until=6&teamId=team_books',
      'decrypt=false&until=8&teamId=team_books'
    ]);
    expect(mutations(net)).toEqual([]);
  });

  it('refuses a list whose pages do not move on, rather than reading it as cut short', async () => {
    const net = withEnvs();
    net.intercept = (r) =>
      r.path === '/v10/projects/prj_books/env'
        ? { status: 200, json: { envs: [{ id: 'env_a', key: 'API_KEY', target: ['production'] }], pagination: { next: 7 } } }
        : undefined;
    expect(await rejection(adapterFor(net).listEnv!(TOKEN, TARGET, ['API_KEY']))).toMatchObject({ code: 'failed' });
    // Refused at the first page that does not move on, not at the page limit.
    expect(net.requests.filter((r) => r.path === '/v10/projects/prj_books/env')).toHaveLength(2);
    // A pagination Vercel said in a shape not known here is not read as the end of the list.
    const odd = withEnvs();
    odd.intercept = (r) => (r.path === '/v10/projects/prj_books/env' ? { status: 200, json: { envs: [], pagination: 'more' } } : undefined);
    expect(await rejection(adapterFor(odd).listEnv!(TOKEN, TARGET, ['API_KEY']))).toMatchObject({ code: 'failed' });
  });

  it('sets a new variable as sensitive, for production alone', async () => {
    const net = withEnvs();
    await adapterFor(net).setEnv!(TOKEN, TARGET, 'DATABASE_URL', VALUE);
    const writes = mutations(net);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      method: 'POST',
      path: '/v10/projects/prj_books/env',
      json: { key: 'DATABASE_URL', value: VALUE, type: 'sensitive', target: ['production'] }
    });
    expect(writes[0]!.query.get('upsert')).toBeNull();
    expect(net.envs.prj_books!.find((e) => e.key === 'DATABASE_URL')).toMatchObject({ value: VALUE, target: ['production'] });
  });

  it('replaces production’s own variable in place, keeping its type', async () => {
    const net = withEnvs();
    await adapterFor(net).setEnv!(TOKEN, TARGET, 'API_KEY', VALUE);
    expect(mutations(net)).toEqual([
      expect.objectContaining({ method: 'PATCH', path: '/v9/projects/prj_books/env/env_a', json: { value: VALUE, target: ['production'] } })
    ]);
    expect(net.envs.prj_books!.find((e) => e.id === 'env_a')).toMatchObject({ value: VALUE, type: 'encrypted', target: ['production'] });
    // A Git branch's record of the same name is not production's own.
    net.requests.length = 0;
    await adapterFor(net).setEnv!(TOKEN, TARGET, 'BRANCH_ONLY', VALUE);
    expect(mutations(net)).toEqual([
      expect.objectContaining({ method: 'POST', json: { key: 'BRANCH_ONLY', value: VALUE, type: 'sensitive', target: ['production'] } })
    ]);
  });

  it('writes nothing to a variable production shares with other environments, one Vercel provides, or one it cannot read', async () => {
    for (const name of ['SHARED', 'WITH_CUSTOM']) {
      const net = withEnvs();
      // Found on whichever page it is on.
      net.envPerPage = 1;
      const e = await rejection(adapterFor(net).setEnv!(TOKEN, TARGET, name, VALUE));
      expect(e, name).toMatchObject({ code: 'unsupported-target', message: expect.stringContaining('together with Preview') });
      expect(mutations(net), name).toEqual([]);
    }
    const twice = withEnvs();
    twice.envs.prj_books!.push({ id: 'env_z', key: 'API_KEY', value: 'other', type: 'encrypted', target: ['production'] });
    expect(await rejection(adapterFor(twice).setEnv!(TOKEN, TARGET, 'API_KEY', VALUE))).toMatchObject({ code: 'unsupported-target' });
    const system = withEnvs();
    expect(await rejection(adapterFor(system).setEnv!(TOKEN, TARGET, 'VERCEL_URL', VALUE))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('provides this variable itself')
    });
    const odd = withEnvs();
    odd.envs.prj_books!.push({ id: 'env_y', key: 'ODD', value: 'o', type: 'encrypted', target: [7] as unknown as string[] });
    expect(await rejection(adapterFor(odd).setEnv!(TOKEN, TARGET, 'ODD', VALUE))).toMatchObject({ code: 'failed' });
    const unnamed = withEnvs();
    unnamed.envs.prj_books!.push({ id: '', key: 'NO_ID', value: 'n', type: 'encrypted', target: ['production'] });
    expect(await rejection(adapterFor(unnamed).setEnv!(TOKEN, TARGET, 'NO_ID', VALUE))).toMatchObject({ code: 'failed' });
    for (const net of [twice, system, odd, unnamed]) expect(mutations(net)).toEqual([]);
  });

  it('settles a write Vercel may have taken as unknown, and one it changed meanwhile as nothing set', async () => {
    const cases: Array<[string, string, (r: Req) => Reply | undefined, string, string?]> = [
      [
        'an error once it was sent',
        'DATABASE_URL',
        (r) => (r.method === 'POST' ? { status: 503, json: { error: { code: 'internal', message: VALUE } } } : undefined),
        'outcome-unknown'
      ],
      [
        'an answer that confirms nothing',
        'DATABASE_URL',
        (r) => (r.method === 'POST' ? { status: 201, json: { created: [], failed: [] } } : undefined),
        'outcome-unknown'
      ],
      [
        'an answer that says both',
        'DATABASE_URL',
        (r) =>
          r.method === 'POST'
            ? { status: 201, json: { created: [{ key: 'DATABASE_URL' }], failed: [{ error: { code: 'x' } }] } }
            : undefined,
        'outcome-unknown'
      ],
      [
        'a replacement answered for another record',
        'API_KEY',
        (r) => (r.method === 'PATCH' ? { status: 200, json: { id: 'env_other', key: 'API_KEY' } } : undefined),
        'outcome-unknown'
      ],
      [
        'a replacement answered for another name',
        'API_KEY',
        (r) => (r.method === 'PATCH' ? { status: 200, json: { id: 'env_a', key: 'OTHER_KEY' } } : undefined),
        'outcome-unknown'
      ],
      [
        'a replacement Vercel limited: not tried again',
        'API_KEY',
        (r) => (r.method === 'PATCH' ? { status: 429, headers: { 'retry-after': '0' } } : undefined),
        'failed'
      ],
      [
        'an answer whose refusals cannot be read',
        'DATABASE_URL',
        (r) => (r.method === 'POST' ? { status: 201, json: { created: [{ key: 'DATABASE_URL' }], failed: { error: 'x' } } } : undefined),
        'outcome-unknown'
      ],
      [
        'a record deleted since it was read',
        'API_KEY',
        (r) => (r.method === 'PATCH' ? { status: 404, json: { error: { code: 'not_found', message: 'gone' } } } : undefined),
        'failed',
        'changed at Vercel'
      ],
      [
        'a variable made since they were read, refused as Vercel refuses one',
        'DATABASE_URL',
        (r) =>
          r.method === 'POST' ? { status: 403, json: { error: { code: 'ENV_ALREADY_EXISTS', message: `exists: ${VALUE}` } } } : undefined,
        'failed',
        'changed at Vercel'
      ]
    ];
    for (const [what, name, intercept, code, message] of cases) {
      const net = withEnvs();
      net.intercept = intercept;
      const e = await rejection(adapterFor(net).setEnv!(TOKEN, TARGET, name, VALUE));
      expect(e, what).toMatchObject({ code, ...(message ? { message: expect.stringContaining(message) } : {}) });
      expect(e.message, what).not.toContain(VALUE);
      expect(mutations(net), what).toHaveLength(1);
    }
    // Called off while the write is under way: it may have reached Vercel.
    const hung = withEnvs();
    const ctl = new AbortController();
    hung.intercept = (r) => {
      if (r.method !== 'POST') return undefined;
      queueMicrotask(() => ctl.abort());
      return 'hang';
    };
    expect(await rejection(adapterFor(hung).setEnv!(TOKEN, TARGET, 'DATABASE_URL', VALUE, ctl.signal))).toMatchObject({
      code: 'outcome-unknown'
    });
  });

  it('says a refusal, a write the token may not make, a lost answer and a call-off, never with the value or the token', async () => {
    const errors: HostingError[] = [];
    // Refused in a 201's answer.
    const batch = withEnvs();
    batch.intercept = (r) =>
      r.method === 'POST' && r.path.endsWith('/env')
        ? {
            status: 201,
            json: {
              created: [],
              failed: [{ error: { code: `bad_value_${VALUE}`, message: `Value ${VALUE} is too long`, key: 'DATABASE_URL' } }]
            }
          }
        : undefined;
    errors.push(await rejection(adapterFor(batch).setEnv!(TOKEN, TARGET, 'DATABASE_URL', VALUE)));
    expect(errors.at(-1)).toMatchObject({ code: 'failed', message: expect.stringContaining('did not set the variable') });
    // Refused outright, quoting the value.
    const conflict = withEnvs();
    conflict.intercept = (r) =>
      r.method === 'POST' && r.path.endsWith('/env')
        ? { status: 400, json: { error: { code: 'ENV_CONFLICT', message: `value ${VALUE} exists` } } }
        : undefined;
    errors.push(await rejection(adapterFor(conflict).setEnv!(TOKEN, TARGET, 'DATABASE_URL', VALUE)));
    expect(errors.at(-1)).toMatchObject({ code: 'failed' });
    // A role or token scope that may read but not write.
    const role = withEnvs();
    role.intercept = (r) =>
      r.method === 'PATCH' ? { status: 403, json: { error: { code: 'forbidden', message: `You cannot set ${VALUE}` } } } : undefined;
    errors.push(await rejection(adapterFor(role).setEnv!(TOKEN, TARGET, 'API_KEY', VALUE)));
    expect(errors.at(-1)).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('environment variables') });
    // The write took effect but its answer was lost: asked once, and said as unknown.
    const lost = withEnvs();
    lost.intercept = (r) => (r.method === 'POST' && r.path.endsWith('/env') ? 'lost' : undefined);
    errors.push(await rejection(adapterFor(lost).setEnv!(TOKEN, TARGET, 'DATABASE_URL', VALUE)));
    expect(errors.at(-1)).toMatchObject({ code: 'outcome-unknown' });
    expect(mutations(lost)).toHaveLength(1);
    expect(lost.envs.prj_books!.some((e) => e.key === 'DATABASE_URL')).toBe(true);
    // A team the token cannot reach, before anything is written.
    const team = withEnvs();
    errors.push(await rejection(adapterFor(team).setEnv!(TOKEN, { ...TARGET, accountId: 'team_gone' }, 'DATABASE_URL', VALUE)));
    expect(errors.at(-1)).toMatchObject({ code: 'auth-rejected' });
    expect(mutations(team)).toEqual([]);
    // Called off before anything is written.
    const off = withEnvs();
    const ctl = new AbortController();
    ctl.abort();
    errors.push(await rejection(adapterFor(off).setEnv!(TOKEN, TARGET, 'DATABASE_URL', VALUE, ctl.signal)));
    expect(errors.at(-1)).toMatchObject({ code: 'cancelled' });
    expect(mutations(off)).toEqual([]);
    for (const e of errors) {
      expect(`${e.message} ${e.code}`).not.toContain(VALUE);
      expect(`${e.message} ${e.code}`).not.toContain('Sup3rSecret');
      expect(e.message).not.toContain(TOKEN);
    }
  });

  it('removes production’s own variable by its record, leaving a preview’s or a branch’s record of the name', async () => {
    const net = withEnvs();
    net.envs.prj_books!.push(
      { id: 'env_p', key: 'API_KEY', value: 'preview-key', type: 'encrypted', target: ['preview'] },
      { id: 'env_q', key: 'API_KEY', value: 'branch-key', type: 'encrypted', target: ['production'], gitBranch: 'staging' }
    );
    net.envPerPage = 2;
    expect(await adapterFor(net).removeEnv!(TOKEN, TARGET, 'API_KEY')).toBeUndefined();
    expect(mutations(net)).toEqual([expect.objectContaining({ method: 'DELETE', path: '/v9/projects/prj_books/env/env_a' })]);
    expect(mutations(net)[0]!.query.get('teamId')).toBe('team_books');
    expect(net.envs.prj_books!.filter((e) => e.key === 'API_KEY').map((e) => e.id)).toEqual(['env_p', 'env_q']);
    expect(await adapterFor(net).listEnv!(TOKEN, TARGET, ['API_KEY'])).toEqual([]);
  });

  it('removes nothing that production does not have, and counts it as removed already', async () => {
    for (const name of ['MISSING', 'PREVIEW_ONLY', 'BRANCH_ONLY']) {
      const net = withEnvs();
      expect(await adapterFor(net).removeEnv!(TOKEN, TARGET, name), name).toBeUndefined();
      expect(mutations(net), name).toEqual([]);
    }
  });

  it('removes nothing production shares with other environments, one Vercel provides, or one it cannot read', async () => {
    for (const name of ['SHARED', 'WITH_CUSTOM']) {
      const net = withEnvs();
      const e = await rejection(adapterFor(net).removeEnv!(TOKEN, TARGET, name));
      expect(e, name).toMatchObject({
        code: 'unsupported-target',
        message: expect.stringContaining('removing it would take it from them too')
      });
      expect(mutations(net), name).toEqual([]);
    }
    const twice = withEnvs();
    twice.envs.prj_books!.push({ id: 'env_z', key: 'API_KEY', value: 'other', type: 'encrypted', target: ['production'] });
    expect(await rejection(adapterFor(twice).removeEnv!(TOKEN, TARGET, 'API_KEY'))).toMatchObject({ code: 'unsupported-target' });
    const system = withEnvs();
    expect(await rejection(adapterFor(system).removeEnv!(TOKEN, TARGET, 'VERCEL_URL'))).toMatchObject({
      code: 'failed',
      remedy: true,
      message: expect.stringContaining('provides this variable itself, so it cannot be removed')
    });
    const odd = withEnvs();
    odd.envs.prj_books!.push({ id: 'env_y', key: 'ODD', value: 'o', type: 'encrypted', target: [7] as unknown as string[] });
    expect(await rejection(adapterFor(odd).removeEnv!(TOKEN, TARGET, 'ODD'))).toMatchObject({ code: 'failed' });
    const unnamed = withEnvs();
    unnamed.envs.prj_books!.push({ id: '', key: 'NO_ID', value: 'n', type: 'encrypted', target: ['production'] });
    expect(await rejection(adapterFor(unnamed).removeEnv!(TOKEN, TARGET, 'NO_ID'))).toMatchObject({ code: 'failed' });
    for (const net of [twice, system, odd, unnamed]) expect(mutations(net)).toEqual([]);
  });

  it('settles a record gone since it was read as removed, one made in its place as changed, and a lost answer as unknown', async () => {
    // Deleted at Vercel between the read and the removal: nothing production reads is left, so it is done.
    const gone = withEnvs();
    gone.intercept = (r) => {
      if (r.method !== 'DELETE') return undefined;
      gone.envs.prj_books = gone.envs.prj_books!.filter((e) => e.id !== 'env_a');
      return undefined;
    };
    expect(await adapterFor(gone).removeEnv!(TOKEN, TARGET, 'API_KEY')).toBeUndefined();
    // Replaced at Vercel meanwhile by another record for production: that one is never removed unseen.
    const replaced = withEnvs();
    replaced.intercept = (r) => {
      if (r.method !== 'DELETE') return undefined;
      replaced.envs.prj_books = [
        ...replaced.envs.prj_books!.filter((e) => e.id !== 'env_a'),
        { id: 'env_new', key: 'API_KEY', value: 'new', type: 'encrypted', target: ['production'] }
      ];
      return undefined;
    };
    expect(await rejection(adapterFor(replaced).removeEnv!(TOKEN, TARGET, 'API_KEY'))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('changed at Vercel while it was being removed')
    });
    expect(replaced.envs.prj_books!.some((e) => e.id === 'env_new')).toBe(true);
    // An answer lost or a server error once it was sent: asked once, and said as unknown.
    for (const reply of ['lost', { status: 503, json: { error: { code: 'internal' } } }] as const) {
      const net = withEnvs();
      net.intercept = (r) => (r.method === 'DELETE' ? reply : undefined);
      expect(await rejection(adapterFor(net).removeEnv!(TOKEN, TARGET, 'API_KEY'))).toMatchObject({
        code: 'outcome-unknown',
        message: expect.stringContaining('may or may not still have it')
      });
      expect(mutations(net)).toHaveLength(1);
    }
    // A token that may read but not remove.
    const role = withEnvs();
    role.intercept = (r) => (r.method === 'DELETE' ? { status: 403, json: { error: { code: 'forbidden' } } } : undefined);
    expect(await rejection(adapterFor(role).removeEnv!(TOKEN, TARGET, 'API_KEY'))).toMatchObject({ code: 'auth-rejected' });
    // Called off before anything is sent.
    const off = withEnvs();
    const ctl = new AbortController();
    ctl.abort();
    expect(await rejection(adapterFor(off).removeEnv!(TOKEN, TARGET, 'API_KEY', ctl.signal))).toMatchObject({ code: 'cancelled' });
    expect(mutations(off)).toEqual([]);
  });

  it('reads and sets a project’s variables only', async () => {
    const net = withEnvs();
    expect(await rejection(adapterFor(net).listEnv!(TOKEN, { ...TARGET, kind: 'worker' }, ['API_KEY']))).toMatchObject({
      code: 'unsupported-target'
    });
    expect(await rejection(adapterFor(net).listEnv!(TOKEN, { ...TARGET, siteId: 'prj_gone' }, ['API_KEY']))).toMatchObject({
      code: 'not-found'
    });
    expect(await rejection(adapterFor(net).setEnv!(TOKEN, { ...TARGET, kind: 'worker' }, 'API_KEY', VALUE))).toMatchObject({
      code: 'unsupported-target'
    });
    expect(await rejection(adapterFor(net).setEnv!(TOKEN, { ...TARGET, siteId: 'prj_gone' }, 'API_KEY', VALUE))).toMatchObject({
      code: 'not-found'
    });
    expect(await rejection(adapterFor(net).removeEnv!(TOKEN, { ...TARGET, kind: 'worker' }, 'API_KEY'))).toMatchObject({
      code: 'unsupported-target'
    });
    expect(await rejection(adapterFor(net).removeEnv!(TOKEN, { ...TARGET, siteId: 'prj_gone' }, 'API_KEY'))).toMatchObject({
      code: 'not-found'
    });
    net.requests.length = 0;
    expect(await adapterFor(net).listEnv!(TOKEN, TARGET, [])).toEqual([]);
    expect(net.requests).toEqual([]);
  });
});

describe('Vercel: a full site’s build published end to end', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  /** A staged project holding adapter-vercel's output, with a function's second name as a real link. */
  function staged(link = '../fn.func') {
    const within = mkdtempSync(join(tmpdir(), 'so-vercel-full-'));
    dirs.push(within);
    const root = join(within, '.vercel/output');
    const put = (rel: string, text: string) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    };
    put('config.json', OUTPUT_CONFIG);
    put('static/index.html', '<!doctype html><title>Books</title>');
    put('functions/fn.func/.vc-config.json', FN_CONFIG);
    put('functions/fn.func/index.js', 'export default {};');
    mkdirSync(join(root, 'functions/api'), { recursive: true });
    symlinkSync(link, join(root, 'functions/api/hello.func'));
    const build: StagedServerBuild = {
      provider: 'vercel',
      root,
      assets: { dir: 'static', files: ['index.html'] },
      server: {
        dir: 'functions',
        entries: ['fn.func/index.js'],
        files: ['fn.func/.vc-config.json', 'fn.func/index.js'],
        links: ['api/hello.func']
      },
      config: { dir: '', files: ['config.json'] }
    };
    return { within, root, build };
  }
  const publish = (net: ReturnType<typeof fakeVercel>, s: ReturnType<typeof staged>, secrets: string[] = []) =>
    deployBuilt({
      root: s.root,
      server: { build: s.build, within: s.within, kind: 'site' },
      adapter: adapterFor(net),
      token: TOKEN,
      accountId: 'team_books',
      siteId: 'prj_books',
      secrets,
      signal: new AbortController().signal,
      stage: () => undefined
    });

  it('lists the function’s link as a link, and deploys it with its files, a program it runs still one to run', async () => {
    const net = fakeVercel();
    const s = staged();
    writeFileSync(join(s.root, 'functions/fn.func/tool'), '#!/bin/sh\necho hi\n');
    chmodSync(join(s.root, 'functions/fn.func/tool'), 0o755);
    s.build.server.files = [...s.build.server.files, 'fn.func/tool'];
    expect(await publish(net, s)).toEqual({
      ok: true,
      outcome: { deployId: 'dpl_1', url: 'https://books.example/' },
      files: 6,
      digest: expect.stringMatching(/^[0-9a-f]{64}$/)
    });
    const body = net.deployments.get('dpl_1')!.body as { files: { file: string; mode?: number }[] };
    expect(body.files.find((f) => f.file === '.vercel/output/functions/api/hello.func')).toMatchObject({ mode: 0o120777 });
    // Windows keeps no bit to run a file by.
    if (process.platform !== 'win32')
      expect(body.files.find((f) => f.file === '.vercel/output/functions/fn.func/tool')).toMatchObject({ mode: 0o100755 });
    expect(body.files.find((f) => f.file === '.vercel/output/functions/fn.func/index.js')!.mode).toBeUndefined();
    expect(net.uploads.some((u) => u.bytes.toString('utf8') === '../fn.func')).toBe(true);
  });

  it('refuses, before anything is sent, a link out of the server’s folder, to a folder none of its files are in, or to itself', async () => {
    // `../../fn.func` and `/../fn.func` lead to the function only if a step out of the folder, or a path from the root,
    // were read as staying in it.
    for (const link of [
      '../../fn.func',
      '/../fn.func',
      '../../static',
      '../nothing.func',
      '/tmp',
      '../missing/../fn.func',
      './../fn.func'
    ]) {
      const net = fakeVercel();
      const out = await publish(net, staged(link));
      expect(out, link).toMatchObject({
        ok: false,
        code: 'failed',
        message: expect.stringContaining('a link that does not lead to a folder of its own server code')
      });
      expect(net.requests, link).toEqual([]);
    }
  });

  it('refuses a link to a folder it is in, and one changed after it was checked', async () => {
    const s = staged();
    // fn.func/alias.func → ../fn.func is the function folder it is in, which holds listed files: only that refuses it.
    symlinkSync('../fn.func', join(s.root, 'functions/fn.func/alias.func'));
    const looped = await publish(fakeVercel(), {
      ...s,
      build: { ...s.build, server: { ...s.build.server, links: ['fn.func/alias.func'] } }
    });
    expect(looped).toMatchObject({ ok: false, message: expect.stringContaining('fn.func/alias.func, a link that does not lead') });

    const moved = staged();
    mkdirSync(join(moved.root, 'functions/other.func'));
    const net = fakeVercel();
    net.intercept = (r) => {
      // Pointed elsewhere once it was listed, before its upload.
      if (r.method === 'POST' && r.path === '/v13/deployments' && !r.query.has('done')) {
        rmSync(join(moved.root, 'functions/api/hello.func'));
        symlinkSync('../other.func', join(moved.root, 'functions/api/hello.func'));
      }
      return undefined;
    };
    expect(await publish(net, moved)).toMatchObject({
      ok: false,
      message: expect.stringContaining('changed after the website was checked')
    });
    expect(net.deployments.size).toBe(0);
  });

  it('refuses a link listed that is not one, and a link holding a secret', async () => {
    const s = staged();
    rmSync(join(s.root, 'functions/api/hello.func'));
    mkdirSync(join(s.root, 'functions/api/hello.func'));
    const net = fakeVercel();
    expect(await publish(net, s)).toMatchObject({ ok: false, message: expect.stringContaining('which is not a link') });
    const secret = 'a-saved-secret-0123456789';
    const leaky = staged(`../fn.func/${secret}`);
    expect(await publish(fakeVercel(), leaky, [secret])).toMatchObject({
      ok: false,
      code: 'secret',
      message: expect.not.stringContaining(secret)
    });
  });
});

describe('Vercel: previews (#3882)', () => {
  /** The project's live site, as Vercel names it once something is live there. */
  const liveAt = (net: ReturnType<typeof fakeVercel>, id: string) => {
    const project = net.projects.team_books![0]! as { targets: { production: Record<string, unknown> } };
    project.targets.production.id = id;
  };

  it('makes a new deployment for no target, at its own address, and moves none of the project’s domains', async () => {
    const net = fakeVercel();
    liveAt(net, 'dpl_live');
    const before = JSON.stringify(net.projects);
    const made = await adapterFor(net).deployFiles(TOKEN, request(filesOf(SITE).files, { preview: true }));
    expect(made).toEqual({ deployId: 'dpl_1', url: 'https://bookshop-abc123-sam.vercel.app/' });
    const create = net.requests.find((r) => r.method === 'POST' && r.path === '/v13/deployments')!;
    expect(create.json).not.toHaveProperty('target');
    // A deployment of its own, never one Vercel already has (which discarding would take from another).
    expect(create.query.get('forceNew')).toBe('1');
    // Ready is enough: no domain is waited for, and nothing of the project changed.
    expect(net.deployments.get('dpl_1')!.aliasAssigned).toBe(false);
    expect(JSON.stringify(net.projects)).toBe(before);
  });

  it('makes no preview of a project with nothing live, which Vercel would make its live site', async () => {
    const net = fakeVercel();
    const e = await rejection(adapterFor(net).deployFiles(TOKEN, request(filesOf(SITE).files, { preview: true })));
    expect(e.message).toBe(PREVIEW_FIRST);
    expect(net.requests.some((r) => r.method === 'POST')).toBe(false);
  });

  it('says a preview Vercel made for the live site is live, never a preview', async () => {
    const net = fakeVercel();
    liveAt(net, 'dpl_live');
    // Vercel's own answer says production, though the request named no target.
    net.intercept = (req) => {
      const d = net.deployments.get('dpl_1');
      if (req.method === 'GET' && req.path === '/v13/deployments/dpl_1' && d) d.body = { ...d.body, target: 'production' };
      return undefined;
    };
    const e = await rejection(adapterFor(net).deployFiles(TOKEN, request(filesOf(SITE).files, { preview: true })));
    expect(e.code).toBe('failed');
    expect(e.live).toBe(true);
    expect(net.requests.find((r) => r.method === 'POST' && r.path === '/v13/deployments')!.json).not.toHaveProperty('target');
  });

  it('removes a preview of the project, once, and never one made for the live site, another project’s, or what is live', async () => {
    const net = fakeVercel();
    liveAt(net, 'dpl_live');
    const a = adapterFor(net);
    await a.deployFiles(TOKEN, request(filesOf(SITE).files, { preview: true }));
    const target = { accountId: 'team_books', kind: 'site' as const, siteId: 'prj_books' };
    await a.discardPreview!(TOKEN, target, 'dpl_1');
    expect(net.deployments.get('dpl_1')!.deleted).toBe(true);
    expect(net.requests.filter((r) => r.method === 'DELETE').map((r) => `${r.path}?${r.query}`)).toEqual([
      '/v13/deployments/dpl_1?teamId=team_books'
    ]);
    // Gone already: done.
    await a.discardPreview!(TOKEN, target, 'dpl_1');
    expect(net.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1);

    // One made for the live site.
    await a.deployFiles(TOKEN, request(filesOf(SITE).files));
    expect((await rejection(a.discardPreview!(TOKEN, target, 'dpl_2'))).code).toBe('failed');
    // Another project's.
    await a.deployFiles(TOKEN, request(filesOf(SITE).files, { preview: true }));
    expect((await rejection(a.discardPreview!(TOKEN, { ...target, siteId: 'prj_draft' }, 'dpl_3'))).code).toBe('failed');
    // Given one of the live site's domains by hand at Vercel.
    net.deployments.get('dpl_3')!.aliases = ['books.example'];
    expect((await rejection(a.discardPreview!(TOKEN, target, 'dpl_3'))).code).toBe('failed');
    // Nor one a domain of the author's was pointed at since, which only its list of aliases says.
    net.deployments.get('dpl_3')!.aliases = undefined;
    net.deployments.get('dpl_3')!.assigned = ['staging.books.example'];
    expect((await rejection(a.discardPreview!(TOKEN, target, 'dpl_3'))).message).toContain('A domain of yours points at that deployment');
    net.deployments.get('dpl_3')!.assigned = undefined;
    // Nor one whose domains Vercel didn't give as a list.
    net.deployments.get('dpl_3')!.aliases = 'books.example' as never;
    expect((await rejection(a.discardPreview!(TOKEN, target, 'dpl_3'))).code).toBe('failed');
    expect(net.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1);
    net.deployments.get('dpl_3')!.aliases = undefined;
    // What the project serves, promoted at Vercel since.
    liveAt(net, 'dpl_3');
    expect((await rejection(a.discardPreview!(TOKEN, target, 'dpl_3'))).code).toBe('failed');
    expect(net.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1);
    expect([...net.deployments.values()].filter((d) => !d.deleted).map((d) => d.id)).toEqual(['dpl_2', 'dpl_3']);
  });

  it('says it can make previews of a project', () => {
    expect(adapterFor(fakeVercel()).capabilities.targets.site?.previews).toBe(true);
  });
});
