/**
 * The addresses the AI assistant may open on the author's behalf (#3273): public http and https pages only, never
 * this computer or a private network however the address is written.
 */
import { describe, expect, it } from 'vitest';
import { checkRemoteUrl, hostRefusal, ipVersion, isPublicAddress } from '@shared/remote-url';

describe('checkRemoteUrl', () => {
  it('takes a public http or https page, without its # part', () => {
    expect(checkRemoteUrl(' https://example.com/about?x=1#team ')).toEqual({
      ok: true,
      url: 'https://example.com/about?x=1',
      host: 'example.com'
    });
    expect(checkRemoteUrl('http://studio.example.org:8080/')).toEqual({
      ok: true,
      url: 'http://studio.example.org:8080/',
      host: 'studio.example.org'
    });
    expect(checkRemoteUrl('https://93.184.216.34/')).toMatchObject({ ok: true, host: '93.184.216.34' });
    expect(checkRemoteUrl('https://[2606:2800:220:1:248:1893:25c8:1946]/')).toMatchObject({ ok: true });
  });

  it('refuses every scheme but http and https', () => {
    for (const url of [
      'file:///etc/passwd',
      'ftp://example.com/',
      'javascript:alert(1)',
      'data:text/html,hi',
      'chrome://settings',
      'ws://example.com/',
      'about:blank'
    ]) {
      const check = checkRemoteUrl(url);
      expect(check.ok, url).toBe(false);
    }
    expect(checkRemoteUrl('file:///etc/passwd')).toMatchObject({ ok: false, message: expect.stringContaining('file:') });
  });

  it('refuses text that is no full address, credentials, bad ports and control characters', () => {
    expect(checkRemoteUrl('')).toMatchObject({ ok: false });
    expect(checkRemoteUrl('example.com')).toMatchObject({ ok: false, message: expect.stringContaining('https://') });
    expect(checkRemoteUrl('https://user:pw@example.com/')).toMatchObject({ ok: false, message: expect.stringContaining('user name') });
    expect(checkRemoteUrl('https://example.com:22/')).toMatchObject({ ok: false, message: expect.stringContaining('port 22') });
    expect(checkRemoteUrl('https://exa mple.com/')).toMatchObject({ ok: false });
    // Characters an address parser would quietly drop are refused, not read past.
    expect(checkRemoteUrl('https://example.com/a\tb')).toMatchObject({ ok: false });
    expect(checkRemoteUrl('https://exam\nple.com/')).toMatchObject({ ok: false });
    expect(checkRemoteUrl(`https://example.com/${'a'.repeat(3000)}`)).toMatchObject({ ok: false });
  });

  it('refuses this computer and the local network however the host is written', () => {
    const local = [
      'http://localhost/',
      'http://LOCALHOST.:3000/',
      'http://app.localhost/',
      'http://127.0.0.1/',
      'http://127.1/',
      'http://2130706433/',
      'http://0x7f.0.0.1/',
      'http://0177.0.0.1/',
      'http://0/',
      'http://0.0.0.0/',
      'http://10.0.0.5/',
      'http://172.16.4.4/',
      'http://172.31.255.255/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/',
      'http://198.18.0.1/',
      'http://224.0.0.1/',
      'http://255.255.255.255/',
      'http://[::1]/',
      'http://[::]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:a9fe:a9fe]/',
      'http://[::127.0.0.1]/',
      'http://[64:ff9b::7f00:1]/',
      'http://[2002:c0a8:101::1]/',
      'http://[fd00::1]/',
      'http://[fe80::1]/',
      'http://[ff02::1]/',
      'http://[2001:db8::1]/',
      'http://nas/',
      'http://printer.local/',
      'http://wiki.corp/',
      'http://router.home.arpa/',
      'http://metadata.google.internal/'
    ];
    for (const url of local)
      expect(checkRemoteUrl(url), url).toMatchObject({ ok: false, message: expect.stringContaining('private network') });
  });
});

describe('isPublicAddress', () => {
  it('reads IPv4 ranges', () => {
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('172.15.255.255')).toBe(true);
    expect(isPublicAddress('172.32.0.1')).toBe(true);
    expect(isPublicAddress('100.63.255.255')).toBe(true);
    expect(isPublicAddress('100.128.0.0')).toBe(true);
    for (const ip of [
      '0.1.2.3',
      '10.1.1.1',
      '127.0.0.53',
      '169.254.1.1',
      '172.20.0.1',
      '192.0.0.8',
      '192.0.2.1',
      '192.88.99.1',
      '192.168.0.1',
      '198.19.0.1',
      '198.51.100.7',
      '203.0.113.9',
      '239.1.1.1',
      '240.0.0.1'
    ])
      expect(isPublicAddress(ip), ip).toBe(false);
  });

  it('reads IPv6, and IPv4 written inside it', () => {
    expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);
    expect(isPublicAddress('[2a00:1450:4009:81f::200e]')).toBe(true);
    expect(isPublicAddress('::ffff:8.8.8.8')).toBe(true);
    expect(isPublicAddress('64:ff9b::808:808')).toBe(true);
    expect(isPublicAddress('2002:808:808::1')).toBe(true);
    for (const ip of [
      '::',
      '::1',
      '::ffff:10.0.0.1',
      '::ffff:0:192.168.0.1',
      '::10.0.0.1',
      '64:ff9b:1::1',
      '100::1',
      '2001::1',
      '2001:db8:1::1',
      '3fff::1',
      'fc00::1',
      'fdff::1',
      'fe80::1%en0',
      'fec0::1',
      'ff05::2',
      '4000::1',
      '2002:7f00:1::'
    ])
      expect(isPublicAddress(ip), ip).toBe(false);
  });

  it('is false for anything that is no address', () => {
    for (const ip of ['', 'example.com', '1.2.3', '1.2.3.256', '1:2:3', '1::2::3', '12345::1', ':::'])
      expect(isPublicAddress(ip), ip).toBe(false);
  });
});

describe('hostRefusal and ipVersion', () => {
  it('leaves a public name to be resolved', () => {
    expect(hostRefusal('example.com')).toBeNull();
    expect(hostRefusal('www.example.co.uk.')).toBeNull();
    expect(hostRefusal('localhost')).toContain('private network');
  });

  it('tells IPv4 and IPv6 apart', () => {
    expect(ipVersion('1.2.3.4')).toBe(4);
    expect(ipVersion('[::1]')).toBe(6);
    expect(ipVersion('::ffff:1.2.3.4')).toBe(6);
    expect(ipVersion('example.com')).toBeNull();
  });
});
