/**
 * What a browser sign-in can do about a domain's record (#4006), as the editor is sent it (shown-domain.ts): an offer to
 * allow DNS Write only with a whole permission need, and adding the record only beside the Cloudflare zone it goes in.
 */
import { describe, expect, it } from 'vitest';
import { shownDomain } from '../../src/main/hosting/shown-domain';

const record = { type: 'CNAME', name: 'www.example.com', value: 'bookshop-4xk.pages.dev' };
const base = { name: 'www.example.com', status: 'waiting-dns', records: [record], needsManagedDns: false };
const need = { feature: 'pages-dns', permissions: ['DNS Write'], connectionId: 'hc_0123456789abcdef01234567' };

describe('a domain’s DNS action as the editor is sent it (#4006)', () => {
  it('carries an offer to allow DNS Write with its whole need, and nothing else of it', () => {
    expect(shownDomain({ ...base, dnsAction: { kind: 'allow', permission: { ...need, extra: 'x' }, more: 1 } }, [])).toEqual({
      ...base,
      dnsAction: { kind: 'allow', permission: need }
    });
  });

  it('drops an offer whose need is not whole, or names no connection', () => {
    for (const permission of [
      { ...need, feature: 'zones' },
      { ...need, feature: 'pages' },
      { ...need, connectionId: 'hc_1' },
      { ...need, permissions: [] },
      { ...need, permissions: ['DNS\nWrite'] },
      null
    ])
      expect(shownDomain({ ...base, dnsAction: { kind: 'allow', permission } }, [])).not.toHaveProperty('dnsAction');
    // Never with a saved secret in what the button would say.
    expect(
      shownDomain({ ...base, dnsAction: { kind: 'allow', permission: { ...need, permissions: ['cfut_secret_value_0123456789'] } } }, [
        'cfut_secret_value_0123456789'
      ])
    ).not.toHaveProperty('dnsAction');
  });

  it('carries adding the record only beside the Cloudflare zone it goes in, and only while the domain waits for it', () => {
    const at = { zone: 'example.com', account: 'Bookshop Ltd' };
    expect(shownDomain({ ...base, cloudflareDns: at, dnsAction: { kind: 'add' } }, [])).toEqual({
      ...base,
      cloudflareDns: at,
      dnsAction: { kind: 'add' }
    });
    expect(shownDomain({ ...base, dnsAction: { kind: 'add' } }, [])).not.toHaveProperty('dnsAction');
    expect(
      shownDomain({ ...base, status: 'verifying', records: [], dnsAction: { kind: 'allow', permission: need } }, [])
    ).not.toHaveProperty('dnsAction');
    expect(shownDomain({ ...base, dnsAction: { kind: 'remove' } }, [])).not.toHaveProperty('dnsAction');
    // Only for a domain waiting for its own CNAME, and a zone that holds it.
    const txt = { ...base, records: [{ type: 'TXT', name: '_cf-custom-hostname.www.example.com', value: 'abc' }] };
    expect(shownDomain({ ...txt, cloudflareDns: at, dnsAction: { kind: 'add' } }, [])).not.toHaveProperty('dnsAction');
    expect(shownDomain({ ...txt, dnsAction: { kind: 'allow', permission: need } }, [])).not.toHaveProperty('dnsAction');
    expect(
      shownDomain({ ...base, cloudflareDns: { zone: 'other.example', account: 'X' }, dnsAction: { kind: 'add' } }, [])
    ).not.toHaveProperty('dnsAction');
    expect(shownDomain({ ...base, status: 'verifying', cloudflareDns: at, dnsAction: { kind: 'add' } }, [])).not.toHaveProperty(
      'dnsAction'
    );
  });
});
