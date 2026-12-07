import { describe, expect, it } from 'vitest';
import { certificateHostName, untrustedCertificateMessage } from '../../src/main/hosting/web-server-ftps';

const cert = (subjectaltname?: string, CN?: string) => ({ subjectaltname, subject: CN ? { CN } : undefined }) as never;

describe('FTPS certificate messages', () => {
  it('suggests the hosting server hostname when the certificate names another host', () => {
    const m = untrustedCertificateMessage(
      'example.com:21',
      'example.com',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      cert('DNS:*.host.net, DNS:server1.host.net')
    );
    expect(m).toMatch(/not issued for example\.com/);
    expect(m).toMatch(/hosting server's own hostname/);
    expect(m).toMatch(/server1\.host\.net/);
  });
  it('still gives the generic advice when no name is readable', () => {
    const m = untrustedCertificateMessage('example.com:21', 'example.com', 'ERR_TLS_CERT_ALTNAME_INVALID', cert('DNS:*.host.net'));
    expect(m).toMatch(/hosting server's own hostname/);
    expect(m).not.toMatch(/may be the one to try/);
  });
  it('falls back to the common name', () => {
    expect(certificateHostName(cert(undefined, 'server1.host.net'))).toBe('server1.host.net');
  });
  it('never suggests the host that was entered, and reads a common name array only without alternative names', () => {
    expect(certificateHostName(cert('DNS:example.com, DNS:*.example.com'), 'example.com')).toBeUndefined();
    expect(certificateHostName(cert('DNS:a.host.net', 'b.host.net'))).toBe('a.host.net');
    expect(certificateHostName({ subject: { CN: ['x', 'srv.host.net'] } } as never)).toBe('srv.host.net');
  });
  it('keeps other failures worded as before', () => {
    expect(untrustedCertificateMessage('h:21', 'h', 'SELF_SIGNED_CERT_IN_CHAIN', cert())).toBe(
      'The certificate of the server at h:21 does not verify (SELF_SIGNED_CERT_IN_CHAIN).'
    );
  });
});
