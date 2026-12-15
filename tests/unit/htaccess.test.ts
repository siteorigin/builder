/**
 * The .htaccess every static site carries for Apache and LiteSpeed (the usual cPanel hosting, #2643, #3101): its
 * not-found page as the 404 error document and an anchored RedirectMatch for each old address, under its sub-path.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectState, SiteRedirect } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import {
  generateHtaccess,
  HOST_HEADERS_FILE,
  HOST_REDIRECTS_FILE,
  hostRuleMessages,
  HTACCESS_FILE,
  otherHostsFiles,
  unwrittenApacheRules,
  VERCEL_CONFIG_FILE
} from '@generator/host-redirects';
import { notFoundHostNote, projectReadme } from '../../src/main/export';
import { exportCachePolicy } from '../../src/main/cache-policy';
import { cacheFinding } from '@shared/performance';
import { PUBLISH_RECORD, PUBLISH_RECORD_ASIDE, PUBLISH_RECORD_TEMP, tempPathOf } from '../../src/main/hosting/web-server';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const withRedirects = (s: ProjectState, redirects: SiteRedirect[]): ProjectState => ({ ...s, site: { ...s.site, redirects } });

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
  it('writes the not-found page and an anchored rule for each old address at the root, with no setting changed', () => {
    const s = site();
    expect(generateHtaccess(s)).toBe(
      [
        '# Written for Apache and LiteSpeed (the usual cPanel hosting) by SiteOrigin Studio from siteorigin/site.json.',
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
        '',
        "  # SiteOrigin Studio's record of the files it uploaded here, and the temporary files an upload leaves while it runs, answer as addresses the website does not have.",
        '  RewriteRule ^\\.siteorigin-publish\\.json(\\.(part|old))?(/|$) - [NC,R=404,L]',
        '  RewriteRule (^|/)\\.[^/]+\\.[0-9a-f]{16}\\.so-(part|old)(/|$) - [NC,R=404,L]',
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
    // The other hosts' files go beside it: a publish to the author's own web server leaves them out (otherHostsFiles).
    for (const path of [HOST_REDIRECTS_FILE, HOST_HEADERS_FILE, VERCEL_CONFIG_FILE]) expect(files.has(path), path).toBe(true);
  });

  it('puts the not-found page and every rule under the site’s sub-path, with its dot matched as a dot', () => {
    const s = run(site(), { type: 'site.update', baseUrl: 'https://example.com/studio.v2' });
    const text = generateHtaccess(s)!;
    expect(text).toContain('ErrorDocument 404 /studio.v2/404.html\n');
    // The folder the site is in opens at its own index.html too, ahead of an old index.php there (#2659).
    expect(text).toContain('DirectoryIndex index.html index.php\n');
    expect(text).toContain('  RedirectMatch 301 "^/studio[.]v2/team/?$" "/studio.v2/about/"\n');
    expect(text).toContain('  RedirectMatch 302 "^/studio[.]v2/old-kiln/?$" "/studio.v2/お知らせ/"\n');
  });

  it('answers 404 for the upload record and the temporary files an upload leaves, in any folder, and nothing else (#3291)', () => {
    for (const s of [site(), run(site(), { type: 'site.update', baseUrl: 'https://example.com/studio.v2' })]) {
      const text = generateHtaccess(s)!;
      // Each refusing rule as mod_rewrite reads it in a .htaccess: the path below the folder, with no leading slash.
      const rules = [...text.matchAll(/^  RewriteRule (\S+) - \[NC,R=404,L\]$/gm)].map((m) => new RegExp(m[1], 'i'));
      expect(rules).toHaveLength(2);
      const refused = (path: string) => rules.some((r) => r.test(path));
      const id = '0123456789abcdef';
      for (const path of [
        PUBLISH_RECORD,
        PUBLISH_RECORD_TEMP,
        PUBLISH_RECORD_ASIDE,
        tempPathOf('index.html', id),
        tempPathOf('about/index.html', id, 'old'),
        tempPathOf('_app/immutable/chunks/app.js', id),
        tempPathOf('.htaccess', id),
        '.SiteOrigin-Publish.JSON',
        tempPathOf('about/index.html', id.toUpperCase()),
        // Path info after the file, which a host with AcceptPathInfo On would otherwise serve the file for.
        `${PUBLISH_RECORD}/x`,
        `${tempPathOf('about/index.html', id)}/x`
      ])
        expect(refused(path), path).toBe(true);
      for (const path of [
        'index.html',
        '404.html',
        'about/index.html',
        'siteorigin-publish.json',
        'blog/siteorigin-publish.json.part',
        '.well-known/security.txt',
        'about/.index.html.0123.so-part',
        'about/index.html.0123456789abcdef.so-part',
        `${PUBLISH_RECORD}x`,
        `${PUBLISH_RECORD}.partial`
      ])
        expect(refused(path), path).toBe(false);
    }
  });

  it('turns off inherited rewrite rules and sets the security and caching headers, under the sub-path too', () => {
    const root = generateHtaccess(site())!;
    // Its only rewrite rules are the two that refuse the upload's own files (#3291), inside the block: Apache without mod_rewrite skips them.
    expect(root).toMatch(
      /<IfModule mod_rewrite\.c>\n  RewriteEngine On\n\n  #[^\n]*\n  RewriteRule [^\n]+\n  RewriteRule [^\n]+\n<\/IfModule>/
    );
    expect(root.match(/RewriteRule .*/g)).toHaveLength(2);
    expect(root).not.toContain('RewriteOptions Inherit');
    expect(root).toContain('Header always set X-Frame-Options "SAMEORIGIN"');
    expect(root).not.toMatch(/Header set (X-|Referrer|Permissions)/);
    expect(root).toContain('Header set Cache-Control "public, max-age=31536000, immutable" env=siteorigin_immutable');
    const sub = generateHtaccess(run(site(), { type: 'site.update', baseUrl: 'https://example.com/studio.v2' }))!;
    expect(sub).toContain('SetEnvIf Request_URI "^/studio[.]v2/_app/immutable/" siteorigin_immutable');
    expect(sub).toContain('Header always set X-Content-Type-Options "nosniff"');
    expect(sub).not.toContain('<If ');
  });

  it('writes only the not-found page while the site keeps no old address', () => {
    const text = generateHtaccess(withRedirects(site(), []))!;
    expect(text).toContain('ErrorDocument 404 /404.html\n');
    expect(text).not.toContain('RedirectMatch');
  });

  it('escapes what a regular expression, a quoted argument or RedirectMatch’s own substitution would read', () => {
    const s = withRedirects(site(), [
      { from: '/files/Brochure 2025.v2.pdf', to: '/contact/' },
      { from: '/catalogue/', to: 'https://shop.example.com/catalogue/?a=1&b=2#print' },
      { from: '/enquire/', to: '/contact/?ref=old&x=1' },
      { from: '/meet-us/', to: '/about/#team' },
      { from: '/leaving/', to: 'https://other.example.org/a%20b/' }
    ]);
    const rules = generateHtaccess(s)!
      .split('\n')
      .filter((line) => line.includes('RedirectMatch'));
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

  it('keeps the visitor’s query ahead of the section a redirect leads to, through mod_rewrite (#6496)', () => {
    const s = run(
      withRedirects(site(), [
        { from: '/guide/', to: '/contact/#visits' },
        { from: '/rates.pdf', to: '/about/#visits', temporary: true },
        { from: '/kiln/', to: '/お知らせ/#a%20x%25' },
        // A destination that names its own query replaces the visitor's, another site's drops it, and a plain move keeps it: mod_alias alone answers them.
        { from: '/enquire/', to: '/contact/?ref=old#form' },
        { from: '/catalogue/', to: 'https://shop.example.com/#print' },
        { from: '/team/', to: '/about/' },
        // mod_rewrite would drop a section's final & as the end of the query.
        { from: '/ampersand/', to: '/contact/#a&' },
        // OpenLiteSpeed would send an escape in the destination decoded.
        { from: '/news/', to: '/contact/#a%20b' }
      ]),
      { type: 'site.update', baseUrl: 'https://example.com/studio.v2' }
    );
    const text = generateHtaccess(s)!;
    const block = text.slice(text.indexOf("# Old addresses that lead to a section of a page, sent on with the visitor's query"));
    expect(block.slice(block.indexOf('\n') + 1, block.indexOf('</IfModule>') + '</IfModule>'.length)).toBe(
      [
        '<IfModule mod_rewrite.c>',
        '  RewriteCond %{REQUEST_URI} "^/studio[.]v2/guide/?$"',
        '  RewriteCond %{THE_REQUEST} "!%3f" [NC]',
        '  RewriteRule ^ "/studio.v2/contact/?%{QUERY_STRING}#visits" [R=301,NE,L]',
        '  RewriteCond %{REQUEST_URI} "^/studio[.]v2/rates[.]pdf$"',
        '  RewriteCond %{THE_REQUEST} "!%3f" [NC]',
        '  RewriteRule ^ "/studio.v2/about/?%{QUERY_STRING}#visits" [R=302,NE,L]',
        '</IfModule>'
      ].join('\n')
    );
    // Ahead of the RedirectMatch rules, which mod_alias answers only when mod_rewrite hasn't: on a server without it.
    expect(text.indexOf('RewriteCond')).toBeLessThan(text.indexOf('RedirectMatch'));
    expect(text).toContain('  RedirectMatch 301 "^/studio[.]v2/guide/?$" "/studio.v2/contact/?#visits"\n');
    expect(text.match(/RewriteRule \^ .*/g)).toHaveLength(2);
    expect(text).toContain('  RedirectMatch 301 "^/studio[.]v2/kiln/?$" "/studio.v2/お知らせ/?#a%20x%25"\n');
    // A site that keeps no such redirect gets no such block.
    expect(generateHtaccess(site())).not.toContain('RewriteCond');
  });

  it('leaves out a rule Apache would send elsewhere, and names it in the export notes and Project health', () => {
    const s = withRedirects(site(), [
      { from: '/team/', to: '/about/' },
      { from: '/archive/', to: 'https://example.org/a%2Fb/' },
      { from: '/shop/', to: 'https://example.org/a%3Fb/' },
      { from: '/section/', to: 'https://example.org/a%23b/' }
    ]);
    expect(generateHtaccess(s)).not.toContain('/archive');
    expect(generateHtaccess(s)).not.toContain('/shop');
    expect(generateHtaccess(s)).not.toContain('/section');
    expect(generateHtaccess(s)).toContain('"^/team/?$" "/about/"');
    // Decoded, an escaped slash, question mark or # would name another address.
    expect(unwrittenApacheRules(s)).toEqual(['/archive/', '/shop/', '/section/']);
    expect(hostRuleMessages(s)).toEqual([
      expect.stringContaining('The redirect from the old address /archive/ can’t be written as an Apache rule'),
      expect.stringContaining('/shop/'),
      expect.stringContaining('/section/')
    ]);
    expect(
      validateState(s)
        .filter((d) => d.code === 'REDIRECT_UNWRITTEN')
        .map((d) => d.site)
    ).toEqual(['redirect:/archive/', 'redirect:/shop/', 'redirect:/section/']);
    // The other hosts keep the rule.
    expect(generateProject(s).get(HOST_REDIRECTS_FILE)).toContain('/archive/ https://example.org/a%2Fb/ 301\n');
    // A Node.js server answers it itself, and says nothing.
    const node = run(s, { type: 'site.update', deployTarget: 'node' });
    expect(unwrittenApacheRules(node)).toEqual([]);
    expect(hostRuleMessages(node)).toEqual([]);
  });

  it('is left out of a publish straight to Cloudflare, Netlify or Vercel, and never written for a Node.js server', () => {
    const s = site();
    for (const host of ['cloudflare', 'netlify', 'vercel'] as const) expect(otherHostsFiles(host), host).toEqual(['.htaccess']);
    // The author's own web server keeps it, and leaves out the rules only the other hosts read.
    expect(otherHostsFiles('web-server')).toEqual(['_redirects', '_headers']);
    const node = run(s, { type: 'site.update', deployTarget: 'node' });
    expect(generateHtaccess(node)).toBeNull();
    expect(generateProject(node).has(HTACCESS_FILE)).toBe(false);
  });

  it('gives the cPanel steps after an export, and the README says where the rules are', () => {
    const root = notFoundHostNote('');
    expect(root).toContain('ErrorDocument 404 /404.html');
    expect(root).toContain('usually public_html');
    expect(root).toContain('Show Hidden Files');
    expect(root).toContain('Remove an old index.php there');
    expect(root).toContain('Keep the .well-known and cgi-bin folders');
    // An .htaccess cPanel already wrote there keeps its own lines (Directory Privacy, say).
    expect(root).toContain('keep the lines cPanel added to it (Directory Privacy, the PHP version)');
    const sub = notFoundHostNote('/studio', [], ['robots.txt']);
    expect(sub).toContain('ErrorDocument 404 /studio/404.html');
    expect(sub).toContain('the studio folder of the domain’s document root (public_html/studio/ for the account’s main domain)');
    // .htaccess works from the site's own folder: it is never named as a file to move.
    expect(sub).not.toContain('move .htaccess');
    expect(sub).toContain('robots.txt');
    const readme = projectReadme('Riverside Studio');
    expect(readme).toContain(
      '`static/.htaccess`, for Apache and LiteSpeed (the usual cPanel hosting), with the not-found page as its 404 error document'
    );
    expect(readme).toContain('`.htaccess` sets that header on `_app/immutable/`');
    expect(readme).not.toContain('writes no caching rule for Apache');
  });

  it('reports the caching rule .htaccess sets for Apache, and none when the file is missing or has none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'htaccess-cache-'));
    try {
      expect((await exportCachePolicy(dir, 'apache', '', '_app/immutable/entry.js')).status).toBe('none');
      writeFileSync(join(dir, '.htaccess'), generateHtaccess(site())!);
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
