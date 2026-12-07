import { describe, expect, it } from 'vitest';
import { parseDeepLink, type DeepLink, type DeepLinkOptions } from '../../src/shared/deep-link';

const mac: DeepLinkOptions = { platform: 'darwin' };
const win: DeepLinkOptions = { platform: 'win32' };

/** The link a value read as, or the test fails with why it was refused. */
function link(raw: string, opts: DeepLinkOptions = mac): DeepLink {
  const r = parseDeepLink(raw, opts);
  if (!r.ok) throw new Error(`refused: ${r.reason}`);
  return r.link;
}
const refused = (raw: unknown, opts: DeepLinkOptions = mac) => !parseDeepLink(raw, opts).ok;
const repo = (address: string, extra = '') => `siteorigin://open?repo=${encodeURIComponent(address)}${extra}`;

describe('parseDeepLink: folders', () => {
  it('reads an absolute folder, decoded once', () => {
    expect(link('siteorigin://open?folder=%2FUsers%2Fsam%2FMy%20Sites%2Fbakery')).toEqual({
      kind: 'folder',
      folder: '/Users/sam/My Sites/bakery'
    });
    // A slash the system adds before the question mark, the scheme in capitals, and a trailing separator.
    expect(link('SiteOrigin://open/?folder=/Users/sam/site/')).toEqual({ kind: 'folder', folder: '/Users/sam/site' });
    expect(link('siteorigin://open?folder=%2FUsers%2Fs%C3%A1m%2Fcaf%C3%A9')).toEqual({ kind: 'folder', folder: '/Users/sám/café' });
  });

  it('reads a Windows drive path on Windows only', () => {
    expect(link('siteorigin://open?folder=C%3A%5CSites%5Cbakery', win)).toEqual({ kind: 'folder', folder: 'C:\\Sites\\bakery' });
    expect(link('siteorigin://open?folder=d%3A%2FSites%2Fbakery', win)).toEqual({ kind: 'folder', folder: 'D:\\Sites\\bakery' });
    expect(refused('siteorigin://open?folder=C%3A%5CSites', mac)).toBe(true);
    expect(refused('siteorigin://open?folder=%2FUsers%2Fsam', win)).toBe(true);
  });

  it('refuses network shares, device paths and relative paths', () => {
    for (const f of ['\\\\evil.example\\share\\site', '\\\\?\\C:\\site', '//evil.example/share', 'C:site', 'Sites\\bakery'])
      expect(refused(`siteorigin://open?folder=${encodeURIComponent(f)}`, win), f).toBe(true);
    for (const f of ['//evil.example/share', 'Users/sam', '~/site', '/', '/Users/../etc', '/Users/./sam', '/Users//sam'])
      expect(refused(`siteorigin://open?folder=${encodeURIComponent(f)}`, mac), f).toBe(true);
    expect(refused(`siteorigin://open?folder=${encodeURIComponent('C:\\Sites\\a:stream')}`, win)).toBe(true);
    // Windows drops trailing dots and spaces, so the folder opened would not be the one shown.
    for (const f of ['C:\\Sites\\bakery.', 'C:\\Sites \\bakery', 'C:\\Sites\\bakery \\'])
      expect(refused(`siteorigin://open?folder=${encodeURIComponent(f)}`, win), f).toBe(true);
  });

  it('refuses a folder with repository options', () => {
    for (const extra of ['&branch=main', '&path=site', '&page=%2Fabout', '&v=1'])
      expect(refused(`siteorigin://open?folder=%2FUsers%2Fsam${extra}`)).toBe(true);
  });
});

describe('parseDeepLink: repositories', () => {
  it('reads an HTTPS repository with its options', () => {
    expect(link(repo('https://github.com/siteorigin/bakery.git', '&branch=feature%2Fspring&path=sites%2Fmain&page=%2Fabout&v=1'))).toEqual({
      kind: 'repo',
      repo: {
        url: 'https://github.com/siteorigin/bakery.git',
        transport: 'https',
        host: 'github.com',
        path: 'siteorigin/bakery.git',
        name: 'bakery'
      },
      branch: 'feature/spring',
      path: 'sites/main',
      page: '/about/'
    });
  });

  it('reads SSH addresses, in both forms', () => {
    expect(link(repo('git@github.com:siteorigin/bakery.git'))).toMatchObject({
      repo: { url: 'git@github.com:siteorigin/bakery.git', transport: 'ssh', host: 'github.com', name: 'bakery' }
    });
    expect(link(repo('ssh://git@gitlab.example.org/team/web/bakery'))).toMatchObject({
      repo: { url: 'ssh://git@gitlab.example.org/team/web/bakery', transport: 'ssh', host: 'gitlab.example.org', name: 'bakery' }
    });
  });

  it('gives an international host its ASCII form, and lowercases a host', () => {
    expect(link(repo('https://GitHub.COM/o/r'))).toMatchObject({
      repo: { host: 'github.com', url: 'https://github.com/o/r' }
    });
    // Non-ASCII in the repository's address itself is refused: an international name comes in its xn-- form.
    expect(refused(repo('https://gitlab.bäckerei.de/o/r'))).toBe(true);
    expect(link(repo('https://gitlab.xn--bckerei-5wa.de/o/r'))).toMatchObject({ repo: { host: 'gitlab.xn--bckerei-5wa.de' } });
  });

  it('refuses transports other than HTTPS and SSH', () => {
    for (const r of [
      'http://github.com/o/r.git',
      'file:///Users/sam/repo',
      '/Users/sam/repo',
      'ext::sh -c touch% /tmp/pwned',
      'ext::sh',
      'fd::17',
      'git://github.com/o/r.git',
      'ftp://github.com/o/r.git',
      'https::github.com/o/r',
      'github.com/o/r'
    ])
      expect(refused(repo(r)), r).toBe(true);
  });

  it('refuses credentials in the address', () => {
    for (const r of [
      'https://token@github.com/o/r',
      'https://user:pass@github.com/o/r',
      'ssh://git:pass@github.com/o/r',
      'a:b@github.com:o/r'
    ])
      expect(refused(repo(r)), r).toBe(true);
  });

  it('refuses untrusted hosts: IP addresses, local names and ports', () => {
    for (const r of [
      'https://127.0.0.1/o/r',
      'https://0x7f.1/o/r',
      'https://2130706433/o/r',
      'https://[::1]/o/r',
      'https://localhost/o/r',
      'https://git.localhost/o/r',
      'https://nas.local/o/r',
      'https://git.internal/o/r',
      'https://gitserver/o/r',
      'https://router.home.arpa/o/r',
      'https://github.com:8443/o/r',
      'ssh://git@github.com:2222/o/r',
      'git@10.0.0.1:o/r',
      'git@github.com:/srv/git/r.git',
      'https://github.com\\evil.example/o/r',
      'https://github.com%2Fevil/o/r',
      'https://git_hub.com/o/r',
      'https://-github.com/o/r'
    ])
      expect(refused(repo(r)), r).toBe(true);
  });

  it('refuses leading hyphens anywhere Git could read one as an option', () => {
    expect(refused(repo('-uhttps://github.com/o/r'))).toBe(true);
    expect(refused(repo('https://github.com/o/r', '&branch=--upload-pack%3Dtouch'))).toBe(true);
    expect(refused(repo('https://github.com/o/r', '&branch=a%2F-b'))).toBe(true);
    expect(refused(repo('https://github.com/-o/r'))).toBe(true);
    expect(refused(repo('ssh://-oProxyCommand=x@github.com/o/r'))).toBe(true);
    expect(refused(repo('-oProxyCommand=x@github.com:o/r'))).toBe(true);
    expect(refused(repo('https://github.com/o/r', '&path=-x'))).toBe(true);
  });

  it('refuses branches Git would not take', () => {
    for (const b of ['a..b', 'a//b', '/a', 'a/', 'a.lock', 'a.', '.a', 'a b', 'a~1', 'a^', 'a:b', 'a@{1}', 'a\\b', '@'])
      expect(refused(repo('https://github.com/o/r', `&branch=${encodeURIComponent(b)}`)), b).toBe(true);
    expect(link(repo('https://github.com/o/r', '&branch=release-2.0_rc'))).toMatchObject({ branch: 'release-2.0_rc' });
  });

  it('refuses a folder in the repository that leaves it', () => {
    for (const p of ['..', '../x', 'a/../b', 'a/./b', '.git', 'a/.git/hooks', 'a\\b', 'a//b', '/sites/main', 'sites/main/', '/'])
      expect(refused(repo('https://github.com/o/r', `&path=${encodeURIComponent(p)}`)), p).toBe(true);
    expect(link(repo('https://github.com/o/r', '&path=sites%2Fmain%20site'))).toMatchObject({ path: 'sites/main site' });
  });

  it('refuses a page that is not a page’s address', () => {
    for (const p of ['about', '/_app', '/a/../b', '/a b', 'https://evil.example/'])
      expect(refused(repo('https://github.com/o/r', `&page=${encodeURIComponent(p)}`)), p).toBe(true);
    expect(link(repo('https://github.com/o/r', '&page=%2F'))).toMatchObject({ page: '/' });
  });

  it('names the clone’s folder after the repository, safely', () => {
    const name = (r: string) => {
      const l = link(repo(r));
      return l.kind === 'repo' ? l.repo.name : '';
    };
    expect(name('https://github.com/o/Bakery.Site.git')).toBe('Bakery.Site');
    expect(name('https://github.com/o/.github')).toBe('github');
    expect(name('https://github.com/o/con.git')).toBe('con-site');
    expect(name('https://github.com/o/Aux.Site')).toBe('Aux-site.Site');
    expect(name('https://github.com/o/...git')).toBe('repository');
  });
});

describe('parseDeepLink: the link itself', () => {
  it('refuses anything but siteorigin://open with a query', () => {
    for (const raw of [
      'siteorigin://close?folder=%2Fa',
      'siteorigin://open',
      'siteorigin:open?folder=%2Fa',
      'siteorigin://open/x?folder=%2Fa',
      'siteorigin://user@open?folder=%2Fa',
      'https://open?folder=%2Fa',
      'siteorigin://open?',
      'siteorigin://open?folder=%2Fa#frag'
    ])
      expect(refused(raw), raw).toBe(true);
    expect(refused(42)).toBe(true);
    expect(refused(`siteorigin://open?folder=%2F${'a'.repeat(3000)}`)).toBe(true);
  });

  it('refuses unknown, repeated and empty parameters, and both or neither of folder and repo', () => {
    for (const raw of [
      'siteorigin://open?folder=%2Fa&x=1',
      'siteorigin://open?folder=%2Fa&folder=%2Fb',
      'siteorigin://open?folder=',
      'siteorigin://open?folder',
      'siteorigin://open?folder=%2Fa&&v=1',
      'siteorigin://open?Folder=%2Fa',
      `siteorigin://open?folder=%2Fa&repo=${encodeURIComponent('https://github.com/o/r')}`,
      'siteorigin://open?v=1',
      'siteorigin://open?branch=main',
      'siteorigin://open?folder=%2Fa&v=2'
    ])
      expect(refused(raw), raw).toBe(true);
  });

  it('refuses double encoding, bad escapes, and raw spaces or non-ASCII', () => {
    expect(refused('siteorigin://open?folder=%252FUsers%252Fsam')).toBe(true);
    expect(refused(repo('https://github.com/o/r', '&branch=a%2525b'))).toBe(true);
    expect(refused('siteorigin://open?folder=%E0%A4%A')).toBe(true);
    expect(refused('siteorigin://open?folder=%C0%AF')).toBe(true);
    expect(refused('siteorigin://open?folder=/Users/sam/My Site')).toBe(true);
    expect(refused('siteorigin://open?folder=/Users/sám')).toBe(true);
  });

  it('refuses control, direction and invisible characters in any value', () => {
    for (const ch of [
      '\u0000',
      '\n',
      '\u007f',
      '\u0085',
      '\u202e',
      '\u2066',
      '\u200b',
      '\u200f',
      '\ufeff',
      '\u2028',
      '\u061c',
      '\u00ad',
      '\u034f',
      '\ufe0f',
      '\u3164'
    ])
      expect(refused(`siteorigin://open?folder=${encodeURIComponent(`/Users/sam/site${ch}gpj.exe`)}`), JSON.stringify(ch)).toBe(true);
    expect(refused(repo('https://github.com/o/r', `&branch=${encodeURIComponent('main\u202e')}`))).toBe(true);
  });

  it('keeps a plus sign as it is, never as a space', () => {
    expect(link('siteorigin://open?folder=%2FUsers%2Fsam%2Fa+b')).toEqual({ kind: 'folder', folder: '/Users/sam/a+b' });
  });
});
