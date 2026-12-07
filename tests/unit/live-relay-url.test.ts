import { describe, expect, it } from 'vitest';
import { previewHostLabel } from '@shared/live/crypto';
import { isPreviewTarget } from '@shared/live/preview';
import {
  checkRelayUrl,
  DEFAULT_RELAY_URL,
  formatInviteLink,
  parseInviteLink,
  parsePastedInviteLink,
  RELAY_URL_ENV,
  relaySocketUrl,
  resolveRelayUrl,
  roomPreviewOrigin,
  roomSocketPath,
  HOST_SOCKET_PATH,
  PREVIEW_ADMISSION_PATH
} from '@shared/live/relay-url';

const ROOM = 'abcdefghijkmnpqrstuvwxyz';

describe('relay URL resolution', () => {
  it('reads SITEORIGIN_LIVE_RELAY_URL first, then the setting, then the production relay', () => {
    expect(RELAY_URL_ENV).toBe('SITEORIGIN_LIVE_RELAY_URL');
    expect(resolveRelayUrl({ env: 'http://127.0.0.1:8787', setting: 'https://collaborate.siteorigin.com' })).toEqual({
      ok: true,
      url: 'http://127.0.0.1:8787',
      source: 'env'
    });
    expect(resolveRelayUrl({ setting: 'https://collaborate.siteorigin.com' })).toEqual({
      ok: true,
      url: 'https://collaborate.siteorigin.com',
      source: 'setting'
    });
    expect(resolveRelayUrl({})).toEqual({ ok: true, url: DEFAULT_RELAY_URL, source: 'default' });
    expect(DEFAULT_RELAY_URL).toBe('https://siteorigin.link');
  });

  it('treats a blank value as unset', () => {
    expect(resolveRelayUrl({ env: '  ', setting: '' })).toEqual({ ok: true, url: DEFAULT_RELAY_URL, source: 'default' });
    expect(resolveRelayUrl({ env: null, setting: 'https://live.example.com' })).toMatchObject({ source: 'setting' });
  });

  it('reports an unusable value instead of falling through to another relay', () => {
    expect(resolveRelayUrl({ env: 'ftp://127.0.0.1', setting: 'https://live.example.com' })).toMatchObject({ ok: false, source: 'env' });
    expect(resolveRelayUrl({ setting: 'javascript:alert(1)' })).toMatchObject({ ok: false, source: 'setting' });
  });

  it('trims spaces and trailing slashes', () => {
    expect(checkRelayUrl('  https://siteorigin.link/  ')).toEqual({ ok: true, url: 'https://siteorigin.link' });
    expect(checkRelayUrl('http://127.0.0.1:8787///')).toEqual({ ok: true, url: 'http://127.0.0.1:8787' });
    expect(checkRelayUrl('HTTPS://SiteOrigin.LINK')).toEqual({ ok: true, url: 'https://siteorigin.link' });
  });

  it('accepts custom domains, ports and IPv6 loopback', () => {
    expect(checkRelayUrl('https://collaborate.siteorigin.com')).toEqual({ ok: true, url: 'https://collaborate.siteorigin.com' });
    expect(checkRelayUrl('https://live.example.com:8443')).toEqual({ ok: true, url: 'https://live.example.com:8443' });
    expect(checkRelayUrl('https://live.example.com:443')).toEqual({ ok: true, url: 'https://live.example.com' });
    expect(checkRelayUrl('http://[::1]:8787')).toEqual({ ok: true, url: 'http://[::1]:8787' });
  });

  it('rejects non-HTTP(S) schemes', () => {
    for (const bad of [
      'ws://127.0.0.1:8787',
      'wss://siteorigin.link',
      'file:///tmp/relay',
      'ftp://siteorigin.link',
      'javascript:alert(1)',
      'data:text/plain,hi'
    ])
      expect(checkRelayUrl(bad)).toMatchObject({ ok: false });
  });

  it('rejects addresses that are not a plain relay base', () => {
    for (const bad of [
      '',
      'siteorigin.link',
      'https://user:pw@siteorigin.link',
      'https://siteorigin.link?x=1',
      'https://siteorigin.link/?',
      'https://siteorigin.link#top',
      `https://siteorigin.link/s/${ROOM}`,
      'https://example.com/live',
      'https://example.com/./',
      'https://live.\nsiteorigin.com',
      'https://live.\tsiteorigin.com',
      'https://siteorigin.link/a b',
      'https:\\\\siteorigin.link',
      // Matches the address grammar, but a URL parser would read the backslash as a slash.
      'https://relay.example\\extra',
      'https://live%2esiteorigin.com',
      'https://',
      'https://:8787'
    ])
      expect(checkRelayUrl(bad)).toMatchObject({ ok: false });
    expect(checkRelayUrl(42)).toMatchObject({ ok: false });
  });
});

describe('invite links', () => {
  it('formats /s/<roomId> under the relay', () => {
    expect(formatInviteLink('https://siteorigin.link/', ROOM)).toBe(`https://siteorigin.link/s/${ROOM}`);
    expect(formatInviteLink('http://127.0.0.1:8787', ROOM)).toBe(`http://127.0.0.1:8787/s/${ROOM}`);
    expect(() => formatInviteLink('https://siteorigin.link', 'Bad Room')).toThrow();
    expect(() => formatInviteLink('ws://127.0.0.1', ROOM)).toThrow();
  });

  it('parses what it formats', () => {
    for (const relay of ['https://siteorigin.link', 'http://127.0.0.1:8787', 'https://collaborate.siteorigin.com', 'http://[::1]:8787'])
      expect(parseInviteLink(formatInviteLink(relay, ROOM))).toEqual({ relayUrl: relay, roomId: ROOM });
  });

  it('allows surrounding spaces and one trailing slash, and normalizes the relay', () => {
    expect(parseInviteLink(`  https://siteorigin.link/s/${ROOM}/  `)).toEqual({ relayUrl: 'https://siteorigin.link', roomId: ROOM });
    expect(parseInviteLink(`HTTPS://SITEORIGIN.link:443/s/${ROOM}`)).toEqual({ relayUrl: 'https://siteorigin.link', roomId: ROOM });
  });

  it('rejects anything that is not exactly an invite link', () => {
    for (const bad of [
      ROOM,
      // Taken without its scheme only as pasted into Join live session (parsePastedInviteLink).
      `siteorigin.link/s/${ROOM}`,
      `wss://siteorigin.link/s/${ROOM}`,
      `javascript://siteorigin.link/s/${ROOM}`,
      `https://user@siteorigin.link/s/${ROOM}`,
      `https://siteorigin.link/s/${ROOM}/preview/`,
      `https://siteorigin.link/s/${ROOM}//`,
      `https://siteorigin.link/s/${ROOM.toUpperCase()}`,
      `https://siteorigin.link/s/${ROOM.slice(1)}`,
      `https://siteorigin.link/x/${ROOM}`,
      `https://siteorigin.link/s/other/s/${ROOM}`,
      `https://siteorigin.link/s/${ROOM} extra`,
      `https://siteorigin.link/s/${ROOM}?utm_source=chat`,
      `https://siteorigin.link/s/${ROOM}#x`,
      `https://siteorigin.link/s/${ROOM}?`,
      `https://example.com/live/s/${ROOM}`,
      // Only valid once a URL parser has normalized it.
      `https://siteorigin.link/x/../s/${ROOM}`,
      `https://siteorigin.link/./s/${ROOM}`,
      `https://siteorigin.link\\s\\${ROOM}`,
      `https://siteorigin.link/s/%61${ROOM.slice(1)}`,
      `https://siteorigin.link/%73/${ROOM}`,
      `https://siteorigin.link/S/${ROOM}`,
      ''
    ])
      expect(parseInviteLink(bad)).toBeNull();
    expect(parseInviteLink(undefined)).toBeNull();
  });

  it('reads an invite link pasted without its scheme as the https one (#4209)', () => {
    const relay = { relayUrl: 'https://siteorigin.link', roomId: ROOM };
    expect(parsePastedInviteLink(`siteorigin.link/s/${ROOM}`)).toEqual(relay);
    expect(parsePastedInviteLink(`  SiteOrigin.link/s/${ROOM}/  `)).toEqual(relay);
    // A development relay, which only ever runs on a localhost name, is plain http.
    expect(parsePastedInviteLink(`relay.localhost:8787/s/${ROOM}`)).toEqual({ relayUrl: 'http://relay.localhost:8787', roomId: ROOM });
    expect(parsePastedInviteLink(`RELAY.LocalHost:8787/s/${ROOM}`)).toEqual({ relayUrl: 'http://relay.localhost:8787', roomId: ROOM });
    expect(parsePastedInviteLink(`relay.notlocalhost/s/${ROOM}`)).toEqual({ relayUrl: 'https://relay.notlocalhost', roomId: ROOM });
    expect(parsePastedInviteLink(`notlocalhost.link/s/${ROOM}`)).toEqual({ relayUrl: 'https://notlocalhost.link', roomId: ROOM });
    expect(parsePastedInviteLink(`siteorigin.link:8443/s/${ROOM}`)).toEqual({ relayUrl: 'https://siteorigin.link:8443', roomId: ROOM });
    // A whole link is read as it is, on its own scheme.
    expect(parsePastedInviteLink(`https://siteorigin.link/s/${ROOM}`)).toEqual(relay);
    expect(parsePastedInviteLink(`http://relay.localhost:8787/s/${ROOM}`)).toEqual({
      relayUrl: 'http://relay.localhost:8787',
      roomId: ROOM
    });
  });

  it('gives no other scheme to a link that names one, and still refuses what is not an invite link', () => {
    for (const bad of [
      ROOM,
      `/s/${ROOM}`,
      `//siteorigin.link/s/${ROOM}`,
      `wss://siteorigin.link/s/${ROOM}`,
      `ftp://siteorigin.link/s/${ROOM}`,
      `javascript:siteorigin.link/s/${ROOM}`,
      `javascript:/s/${ROOM}`,
      `data:/s/${ROOM}`,
      `siteorigin.link:/s/${ROOM}`,
      // A relay's previews need a host name with a dot, so a bare name is never one.
      `localhost:8787/s/${ROOM}`,
      `https:siteorigin.link/s/${ROOM}`,
      `user@siteorigin.link/s/${ROOM}`,
      `siteorigin.link/s/${ROOM}?utm_source=chat`,
      `siteorigin.link/s/${ROOM.toUpperCase()}`,
      `siteorigin.link/x/${ROOM}`,
      `siteorigin.link/x/../s/${ROOM}`,
      `siteorigin.link\\s\\${ROOM}`,
      `siteorigin.link/s/${ROOM} extra`,
      `https://siteorigin.link/s/${ROOM}#x`,
      ''
    ])
      expect(parsePastedInviteLink(bad), bad).toBeNull();
    expect(parsePastedInviteLink(undefined)).toBeNull();
  });
});

describe('relay routes', () => {
  it('names the sockets and preview under each room, on ws:// or wss:// to match the relay', () => {
    expect(relaySocketUrl('https://siteorigin.link', HOST_SOCKET_PATH)).toBe('wss://siteorigin.link/ws/host');
    expect(relaySocketUrl('http://127.0.0.1:8787/', roomSocketPath(ROOM))).toBe(`ws://127.0.0.1:8787/s/${ROOM}/ws`);
    expect(() => relaySocketUrl('ftp://x', HOST_SOCKET_PATH)).toThrow();
    // Only the relay's own sockets: never a path glued onto the host name, or a room that is not one.
    for (const bad of [
      'ws/host',
      '',
      '/ws/host/',
      `/s/${ROOM}/ws/x`,
      '/s/BAD/ws',
      `/s/${ROOM}`,
      `/S/${ROOM}/ws`,
      `/s/${ROOM}/WS`,
      '/WS/HOST'
    ])
      expect(() => relaySocketUrl('https://relay.example', bad), bad).toThrow();
  });
});

describe('room preview origins', () => {
  it('gives each room its own origin under the relay’s host, named by a digest of the room ID, never the ID itself', async () => {
    const origin = await roomPreviewOrigin('https://siteorigin.link', ROOM);
    expect(origin).toMatch(/^https:\/\/p-[23456789abcdefghijkmnpqrstuvwxyz]{32}\.siteorigin\.link$/);
    expect(origin).not.toContain(ROOM);
    // The same for every side that works it out, and different for every room.
    expect(await roomPreviewOrigin('https://SiteOrigin.LINK/', ROOM)).toBe(origin);
    expect(await roomPreviewOrigin('https://siteorigin.link', 'bcdefghijkmnpqrstuvwxyz2')).not.toBe(origin);
    expect(await previewHostLabel(ROOM)).toBe(origin.slice('https://'.length, origin.indexOf('.')));
    // A fixed vector: the label names each room's Durable Object, so a change to how it is made moves every room.
    expect(await previewHostLabel(ROOM)).toBe('p-sdg4ge463rrxek2zpgjsdcfk2gg3kebv');
  });

  it('keeps the relay’s scheme and port, and refuses a relay on an IP address, which has no subdomains', async () => {
    expect(await roomPreviewOrigin('http://relay.localhost:8787', ROOM)).toBe(
      `http://${await previewHostLabel(ROOM)}.relay.localhost:8787`
    );
    // `p-….localhost` and `localhost` are different sites, so the viewer's cookie would never reach the preview.
    await expect(roomPreviewOrigin('http://localhost:8787', ROOM)).rejects.toThrow(/with a dot/);
    await expect(roomPreviewOrigin('http://127.0.0.1:8787', ROOM)).rejects.toThrow(/IP address/);
    await expect(roomPreviewOrigin('http://[::1]:8787', ROOM)).rejects.toThrow(/IP address/);
    await expect(roomPreviewOrigin('https://siteorigin.link', 'BAD')).rejects.toThrow();
  });

  it('keeps ticket redemption at a path no page of the host’s site can have', () => {
    expect(PREVIEW_ADMISSION_PATH).toBe('/__siteorigin/admission');
    expect(isPreviewTarget(PREVIEW_ADMISSION_PATH)).toBe(false);
  });
});
