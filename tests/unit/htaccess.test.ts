/**
 * The .htaccess a static site published on Apache or LiteSpeed (the usual cPanel hosting) gets (#2643): its not-found
 * page as the 404 error document and an anchored RedirectMatch for each old address, under its sub-path, written for
 * no other host.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectState, SiteRedirect } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { validateState } from '@engine/validate';
import { generateProject } from '@generator/index';
import { generateHtaccess, HOST_HEADERS_FILE, HOST_REDIRECTS_FILE, hostRuleMessages, HTACCESS_FILE, onHost, unwrittenApacheRules, VERCEL_CONFIG_FILE } from '@generator/host-redirects';
import { notFoundHostNote, projectReadme } from '../../src/main/export';
import { exportCachePolicy } from '../../src/main/cache-policy';
import { cacheFinding } from '@shared/performance';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const withRedirects = (s: ProjectState, redirects: SiteRedirect[]): ProjectState => ({ ...s, site: { ...s.site, redirects } });
const apache = (s: ProjectState) => run(s, { type: 'site.update', redirectHost: 'apache' });

function site(): ProjectState {
  const s = run(createStarterState('business', 'Riverside Studio', false), { type: 'page.create', title: 'お知らせ', route: '/お知らせ/' });
  const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
  return withRedirects(s, [
    { from: '/team/', pageId: about.id },
    { from: '/お問い合わせ/', to: '/contact/' },
    { from: '/old-kiln/', to: '/お知らせ/', temporary: true }
  ]);
}

describe('.htaccess for Apache and LiteSpeed', () => {
  it('stores the Apache choice and writes the not-found page and an anchored rule for each old address at the root', () => {
    const s = apache(site());
    expect(s.site.redirectHost).toBe('apache');
    expect(generateHtaccess(s)).toBe(
      [
        '# Written for Apache and LiteSpeed (the usual cPanel hosting) by SiteOrigin Builder from siteorigin/site.json.',
        '',
        '# Each folder opens at its index.html, ahead of an index.php left there by an earlier site.',
        'DirectoryIndex index.html index.php',
        '',
        '# Addresses the website does not have show its not-found page, with HTTP 404.',
        'ErrorDocument 404 /404.html',
        '',
        "# A parent folder's rewrite rules (an old WordPress site's, sending every missing address to its index.php) are not inherited here, so the line above answers.",
        '<IfModule mod_rewrite.c>',
        '  RewriteEngine On',
        '</IfModule>',
        '',
        '# Baseline browser security and privacy headers for every response, the not-found page too.',
        '<IfModule mod_headers.c>',
        '  Header always set X-Content-Type-Options "nosniff"',
        '  Header always set Referrer-Policy "strict-origin-when-cross-origin"',
        '  Header always set X-Frame-Options "SAMEORIGIN"',
        '  Header always set Permissions-Policy "camera=(), microphone=(), geolocation=()"',
        '',
        '  # Files the build names by their contents, which browsers may keep for a year without asking again (set, not always set: a missing file is never kept).',
        '  <IfModule mod_setenvif.c>',
        '    SetEnvIf Request_URI "^/_app/immutable/" siteorigin_immutable',
        '  </IfModule>',
        '  Header set Cache-Control "public, max-age=31536000, immutable" env=siteorigin_immutable',
        '</IfModule>',
        '',
        '# Old addresses of this website, each sent on to where it is now with a permanent (HTTP 301) or temporary (HTTP 302) redirect.',
        '<IfModule mod_alias.c>',
        '  RedirectMatch 301 "^/team/?$" "/about/"',
        // Apache matches the decoded address, and escapes where it leads again, so both are written decoded.
        '  RedirectMatch 301 "^/お問い合わせ/?$" "/contact/"',
        '  RedirectMatch 302 "^/old-kiln/?$" "/お知らせ/"',
        '</IfModule>',
        ''
      ].join('\n')
    );
    const files = generateProject(s);
    expect(files.get(HTACCESS_FILE)).toBe(generateHtaccess(s));
    // Apache reads no _redirects or _headers, and would serve them as public files: neither is written beside it.
    expect(files.has(HOST_REDIRECTS_FILE)).toBe(false);
    expect(files.has(HOST_HEADERS_FILE)).toBe(false);
    expect(files.has(VERCEL_CONFIG_FILE)).toBe(false);
    expect(generateProject(run(s, { type: 'site.update', redirectHost: 'cloudflare' })).has(HOST_HEADERS_FILE)).toBe(true);
  });

  it('puts the not-found page and every rule under the site’s sub-path, with its dot matched as a dot', () => {
    const s = run(apache(site()), { type: 'site.update', baseUrl: 'https://example.com/studio.v2' });
    const text = generateHtaccess(s)!;
    expect(text).toContain('ErrorDocument 404 /studio.v2/404.html\n');
    // The folder the site is in opens at its own index.html too, ahead of an old index.php there (#2659).
    expect(text).toContain('DirectoryIndex index.html index.php\n');
    expect(text).toContain('  RedirectMatch 301 "^/studio[.]v2/team/?$" "/studio.v2/about/"\n');
    expect(text).toContain('  RedirectMatch 302 "^/studio[.]v2/old-kiln/?$" "/studio.v2/お知らせ/"\n');
  });

  it('turns off inherited rewrite rules and sets the security and caching headers, under the sub-path too', () => {
    const root = generateHtaccess(apache(site()))!;
    expect(root).toMatch(/<IfModule mod_rewrite\.c>\n  RewriteEngine On\n<\/IfModule>/);
    expect(root).not.toContain('RewriteRule');
    expect(root).not.toContain('RewriteOptions Inherit');
    expect(root).toContain('Header always set X-Frame-Options "SAMEORIGIN"');
    expect(root).not.toMatch(/Header set (X-|Referrer|Permissions)/);
    expect(root).toContain('Header set Cache-Control "public, max-age=31536000, immutable" env=siteorigin_immutable');
    const sub = generateHtaccess(run(apache(site()), { type: 'site.update', baseUrl: 'https://example.com/studio.v2' }))!;
    expect(sub).toContain('SetEnvIf Request_URI "^/studio[.]v2/_app/immutable/" siteorigin_immutable');
    expect(sub).toContain('Header always set X-Content-Type-Options "nosniff"');
    expect(sub).not.toContain('<If ');
  });

  it('writes only the not-found page while the site keeps no old address', () => {
    const text = generateHtaccess(apache(withRedirects(site(), [])))!;
    expect(text).toContain('ErrorDocument 404 /404.html\n');
    expect(text).not.toContain('RedirectMatch');
  });

  it('escapes what a regular expression, a quoted argument or RedirectMatch’s own substitution would read', () => {
    const s = apache(
      withRedirects(site(), [
        { from: '/files/Brochure 2025.v2.pdf', to: '/contact/' },
        { from: '/catalogue/', to: 'https://shop.example.com/catalogue/?a=1&b=2#print' },
        { from: '/enquire/', to: '/contact/?ref=old&x=1' },
        { from: '/meet-us/', to: '/about/#team' },
        { from: '/leaving/', to: 'https://other.example.org/a%20b/' }
      ])
    );
    const rules = generateHtaccess(s)!.split('\n').filter((line) => line.includes('RedirectMatch'));
    expect(rules).toEqual([
      // A file's address is matched exactly, without a trailing slash, each dot in a class of its own.
      '  RedirectMatch 301 "^/files/Brochure 2025[.]v2[.]pdf$" "/contact/"',
      // & is escaped, as some servers read it as the whole match (Apache 2.4 drops the backslash); the query is otherwise kept as it is.
      '  RedirectMatch 301 "^/catalogue/?$" "https://shop.example.com/catalogue/?a=1\\&b=2#print"',
      '  RedirectMatch 301 "^/enquire/?$" "/contact/?ref=old\\&x=1"',
      // An empty query keeps the visitor's own from landing after the section.
      '  RedirectMatch 301 "^/meet-us/?$" "/about/?#team"',
      // Apache escapes the path again, so it is written decoded; another site gets neither the visitor's query nor the old link's section.
      '  RedirectMatch 301 "^/leaving/?$" "https://other.example.org/a b/?#"'
    ]);
    expect(unwrittenApacheRules(s)).toEqual([]);
  });

  it('leaves out a rule Apache would send elsewhere, and names it in the export notes and Project health', () => {
    const s = apache(withRedirects(site(), [{ from: '/team/', to: '/about/' }, { from: '/archive/', to: 'https://example.org/a%2Fb/' }, { from: '/shop/', to: 'https://example.org/a%3Fb/' }, { from: '/section/', to: 'https://example.org/a%23b/' }]));
    expect(generateHtaccess(s)).not.toContain('/archive');
    expect(generateHtaccess(s)).not.toContain('/shop');
    expect(generateHtaccess(s)).not.toContain('/section');
    expect(generateHtaccess(s)).toContain('"^/team/?$" "/about/"');
    // Decoded, an escaped slash, question mark or # would name another address.
    expect(unwrittenApacheRules(s)).toEqual(['/archive/', '/shop/', '/section/']);
    expect(hostRuleMessages(s)).toEqual([expect.stringContaining('The redirect from the old address /archive/ can’t be written as an Apache rule'), expect.stringContaining('/shop/'), expect.stringContaining('/section/')]);
    expect(validateState(s).filter((d) => d.code === 'REDIRECT_UNWRITTEN').map((d) => d.site)).toEqual(['redirect:/archive/', 'redirect:/shop/', 'redirect:/section/']);
    // Another host has the rule, and says nothing.
    const cloudflare = run(s, { type: 'site.update', redirectHost: 'cloudflare' });
    expect(unwrittenApacheRules(cloudflare)).toEqual([]);
    expect(hostRuleMessages(cloudflare)).toEqual([]);
  });

  it('is written for no other host, nor for a publish straight to one, nor for a Node.js server', () => {
    const s = apache(site());
    for (const host of ['cloudflare', 'netlify', 'vercel'] as const) {
      expect(generateProject(run(s, { type: 'site.update', redirectHost: host })).has(HTACCESS_FILE)).toBe(false);
      // A publish to a host gets that host's own rules, whatever the setting names (#2642).
      const published = generateProject(onHost(s, host));
      expect(published.has(HTACCESS_FILE)).toBe(false);
      expect(published.has(host === 'vercel' ? VERCEL_CONFIG_FILE : HOST_REDIRECTS_FILE)).toBe(true);
    }
    const node = run(s, { type: 'site.update', deployTarget: 'node' });
    expect(generateHtaccess(node)).toBeNull();
    expect(generateProject(node).has(HTACCESS_FILE)).toBe(false);
  });

  it('gives the cPanel steps after an export, and the README says where the rules are', () => {
    const root = notFoundHostNote('', 'apache');
    expect(root).toContain('ErrorDocument 404 /404.html');
    expect(root).toContain('usually public_html');
    expect(root).toContain('Show Hidden Files');
    expect(root).toContain('Remove an old index.php there');
    expect(root).toContain('Keep the .well-known and cgi-bin folders');
    // An .htaccess cPanel already wrote there keeps its own lines (Directory Privacy, say).
    expect(root).toContain('keep the lines cPanel added to it (Directory Privacy, the PHP version)');
    const sub = notFoundHostNote('/studio', 'apache', [], ['_headers', 'robots.txt']);
    expect(sub).toContain('ErrorDocument 404 /studio/404.html');
    expect(sub).toContain('the studio folder of the domain’s document root (public_html/studio/ for the account’s main domain)');
    // .htaccess works from the site's own folder: only robots.txt needs moving to the domain's root.
    expect(sub).not.toContain('_headers');
    expect(sub).toContain('robots.txt');
    // No other host's note names cPanel.
    for (const host of ['cloudflare', 'netlify', 'vercel'] as const) expect(notFoundHostNote('', host)).not.toContain('cPanel');
    const readme = projectReadme('Riverside Studio', false, undefined, false, 'apache');
    expect(readme).toContain('The rules are in `static/.htaccess`, written for Apache and LiteSpeed');
    expect(readme).not.toContain('static/_headers');
    expect(readme).toContain('`.htaccess` sets that header on `_app/immutable/`');
  });

  it('reports the caching rule .htaccess sets for Apache, and none when the file is missing or has none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'htaccess-cache-'));
    try {
      expect((await exportCachePolicy(dir, 'apache', '', '_app/immutable/entry.js')).status).toBe('none');
      writeFileSync(join(dir, '.htaccess'), generateHtaccess(apache(site()))!);
      const cache = await exportCachePolicy(dir, 'apache', '', '_app/immutable/entry.js');
      expect(cache.value).toBe('public, max-age=31536000, immutable');
      expect(cache.status).not.toBe('none');
      expect(cache.file).toBe('.htaccess');
      writeFileSync(join(dir, '.htaccess'), 'ErrorDocument 404 /404.html\n');
      expect((await exportCachePolicy(dir, 'apache', '', '_app/immutable/entry.js')).status).toBe('none');
      expect(cacheFinding(cache)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
