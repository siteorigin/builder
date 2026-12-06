/**
 * The author's own domains on a Vercel project (#3884), against a fake Vercel API with no network: listing, adding (with
 * the ownership record Vercel may ask for), checking a name's DNS, removing, and what each refusal says.
 */
import { describe, expect, it } from 'vitest';
import { createVercelAdapter, VERCEL_API } from '../../src/main/hosting/vercel';
import { describeDomain, domainRefusal, projectDomain, routingRecord } from '../../src/main/hosting/vercel-domains';
import type { EnvTarget } from '../../src/main/hosting/provider';

const TOKEN = 'vcp_SecretVercelToken0123456789abcdef';
const TARGET: EnvTarget = { kind: 'site', accountId: 'team_books', siteId: 'prj_books' };

type Reply = { status: number; json?: unknown } | 'lost';

interface FakeDomain {
  name: string;
  apexName: string;
  verified: boolean;
  verification?: unknown[];
  redirect?: string | null;
  misconfigured: boolean;
}

function fake(initial: FakeDomain[] = []) {
  const domains = new Map(initial.map((d) => [d.name, d]));
  const requests: { method: string; path: string; query: string; json: unknown }[] = [];
  const net = {
    domains,
    requests,
    /** Answers a request in place of the fake: set by a test. */
    intercept: null as null | ((method: string, path: string) => Reply | undefined),
    /** Names Vercel verifies on the next verify call. */
    verifiesOnAsk: new Set<string>(),
    /** What `add` does with a new name: unverified (with a TXT record asked) or verified. */
    addAs: { verified: true } as { verified: boolean },
    fetch: async (url: string, init: RequestInit): Promise<Response> => {
      const u = new URL(url);
      const method = init.method ?? 'GET';
      const path = u.pathname;
      expect(url.startsWith(VERCEL_API)).toBe(true);
      expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
      const json = typeof init.body === 'string' ? JSON.parse(init.body) : null;
      requests.push({ method, path, query: u.search, json });
      const reply = (r: Reply | undefined): Response | null => {
        if (!r) return null;
        if (r === 'lost') throw new TypeError('lost');
        return new Response(JSON.stringify(r.json ?? {}), { status: r.status });
      };
      const intercepted = reply(net.intercept?.(method, path));
      if (intercepted) return intercepted;
      const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      const refuse = (status: number, code: string) =>
        new Response(JSON.stringify({ error: { code, message: `${code} for ${TOKEN}` } }), { status });
      const view = (d: FakeDomain) => ({
        name: d.name,
        apexName: d.apexName,
        projectId: 'prj_books',
        verified: d.verified,
        ...(d.verification ? { verification: d.verification } : {}),
        redirect: d.redirect ?? null
      });
      if (path === '/v2/user') return ok({ user: { id: 'user_sam', defaultTeamId: 'team_sam' } });
      if (method === 'GET' && path === '/v9/projects/prj_books/domains')
        return ok({ domains: [...domains.values()].map(view), pagination: { next: null } });
      if (method === 'POST' && path === '/v10/projects/prj_books/domains') {
        const name = (json as { name: string }).name;
        if (name === 'taken.example') return refuse(409, 'domain_already_in_use');
        if (name === 'bad-name.example') return refuse(400, 'invalid_domain');
        if (domains.has(name)) return refuse(409, 'existing_project_domain');
        const d: FakeDomain = {
          name,
          apexName: name.split('.').slice(-2).join('.'),
          verified: net.addAs.verified,
          misconfigured: true,
          ...(net.addAs.verified
            ? {}
            : {
                verification: [
                  {
                    type: 'TXT',
                    domain: `_vercel.${name.split('.').slice(-2).join('.')}`,
                    value: 'vc-domain-verify=abc123',
                    reason: 'pending_domain_verification'
                  }
                ]
              })
        };
        domains.set(name, d);
        return ok(view(d));
      }
      const m = /^\/v9\/projects\/prj_books\/domains\/([^/]+)(\/verify)?$/.exec(path);
      if (m) {
        const d = domains.get(decodeURIComponent(m[1]!));
        if (!d) return refuse(404, 'not_found');
        if (method === 'GET') return ok(view(d));
        if (method === 'DELETE') {
          domains.delete(d.name);
          return ok({});
        }
        if (method === 'POST' && m[2]) {
          if (net.verifiesOnAsk.has(d.name)) {
            d.verified = true;
            delete d.verification;
          }
          return ok(view(d));
        }
      }
      const c = /^\/v6\/domains\/([^/]+)\/config$/.exec(path);
      if (c) {
        const d = domains.get(decodeURIComponent(c[1]!));
        return ok({
          misconfigured: d?.misconfigured ?? true,
          recommendedIPv4: [{ rank: 1, value: ['216.198.79.1'] }],
          recommendedCNAME: [{ rank: 1, value: 'abc123.vercel-dns-017.com.' }]
        });
      }
      return refuse(404, 'not_found');
    }
  };
  return net;
}

const adapterFor = (net: ReturnType<typeof fake>, probe: (name: string) => Promise<boolean> = async () => true) =>
  createVercelAdapter({ fetch: net.fetch, sleep: async () => undefined, probe });
const rejection = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e
  );

const live = (name: string, apex = 'example.com'): FakeDomain => ({ name, apexName: apex, verified: true, misconfigured: false });

describe('Vercel domains: the contract', () => {
  it('claims domains for a project', () => {
    expect(createVercelAdapter().capabilities.targets.site?.domains).toBe(true);
  });

  it('lists the author’s own domains with how far each is, leaving out Vercel’s own address', async () => {
    const net = fake([
      live('example.com'),
      { ...live('www.example.com'), misconfigured: true },
      {
        name: 'new.example.org',
        apexName: 'example.org',
        verified: false,
        misconfigured: true,
        verification: [{ type: 'TXT', domain: '_vercel.example.org', value: 'vc-domain-verify=xyz' }]
      },
      live('books.vercel.app', 'vercel.app')
    ]);
    const list = await adapterFor(net).listDomains!(TOKEN, TARGET);
    expect(list.map((d) => [d.name, d.status])).toEqual([
      ['example.com', 'live'],
      ['www.example.com', 'waiting-dns'],
      ['new.example.org', 'waiting-dns']
    ]);
    // A subdomain is told to CNAME to what Vercel recommends; the ownership record comes first for an unverified name.
    expect(list[1]!.records).toEqual([{ type: 'CNAME', name: 'www.example.com', value: 'abc123.vercel-dns-017.com' }]);
    expect(list[2]!.records[0]).toEqual({ type: 'TXT', name: '_vercel.example.org', value: 'vc-domain-verify=xyz' });
    expect(list[2]!.records[1]).toMatchObject({ type: 'CNAME', name: 'new.example.org', value: 'abc123.vercel-dns-017.com' });
  });

  it('lists a redirect domain too, so it can be inspected and removed', async () => {
    const net = fake([{ ...live('www.example.com'), redirect: 'example.com' }]);
    const adapter = adapterFor(net);
    expect((await adapter.listDomains!(TOKEN, TARGET)).map((d) => d.name)).toEqual(['www.example.com']);
    await adapter.removeDomain!(TOKEN, TARGET, 'www.example.com');
    expect(net.domains.size).toBe(0);
  });

  it('never reports a redirect or branch domain as live, so it is not offered as the site’s address', async () => {
    const net = fake([{ ...live('www.example.com'), redirect: 'example.com' }, live('example.com')]);
    const list = await adapterFor(net).listDomains!(TOKEN, TARGET);
    expect(list.map((d) => [d.name, d.status])).toEqual([
      ['www.example.com', 'verifying'],
      ['example.com', 'live']
    ]);
  });

  it('reports an added domain as added when its DNS cannot be read, even when the read is refused', async () => {
    const net = fake();
    net.intercept = (_m, path) => (path.startsWith('/v6/domains/') ? { status: 403, json: {} } : undefined);
    expect(await adapterFor(net).addDomain!(TOKEN, TARGET, 'example.com')).toMatchObject({ name: 'example.com', status: 'verifying' });
    expect(net.domains.has('example.com')).toBe(true);
  });

  it('does not take a refused removal for a done one when the project has moved out of reach', async () => {
    const net = fake([live('example.com')]);
    net.intercept = (m, path) =>
      m === 'DELETE'
        ? { status: 409, json: { error: { code: 'project_transfer_in_progress' } } }
        : path.endsWith('/domains/example.com')
          ? { status: 404, json: {} }
          : undefined;
    expect(await rejection(adapterFor(net).removeDomain!(TOKEN, TARGET, 'example.com'))).toMatchObject({ code: 'failed' });
  });

  it('puts every request in the target’s team scope', async () => {
    const net = fake([live('example.com')]);
    const adapter = adapterFor(net);
    await adapter.listDomains!(TOKEN, TARGET);
    await adapter.addDomain!(TOKEN, TARGET, 'www.example.com');
    await adapter.getDomain!(TOKEN, TARGET, 'www.example.com');
    net.domains.set('x.example.com', { name: 'x.example.com', apexName: 'example.com', verified: false, misconfigured: true });
    await adapter.getDomain!(TOKEN, TARGET, 'x.example.com');
    expect(net.requests.some((r) => r.path.endsWith('/verify'))).toBe(true);
    await adapter.removeDomain!(TOKEN, TARGET, 'www.example.com');
    const domain = net.requests.filter((r) => r.path !== '/v2/user');
    expect(domain.length).toBeGreaterThan(5);
    for (const r of domain) expect(r.query, `${r.method} ${r.path}`).toMatch(/^\?(.*&)?teamId=team_books(&.*)?$/);
  });

  it('says issuing-certificate while a verified, pointed name does not answer over HTTPS, and verifying when that cannot be asked', async () => {
    const net = fake([live('example.com')]);
    expect((await adapterFor(net, async () => false).getDomain!(TOKEN, TARGET, 'example.com')).status).toBe('issuing-certificate');
    const broken = async () => {
      throw new Error('no answer');
    };
    expect(await adapterFor(net, broken).getDomain!(TOKEN, TARGET, 'example.com')).toMatchObject({ status: 'verifying', records: [] });
  });

  it('adds a name Vercel takes at once, reporting the DNS records it needs', async () => {
    const net = fake();
    const added = await adapterFor(net).addDomain!(TOKEN, TARGET, 'example.com');
    expect(added).toEqual({
      name: 'example.com',
      status: 'waiting-dns',
      records: [{ type: 'A', name: 'example.com', value: '216.198.79.1' }],
      needsManagedDns: false
    });
    expect(net.requests.find((r) => r.method === 'POST')!.json).toEqual({ name: 'example.com' });
  });

  it('adds a name Vercel wants an ownership record for, listing it first, and verifies it when asked again', async () => {
    const net = fake();
    net.addAs.verified = false;
    const adapter = adapterFor(net);
    const added = await adapter.addDomain!(TOKEN, TARGET, 'shop.example.com');
    expect(added.status).toBe('waiting-dns');
    expect(added.records[0]).toEqual({ type: 'TXT', name: '_vercel.example.com', value: 'vc-domain-verify=abc123' });
    // Still not verified: the check asks Vercel to look again, and the records stay.
    expect((await adapter.getDomain!(TOKEN, TARGET, 'shop.example.com')).records).toHaveLength(2);
    expect(net.requests.some((r) => r.method === 'POST' && r.path.endsWith('/shop.example.com/verify'))).toBe(true);
    // Verified now, and its DNS is not pointed yet: only the routing record is left.
    net.verifiesOnAsk.add('shop.example.com');
    expect((await adapter.getDomain!(TOKEN, TARGET, 'shop.example.com')).records).toEqual([
      { type: 'CNAME', name: 'shop.example.com', value: 'abc123.vercel-dns-017.com' }
    ]);
    // Pointed at Vercel and answering: live.
    net.domains.get('shop.example.com')!.misconfigured = false;
    expect(await adapter.getDomain!(TOKEN, TARGET, 'shop.example.com')).toMatchObject({ status: 'live', records: [] });
  });

  it('adds a name the project has already as it is', async () => {
    const net = fake([live('example.com')]);
    expect((await adapterFor(net).addDomain!(TOKEN, TARGET, 'example.com')).status).toBe('live');
  });

  it('removes a domain, and a domain the project does not have is removed already', async () => {
    const net = fake([live('example.com')]);
    const adapter = adapterFor(net);
    await adapter.removeDomain!(TOKEN, TARGET, 'example.com');
    expect(net.domains.size).toBe(0);
    await expect(adapter.removeDomain!(TOKEN, TARGET, 'example.com')).resolves.toBeUndefined();
    expect(await rejection(adapter.getDomain!(TOKEN, TARGET, 'example.com'))).toMatchObject({ code: 'not-found' });
  });
});

describe('Vercel domains: refusals and unknown outcomes', () => {
  it('refuses names that are not the author’s own before asking Vercel', async () => {
    const net = fake();
    const adapter = adapterFor(net);
    for (const name of ['not a domain', 'books.vercel.app', 'co.uk'])
      expect(await rejection(adapter.addDomain!(TOKEN, TARGET, name))).toMatchObject({ code: 'invalid' });
    expect(net.requests).toEqual([]);
  });

  it('refuses a target that is not a project', async () => {
    const net = fake();
    expect(await rejection(adapterFor(net).listDomains!(TOKEN, { kind: 'pages', accountId: 'a', siteId: 's' } as EnvTarget))).toMatchObject(
      { code: 'unsupported-target' }
    );
  });

  it('maps Vercel’s refusals, never repeating the token', async () => {
    const net = fake();
    const adapter = adapterFor(net);
    expect(await rejection(adapter.addDomain!(TOKEN, TARGET, 'taken.example'))).toMatchObject({ code: 'domain-in-use' });
    const bad = (await rejection(adapter.addDomain!(TOKEN, TARGET, 'bad-name.example'))) as Error;
    expect(bad).toMatchObject({ code: 'invalid' });
    expect(bad.message).not.toContain(TOKEN);
    for (const [status, code] of [
      [401, 'auth-rejected'],
      [403, 'auth-rejected'],
      [404, 'not-found'],
      [429, 'failed'],
      [402, 'failed']
    ] as const) {
      net.intercept = (_m, path) =>
        path === '/v9/projects/prj_books/domains' ? { status, json: { error: { code: 'x', message: `leaked ${TOKEN}` } } } : undefined;
      const e = (await rejection(adapter.listDomains!(TOKEN, TARGET))) as Error;
      expect(e).toMatchObject({ code });
      expect(e.message).not.toContain(TOKEN.slice(0, 12));
    }
  });

  it('is unknown when the answer to an add is lost and the project does not have the name, and added when it does', async () => {
    const net = fake();
    net.intercept = (m, path) => (m === 'POST' && path === '/v10/projects/prj_books/domains' ? 'lost' : undefined);
    expect(await rejection(adapterFor(net).addDomain!(TOKEN, TARGET, 'example.com'))).toMatchObject({ code: 'outcome-unknown' });
    // Lost after Vercel took it: read back, and reported as added.
    net.intercept = (m, path) => {
      if (m === 'POST' && path === '/v10/projects/prj_books/domains') {
        net.domains.set('example.com', live('example.com'));
        return 'lost';
      }
      return undefined;
    };
    expect((await adapterFor(net).addDomain!(TOKEN, TARGET, 'example.com')).name).toBe('example.com');
  });

  it('is unknown when a removal is lost and the domain is still there', async () => {
    const net = fake([live('example.com')]);
    net.intercept = (m) => (m === 'DELETE' ? 'lost' : undefined);
    expect(await rejection(adapterFor(net).removeDomain!(TOKEN, TARGET, 'example.com'))).toMatchObject({ code: 'outcome-unknown' });
    // Lost after it was removed: done.
    net.intercept = (m) => {
      if (m === 'DELETE') {
        net.domains.clear();
        return 'lost';
      }
      return undefined;
    };
    await expect(adapterFor(net).removeDomain!(TOKEN, TARGET, 'example.com')).resolves.toBeUndefined();
  });

  it('reads a domain this project has already when Vercel says it is in use', async () => {
    const net = fake([live('example.com')]);
    net.intercept = (m, path) =>
      m === 'POST' && path === '/v10/projects/prj_books/domains'
        ? { status: 409, json: { error: { code: 'domain_already_in_use' } } }
        : undefined;
    expect((await adapterFor(net).addDomain!(TOKEN, TARGET, 'example.com')).status).toBe('live');
  });

  it('lists a domain whose DNS cannot be read as far as is known, without hiding the others', async () => {
    const net = fake([live('example.com'), live('www.example.com')]);
    net.intercept = (_m, path) => (path === '/v6/domains/www.example.com/config' ? { status: 500, json: {} } : undefined);
    const list = await adapterFor(net).listDomains!(TOKEN, TARGET);
    expect(list.map((d) => [d.name, d.status])).toEqual([
      ['example.com', 'live'],
      ['www.example.com', 'verifying']
    ]);
  });

  it('is removed when a retry of the removal is refused after an earlier try took effect', async () => {
    const net = fake([live('example.com')]);
    net.intercept = (m) => {
      if (m === 'DELETE') {
        net.domains.clear();
        return { status: 429, json: {} };
      }
      return undefined;
    };
    await expect(adapterFor(net).removeDomain!(TOKEN, TARGET, 'example.com')).resolves.toBeUndefined();
  });

  it('says not-found when a domain goes while it is verified', async () => {
    const net = fake([{ name: 'a.example.com', apexName: 'example.com', verified: false, misconfigured: true }]);
    net.intercept = (_m, path) =>
      path.endsWith('/verify') ? { status: 400, json: { error: { code: 'domain_does_not_exist' } } } : undefined;
    expect(await rejection(adapterFor(net).getDomain!(TOKEN, TARGET, 'a.example.com'))).toMatchObject({ code: 'not-found' });
  });

  it('a verify call Vercel refuses leaves the domain as it was', async () => {
    const net = fake([
      {
        name: 'a.example.com',
        apexName: 'example.com',
        verified: false,
        misconfigured: true,
        verification: [{ type: 'TXT', domain: '_vercel.example.com', value: 'v' }]
      }
    ]);
    net.intercept = (_m, path) =>
      path.endsWith('/verify') ? { status: 400, json: { error: { code: 'verification_failed' } } } : undefined;
    expect(await adapterFor(net).getDomain!(TOKEN, TARGET, 'a.example.com')).toMatchObject({ status: 'waiting-dns' });
  });
});

describe('Vercel domains: reading', () => {
  it('reads a project domain only when it is one of the author’s', () => {
    expect(projectDomain({ name: 'Example.com', verified: true })?.name).toBe('example.com');
    expect(projectDomain({ name: 'books.vercel.app', verified: true })).toBeNull();
    expect(projectDomain({ name: '*.example.com', verified: true })).toBeNull();
    expect(projectDomain({ name: 'a.example.com', verified: true, apexName: 'example.com' })).toEqual({
      name: 'a.example.com',
      apex: 'example.com',
      verified: true,
      production: true,
      challenges: []
    });
  });

  it('falls back to Vercel’s documented records when its config says none', () => {
    expect(routingRecord('example.com', true, {})).toEqual({ type: 'A', name: 'example.com', value: '76.76.21.21' });
    expect(routingRecord('www.example.com', false, null)).toEqual({
      type: 'CNAME',
      name: 'www.example.com',
      value: 'cname.vercel-dns.com'
    });
    // The lowest rank is the one recommended.
    expect(
      routingRecord('example.com', true, {
        recommendedIPv4: [
          { rank: 2, value: ['1.1.1.1'] },
          { rank: 1, value: ['2.2.2.2'] }
        ]
      }).value
    ).toBe('2.2.2.2');
  });

  it('does not call a name live while its DNS is unread', () => {
    const d = projectDomain({ name: 'example.com', verified: true })!;
    expect(describeDomain(d, true, null, true).status).toBe('waiting-dns');
  });

  it('classifies refusals', () => {
    expect(domainRefusal(409, 'domain_already_in_use')).toBe('in-use');
    expect(domainRefusal(409, 'existing_project_domain')).toBe('exists');
    expect(domainRefusal(400, 'invalid_domain')).toBe('invalid');
    expect(domainRefusal(500, null)).toBe('other');
  });
});
