/**
 * A fake hosting provider and a fixture full-site build, for every test of publishing straight to a host (#2492,
 * #2522): a provider adapter in place of Vercel, Netlify and Cloudflare that keeps the sites made in it, each
 * deployment it was handed with every file's bytes, the variables set on each target, and the author's own domains
 * attached to each (#2644); a server builder in place
 * of the host's SvelteKit adapter (#2523, #2524) that writes each host's own layout of a full site into the staged
 * project; and a full site live at the host, for its check there. No network is used.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { HostingError, type DeployRequest, type HostingProviderAdapter, type HostingServerBuilder, type ServerDeployRequest } from '../../../src/main/hosting/provider';
import { writeAdapterNodeBuild } from './fake-adapter-node';
import { hostingDomainName, type HostingCapabilities, type HostingDnsRecord, type HostingDomain, type HostingLiveDeployment, type HostingProviderId, type HostingSite, type HostingTargetKind } from '@shared/hosting';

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
  /** Password protected (#2619): sent with the password check, which must go live with it. */
  passwordGate?: true;
}

/** A static and full site host, with variables and domains: what the fake claims unless told otherwise. */
export const FULL_SITE_CAPABILITIES: HostingCapabilities = { targets: { site: { modes: ['static', 'full'], env: true, domains: true } } };
/** A host of static sites only, with domains. */
export const STATIC_ONLY_CAPABILITIES: HostingCapabilities = { targets: { site: { modes: ['static'], env: false, domains: true } } };
/** Cloudflare: static sites in Pages projects, full sites and their variables in Workers, and domains on both. */
export const CLOUDFLARE_CAPABILITIES: HostingCapabilities = { targets: { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: true } } };

/** The address the fake host's apex records point at, and its fallback for a DNS host without ALIAS records. */
export const FAKE_APEX_TARGET = 'apex-loadbalancer.fakehost.example';
export const FAKE_APEX_ADDRESS = '192.0.2.10';

/**
 * How the fake host treats a domain whose DNS it does not manage, when it is an apex: `outside`, it takes it with the
 * records to add elsewhere (an ALIAS, or an A record instead); `wait`, it takes it and waits for its DNS to be moved to
 * it (`needsManagedDns`, as a Cloudflare Pages apex); `refuse`, it will not take it at all (`managed-dns-required`).
 * The fake counts a two-label name as an apex: a real adapter asks its host.
 */
export type FakeApexDns = 'outside' | 'wait' | 'refuse';

/** Where each provider serves a target of each kind named `name`. */
const servedAt = (provider: HostingProviderId, kind: HostingTargetKind, name: string): string =>
  provider === 'cloudflare' ? `https://${name}.${kind === 'worker' ? 'workers' : 'pages'}.dev/` : provider === 'vercel' ? `https://${name}.vercel.app/` : `https://${name}.netlify.app/`;

/**
 * A fake host (Netlify unless `provider` says another): one team with the sites made in it, each deployment it was
 * handed, and stores of variables and domains by target. `capabilities` is what its adapter claims (by default the
 * provider's own kinds: a site taking both ways at Netlify and Vercel, a Pages project and a Worker at Cloudflare, each
 * with domains); `full: false` leaves out the methods a full site and its variables need, as an adapter that cannot
 * take one has none, and `domains: false` the domain methods. `apexDns` is how it takes an apex (FakeApexDns). Every
 * call refuses any token but FAKE_HOST_TOKEN, and a deployment, variable or domain on a target it has none of.
 */
export function fakeHost(opts: { provider?: HostingProviderId; capabilities?: HostingCapabilities; full?: boolean; domains?: boolean; apexDns?: FakeApexDns; /** Makes previews of a static site (#3882), and discards them. */ previews?: boolean } = {}) {
  const provider = opts.provider ?? 'netlify';
  const sites: HostingSite[] = [];
  const deploys: Array<{ token: string; accountId: string; siteId: string; files: FakeHostFile[]; force?: true; preview?: true; alias?: string }> = [];
  /** Previews the host has (#3882), by deployment ID, with the site each is of: never live. */
  const previews = new Map<string, string>();
  const servers: FakeServerDeploy[] = [];
  /** Each target's variables, by `accountId/kind/siteId`: what the host keeps, values and all. */
  const variables = new Map<string, Map<string, string>>();
  const targetKey = (t: { accountId: string; kind: HostingTargetKind; siteId: string }) => `${t.accountId}/${t.kind}/${t.siteId}`;
  /** Each target's domains, by `accountId/kind/siteId` and then by name: as the host has them. */
  const domains = new Map<string, Map<string, HostingDomain>>();
  const copyDomain = (d: HostingDomain): HostingDomain => structuredClone(d);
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
  /** What each target serves now, by `accountId/kind/siteId` (#2656): a deployment the host confirmed, or one a test put there. */
  const live = new Map<string, HostingLiveDeployment>();
  /** Every deployment each target has had live, by `accountId/kind/siteId`, oldest first (#3880): what a rollback can choose. */
  const history = new Map<string, HostingLiveDeployment[]>();
  const keep = (key: string, d: HostingLiveDeployment) => {
    live.set(key, d);
    const had = history.get(key) ?? [];
    if (!had.some((h) => h.deployId === d.deployId)) history.set(key, [...had, d]);
  };
  /** Put `deployId` live at the target of `request`, as the host does once it confirms a deployment. */
  const goLive = (request: { accountId: string; siteId: string }, site: HostingSite, deployId: string) => keep(targetKey({ accountId: request.accountId, kind: site.kind, siteId: request.siteId }), { deployId, deployedAt: new Date().toISOString(), url: site.url });
  /** What a test sets on the host for #2656, kept apart so the adapter's methods need not read the host itself. */
  const liveReads: string[] = [];
  const hooks: { duringLive: null | ((key: string) => Promise<void>); afterLive: null | ((deployId: string) => Promise<void>) } = { duringLive: null, afterLive: null };
  const caps = opts.capabilities ?? (provider === 'cloudflare' ? CLOUDFLARE_CAPABILITIES : FULL_SITE_CAPABILITIES);
  const host = {
    sites,
    deploys,
    previews,
    /** The branch the host says it deploys the live site from, as a destination's alias is checked against (#4559). */
    productionBranch: null as string | null,
    /** The Git repository the host says it deploys every site from, if any (#4559). */
    repoUrl: null as string | null,
    /** Each preview the host was asked to discard, by ID, in order (#3882). */
    discarded: [] as string[],
    /** Runs as a preview is discarded, before the host removes it: a test fails or holds it here. */
    duringDiscard: null as null | ((deployId: string) => Promise<void>),
    servers,
    variables,
    domains,
    live,
    targetKey,
    /** Each target the host was asked what it serves, in order. */
    liveReads,
    /** Runs as the host is asked what a target serves: a test fails it, or changes what is live, here. */
    get duringLive() {
      return hooks.duringLive;
    },
    set duringLive(f: null | ((key: string) => Promise<void>)) {
      hooks.duringLive = f;
    },
    /**
     * Put a deployment made somewhere else live at the site with ID `siteId` (another publish, or a rollback at the
     * host), in place of what it served: returns its ID.
     */
    deployElsewhere(siteId: string, deployId = `elsewhere_${live.size + 1}`, deployedAt = '2026-11-20T09:30:00.000Z'): string {
      const site = sites.find((s) => s.id === siteId);
      if (!site) throw new Error(`The fake host has no site ${siteId}.`);
      keep(targetKey({ accountId: site.accountId, kind: site.kind, siteId }), { deployId, deployedAt, url: site.url });
      return deployId;
    },
    history,
    /** Each deployment a rollback asked to put back live (#3880), in order. */
    rollbacks: [] as string[],
    /**
     * Runs as a rollback is asked of the host, before it does it (#3880): a test fails it or holds it here. Returning
     * true leaves the target as it was, with the outcome unknown (its answer lost).
     */
    duringRollback: null as null | ((deployId: string, signal: AbortSignal) => Promise<boolean | void>),
    /**
     * Runs as the deployments are listed (#3880), after the history is read and before what the target serves is, as the
     * real adapters read them: a test holds the list here, or changes what is live meanwhile.
     */
    duringList: null as null | ((signal: AbortSignal | undefined) => Promise<void>),
    verified: [] as string[],
    /** Every variable the host was asked to set, by name: never asserted on for its value outside the host. */
    envSets: [] as string[],
    envRemoves: [] as string[],
    /** Each target the host was asked about before a publish built anything (checkTarget), in order. */
    checked: [] as Array<{ accountId: string; kind: HostingTargetKind; siteId: string }>,
    /** Runs as the target is checked, before the host answers: a test holds or fails the check here. */
    duringCheck: null as null | ((signal: AbortSignal) => Promise<void>),
    /** Runs as an upload starts, before any file is read: a test holds or fails the upload here. */
    duringUpload: null as null | ((request: DeployRequest | ServerDeployRequest) => Promise<void>),
    /** Runs as a variable is set or listed, before the host keeps it: a test fails or holds it here. */
    duringEnv: null as null | ((call: { name: string | null; value: string | null; signal?: AbortSignal }) => Promise<void>),
    /**
     * Move the domain `name` (on whichever target has it) on, as the host would: a status alone clears the records and
     * the wait for managed DNS once it is past `waiting-dns`, and a `failed` one needs `reason`. Anything else given
     * (records, a reason) is taken as it is. Throws when no target has it.
     */
    progressDomain(name: string, change: Partial<Omit<HostingDomain, 'name'>>) {
      const d = [...domains.values()].map((m) => m.get(name)).find((x) => !!x);
      if (!d) throw new Error(`The fake host has no domain ${name}.`);
      const status = change.status ?? d.status;
      const past = status !== 'waiting-dns';
      const next: HostingDomain = { ...d, ...(past ? { records: [], needsManagedDns: false } : {}), ...structuredClone(change), name: d.name, status };
      if (status !== 'failed') delete next.reason;
      else if (!next.reason) throw new Error('A failed domain says why.');
      Object.assign(d, next);
      if (!next.reason) delete d.reason;
    },
    /** Runs once a deployment is live at the host, before the host answers: a test loses the answer here (#2656). */
    get afterLive() {
      return hooks.afterLive;
    },
    set afterLive(f: null | ((deployId: string) => Promise<void>)) {
      hooks.afterLive = f;
    },
    adapter: {
      id: provider,
      capabilities: opts.previews ? { targets: Object.fromEntries(Object.entries(caps.targets).map(([kind, t]) => [kind, t && t.modes.includes('static') ? { ...t, previews: true as const } : t])) } : caps,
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
      async checkTarget(token, target, signal) {
        host.checked.push({ accountId: target.accountId, kind: target.kind, siteId: target.siteId });
        await host.duringCheck?.(signal);
        authorized(token);
        targetOf(target, target.kind);
      },
      async deployFiles(token, request) {
        authorized(token);
        await host.duringUpload?.(request);
        const site = targetOf(request, null);
        let done = 0;
        const files = await read(request.files, request.signal, () => request.onProgress?.(++done, request.files.length));
        // A named destination's alias (#4559): checked against what the host says, before anything is made.
        const facts = { productionBranch: host.productionBranch, repoUrl: host.repoUrl };
        const clash = request.alias ? request.alias.check(facts) : (request.destinationCheck?.(facts) ?? null);
        if (clash) throw new HostingError('conflict', `${clash} Nothing was published.`);
        await request.beforeLive?.();
        deploys.push({ token, accountId: request.accountId, siteId: request.siteId, files, ...(request.force ? { force: true as const } : {}), ...(request.preview ? { preview: true as const } : {}), ...(request.alias ? { alias: request.alias.name } : {}) });
        const deployId = `dpl_${deploys.length + servers.length}`;
        if (request.alias) {
          previews.set(deployId, request.siteId);
          return { deployId, url: `https://${request.alias.name}--${site.name}.netlify.app/` };
        }
        // A preview (#3882) is at its own address, and the site serves what it did.
        if (request.preview) {
          previews.set(deployId, request.siteId);
          return { deployId, url: `https://${deployId}--preview.example/` };
        }
        goLive(request, site, deployId);
        await hooks.afterLive?.(deployId);
        return { deployId, url: site.url! };
      },
      ...(opts.previews
        ? {
            async discardPreview(token: string, target: { accountId: string; kind: HostingTargetKind; siteId: string }, deployId: string) {
              authorized(token);
              targetOf(target, target.kind);
              host.discarded.push(deployId);
              await host.duringDiscard?.(deployId);
              if ([...live.values()].some((l) => l.deployId === deployId)) throw new HostingError('failed', 'That deployment is the live site’s.');
              previews.delete(deployId);
            }
          }
        : {}),
      async liveDeployment(token, target) {
        authorized(token);
        const key = targetKey(target);
        liveReads.push(key);
        targetOf(target, target.kind);
        await hooks.duringLive?.(key);
        return live.get(key) ?? null;
      },
      // Rollback (#3880): offered only where `capabilities` claims it for the kind.
      async listDeployments(token, target, signal) {
        authorized(token);
        const key = targetKey(target);
        targetOf(target, target.kind);
        const deployments = [...(history.get(key) ?? [])].reverse().map((d) => ({ deployId: d.deployId, createdAt: d.deployedAt, url: null }));
        await host.duringList?.(signal);
        if (signal?.aborted) throw new HostingError('cancelled', 'Called off.');
        return { deployments, live: live.get(key) ?? null };
      },
      async rollbackDeployment(token, target, deployId, signal) {
        authorized(token);
        const key = targetKey(target);
        targetOf(target, target.kind);
        if (signal.aborted) throw new HostingError('cancelled', 'Called off.');
        const chosen = (history.get(key) ?? []).find((d) => d.deployId === deployId);
        if (!chosen) throw new HostingError('failed', 'The host no longer has that deployment.');
        host.rollbacks.push(deployId);
        const left = await host.duringRollback?.(deployId, signal);
        if (left === true) throw Object.assign(new HostingError('outcome-unknown', 'The host’s answer was lost.'), { deployId });
        live.set(key, { ...chosen, deployedAt: new Date().toISOString() });
        return live.get(key)!;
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
      await request.beforeLive?.();
      servers.push({
        token,
        accountId: request.accountId,
        kind: request.kind,
        siteId: request.siteId,
        provider: artifact.provider,
        assets: { dir: artifact.assets.dir, files: assets },
        server: { dir: artifact.server.dir, entries: [...artifact.server.entries], files: server },
        config: { dir: artifact.config.dir, files: config },
        ...(request.passwordGate ? { passwordGate: true as const } : {})
      });
      const deployId = `dpl_${deploys.length + servers.length}`;
      goLive(request, site, deployId);
      await hooks.afterLive?.(deployId);
      return { deployId, url: site.url! };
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
    host.adapter.removeEnv = async (token, target, name, signal) => {
      authorized(token);
      targetOf(target, target.kind);
      host.envRemoves.push(name);
      await host.duringEnv?.({ name, value: null, signal });
      variables.get(targetKey(target))?.delete(name);
    };
  }
  if (opts.domains !== false) {
    const apexDns = opts.apexDns ?? 'outside';
    const onTarget = (target: { accountId: string; kind: HostingTargetKind; siteId: string }) => {
      const key = targetKey(target);
      if (!domains.has(key)) domains.set(key, new Map());
      return domains.get(key)!;
    };
    const named = (name: string) => {
      if (hostingDomainName(name) !== name) throw new HostingError('invalid', `${name} is not a domain.`);
      return name;
    };
    host.adapter.addDomain = async (token, target, name) => {
      authorized(token);
      const site = targetOf(target, target.kind);
      named(name);
      // The host's own address for a target is never one of the author's domains.
      if (sites.some((s) => s.url && new URL(s.url).hostname === name)) throw new HostingError('invalid', `${name} is the host's own address.`);
      const own = onTarget(target);
      const kept = own.get(name);
      if (kept) return copyDomain(kept);
      if ([...domains.entries()].some(([key, m]) => key !== targetKey(target) && m.has(name))) throw new HostingError('domain-in-use', `${name} is already attached to another site.`);
      const apex = name.split('.').length === 2;
      if (apex && apexDns === 'refuse') throw new HostingError('managed-dns-required', `${name} can be attached only once its DNS is managed by the host.`);
      const waits = apex && apexDns === 'wait';
      const records: HostingDnsRecord[] = waits
        ? []
        : apex
          ? [{ type: 'ALIAS', name, value: FAKE_APEX_TARGET, or: [{ type: 'A', name, value: FAKE_APEX_ADDRESS }] }]
          : [{ type: 'CNAME', name, value: new URL(site.url ?? servedAt(provider, target.kind, site.name)).hostname }];
      const domain: HostingDomain = { name, status: 'waiting-dns', records, needsManagedDns: waits };
      own.set(name, domain);
      return copyDomain(domain);
    };
    host.adapter.listDomains = async (token, target) => {
      authorized(token);
      targetOf(target, target.kind);
      return [...(domains.get(targetKey(target))?.values() ?? [])].map(copyDomain);
    };
    host.adapter.getDomain = async (token, target, name) => {
      authorized(token);
      targetOf(target, target.kind);
      const d = domains.get(targetKey(target))?.get(named(name));
      if (!d) throw new HostingError('not-found', `The site has no domain ${name}.`);
      return copyDomain(d);
    };
    host.adapter.removeDomain = async (token, target, name) => {
      authorized(token);
      targetOf(target, target.kind);
      domains.get(targetKey(target))?.delete(named(name));
    };
  }
  return host;
}

/** Every file under `dir`, relative to it with forward slashes, sorted ([] when there is no such folder). */
const filesUnder = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/')).sort() : [];

/**
 * A server builder in place of the host's SvelteKit adapter (#2523, #2524): it writes the build each host's locked
 * adapter writes, without SvelteKit, into the staged project. As SvelteKit would, it puts the site's client files (its
 * static/ folder, and an app script) and its prerendered pages (one HTML file for each `+page.svelte`, as the export
 * tests' build does) in `.svelte-kit/output`, then copies them under the site's base path into the host's served
 * folder, beside the host's server code (an entry module, the server it imports, and an endpoint's chunk) and its
 * configuration:
 *
 * - Vercel: `.vercel/output/` with `static/`, one function `functions/![-]/catchall.func` linked again as the endpoint's
 *   route (`functions/api/hello.func`), and `config.json` routing to it;
 * - Netlify: `build/` and `.netlify/v1/` (`functions/sveltekit-render.mjs`, `server/`, `serverless.js`, `config.json`);
 * - Cloudflare: `.svelte-kit/cloudflare/client/` and `worker/` (`index.js`, `server.js`, `server/`, `wrangler.json` and a
 *   `.dev.vars`), and `.wrangler/deploy/config.json` pointing at its configuration.
 *
 * `during` holds it until the test lets it go, `serverCode` is the endpoint chunk's text, `fail` makes the build fail
 * with that error, and `after` changes what it wrote before the build settles.
 */
export function fixtureServerBuilder(opts: { during?: (signal: AbortSignal) => Promise<void>; serverCode?: string; fail?: string; after?: (projectDir: string, provider: HostingProviderId) => void } = {}) {
  const calls: Array<{ provider: HostingProviderId; projectDir: string }> = [];
  const builder: HostingServerBuilder = async ({ projectDir, provider, signal }) => {
    calls.push({ provider, projectDir });
    await opts.during?.(signal);
    if (signal.aborted) return { ok: false, cancelled: true, error: 'The build was called off.', logs: [], exited: true };
    if (opts.fail) return { ok: false, error: opts.fail, logs: ['adapter said no'], exited: true };
    const write = (rel: string, text: string) => {
      mkdirSync(dirname(join(projectDir, rel)), { recursive: true });
      writeFileSync(join(projectDir, rel), text);
    };
    const paths = JSON.parse(readFileSync(join(projectDir, 'src/lib/siteorigin/paths.json'), 'utf8')) as { base?: string };
    const base = (paths.base ?? '').replace(/^\//, '');
    // SvelteKit's own output: the client files and the prerendered pages.
    const output = '.svelte-kit/output';
    for (const f of filesUnder(join(projectDir, 'static'))) write(`${output}/client/${f}`, readFileSync(join(projectDir, 'static', f), 'utf8'));
    write(`${output}/client/_app/immutable/app.js`, 'export const start = () => {};\n');
    write(`${output}/client/.vite/manifest.json`, '{}\n');
    // A route that says it is not prerendered (an old address the server code redirects) is the server's to answer.
    const served = (f: string) => !/export const prerender = false/.test(existsSync(join(projectDir, 'src/routes', dirname(f), '+page.js')) ? readFileSync(join(projectDir, 'src/routes', dirname(f), '+page.js'), 'utf8') : '');
    for (const f of filesUnder(join(projectDir, 'src/routes')).filter((f) => f.endsWith('+page.svelte') && served(f))) {
      const route = dirname(f) === '.' ? '' : dirname(f);
      const html = route.endsWith('.html') ? route : route ? `${route}/index.html` : 'index.html';
      write(`${output}/prerendered/pages/${html}`, `<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"></head><body><main id="main"><p>Built ${f}</p></main></body></html>`);
    }
    const copyServed = (dir: string) => {
      const at = base ? `${dir}/${base}` : dir;
      for (const f of filesUnder(join(projectDir, output, 'client')).filter((f) => !f.startsWith('.vite/'))) write(`${at}/${f}`, readFileSync(join(projectDir, output, 'client', f), 'utf8'));
      for (const f of filesUnder(join(projectDir, output, 'prerendered/pages'))) write(`${at}/${f}`, readFileSync(join(projectDir, output, 'prerendered/pages', f), 'utf8'));
    };
    const chunk = opts.serverCode ?? 'export const handler = () => new Response(JSON.stringify({ ok: true }));\n';
    if (provider === 'vercel') {
      const out = '.vercel/output';
      copyServed(`${out}/static`);
      const fn = `${out}/functions/![-]/catchall.func`;
      write(`${fn}/index.js`, "export default { fetch: (r) => import('./server/index.js').then((m) => m.respond(r)) };\n");
      write(`${fn}/server/index.js`, "export { handler as respond } from './chunks/api.js';\n");
      write(`${fn}/server/chunks/api.js`, chunk);
      write(`${fn}/.vc-config.json`, JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.js', launcherType: 'Nodejs', framework: { slug: 'sveltekit' } }));
      // As adapter-vercel names each server-rendered route's function: a link to the one that runs them all.
      mkdirSync(join(projectDir, out, 'functions/api/hello'), { recursive: true });
      symlinkSync('../![-]/catchall.func', join(projectDir, out, 'functions/api/hello.func'));
      symlinkSync('../../![-]/catchall.func', join(projectDir, out, 'functions/api/hello/__data.json.func'));
      const mount = base ? `/${base}` : '';
      write(`${out}/config.json`, JSON.stringify({ version: 3, routes: [{ handle: 'filesystem' }, { src: `^${mount}/api/hello/?(?:/__data.json)?$`, dest: '/api/hello' }, { src: '/.*', dest: '/![-]/catchall' }] }, null, '\t'));
    } else if (provider === 'web-server') {
      // adapter-node's build (#3337): the client files and the prerendered pages each in a folder of their own, under
      // the site's base path, beside the server that answers everything else.
      const at = (dir: string) => (base ? `build/${dir}/${base}` : `build/${dir}`);
      for (const f of filesUnder(join(projectDir, output, 'client')).filter((f) => !f.startsWith('.vite/'))) write(`${at('client')}/${f}`, readFileSync(join(projectDir, output, 'client', f), 'utf8'));
      for (const f of filesUnder(join(projectDir, output, 'prerendered/pages'))) write(`${at('prerendered')}/${f}`, readFileSync(join(projectDir, output, 'prerendered/pages', f), 'utf8'));
      writeAdapterNodeBuild(join(projectDir, 'build'), base ? `/${base}` : '');
      write('build/server/chunks/api.js', chunk);
    } else if (provider === 'netlify') {
      copyServed('build');
      write('.netlify/v1/functions/sveltekit-render.mjs', "import { init } from '../serverless.js';\nexport default init();\nexport const config = { path: '/*', preferStatic: true };\n");
      write('.netlify/v1/serverless.js', "export const init = () => (r) => import('./server/index.js').then((m) => m.respond(r));\n");
      write('.netlify/v1/server/index.js', "export { handler as respond } from './chunks/api.js';\n");
      write('.netlify/v1/server/chunks/api.js', chunk);
      write('.netlify/v1/config.json', JSON.stringify({ headers: [] }));
    } else {
      const out = '.svelte-kit/cloudflare';
      copyServed(`${out}/client`);
      write(`${out}/client/_headers`, '/_app/immutable/*\n  Cache-Control: public, immutable, max-age=31536000\n');
      write(`${out}/client/.assetsignore`, '_worker.js\n_routes.json\n_headers\n_redirects\n');
      write(`${out}/worker/index.js`, "import { env } from 'cloudflare:workers';\nimport { respond } from './server.js';\nexport default { fetch: (r) => respond(r, env) };\n");
      write(`${out}/worker/server.js`, "export { handler as respond } from './server/chunks/api.js';\n");
      write(`${out}/worker/server/chunks/api.js`, chunk);
      write(`${out}/worker/wrangler.json`, JSON.stringify({ name: 'siteorigin-site', main: 'index.js', compatibility_date: '2026-11-01', assets: { binding: 'ASSETS', directory: '../client' } }, null, 2));
      // Wrangler's local values for the Worker's variables, which the adapter moves beside it: never published.
      write(`${out}/worker/.dev.vars`, 'MAIL_KEY=local-only-value\n');
      write('.wrangler/deploy/config.json', JSON.stringify({ configPath: '../../.svelte-kit/cloudflare/worker/wrangler.json' }));
    }
    opts.after?.(projectDir, provider);
    return { ok: true, logs: [], exited: true };
  };
  return Object.assign(builder, { calls });
}

/**
 * A full site live at the host, in place of the network for its check there (hosting/smoke.ts): `answer` gives the
 * response to each request (by its path), and by default the site answers every address with a page but those the
 * check makes up, which it does not have. Each request is kept, with its path.
 */
export function fakeLiveSite(answer?: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  const requests: string[] = [];
  /** Each request whole: its address and what it was asked with. */
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const page = () => new Response('<!doctype html><title>Page</title>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    requests.push(path);
    calls.push({ url: String(input), ...(init ? { init } : {}) });
    if (answer) return answer(path, init);
    return path.includes('/siteorigin-check-') ? new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } }) : page();
  }) as typeof globalThis.fetch;
  return { fetch, requests, calls, page };
}
