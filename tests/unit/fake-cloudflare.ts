/**
 * A fake Cloudflare API for the Cloudflare adapter (src/main/hosting/cloudflare.ts), handed to it as its fetch:
 * accounts, their Pages projects, the assets it keeps by key, and the deployments made; and their Workers, with the
 * assets a Worker's upload sessions take, each version uploaded and deployed, the workers.dev route and the secrets,
 * answered as Cloudflare's v4 API answers them (an unknown token is a 403 with code 9109; a token without the permission, a 403 with code 10000;
 * accounts are paged by count, projects by pages). Other tokens (`others`, #3352) reach only the zones of their own
 * accounts, and nothing else. Every request is kept, with the bearer it carried. A test changes
 * one answer with `hook`, which sees each request first and answers it by returning a Response (or throwing, as a
 * dropped connection does). As a real fetch does, a request still waiting when its signal is aborted is rejected.
 */
import { createHash } from 'node:crypto';
import { CLOUDFLARE_API } from '../../src/main/hosting/cloudflare';
import type { HttpsProbe } from '../../src/main/hosting/production-address';
import { signInGrant } from '../../src/main/hosting/provider';

export interface FakeRequest {
  method: string;
  /** The path under the API, with its query. */
  path: string;
  /** The bearer, or null when the Authorization header is not `Bearer …`. */
  auth: string | null;
  contentType: string | null;
  json?: unknown;
  form?: FormData;
  signal?: AbortSignal | null;
}

/** A Worker: each version uploaded (its settings and modules), its deployments newest first, its route and secrets. */
export interface FakeWorker {
  versions: {
    id: string;
    metadata: Record<string, unknown>;
    modules: Record<string, { type: string; text: string }>;
    assets: Record<string, string> | null;
    secrets: Record<string, string>;
  }[];
  deployments: {
    id: string;
    created_on: string;
    source: string;
    strategy: string;
    versions: { version_id: string; percentage: number }[];
  }[];
  route: { enabled: boolean; previews_enabled: boolean };
  secrets: Map<string, string>;
}

/** A Worker's custom domain, as Cloudflare lists one: it says nothing of its certificate. */
export type FakeWorkerDomain = {
  id: string;
  hostname: string;
  service: string;
  environment: string;
  zone_id: string;
  zone_name: string;
  cert_id: string;
  enabled: boolean;
  previews_enabled: boolean;
};

export interface FakeProject {
  name: string;
  subdomain: string;
  /** Whether the project serves its files without its Worker once the account's requests run out: Cloudflare's default. */
  failOpen?: boolean;
  /** The branch whose deployments are the live site: `main` unless a test says otherwise (#3882). */
  productionBranch?: string;
}

/** One moment of a Pages custom domain, as Cloudflare reports it. */
export interface FakeDomainState {
  status: string;
  verification: { status: string; error_message?: string };
  validation: { status: string; method?: 'http' | 'txt'; txt_name?: string; txt_value?: string; error_message?: string };
}

/** A custom domain on a Pages project: the moments it goes through, one more each time it is read, and the last kept. */
export interface FakePagesDomain {
  name: string;
  states: FakeDomainState[];
  read: number;
}

/** A zone on an account, and its DNS records. */
export interface FakeZone {
  id: string;
  name: string;
  account: string;
  /** `pending` until its name servers are Cloudflare's: active when not said. */
  status?: 'active' | 'pending';
  /** `partial` when its DNS is kept elsewhere and only some names are sent to Cloudflare (a CNAME setup): full when not said. */
  type?: 'full' | 'partial';
  records: { id: string; type: string; name: string; content: string; proxied: boolean; ttl?: number; comment?: string }[];
  /** Its Single Redirect rules (the entrypoint of the `http_request_dynamic_redirect` phase), in order: none until one is made. */
  redirects?: { id: string; rules: FakeRedirectRule[] };
}

/** A Single Redirect rule as Cloudflare keeps one. */
export interface FakeRedirectRule {
  id: string;
  expression: string;
  description?: string;
  action: string;
  action_parameters?: Record<string, unknown>;
  enabled?: boolean;
}

/** How a new domain goes from pending to active: Cloudflare checks its CNAME, then issues its certificate. */
export const PENDING_TO_ACTIVE: FakeDomainState[] = [
  { status: 'pending', verification: { status: 'pending' }, validation: { status: 'pending', method: 'http' } },
  { status: 'pending', verification: { status: 'active' }, validation: { status: 'pending', method: 'http' } },
  { status: 'active', verification: { status: 'active' }, validation: { status: 'active', method: 'http' } }
];

export const envelope = (result: unknown, info?: Record<string, number>, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ success: status < 400, errors: [], messages: [], result, ...(info ? { result_info: info } : {}) }), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });

export const refusal = (status: number, code: number, message: string, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ success: false, errors: [{ code, message }], messages: [], result: null }), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });

/** An upload token as Cloudflare makes one: a JWT whose payload says when it expires (seconds since 1970). */
export const uploadToken = (n: number, exp: number) =>
  `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ exp, n, max_file_count_allowed: 20000 })).toString('base64url')}.c2lnbmF0dXJlLW9mLXRoZS11cGxvYWQtdG9rZW4${n}`;

const aborted = () => new DOMException('This operation was aborted', 'AbortError');

export function fakeCloudflare(opts: { token: string; now?: () => number }) {
  const now = opts.now ?? (() => Date.now());
  /** The last DNS record ID given: each new record has its own, never one a deleted record had. */
  let recordIds = 0;
  const cf = {
    token: opts.token,
    accounts: [] as { id: string; name: string }[],
    projects: new Map<string, FakeProject[]>(),
    /** Accounts whose Pages the token may not read or change. */
    denied: new Set<string>(),
    /** Accounts whose Pages the token may read but not change (Cloudflare Pages › Read). */
    readOnly: new Set<string>(),
    /** The most items Cloudflare sends in a page, whatever is asked for. */
    pageCap: 50,
    /** Assets kept, by key: their bytes and type. */
    assets: new Map<string, { bytes: Buffer; contentType: string }>(),
    deployments: [] as {
      id: string;
      project: string;
      manifest: Record<string, string>;
      parts: Record<string, string>;
      fields: string[];
      /** The branch it was sent on, when one was: a preview's (#3882) unless the production branch. */ branch?: string;
      worker?: { metadata: Record<string, unknown>; modules: Record<string, { type: string; text: string }> };
    }[],
    /** A project's deployment rolled back to, by its name, in place of its last (#2656). */
    canonical: new Map<string, string>(),
    /** The stages each deployment is said to be at, the first as it is made and one more each time it is asked after. */
    stages: [{ name: 'deploy', status: 'success' }] as { name: string; status: string }[],
    environment: 'production',
    /** What Cloudflare says a deployment on another branch is (#3882): a preview, unless a test says otherwise. */
    previewEnvironment: 'preview',
    /** Whether a branch's deployment lists the alias it is served at (#4559), as Cloudflare's replies do. */
    branchAliases: true,
    /** The aliases every deployment is answered with in place of the fake's own (#4559). */
    aliasesReply: null as string[] | null,
    skipped: false,
    /** The upload tokens given, and how long each is good for (seconds). */
    jwts: [] as string[],
    jwtLife: 300,
    /** Each account's Workers, by name. */
    workers: new Map<string, Map<string, FakeWorker>>(),
    /** Accounts whose Workers the token may not read or change (no Workers Scripts permission). */
    workersDenied: new Set<string>(),
    /** Each account's workers.dev subdomain: one without has none registered yet. */
    workerSubdomains: new Map<string, string>(),
    /** Each Pages project's custom domains, by project name, as Cloudflare lists them. */
    pagesDomains: new Map<string, Record<string, unknown>[]>(),
    /** Each account's Workers custom domains, as Cloudflare lists them. */
    workerDomains: new Map<string, Record<string, unknown>[]>(),
    /** Assets Workers' upload sessions took, by key: their bytes and type. */
    workerAssets: new Map<string, { bytes: Buffer; contentType: string }>(),
    /** How many keys Cloudflare puts in a bucket it asks for. */
    bucketSize: 2,
    /** Modules the Workers runtime does not have: a version importing one is refused as Cloudflare refuses it. */
    missingModules: new Set<string>(),
    /** Each Pages project's custom domains as they are added and followed, by `account/project`: `pagesDomains`, when set for the project, is listed in their place. */
    domains: new Map<string, FakePagesDomain[]>(),
    /** The moments a domain added from now on goes through. */
    domainStates: PENDING_TO_ACTIVE as FakeDomainState[],
    /** The zones on every account: the token reaches those on its own accounts (`accounts`). */
    zones: [] as FakeZone[],
    /**
     * Other connections' tokens (#3352), by token: each reaches the zones of its own `accounts` and no other, may only
     * read the DNS of the zones in its `readOnly`, and may use nothing but zones.
     */
    others: new Map<string, { accounts: string[]; readOnly?: Set<string> }>(),
    /** The names of accounts only other tokens reach, by ID. */
    accountNames: new Map<string, string>(),
    /** Whether the token may read zones (Zone › Zone › Read): without it, Cloudflare lists none, and says nothing more. */
    zoneRead: true,
    /** Accounts whose zones Cloudflare refuses outright to list, asked for by account. */
    zonesDenied: new Set<string>(),
    /** Zones whose DNS records the token may neither read nor change; and those it may read but not change (DNS › Read). */
    dnsDenied: new Set<string>(),
    dnsReadOnly: new Set<string>(),
    /** Zones whose redirect rules the token may neither read nor change (no Single Redirect permission): Cloudflare answers 403. */
    redirectsDenied: new Set<string>(),
    /** The most redirect rules a zone holds, as its plan allows: 10 on the Free plan. */
    redirectLimit: 10,
    /** The host names that answer over HTTPS, and those that give no answer in time: the probe the adapter is given asks these. */
    serving: new Set<string>(),
    unanswered: new Set<string>(),
    /** Every host name the probe was asked about. */
    probed: [] as string[],
    probe: null as unknown as HttpsProbe,
    /** The completion tokens given, with the manifest each names. */
    completions: new Map<string, Record<string, { hash: string; size: number }>>(),
    requests: [] as FakeRequest[],
    hook: null as null | ((req: FakeRequest) => Response | undefined | Promise<Response | undefined>),
    /** Cloudflare's own answer to `req`, for a hook that lets a request take effect and then loses its reply. */
    answer: null as unknown as (req: FakeRequest) => Promise<Response>,
    fetch: null as unknown as typeof fetch
  };

  cf.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (!url.startsWith(`${CLOUDFLARE_API}/`)) throw new Error(`Not Cloudflare's API: ${url}`);
    const headers = new Headers(init?.headers);
    const bearer = headers.get('authorization')?.match(/^Bearer (\S+)$/);
    const body = init?.body;
    const req: FakeRequest = {
      method: init?.method ?? 'GET',
      path: url.slice(CLOUDFLARE_API.length),
      auth: bearer ? bearer[1] : null,
      contentType: headers.get('content-type'),
      ...(typeof body === 'string' ? { json: JSON.parse(body) } : {}),
      ...(body instanceof FormData ? { form: body } : {}),
      signal: init?.signal
    };
    cf.requests.push(req);
    const signal = init?.signal;
    if (signal?.aborted) throw aborted();
    if (!signal) return (async () => (await cf.hook?.(req)) ?? answer(req))();
    // A request waiting on an answer is cut off when it is called off, as a real fetch's is: even by the hook answering it.
    return new Promise<Response>((resolve, reject) => {
      const stop = () => reject(aborted());
      signal.addEventListener('abort', stop, { once: true });
      (async () => (await cf.hook?.(req)) ?? answer(req))()
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', stop));
    });
  }) as typeof fetch;

  cf.probe = async (hostname, signal) => {
    if (signal?.aborted) throw aborted();
    cf.probed.push(hostname);
    if (cf.serving.has(hostname)) return true;
    if (cf.unanswered.has(hostname)) throw new Error(`${hostname} did not answer in time`);
    return false;
  };

  /** A page of `items`, said as accounts say it (by count) or as projects do (with the number of pages). */
  const page = <T>(items: T[], query: URLSearchParams, withPages: boolean, most = 50) => {
    // Cloudflare refuses a page size above the endpoint's limit rather than clamping it.
    if (Number(query.get('per_page') ?? 1) > most)
      return refusal(400, 8000024, 'Invalid list options provided. Review the `page` or `per_page` parameter.');
    const per = Math.min(Number(query.get('per_page') ?? Math.min(20, most)), cf.pageCap);
    const p = Number(query.get('page') ?? 1);
    const got = items.slice((p - 1) * per, p * per);
    return envelope(got, {
      page: p,
      per_page: per,
      count: got.length,
      total_count: items.length,
      ...(withPages ? { total_pages: Math.max(1, Math.ceil(items.length / per)) } : {})
    });
  };
  const project = (p: FakeProject) => {
    // The deployment the project serves (#2656): its last one, unless a test rolled it back to another.
    const last = cf.canonical.get(p.name) ?? cf.deployments.filter((d) => d.project === p.name && !isPreview(d)).at(-1)?.id ?? null;
    return {
      id: `id-${p.name}`,
      name: p.name,
      subdomain: p.subdomain,
      domains: [p.subdomain, `www.${p.name}.example`],
      production_branch: p.productionBranch ?? 'main',
      source: null,
      created_on: '2026-11-01T00:00:00Z',
      deployment_configs: { preview: { fail_open: true }, production: { fail_open: p.failOpen ?? true } },
      canonical_deployment: last && {
        id: last,
        environment: 'production',
        created_on: '2026-11-20T09:30:00Z',
        latest_stage: { name: 'deploy', status: 'success' }
      }
    };
  };
  const polled = new Map<string, number>();
  /** Pages deployments made, so one removed (#3882) never lends its ID to the next. */
  let pagesMade = 0;
  /** Sent on a branch other than the production branch (#3882): a preview, at its own address only. */
  const isPreview = (d: { branch?: string; project?: string }) =>
    d.branch !== undefined && d.branch !== ([...cf.projects.values()].flat().find((p) => p.name === d.project)?.productionBranch ?? 'main');
  const deployment = (id: string, stage: number) => {
    const d = cf.deployments.find((x) => x.id === id);
    const p = [...cf.projects.values()].flat().find((x) => x.name === d?.project);
    const preview = isPreview(d ?? {});
    return {
      id,
      url: `https://${id.slice(0, 8)}.preview.pages.dev`,
      project_name: d?.project,
      environment: preview ? cf.previewEnvironment : cf.environment,
      is_skipped: cf.skipped,
      latest_stage: cf.stages[Math.min(stage, cf.stages.length - 1)],
      // A branch's deployment is also served at the branch's alias (#4559): lower case, anything else a hyphen, 28 long.
      aliases:
        cf.aliasesReply ??
        (preview && d?.branch && p && cf.branchAliases
          ? [
              `https://${d.branch
                .toLowerCase()
                .replace(/[^a-z0-9]/g, '-')
                .slice(0, 28)}.${p.subdomain}`
            ]
          : null),
      deployment_trigger: { type: 'ad_hoc', metadata: { branch: d?.branch ?? p?.productionBranch ?? 'main' } }
    };
  };
  const denied = () => refusal(403, 10000, 'Authentication error');
  const noScript = () => refusal(404, 10007, 'This Worker does not exist on your account.');

  /** Each upload session's token, with the keys it still waits for and the manifest it was opened with. */
  const sessions = new Map<string, { pending: Set<string>; manifest: Record<string, { hash: string; size: number }> }>();
  let made = 0;
  const hex = () => createHash('sha256').update(`fake-${++made}`).digest('hex').slice(0, 32);
  const uuid = (h: string) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  /** A new version of `w` live at once, as Cloudflare deploys a script's upload and a secret's change. */
  const deploy = (w: FakeWorker, version: FakeWorker['versions'][number]) => {
    w.versions.push(version);
    w.deployments.unshift({
      id: uuid(hex()),
      created_on: new Date(now() + w.deployments.length).toISOString(),
      source: 'api',
      strategy: 'percentage',
      versions: [{ version_id: version.id, percentage: 100 }]
    });
  };
  const readForm = async (form: FormData) => {
    // As sent over the wire: serialized as multipart and read back.
    const read = await new Request('https://api.cloudflare.com/', { method: 'POST', body: form }).formData();
    const parts: Record<string, { type: string; text: string }> = {};
    for (const [k, v] of read.entries()) parts[k] = typeof v === 'string' ? { type: '', text: v } : { type: v.type, text: await v.text() };
    return parts;
  };

  async function workersAnswer(req: FakeRequest, account: string, rest: string): Promise<Response> {
    if (cf.workersDenied.has(account)) return denied();
    const scripts = cf.workers.get(account) ?? new Map<string, FakeWorker>();
    cf.workers.set(account, scripts);
    if (rest === '/subdomain' && req.method === 'GET') {
      const sub = cf.workerSubdomains.get(account);
      return sub ? envelope({ subdomain: sub }) : refusal(404, 10007, 'workers.api.error.subdomain_not_found');
    }
    const domains = cf.workerDomains.get(account) ?? [];
    cf.workerDomains.set(account, domains);
    if (rest.split('?')[0] === '/domains') {
      const query = new URLSearchParams(rest.split('?')[1] ?? '');
      if (req.method === 'GET') {
        const keep = (d: Record<string, unknown>) =>
          ['service', 'hostname', 'zone_id', 'zone_name', 'environment'].every((k) => !query.has(k) || String(d[k]) === query.get(k));
        return envelope(domains.filter(keep));
      }
      if (req.method === 'PUT') {
        const b = (req.json ?? {}) as { hostname?: string; service?: string; zone_id?: string; environment?: string };
        if (typeof b.hostname !== 'string' || typeof b.service !== 'string')
          return refusal(400, 10000, 'hostname and service are required.');
        if (!scripts.has(b.service)) return noScript();
        const zone = zoneFor(b.hostname, account);
        if (!zone || (b.zone_id !== undefined && b.zone_id !== zone.id))
          return refusal(400, 100116, 'Hostname does not belong to a zone on this account.');
        if ((zone.status ?? 'active') !== 'active') return refusal(400, 100117, 'The zone is not active.');
        // Cloudflare's PUT is keyed by host name: one on another Worker is moved to this one.
        const was = domains.findIndex((d) => d.hostname === b.hostname);
        const d: FakeWorkerDomain = {
          id: was >= 0 ? String(domains[was].id) : `dom-${hex().slice(0, 12)}`,
          hostname: b.hostname,
          service: b.service,
          environment: b.environment ?? 'production',
          zone_id: zone.id,
          zone_name: zone.name,
          cert_id: `cert-${hex().slice(0, 12)}`,
          enabled: true,
          previews_enabled: false
        };
        if (was >= 0) domains[was] = d;
        else domains.push(d);
        return envelope(d);
      }
    }
    const dm = rest.match(/^\/domains\/([^/?]+)$/);
    if (dm && req.method === 'DELETE') {
      const i = domains.findIndex((d) => d.id === dm[1]);
      if (i < 0) return refusal(404, 100114, 'Domain not found.');
      domains.splice(i, 1);
      return envelope(null);
    }
    if (rest === '/scripts' && req.method === 'GET')
      return envelope(
        [...scripts.keys()].map((id) => ({
          id,
          created_on: '2026-11-01T00:00:00Z',
          modified_on: '2026-11-02T00:00:00Z',
          etag: `etag-${id}`
        }))
      );
    const m = rest.match(/^\/scripts\/([^/]+)(\/.*)?$/);
    if (!m) return refusal(404, 7003, `No route for ${req.method} ${rest}`);
    const [, name, sub = ''] = m;
    const worker = scripts.get(name);
    if (!sub && req.method === 'PUT') {
      if (!req.form) return refusal(400, 10000, 'Expected a multipart form.');
      const parts = await readForm(req.form);
      const metadata = JSON.parse(parts.metadata?.text ?? 'null') as Record<string, unknown> | null;
      if (!metadata || typeof metadata.main_module !== 'string' || !parts[metadata.main_module])
        return refusal(400, 10021, 'No such module: the main module is missing.');
      const modules = Object.fromEntries(Object.entries(parts).filter(([k]) => k !== 'metadata'));
      for (const [path, mod] of Object.entries(modules))
        for (const [, spec] of mod.text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g))
          if (cf.missingModules.has(spec))
            return refusal(400, 10021, `Uncaught Error: No such module "${spec}".\n  imported from "${path}"`);
      let assets: Record<string, string> | null = null;
      const a = metadata.assets as { jwt?: unknown } | undefined;
      if (a) {
        const manifest = typeof a.jwt === 'string' ? cf.completions.get(a.jwt) : undefined;
        if (!manifest) return refusal(400, 10200, 'The assets upload token is not valid.');
        assets = Object.fromEntries(Object.entries(manifest).map(([p, e]) => [p, e.hash]));
      }
      const w = worker ?? { versions: [], deployments: [], route: { enabled: false, previews_enabled: false }, secrets: new Map() };
      scripts.set(name, w);
      const keep = Array.isArray(metadata.keep_bindings) && metadata.keep_bindings.includes('secret_text');
      if (!keep) w.secrets.clear();
      const id = hex();
      deploy(w, { id: uuid(id), metadata, modules, assets, secrets: Object.fromEntries(w.secrets) });
      return envelope({ id: name, etag: `etag-${id}`, deployment_id: id, startup_time_ms: 12, has_assets: !!assets });
    }
    if (sub === '/assets-upload-session' && req.method === 'POST') {
      const manifest = (req.json as { manifest?: Record<string, { hash: string; size: number }> })?.manifest;
      if (!manifest || typeof manifest !== 'object') return refusal(400, 10000, 'Expected a manifest.');
      const missing = [...new Set(Object.values(manifest).map((e) => e.hash))].filter((h) => !cf.workerAssets.has(h));
      const jwt = uploadToken(1000 + sessions.size + cf.completions.size, Math.floor(now() / 1000) + 3600);
      sessions.set(jwt, { pending: new Set(missing), manifest });
      if (!missing.length) cf.completions.set(jwt, manifest);
      const buckets: string[][] = [];
      for (let i = 0; i < missing.length; i += cf.bucketSize) buckets.push(missing.slice(i, i + cf.bucketSize));
      return envelope({ jwt, buckets });
    }
    if (!worker) return noScript();
    if (sub === '/subdomain') {
      if (req.method === 'GET') return envelope(worker.route);
      const b = req.json as { enabled: boolean; previews_enabled: boolean };
      worker.route = { enabled: b.enabled === true, previews_enabled: b.previews_enabled === true };
      return envelope(worker.route);
    }
    if (sub === '/deployments' && req.method === 'GET') return envelope({ deployments: worker.deployments });
    if (sub === '/secrets') {
      if (req.method === 'GET') return envelope([...worker.secrets.keys()].map((n) => ({ name: n, type: 'secret_text' })));
      if (req.method === 'PUT') {
        const b = req.json as { name: string; text: string; type: string };
        if (b.type !== 'secret_text' || typeof b.text !== 'string') return refusal(400, 10000, 'Invalid secret.');
        const latest = worker.versions[worker.versions.length - 1];
        if (latest && worker.deployments[0]?.versions[0]?.version_id !== latest.id)
          return refusal(
            400,
            10214,
            "You attempted to deploy the latest version with modified settings, but the latest version isn't currently deployed."
          );
        worker.secrets.set(b.name, b.text);
        deploy(worker, { ...latest, id: uuid(hex()), secrets: Object.fromEntries(worker.secrets) });
        return envelope({ name: b.name, type: 'secret_text' });
      }
    }
    // Removing one deploys the live version again without it, as setting one does.
    const secret = /^\/secrets\/([^/]+)$/.exec(sub);
    if (secret && req.method === 'DELETE') {
      const name = decodeURIComponent(secret[1]!);
      const latest = worker.versions[worker.versions.length - 1];
      if (latest && worker.deployments[0]?.versions[0]?.version_id !== latest.id)
        return refusal(
          400,
          10215,
          "Secret edit failed. You attempted to modify a secret, but the latest version of your Worker isn't currently deployed."
        );
      if (!worker.secrets.has(name)) return refusal(404, 10056, 'Secret not found.');
      worker.secrets.delete(name);
      deploy(worker, { ...latest, id: uuid(hex()), secrets: Object.fromEntries(worker.secrets) });
      return envelope(null);
    }
    return refusal(404, 7003, `No route for ${req.method} ${rest}`);
  }

  const domainOf = (d: FakePagesDomain, zone: string | null) => {
    const st = d.states[Math.min(d.read, d.states.length - 1)];
    return {
      id: `dom-${d.name}`,
      name: d.name,
      status: st.status,
      verification_data: st.verification,
      validation_data: st.validation,
      zone_tag: zone ?? '',
      certificate_authority: 'google',
      created_on: '2026-11-30T12:00:00Z'
    };
  };
  /** The zone a name is in, on `account`: its own, or its nearest parent's. */
  const zoneFor = (name: string, account: string) =>
    cf.zones
      .filter((z) => z.account === account && (name === z.name || name.endsWith(`.${z.name}`)))
      .sort((a, b) => b.name.length - a.name.length)[0] ?? null;

  function domainsAnswer(req: FakeRequest, account: string, project: string, rest: string, query: URLSearchParams): Response {
    const key = `${account}/${project}`;
    const list = cf.domains.get(key) ?? [];
    cf.domains.set(key, list);
    const zone = (name: string) => zoneFor(name, account)?.id ?? null;
    if (!rest && req.method === 'GET') {
      // Cloudflare lists at most 25 domains to a page, and refuses to be asked for more.
      if (Number(query.get('per_page') ?? 25) > 25) return refusal(400, 8000024, 'per_page must be at most 25.');
      return page(
        list.map((d) => domainOf(d, zone(d.name))),
        query,
        true
      );
    }
    if (!rest && req.method === 'POST') {
      const name = String((req.json as { name?: unknown })?.name ?? '');
      if (!/^[a-z0-9.-]+$/.test(name)) return refusal(400, 8000039, 'The custom domain name is not valid.');
      if (list.some((d) => d.name === name))
        return refusal(
          400,
          8000018,
          'You have already added this custom domain. Select another custom domain or check your project configuration.'
        );
      for (const [k, other] of cf.domains)
        if (k !== key && other.some((d) => d.name === name)) return refusal(400, 8000018, 'Domain is unavailable');
      const d = { name, states: cf.domainStates, read: 0 };
      list.push(d);
      return envelope(domainOf(d, zone(name)));
    }
    const dm = rest.match(/^\/([^/]+)$/);
    const d = dm ? list.find((x) => x.name === decodeURIComponent(dm[1])) : undefined;
    if (!dm || !d) return refusal(404, 8000015, 'Custom domain not found.');
    if (req.method === 'GET') {
      d.read++;
      return envelope(domainOf(d, zone(d.name)));
    }
    if (req.method === 'PATCH') return envelope(domainOf(d, zone(d.name)));
    if (req.method === 'DELETE') {
      list.splice(list.indexOf(d), 1);
      return envelope(null);
    }
    return refusal(404, 7003, `No route for ${req.method} ${rest}`);
  }

  function zonesAnswer(req: FakeRequest, path: string, query: URLSearchParams): Response {
    const other = req.auth === cf.token ? null : (cf.others.get(req.auth ?? '') ?? null);
    /** Whether the request's token reaches `zone`: one on its own accounts. */
    const reached = (z: FakeZone) => (other ? other.accounts.includes(z.account) : cf.accounts.some((a) => a.id === z.account));
    const accountName = (id: string) => cf.accounts.find((a) => a.id === id)?.name ?? cf.accountNames.get(id) ?? id;
    // A browser sign-in without DNS Write is listed no zones, and reaches none, as Cloudflare does (live, #4006).
    const grant = other ? undefined : signInGrant();
    const zoneRead = cf.zoneRead && !(grant && grant.lacking('pages-dns').length);
    if (path === '/zones' && req.method === 'GET') {
      const account = query.get('account.id');
      if (!other && (account ? cf.zonesDenied.has(account) : cf.zonesDenied.size)) return denied();
      const visible =
        other || zoneRead
          ? cf.zones.filter(
              (z) =>
                reached(z) &&
                (!query.get('name') || z.name === query.get('name')) &&
                (!query.get('account.id') || z.account === query.get('account.id'))
            )
          : [];
      return page(
        visible.map((z) => ({
          id: z.id,
          name: z.name,
          status: z.status ?? 'active',
          type: z.type ?? 'full',
          account: { id: z.account, name: accountName(z.account) }
        })),
        query,
        true
      );
    }
    const rs = path.match(/^\/zones\/([^/]+)\/rulesets(.*)$/);
    const rsZone = rs ? cf.zones.find((z) => z.id === rs[1] && reached(z)) : undefined;
    if (rs && rsZone) return rulesetsAnswer(req, rsZone, rs[2]);
    const m = path.match(/^\/zones\/([^/]+)\/dns_records(?:\/([^/]+))?$/);
    const zone = m ? cf.zones.find((z) => z.id === m[1] && reached(z)) : undefined;
    if (!m || !zone) return refusal(404, 7003, `No route for ${req.method} ${path}`);
    if (!other && (cf.dnsDenied.has(zone.id) || !zoneRead)) return refusal(403, 10000, 'Authentication error');
    if (!m[2] && req.method === 'GET')
      return page(
        zone.records.filter((r) => !query.get('name') || r.name === query.get('name')),
        query,
        true
      );
    if (other ? other.readOnly?.has(zone.id) : cf.dnsReadOnly.has(zone.id)) return refusal(403, 10000, 'Authentication error');
    type Posted = { type: string; name: string; content: string; proxied?: boolean; ttl?: number; comment?: string };
    // Never one a test gave its records: a delete by ID finds only the record it means.
    const made = (b: Posted) => ({
      id: `made-${++recordIds}`,
      type: b.type,
      name: b.name,
      content: b.content,
      proxied: b.proxied === true,
      ttl: typeof b.ttl === 'number' ? b.ttl : 1,
      ...(b.comment ? { comment: b.comment } : {})
    });
    // A CNAME has its name to itself, and so do NS records (a delegation) beside any other type.
    const clash = (records: FakeZone['records'], b: Posted) =>
      records.some((r) => r.name === b.name && (r.type === 'CNAME' || b.type === 'CNAME' || (r.type === 'NS') !== (b.type === 'NS')));
    // A batch is applied whole or not at all, its deletes first and its posts last (Cloudflare's batch-record-changes).
    if (m[2] === 'batch' && req.method === 'POST') {
      const b = (req.json ?? {}) as { deletes?: { id: string }[]; posts?: Posted[]; patches?: unknown[]; puts?: unknown[] };
      if (b.patches?.length || b.puts?.length) return refusal(400, 1004, 'The fake applies deletes and posts only.');
      let records = [...zone.records];
      const deleted: FakeZone['records'] = [];
      for (const d of b.deletes ?? []) {
        const r = records.find((x) => x.id === d.id);
        if (!r) return refusal(404, 81044, 'Record does not exist.');
        deleted.push(r);
        records = records.filter((x) => x !== r);
      }
      const posted: FakeZone['records'] = [];
      for (const p of b.posts ?? []) {
        if (clash(records, p)) return refusal(400, 81053, 'An A, AAAA, or CNAME record with that host already exists.');
        const r = made(p);
        posted.push(r);
        records.push(r);
      }
      zone.records = records;
      return envelope({ deletes: deleted, patches: [], puts: [], posts: posted });
    }
    if (!m[2] && req.method === 'POST') {
      const b = req.json as Posted;
      if (clash(zone.records, b)) return refusal(400, 81053, 'An A, AAAA, or CNAME record with that host already exists.');
      const r = made(b);
      zone.records.push(r);
      return envelope(r);
    }
    if (m[2] && req.method === 'DELETE') {
      zone.records = zone.records.filter((r) => r.id !== m[2]);
      return envelope({ id: m[2] });
    }
    return refusal(404, 7003, `No route for ${req.method} ${path}`);
  }

  let ruleIds = 0;
  /** A zone's Single Redirect rules, as Cloudflare's Rulesets API keeps and changes them. */
  function rulesetsAnswer(req: FakeRequest, zone: FakeZone, rest: string): Response {
    if (cf.redirectsDenied.has(zone.id)) return refusal(403, 10000, 'Authentication error');
    const ruleset = (z: FakeZone) => ({
      id: z.redirects!.id,
      name: 'default',
      kind: 'zone',
      phase: 'http_request_dynamic_redirect',
      rules: z.redirects!.rules.map((r) => ({ ...r, ref: r.id, version: '1', enabled: r.enabled ?? true }))
    });
    const take = (rules: unknown): FakeRedirectRule[] | Response => {
      const list = (Array.isArray(rules) ? rules : []) as Omit<FakeRedirectRule, 'id'>[];
      if (list.some((r) => typeof r?.expression !== 'string' || r.action !== 'redirect')) return refusal(400, 20021, 'invalid rule');
      return list.map((r) => ({ ...r, id: `rule${++ruleIds}`.padEnd(32, '0') }));
    };
    const full = (count: number) =>
      count > cf.redirectLimit
        ? refusal(
            400,
            20217,
            `exceeded maximum number of rules in the phase http_request_dynamic_redirect: ${cf.redirectLimit} out of ${cf.redirectLimit}`
          )
        : null;
    if (rest === '/phases/http_request_dynamic_redirect/entrypoint' && req.method === 'GET') {
      return zone.redirects
        ? envelope(ruleset(zone))
        : refusal(404, 10003, 'could not find entrypoint ruleset in the http_request_dynamic_redirect phase');
    }
    if (rest === '' && req.method === 'POST') {
      const b = req.json as { kind?: string; phase?: string; rules?: unknown };
      if (b.kind !== 'zone' || b.phase !== 'http_request_dynamic_redirect') return refusal(400, 20021, 'unsupported ruleset');
      if (zone.redirects)
        return refusal(400, 20021, 'A similar configuration with rules already exists and overwriting will have unintended consequences.');
      const rules = take(b.rules);
      if (rules instanceof Response) return rules;
      const over = full(rules.length);
      if (over) return over;
      zone.redirects = { id: `rs${zone.id}`.slice(0, 32), rules };
      return envelope(ruleset(zone));
    }
    const m = rest.match(/^\/([^/]+)\/rules(?:\/([^/]+))?$/);
    if (!m || !zone.redirects || m[1] !== zone.redirects.id) return refusal(404, 10003, 'could not find ruleset');
    if (!m[2] && req.method === 'POST') {
      const rules = take([req.json]);
      if (rules instanceof Response) return rules;
      const over = full(zone.redirects.rules.length + 1);
      if (over) return over;
      zone.redirects.rules.push(...rules);
      return envelope(ruleset(zone));
    }
    if (m[2] && req.method === 'DELETE') {
      if (!zone.redirects.rules.some((r) => r.id === m[2])) return refusal(404, 10003, 'could not find rule');
      zone.redirects.rules = zone.redirects.rules.filter((r) => r.id !== m[2]);
      return envelope(ruleset(zone));
    }
    return refusal(404, 7003, `No route for ${req.method} ${rest}`);
  }

  async function answer(req: FakeRequest): Promise<Response> {
    const [path, q = ''] = req.path.split('?');
    const query = new URLSearchParams(q);
    let m0: RegExpMatchArray | null;
    if (path.startsWith('/pages/assets/')) {
      if (req.method !== 'POST' || req.contentType !== 'application/json') return refusal(400, 8000000, 'Expected a JSON POST.');
      const jwt = cf.jwts.find((j) => j === req.auth);
      if (!jwt) return refusal(401, 8000013, 'Authorization failed: the upload token is not valid.');
      const exp = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).exp as number;
      if (exp * 1000 <= now()) return refusal(401, 8000013, 'Authorization failed: the upload token expired.');
      if (path === '/pages/assets/check-missing')
        return envelope((req.json as { hashes: string[] }).hashes.filter((h) => !cf.assets.has(h)));
      if (path === '/pages/assets/upload') {
        const batch = req.json as { key: string; value: string; metadata: { contentType: string }; base64: boolean }[];
        if (
          !Array.isArray(batch) ||
          batch.some((a) => a.base64 !== true || !/^[0-9a-f]{32}$/.test(a.key) || typeof a.metadata?.contentType !== 'string')
        )
          return refusal(400, 8000000, 'Invalid upload payload.');
        for (const a of batch) cf.assets.set(a.key, { bytes: Buffer.from(a.value, 'base64'), contentType: a.metadata.contentType });
        return envelope(null);
      }
      if (path === '/pages/assets/upsert-hashes') return envelope(true);
    }
    if ((m0 = path.match(/^\/accounts\/([^/]+)\/workers\/assets\/upload$/))) {
      const session = req.auth ? sessions.get(req.auth) : undefined;
      if (!session) return refusal(401, 10000, 'Authentication error: the upload session token is not valid.');
      if (query.get('base64') !== 'true' || !req.form) return refusal(400, 10000, 'Expected base64 files in a multipart form.');
      const parts = await readForm(req.form);
      for (const [key, part] of Object.entries(parts)) {
        if (!session.pending.has(key)) return refusal(400, 10000, `${key} was not asked for.`);
        cf.workerAssets.set(key, { bytes: Buffer.from(part.text, 'base64'), contentType: part.type });
        session.pending.delete(key);
      }
      if (session.pending.size) return envelope({ jwt: null }, undefined, 202);
      const jwt = uploadToken(5000 + cf.completions.size, Math.floor(now() / 1000) + 3600);
      cf.completions.set(jwt, session.manifest);
      return envelope({ jwt }, undefined, 201);
    }
    if (req.auth && cf.others.has(req.auth))
      return path.startsWith('/zones') ? zonesAnswer(req, path, query) : refusal(403, 10000, 'Authentication error');
    if (req.auth !== cf.token) return refusal(403, 9109, 'Invalid access token');

    let m: RegExpMatchArray | null;
    if (path === '/accounts' && req.method === 'GET') return page(cf.accounts, query, false);
    if (path.startsWith('/zones')) return zonesAnswer(req, path, query);
    if ((m = path.match(/^\/accounts\/([^/]+)\/workers(\/.*)$/))) {
      if (!cf.accounts.some((a) => a.id === m![1]))
        return refusal(404, 7003, 'Could not route to /accounts, perhaps your object identifier is invalid?');
      return workersAnswer(req, m[1], `${m[2]}${q ? `?${q}` : ''}`);
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/pages\/projects$/))) {
      const account = cf.accounts.find((a) => a.id === m![1]);
      if (!account) return refusal(404, 7003, 'Could not route to /accounts, perhaps your object identifier is invalid?');
      if (cf.denied.has(account.id)) return denied();
      const list = cf.projects.get(account.id) ?? [];
      if (req.method === 'GET') return page(list.map(project), query, true, 10);
      if (cf.readOnly.has(account.id)) return denied();
      const name = (req.json as { name: string }).name;
      if (list.some((p) => p.name === name))
        return refusal(409, 8000002, 'A project with this name already exists. Choose a different project name.');
      const made = { name, subdomain: `${name}-7qx.pages.dev` };
      cf.projects.set(account.id, [...list, made]);
      return envelope(project(made));
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/pages\/projects\/([^/]+)(\/.*)?$/))) {
      if (cf.denied.has(m[1])) return denied();
      const found = (cf.projects.get(m[1]) ?? []).find((p) => p.name === m![2]);
      if (!found)
        return refusal(404, 8000007, 'Project not found. The specified project name does not match any of your existing projects.');
      const rest = m[3] ?? '';
      if (!rest && req.method === 'GET') return envelope(project(found));
      if (!rest && req.method === 'PATCH') {
        if (cf.readOnly.has(m[1])) return denied();
        const fail = (req.json as { deployment_configs?: { production?: { fail_open?: unknown } } } | undefined)?.deployment_configs
          ?.production?.fail_open;
        if (typeof fail === 'boolean') found.failOpen = fail;
        return envelope(project(found));
      }
      // A project's domains set as Cloudflare's raw replies are listed as they are; any other goes through domainsAnswer.
      if (rest === '/domains' && req.method === 'GET' && cf.pagesDomains.has(found.name)) return envelope(cf.pagesDomains.get(found.name));
      if (rest === '/domains' || rest.startsWith('/domains/')) {
        if (cf.readOnly.has(m[1]) && req.method !== 'GET') return denied();
        return domainsAnswer(req, m[1], found.name, rest.slice('/domains'.length), query);
      }
      if (cf.readOnly.has(m[1]) && (rest === '/upload-token' || req.method === 'POST')) return denied();
      if (rest === '/upload-token') {
        const jwt = uploadToken(cf.jwts.length + 1, Math.floor(now() / 1000) + cf.jwtLife);
        cf.jwts.push(jwt);
        return envelope({ jwt });
      }
      if (rest === '/deployments' && req.method === 'POST') {
        if (!req.form) return refusal(400, 8000000, 'Expected a multipart form.');
        // As sent over the wire: serialized as multipart and read back.
        const form = await new Request('https://api.cloudflare.com/', { method: 'POST', body: req.form }).formData();
        const parts: Record<string, string> = {};
        const fields: string[] = [];
        for (const [k, v] of form.entries()) {
          fields.push(k);
          if (typeof v !== 'string') parts[k] = await v.text();
        }
        const manifest = JSON.parse(String(form.get('manifest'))) as Record<string, string>;
        if (Object.values(manifest).some((k) => !cf.assets.has(k)))
          return refusal(400, 8000096, 'The manifest names files that were never uploaded.');
        // A `_worker.js` goes up as wrangler sends one: a Worker upload of its own in `_worker.bundle`, read as Pages reads it.
        if (fields.includes('_worker.js')) return refusal(400, 8000000, 'Unexpected field _worker.js.');
        let worker: { metadata: Record<string, unknown>; modules: Record<string, { type: string; text: string }> } | undefined;
        if (parts['_worker.bundle'] !== undefined) {
          const boundary = parts['_worker.bundle'].match(/^--(\S+)\r?\n/)?.[1];
          const bundle = boundary
            ? await new Response(parts['_worker.bundle'], { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } })
                .formData()
                .catch(() => null)
            : null;
          const metadata = bundle ? (JSON.parse(String(bundle.get('metadata') ?? 'null')) as Record<string, unknown> | null) : null;
          const modules: Record<string, { type: string; text: string }> = {};
          for (const [k, v] of bundle?.entries() ?? [])
            if (k !== 'metadata' && typeof v !== 'string') modules[k] = { type: v.type, text: await v.text() };
          const main = typeof metadata?.main_module === 'string' ? modules[metadata.main_module] : undefined;
          if (!metadata || !main || main.type !== 'application/javascript+module')
            return refusal(400, 8000000, 'The Worker bundle could not be read.');
          worker = { metadata, modules };
        }
        const id = `0b5c9e2a-1f3d-4e6a-8b7c-${String(++pagesMade).padStart(12, '0')}`;
        const branch = form.get('branch');
        cf.deployments.push({
          id,
          project: found.name,
          manifest,
          parts,
          fields,
          ...(typeof branch === 'string' ? { branch } : {}),
          ...(worker ? { worker } : {})
        });
        polled.set(id, 0);
        return envelope(deployment(id, 0));
      }
      const dm = rest.match(/^\/deployments\/([^/]+)$/);
      // A deployment removed (#3882): never the one the live site serves, which Cloudflare refuses.
      if (dm && req.method === 'DELETE' && polled.has(dm[1])) {
        const canonical = project(found).canonical_deployment;
        if (canonical && canonical.id === dm[1]) return refusal(400, 8000034, 'You cannot delete the latest production deployment.');
        cf.deployments.splice(
          cf.deployments.findIndex((d) => d.id === dm[1]),
          1
        );
        polled.delete(dm[1]);
        return envelope(null);
      }
      if (dm && polled.has(dm[1])) {
        const n = polled.get(dm[1])! + 1;
        polled.set(dm[1], n);
        return envelope(deployment(dm[1], n));
      }
    }
    return refusal(404, 7003, `No route for ${req.method} ${path}`);
  }

  cf.answer = answer;
  return cf;
}
