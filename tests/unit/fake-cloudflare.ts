/**
 * A fake Cloudflare API for the Cloudflare Pages adapter (src/main/hosting/cloudflare.ts), handed to it as its fetch:
 * accounts, their Pages projects, the assets it keeps by key, and the deployments made, answered as Cloudflare's v4
 * API answers them (an unknown token is a 403 with code 9109; a token without the permission, a 403 with code 10000;
 * accounts are paged by count, projects by pages). Every request is kept, with the bearer it carried. A test changes
 * one answer with `hook`, which sees each request first and answers it by returning a Response (or throwing, as a
 * dropped connection does). As a real fetch does, a request still waiting when its signal is aborted is rejected.
 */
import { CLOUDFLARE_API } from '../../src/main/hosting/cloudflare';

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

export interface FakeProject {
  name: string;
  subdomain: string;
}

export const envelope = (result: unknown, info?: Record<string, number>, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ success: status < 400, errors: [], messages: [], result, ...(info ? { result_info: info } : {}) }), { status, headers: { 'content-type': 'application/json', ...headers } });

export const refusal = (status: number, code: number, message: string, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ success: false, errors: [{ code, message }], messages: [], result: null }), { status, headers: { 'content-type': 'application/json', ...headers } });

/** An upload token as Cloudflare makes one: a JWT whose payload says when it expires (seconds since 1970). */
export const uploadToken = (n: number, exp: number) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ exp, n, max_file_count_allowed: 20000 })).toString('base64url')}.c2lnbmF0dXJlLW9mLXRoZS11cGxvYWQtdG9rZW4${n}`;

const aborted = () => new DOMException('This operation was aborted', 'AbortError');

export function fakeCloudflare(opts: { token: string; now?: () => number }) {
  const now = opts.now ?? (() => Date.now());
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
    deployments: [] as { id: string; project: string; manifest: Record<string, string>; parts: Record<string, string>; fields: string[] }[],
    /** The stages each deployment is said to be at, the first as it is made and one more each time it is asked after. */
    stages: [{ name: 'deploy', status: 'success' }] as { name: string; status: string }[],
    environment: 'production',
    skipped: false,
    /** The upload tokens given, and how long each is good for (seconds). */
    jwts: [] as string[],
    jwtLife: 300,
    requests: [] as FakeRequest[],
    hook: null as null | ((req: FakeRequest) => Response | undefined | Promise<Response | undefined>),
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
    const answering = (async () => (await cf.hook?.(req)) ?? answer(req))();
    if (!signal) return answering;
    // A request waiting on an answer is cut off when it is called off, as a real fetch's is.
    return new Promise<Response>((resolve, reject) => {
      const stop = () => reject(aborted());
      signal.addEventListener('abort', stop, { once: true });
      answering.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    });
  }) as typeof fetch;

  /** A page of `items`, said as accounts say it (by count) or as projects do (with the number of pages). */
  const page = <T>(items: T[], query: URLSearchParams, withPages: boolean) => {
    const per = Math.min(Number(query.get('per_page') ?? 20), cf.pageCap);
    const p = Number(query.get('page') ?? 1);
    const got = items.slice((p - 1) * per, p * per);
    return envelope(got, { page: p, per_page: per, count: got.length, total_count: items.length, ...(withPages ? { total_pages: Math.max(1, Math.ceil(items.length / per)) } : {}) });
  };
  const project = (p: FakeProject) => ({ id: `id-${p.name}`, name: p.name, subdomain: p.subdomain, domains: [p.subdomain, `www.${p.name}.example`], production_branch: 'main', source: null, created_on: '2026-11-01T00:00:00Z' });
  const polled = new Map<string, number>();
  const deployment = (id: string, stage: number) => ({
    id,
    url: `https://${id.slice(0, 8)}.preview.pages.dev`,
    environment: cf.environment,
    is_skipped: cf.skipped,
    latest_stage: cf.stages[Math.min(stage, cf.stages.length - 1)],
    aliases: null
  });
  const denied = () => refusal(403, 10000, 'Authentication error');

  async function answer(req: FakeRequest): Promise<Response> {
    const [path, q = ''] = req.path.split('?');
    const query = new URLSearchParams(q);
    if (path.startsWith('/pages/assets/')) {
      if (req.method !== 'POST' || req.contentType !== 'application/json') return refusal(400, 8000000, 'Expected a JSON POST.');
      const jwt = cf.jwts.find((j) => j === req.auth);
      if (!jwt) return refusal(401, 8000013, 'Authorization failed: the upload token is not valid.');
      const exp = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).exp as number;
      if (exp * 1000 <= now()) return refusal(401, 8000013, 'Authorization failed: the upload token expired.');
      if (path === '/pages/assets/check-missing') return envelope((req.json as { hashes: string[] }).hashes.filter((h) => !cf.assets.has(h)));
      if (path === '/pages/assets/upload') {
        const batch = req.json as { key: string; value: string; metadata: { contentType: string }; base64: boolean }[];
        if (!Array.isArray(batch) || batch.some((a) => a.base64 !== true || !/^[0-9a-f]{32}$/.test(a.key) || typeof a.metadata?.contentType !== 'string')) return refusal(400, 8000000, 'Invalid upload payload.');
        for (const a of batch) cf.assets.set(a.key, { bytes: Buffer.from(a.value, 'base64'), contentType: a.metadata.contentType });
        return envelope(null);
      }
      if (path === '/pages/assets/upsert-hashes') return envelope(true);
    }
    if (req.auth !== cf.token) return refusal(403, 9109, 'Invalid access token');

    let m: RegExpMatchArray | null;
    if (path === '/accounts' && req.method === 'GET') return page(cf.accounts, query, false);
    if ((m = path.match(/^\/accounts\/([^/]+)\/pages\/projects$/))) {
      const account = cf.accounts.find((a) => a.id === m![1]);
      if (!account) return refusal(404, 7003, 'Could not route to /accounts, perhaps your object identifier is invalid?');
      if (cf.denied.has(account.id)) return denied();
      const list = cf.projects.get(account.id) ?? [];
      if (req.method === 'GET') return page(list.map(project), query, true);
      if (cf.readOnly.has(account.id)) return denied();
      const name = (req.json as { name: string }).name;
      if (list.some((p) => p.name === name)) return refusal(409, 8000002, 'A project with this name already exists. Choose a different project name.');
      const made = { name, subdomain: `${name}-7qx.pages.dev` };
      cf.projects.set(account.id, [...list, made]);
      return envelope(project(made));
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/pages\/projects\/([^/]+)(\/.*)?$/))) {
      if (cf.denied.has(m[1])) return denied();
      const found = (cf.projects.get(m[1]) ?? []).find((p) => p.name === m![2]);
      if (!found) return refusal(404, 8000007, 'Project not found. The specified project name does not match any of your existing projects.');
      const rest = m[3] ?? '';
      if (!rest && req.method === 'GET') return envelope(project(found));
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
        if (Object.values(manifest).some((k) => !cf.assets.has(k))) return refusal(400, 8000096, 'The manifest names files that were never uploaded.');
        const id = `0b5c9e2a-1f3d-4e6a-8b7c-${String(cf.deployments.length + 1).padStart(12, '0')}`;
        cf.deployments.push({ id, project: found.name, manifest, parts, fields });
        polled.set(id, 0);
        return envelope(deployment(id, 0));
      }
      const dm = rest.match(/^\/deployments\/([^/]+)$/);
      if (dm && polled.has(dm[1])) {
        const n = polled.get(dm[1])! + 1;
        polled.set(dm[1], n);
        return envelope(deployment(dm[1], n));
      }
    }
    return refusal(404, 7003, `No route for ${req.method} ${path}`);
  }

  return cf;
}
