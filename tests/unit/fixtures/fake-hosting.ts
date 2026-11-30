/**
 * A fake hosting provider and a fixture full-site build, for every test of publishing straight to a host (#2492,
 * #2522): a provider adapter in place of Vercel, Netlify and Cloudflare that keeps the sites made in it, each
 * deployment it was handed with every file's bytes, and the variables set on each target; and a server builder in
 * place of the host's SvelteKit adapter (#2523, #2524) that writes a small full-site build, its pages, its server code
 * and the host's configuration, into the staged project. No network is used.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HostingError, type DeployRequest, type HostingProviderAdapter, type HostingServerBuilder, type ServerDeployRequest, type StagedServerBuild } from '../../../src/main/hosting/provider';
import type { ExportBrowserCheck } from '@shared/api';
import type { HostingCapabilities, HostingProviderId, HostingSite, HostingTargetKind } from '@shared/hosting';

/** The token the fake host accepts. */
export const FAKE_HOST_TOKEN = 'nfp_7Hq2Lx9Vb4Nc6Md8Kf1Jg3Ps5Rt';

/** A file as the fake host was handed it: what it was told of it, and the bytes it read. */
export interface FakeHostFile {
  path: string;
  size: number;
  sha1: string;
  sha256: string;
  bytes: Buffer;
}

/** A full site's deployment as the fake host was handed it, each part's files read. */
export interface FakeServerDeploy {
  token: string;
  accountId: string;
  kind: HostingTargetKind;
  siteId: string;
  provider: HostingProviderId;
  assets: { dir: string; files: FakeHostFile[] };
  server: { dir: string; entries: string[]; files: FakeHostFile[] };
  config: { dir: string; files: FakeHostFile[] };
}

/** A static and full site host, with variables: what the fake claims unless told otherwise. */
export const FULL_SITE_CAPABILITIES: HostingCapabilities = { targets: { site: { modes: ['static', 'full'], env: true } } };
/** A host of static sites only. */
export const STATIC_ONLY_CAPABILITIES: HostingCapabilities = { targets: { site: { modes: ['static'], env: false } } };
/** Cloudflare: static sites in Pages projects, full sites and their variables in Workers. */
export const CLOUDFLARE_CAPABILITIES: HostingCapabilities = { targets: { pages: { modes: ['static'], env: false }, worker: { modes: ['full'], env: true } } };

/** Where each provider serves a target of each kind named `name`. */
const servedAt = (provider: HostingProviderId, kind: HostingTargetKind, name: string): string =>
  provider === 'cloudflare' ? `https://${name}.${kind === 'worker' ? 'workers' : 'pages'}.dev/` : provider === 'vercel' ? `https://${name}.vercel.app/` : `https://${name}.netlify.app/`;

/**
 * A fake host (Netlify unless `provider` says another): one team with the sites made in it, each deployment it was
 * handed, and a store of variables by target. `capabilities` is what its adapter claims (by default the provider's
 * own kinds: a site taking both ways at Netlify and Vercel, a Pages project and a Worker at Cloudflare); `full: false`
 * leaves out the methods a full site and its variables need, as an adapter that cannot take one has none. Every call
 * refuses any token but FAKE_HOST_TOKEN, and a deployment to a target it has none of.
 */
export function fakeHost(opts: { provider?: HostingProviderId; capabilities?: HostingCapabilities; full?: boolean } = {}) {
  const provider = opts.provider ?? 'netlify';
  const sites: HostingSite[] = [];
  const deploys: Array<{ token: string; accountId: string; siteId: string; files: FakeHostFile[] }> = [];
  const servers: FakeServerDeploy[] = [];
  /** Each target's variables, by `accountId/kind/siteId`: what the host keeps, values and all. */
  const variables = new Map<string, Map<string, string>>();
  const targetKey = (t: { accountId: string; kind: HostingTargetKind; siteId: string }) => `${t.accountId}/${t.kind}/${t.siteId}`;
  const read = async (files: DeployRequest['files'], signal: AbortSignal, onFile: () => void): Promise<FakeHostFile[]> => {
    const out: FakeHostFile[] = [];
    for (const f of files) {
      if (signal.aborted) throw new HostingError('cancelled', 'Called off.');
      out.push({ path: f.path, size: f.size, sha1: f.sha1, sha256: f.sha256, bytes: await f.read() });
      onFile();
    }
    return out;
  };
  const authorized = (token: string) => {
    if (token !== FAKE_HOST_TOKEN) throw new HostingError('auth-rejected', 'The host refused the token.');
  };
  /** The target a request names, of `kind`, in its account: the host has no other. */
  const targetOf = (request: { accountId: string; siteId: string }, kind: HostingTargetKind | null) => {
    const site = sites.find((s) => s.id === request.siteId && s.accountId === request.accountId && (kind === null || s.kind === kind));
    if (!site) throw new HostingError('not-found', 'The host has no such site.');
    return site;
  };
  const host = {
    sites,
    deploys,
    servers,
    variables,
    targetKey,
    verified: [] as string[],
    /** Every variable the host was asked to set, by name: never asserted on for its value outside the host. */
    envSets: [] as string[],
    /** Runs as an upload starts, before any file is read: a test holds or fails the upload here. */
    duringUpload: null as null | ((request: DeployRequest | ServerDeployRequest) => Promise<void>),
    /** Runs as a variable is set or listed, before the host keeps it: a test fails or holds it here. */
    duringEnv: null as null | ((call: { name: string | null; value: string | null; signal?: AbortSignal }) => Promise<void>),
    adapter: {
      id: provider,
      capabilities: opts.capabilities ?? (provider === 'cloudflare' ? CLOUDFLARE_CAPABILITIES : FULL_SITE_CAPABILITIES),
      async verifyToken(token) {
        host.verified.push(token);
        if (token !== FAKE_HOST_TOKEN) throw new HostingError('auth-rejected', `Netlify refused the token ${token}.`);
        return { accounts: [{ id: 'team_books', name: 'Bookshop team' }] };
      },
      async listSites(token) {
        authorized(token);
        return { accounts: [{ id: 'team_books', name: 'Bookshop team' }, { id: 'team_empty', name: 'No sites yet' }], sites: [...sites] };
      },
      async createSite(token, { accountId, name, kind }) {
        authorized(token);
        // Without a name, one the host chooses.
        const named = name ?? `quiet-river-${sites.length + 1}`;
        const site: HostingSite = { id: `site-${sites.length + 1}`, name: named, accountId, kind, url: servedAt(provider, kind, named) };
        sites.push(site);
        return site;
      },
      async deployFiles(token, request) {
        authorized(token);
        await host.duringUpload?.(request);
        const site = targetOf(request, null);
        let done = 0;
        const files = await read(request.files, request.signal, () => request.onProgress?.(++done, request.files.length));
        deploys.push({ token, accountId: request.accountId, siteId: request.siteId, files });
        return { deployId: `dpl_${deploys.length + servers.length}`, url: site.url! };
      }
    } as HostingProviderAdapter
  };
  if (opts.full !== false) {
    host.adapter.deployServer = async (token, request) => {
      authorized(token);
      await host.duringUpload?.(request);
      const site = targetOf(request, request.kind);
      const { artifact } = request;
      const total = artifact.assets.files.length + artifact.server.files.length + artifact.config.files.length;
      let done = 0;
      const tick = () => request.onProgress?.(++done, total);
      const assets = await read(artifact.assets.files, request.signal, tick);
      const server = await read(artifact.server.files, request.signal, tick);
      const config = await read(artifact.config.files, request.signal, tick);
      servers.push({
        token,
        accountId: request.accountId,
        kind: request.kind,
        siteId: request.siteId,
        provider: artifact.provider,
        assets: { dir: artifact.assets.dir, files: assets },
        server: { dir: artifact.server.dir, entries: [...artifact.server.entries], files: server },
        config: { dir: artifact.config.dir, files: config }
      });
      return { deployId: `dpl_${deploys.length + servers.length}`, url: site.url! };
    };
    host.adapter.listEnv = async (token, target, names, signal) => {
      authorized(token);
      targetOf(target, target.kind);
      await host.duringEnv?.({ name: null, value: null, signal });
      const kept = variables.get(targetKey(target));
      return kept ? [...kept.keys()].filter((n) => names.includes(n)) : [];
    };
    host.adapter.setEnv = async (token, target, name, value, signal) => {
      authorized(token);
      targetOf(target, target.kind);
      host.envSets.push(name);
      await host.duringEnv?.({ name, value, signal });
      const key = targetKey(target);
      if (!variables.has(key)) variables.set(key, new Map());
      variables.get(key)!.set(name, value);
    };
  }
  return host;
}

/**
 * A server builder in place of the host's SvelteKit adapter: it writes a small full-site build into the staged
 * project (its home page and a client script, its server's entry and an endpoint's chunk, the host's configuration)
 * and says it checked it. `during` holds it until the test lets it go, `serverCode` is the endpoint chunk's text,
 * `fail` makes the build fail with that message, `build` changes what it says it built, and `browserCheck` is the
 * pages its check could not open.
 */
export function fixtureServerBuilder(opts: { during?: (signal: AbortSignal) => Promise<void>; serverCode?: string; fail?: string; build?: (staged: StagedServerBuild) => StagedServerBuild; browserCheck?: ExportBrowserCheck } = {}) {
  const calls: Array<{ provider: HostingProviderId; projectDir: string; pages: number }> = [];
  const builder: HostingServerBuilder = async ({ projectDir, provider, live, signal, stage }) => {
    calls.push({ provider, projectDir, pages: live.site.pageOrder.length });
    await opts.during?.(signal);
    if (signal.aborted) return { ok: false, message: 'The build was called off.', warnings: [] };
    if (opts.fail) return { ok: false, message: opts.fail, warnings: ['adapter said no'] };
    const root = join(projectDir, '.host-build');
    const write = (rel: string, text: string) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    };
    write('static/index.html', `<!doctype html><html><body><main id="main"><h1>${live.site.name}</h1></main></body></html>`);
    write('static/_app/immutable/app.js', 'export const start = () => {};\n');
    write('functions/index.js', "export { handler } from './chunks/api.js';\n");
    write('functions/chunks/api.js', opts.serverCode ?? 'export const handler = () => new Response(JSON.stringify({ ok: true }));\n');
    write('config/routes.json', JSON.stringify({ version: 1, routes: [{ src: '/api/*', dest: 'functions/index.js' }] }));
    stage({ phase: 'verify' });
    stage({ phase: 'browser', done: 1, total: 1 });
    const staged: StagedServerBuild = {
      provider,
      root,
      assets: { dir: 'static', files: ['_app/immutable/app.js', 'index.html'] },
      server: { dir: 'functions', entries: ['index.js'], files: ['chunks/api.js', 'index.js'] },
      config: { dir: 'config', files: ['routes.json'] }
    };
    return { ok: true, build: opts.build ? opts.build(staged) : staged, notes: [{ message: 'Built for the host.' }], ...(opts.browserCheck ? { browserCheck: opts.browserCheck } : {}) };
  };
  return Object.assign(builder, { calls });
}
