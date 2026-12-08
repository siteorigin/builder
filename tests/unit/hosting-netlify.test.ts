/**
 * Netlify's hosting adapter (#2495) against a fake Netlify API, with no live network: a token checked and refused, the
 * teams and their sites listed across pages, a site made with or without a name, and a digest deployment that sends
 * every file's SHA1, uploads only what Netlify says it needs, waits until it is ready and live, and returns where it is
 * served. Called off, cut off, refused, limited and slow deployments each end as what they can be known to be, and no
 * message ever holds the token.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createNetlifyAdapter,
  FORM_DETECTION_OFF,
  NETLIFY_API,
  netlifyVisitorAccess,
  type NetlifyAdapterOptions
} from '../../src/main/hosting/netlify';
import {
  HostingError,
  HostingUnreachable,
  type DeployFile,
  type DeployRequest,
  type ServerBuildArtifact,
  type ServerDeployRequest
} from '../../src/main/hosting/provider';
import type { ModuleScanner } from '../../src/main/hosting/netlify-build';
import { DeployListError, deployBuilt } from '../../src/main/hosting/publish';
import { ADAPTER_SERVER, BOOT, ENTRY, FUNCTION, netlifyArtifact, SERVER } from './fixtures/netlify-build';

const TOKEN = 'nfp_SecretNetlifyToken0123456789abcdef';
const sha1 = (b: Buffer | string) => createHash('sha1').update(b).digest('hex');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

interface Req {
  method: string;
  path: string;
  auth: string | null;
  json: unknown;
  bytes: Buffer | null;
}

type Reply = { status: number; json?: unknown; headers?: Record<string, string> } | 'lost' | 'hang' | 'cut-off';

/**
 * A Netlify API in memory: two teams, sites, and deployments that need the contents it does not have yet. `intercept`
 * answers a request in its place (a refusal, a lost answer, one that never comes); after a 'lost' reply the request
 * still took effect, as when an answer is lost on the way back.
 */
function fakeNetlify() {
  const requests: Req[] = [];
  const teams = [
    { id: 'acc_books', slug: 'bookshop-team', name: 'Bookshop team', type: 'team' },
    { id: 'acc_empty', slug: 'empty-team', name: 'No sites yet' }
  ];
  const sites: Record<string, unknown>[] = [
    {
      id: 'site_1',
      name: 'bookshop',
      account_id: 'acc_books',
      account_slug: 'bookshop-team',
      ssl_url: 'https://books.example',
      url: 'http://books.example'
    }
  ];
  /** Contents Netlify already has, by SHA1, and function bundles, by SHA256. */
  const has = new Set<string>();
  const hasFns = new Set<string>();
  const deploys = new Map<
    string,
    {
      id: string;
      siteId: string;
      files: Record<string, string>;
      functions?: Record<string, string>;
      functionsConfig?: unknown;
      state: string;
      required: string[];
      requiredFns: string[];
      polls: number;
      published_at: string | null;
      async: boolean;
      /** Whether the site had form detection on when the deployment was made (#2991). */
      formDetection?: boolean;
      /** A draft (#3882): made ready at its own address, and never published. */
      draft?: boolean;
    }
  >();
  /** The variables set on site_1 (team acc_books), as Netlify keeps them. */
  const env: Array<{
    key: string;
    scopes?: string[];
    is_secret?: boolean;
    values: Array<{ id?: string; context: string; value: string }>;
  }> = [];
  const net = {
    requests,
    teams,
    sites,
    has,
    hasFns,
    deploys,
    env,
    uploads: [] as { path: string; bytes: Buffer }[],
    fnUploads: [] as { name: string; query: string; bytes: Buffer }[],
    /** Answers before the fake does, when it returns a reply. */
    intercept: null as null | ((req: Req) => Reply | undefined | Promise<Reply | undefined>),
    /** Polls an async deployment stays `preparing` for, and a finished one stays `processing` for. */
    preparePolls: 1,
    processPolls: 1,
    /** Netlify's state for a deployment once processed: `ready` and published, unless publishing is locked. */
    locked: false,
    /** Published only once the site has been asked this many times (published_at left out). */
    publishLate: 0,
    /** A branch's deploy is answered without the link to its alias (#4559). */
    noAliasLink: false,
    /** Fields every deploy is answered with in place of the fake's own (#4559). */
    deployReply: {} as Record<string, unknown>,
    cancelReply: null as Reply | null,
    sitesPerPage: 100,
    /** What the account's plan lets a new variable ask for: its own scopes (Pro and up), and secrecy. */
    envPlan: { scopes: true, secrets: true },
    fetch: async (url: string, init: RequestInit): Promise<Response> => {
      expect(url.startsWith(`${NETLIFY_API}/`)).toBe(true);
      expect(init.redirect).toBe('error');
      const u = new URL(url);
      const path = u.pathname.slice('/api/v1'.length) + u.search;
      const headers = init.headers as Record<string, string>;
      const body = init.body as Uint8Array | string | undefined;
      const req: Req = {
        method: init.method ?? 'GET',
        path,
        auth: headers.Authorization ?? null,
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
  const deployJson = (d: NonNullable<ReturnType<typeof deploys.get>>) => ({
    id: d.id,
    site_id: d.siteId,
    state: d.state,
    required: d.required,
    ...(d.functions ? { required_functions: d.requiredFns } : {}),
    published_at: d.published_at,
    name: sites.find((s) => s.id === d.siteId)?.name ?? null,
    ssl_url: (sites.find((s) => s.id === d.siteId)?.ssl_url as string) ?? null,
    deploy_ssl_url: `https://${d.id}--bookshop.netlify.app`,
    // A deploy made on a branch is linked at its alias (#4559), unless a test says Netlify left the link out.
    branch: (d as { branch?: string }).branch ?? null,
    links:
      (d as { branch?: string }).branch && !net.noAliasLink
        ? { alias: `https://${(d as { branch?: string }).branch}--${sites.find((s) => s.id === d.siteId)?.name}.netlify.app` }
        : {},
    error_message: d.state === 'error' ? 'Build script returned non-zero exit code: 2' : null,
    ...net.deployReply
  });
  const advance = (d: NonNullable<ReturnType<typeof deploys.get>>) => {
    if (d.state === 'preparing' && ++d.polls > net.preparePolls) {
      d.state = d.required.length || d.requiredFns.length ? 'prepared' : 'processing';
      d.polls = 0;
    } else if (d.state === 'processing' && ++d.polls > net.processPolls) {
      d.state = 'ready';
      if (!net.locked && !net.publishLate && !d.draft) d.published_at = '2026-11-30T10:00:00Z';
    }
  };
  let siteAsks = 0;
  function handle(req: Req): { status: number; json?: unknown; headers?: Record<string, string> } {
    if (req.auth !== `Bearer ${TOKEN}`) return { status: 401, json: { code: 401, message: 'Access Denied: Invalid token' } };
    const p = req.path;
    if (req.method === 'GET' && p === '/user')
      return { status: 200, json: { id: 'user_1', full_name: 'Sam Example', email: 'sam@example.com' } };
    if (req.method === 'GET' && p === '/accounts') return { status: 200, json: teams };
    const page = /^\/sites\?filter=all&page=(\d+)&per_page=100$/.exec(p);
    if (req.method === 'GET' && page) {
      const n = Number(page[1]);
      return { status: 200, json: sites.slice((n - 1) * net.sitesPerPage, n * net.sitesPerPage) };
    }
    const team = /^\/([^/]+)\/sites$/.exec(p);
    if (req.method === 'POST' && team) {
      const slug = decodeURIComponent(team[1]!);
      const acc = teams.find((t) => t.slug === slug);
      if (!acc) return { status: 404, json: { message: 'Not Found' } };
      const name = (req.json as { name?: string }).name ?? `quiet-river-${sites.length + 1}`;
      if (sites.some((s) => s.name === name))
        return { status: 422, json: { code: 422, message: 'Validation Failed', errors: { subdomain: ['must be unique'] } } };
      // Made with form detection off, as Netlify makes a new site (#2991).
      const site = {
        id: `site_${sites.length + 1}`,
        name,
        account_id: acc.id,
        account_slug: acc.slug,
        ssl_url: `https://${name}.netlify.app`,
        url: `http://${name}.netlify.app`,
        processing_settings: { html: { pretty_urls: true }, skip: false, ignore_html_forms: true }
      };
      sites.push(site);
      return { status: 201, json: site };
    }
    const siteGet = /^\/sites\/([^/]+)$/.exec(p);
    if (req.method === 'GET' && siteGet) {
      const site = sites.find((s) => s.id === siteGet[1]);
      if (!site) return { status: 404 };
      const published = [...deploys.values()]
        .filter(
          (d) =>
            d.siteId === site.id &&
            (d.published_at || (d.state === 'ready' && !d.draft && net.publishLate && ++siteAsks >= net.publishLate))
        )
        .pop();
      const other = { id: 'dpl_before', locked: net.locked };
      return { status: 200, json: { ...site, published_deploy: published && !net.locked ? { id: published.id, locked: false } : other } };
    }
    // A site's settings changed: each given takes the place of what the site had, nested ones whole.
    if (req.method === 'PATCH' && siteGet) {
      const site = sites.find((s) => s.id === siteGet[1]);
      if (!site) return { status: 404 };
      Object.assign(site, req.json);
      return { status: 200, json: site };
    }
    const create = /^\/sites\/([^/]+)\/deploys$/.exec(p);
    if (req.method === 'POST' && create) {
      if (!sites.some((s) => s.id === create[1])) return { status: 404, json: { message: 'Not Found' } };
      const body = req.json as {
        files: Record<string, string>;
        functions?: Record<string, string>;
        functions_config?: unknown;
        async: boolean;
        draft: boolean;
        branch?: string;
      };
      const required = [...new Set(Object.values(body.files).filter((s) => !has.has(s)))];
      const requiredFns = [...new Set(Object.values(body.functions ?? {}).filter((s) => !hasFns.has(s)))];
      const id = `dpl_${deploys.size + 1}`;
      const d = {
        id,
        siteId: create[1]!,
        files: body.files,
        ...(body.functions ? { functions: body.functions, functionsConfig: body.functions_config } : {}),
        state: body.async ? 'preparing' : required.length || requiredFns.length ? 'uploading' : 'processing',
        required: body.async ? [] : required,
        requiredFns: body.async ? [] : requiredFns,
        polls: 0,
        published_at: null,
        async: body.async,
        draft: body.draft === true,
        ...(typeof body.branch === 'string' ? { branch: body.branch } : {}),
        formDetection:
          (sites.find((s) => s.id === create[1])?.processing_settings as { ignore_html_forms?: boolean } | undefined)?.ignore_html_forms ===
          false
      };
      deploys.set(id, d);
      if (body.async) Object.assign(d, { pending: required, pendingFns: requiredFns });
      return { status: 200, json: deployJson(d) };
    }
    const deployGet = /^\/sites\/([^/]+)\/deploys\/([^/]+)$/.exec(p);
    if (req.method === 'GET' && deployGet) {
      const d = deploys.get(deployGet[2]!);
      if (!d) return { status: 404 };
      if (d.state === 'preparing' && d.polls + 1 > net.preparePolls) {
        d.required = (d as { pending?: string[] }).pending ?? [];
        d.requiredFns = (d as { pendingFns?: string[] }).pendingFns ?? [];
      }
      advance(d);
      return { status: 200, json: deployJson(d) };
    }
    // A deploy removed (#3882): never the one the site publishes, which Netlify refuses.
    if (req.method === 'DELETE' && deployGet) {
      const d = deploys.get(deployGet[2]!);
      if (!d || d.siteId !== deployGet[1]) return { status: 404, json: { message: 'Not Found' } };
      if (d.published_at) return { status: 400, json: { message: 'Cannot delete the published deploy' } };
      deploys.delete(d.id);
      return { status: 204 };
    }
    const upload = /^\/deploys\/([^/]+)\/files\/(.+)$/.exec(p);
    if (req.method === 'PUT' && upload) {
      const d = deploys.get(upload[1]!);
      if (!d) return { status: 404 };
      const path = upload[2]!.split('/').map(decodeURIComponent).join('/');
      const sha = d.files[`/${path}`];
      if (!sha || sha !== sha1(req.bytes!)) return { status: 422, json: { message: 'Not part of the deploy' } };
      net.uploads.push({ path, bytes: req.bytes! });
      has.add(sha);
      if (d.required.every((s) => has.has(s)) && d.requiredFns.every((s) => hasFns.has(s))) d.state = 'processing';
      return { status: 200, json: { id: sha, path: `/${path}` } };
    }
    const fnUpload = /^\/deploys\/([^/]+)\/functions\/([^/?]+)(\?.*)$/.exec(p);
    if (req.method === 'PUT' && fnUpload) {
      const d = deploys.get(fnUpload[1]!);
      if (!d) return { status: 404 };
      const name = decodeURIComponent(fnUpload[2]!);
      const sha = d.functions?.[name];
      if (!sha || sha !== sha256(req.bytes!)) return { status: 422, json: { message: 'Not part of the deploy' } };
      net.fnUploads.push({ name, query: fnUpload[3]!, bytes: req.bytes! });
      hasFns.add(sha);
      if (d.required.every((s) => has.has(s)) && d.requiredFns.every((s) => hasFns.has(s))) d.state = 'processing';
      return { status: 200, json: { id: sha, name } };
    }
    const envList = /^\/accounts\/([^/]+)\/env\?site_id=([^&]+)$/.exec(p);
    const envKey = /^\/accounts\/([^/]+)\/env\/([^/?]+)\?site_id=([^&]+)$/.exec(p);
    const envValue = /^\/accounts\/([^/]+)\/env\/([^/?]+)\/value\/([^/?]+)\?site_id=([^&]+)$/.exec(p);
    const envAt = envList ?? envKey ?? envValue;
    if (envAt && (envAt[1] !== 'acc_books' || envAt.at(-1) !== 'site_1')) return { status: 404, json: { message: 'Not Found' } };
    if (envList && req.method === 'GET') return { status: 200, json: env };
    if (envList && req.method === 'POST') {
      const made = req.json as typeof env;
      // Without its own scopes a plan takes only every scope a variable may have: a secret's are all but post-processing.
      const everyScope = (v: (typeof env)[number]) =>
        [...(v.scopes ?? [])].sort().join() === (v.is_secret ? 'builds,functions,runtime' : 'builds,functions,post-processing,runtime');
      if (!net.envPlan.scopes && made.some((v) => v.scopes && !everyScope(v)))
        return { status: 403, json: { message: 'Upgrade your Netlify account to set specific scopes' } };
      if (!net.envPlan.secrets && made.some((v) => v.is_secret))
        return { status: 403, json: { message: 'Upgrade your Netlify account to use secret values' } };
      // A secret is never given to post-processing (which a variable without scopes reaches), nor to every context.
      if (made.some((v) => v.is_secret && (!v.scopes || v.scopes.includes('post-processing') || v.values.some((x) => x.context === 'all'))))
        return { status: 400, json: { message: 'Secret values cannot be used in the post-processing scope or the all context' } };
      if (made.some((v) => env.some((e) => e.key === v.key)))
        return {
          status: 409,
          json: { message: `Environment variable ${made[0]!.key} with value ${made[0]!.values[0]!.value} already exists` }
        };
      env.push(...made);
      return { status: 201, json: made };
    }
    if (envKey) {
      const key = decodeURIComponent(envKey[2]!);
      const at = env.findIndex((e) => e.key === key);
      if (req.method === 'GET') return at < 0 ? { status: 404, json: { message: 'Not Found' } } : { status: 200, json: env[at] };
      if (req.method === 'PATCH') {
        if (at < 0) return { status: 404 };
        const { context, value } = req.json as { context: string; value: string };
        env[at] = { ...env[at]!, values: [...env[at]!.values.filter((v) => v.context !== context), { context, value }] };
        return { status: 200, json: { context, value } };
      }
    }
    if (envValue && req.method === 'DELETE') {
      const e = env.find((x) => x.key === decodeURIComponent(envValue[2]!));
      const id = decodeURIComponent(envValue[3]!);
      if (!e || !e.values.some((v) => v.id === id)) return { status: 404, json: { message: 'Not Found' } };
      e.values = e.values.filter((v) => v.id !== id);
      return { status: 204 };
    }
    const cancel = /^\/deploys\/([^/]+)\/cancel$/.exec(p);
    if (req.method === 'POST' && cancel) {
      const d = deploys.get(cancel[1]!);
      if (!d) return { status: 404 };
      if (net.cancelReply && typeof net.cancelReply === 'object') return net.cancelReply;
      if (d.state !== 'ready') d.state = 'error';
      return { status: 201, json: { ...deployJson(d), error_message: 'Canceled build' } };
    }
    return { status: 404, json: { message: `No route ${req.method} ${p}` } };
  }
  return net;
}

/** Files as the website build lists them (publish.ts's deployManifest), each read counted. */
function filesOf(entries: Record<string, string | Buffer>) {
  const reads: string[] = [];
  const files: DeployFile[] = Object.entries(entries).map(([path, content]) => {
    const bytes = Buffer.from(content);
    return { path, size: bytes.length, sha1: sha1(bytes), sha256: sha256(bytes), read: async () => (reads.push(path), bytes) };
  });
  return { files, reads };
}

const quickSleep: NetlifyAdapterOptions['sleep'] = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, 1);
    signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

function adapter(net: ReturnType<typeof fakeNetlify>, opts: NetlifyAdapterOptions = {}) {
  const slept: number[] = [];
  const a = createNetlifyAdapter({
    fetch: net.fetch,
    pollMs: 1,
    bootstrap: async () => BOOT,
    sleep: (ms, signal) => (slept.push(ms), quickSleep!(ms, signal)),
    ...opts
  });
  return { a, slept };
}

const request = (files: DeployFile[], extra: Partial<DeployRequest> = {}): DeployRequest & { progress: [number, number][] } => {
  const progress: [number, number][] = [];
  return {
    accountId: 'acc_books',
    siteId: 'site_1',
    files,
    signal: new AbortController().signal,
    onProgress: (d, t) => progress.push([d, t]),
    progress,
    ...extra
  };
};

const failing = async (p: Promise<unknown>): Promise<HostingError> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(HostingError);
    expect(JSON.stringify({ ...(e as HostingError), message: (e as Error).message })).not.toContain(TOKEN);
    return e as HostingError;
  }
  throw new Error('expected a failure');
};

const website = {
  'index.html':
    '<!doctype html><html><body><form name="contact" method="POST" data-netlify="true"><input name="email"></form></body></html>',
  '404.html': '<!doctype html><title>Not found</title>',
  _redirects: '/old /new 301\n',
  _headers: '/*\n  X-Frame-Options: DENY\n',
  'about/index.html': '<!doctype html><title>About</title>',
  'images/a copy (1) 100%.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]),
  'images/café.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  'twin/one.css': 'body{color:red}',
  'twin/two.css': 'body{color:red}'
};

describe('Netlify: connecting', () => {
  it('checks the token with the user it belongs to and names every team it reaches', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    expect(await a.verifyToken(TOKEN)).toEqual({
      user: 'Sam Example',
      userId: 'user_1',
      accounts: [
        { id: 'acc_books', name: 'Bookshop team' },
        { id: 'acc_empty', name: 'No sites yet' }
      ]
    });
    expect(net.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /user', 'GET /accounts']);
    expect(net.requests.every((r) => r.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('says a refused or revoked token, and a token without the right, without the token', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    const wrong = `${TOKEN}-revoked`;
    const refused = await failing(a.verifyToken(wrong));
    expect(refused.code).toBe('auth-rejected');
    expect(refused.message).toMatch(/revoked or expired/);
    expect(refused.message).not.toContain(wrong);
    net.intercept = () => ({ status: 403, json: { message: `Forbidden for ${TOKEN}` } });
    expect(await failing(a.verifyToken(TOKEN))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringMatching(/did not let this connection/)
    });
  });

  it('says an account out of credits is blocked from deploying, not that the token was refused (#3678)', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    net.intercept = () => ({
      status: 403,
      json: { code: 403, message: 'Account credit usage exceeded - new deploys are blocked until credits are added' }
    });
    const err = await failing(a.verifyToken(TOKEN));
    expect(err.code).toBe('failed');
    expect(err.message).toMatch(/stopped new deploys.*credits are added.*billing/);
    expect(err.message).not.toMatch(/token/i);
  });

  it('reads the credits reason from `error`, where Netlify puts it, and keeps the sign-in (#4005)', async () => {
    const net = fakeNetlify();
    const { files } = filesOf(website);
    net.intercept = (r) =>
      r.method === 'POST' && r.path.endsWith('/deploys')
        ? { status: 403, json: { error: 'Account credit usage exceeded - new deploys are blocked until credits are added' } }
        : undefined;
    const err = await failing(adapter(net).a.deployFiles(TOKEN, request(files)));
    expect(err.code).toBe('failed');
    expect(err.message).toMatch(/stopped new deploys.*credits are added/);
    expect(err.tokenRefused).toBeFalsy();
  });

  it('keeps the token out of a refusal Netlify explains under `error` (#4005)', async () => {
    const net = fakeNetlify();
    net.intercept = () => ({ status: 403, json: { error: `${'x'.repeat(200)} ${TOKEN} ${'y'.repeat(60)}` } });
    const err = await failing(adapter(net).a.verifyToken(TOKEN));
    expect(err.code).toBe('auth-rejected');
    expect(err.message).not.toContain(TOKEN.slice(0, 8));
  });

  it('says it of the deployment request itself, even when the reason comes late in a long message (#3678)', async () => {
    const net = fakeNetlify();
    const { files } = filesOf(website);
    net.intercept = (r) =>
      r.method === 'POST' && r.path.endsWith('/deploys')
        ? {
            status: 403,
            json: {
              message: `${'Team plan notice. '.repeat(20)}Account credit usage exceeded - new deploys are blocked until credits are added`
            }
          }
        : undefined;
    const err = await failing(adapter(net).a.deployFiles(TOKEN, request(files)));
    expect(err.code).toBe('failed');
    expect(err.message).toMatch(/stopped new deploys.*billing/);
  });

  it('passes on what Netlify says when a 403 names another cause', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    net.intercept = () => ({ status: 403, json: { message: 'Team plan does not allow this' } });
    expect(await failing(a.verifyToken(TOKEN))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringMatching(/did not let this connection.*Netlify said: Team plan does not allow this/)
    });
  });

  it('says Netlify was unreachable, or too slow, and stops at its signal', async () => {
    const net = fakeNetlify();
    net.intercept = () => 'lost';
    const { a } = adapter(net);
    expect(await failing(a.verifyToken(TOKEN))).toMatchObject({ code: 'failed', message: expect.stringMatching(/could not be reached/) });
    // Tried three times in all, as a read changes nothing.
    expect(net.requests).toHaveLength(3);
    net.intercept = () => 'hang';
    const slow = adapter(net, { requestMs: 20 }).a;
    expect(await failing(slow.verifyToken(TOKEN))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/did not answer in time/)
    });
    const stop = new AbortController();
    const pending = a.verifyToken(TOKEN, stop.signal);
    stop.abort();
    expect(await failing(pending)).toMatchObject({ code: 'cancelled' });
  });
});

describe('Netlify: sites', () => {
  it('lists every page of sites with the team each is in, and every team, sites or not', async () => {
    const net = fakeNetlify();
    for (let i = 2; i <= 101; i++)
      net.sites.push({
        id: `site_${i}`,
        name: `site-${i}`,
        account_slug: 'bookshop-team',
        ssl_url: `https://site-${i}.netlify.app`,
        url: `http://site-${i}.netlify.app`
      });
    // A site in a team the token does not list, and one with too little said of it, are left out.
    net.sites.push({ id: 'site_x', name: 'elsewhere', account_id: 'acc_other', account_slug: 'other' }, { id: 'site_y' });
    const { a } = adapter(net);
    const listed = await a.listSites(TOKEN);
    expect(listed.user).toBe('Sam Example');
    expect(listed.accounts).toEqual([
      { id: 'acc_books', name: 'Bookshop team' },
      { id: 'acc_empty', name: 'No sites yet' }
    ]);
    expect(listed.sites).toHaveLength(101);
    // Addresses as the app keeps them, so the editor shows them.
    expect(listed.sites[0]).toEqual({
      id: 'site_1',
      name: 'bookshop',
      accountId: 'acc_books',
      kind: 'site',
      url: 'https://books.example/'
    });
    // Joined by the team's slug when the site does not name the team's ID.
    expect(listed.sites[100]).toEqual({
      id: 'site_101',
      name: 'site-101',
      accountId: 'acc_books',
      kind: 'site',
      url: 'https://site-101.netlify.app/'
    });
    expect(net.requests.filter((r) => r.path.startsWith('/sites?')).map((r) => r.path)).toEqual([
      '/sites?filter=all&page=1&per_page=100',
      '/sites?filter=all&page=2&per_page=100'
    ]);
    // Every page read: nothing past them (#3073).
    expect(listed.partial).toBeUndefined();
  });

  it('says a list of sites cut short by the pages it reads is partial, so one left out may still be there (#3073)', async () => {
    const net = fakeNetlify();
    // Two hundred full pages, and one more past them.
    for (let i = 2; i <= 20_001; i++) net.sites.push({ id: `site_${i}`, name: `site-${i}`, account_slug: 'bookshop-team' });
    const { a } = adapter(net);
    const listed = await a.listSites(TOKEN);
    expect(listed.partial).toBe(true);
    expect(listed.sites).toHaveLength(20_000);
  });

  it('makes a site in the team by its current slug, named or named by Netlify', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    expect(await a.createSite(TOKEN, { accountId: 'acc_books', name: ' My-Shop ', kind: 'site' })).toEqual({
      id: 'site_2',
      name: 'my-shop',
      accountId: 'acc_books',
      kind: 'site',
      url: 'https://my-shop.netlify.app/'
    });
    // Open to visitors whatever the team's default visibility (#2815): a new team's makes production private.
    expect(net.requests.at(-1)).toMatchObject({ method: 'POST', path: '/bookshop-team/sites' });
    expect(net.requests.at(-1)!.json).toEqual({ name: 'my-shop', sso_login: false });
    expect(await a.createSite(TOKEN, { accountId: 'acc_empty', kind: 'site' })).toMatchObject({
      name: 'quiet-river-3',
      accountId: 'acc_empty'
    });
    expect(net.requests.at(-1)).toMatchObject({ method: 'POST', path: '/empty-team/sites' });
    expect(net.requests.at(-1)!.json).toEqual({ sso_login: false });
  });

  it('makes a site’s address of a plain-language name (#2815)', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    expect(await a.createSite(TOKEN, { accountId: 'acc_books', name: 'M&M Villas', kind: 'site' })).toMatchObject({
      name: 'm-m-villas',
      url: 'https://m-m-villas.netlify.app/'
    });
    expect(net.requests.at(-1)!.json).toEqual({ name: 'm-m-villas', sso_login: false });
    // A letter that decomposes into a plain one is that letter: the Kelvin sign is k, and an accent is dropped.
    expect(await a.createSite(TOKEN, { accountId: 'acc_books', name: '\u212Aiosk Café', kind: 'site' })).toMatchObject({
      name: 'kiosk-cafe'
    });
    // Cut to the 63 characters an address's label may have, never ending in a hyphen.
    expect(await a.createSite(TOKEN, { accountId: 'acc_books', name: `${'a'.repeat(62)} b`, kind: 'site' })).toMatchObject({
      name: 'a'.repeat(62)
    });
  });

  it('refuses a name that is no address, a name taken, and a team out of reach, saying what to do', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    // Only a name with nothing left of it once made an address is refused.
    expect(await failing(a.createSite(TOKEN, { accountId: 'acc_books', name: '&& !!', kind: 'site' }))).toMatchObject({
      code: 'invalid',
      message: expect.stringMatching(/needs letters or numbers/)
    });
    expect(await failing(a.createSite(TOKEN, { accountId: 'acc_books', name: '日本', kind: 'site' }))).toMatchObject({ code: 'invalid' });
    expect(net.requests).toHaveLength(0);
    expect(await failing(a.createSite(TOKEN, { accountId: 'acc_books', name: 'bookshop', kind: 'site' }))).toMatchObject({
      code: 'invalid',
      message: expect.stringMatching(/already has a site named bookshop/)
    });
    net.intercept = (r) =>
      r.method === 'POST' ? { status: 422, json: { errors: { name: ['has a reserved word'] }, message: `token ${TOKEN}` } } : undefined;
    expect(await failing(a.createSite(TOKEN, { accountId: 'acc_books', name: 'admin', kind: 'site' }))).toMatchObject({
      code: 'invalid',
      message: expect.stringMatching(/keeps the name admin/)
    });
    net.intercept = null;
    expect(await failing(a.createSite(TOKEN, { accountId: 'acc_gone', name: 'shop', kind: 'site' }))).toMatchObject({ code: 'not-found' });
    // A lost answer is not tried again, and the author is told to look first: the site may have been made.
    const before = net.requests.length;
    net.intercept = (r) => (r.method === 'POST' ? 'lost' : undefined);
    expect(await failing(a.createSite(TOKEN, { accountId: 'acc_books', kind: 'site' }))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/may or may not have made the site.*Check your Netlify sites/)
    });
    expect(net.requests.slice(before).filter((r) => r.method === 'POST')).toHaveLength(1);
    expect(net.sites.at(-1)).toMatchObject({ name: expect.stringMatching(/^quiet-river-/) });
    // Nor is a request Netlify says it timed out waiting for.
    const posts = () => net.requests.filter((r) => r.method === 'POST').length;
    const sent = posts();
    net.intercept = (r) => (r.method === 'POST' ? { status: 408 } : undefined);
    expect(await failing(a.createSite(TOKEN, { accountId: 'acc_books', kind: 'site' }))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/may or may not have made the site.*Check your Netlify sites/)
    });
    expect(posts()).toBe(sent + 1);
  });
});

describe('Netlify: who can see a site (#2815, #2990)', () => {
  const HOME = 'https://bookshop.netlify.app/';
  /** A visitor's requests answered in turn by `answers`, each a status and its headers, or a request that fails. */
  const visitor = (...answers: Array<[number, Record<string, string>?] | 'lost'>) => {
    const asked: Array<{ url: string; init: RequestInit }> = [];
    const visit = async (url: string, init: RequestInit) => {
      asked.push({ url, init });
      const answer = answers[asked.length - 1];
      if (!answer || answer === 'lost') throw new TypeError('fetch failed');
      return new Response(answer[0] === 200 ? '<!doctype html><title>Books</title>' : null, { status: answer[0], headers: answer[1] });
    };
    return { visit, asked };
  };
  const HOSTS = ['bookshop.netlify.app', 'books.example', 'www.books.example'];
  const access = (...answers: Parameters<typeof visitor>) => netlifyVisitorAccess(HOME, HOSTS, visitor(...answers).visit);

  it('says private to the team only where Netlify’s sign-in answers before anything of the site’s', async () => {
    expect(await access([401])).toBe('team');
    expect(await access([401, { location: 'https://app.netlify.com/edge-access?site=bookshop' }])).toBe('team');
    expect(await access([302, { location: 'https://app.netlify.com/edge-access?site=bookshop' }])).toBe('team');
    expect(await access([302, { location: 'https://app.netlify.com/login' }])).toBe('team');
    expect(await access([307, { location: 'https://app.netlify.com/authorize?site=bookshop' }])).toBe('team');
    // Another host's sign-in is no sign-in of Netlify's team, nor is one not over HTTPS.
    expect(await access([302, { location: 'https://vercel.com/login' }])).toBe('unknown');
    expect(await access([302, { location: 'http://app.netlify.com/edge-access' }])).toBe('unknown');
    // Basic-Auth the author set in the site's own _headers: not the team's sign-in.
    expect(await access([401, { 'www-authenticate': 'Basic realm="Books"' }])).toBe('unknown');
  });

  it('says public only for a page a visitor gets, and never guesses', async () => {
    expect(await access([200])).toBe('public');
    // Nothing published yet, no page, limited or failing: not known.
    expect(await access([404])).toBe('unknown');
    expect(await access([204])).toBe('unknown');
    expect(await access([429])).toBe('unknown');
    expect(await access([503])).toBe('unknown');
    // A move that leads nowhere it can follow, or that a browser does not follow.
    expect(await access([301])).toBe('unknown');
    expect(await access([304, { location: '/home/' }], [200])).toBe('unknown');
    const plain = visitor([301, { location: 'http://books.example/' }], [200]);
    expect(await netlifyVisitorAccess(HOME, HOSTS, plain.visit)).toBe('unknown');
    expect(plain.asked).toHaveLength(1);
    // Three moves are followed, and no more.
    const moves = (n: number) => Array.from({ length: n }, (_, i): [number, Record<string, string>] => [302, { location: `/step-${i}/` }]);
    const three = visitor(...moves(3), [200]);
    expect(await netlifyVisitorAccess(HOME, HOSTS, three.visit)).toBe('public');
    const four = visitor(...moves(4), [200]);
    expect(await netlifyVisitorAccess(HOME, HOSTS, four.visit)).toBe('unknown');
    expect(four.asked).toHaveLength(4);
    // After a move, the same answers say the same.
    expect(await access([301, { location: 'https://books.example/' }], [401, { 'www-authenticate': 'Basic' }])).toBe('unknown');
    expect(await access([301, { location: 'https://books.example/' }], [302])).toBe('unknown');
    // Off the site, a page may be another service's sign-in (an access gateway in front of a custom domain).
    expect(await access([302, { location: 'https://books.cloudflareaccess.com/cdn-cgi/access/login' }], [200])).toBe('unknown');
    expect(await access([301, { location: 'https://books.example:8443/' }], [200])).toBe('unknown');
  });

  it('follows the site on to its primary domain, and sees the sign-in there', async () => {
    const v = visitor([301, { location: 'https://www.books.example/' }], [302, { location: 'https://app.netlify.com/edge-access' }]);
    expect(await netlifyVisitorAccess(HOME, HOSTS, v.visit)).toBe('team');
    expect(v.asked.map((a) => a.url)).toEqual([HOME, 'https://www.books.example/']);
    expect(await access([301, { location: 'https://www.books.example/' }], [302, { location: '/en/' }], [200])).toBe('public');
    expect(await access([301, { location: 'https://www.books.example/' }], [401])).toBe('team');
    // A name written fully qualified, or in capitals, is still the site's own.
    expect(await access([301, { location: 'https://WWW.Books.Example./' }], [401])).toBe('team');
    // Moves are read against the address they came from.
    const relative = visitor([301, { location: 'https://books.example/shop/' }], [302, { location: 'next/' }], [200]);
    expect(await netlifyVisitorAccess(HOME, HOSTS, relative.visit)).toBe('public');
    expect(relative.asked.map((a) => a.url)).toEqual([HOME, 'https://books.example/shop/', 'https://books.example/shop/next/']);
    // As a visitor: no moves followed for it, nothing of the author's sent.
    for (const { init } of v.asked) {
      expect(init).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit' });
      expect(new Headers(init.headers).has('authorization')).toBe(false);
    }
  });

  it('says a site that does not answer is not known, and stops when called off', async () => {
    const hang = (_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init.signal!.aborted ? reject(init.signal!.reason) : init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
      );
    // No answer is a failure, never an answer: a warning already shown stays.
    await expect(netlifyVisitorAccess(HOME, HOSTS, hang, undefined, 5)).rejects.toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/bookshop\.netlify\.app did not answer/)
    });
    await expect(netlifyVisitorAccess(HOME, HOSTS, hang, new AbortController().signal, 5)).rejects.toMatchObject({ code: 'failed' });
    await expect(netlifyVisitorAccess(HOME, HOSTS, visitor('lost').visit)).rejects.toMatchObject({ code: 'failed' });
    const thrown = () => {
      throw new TypeError('bad request');
    };
    await expect(netlifyVisitorAccess(HOME, HOSTS, thrown)).rejects.toMatchObject({ code: 'failed' });
    // A page that comes only after its time ran out is not taken as one.
    await expect(
      netlifyVisitorAccess(
        HOME,
        HOSTS,
        () => new Promise((done) => setTimeout(() => done(new Response(null, { status: 200 })), 30)),
        undefined,
        5
      )
    ).rejects.toMatchObject({ code: 'failed' });
    const stop = new AbortController();
    const asking = netlifyVisitorAccess(HOME, HOSTS, hang, stop.signal, 60_000);
    stop.abort();
    await expect(asking).rejects.toBeDefined();
    // An answer that comes in as it is called off is not given.
    const late = new AbortController();
    await expect(
      netlifyVisitorAccess(HOME, HOSTS, async () => (late.abort(), new Response(null, { status: 200 })), late.signal)
    ).rejects.toBeDefined();
  });

  it('says a site that follows its team’s sign-in is private, whatever its own record says (#2990)', async () => {
    const net = fakeNetlify();
    const visited: string[] = [];
    const { a } = adapter(net, {
      visit: async (url) => (
        visited.push(url),
        new Response('', { status: 401, headers: { location: 'https://app.netlify.com/edge-access?site=bookshop' } })
      )
    });
    const target = { accountId: 'acc_books', kind: 'site' as const, siteId: 'site_1' };
    net.intercept = (r) =>
      r.path === '/sites/site_1' && r.method === 'GET'
        ? { status: 200, json: { id: 'site_1', name: 'bookshop', sso_login: false, has_password: false } }
        : undefined;
    expect(await a.visitorAccess!(TOKEN, target)).toBe('team');
    expect(visited).toEqual(['https://bookshop.netlify.app/']);
  });

  it('asks the site as a visitor, and changes nothing there', async () => {
    const net = fakeNetlify();
    const v = visitor([200]);
    const { a } = adapter(net, { visit: v.visit });
    const target = { accountId: 'acc_books', kind: 'site' as const, siteId: 'site_1' };
    // Said private to the team by its record while a visitor gets its page: the visitor's answer is what counts.
    net.intercept = (r) =>
      r.path === '/sites/site_1' && r.method === 'GET'
        ? {
            status: 200,
            json: {
              id: 'site_1',
              name: 'bookshop',
              default_domain: 'bookshop.netlify.app',
              ssl_url: 'https://books.example',
              sso_login: true,
              sso_login_context: 'all',
              has_password: false
            }
          }
        : undefined;
    expect(await a.visitorAccess!(TOKEN, target)).toBe('public');
    // At its own netlify.app address, which reaches it before any custom domain points there.
    expect(v.asked.map((x) => x.url)).toEqual([HOME]);
    expect(JSON.stringify(v.asked)).not.toContain(TOKEN);
    expect(net.requests.filter((r) => r.method !== 'GET')).toEqual([]);
    net.intercept = (r) => (r.path === '/sites/site_9' ? { status: 404, json: { message: 'Not Found' } } : undefined);
    expect(await failing(a.visitorAccess!(TOKEN, { ...target, siteId: 'site_9' }))).toMatchObject({ code: 'not-found' });
    expect(await failing(a.visitorAccess!(TOKEN, { ...target, kind: 'pages' as never }))).toMatchObject({ code: 'not-found' });
    expect(v.asked).toHaveLength(1);
    // On to its primary domain and its aliases, its own, where the team's sign-in may be asked.
    const moved = visitor(
      [301, { location: 'https://books.example/' }],
      [301, { location: 'https://shop.example/' }],
      [302, { location: 'https://app.netlify.com/edge-access' }]
    );
    const b = adapter(net, { visit: moved.visit }).a;
    net.intercept = (r) =>
      r.path === '/sites/site_1'
        ? { status: 200, json: { id: 'site_1', name: 'bookshop', custom_domain: 'books.example.', domain_aliases: ['shop.example', 7] } }
        : undefined;
    expect(await b.visitorAccess!(TOKEN, target)).toBe('team');
    expect(moved.asked.map((x) => x.url)).toEqual([HOME, 'https://books.example/', 'https://shop.example/']);
    // No answer is said as Netlify's failure, not as a site nobody can see.
    const c = adapter(net, { visit: visitor('lost').visit }).a;
    expect(await failing(c.visitorAccess!(TOKEN, target))).toMatchObject({ code: 'failed' });
  });

  it('says nothing of a site behind its own password, or with no address of its own', async () => {
    const net = fakeNetlify();
    const v = visitor([401], [401]);
    const { a } = adapter(net, { visit: v.visit });
    const target = { accountId: 'acc_books', kind: 'site' as const, siteId: 'site_1' };
    // The author's choice (#2620): its password page answers visitors.
    net.intercept = (r) =>
      r.path === '/sites/site_1' ? { status: 200, json: { id: 'site_1', name: 'bookshop', has_password: true } } : undefined;
    expect(await a.visitorAccess!(TOKEN, target)).toBe('unknown');
    net.intercept = (r) => (r.path === '/sites/site_1' ? { status: 200, json: { id: 'site_1' } } : undefined);
    expect(await a.visitorAccess!(TOKEN, target)).toBe('unknown');
    net.intercept = (r) => (r.path === '/sites/site_1' ? { status: 200, json: null } : undefined);
    expect(await a.visitorAccess!(TOKEN, target)).toBe('unknown');
    expect(v.asked).toEqual([]);
  });

  it('says a site called off while it is asked was stopped', async () => {
    const net = fakeNetlify();
    const stop = new AbortController();
    const { a } = adapter(net, {
      visit: (_url, init) => (
        stop.abort(),
        new Promise((_, reject) =>
          init.signal!.aborted ? reject(init.signal!.reason) : init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
        )
      )
    });
    net.intercept = (r) => (r.path === '/sites/site_1' ? { status: 200, json: { id: 'site_1', name: 'bookshop' } } : undefined);
    expect(await failing(a.visitorAccess!(TOKEN, { accountId: 'acc_books', kind: 'site', siteId: 'site_1' }, stop.signal))).toMatchObject({
      code: 'cancelled'
    });
    // Called off before it is asked: the site is never visited.
    const before = visitor([200]);
    const early = new AbortController();
    early.abort();
    await expect(netlifyVisitorAccess(HOME, [], before.visit, early.signal)).rejects.toBeDefined();
    expect(before.asked).toEqual([]);
  });
});

describe('Netlify: what a site serves (#2656)', () => {
  const target = { accountId: 'acc_books', kind: 'site' as const, siteId: 'site_1' };

  it('names the deploy the site publishes, by the ID a deployment returns, with the site’s address', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    const { files } = filesOf(website);
    const outcome = await a.deployFiles(TOKEN, request(files));
    expect(await a.liveDeployment(TOKEN, target)).toEqual({ deployId: outcome.deployId, deployedAt: null, url: 'https://books.example/' });
    expect(net.requests.at(-1)).toMatchObject({ method: 'GET', path: '/sites/site_1' });
    // A rollback in Netlify's dashboard publishes an earlier deploy, with its time.
    net.intercept = (r) =>
      r.path === '/sites/site_1'
        ? {
            status: 200,
            json: {
              id: 'site_1',
              name: 'bookshop',
              ssl_url: 'https://books.example',
              published_deploy: { id: 'dpl_old', published_at: '2026-11-20T09:30:00Z' }
            }
          }
        : undefined;
    expect(await a.liveDeployment(TOKEN, target)).toEqual({
      deployId: 'dpl_old',
      deployedAt: '2026-11-20T09:30:00.000Z',
      url: 'https://books.example/'
    });
    // Nothing published yet.
    net.intercept = (r) =>
      r.path === '/sites/site_1' ? { status: 200, json: { id: 'site_1', name: 'bookshop', published_deploy: null } } : undefined;
    expect(await a.liveDeployment(TOKEN, target)).toBeNull();
  });

  it('says a site gone, a refused token or an answer it cannot read, without the token', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    expect(await failing(a.liveDeployment(TOKEN, { ...target, siteId: 'site_gone' }))).toMatchObject({ code: 'not-found' });
    net.intercept = () => ({ status: 401, json: { message: `bad ${TOKEN}` } });
    expect(await failing(a.liveDeployment(TOKEN, target))).toMatchObject({ code: 'auth-rejected' });
    net.intercept = () => ({ status: 200, json: { id: 'site_1', published_deploy: { state: 'ready' } } });
    expect(await failing(a.liveDeployment(TOKEN, target))).toMatchObject({ code: 'failed' });
  });

  it('asks again before it sends a limited request that can go live a second time, and sends none once it may not (#2620)', async () => {
    const { files } = filesOf(website);
    const stop = new HostingError('failed', 'Password protected is on.');
    const beforeRetry = () => {
      throw stop;
    };
    const limitedOnce = { status: 429, headers: { 'Retry-After': '1' } };
    // The request for the deployment itself.
    const net = fakeNetlify();
    net.intercept = (r) => (r.method === 'POST' && r.path.endsWith('/deploys') ? limitedOnce : undefined);
    expect(await failing(adapter(net).a.deployFiles(TOKEN, request(files, { beforeRetry })))).toBe(stop);
    expect(net.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
    // The held-back upload that would put it live, once the second look let it go.
    const later = fakeNetlify();
    let looks = 0;
    let limited = 0;
    later.intercept = (r) => (looks === 2 && r.method === 'PUT' && limited++ === 0 ? limitedOnce : undefined);
    const resent = () => {
      if (limited) beforeRetry();
    };
    const e = await failing(
      adapter(later).a.deployFiles(TOKEN, request(files, { beforeRetry: resent, beforeLive: async () => void looks++ }))
    );
    expect(e).toMatchObject({ code: 'failed', message: 'Password protected is on.' });
    expect(limited).toBe(1);
    expect([...later.deploys.values()].every((d) => !d.published_at)).toBe(true);
    // Nor sent a first time, when it may no longer be once its file has been read.
    const slow = fakeNetlify();
    let seen = 0;
    const held = await failing(
      adapter(slow).a.deployFiles(
        TOKEN,
        request(files, { beforeLive: async () => void seen++, beforeRetry: () => (seen === 2 ? beforeRetry() : undefined) })
      )
    );
    expect(held).toMatchObject({ code: 'failed', message: 'Password protected is on.' });
    expect(slow.uploads).toHaveLength(new Set(Object.values(website).map((c) => sha1(c))).size - 1);
    expect([...slow.deploys.values()].every((d) => !d.published_at)).toBe(true);
  });

  it('asks before the deployment is made whether the site is still what it was, and makes none when it is not', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    const { files } = filesOf(website);
    const stop = new HostingError('failed', 'The site changed.');
    expect(await failing(a.deployFiles(TOKEN, request(files, { beforeLive: async () => Promise.reject(stop) })))).toBe(stop);
    expect(net.requests.filter((r) => r.method === 'POST')).toEqual([]);
  });

  it('holds back the upload that completes the deployment until the site is looked at again, and calls the deployment off when it changed', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    const { files } = filesOf(website);
    let asked = 0;
    const stop = new HostingError('failed', 'The site changed while the files were uploaded.');
    const e = await failing(
      a.deployFiles(TOKEN, request(files, { beforeLive: async () => void (++asked === 2 && (await Promise.reject(stop))) }))
    );
    expect(e).toMatchObject({ code: 'failed', message: 'The site changed while the files were uploaded.' });
    expect(asked).toBe(2);
    // Every content Netlify needed but the last was sent, and the deployment was called off: never live.
    const needed = new Set(Object.values(website).map((c) => sha1(c))).size;
    expect(net.uploads).toHaveLength(needed - 1);
    expect(net.requests.some((r) => r.method === 'POST' && r.path.endsWith('/cancel'))).toBe(true);
    expect([...net.deploys.values()].every((d) => !d.published_at)).toBe(true);
  });
});

describe('Netlify: earlier deploys and rolling back to one (#3880)', () => {
  const target = { accountId: 'acc_books', kind: 'site' as const, siteId: 'site_1' };
  const deploy = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    site_id: 'site_1',
    state: 'ready',
    context: 'production',
    created_at: `2026-11-${id.slice(-2)}T10:00:00Z`,
    published_at: `2026-11-${id.slice(-2)}T10:00:05Z`,
    deploy_ssl_url: `https://${id}--bookshop.netlify.app`,
    ...extra
  });
  /** A site serving `live`, whose restore puts the deploy asked for live, unless `restore` answers otherwise. */
  function history(
    net: ReturnType<typeof fakeNetlify>,
    list: unknown[],
    opts: { restore?: (id: string) => Reply | undefined; follows?: boolean } = {}
  ) {
    const state = { live: 'dpl_12' as string | null, restored: [] as string[] };
    net.intercept = (r) => {
      if (r.method === 'GET' && r.path === '/sites/site_1')
        return {
          status: 200,
          json: {
            id: 'site_1',
            name: 'bookshop',
            ssl_url: 'https://books.example',
            published_deploy: state.live ? { id: state.live, published_at: '2026-11-12T10:00:05Z' } : null
          }
        };
      if (r.method === 'GET' && r.path.startsWith('/sites/site_1/deploys?')) return { status: 200, json: list };
      const m = /^\/sites\/site_1\/deploys\/([^/]+)\/restore$/.exec(r.path);
      if (r.method === 'POST' && m) {
        state.restored.push(m[1]);
        const custom = opts.restore?.(m[1]);
        if (opts.follows !== false) state.live = m[1];
        return custom ?? { status: 201, json: deploy(m[1]) };
      }
      return undefined;
    };
    return state;
  }

  it('lists the ready production deploys published once, newest first, with what the site serves', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    history(net, [
      deploy('dpl_10'),
      deploy('dpl_12'),
      deploy('dpl_11', { deploy_ssl_url: 'http://not-https.example' }),
      deploy('dpl_09', { context: 'deploy-preview' }),
      deploy('dpl_08', { state: 'error' }),
      deploy('dpl_04', { skipped: true }),
      deploy('dpl_07', { draft: true }),
      deploy('dpl_06', { published_at: null }),
      deploy('dpl_05', { site_id: 'site_other' }),
      deploy('bad id/with slash'),
      'not a deploy'
    ]);
    const got = await a.listDeployments!(TOKEN, target);
    expect(got.live).toMatchObject({ deployId: 'dpl_12', url: 'https://books.example/' });
    expect(got.deployments).toEqual([
      { deployId: 'dpl_12', createdAt: '2026-11-12T10:00:00.000Z', url: 'https://dpl_12--bookshop.netlify.app/' },
      { deployId: 'dpl_11', createdAt: '2026-11-11T10:00:00.000Z', url: null },
      { deployId: 'dpl_10', createdAt: '2026-11-10T10:00:00.000Z', url: 'https://dpl_10--bookshop.netlify.app/' }
    ]);
    // Netlify filters to production's ready deploys first, so previews can't crowd them off the page; and what the site
    // serves is read after the list, so a deploy that went live meanwhile is the one a rollback is compared with.
    const reads = net.requests.map((r) => `${r.method} ${r.path}`);
    expect(reads).toEqual(['GET /sites/site_1/deploys?production=true&state=ready&page=1&per_page=20', 'GET /sites/site_1']);
    expect(a.capabilities.targets.site).toMatchObject({ rollback: true });
  });

  it('says a list it cannot read, a refused token or a site gone, without the token', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    history(net, { not: 'a list' } as unknown as unknown[]);
    expect(await failing(a.listDeployments!(TOKEN, target))).toMatchObject({ code: 'failed' });
    net.intercept = () => ({ status: 401, json: { message: `bad ${TOKEN}` } });
    expect(await failing(a.listDeployments!(TOKEN, target))).toMatchObject({ code: 'auth-rejected' });
    net.intercept = null;
    expect(await failing(a.listDeployments!(TOKEN, { ...target, siteId: 'site_gone' }))).toMatchObject({ code: 'not-found' });
  });

  it('restores the deploy chosen with one request, and returns it once the site serves it', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    const state = history(net, [deploy('dpl_12'), deploy('dpl_10')]);
    const live = await a.rollbackDeployment!(TOKEN, target, 'dpl_10', new AbortController().signal);
    expect(live).toMatchObject({ deployId: 'dpl_10', url: 'https://books.example/' });
    expect(state.restored).toEqual(['dpl_10']);
    expect(net.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual(['/sites/site_1/deploys/dpl_10/restore']);
  });

  it('reads what the site serves until it is the deploy restored, without asking again', async () => {
    const net = fakeNetlify();
    const { a, slept } = adapter(net);
    const state = history(net, [], { follows: false });
    let reads = 0;
    const serve = net.intercept!;
    net.intercept = (r) => {
      if (r.method === 'GET' && r.path === '/sites/site_1' && ++reads === 3) state.live = 'dpl_10';
      return serve(r);
    };
    expect(await a.rollbackDeployment!(TOKEN, target, 'dpl_10', new AbortController().signal)).toMatchObject({ deployId: 'dpl_10' });
    expect(reads).toBe(3);
    expect(slept.length).toBe(2);
    expect(state.restored).toEqual(['dpl_10']);
  });

  it('says a refusal as Netlify’s definite answer, a deploy gone as one to choose again, and never sends it twice', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    const state = history(net, [], { restore: () => ({ status: 422, json: { message: 'Deploy cannot be restored' } }), follows: false });
    expect(await failing(a.rollbackDeployment!(TOKEN, target, 'dpl_10', new AbortController().signal))).toMatchObject({ code: 'failed' });
    history(net, [], { restore: () => ({ status: 404, json: {} }), follows: false });
    const gone = await failing(a.rollbackDeployment!(TOKEN, target, 'dpl_10', new AbortController().signal));
    expect(gone.code).toBe('failed');
    expect(gone.message).toMatch(/no longer has that deploy/);
    history(net, [], { restore: () => ({ status: 403, json: { message: `nope ${TOKEN}` } }), follows: false });
    expect(await failing(a.rollbackDeployment!(TOKEN, target, 'dpl_10', new AbortController().signal))).toMatchObject({
      code: 'auth-rejected'
    });
    expect(state.restored).toEqual(['dpl_10']);
    // One POST for every refusal, none of them asked twice.
    expect(net.requests.filter((r) => r.method === 'POST').length).toBe(3);
  });

  it('asks what the site serves after a restore whose answer did not come: put back is put back, otherwise its outcome is unknown', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    // Taken, though its answer was lost on the way.
    let state = history(net, [], { restore: () => 'lost' });
    expect(await a.rollbackDeployment!(TOKEN, target, 'dpl_10', new AbortController().signal)).toMatchObject({ deployId: 'dpl_10' });
    expect(state.restored).toEqual(['dpl_10']);
    // Lost, and the site still serves the deploy before: it may yet go live, so it is unknown, naming the deploy.
    state = history(net, [], { restore: () => 'lost', follows: false });
    const unknown = await failing(a.rollbackDeployment!(TOKEN, target, 'dpl_10', new AbortController().signal));
    expect(unknown).toMatchObject({ code: 'outcome-unknown', deployId: 'dpl_10' });
    expect(state.restored).toEqual(['dpl_10']);
    // A server error may have been done too.
    history(net, [], { restore: () => ({ status: 502, json: {} }), follows: false });
    expect(await failing(a.rollbackDeployment!(TOKEN, target, 'dpl_10', new AbortController().signal))).toMatchObject({
      code: 'outcome-unknown'
    });
    // So may a request that timed out at Netlify: one taken is found by what the site serves, and not sent again.
    state = history(net, [], { restore: () => ({ status: 408, json: {} }) });
    expect(await a.rollbackDeployment!(TOKEN, target, 'dpl_10', new AbortController().signal)).toMatchObject({ deployId: 'dpl_10' });
    expect(state.restored).toEqual(['dpl_10']);
    // Taken, but the site serves another after it.
    history(net, [], { follows: false });
    expect((await failing(a.rollbackDeployment!(TOKEN, target, 'dpl_10', new AbortController().signal))).message).toMatch(
      /now serves another/
    );
  });

  it('sends nothing once called off before it asks, and leaves it unknown when called off after', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    const state = history(net, []);
    const stop = new AbortController();
    stop.abort();
    expect(await failing(a.rollbackDeployment!(TOKEN, target, 'dpl_10', stop.signal))).toMatchObject({ code: 'cancelled' });
    expect(state.restored).toEqual([]);
    const later = new AbortController();
    history(net, [], { restore: () => (later.abort(), 'hang') });
    expect(await failing(a.rollbackDeployment!(TOKEN, target, 'dpl_10', later.signal))).toMatchObject({
      code: 'outcome-unknown',
      deployId: 'dpl_10'
    });
  });
});

describe('Netlify: checking the target before a publish builds (#2652)', () => {
  const target = { accountId: 'acc_books', kind: 'site' as const, siteId: 'site_1' };
  const signal = () => new AbortController().signal;

  it('asks for the site once, and resolves when the token reaches it in its team', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    await a.checkTarget!(TOKEN, target, signal());
    expect(net.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /sites/site_1']);
  });

  it('says a connection that failed outright as unreachable, once, and a slow answer as nothing definite', async () => {
    const net = fakeNetlify();
    net.intercept = () => 'lost';
    const { a } = adapter(net);
    const offline = await failing(a.checkTarget!(TOKEN, target, signal()));
    expect(offline).toBeInstanceOf(HostingUnreachable);
    expect(offline.message).toBe('Netlify could not be reached. Check your internet connection, then try again.');
    expect(net.requests).toHaveLength(1);
    net.intercept = () => 'hang';
    const slow = await failing(adapter(net, { requestMs: 20 }).a.checkTarget!(TOKEN, target, signal()));
    expect(slow).not.toBeInstanceOf(HostingUnreachable);
    expect(slow.code).toBe('failed');
    // An answer cut off on the way came from Netlify, so it was reached.
    net.intercept = () => 'cut-off';
    const cut = await failing(a.checkTarget!(TOKEN, target, signal()));
    expect(cut).not.toBeInstanceOf(HostingUnreachable);
    expect(cut.code).toBe('failed');
  });

  it('calls the request off with the publish, without waiting for it to time out', async () => {
    const net = fakeNetlify();
    net.intercept = () => 'hang';
    const off = new AbortController();
    const check = adapter(net).a.checkTarget!(TOKEN, target, off.signal);
    await expect.poll(() => net.requests.length).toBe(1);
    off.abort();
    expect(await failing(check)).toMatchObject({ code: 'cancelled' });
  });

  it('says a refused token, a site that is gone and a site now in another team, and nothing definite for a busy Netlify', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    expect(await failing(a.checkTarget!('nfp_revoked', target, signal()))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Connect Netlify again')
    });
    expect(await failing(a.checkTarget!(TOKEN, { ...target, siteId: 'site_gone' }, signal()))).toMatchObject({ code: 'not-found' });
    // Another site than the one asked for is not it; the same site joined to its team by slug alone still is.
    net.intercept = (r) => (r.path === '/sites/site_1' ? { status: 200, json: { id: 'site_other', name: 'other' } } : undefined);
    expect(await failing(a.checkTarget!(TOKEN, target, signal()))).toMatchObject({ code: 'not-found' });
    net.intercept = (r) =>
      r.path === '/sites/site_1'
        ? { status: 200, json: { id: 'site_1', name: 'bookshop', account_id: 'acc_unlisted', account_slug: 'bookshop-team' } }
        : undefined;
    await a.checkTarget!(TOKEN, target, signal());
    net.intercept = () => ({ status: 503 });
    const before = net.requests.length;
    const busy = await failing(a.checkTarget!(TOKEN, target, signal()));
    expect(busy).toMatchObject({ code: 'failed' });
    expect(busy).not.toBeInstanceOf(HostingUnreachable);
    expect(net.requests.length - before).toBe(1);
  });
});

describe('Netlify: deploying', () => {
  it('sends every SHA1, uploads one file for each content Netlify needs, and returns the live address', async () => {
    const net = fakeNetlify();
    const { files, reads } = filesOf(website);
    // Netlify already has the about page and the 404 page from an earlier deployment.
    net.has.add(sha1(website['about/index.html'])).add(sha1(website['404.html']));
    const { a } = adapter(net);
    const req = request(files);
    const outcome = await a.deployFiles(TOKEN, req);
    expect(outcome).toEqual({ deployId: 'dpl_1', url: 'https://books.example/' });

    const create = net.requests.find((r) => r.method === 'POST')!;
    expect(create.path).toBe('/sites/site_1/deploys');
    expect(create.json).toEqual({ files: Object.fromEntries(files.map((f) => [`/${f.path}`, f.sha1])), draft: false, async: false });
    // _redirects, _headers and the form's markup go as they were built; of two copies of one content, one goes.
    const uploaded = Object.fromEntries(net.uploads.map((u) => [u.path, u.bytes.toString('latin1')]));
    expect(Object.keys(uploaded).sort()).toEqual([
      '_headers',
      '_redirects',
      'images/a copy (1) 100%.png',
      'images/café.svg',
      'index.html',
      'twin/one.css'
    ]);
    for (const [path, bytes] of Object.entries(uploaded))
      expect(bytes).toBe(Buffer.from(website[path as keyof typeof website]).toString('latin1'));
    expect(reads.sort()).toEqual(Object.keys(uploaded).sort());
    expect(net.requests.filter((r) => r.method === 'PUT').map((r) => r.path)).toContain(
      '/deploys/dpl_1/files/images/a%20copy%20(1)%20100%25.png'
    );
    expect(net.requests.filter((r) => r.method === 'PUT').map((r) => r.path)).toContain('/deploys/dpl_1/files/images/caf%C3%A9.svg');
    // Counted from what Netlify had, to every file: the copy counts with the file uploaded for it.
    expect(req.progress[0]).toEqual([2, 9]);
    expect(req.progress.at(-1)).toEqual([9, 9]);
    expect(req.progress).toHaveLength(7);
    expect(req.progress.every(([d], i) => i === 0 || d > req.progress[i - 1]![0])).toBe(true);
    expect(net.deploys.get('dpl_1')!.state).toBe('ready');
    expect(net.requests.some((r) => r.path.endsWith('/cancel'))).toBe(false);
  });

  it('asks a large website to be worked out asynchronously, and waits for Netlify’s list of what it needs', async () => {
    const net = fakeNetlify();
    net.preparePolls = 2;
    const entries: Record<string, string> = {};
    for (let i = 0; i < 101; i++) entries[`p/${i}.html`] = `<p>${i}</p>`;
    net.has.add(sha1('<p>0</p>'));
    const { files } = filesOf(entries);
    const { a } = adapter(net);
    expect(await a.deployFiles(TOKEN, request(files))).toEqual({ deployId: 'dpl_1', url: 'https://books.example/' });
    expect(net.requests.find((r) => r.method === 'POST')!.json).toMatchObject({ async: true });
    // The first answer's empty list was not taken as Netlify needing nothing.
    expect(net.uploads).toHaveLength(100);
    expect(net.uploads.map((u) => u.path)).not.toContain('p/0.html');
  });

  it('uploads nothing when Netlify has every content, and still waits until it is live', async () => {
    const net = fakeNetlify();
    const { files, reads } = filesOf({ 'index.html': 'same' });
    net.has.add(sha1('same'));
    net.processPolls = 3;
    const { a } = adapter(net);
    const req = request(files);
    expect(await a.deployFiles(TOKEN, req)).toEqual({ deployId: 'dpl_1', url: 'https://books.example/' });
    expect(net.uploads).toEqual([]);
    expect(reads).toEqual([]);
    expect(req.progress).toEqual([[1, 1]]);
    expect(net.requests.filter((r) => r.method === 'GET' && r.path === '/sites/site_1/deploys/dpl_1').length).toBeGreaterThanOrEqual(3);
  });

  it('waits for the site to serve a ready deployment, and says when publishing is locked', async () => {
    const net = fakeNetlify();
    net.publishLate = 3;
    const { a } = adapter(net);
    expect(await a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'late' }).files))).toEqual({
      deployId: 'dpl_1',
      url: 'https://books.example/'
    });
    expect(net.requests.filter((r) => r.path === '/sites/site_1').length).toBeGreaterThanOrEqual(3);

    const locked = fakeNetlify();
    locked.locked = true;
    const err = await failing(adapter(locked).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'locked' }).files)));
    expect(err).toMatchObject({ code: 'failed', message: expect.stringMatching(/publishing is locked/) });
    // Nothing to call off: Netlify has it, ready, and not live.
    expect(locked.requests.some((r) => r.path.endsWith('/cancel'))).toBe(false);
  });

  it('says what Netlify said of a deployment that failed, never with the token', async () => {
    const net = fakeNetlify();
    net.intercept = (r) =>
      r.method === 'GET' && r.path === '/sites/site_1/deploys/dpl_1'
        ? { status: 200, json: { id: 'dpl_1', state: 'error', error_message: 'Deploy directory has a file that is too large' } }
        : undefined;
    const { a } = adapter(net);
    expect(await failing(a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files)))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/could not publish the new version\. It said: Deploy directory has a file that is too large/)
    });
    // Said back by Netlify where the quote is cut short: none of it is kept.
    const echoed = fakeNetlify();
    echoed.intercept = (r) =>
      r.method === 'GET' && r.path.includes('/deploys/')
        ? { status: 200, json: { id: 'dpl_1', state: 'error', error_message: `${'x'.repeat(260)} Authorization: Bearer ${TOKEN}` } }
        : undefined;
    const err = await failing(adapter(echoed).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files)));
    expect(err.message).not.toContain(TOKEN.slice(0, 12));
  });

  it('refuses a file Netlify cannot take by its name before asking for anything', async () => {
    const net = fakeNetlify();
    const err = await failing(adapter(net).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x', 'notes/what?.txt': 'y' }).files)));
    expect(err).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/cannot publish notes\/what\?\.txt: a file’s name may not have # or \?/)
    });
    expect(net.requests).toEqual([]);
  });

  it('keeps an upload Netlify took when its answer is cut off', async () => {
    const net = fakeNetlify();
    net.intercept = (r) => (r.method === 'PUT' ? 'cut-off' : undefined);
    const { a } = adapter(net);
    expect(await a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files))).toEqual({
      deployId: 'dpl_1',
      url: 'https://books.example/'
    });
    expect(net.requests.filter((r) => r.method === 'PUT')).toHaveLength(1);
    expect(net.requests.some((r) => r.path.endsWith('/cancel'))).toBe(false);
  });

  it('refuses outright, without the token, a revoked token, a site gone and a deployment limit', async () => {
    const { files } = filesOf({ 'index.html': 'x' });
    const revoked = adapter(fakeNetlify()).a;
    expect(await failing(revoked.deployFiles(`${TOKEN}-old`, request(files)))).toMatchObject({ code: 'auth-rejected' });
    expect(await failing(revoked.deployFiles(TOKEN, request(files, { siteId: 'site_gone' })))).toMatchObject({
      code: 'not-found',
      message: expect.stringMatching(/Choose the site again/)
    });

    // Limited once with a short wait: asked for again once, after it.
    const net = fakeNetlify();
    let limited = 0;
    net.intercept = (r) =>
      r.method === 'POST' && r.path.endsWith('/deploys') && limited++ < 1 ? { status: 429, headers: { 'Retry-After': '2' } } : undefined;
    const { a, slept } = adapter(net);
    expect(await a.deployFiles(TOKEN, request(files))).toMatchObject({ deployId: 'dpl_1' });
    expect(slept[0]).toBe(2000);
    // Limited again, or asked to wait too long: said, and asked for no more.
    const again = fakeNetlify();
    again.intercept = (r) =>
      r.method === 'POST' && r.path.endsWith('/deploys') ? { status: 429, headers: { 'Retry-After': '1' } } : undefined;
    expect(await failing(adapter(again).a.deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/limiting requests/)
    });
    expect(again.requests.filter((r) => r.method === 'POST')).toHaveLength(2);
    const long = fakeNetlify();
    long.intercept = (r) =>
      r.method === 'POST' ? { status: 429, headers: { 'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 3600) } } : undefined;
    // A day's limit says how long it is until it lifts.
    expect(await failing(adapter(long).a.deployFiles(TOKEN, request(files)))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/Try again in about 60 minutes/)
    });
    expect(long.requests).toHaveLength(1);
    const day = fakeNetlify();
    day.intercept = (r) =>
      r.method === 'POST' ? { status: 429, headers: { 'Retry-After': new Date(Date.now() + 5 * 3600_000).toUTCString() } } : undefined;
    expect(await failing(adapter(day).a.deployFiles(TOKEN, request(files)))).toMatchObject({
      message: expect.stringMatching(/about 5 hours/)
    });
  });

  it('never asks again for a deployment whose answer was lost: it may be live', async () => {
    const net = fakeNetlify();
    net.intercept = (r) => (r.method === 'POST' && r.path.endsWith('/deploys') ? 'lost' : undefined);
    const err = await failing(adapter(net).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files)));
    expect(err.code).toBe('outcome-unknown');
    expect(net.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
    // A server error is no definite answer either.
    const broken = fakeNetlify();
    broken.intercept = (r) => (r.method === 'POST' ? { status: 502 } : undefined);
    expect((await failing(adapter(broken).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files)))).code).toBe(
      'outcome-unknown'
    );
  });

  it('tries an upload again when its answer is lost, and says nothing went live when an upload is refused', async () => {
    const net = fakeNetlify();
    let lost = 0;
    net.intercept = (r) => (r.method === 'PUT' && lost++ < 1 ? 'lost' : undefined);
    const { files } = filesOf({ 'a.html': 'a', 'b.html': 'b' });
    expect(await adapter(net).a.deployFiles(TOKEN, request(files))).toMatchObject({ deployId: 'dpl_1' });
    expect(net.requests.filter((r) => r.method === 'PUT')).toHaveLength(3);

    // Refused: the content was never taken, so the deployment cannot go live; it is called off.
    const refused = fakeNetlify();
    refused.intercept = (r) =>
      r.method === 'PUT' && r.path.endsWith('/b.html') ? { status: 401, json: { message: `bad ${TOKEN}` } } : undefined;
    const err = await failing(adapter(refused, { concurrency: 1 }).a.deployFiles(TOKEN, request(files)));
    expect(err.code).toBe('auth-rejected');
    expect(refused.requests.at(-1)).toMatchObject({ method: 'POST', path: '/deploys/dpl_1/cancel' });
  });

  it('says it is not known whether the deployment went live when the last upload may have reached Netlify', async () => {
    const net = fakeNetlify();
    // Every try at the one file is lost on the way back, and calling it off fails too.
    net.intercept = (r) => (r.method === 'PUT' ? 'lost' : r.path.endsWith('/cancel') ? { status: 500 } : undefined);
    const err = await failing(adapter(net).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files)));
    expect(err.code).toBe('outcome-unknown');
    expect(net.requests.filter((r) => r.method === 'PUT')).toHaveLength(3);
    // Called off at Netlify, it cannot go live: a definite failure.
    const calledOff = fakeNetlify();
    calledOff.intercept = (r) => (r.method === 'PUT' ? 'lost' : undefined);
    expect(await failing(adapter(calledOff).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files)))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/could not be reached/)
    });
  });

  it('calls off while waiting to ask again after a refusal: the deployment was never taken', async () => {
    const net = fakeNetlify();
    const stop = new AbortController();
    net.intercept = (r) => (r.method === 'POST' ? { status: 429, headers: { 'Retry-After': '5' } } : undefined);
    const { a } = adapter(net, { sleep: (ms, signal) => (ms === 5000 && stop.abort(), quickSleep!(ms, signal)) });
    expect(await failing(a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { signal: stop.signal })))).toMatchObject({
      code: 'cancelled'
    });
    expect(net.requests).toHaveLength(1);
  });

  it('keeps a deployment Netlify confirmed live, however it is stopped meanwhile', async () => {
    // Live in the very answer to asking for it: called off as the count is said, still returned, never called off.
    for (const sslUrl of ['https://books.example', null]) {
      const net = fakeNetlify();
      const stop = new AbortController();
      net.intercept = (r) =>
        r.method === 'POST' && r.path.endsWith('/deploys')
          ? { status: 200, json: { id: 'dpl_7', state: 'ready', required: [], published_at: '2026-11-30T10:00:00Z', ssl_url: sslUrl } }
          : undefined;
      const req = request(filesOf({ 'index.html': 'x' }).files, { signal: stop.signal, onProgress: () => stop.abort() });
      expect(await adapter(net).a.deployFiles(TOKEN, req)).toEqual({ deployId: 'dpl_7', url: 'https://books.example/' });
      expect(net.requests.some((r) => r.path.endsWith('/cancel'))).toBe(false);
    }
  });

  it('says where a confirmed deployment is served when Netlify leaves its address out', async () => {
    // Confirmed in the answer to asking for it, with no address, and the site cannot be asked: its netlify.app address.
    const net = fakeNetlify();
    const stop = new AbortController();
    net.intercept = (r) =>
      r.method === 'POST' && r.path.endsWith('/deploys')
        ? { status: 200, json: { id: 'dpl_7', name: 'bookshop', state: 'ready', required: [], published_at: '2026-11-30T10:00:00Z' } }
        : r.path === '/sites/site_1'
          ? { status: 503 }
          : undefined;
    const req = request(filesOf({ 'index.html': 'x' }).files, { signal: stop.signal, onProgress: () => stop.abort() });
    expect(await adapter(net).a.deployFiles(TOKEN, req)).toEqual({ deployId: 'dpl_7', url: 'https://bookshop.netlify.app/' });

    // Confirmed only in the answer to calling it off, with no address: the site's, asked for.
    const late = fakeNetlify();
    late.processPolls = 1000;
    late.cancelReply = { status: 201, json: { id: 'dpl_1', state: 'ready', published_at: '2026-11-30T10:00:00Z' } };
    const stop2 = new AbortController();
    const run = adapter(late).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { signal: stop2.signal }));
    await new Promise((r) => setTimeout(r, 20));
    stop2.abort();
    expect(await run).toEqual({ deployId: 'dpl_1', url: 'https://books.example/' });
  });

  it('says a live deployment is served at the site’s netlify.app address when Netlify gives no HTTPS one', async () => {
    const net = fakeNetlify();
    delete net.sites[0]!.ssl_url;
    expect(await adapter(net).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files))).toEqual({
      deployId: 'dpl_1',
      url: 'https://bookshop.netlify.app/'
    });
  });

  it('says a run called off as called off, though its deadline passes while a read ends', async () => {
    const net = fakeNetlify();
    const stop = new AbortController();
    let release!: () => void;
    let readStarted!: () => void;
    const started = new Promise<void>((r) => (readStarted = r));
    const { files } = filesOf({ 'a.html': 'a', 'b.html': 'b' });
    files[0] = { ...files[0]!, read: () => new Promise<Buffer>((resolve) => (readStarted(), (release = () => resolve(Buffer.from('a'))))) };
    const run = adapter(net, { concurrency: 1, deployMs: 60 }).a.deployFiles(TOKEN, request(files, { signal: stop.signal }));
    await started;
    stop.abort();
    await new Promise((r) => setTimeout(r, 100));
    release();
    expect(await failing(run)).toMatchObject({ code: 'cancelled' });
  });

  it('calls off before anything is sent, and mid-upload once every read under way ends', async () => {
    const net = fakeNetlify();
    const stop = new AbortController();
    stop.abort();
    const { a } = adapter(net);
    expect(await failing(a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { signal: stop.signal })))).toMatchObject({
      code: 'cancelled'
    });
    expect(net.requests).toEqual([]);

    // Two files: the first read is held while the run is called off, so the second is never sent.
    const held = fakeNetlify();
    const mid = new AbortController();
    let release!: () => void;
    let readStarted!: () => void;
    const started = new Promise<void>((r) => (readStarted = r));
    const { files } = filesOf({ 'a.html': 'a', 'b.html': 'b' });
    files[0] = {
      ...files[0]!,
      read: () =>
        new Promise<Buffer>((resolve) => {
          readStarted();
          release = () => resolve(Buffer.from('a'));
        })
    };
    let settled = false;
    const run = adapter(held, { concurrency: 1 })
      .a.deployFiles(TOKEN, request(files, { signal: mid.signal }))
      .finally(() => (settled = true));
    await started;
    mid.abort();
    await new Promise((r) => setTimeout(r, 20));
    // Not settled while a file is still being read.
    expect(settled).toBe(false);
    release();
    const err = await failing(run);
    expect(err.code).toBe('cancelled');
    expect(held.uploads).toEqual([]);
    expect(held.requests.at(-1)).toMatchObject({ method: 'POST', path: '/deploys/dpl_1/cancel' });
  });

  it('calls off once everything is uploaded only when Netlify confirms it, and returns a deployment that went live', async () => {
    const net = fakeNetlify();
    net.processPolls = 1000;
    const stop = new AbortController();
    const { a } = adapter(net);
    const run = a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { signal: stop.signal }));
    await new Promise((r) => setTimeout(r, 20));
    stop.abort();
    expect(await failing(run)).toMatchObject({ code: 'cancelled' });

    const unsure = fakeNetlify();
    unsure.processPolls = 1000;
    unsure.cancelReply = { status: 422, json: { message: 'Cannot cancel' } };
    const stop2 = new AbortController();
    const run2 = adapter(unsure).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { signal: stop2.signal }));
    await new Promise((r) => setTimeout(r, 20));
    stop2.abort();
    expect((await failing(run2)).code).toBe('outcome-unknown');

    // Live by the time it is called off: what went live is returned.
    const live = fakeNetlify();
    live.processPolls = 1000;
    live.cancelReply = {
      status: 200,
      json: { id: 'dpl_1', state: 'ready', published_at: '2026-11-30T10:00:00Z', ssl_url: 'https://books.example' }
    };
    const stop3 = new AbortController();
    const run3 = adapter(live).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { signal: stop3.signal }));
    await new Promise((r) => setTimeout(r, 20));
    stop3.abort();
    expect(await run3).toEqual({ deployId: 'dpl_1', url: 'https://books.example/' });
  });

  it('calls off a deployment that takes too long, and says so', async () => {
    const net = fakeNetlify();
    net.processPolls = 100_000;
    const err = await failing(adapter(net, { deployMs: 40 }).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files)));
    expect(err).toMatchObject({ code: 'failed', message: expect.stringMatching(/took too long/) });
    expect(net.requests.at(-1)).toMatchObject({ method: 'POST', path: '/deploys/dpl_1/cancel' });
    // Netlify would not call it off: it may yet go live.
    const stuck = fakeNetlify();
    stuck.processPolls = 100_000;
    stuck.cancelReply = { status: 500 };
    expect((await failing(adapter(stuck, { deployMs: 40 }).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files)))).code).toBe(
      'outcome-unknown'
    );
  });
});

const serverRequest = (
  artifact: ServerBuildArtifact,
  extra: Partial<ServerDeployRequest> = {}
): ServerDeployRequest & { progress: [number, number][] } => {
  const progress: [number, number][] = [];
  return {
    accountId: 'acc_books',
    siteId: 'site_1',
    kind: 'site',
    artifact,
    signal: new AbortController().signal,
    onProgress: (d, t) => progress.push([d, t]),
    progress,
    ...extra
  };
};

const FULL_ASSETS = {
  'index.html':
    '<!doctype html><html><body><form name="contact" method="POST" data-netlify="true" netlify-honeypot="bot-field"><input type="hidden" name="form-name" value="contact"><input name="email"></form></body></html>',
  '404.html': '<!doctype html><title>Not found</title>',
  'about/index.html': '<!doctype html><title>About</title>',
  '_app/immutable/app.js': 'export const start = () => {};',
  _redirects: '/old /about/ 301\n'
};

describe('Netlify: form detection for Netlify Forms (#2991)', () => {
  /** A fake Netlify whose site_1 has form detection `on` or off, with other processing settings beside it. */
  function withDetection(on: boolean) {
    const net = fakeNetlify();
    net.sites[0]!.processing_settings = { html: { pretty_urls: true }, skip: false, ignore_html_forms: !on };
    return net;
  }
  const said = () => {
    const messages: string[] = [];
    return { messages, warn: (m: string) => void messages.push(m) };
  };
  const contact = { 'index.html': '<form name="contact" method="POST" data-netlify="true"><input name="email"></form>' };

  it('turns form detection on, keeping the site’s other settings, before the deployment is made', async () => {
    const net = withDetection(false);
    const { a } = adapter(net);
    const { messages, warn } = said();
    const order: string[] = [];
    net.intercept = (r) => void order.push(`${r.method} ${r.path}`);
    const beforeLive = async () => void order.push('beforeLive');
    expect(await a.deployFiles(TOKEN, request(filesOf(contact).files, { netlifyForms: true, warn, beforeLive }))).toEqual({
      deployId: 'dpl_1',
      url: 'https://books.example/'
    });
    const patch = net.requests.find((r) => r.method === 'PATCH')!;
    expect(patch.path).toBe('/sites/site_1');
    expect(patch.json).toEqual({ processing_settings: { html: { pretty_urls: true }, skip: false, ignore_html_forms: false } });
    expect(net.sites[0]!.processing_settings).toEqual({ html: { pretty_urls: true }, skip: false, ignore_html_forms: false });
    // On when Netlify made the deployment, which is when it finds the form; the target asked about before anything is
    // written, and last, after it.
    expect(net.deploys.get('dpl_1')!.formDetection).toBe(true);
    expect(order.slice(0, order.indexOf('POST /sites/site_1/deploys') + 1)).toEqual([
      'beforeLive',
      'GET /sites/site_1',
      'PATCH /sites/site_1',
      'beforeLive',
      'POST /sites/site_1/deploys'
    ]);
    expect(messages).toEqual([]);
  });

  it('changes nothing when detection is on already, or no page has a form for Netlify Forms', async () => {
    const on = withDetection(true);
    const { messages, warn } = said();
    const order: string[] = [];
    on.intercept = (r) => void order.push(`${r.method} ${r.path}`);
    await adapter(on).a.deployFiles(
      TOKEN,
      request(filesOf(contact).files, { netlifyForms: true, warn, beforeLive: async () => void order.push('beforeLive') })
    );
    expect(on.requests.filter((r) => r.method === 'PATCH')).toEqual([]);
    expect(on.deploys.get('dpl_1')!.formDetection).toBe(true);
    expect(order.slice(0, order.indexOf('POST /sites/site_1/deploys') + 1)).toEqual([
      'beforeLive',
      'GET /sites/site_1',
      'beforeLive',
      'POST /sites/site_1/deploys'
    ]);
    expect(messages).toEqual([]);

    const off = withDetection(false);
    await adapter(off).a.deployFiles(TOKEN, request(filesOf({ 'index.html': '<p>Hello</p>' }).files, { warn }));
    expect(off.requests.filter((r) => r.path === '/sites/site_1')).toEqual([]);
    expect(messages).toEqual([]);
  });

  it('still publishes when Netlify refuses the change, and says what to do', async () => {
    for (const reply of [
      { status: 403, json: { message: 'Forbidden' } },
      { status: 422, json: { message: 'Invalid processing settings' } }
    ]) {
      const net = withDetection(false);
      net.intercept = (r) => (r.method === 'PATCH' ? reply : undefined);
      const { messages, warn } = said();
      expect(await adapter(net).a.deployFiles(TOKEN, request(filesOf(contact).files, { netlifyForms: true, warn }))).toMatchObject({
        deployId: 'dpl_1'
      });
      expect(net.requests.filter((r) => r.method === 'PATCH')).toHaveLength(1);
      // Refused outright: not asked again what the site has.
      expect(net.requests.filter((r) => r.method === 'GET' && r.path === '/sites/site_1')).toHaveLength(1);
      expect(net.deploys.get('dpl_1')!.formDetection).toBe(false);
      expect(messages).toEqual([FORM_DETECTION_OFF]);
      expect(FORM_DETECTION_OFF).toMatch(/Turn on form detection under Forms/);
    }
  });

  it('asks again after a lost answer, and says nothing when Netlify took the change', async () => {
    const net = withDetection(false);
    net.intercept = (r) => (r.method === 'PATCH' ? 'lost' : undefined);
    const { messages, warn } = said();
    await adapter(net).a.deployFiles(TOKEN, request(filesOf(contact).files, { netlifyForms: true, warn }));
    // Sent once, as a lost answer may mean Netlify has it: what the site has now is read instead, before the deployment.
    expect(net.requests.filter((r) => r.method === 'PATCH')).toHaveLength(1);
    const asked = net.requests.map((r) => `${r.method} ${r.path}`);
    expect(asked.slice(0, asked.indexOf('POST /sites/site_1/deploys'))).toEqual([
      'GET /sites/site_1',
      'PATCH /sites/site_1',
      'GET /sites/site_1'
    ]);
    expect(net.deploys.get('dpl_1')!.formDetection).toBe(true);
    expect(messages).toEqual([]);

    // Its server's error, with the change not taken: said.
    const failed = withDetection(false);
    failed.intercept = (r) => (r.method === 'PATCH' ? { status: 502 } : undefined);
    const later = said();
    await adapter(failed).a.deployFiles(TOKEN, request(filesOf(contact).files, { netlifyForms: true, warn: later.warn }));
    const read = failed.requests.map((r) => `${r.method} ${r.path}`);
    expect(read.slice(0, read.indexOf('POST /sites/site_1/deploys'))).toEqual([
      'GET /sites/site_1',
      'PATCH /sites/site_1',
      'GET /sites/site_1'
    ]);
    expect(later.messages).toEqual([FORM_DETECTION_OFF]);
  });

  it('makes no deployment when the target changed while detection was turned on, or the publish was called off or took too long', async () => {
    const net = withDetection(false);
    const beforeLive = async () => {
      if (net.requests.some((r) => r.method === 'PATCH')) throw new HostingError('failed', 'The site now serves another deployment.');
    };
    const e = await failing(adapter(net).a.deployFiles(TOKEN, request(filesOf(contact).files, { netlifyForms: true, beforeLive })));
    expect(e.message).toBe('The site now serves another deployment.');
    expect(net.requests.filter((r) => r.method === 'PATCH')).toHaveLength(1);
    expect(net.requests.some((r) => r.method === 'POST')).toBe(false);

    // Changed before the publish reached Netlify: nothing is written to the site.
    const changed = withDetection(false);
    const refused = await failing(
      adapter(changed).a.deployFiles(
        TOKEN,
        request(filesOf(contact).files, {
          netlifyForms: true,
          beforeLive: async () => Promise.reject(new HostingError('failed', 'The site now serves another deployment.'))
        })
      )
    );
    expect(refused.message).toBe('The site now serves another deployment.');
    expect(changed.requests).toEqual([]);
    expect(changed.sites[0]!.processing_settings).toMatchObject({ ignore_html_forms: true });

    const off = withDetection(false);
    const caller = new AbortController();
    off.intercept = (r) => {
      if (r.method !== 'PATCH') return undefined;
      caller.abort();
      return 'hang';
    };
    const { messages, warn } = said();
    const stopped = await failing(
      adapter(off).a.deployFiles(TOKEN, request(filesOf(contact).files, { netlifyForms: true, signal: caller.signal, warn }))
    );
    expect(stopped.code).toBe('cancelled');
    expect(off.requests.some((r) => r.method === 'POST')).toBe(false);

    // The deployment's own deadline passes while Netlify is asked about the site.
    const slow = withDetection(false);
    slow.intercept = (r) => (r.method === 'GET' && r.path === '/sites/site_1' ? 'hang' : undefined);
    const late = await failing(
      adapter(slow, { deployMs: 20 }).a.deployFiles(TOKEN, request(filesOf(contact).files, { netlifyForms: true, warn }))
    );
    expect([late.code, late.message]).toEqual([
      'failed',
      'Netlify took too long with the deployment, so it was called off. Try publishing again in a few minutes.'
    ]);
    expect(slow.requests.some((r) => r.method === 'PATCH' || r.method === 'POST')).toBe(false);
    expect(messages).toEqual([]);
  });

  it('turns detection on before a full site’s deployment too', async () => {
    const net = withDetection(false);
    const { a } = adapter(net);
    expect(await a.deployServer!(TOKEN, serverRequest(netlifyArtifact({ assets: FULL_ASSETS }), { netlifyForms: true }))).toMatchObject({
      deployId: 'dpl_1'
    });
    expect(net.requests.filter((r) => r.method === 'PATCH').map((r) => r.json)).toEqual([
      { processing_settings: { html: { pretty_urls: true }, skip: false, ignore_html_forms: false } }
    ]);
    expect(net.deploys.get('dpl_1')!.formDetection).toBe(true);
  });
});

describe('Netlify: full sites', () => {
  it('says it takes a full site and the site’s variables', () => {
    expect(adapter(fakeNetlify()).a.capabilities).toEqual({
      targets: { site: { modes: ['static', 'full'], env: true, domains: true, rollback: true, previews: true } }
    });
  });

  it('sends the files and the function with its routes, uploads only the files and functions Netlify needs, and waits until it is live', async () => {
    const net = fakeNetlify();
    net.has.add(sha1(FULL_ASSETS['about/index.html']));
    const { a } = adapter(net);
    const req = serverRequest(netlifyArtifact({ assets: FULL_ASSETS }));
    expect(await a.deployServer!(TOKEN, req)).toEqual({ deployId: 'dpl_1', url: 'https://books.example/' });

    const create = net.requests.find((r) => r.method === 'POST')!;
    expect(create.path).toBe('/sites/site_1/deploys');
    const body = create.json as {
      files: Record<string, string>;
      functions: Record<string, string>;
      functions_config: unknown;
      draft: boolean;
      async: boolean;
    };
    // The publish folder, with the Frameworks API's headers as _headers, and none of the server code as a file.
    expect(Object.keys(body.files).sort()).toEqual([
      '/404.html',
      '/_app/immutable/app.js',
      '/_headers',
      '/_redirects',
      '/about/index.html',
      '/index.html'
    ]);
    const fn = net.fnUploads[0]!;
    expect(body.functions).toEqual({ 'sveltekit-render': sha256(fn.bytes) });
    expect(body.functions_config).toEqual({
      'sveltekit-render': {
        display_name: 'SvelteKit server',
        generator: '@sveltejs/adapter-netlify@7.1.0',
        routes: [{ pattern: '/*', expression: '^(?:\\/(.*))\\/?$', methods: [], prefer_static: true }],
        excluded_routes: [{ pattern: '/.netlify/*', expression: '^\\/\\.netlify(?:\\/(.*))\\/?$' }],
        build_data: { bootstrapVersion: '2.24.0', runtimeAPIVersion: 2 },
        priority: 0
      }
    });
    expect(body).toMatchObject({ draft: false, async: false });
    // The function goes as a v2 function: Netlify's runtime, streamed answers.
    expect(net.fnUploads).toHaveLength(1);
    expect(fn).toMatchObject({ name: 'sveltekit-render', query: '?runtime=nodejs24.x&invocation_mode=stream' });
    // The form's markup goes as it was built, so Netlify finds the form; the page Netlify had is not sent again.
    expect(net.uploads.map((u) => u.path).sort()).toEqual(['404.html', '_app/immutable/app.js', '_headers', '_redirects', 'index.html']);
    expect(net.uploads.find((u) => u.path === 'index.html')!.bytes.toString()).toBe(FULL_ASSETS['index.html']);
    expect(net.uploads.find((u) => u.path === '_headers')!.bytes.toString()).toBe(
      '/_app/immutable/*\n  cache-control: public, immutable, max-age=31536000\n'
    );
    // Every file and the function counted, from what Netlify had.
    expect(req.progress[0]).toEqual([1, 7]);
    expect(req.progress.at(-1)).toEqual([7, 7]);
    expect(net.deploys.get('dpl_1')!.state).toBe('ready');

    // The same build again: Netlify has the bundle, so only the deployment is asked for.
    net.uploads.length = 0;
    expect(await a.deployServer!(TOKEN, serverRequest(netlifyArtifact({ assets: FULL_ASSETS })))).toEqual({
      deployId: 'dpl_2',
      url: 'https://books.example/'
    });
    expect(net.fnUploads).toHaveLength(1);
    expect(net.uploads).toEqual([]);
    expect((net.requests.filter((r) => r.method === 'POST').at(-1)!.json as { functions: object }).functions).toEqual(body.functions);
  });

  it('waits for an asynchronous deployment to say which functions it needs', async () => {
    const net = fakeNetlify();
    net.preparePolls = 2;
    const assets = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`p/${i}.html`, `page ${i}`]));
    const req = serverRequest(netlifyArtifact({ assets, config: {} }));
    expect(await adapter(net).a.deployServer!(TOKEN, req)).toMatchObject({ deployId: 'dpl_1' });
    // A hundred files and a function are more than Netlify works out while it is asked: the function counts.
    expect(net.requests.find((r) => r.method === 'POST')!.json).toMatchObject({ async: true });
    expect(net.fnUploads).toHaveLength(1);
    expect(net.uploads).toHaveLength(100);
    expect(req.progress.at(-1)).toEqual([101, 101]);
  });

  it('says a function bundle Netlify refuses, and calls the deployment off', async () => {
    for (const status of [400, 413, 422]) {
      const net = fakeNetlify();
      net.intercept = (r) =>
        r.method === 'PUT' && r.path.includes('/functions/') ? { status, json: { message: `Invalid bundle for ${TOKEN}` } } : undefined;
      const err = await failing(adapter(net).a.deployServer!(TOKEN, serverRequest(netlifyArtifact({ assets: FULL_ASSETS }))));
      expect(err).toMatchObject({
        code: 'failed',
        message: expect.stringContaining(`Netlify refused the website’s server code (its function sveltekit-render, error ${status})`)
      });
      expect(net.requests.filter((r) => r.path.includes('/functions/'))).toHaveLength(1);
      expect(net.requests.some((r) => r.path === '/deploys/dpl_1/cancel')).toBe(true);
    }
  });

  it('says it is not known whether a deployment went live when asking for it timed out', async () => {
    const net = fakeNetlify();
    net.intercept = (r) => (r.method === 'POST' && r.path.endsWith('/deploys') ? { status: 408 } : undefined);
    expect(await failing(adapter(net).a.deployServer!(TOKEN, serverRequest(netlifyArtifact())))).toMatchObject({ code: 'outcome-unknown' });
    expect(net.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('says what Netlify said of a function that failed to bundle once uploaded, never with the token', async () => {
    const net = fakeNetlify();
    net.intercept = (r) =>
      r.method === 'GET' && r.path === '/sites/site_1/deploys/dpl_1' && net.fnUploads.length
        ? {
            status: 200,
            json: {
              id: 'dpl_1',
              state: 'error',
              error_message: `Failed to bundle function sveltekit-render: Cannot find module 'fake-kit/node' (token ${TOKEN})`
            }
          }
        : undefined;
    const err = await failing(adapter(net).a.deployServer!(TOKEN, serverRequest(netlifyArtifact({ assets: FULL_ASSETS }))));
    expect(err).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(
        /could not publish the new version\. It said: Failed to bundle function sveltekit-render: Cannot find module 'fake-kit\/node'/
      )
    });
  });

  it('is limited as any deployment is, and tries a function’s upload again after a short wait', async () => {
    const limited = fakeNetlify();
    limited.intercept = (r) =>
      r.method === 'POST' && r.path.endsWith('/deploys') ? { status: 429, headers: { 'Retry-After': '1' } } : undefined;
    expect(await failing(adapter(limited).a.deployServer!(TOKEN, serverRequest(netlifyArtifact())))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/limiting requests/)
    });
    expect(limited.requests.filter((r) => r.method === 'POST')).toHaveLength(2);
    const once = fakeNetlify();
    let left = 1;
    once.intercept = (r) =>
      r.method === 'PUT' && r.path.includes('/functions/') && left-- > 0 ? { status: 429, headers: { 'Retry-After': '1' } } : undefined;
    expect(await adapter(once).a.deployServer!(TOKEN, serverRequest(netlifyArtifact()))).toMatchObject({ deployId: 'dpl_1' });
    expect(once.fnUploads).toHaveLength(1);
  });

  it('refuses a function Netlify asks for that is not part of the website, or a list it cannot read', async () => {
    for (const [required_functions, said] of [
      [['f'.repeat(64)], /a function that is not part of the website/],
      ['all', /list of the functions it needs could not be read/],
      [[42], /list of the functions it needs could not be read/],
      [['F'.repeat(64)], /list of the functions it needs could not be read/]
    ] as const) {
      const net = fakeNetlify();
      // Netlify has the deployment, so calling it off is confirmed.
      net.deploys.set('dpl_1', {
        id: 'dpl_1',
        siteId: 'site_1',
        files: {},
        state: 'uploading',
        required: [],
        requiredFns: [],
        polls: 0,
        published_at: null,
        async: false
      });
      net.intercept = (r) =>
        r.method === 'POST' && r.path.endsWith('/deploys')
          ? { status: 200, json: { id: 'dpl_1', state: 'uploading', required: [], required_functions } }
          : undefined;
      const err = await failing(adapter(net).a.deployServer!(TOKEN, serverRequest(netlifyArtifact())));
      expect(err.code).toBe('failed');
      expect(err.message).toMatch(said);
      expect(net.requests.some((r) => r.method === 'PUT')).toBe(false);
    }
  });

  it('calls off reading the server code when the publish is called off, before asking Netlify for anything (#4287)', async () => {
    // A module being read when the publish is called off: its read answers with the abort (a task thread's does), or
    // answers anyway, with an import that would stop the publish; either way it is called off, nothing more is read
    // and nothing is sent.
    for (const answer of ['abort', 'loads'] as const) {
      const net = fakeNetlify();
      const controller = new AbortController();
      const scans: Array<AbortSignal | undefined> = [];
      let reading!: () => void;
      const begun = new Promise<void>((done) => (reading = done));
      const scanModule: ModuleScanner = (bytes, signal) => {
        scans.push(signal);
        reading();
        return new Promise((resolve, reject) =>
          signal!.addEventListener(
            'abort',
            () => (answer === 'abort' ? reject(signal!.reason) : resolve([{ spec: 'left-pad', dynamic: false }])),
            {
              once: true
            }
          )
        );
      };
      const publishing = failing(
        adapter(net, { scanModule }).a.deployServer!(TOKEN, serverRequest(netlifyArtifact(), { signal: controller.signal }))
      );
      await begun;
      controller.abort();
      expect(await publishing).toMatchObject({ code: 'cancelled' });
      expect(scans).toEqual([controller.signal]);
      expect(net.requests).toEqual([]);
    }
  });

  it('refuses a build it cannot publish before asking Netlify for anything', async () => {
    for (const artifact of [
      netlifyArtifact({ config: { 'config.json': JSON.stringify({ redirects: [] }) } }),
      netlifyArtifact({ server: { ...SERVER, [FUNCTION]: ENTRY.replace(/export const config[\s\S]*/, '') } })
    ]) {
      const net = fakeNetlify();
      expect(await failing(adapter(net).a.deployServer!(TOKEN, serverRequest(artifact)))).toMatchObject({
        code: 'failed',
        message: expect.stringMatching(/cannot publish yet, so nothing was published/)
      });
      expect(net.requests).toEqual([]);
    }
    // The adapter's own server code, which imports SvelteKit by name from no node_modules, would answer HTTP 502 (#2992).
    const unbundled = fakeNetlify();
    expect(
      await failing(adapter(unbundled).a.deployServer!(TOKEN, serverRequest(netlifyArtifact({ server: ADAPTER_SERVER }))))
    ).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/imports the package @sveltejs\/kit\/node \(in serverless\.js\).*nothing was published/)
    });
    expect(unbundled.requests).toEqual([]);
    const worker = fakeNetlify();
    expect(await failing(adapter(worker).a.deployServer!(TOKEN, serverRequest(netlifyArtifact(), { kind: 'worker' })))).toMatchObject({
      code: 'unsupported-target'
    });
    expect(worker.requests).toEqual([]);
  });

  it('stops before anything is sent when it is called off while packaging, and when a file changed since it was checked', async () => {
    const net = fakeNetlify();
    const stop = new AbortController();
    const base = netlifyArtifact();
    const reads: string[] = [];
    const artifact = {
      ...base,
      server: {
        ...base.server,
        files: base.server.files.map((f, i) => ({ ...f, read: async () => (reads.push(f.path), i === 0 && stop.abort(), f.read()) }))
      }
    };
    expect(await failing(adapter(net).a.deployServer!(TOKEN, serverRequest(artifact, { signal: stop.signal })))).toMatchObject({
      code: 'cancelled'
    });
    // Nothing read once it was called off.
    expect(reads).toEqual([base.server.files[0]!.path]);
    const at = (read: () => Promise<Buffer>) => {
      const a = netlifyArtifact();
      return { ...a, server: { ...a.server, files: a.server.files.map((f, i) => (i === 1 ? { ...f, read } : f)) } };
    };
    const changed = at(async () =>
      Promise.reject(new DeployListError('bundle/sveltekit-render.mjs changed after the website was checked, so it was not uploaded.'))
    );
    expect(await failing(adapter(net).a.deployServer!(TOKEN, serverRequest(changed)))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/bundle\/sveltekit-render\.mjs changed after the website was checked/)
    });
    // Any other failure is said without quoting it.
    const odd = at(async () => Promise.reject(new Error(`EIO reading ${TOKEN}`)));
    expect(await failing(adapter(net).a.deployServer!(TOKEN, serverRequest(odd)))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/could not be made ready for Netlify/)
    });
    expect(net.requests).toEqual([]);
  });

  it('says it is not known whether it went live when the function’s upload may have reached Netlify', async () => {
    const net = fakeNetlify();
    net.intercept = (r) => (r.method === 'PUT' && r.path.includes('/functions/') ? 'lost' : undefined);
    net.cancelReply = { status: 500 };
    expect(await failing(adapter(net).a.deployServer!(TOKEN, serverRequest(netlifyArtifact())))).toMatchObject({ code: 'outcome-unknown' });
    // A call-off answered with a deployment still under way is no call-off: it may still go live.
    const going = fakeNetlify();
    going.intercept = (r) => (r.method === 'PUT' && r.path.includes('/functions/') ? 'lost' : undefined);
    going.cancelReply = { status: 200, json: { id: 'dpl_1', state: 'processing' } };
    expect(await failing(adapter(going).a.deployServer!(TOKEN, serverRequest(netlifyArtifact())))).toMatchObject({
      code: 'outcome-unknown'
    });
  });

  it('names the Node.js version the function asks for in its upload', async () => {
    const net = fakeNetlify();
    const entry = ENTRY.replace('"preferStatic": true', '"preferStatic": true,\n\t"nodeVersion": "22"');
    expect(
      await adapter(net).a.deployServer!(TOKEN, serverRequest(netlifyArtifact({ server: { ...SERVER, [FUNCTION]: entry } })))
    ).toMatchObject({ deployId: 'dpl_1' });
    expect(net.fnUploads[0]!.query).toBe('?runtime=nodejs22.x&invocation_mode=stream');
  });
});

describe('Netlify: environment variables', () => {
  const target = { accountId: 'acc_books', kind: 'site' as const, siteId: 'site_1' };
  const VALUE = 'endpoint-value-TheEndpointsSecret42';

  it('says which of the names asked about the published site’s functions can read, and nothing of their values', async () => {
    const net = fakeNetlify();
    net.env.push(
      { key: 'API_KEY', values: [{ context: 'all', value: VALUE }] },
      { key: 'MAIL_TO', scopes: ['functions', 'runtime'], values: [{ context: 'production', value: 'a@b.example' }] },
      { key: 'PREVIEW_ONLY', values: [{ context: 'deploy-preview', value: 'x' }] },
      { key: 'BUILD_ONLY', scopes: ['builds'], values: [{ context: 'all', value: 'x' }] },
      { key: 'NOT_ASKED', values: [{ context: 'all', value: 'x' }] }
    );
    const names = await adapter(net).a.listEnv!(TOKEN, target, ['MAIL_TO', 'API_KEY', 'PREVIEW_ONLY', 'BUILD_ONLY', 'MISSING', 'API_KEY']);
    expect(names).toEqual(['MAIL_TO', 'API_KEY']);
    expect(net.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /accounts/acc_books/env?site_id=site_1']);
    expect(await failing(adapter(net).a.listEnv!(TOKEN, { ...target, siteId: 'site_gone' }, ['API_KEY']))).toMatchObject({
      code: 'not-found'
    });
    expect(await failing(adapter(net).a.listEnv!(`${TOKEN}-old`, target, ['API_KEY']))).toMatchObject({ code: 'auth-rejected' });
  });

  it('sets a variable the site does not have for the published site, then replaces that value', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    expect(await a.setEnv!(TOKEN, target, 'API_KEY', VALUE)).toBeUndefined();
    expect(net.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /accounts/acc_books/env/API_KEY?site_id=site_1',
      'POST /accounts/acc_books/env?site_id=site_1'
    ]);
    // Secret, and for the site's functions alone (#3201).
    expect(net.requests[1]!.json).toEqual([
      { key: 'API_KEY', scopes: ['functions'], is_secret: true, values: [{ context: 'production', value: VALUE }] }
    ]);
    expect(await a.listEnv!(TOKEN, target, ['API_KEY'])).toEqual(['API_KEY']);
    net.requests.length = 0;
    await a.setEnv!(TOKEN, target, 'API_KEY', `${VALUE}-2`);
    expect(net.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /accounts/acc_books/env/API_KEY?site_id=site_1',
      'PATCH /accounts/acc_books/env/API_KEY?site_id=site_1'
    ]);
    expect(net.requests[1]!.json).toEqual({ context: 'production', value: `${VALUE}-2` });
    expect(net.env).toEqual([
      { key: 'API_KEY', scopes: ['functions'], is_secret: true, values: [{ context: 'production', value: `${VALUE}-2` }] }
    ]);
  });

  it('removes the published site’s value alone, by its ID, and leaves every other context’s (#3202)', async () => {
    const net = fakeNetlify();
    net.env.push(
      {
        key: 'API_KEY',
        scopes: ['functions'],
        values: [
          { id: 'v_prod', context: 'production', value: VALUE },
          { id: 'v_prev', context: 'deploy-preview', value: 'preview' }
        ]
      },
      { key: 'MAIL_TO', values: [{ id: 'v_mail', context: 'production', value: 'a@b.example' }] }
    );
    const { a } = adapter(net);
    expect(await a.removeEnv!(TOKEN, target, 'API_KEY')).toBeUndefined();
    expect(net.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /accounts/acc_books/env/API_KEY?site_id=site_1',
      'DELETE /accounts/acc_books/env/API_KEY/value/v_prod?site_id=site_1'
    ]);
    expect(net.env[0]!.values).toEqual([{ id: 'v_prev', context: 'deploy-preview', value: 'preview' }]);
    // Production its only context: still its value alone, so a preview's added since it was read stays.
    net.requests.length = 0;
    net.intercept = (r) =>
      r.method === 'DELETE' ? (net.env[1]!.values.push({ id: 'v_late', context: 'branch-deploy', value: 'late' }), undefined) : undefined;
    expect(await a.removeEnv!(TOKEN, target, 'MAIL_TO')).toBeUndefined();
    expect(net.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /accounts/acc_books/env/MAIL_TO?site_id=site_1',
      'DELETE /accounts/acc_books/env/MAIL_TO/value/v_mail?site_id=site_1'
    ]);
    expect(net.env[1]!.values).toEqual([{ id: 'v_late', context: 'branch-deploy', value: 'late' }]);
    expect(await a.listEnv!(TOKEN, target, ['API_KEY', 'MAIL_TO'])).toEqual([]);
  });

  it('counts one the site does not have, or has only for other contexts, as removed already (#3202)', async () => {
    const net = fakeNetlify();
    net.env.push({ key: 'PREVIEW_ONLY', values: [{ id: 'v_p', context: 'deploy-preview', value: 'x' }] });
    const { a } = adapter(net);
    expect(await a.removeEnv!(TOKEN, target, 'MISSING')).toBeUndefined();
    expect(await a.removeEnv!(TOKEN, target, 'PREVIEW_ONLY')).toBeUndefined();
    expect(net.requests.filter((r) => r.method !== 'GET')).toEqual([]);
    // The variable gone, but the site with it: no such site is not a variable removed.
    expect(await failing(a.removeEnv!(TOKEN, { ...target, siteId: 'site_gone' }, 'MISSING'))).toMatchObject({ code: 'not-found' });
    expect(await failing(a.removeEnv!(TOKEN, { ...target, kind: 'worker' as unknown as 'site' }, 'MISSING'))).toMatchObject({
      code: 'unsupported-target'
    });
  });

  it('removes nothing every context shares, nothing kept from the site’s functions, and nothing it cannot read (#3202)', async () => {
    const net = fakeNetlify();
    net.env.push(
      { key: 'ALL', values: [{ id: 'v_all', context: 'all', value: VALUE }] },
      {
        key: 'ALL_AND_PROD',
        values: [
          { id: 'v_all2', context: 'all', value: VALUE },
          { id: 'v_p2', context: 'production', value: VALUE }
        ]
      },
      { key: 'BUILD_ONLY', scopes: ['builds'], values: [{ id: 'v_b', context: 'production', value: 'x' }] },
      { key: 'NO_ID', values: [{ context: 'production', value: 'x' }] },
      {
        key: 'TWICE',
        values: [
          { id: 'v_t1', context: 'production', value: 'x' },
          { id: 'v_t2', context: 'production', value: 'y' }
        ]
      }
    );
    const { a } = adapter(net);
    for (const name of ['ALL', 'ALL_AND_PROD'])
      expect(await failing(a.removeEnv!(TOKEN, target, name)), name).toMatchObject({
        code: 'unsupported-target',
        message: expect.stringContaining('every deploy context')
      });
    expect(await failing(a.removeEnv!(TOKEN, target, 'BUILD_ONLY'))).toMatchObject({
      code: 'invalid',
      message: expect.stringContaining('other uses than the site’s functions')
    });
    for (const name of ['NO_ID', 'TWICE']) expect(await failing(a.removeEnv!(TOKEN, target, name)), name).toMatchObject({ code: 'failed' });
    // Not found by its name while the site's list still has it: no proof it is gone.
    net.intercept = (r) =>
      r.method === 'GET' && r.path.startsWith('/accounts/acc_books/env/ALL?') ? { status: 404, json: { message: 'Not Found' } } : undefined;
    expect(await failing(a.removeEnv!(TOKEN, target, 'ALL'))).toMatchObject({ code: 'failed' });
    // A read that failed sent nothing: said as a failure, not as a removal that may have happened.
    for (const status of [502, 408]) {
      net.intercept = (r) => (r.method === 'GET' ? { status } : undefined);
      expect(await failing(a.removeEnv!(TOKEN, target, 'ALL')), String(status)).toMatchObject({ code: 'failed' });
    }
    expect(net.requests.filter((r) => r.method !== 'GET')).toEqual([]);
  });

  it('settles a value gone meanwhile as removed, one made in its place as changed, and a lost answer as unknown (#3202)', async () => {
    const fresh = () => {
      const net = fakeNetlify();
      net.env.push({ key: 'API_KEY', values: [{ id: 'v_prod', context: 'production', value: VALUE }] });
      return net;
    };
    const gone = fresh();
    gone.intercept = (r) => (r.method === 'DELETE' ? ((gone.env.length = 0), undefined) : undefined);
    expect(await adapter(gone).a.removeEnv!(TOKEN, target, 'API_KEY')).toBeUndefined();
    const replaced = fresh();
    replaced.intercept = (r) =>
      r.method === 'DELETE' ? ((replaced.env[0]!.values = [{ id: 'v_new', context: 'production', value: 'new' }]), undefined) : undefined;
    expect(await failing(adapter(replaced).a.removeEnv!(TOKEN, target, 'API_KEY'))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('changed at Netlify while it was being removed')
    });
    expect(replaced.env[0]!.values).toEqual([{ id: 'v_new', context: 'production', value: 'new' }]);
    for (const reply of ['lost', { status: 502 }, { status: 408 }] as const) {
      const net = fresh();
      net.intercept = (r) => (r.method === 'DELETE' ? reply : undefined);
      const err = await failing(adapter(net).a.removeEnv!(TOKEN, target, 'API_KEY'));
      expect(err, JSON.stringify(reply)).toMatchObject({
        code: 'outcome-unknown',
        message: expect.stringContaining('may or may not still have API_KEY')
      });
      expect(err.message).not.toContain(VALUE);
      expect(
        net.requests.filter((r) => r.method === 'DELETE'),
        JSON.stringify(reply)
      ).toHaveLength(1);
    }
    const refused = fresh();
    refused.intercept = (r) => (r.method === 'DELETE' ? { status: 422, json: { message: `No: ${VALUE}` } } : undefined);
    const err = await failing(adapter(refused).a.removeEnv!(TOKEN, target, 'API_KEY'));
    expect(err).toMatchObject({ code: 'failed', message: expect.stringContaining('Netlify did not remove API_KEY (error 422)') });
    expect(err.message).not.toContain(VALUE);
    const stop = new AbortController();
    stop.abort();
    expect(await failing(adapter(fresh()).a.removeEnv!(TOKEN, target, 'API_KEY', stop.signal))).toMatchObject({
      code: 'cancelled',
      message: 'API_KEY was not removed from Netlify.'
    });
  });

  it('makes a new variable as private as the account’s plan lets, each asked for only once the last was refused', async () => {
    const asked = (scopes: string[]) => [{ key: 'API_KEY', scopes, is_secret: true, values: [{ context: 'production', value: VALUE }] }];
    const A = asked(['functions']);
    const C = asked(['builds', 'functions', 'runtime']);
    const posts = (net: ReturnType<typeof fakeNetlify>) => net.requests.filter((r) => r.method === 'POST').map((r) => r.json);
    // Free and Personal plans take no scopes of their own: a secret with every scope but post-processing.
    const free = fakeNetlify();
    free.envPlan = { scopes: false, secrets: true };
    const { a } = adapter(free);
    expect(await a.setEnv!(TOKEN, target, 'API_KEY', VALUE)).toBeUndefined();
    expect(posts(free)).toEqual([A, C]);
    expect(free.env).toEqual(C);
    // The published site's functions read it all the same.
    expect(await a.listEnv!(TOKEN, target, ['API_KEY'])).toEqual(['API_KEY']);
    // A refusal said as a bad request is taken the same way.
    let first = true;
    const bad = fakeNetlify();
    bad.intercept = (r) =>
      r.method === 'POST' && first ? ((first = false), { status: 400, json: { message: 'Invalid scopes' } }) : undefined;
    await adapter(bad).a.setEnv!(TOKEN, target, 'API_KEY', VALUE);
    expect(posts(bad)).toEqual([A, C]);
    expect(bad.env).toEqual(C);
    // A plan that refuses secrets: never made readable, and said as the plan or the token's access, not a token to replace.
    const refused = fakeNetlify();
    refused.envPlan = { scopes: true, secrets: false };
    const err = await failing(adapter(refused).a.setEnv!(TOKEN, target, 'API_KEY', VALUE));
    expect(err).toMatchObject({
      code: 'failed',
      remedy: true,
      message: expect.stringMatching(/^Netlify did not let API_KEY be made as a secret .*plan.*Set it in the site’s settings at Netlify\.$/)
    });
    expect(err.message).not.toContain(VALUE);
    expect(posts(refused)).toEqual([A, C]);
    expect(refused.env).toEqual([]);
    // Refused for something else, with the value said back: said as before, and never asked for without secrecy.
    const echoed = fakeNetlify();
    echoed.intercept = (r) => (r.method === 'POST' ? { status: 422, json: { message: 'Invalid value "my-secret-key"' } } : undefined);
    expect(await failing(adapter(echoed).a.setEnv!(TOKEN, target, 'API_KEY', 'my-secret-key'))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/Netlify did not set API_KEY \(error 422\)/)
    });
    expect(posts(echoed)).toHaveLength(2);
    expect(posts(echoed).every((p) => (p as typeof A)[0]!.is_secret === true)).toBe(true);
  });

  it('asks for a new variable no other way once an answer is lost, limited, or not a refusal of what was asked', async () => {
    const A = [{ key: 'API_KEY', scopes: ['functions'], is_secret: true, values: [{ context: 'production', value: VALUE }] }];
    const C = [{ ...A[0]!, scopes: ['builds', 'functions', 'runtime'] }];
    const posts = (net: ReturnType<typeof fakeNetlify>) => net.requests.filter((r) => r.method === 'POST').map((r) => r.json);
    for (const reply of ['lost', { status: 502 }, { status: 408 }] as const) {
      const net = fakeNetlify();
      net.envPlan = { scopes: false, secrets: true };
      net.intercept = (r) => (r.method === 'POST' ? reply : undefined);
      expect(await failing(adapter(net).a.setEnv!(TOKEN, target, 'API_KEY', VALUE))).toMatchObject({ code: 'outcome-unknown' });
      expect(posts(net)).toEqual([A]);
    }
    // Refused for the plan, then the next one's answer lost: it may have been set.
    const second = fakeNetlify();
    second.envPlan = { scopes: false, secrets: true };
    let sent = 0;
    second.intercept = (r) => (r.method === 'POST' && ++sent === 2 ? 'lost' : undefined);
    expect(await failing(adapter(second).a.setEnv!(TOKEN, target, 'API_KEY', VALUE))).toMatchObject({ code: 'outcome-unknown' });
    expect(posts(second)).toEqual([A, C]);
    expect(second.env).toEqual(C);
    // Stopped once the first was refused: nothing was set, and nothing more is sent.
    const stopped = fakeNetlify();
    stopped.envPlan = { scopes: false, secrets: true };
    const stop = new AbortController();
    stopped.intercept = (r) => (r.method === 'POST' ? (stop.abort(), undefined) : undefined);
    expect(await failing(adapter(stopped).a.setEnv!(TOKEN, target, 'API_KEY', VALUE, stop.signal))).toMatchObject({
      code: 'cancelled',
      message: 'API_KEY was not set on Netlify.'
    });
    expect(posts(stopped)).toEqual([A]);
    expect(stopped.env).toEqual([]);
    // Refused for anything but what was asked: said at once.
    for (const status of [401, 404, 409, 429]) {
      const net = fakeNetlify();
      net.intercept = (r) => (r.method === 'POST' ? { status, json: { message: 'No' } } : undefined);
      await failing(adapter(net).a.setEnv!(TOKEN, target, 'API_KEY', VALUE));
      expect(posts(net)).toEqual(status === 429 ? [A, A] : [A]);
    }
    // The same once the plan's refusal led to the next: made meanwhile, or limited (asked for again as it was, once).
    for (const status of [409, 429]) {
      const net = fakeNetlify();
      net.envPlan = { scopes: false, secrets: true };
      net.intercept = (r) =>
        r.method === 'POST' && (r.json as typeof A)[0]!.scopes.length === 3
          ? { status, headers: { 'Retry-After': '1' }, json: { message: 'No secret here' } }
          : undefined;
      expect(await failing(adapter(net).a.setEnv!(TOKEN, target, 'API_KEY', VALUE))).toMatchObject({
        code: 'failed',
        message: status === 409 ? expect.stringMatching(/error 409/) : expect.stringMatching(/limiting requests/)
      });
      expect(posts(net)).toEqual(status === 429 ? [A, C, C] : [A, C]);
      expect(net.env).toEqual([]);
    }
  });

  it('replaces only the published site’s value, leaving the other contexts, the scopes and secrecy as they were', async () => {
    const net = fakeNetlify();
    net.env.push({
      key: 'API_KEY',
      is_secret: true,
      scopes: ['functions', 'runtime'],
      values: [
        { context: 'deploy-preview', value: 'sandbox' },
        { context: 'production', value: 'old' }
      ]
    });
    await adapter(net).a.setEnv!(TOKEN, target, 'API_KEY', VALUE);
    expect(net.env).toEqual([
      {
        key: 'API_KEY',
        is_secret: true,
        scopes: ['functions', 'runtime'],
        values: [
          { context: 'deploy-preview', value: 'sandbox' },
          { context: 'production', value: VALUE }
        ]
      }
    ]);
  });

  it('refuses to set a variable the site’s functions are not let read, saying what to change', async () => {
    const net = fakeNetlify();
    net.env.push({ key: 'API_KEY', scopes: ['builds'], values: [{ context: 'all', value: 'old' }] });
    const err = await failing(adapter(net).a.setEnv!(TOKEN, target, 'API_KEY', VALUE));
    expect(err).toMatchObject({
      code: 'invalid',
      message: expect.stringMatching(/Let functions use it in the site’s settings at Netlify/)
    });
    expect(err.message).not.toContain(VALUE);
    expect(net.requests.map((r) => r.method)).toEqual(['GET']);
  });

  it('takes a set confirmed by its status, though the answer’s body is cut off', async () => {
    const net = fakeNetlify();
    net.intercept = (r) => (r.method === 'POST' ? 'cut-off' : undefined);
    await adapter(net).a.setEnv!(TOKEN, target, 'API_KEY', VALUE);
    expect(net.env).toHaveLength(1);
  });

  it('says what went wrong without the value or the token', async () => {
    const said = (e: HostingError) => {
      expect(e.message).not.toContain(VALUE);
      expect(e.message).not.toContain(TOKEN);
      expect(JSON.stringify({ ...e })).not.toContain(VALUE);
      return e;
    };
    // Refused, with the value said back.
    const echoed = fakeNetlify();
    echoed.intercept = (r) =>
      r.method === 'POST' ? { status: 422, json: { message: `Invalid value ${VALUE}`, errors: { value: [VALUE] } } } : undefined;
    expect(said(await failing(adapter(echoed).a.setEnv!(TOKEN, target, 'API_KEY', VALUE)))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/Netlify did not set API_KEY \(error 422\)/)
    });
    // Made meanwhile by someone else: the fake says it back with the value.
    const raced = fakeNetlify();
    raced.intercept = (r) =>
      r.method === 'POST' ? (raced.env.push({ key: 'API_KEY', values: [{ context: 'all', value: 'other' }] }), undefined) : undefined;
    expect(said(await failing(adapter(raced).a.setEnv!(TOKEN, target, 'API_KEY', VALUE)))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/error 409/)
    });
    expect(said(await failing(adapter(fakeNetlify()).a.setEnv!(`${TOKEN}-old`, target, 'API_KEY', VALUE)))).toMatchObject({
      code: 'auth-rejected'
    });
    // Replacing one is refused the same way.
    const replaced = fakeNetlify();
    replaced.env.push({ key: 'API_KEY', values: [{ context: 'all', value: 'old' }] });
    replaced.intercept = (r) => (r.method === 'PATCH' ? { status: 422, json: { message: `Bad value ${VALUE}` } } : undefined);
    expect(said(await failing(adapter(replaced).a.setEnv!(TOKEN, target, 'API_KEY', VALUE)))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/error 422/)
    });
    expect(
      said(await failing(adapter(fakeNetlify()).a.setEnv!(TOKEN, { ...target, siteId: 'site_gone' }, 'API_KEY', VALUE)))
    ).toMatchObject({ code: 'not-found' });
    // Limited twice: said, and sent no more.
    const limited = fakeNetlify();
    limited.intercept = (r) => (r.method === 'POST' ? { status: 429, headers: { 'Retry-After': '1' } } : undefined);
    expect(said(await failing(adapter(limited).a.setEnv!(TOKEN, target, 'API_KEY', VALUE)))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/limiting requests/)
    });
    expect(limited.requests.filter((r) => r.method === 'POST')).toHaveLength(2);
  });

  it('says it is not known whether a value was set when its answer never came, and never sends it twice', async () => {
    for (const reply of ['lost', { status: 502 }, { status: 408 }] as const) {
      const net = fakeNetlify();
      net.env.push({ key: 'API_KEY', values: [{ context: 'all', value: 'old' }] });
      net.intercept = (r) => (r.method === 'PATCH' ? reply : undefined);
      const err = await failing(adapter(net).a.setEnv!(TOKEN, target, 'API_KEY', VALUE));
      expect(err).toMatchObject({
        code: 'outcome-unknown',
        message: expect.stringMatching(/may or may not have the new value of API_KEY/)
      });
      expect(err.message).not.toContain(VALUE);
      expect(net.requests.filter((r) => r.method === 'PATCH')).toHaveLength(1);
    }
    // Lost on its way back: Netlify took it.
    const lost = fakeNetlify();
    lost.intercept = (r) => (r.method === 'POST' ? 'lost' : undefined);
    expect(await failing(adapter(lost).a.setEnv!(TOKEN, target, 'API_KEY', VALUE))).toMatchObject({ code: 'outcome-unknown' });
    expect(lost.env).toEqual([
      { key: 'API_KEY', scopes: ['functions'], is_secret: true, values: [{ context: 'production', value: VALUE }] }
    ]);
    expect(lost.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('sets nothing once called off, and says a value sent before the stop may be set', async () => {
    const net = fakeNetlify();
    const stop = new AbortController();
    stop.abort();
    expect(await failing(adapter(net).a.setEnv!(TOKEN, target, 'API_KEY', VALUE, stop.signal))).toMatchObject({ code: 'cancelled' });
    expect(net.requests).toEqual([]);
    const midway = fakeNetlify();
    const late = new AbortController();
    midway.intercept = (r) => (r.method === 'POST' ? (late.abort(), 'hang') : undefined);
    expect(await failing(adapter(midway).a.setEnv!(TOKEN, target, 'API_KEY', VALUE, late.signal))).toMatchObject({
      code: 'outcome-unknown'
    });
  });
});

describe('Netlify: a built website published end to end', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('lists, searches and deploys the build folder, with the host files in it, and keeps no secret', async () => {
    const root = mkdtempSync(join(tmpdir(), 'netlify-build-'));
    dirs.push(root);
    for (const [path, content] of Object.entries(website)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const net = fakeNetlify();
    const stages: [string, number?, number?][] = [];
    const result = await deployBuilt({
      root,
      adapter: adapter(net).a,
      token: TOKEN,
      accountId: 'acc_books',
      siteId: 'site_1',
      secrets: [],
      signal: new AbortController().signal,
      stage: (s, d, t) => stages.push([s, d, t])
    });
    expect(result).toEqual({
      ok: true,
      outcome: { deployId: 'dpl_1', url: 'https://books.example/' },
      files: 9,
      digest: expect.stringMatching(/^[0-9a-f]{64}$/)
    });
    expect(Object.keys((net.requests.find((r) => r.method === 'POST')!.json as { files: object }).files).sort()).toEqual(
      Object.keys(website)
        .map((p) => `/${p}`)
        .sort()
    );
    expect(net.uploads.map((u) => u.path).sort()).toEqual(
      Object.keys(website)
        .filter((p) => p !== 'twin/two.css')
        .sort()
    );
    expect(stages.at(-1)).toEqual(['upload', 9, 9]);
  });

  it('makes no deployment for a website Netlify already serves, though none of its files would be uploaded, unless published anyway (#2651)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'netlify-same-'));
    dirs.push(root);
    for (const [path, content] of Object.entries(website)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const net = fakeNetlify();
    const a = adapter(net).a;
    const publish = (extra: Partial<Parameters<typeof deployBuilt>[0]> = {}) =>
      deployBuilt({
        root,
        adapter: a,
        token: TOKEN,
        accountId: 'acc_books',
        siteId: 'site_1',
        secrets: [],
        signal: new AbortController().signal,
        stage: () => undefined,
        ...extra
      });
    const first = await publish();
    if (!first.ok || !('outcome' in first)) throw new Error('not published');
    const last = { digest: first.digest, deployId: first.outcome.deployId };
    const creates = () => net.requests.filter((r) => r.method === 'POST' && r.path === '/sites/site_1/deploys').length;
    expect(creates()).toBe(1);

    // Netlify has every file now: a deployment of them would upload none, and still count. None is made.
    expect(await publish({ unchanged: { kind: 'site', last: async () => last } })).toEqual({
      ok: true,
      upToDate: true,
      files: 9,
      digest: first.digest
    });
    expect(creates()).toBe(1);
    expect(net.requests.filter((r) => r.method === 'GET' && r.path === '/sites/site_1').length).toBeGreaterThanOrEqual(1);

    // Published anyway: made, though it uploads nothing.
    const uploads = net.uploads.length;
    const anyway = await publish({ force: true, unchanged: { kind: 'site', last: async () => last } });
    expect(anyway).toMatchObject({ ok: true, outcome: { deployId: 'dpl_2' }, digest: first.digest });
    expect(creates()).toBe(2);
    expect(net.uploads.length).toBe(uploads);

    // Netlify now serves dpl_2, not the deployment the comparison names: sent.
    expect(await publish({ unchanged: { kind: 'site', last: async () => last } })).toMatchObject({
      ok: true,
      outcome: { deployId: 'dpl_3' }
    });
    expect(creates()).toBe(3);
  });

  it('publishes a full site’s build from the staged project: its pages as files, its server code as a function', async () => {
    const root = mkdtempSync(join(tmpdir(), 'netlify-full-'));
    dirs.push(root);
    const out = join(root, '.host-build');
    const put = (rel: string, content: string) => {
      mkdirSync(dirname(join(out, rel)), { recursive: true });
      writeFileSync(join(out, rel), content);
    };
    for (const [p, c] of Object.entries(FULL_ASSETS)) put(`build/${p}`, c);
    for (const [p, c] of Object.entries(SERVER)) put(`function/${p}`, c);
    put(
      'config/config.json',
      JSON.stringify({ headers: [{ for: '/_app/immutable/*', values: { 'cache-control': 'public, immutable, max-age=31536000' } }] })
    );
    const net = fakeNetlify();
    const stages: [string, number?, number?][] = [];
    const result = await deployBuilt({
      root: join(out, 'build'),
      server: {
        within: root,
        kind: 'site',
        build: {
          provider: 'netlify',
          root: out,
          assets: { dir: 'build', files: Object.keys(FULL_ASSETS).sort() },
          server: { dir: 'function', entries: [FUNCTION], files: Object.keys(SERVER).sort() },
          config: { dir: 'config', files: ['config.json'] }
        }
      },
      adapter: adapter(net).a,
      token: TOKEN,
      accountId: 'acc_books',
      siteId: 'site_1',
      secrets: [],
      signal: new AbortController().signal,
      stage: (s, d, t) => stages.push([s, d, t])
    });
    expect(result).toMatchObject({ ok: true, outcome: { deployId: 'dpl_1', url: 'https://books.example/' } });
    expect(net.fnUploads.map((f) => f.name)).toEqual(['sveltekit-render']);
    expect(Object.keys((net.requests.find((r) => r.method === 'POST')!.json as { files: object }).files)).toHaveLength(6);
    // Counted as the adapter counts it: the publish folder's files and the function.
    expect(stages.find(([s]) => s === 'upload')).toEqual(['upload', undefined, undefined]);
    expect(stages.at(-1)).toEqual(['upload', 7, 7]);
  });
});

describe('Netlify: previews (#3882)', () => {
  it('makes a draft at its own address, which leaves what the site publishes, and its form detection, as they were', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    const live = await a.deployFiles(TOKEN, request(filesOf({ 'index.html': '<h1>Live</h1>' }).files));
    expect(live).toEqual({ deployId: 'dpl_1', url: 'https://books.example/' });
    const before = JSON.stringify(net.sites);
    const made = await a.deployFiles(
      TOKEN,
      request(filesOf({ 'index.html': '<h1>Next</h1>', 'contact/index.html': '<form data-netlify="true"></form>' }).files, {
        preview: true,
        netlifyForms: true
      })
    );
    expect(made).toEqual({ deployId: 'dpl_2', url: 'https://dpl_2--bookshop.netlify.app/' });
    const create = net.requests.filter((r) => r.method === 'POST' && r.path === '/sites/site_1/deploys');
    expect(create.map((r) => (r.json as { draft: boolean }).draft)).toEqual([false, true]);
    // Nothing of the site was changed: no form detection turned on for a preview.
    expect(net.requests.some((r) => r.method === 'PATCH')).toBe(false);
    expect(JSON.stringify(net.sites)).toBe(before);
    expect(net.deploys.get('dpl_2')!.published_at).toBeNull();
    expect(await a.liveDeployment(TOKEN, { accountId: 'acc_books', kind: 'site', siteId: 'site_1' })).toMatchObject({ deployId: 'dpl_1' });
  });

  it('says a draft Netlify published after all is live, never a preview', async () => {
    const net = fakeNetlify();
    net.intercept = (req) => {
      const got = /^\/sites\/site_1\/deploys\/(dpl_\d+)$/.exec(req.path);
      if (req.method === 'GET' && got) {
        const d = net.deploys.get(got[1]!)!;
        d.published_at = '2026-12-01T00:00:00Z';
      }
      return undefined;
    };
    const e = await failing(adapter(net).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { preview: true })));
    expect(e.code).toBe('failed');
    expect(e.live).toBe(true);
  });

  it('removes a preview by its ID as the site’s deploy, once, and never the deploy the site publishes', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    await a.deployFiles(TOKEN, request(filesOf({ 'index.html': '<h1>Live</h1>' }).files));
    await a.deployFiles(TOKEN, request(filesOf({ 'index.html': '<h1>Next</h1>' }).files, { preview: true }));
    const target = { accountId: 'acc_books', kind: 'site' as const, siteId: 'site_1' };
    await a.discardPreview!(TOKEN, target, 'dpl_2');
    expect(net.requests.filter((r) => r.method === 'DELETE').map((r) => r.path)).toEqual(['/sites/site_1/deploys/dpl_2']);
    expect(net.deploys.has('dpl_2')).toBe(false);
    // Gone already: done, as a retry after a lost answer finds it.
    await a.discardPreview!(TOKEN, target, 'dpl_2');
    // What the site publishes is never removed.
    const e = await failing(a.discardPreview!(TOKEN, target, 'dpl_1'));
    expect(e.code).toBe('failed');
    // Refused before Netlify is asked to remove it.
    expect(net.requests.filter((r) => r.method === 'DELETE' && r.path.endsWith('/dpl_1'))).toEqual([]);
    expect(net.deploys.has('dpl_1')).toBe(true);
    expect(await a.liveDeployment(TOKEN, target)).toMatchObject({ deployId: 'dpl_1' });
  });

  it('says it can make previews of a site', () => {
    expect(adapter(fakeNetlify()).a.capabilities.targets.site?.previews).toBe(true);
  });
});

describe('Netlify: a named destination at an alias (#4559)', () => {
  const aliasOf = (
    name: string,
    refuse: (f: { productionBranch: string | null; branches?: readonly string[] }) => string | null = () => null
  ) => ({
    name,
    seen: [] as unknown[],
    check(f: { productionBranch: string | null; branches?: readonly string[] }) {
      this.seen.push(f);
      return refuse(f);
    }
  });

  it('makes a draft on the alias’s branch, served where Netlify links it, and leaves what the site publishes as it was', async () => {
    const net = fakeNetlify();
    const { a } = adapter(net);
    await a.deployFiles(TOKEN, request(filesOf({ 'index.html': '<h1>Live</h1>' }).files));
    const alias = aliasOf('staging');
    const made = await a.deployFiles(TOKEN, request(filesOf({ 'index.html': '<h1>Next</h1>' }).files, { preview: true, alias }));
    expect(made).toEqual({ deployId: 'dpl_2', url: 'https://staging--bookshop.netlify.app/' });
    const create = net.requests.filter((r) => r.method === 'POST' && r.path === '/sites/site_1/deploys');
    expect(create[1]!.json).toMatchObject({ draft: true, branch: 'staging' });
    expect(net.deploys.get('dpl_2')!.published_at).toBeNull();
    // A site that deploys from no repository has no branch to meet: asked before the deployment and its last upload.
    const unlinked = { productionBranch: null, repoUrl: null, branches: [], allBranches: false };
    expect(alias.seen).toEqual([unlinked, unlinked]);
    expect(await a.liveDeployment(TOKEN, { accountId: 'acc_books', kind: 'site', siteId: 'site_1' })).toMatchObject({ deployId: 'dpl_1' });
  });

  it('sends nothing when the guard refuses a branch the site deploys from Git', async () => {
    const net = fakeNetlify();
    Object.assign(net.sites[0]!, {
      build_settings: { repo_url: 'https://github.com/example/bookshop', repo_branch: 'main', allowed_branches: ['main', 'staging'] }
    });
    const { a } = adapter(net);
    const alias = aliasOf('staging', (f) => (f.branches?.includes('staging') ? 'Netlify deploys the branch staging.' : null));
    const e = await failing(a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { preview: true, alias })));
    expect(e.code).toBe('conflict');
    expect(e.message).toBe('Netlify deploys the branch staging. Nothing was published.');
    expect(alias.seen).toEqual([
      { productionBranch: 'main', repoUrl: 'https://github.com/example/bookshop', branches: ['main', 'staging'], allBranches: false }
    ]);
    expect(net.requests.filter((r) => r.method === 'POST' && r.path === '/sites/site_1/deploys')).toEqual([]);
  });

  it('is left unknown when Netlify doesn’t link the draft at the alias', async () => {
    const net = fakeNetlify();
    net.noAliasLink = true;
    const e = await failing(
      adapter(net).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { preview: true, alias: aliasOf('staging') }))
    );
    expect(e.code).toBe('outcome-unknown');
  });

  const aliasDraft = (net: ReturnType<typeof fakeNetlify>) =>
    adapter(net).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { preview: true, alias: aliasOf('staging') }));

  it('takes the alias’s own address on this site as the deploy’s address when Netlify gives no link', async () => {
    const net = fakeNetlify();
    net.deployReply = { links: {}, deploy_ssl_url: 'https://staging--bookshop.netlify.app' };
    expect(await aliasDraft(net)).toEqual({ deployId: 'dpl_1', url: 'https://staging--bookshop.netlify.app/' });
  });

  it('is left unknown when Netlify made it on another branch, or links the alias of another site', async () => {
    const other = fakeNetlify();
    other.deployReply = { branch: 'other' };
    expect((await failing(aliasDraft(other))).code).toBe('outcome-unknown');
    const elsewhere = fakeNetlify();
    elsewhere.deployReply = { links: { alias: 'https://staging--another-site.netlify.app' } };
    expect((await failing(aliasDraft(elsewhere))).code).toBe('outcome-unknown');
  });

  it('says a site linked to Git with no branches listed deploys every branch', async () => {
    const net = fakeNetlify();
    Object.assign(net.sites[0]!, {
      build_settings: { repo_url: 'https://github.com/example/bookshop', repo_branch: 'main', allowed_branches: [] }
    });
    const alias = aliasOf('staging');
    await adapter(net).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { preview: true, alias }));
    const every = { productionBranch: 'main', repoUrl: 'https://github.com/example/bookshop', branches: [], allBranches: true };
    expect(alias.seen).toEqual([every, every]);
  });

  it('asks a destination’s site of its own what it deploys from, and sends nothing when that is refused', async () => {
    const net = fakeNetlify();
    Object.assign(net.sites[0]!, { build_settings: { repo_url: 'https://github.com/example/bookshop', repo_branch: 'live' } });
    const seen: unknown[] = [];
    const e = await failing(
      adapter(net).a.deployFiles(
        TOKEN,
        request(filesOf({ 'index.html': '<form data-netlify="true"></form>' }).files, {
          netlifyForms: true,
          destinationCheck: (f) => (seen.push(f), 'It deploys from Git.')
        })
      )
    );
    expect(e.code).toBe('conflict');
    expect(seen).toEqual([{ productionBranch: 'live', repoUrl: 'https://github.com/example/bookshop', branches: [], allBranches: true }]);
    expect(net.requests.filter((r) => r.method === 'POST' && r.path === '/sites/site_1/deploys')).toEqual([]);
    // Refused before anything at the site was changed: its form detection is as it was.
    expect(net.requests.some((r) => r.method === 'PATCH')).toBe(false);
  });

  it('sends nothing for a destination when Netlify’s reply says nothing of the site', async () => {
    const net = fakeNetlify();
    net.intercept = (r) => (r.method === 'GET' && r.path === '/sites/site_1' ? { status: 200, json: {} } : undefined);
    const e = await failing(
      adapter(net).a.deployFiles(TOKEN, request(filesOf({ 'index.html': 'x' }).files, { destinationCheck: () => null }))
    );
    expect(e.code).toBe('failed');
    expect(net.requests.filter((r) => r.method === 'POST' && r.path === '/sites/site_1/deploys')).toEqual([]);
  });

  it('asks again before the upload that completes a destination’s deployment, and calls it off when the site was linked to Git meanwhile', async () => {
    const net = fakeNetlify();
    const { files } = filesOf(website);
    const seen: unknown[] = [];
    // Linked to the project's repository once the deployment was asked for, while its files were uploaded.
    net.intercept = (r) => {
      if (r.method === 'PUT')
        Object.assign(net.sites[0]!, { build_settings: { repo_url: 'https://github.com/example/bookshop', repo_branch: 'live' } });
      return undefined;
    };
    const e = await failing(
      adapter(net).a.deployFiles(
        TOKEN,
        request(files, { destinationCheck: (f) => (seen.push(f), f.repoUrl ? 'It deploys from Git.' : null) })
      )
    );
    expect(e).toMatchObject({ code: 'conflict', message: 'It deploys from Git. Nothing was published.' });
    expect(seen).toHaveLength(2);
    const needed = new Set(Object.values(website).map((c) => sha1(c))).size;
    expect(net.uploads).toHaveLength(needed - 1);
    expect(net.requests.some((r) => r.method === 'POST' && r.path.endsWith('/cancel'))).toBe(true);
    expect([...net.deploys.values()].every((d) => !d.published_at)).toBe(true);
  });
});
