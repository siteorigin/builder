/**
 * Disqus comments (#5801, shared/comments-disqus.ts): the shortname it takes, pasted embed code included, where it loads
 * from as consent, hidden windows and the handover README have it, and its client in the website and not in the editor.
 * How it draws and changes threads in a browser is disqus-comments-browser.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { CollectionComments, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { commentClientFile, commentConsentHosts, commentServices } from '@generator/comments';
import { consentPolicies } from '@generator/privacy-consent';
import { checkCollectionComments, commentAdapter, commentOrigins } from '@shared/comments';
import { quietRequest } from '@shared/integrations';
import { projectHandover } from '../../src/main/handover';

const ORIGINS = ['https://disqus.com', 'https://c.disquscdn.com'];
const on = (shortname = 'my-blog'): CollectionComments => ({
  provider: 'disqus',
  enabled: true,
  clickToLoad: true,
  settings: { shortname }
});
const journal = (value: CollectionComments | null): ProjectState =>
  applyOperations(createStarterState('journal', 'Studio', false), [
    { type: 'collection.update', collectionId: 'journal', comments: value } as EditOperation
  ]).state;

describe('Disqus’s settings', () => {
  it('need a shortname of letters, digits and inner hyphens', () => {
    for (const shortname of ['my-blog', 'a', 'Blog2', 'a'.repeat(63)])
      expect(checkCollectionComments(on(shortname))).toEqual({ ok: true, value: on(shortname) });
    expect(checkCollectionComments(on(''))).toEqual({
      ok: false,
      message: 'Disqus needs its Shortname.',
      field: 'settings.shortname'
    });
    for (const shortname of ['my_blog', '-blog', 'blog-', 'my blog', 'a.b', 'a/b', 'blog.disqus.com.evil.test', 'a'.repeat(64)])
      expect(checkCollectionComments(on(shortname))).toMatchObject({ ok: false, field: 'settings.shortname' });
  });

  it('keep the shortname out of a pasted address or embed code that names one', () => {
    for (const pasted of [
      'https://my-blog.disqus.com/admin/settings/',
      'My-Blog.disqus.com.',
      "var d = document, s = d.createElement('script');\ns.src = 'https://my-blog.disqus.com/embed.js';",
      "var disqus_shortname = 'my-blog';",
      '<DiscussionEmbed shortname="my-blog" />',
      '<!-- https://other.disqus.com --><script src="//my-blog.disqus.com/count.js"></script><a href="https://www.disqus.com">'
    ])
      expect(checkCollectionComments(on(pasted))).toEqual({ ok: true, value: on() });
    for (const pasted of [
      'https://one.disqus.com/embed.js https://two.disqus.com/embed.js',
      "s.src = 'https://EXAMPLE_HERE.disqus.com/embed.js';",
      'https://disqus.com/home/forum/'
    ])
      expect(checkCollectionComments(on(pasted))).toMatchObject({ ok: false, field: 'settings.shortname' });
  });
});

describe('Where Disqus loads from', () => {
  it('is Disqus’s origins and the forum’s own for consent, so another forum asks again', () => {
    expect(commentAdapter('disqus')?.warning).toMatch(/cookies/);
    const forum = 'https://my-blog.disqus.com';
    expect(commentOrigins(on('My-Blog'))).toEqual([...ORIGINS, forum]);
    expect(commentConsentHosts(journal(on()))).toEqual([['disqus', ...[...ORIGINS, forum].sort()].join(' ')]);
    expect(commentConsentHosts(journal(on('other')))).not.toEqual(commentConsentHosts(journal(on())));
    expect(commentServices(journal(on()))).toMatchObject([{ provider: 'disqus', name: 'Disqus' }]);
  });

  it('asks about Marketing again when it arrives on a site with advertising, and says it carries ads', () => {
    const ads = (s: ProjectState) =>
      applyOperations(s, [
        { type: 'site.update', privacyConsent: true, integrations: { googleAds: { conversionId: 'AW-123456789' } } } as EditOperation
      ]).state;
    expect(consentPolicies(ads(journal(on()))).marketing).not.toBe(consentPolicies(ads(journal(null))).marketing);
    const pages = [...generateProject(ads(journal(on()))).values()].join('\n');
    expect(pages).toContain('advertising={true}');
    expect(pages).toContain('const MARKETING = true;');
  });

  it('is sent nothing by hidden windows, under any name of its domains', () => {
    for (const url of [
      'https://my-blog.disqus.com/embed.js',
      'https://disqus.com/embed/comments/',
      'https://referrer.disqus.com./juggler/event.gif',
      'https://a.disquscdn.com/x.js',
      'wss://realtime.services.disqus.com/ws'
    ])
      expect(quietRequest(url, 'script')).toBe(true);
    for (const url of ['https://notdisqus.com/x.js', 'https://disqus.com.example.org/x.js', 'https://example.org/disqus.com'])
      expect(quietRequest(url, 'script')).toBe(false);
  });

  it('is named in the handover README with what its cookies do', () => {
    const handover = (s: ProjectState) =>
      projectHandover(
        s,
        s.site.pageOrder.map((id) => ({ tree: s.pages[id], label: s.pages[id].title }))
      );
    const readme = handover(journal(on()));
    expect(readme).toMatch(/- .*: Disqus/);
    expect(readme).toContain('third-party cookies');
    expect(readme).toContain('cannot delete those cookies');
    expect(handover(journal({ ...on(), enabled: false }))).not.toContain('third-party cookies on its own domains');
  });

  it('is in the website’s client and not in the editor’s preview', () => {
    const file = `${RUNTIME_DIR}/${commentClientFile('disqus')}`;
    const site = generateProject(journal(on()));
    expect(site.get(file)).toContain('.disqus.com/embed.js');
    const preview = generateProject(journal(on()), { instrument: true });
    expect([...preview.values()].join('\n')).not.toContain('disqus.com');
  });
});
