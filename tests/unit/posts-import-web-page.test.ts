/**
 * A published web page read for Import (#5395): a page pre-rendered as Framer publishes one keeps its visible text, its
 * links (resolved from where it was fetched) and its pictures (each offered for downloading, the one a browser shows),
 * without the copies a responsive design writes for other screen sizes or what is hidden; a page whose content only a
 * script draws has nothing to import, and says so.
 */
import { describe, expect, it } from 'vitest';
import { richTextToPlain } from '@shared/richtext';
import type { RichText } from '@shared/types';
import {
  EMPTY_PAGE,
  leftOutPage,
  displayBy,
  linkedStyles,
  displayRules,
  MAX_PAGE_PICTURES,
  pictureAddress,
  pageIdentity,
  readWebPage,
  shownAddress,
  srcsetCandidates
} from '../../src/main/posts-import/web-page';

/** Every link in a page's text, as its words and where it goes. */
function linksIn(body: RichText): Array<{ text: string; link: unknown }> {
  const out: Array<{ text: string; link: unknown }> = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (o.link && typeof o.text === 'string') out.push({ text: o.text, link: o.link });
    Object.values(o).forEach(walk);
  };
  walk(body);
  return out;
}
const images = (body: RichText) =>
  JSON.stringify(body)
    .match(/"assetId":"[^"]+"/g)
    ?.map((m) => m.slice(11, -1)) ?? [];

/**
 * A studio's page as Framer publishes it: a copy of each part of the design for each screen size, which its own
 * stylesheet hides at the others' widths. Two parts share one parent: the copies of each are told apart by the classes
 * the stylesheet hides at a large screen's width, never by their order.
 */
const FRAMER = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><title>Studio Nine | Work</title>
<meta name="description" content="Calm spaces for busy people.">
<link rel="stylesheet" href="https://framerusercontent.com/sites/abc/styles.css">
<script type="module" src="https://framerusercontent.com/sites/abc/script_main.mjs"></script>
<style data-framer-breakpoint-css>@media (min-width: 1200px) { .hidden-72rtr7 { display: none !important; } }
@media (min-width: 810px) and (max-width: 1199.98px) { .hidden-1n4bd5y { display: none !important; } }
@media (max-width: 809.98px) { .hidden-xyz, .hidden-phone2 { display: none !important; } }</style>
</head><body>
<div id="main" data-framer-hydrate-v2="{}">
  <div class="framer-abc">
    <div class="ssr-variant hidden-1n4bd5y hidden-xyz">
      <h1 class="framer-text">We design calm spaces</h1>
      <p class="framer-text">Read about <a href="about">the studio</a>, see <a href="https://press.example/nine">the press</a>, or <a href="#team">meet the team</a>.</p>
      <p class="framer-text">Write to <a href="mailto:hello@studio.example">hello@studio.example</a>.</p>
      <img src="https://framerusercontent.com/images/hero.jpg?scale-down-to=512" srcset="https://framerusercontent.com/images/hero.jpg?scale-down-to=512 512w, https://framerusercontent.com/images/hero.jpg?scale-down-to=2048 2048w, https://framerusercontent.com/images/hero.jpg 4000w" alt="A quiet reading room">
      <h2 class="framer-text">Recent work</h2>
      <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/assets/lake-house.jpg" alt="The lake house">
      <img srcset="/assets/tower-1x.jpg 1x, /assets/tower-2x.jpg 2x" alt="The tower">
    </div>
    <div class="ssr-variant hidden-72rtr7 hidden-xyz">
      <h1 class="framer-text">We design calm spaces</h1>
      <p class="framer-text">The tablet copy.</p>
    </div>
    <div class="ssr-variant hidden-72rtr7 hidden-1n4bd5y">
      <p class="framer-text">The phone copy.</p>
    </div>
    <div class="ssr-variant hidden-1n4bd5y hidden-phone2"><p class="framer-text">Projects from $40,000.</p></div>
    <div class="ssr-variant hidden-72rtr7"><p class="framer-text">Projects (small screens).</p></div>
    <div hidden>Only for the cookie banner.<textarea></div><div>Its form.</textarea><script>"</div>"</script><span>Banner</span></div><h3>Kept after a hidden box.</h3>
    <div><p hidden>A hidden paragraph's end left out.</div><p>Kept after the box.</p>
    <section><div hidden>A box whose end is left out.<span>Its words.</section><p>Kept after the section.</p>
    <div style="display:none">Stray <b>ends</abbr></i> are nothing.</div><p>Kept after a stray end.</p>
    <div hidden style="display: block">Shown by its own style.</div>
    <div hidden style="display: /* left out */">Hidden with an empty display.</div><div style="display:none /* on purpose */">Hidden with a note.</div>
    <p>A paragraph<section hidden>its banner</p>more of the banner</section><p>Kept after the banner.</p>
    <div style="display: none"><p>Never shown.</p></div>
    <span aria-hidden="true">Shown, though not read aloud</span>
  </div>
</div>
</body></html>`;

describe('reading a published web page (#5395)', () => {
  it('keeps a Framer page’s visible text once, its links where they went, and its pictures to download', async () => {
    // Its stylesheet fetched with it, as Import fetches every one a page links to.
    const r = await readWebPage(FRAMER, 'https://studio.example/work/', {}, undefined, {
      'https://framerusercontent.com/sites/abc/styles.css': '.ssr-variant { display: contents } .framer-text { margin: 0 }'
    });
    expect(r.kind).toBe('web-page');
    expect(r.label).toBe('studio.example/work');
    expect(r.pictures).toEqual({ kind: 'none', place: 'the page' });
    expect(r.posts).toEqual([]);
    expect(r.pages).toHaveLength(1);
    const page = r.pages![0];
    expect(page).toMatchObject({
      title: 'Studio Nine | Work',
      slug: 'work',
      draft: true,
      seo: { description: 'Calm spaces for busy people.' }
    });
    // No old address of its own: it is a new page, not the old site moved here.
    expect(page.oldPath).toBeUndefined();
    expect(page.frontPage).toBeUndefined();
    const text = richTextToPlain(page.body);
    // The first copy of the design alone, and nothing a browser never shows.
    expect(text.match(/We design calm spaces/g)).toHaveLength(1);
    expect(text).toContain('Recent work');
    // The second part beside the first: its large screen's copy, not its small screens'.
    expect(text).toContain('Projects from $40,000.');
    expect(text).not.toMatch(/tablet copy|phone copy|small screens|cookie banner|Never shown/);
    // A paragraph after a hidden one whose end tag is left out, and what is only hidden from screen readers, are shown.
    expect(text).toContain('Kept after a hidden box.');
    expect(text).not.toMatch(/cookie banner|Its form|Banner|A box whose end|Its words|Stray|are nothing/);
    // A browser ends a hidden element at the end of one around it, and ignores an end tag of nothing open.
    expect(text).toContain('Kept after the section.');
    expect(text).toContain('Kept after a stray end.');
    expect(text).toContain('Shown by its own style.');
    expect(text).not.toMatch(/Hidden with|its banner/);
    expect(text).not.toContain('more of the banner');
    expect(text).toContain('Kept after the banner.');
    // A paragraph's end may be left out, so where a hidden one ends can't be told: it is read, never what follows lost.
    expect(text).toMatch(/A hidden paragraph's end left out\.[\s\S]*Kept after the box\./);
    expect(text).toContain('Shown, though not read aloud');
    // Links: the old site's other pages and other sites as they were, an email address kept, a place on this page as words.
    const links = linksIn(page.body);
    expect(links).toEqual(
      expect.arrayContaining([
        // From the folder it was fetched from (`/work/`), not the site's top.
        { text: 'the studio', link: { type: 'url', target: 'https://studio.example/work/about' } },
        { text: 'the press', link: { type: 'url', target: 'https://press.example/nine' } },
        { text: 'hello@studio.example', link: { type: 'email', target: 'hello@studio.example' } }
      ])
    );
    expect(links.some((l) => l.text === 'meet the team')).toBe(false);
    expect(text).toContain('meet the team');
    expect(page.notes.join(' ')).toMatch(/“#team” was left as plain words: the imported page has no section to go to/);
    // Each picture once, at the address a browser shows it from, offered for downloading.
    // The hero at the narrowest candidate a large screen shows sharply, neither its thumbnail nor its largest.
    expect(r.media.map((m) => m.download)).toEqual([
      'https://framerusercontent.com/images/hero.jpg?scale-down-to=2048',
      'https://studio.example/assets/lake-house.jpg',
      'https://studio.example/assets/tower-2x.jpg'
    ]);
    expect(images(page.body)).toEqual(r.media.map((m) => m.key));
    expect(JSON.stringify(page.body)).toContain('A quiet reading room');
    // The old site's scripts and styles don't come.
    expect(r.skipped.join(' ')).toMatch(/1 script: .*1 stylesheet: /);
  });

  it('reads its addresses from its base address, and names a page at a site’s top by its title', async () => {
    // A `<base>` that only says where links open has no address: the next one does, and only the first with one counts.
    const html = `<html><head><title>Riverside Bakery</title><base target="_blank"><base href="https://cdn.riverside.example/v2/"><base href="https://other.example/"></head>
<body><main><p>Our <a href="menu.pdf">menu</a>.</p><img src="img/loaf.jpg" alt="A loaf"></main></body></html>`;
    const r = await readWebPage(html, 'https://riverside.example/', {});
    expect(r.pages![0].slug).toBe('');
    expect(r.pages![0].title).toBe('Riverside Bakery');
    expect(r.media.map((m) => m.download)).toEqual(['https://cdn.riverside.example/v2/img/loaf.jpg']);
    expect(linksIn(r.pages![0].body)).toEqual([
      { text: 'menu', link: { type: 'url', target: 'https://cdn.riverside.example/v2/menu.pdf' } }
    ]);
    // With no title, it is named by its first heading.
    const untitled = await readWebPage(
      '<html><body><h1>Opening hours</h1><p>Daily.</p></body></html>',
      'https://riverside.example/hours',
      {}
    );
    expect(untitled.pages![0]).toMatchObject({ title: 'Opening hours', slug: 'hours' });
    // An empty one is the page's own address.
    const own = await readWebPage(
      '<html><head><base href=""><base href="https://cdn.riverside.example/"></head><body><p><a href="menu">Menu</a></p></body></html>',
      'https://riverside.example/visit/today',
      {}
    );
    expect(linksIn(own.pages![0].body)).toEqual([{ text: 'Menu', link: { type: 'url', target: 'https://riverside.example/visit/menu' } }]);
  });

  it('refuses a page a script draws, with nothing in its HTML to import', async () => {
    const shell = `<!doctype html><html><head><title>Studio Nine</title><script type="module" src="/assets/index-4f2a.js"></script></head>
<body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript></body></html>`;
    await expect(readWebPage(shell, 'https://app.studio.example/', {})).rejects.toThrow(`app.studio.example ${EMPTY_PAGE}`);
    // Its title alone, or a heading with no words, is nothing to import either.
    await expect(readWebPage('<html><body><div id="__next"><h1> </h1></div></body></html>', 'https://x.example/a', {})).rejects.toThrow(
      EMPTY_PAGE
    );
    // Nor is a script's word that it is loading, the page's only words; a page that only asks to wait is a page.
    await expect(
      readWebPage('<html><body><main id="root"><p role="status">Loading…</p></main></body></html>', 'https://x.example/a', {})
    ).rejects.toThrow(EMPTY_PAGE);
    // A page that only asks to wait is a page: only a word that it is loading is a script's.
    const wait = await readWebPage('<html><body><p>Please wait!</p></body></html>', 'https://x.example/a', {});
    expect(richTextToPlain(wait.pages![0].body)).toBe('Please wait!');
    // A page of pictures alone has something to import.
    const pictures = await readWebPage('<html><body><img src="/a.jpg" alt=""></body></html>', 'https://x.example/gallery', {});
    expect(pictures.media).toHaveLength(1);
    expect(images(pictures.pages![0].body)).toEqual([pictures.media[0].key]);
  });

  it('brings at most so many pictures, and says how many were left out', async () => {
    const many = Array.from({ length: MAX_PAGE_PICTURES + 3 }, (_, i) => `<img src="/p/${i}.jpg" alt="">`).join('');
    const r = await readWebPage(`<html><body><p>Gallery</p>${many}</body></html>`, 'https://x.example/g', {});
    expect(r.media).toHaveLength(MAX_PAGE_PICTURES);
    expect(r.pages![0].notes.join(' ')).toContain(`Left out 3 pictures past the first ${MAX_PAGE_PICTURES}`);
    expect(MAX_PAGE_PICTURES).toBe(60);
    // A picture named twice, by http:// and https://, or with and without a place in it, is one picture of them.
    const twice = Array.from(
      { length: MAX_PAGE_PICTURES },
      (_, i) => `<img src="http://x.com/p/${i}.jpg" alt=""><img src="https://x.com/p/${i}.jpg#top" alt="">`
    ).join('');
    const same = await readWebPage(`<html><body><p>Gallery</p>${twice}</body></html>`, 'https://x.com/g', {});
    expect(new Set(same.media.map((m) => m.download)).size).toBe(MAX_PAGE_PICTURES);
    // Each place it is shown keeps it.
    expect(images(same.pages![0].body)).toHaveLength(MAX_PAGE_PICTURES * 2);
    expect(same.pages![0].notes.join(' ')).not.toContain('Left out');
  });

  it('chooses the address a browser shows a picture from', () => {
    expect(pictureAddress({ src: 'a.jpg', alt: '' })).toBe('a.jpg');
    expect(pictureAddress({ src: 'placeholder.gif', lazy: 'real.jpg', alt: '' })).toBe('real.jpg');
    expect(pictureAddress({ src: 'data:image/gif;base64,AA', srcset: 'a.jpg 400w, b.jpg 1600w, c.jpg 800w', alt: '' })).toBe('b.jpg');
    expect(pictureAddress({ src: '', srcset: 'a.jpg, b.jpg 2x', alt: '' })).toBe('b.jpg');
    expect(pictureAddress({ src: 'data:image/png;base64,AA', alt: '' })).toBeNull();
    // Its candidates over its thumbnail: the narrowest a large screen shows sharply, never the largest kept.
    expect(pictureAddress({ src: 'thumb.jpg', srcset: 'full.jpg 1600w, huge.jpg 4000w, small.jpg 400w', alt: '' })).toBe('full.jpg');
    expect(pictureAddress({ src: '', srcset: 'a.jpg 400w, b.jpg 800w', alt: '' })).toBe('b.jpg');
    // As a browser shows it once a lazy-loading script has run: the script's address in place of `src`, its candidates
    // in place of `srcset`, each only where it gives one.
    expect(pictureAddress({ src: 'placeholder.jpg', lazy: 'hero.jpg', alt: '' })).toBe('hero.jpg');
    expect(pictureAddress({ src: 'thumb.jpg', lazySrcset: 'big.jpg 1600w, huge.jpg 3000w', alt: '' })).toBe('big.jpg');
    expect(pictureAddress({ src: 'p.gif', lazy: 'hero.jpg', lazySrcset: 'hero-2x.jpg 2x', alt: '' })).toBe('hero-2x.jpg');
    expect(pictureAddress({ src: 'p.gif', srcset: 'large.jpg 1600w', lazy: 'hero.jpg', alt: '' })).toBe('large.jpg');
    // Never an address that isn't on the web: what the page's own candidates give is taken instead.
    expect(pictureAddress({ src: '', srcset: '/large.jpg 1600w', lazy: 'blob:https://x.example/1', alt: '' })).toBe('/large.jpg');
    expect(pictureAddress({ src: 'blob:https://x.example/1', alt: '' })).toBeNull();
    expect(pictureAddress({ src: '/kept.jpg', lazy: 'http://[', alt: '' })).toBe('/kept.jpg');
    // Its own address is the `1x` candidate only where no candidate is.
    expect(pictureAddress({ src: 'fallback.jpg', srcset: 'desktop.jpg 1x', alt: '' })).toBe('desktop.jpg');
    expect(pictureAddress({ src: 'a.jpg', srcset: 'b.jpg 2x', alt: '' })).toBe('b.jpg');
    expect(pictureAddress({ src: 'a.jpg', srcset: 'a-small.jpg 0.5x', alt: '' })).toBe('a.jpg');
    // An address may hold commas: it runs to the first space.
    expect(pictureAddress({ src: '', srcset: '/small.jpg 480w,/hero.jpg?crop=0,0,100,100 1600w', alt: '' })).toBe(
      '/hero.jpg?crop=0,0,100,100'
    );
    expect(srcsetCandidates('/small.jpg 480w,/hero.jpg?crop=0,0,100,100 1600w')).toEqual([
      { url: '/small.jpg', w: 480 },
      { url: '/hero.jpg?crop=0,0,100,100', w: 1600 }
    ]);
    expect(shownAddress('https://studio.example/')).toBe('studio.example');
  });

  it('reads what a page’s own stylesheet hides on a large screen, and hides nothing without one', async () => {
    // Whether an element of `classes` is hidden by the stylesheet `css`.
    // Each inside a query of the screen's width that holds, as a hiding rule must be.
    const hides = (css: string, classes: string, attrs = '') =>
      displayBy(displayRules(`<style${attrs}>@media (min-width: 1px) { ${css} }</style>`))(new Set(classes.split(' ')))?.none ?? false;
    expect(
      displayRules(FRAMER, new URL('https://studio.example/work/'), { 'https://framerusercontent.com/sites/abc/styles.css': '' })
        .rules.filter((r) => r.none)
        .map((r) => r.classes)
    ).toEqual([['hidden-72rtr7']]);
    // Every rule of a block, minified, another declaration before `display`, a selector of several classes, and space
    // inside a query's brackets.
    const block =
      '@media screen and ( min-width: 1200px ){.a{display:none!important}.b{color:red;display:none}.ssr-variant.c{display:none}}';
    expect(['a', 'b', 'c ssr-variant', 'c'].map((c) => hides(block, c))).toEqual([true, true, true, false]);
    // Never for another width, another kind of screen, print, `@supports`, nor a stylesheet commented out, in a script,
    // in a template, or only in an attribute's words.
    expect(hides('@media (orientation: portrait) { .a { display: none } } @media print { .a { display: none } }', 'a')).toBe(false);
    expect(hides('@media (max-width: 809.98px) { .a { display: none } }', 'a')).toBe(false);
    expect(hides('.a { display: none }', 'a', ' media="print"')).toBe(false);
    expect(hides('@supports not (display: block) { .a { display: none } }', 'a')).toBe(false);
    const sheet = (html: string) =>
      displayBy(displayRules(html.replaceAll('.a { display: none }', '@media (min-width: 1px) { .a { display: none } }')))(new Set(['a']))
        ?.none ?? false;
    expect(sheet('<!-- <style>.a { display: none }</style> -->')).toBe(false);
    expect(sheet('<script>const css = "<style>.a { display: none }</style>";</script>')).toBe(false);
    expect(sheet('<template><template></template><style>.a { display: none }</style></template>')).toBe(false);
    expect(sheet('<div data-preview="<style>.a { display: none }</style>"></div>')).toBe(false);
    // A script's words that look like a comment's start hide no stylesheet after it.
    expect(sheet("<script>const open = '<!--';</script><style>.a { display: none }</style>")).toBe(true);
    // Nor does a rule hide from the top of a stylesheet.
    expect(displayBy(displayRules('<style>.a { display: none }</style>'))(new Set(['a']))).toBeNull();
    // Nor by what a string holds: its braces and words are no rule's.
    expect(hides('.q::before { content: "{" } @media (min-width: 1200px) { .a { display: none } }', 'a')).toBe(true);
    expect(hides('.a { --note: ";display:none"; }', 'a')).toBe(false);
    // The rule that wins, as a browser decides: the later one, an `!important` one over it, one of more classes over it.
    expect(hides('.a { display: none } .a { display: block }', 'a')).toBe(false);
    expect(hides('.a { display: none !important } .a { display: block }', 'a')).toBe(true);
    expect(hides('.a { display: block !important; display: none }', 'a')).toBe(false);
    expect(hides('.a.desktop { display: block } .a { display: none }', 'a desktop')).toBe(false);
    expect(hides('.a.desktop { display: block } .a { display: none }', 'a')).toBe(true);
    // A value of any words shows it; only `none` hides it.
    expect(hides('.a { display: none; display: inline flex }', 'a')).toBe(false);
    expect(hides('.a { display: none; display: var(--shown, block) }', 'a')).toBe(false);
    // Selectors of anything but classes, a rule holding rules, a selector list's brackets, and a rule or block left open
    // at the end are left alone.
    expect(hides('div.a, .b > .c, #d { display: none }', 'a')).toBe(false);
    expect(hides('.a { .b { color: red; display: none } }', 'a')).toBe(false);
    expect(hides(':not(.a, .b, .c) { display: none }', 'b')).toBe(false);
    expect(displayBy(displayRules('<style>@media (min-width: 1px) { .a { display: none </style>'))(new Set(['a']))).toBeNull();
    expect(displayBy(displayRules('<style>@media (min-width: 1200px) { .a { display: none }</style>'))(new Set(['a']))).toBeNull();
    // Without a stylesheet saying which copy is a large screen's, every copy is kept: none is guessed away.
    const r = await readWebPage(
      '<html><body><div class="ssr-variant hidden-a"><p>One copy.</p></div><div class="ssr-variant hidden-b"><p>Another copy.</p></div></body></html>',
      'https://x.com/p',
      {}
    );
    expect(richTextToPlain(r.pages![0].body)).toMatch(/One copy\.[\s\S]*Another copy\./);
    // With one, an element is left out only with every class of a selector it hides.
    const both = await readWebPage(
      '<html><head><style>@media (min-width: 1200px) { .ssr-variant.hidden-a { display: none } }</style></head><body><div class="ssr-variant hidden-a"><p>Small screens.</p></div><div class="hidden-a"><p>Not a copy.</p></div></body></html>',
      'https://x.com/p',
      {}
    );
    expect(richTextToPlain(both.pages![0].body)).not.toContain('Small screens.');
    expect(richTextToPlain(both.pages![0].body)).toContain('Not a copy.');
    // A stylesheet hides only by a screen size's rule, as WordPress's `hide-desktop` does: one that hides from the top a
    // script often shows again, and is kept.
    const other = await readWebPage(
      '<html><head><style>.promo { display: none } @media (min-width: 769px) { .hide-desktop { display: none } }</style></head><body><div class="promo"><p>A promotion.</p></div><div class="hide-desktop"><p>The phone menu.</p></div></body></html>',
      'https://x.com/p',
      {}
    );
    expect(richTextToPlain(other.pages![0].body)).toContain('A promotion.');
    expect(richTextToPlain(other.pages![0].body)).not.toContain('The phone menu.');
    // A rule that only shows an element wins over its own style as any other does.
    const shown = await readWebPage(
      '<html><head><style>.reveal { display: block !important }</style></head><body><div class="reveal" style="display:none"><p>Shown.</p></div></body></html>',
      'https://x.com/p',
      {}
    );
    expect(richTextToPlain(shown.pages![0].body)).toBe('Shown.');
    // A rule hiding whatever the width is no rule here, never one that shows: a screen size's rule still hides, and so
    // does `hidden`.
    const kept = (css: string, body: string, attrs = '') =>
      readWebPage(`<html><head><style${attrs}>${css}</style></head><body>${body}<p>Kept.</p></body></html>`, 'https://x.com/p', {}).then(
        (r) => richTextToPlain(r.pages![0].body)
      );
    expect(
      await kept('@media (min-width: 769px) { .phone { display: none } } .phone { display: none }', '<div class="phone">Phone.</div>')
    ).not.toContain('Phone.');
    expect(await kept('.closed { display: none !important }', '<div class="closed" hidden>Closed.</div>')).not.toContain('Closed.');
    // Only a query asking the screen's width makes a hiding rule a screen size's, on the stylesheet or around the rule.
    expect(await kept('@media screen { .answer { display: none } }', '<div class="answer">An answer.</div>')).toContain('An answer.');
    expect(await kept('@media screen, (max-width: 767px) { .answer { display: none } }', '<div class="answer">An answer.</div>')).toContain(
      'An answer.'
    );
    // A rule this reader can't match that may show an element keeps it: unless only the hiding rule is `!important`.
    const scoped = '@media (min-width: 1200px) { .x { display: none IMPORTANT } } .menu .x:hover { display: block }';
    expect(await kept(scoped.replace('IMPORTANT', ''), '<div class="menu"><div class="x">An item.</div></div>')).toContain('An item.');
    expect(await kept(scoped.replace('IMPORTANT', '!important'), '<div class="menu"><div class="x">An item.</div></div>')).not.toContain(
      'An item.'
    );
    expect(await kept('.phone { display: none }', '<div class="phone">Phone.</div>', ' media="(min-width: 769px)"')).not.toContain(
      'Phone.'
    );
    // An element's style read past its comments and strings.
    expect(await kept('', '<div style=\'display:none; --label:"/*"; display:block\'>Shown.</div>')).toContain('Shown.');
    // A stylesheet the page links to, by its address from the page's own.
    const linked = await readWebPage(
      '<html><head><link rel="stylesheet" href="css/a.css"></head><body><div class="hidden-x"><p>A copy.</p></div><p>Kept.</p></body></html>',
      'https://x.com/work/p',
      {},
      undefined,
      { 'https://x.com/work/css/a.css': '@media (min-width: 1200px) { .hidden-x { display: none } }' }
    );
    expect(richTextToPlain(linked.pages![0].body)).toBe('Kept.');
    expect(
      linkedStyles(
        `<link rel="stylesheet" href="/a.css#x"><link rel="stylesheet" media="print" href="/p.css"><link rel="alternate stylesheet" href="/b.css"><link rel="stylesheet" href="javascript:x"><link rel=stylesheet href="/a.css">${Array.from({ length: 9 }, (_, i) => `<link rel="stylesheet" href="/s${i}.css">`).join('')}`,
        'https://x.com/p'
      )
    ).toEqual(['https://x.com/a.css', ...Array.from({ length: 9 }, (_, i) => `https://x.com/s${i}.css`)]);
    // Past one more than are fetched, no more are looked for.
    expect(
      linkedStyles(Array.from({ length: 500 }, (_, i) => `<link rel="stylesheet" href="/s${i}.css">`).join(''), 'https://x.com/p')
    ).toHaveLength(13);
    // The same sheet linked for print and then for a screen is read for the screen.
    expect(
      linkedStyles(
        '<link rel="stylesheet" media="print" href="/s.css"><link rel="stylesheet" media="screen" href="/s.css">',
        'https://x.com/p'
      )
    ).toEqual(['https://x.com/s.css']);
    // Nor is one address resolved again and again from a long base.
    const long = `<base href="https://x.com/${'a/'.repeat(1000)}">${'<link rel="stylesheet" href="a.css">'.repeat(50_000)}`;
    const started = performance.now();
    expect(linkedStyles(long, 'https://x.com/p')).toEqual([`https://x.com/${'a/'.repeat(1000)}a.css`]);
    expect(performance.now() - started).toBeLessThan(1000);
    // Nothing hides unless every stylesheet a large screen reads was read, none importing another: one not read might
    // show it again.
    const read = (head: string, styles: Record<string, string>) =>
      readWebPage(
        `<html><head>${head}</head><body><div class="hidden-x"><p>A copy.</p></div><p>Kept.</p></body></html>`,
        'https://x.com/p',
        {},
        undefined,
        styles
      ).then((r) => richTextToPlain(r.pages![0].body));
    const rule = '@media (min-width: 1200px) { .hidden-x { display: none } }';
    expect(
      await read('<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css">', { 'https://x.com/a.css': rule })
    ).toContain('A copy.');
    expect(
      await read('<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css" media="print">', {
        'https://x.com/a.css': rule
      })
    ).toBe('Kept.');
    expect(await read(`<style>@import url("/more.css"); ${rule}</style>`, {})).toContain('A copy.');
    // An element's own style wins over a stylesheet rule that isn't `!important`, and loses to one that is.
    const own = (style: string) =>
      readWebPage(
        `<html><head><style>@media (min-width: 1200px) { .hidden-a { display: none ${style} } }</style></head><body><p>Kept.</p><div class="ssr-variant hidden-a" style="display: contents"><p>A copy.</p></div></body></html>`,
        'https://x.com/p',
        {}
      ).then((r) => richTextToPlain(r.pages![0].body));
    expect(await own('')).toContain('A copy.');
    expect(await own('!important')).not.toContain('A copy.');
    // Its text is its `<main>` only when it has the one a browser shows; else its body, where each is judged.
    const views = await readWebPage(
      '<html><body><main hidden><p>An inactive view.</p></main><main><p>The live view.</p></main></body></html>',
      'https://x.com/p',
      {}
    );
    expect(richTextToPlain(views.pages![0].body)).toBe('The live view.');
    // A rule this reader can't tell applies, or picks an element by its id, may show it: it is kept. One that shows a part
    // of it (`::before`) doesn't.
    const hide = '@media (min-width: 1200px) { .phone { display: none } }';
    const phone = '<div class="phone" id="shell"><p>Phone.</p></div>';
    expect(await kept(`${hide} #shell { display: block }`, phone)).toContain('Phone.');
    expect(await kept(`${hide} @media (min-width: 60em) { .phone { display: block } }`, phone)).toContain('Phone.');
    expect(await kept(`${hide} @supports (display: grid) { .phone { display: block } }`, phone)).toContain('Phone.');
    expect(await kept(`${hide} .phone::before { display: block }`, phone)).not.toContain('Phone.');
    // Of several `<main>`s, which a screen shows is told apart as everything else in the page is: with a stylesheet not
    // read, both are kept.
    const mains = await readWebPage(
      `<html><head><link rel="stylesheet" href="/fonts.css"><style>${hide}</style></head><body><main class="phone"><p>Phone only.</p></main><main><p>Desktop only.</p></main></body></html>`,
      'https://x.com/p',
      {}
    );
    expect(richTextToPlain(mains.pages![0].body)).toMatch(/Phone only\.[\s\S]*Desktop only\./);
    // A hidden sole `<main>` is no page's text, and of several, any navigation inside them is kept.
    const sole = await readWebPage(
      '<html><body><main hidden><p>Inactive.</p></main><article><p>Visible publication.</p></article></body></html>',
      'https://x.com/p',
      {}
    );
    expect(richTextToPlain(sole.pages![0].body)).toBe('Visible publication.');
    const navs = await readWebPage(
      '<html><body><main hidden><p>Old.</p></main><main><p>Report.</p><nav><a href="/research">Research</a></nav></main></body></html>',
      'https://x.com/p',
      {}
    );
    expect(richTextToPlain(navs.pages![0].body)).toMatch(/Report\.[\s\S]*Research/);
    // A query list that holds for certain by one of its widths holds, whatever else it asks.
    expect(
      await kept(
        '@media (min-width: 1200px), (orientation: landscape) { .notice { display: block !important } }',
        '<section class="notice" style="display:none">Desktop offer.</section>'
      )
    ).toContain('Desktop offer.');
    // An element picked by its id alone may be shown by a rule this reader can't match, whatever its own style.
    const byId = await readWebPage(
      '<html><head><style>#content { display: block !important }</style></head><body><main id="content" style="display:none"><p>Article.</p></main><aside><p>Sidebar.</p></aside></body></html>',
      'https://x.com/p',
      {}
    );
    expect(richTextToPlain(byId.pages![0].body)).toBe('Article.');
    // A show rule's element is the one its last compound picks, whatever its attribute conditions.
    expect(await kept(`${hide} .phone[data-layout=desktop]:first-child { display: block }`, phone)).toContain('Phone.');
    // Nor one inside something it doesn't show.
    const wrapped = await readWebPage(
      '<html><head><style>@media (max-width: 809px) { .desk { display: none } } @media (min-width: 810px) { .phone { display: none } }</style></head><body><div class="phone"><main><p>The phone view.</p></main></div><div class="desk"><main><p>The desktop view.</p></main></div></body></html>',
      'https://x.com/p',
      {}
    );
    expect(richTextToPlain(wrapped.pages![0].body)).toBe('The desktop view.');
  });
});

describe('knowing a page read by its address again (#5617)', () => {
  it('knows it by the origin and the path and query it was fetched from, never its fragment', async () => {
    const read = async (url: string) => {
      const r = await readWebPage('<html><body><p>Words.</p></body></html>', url, {});
      return { siteKey: r.siteKey, postId: r.pages![0].postId };
    };
    expect(await read('https://Studio.Example/work/Lake?view=plans#top')).toEqual({
      siteKey: 'web:https://studio.example',
      postId: '/work/Lake?view=plans'
    });
    expect(pageIdentity(new URL('https://studio.example:443/work/lake?'))).toEqual(
      pageIdentity(new URL('https://studio.example/work/lake#a'))
    );
    // A scheme, a port, a trailing slash, a path's capitals or a query may each be a page of its own to the server.
    const base = pageIdentity(new URL('https://studio.example/work/lake'));
    for (const other of [
      'http://studio.example/work/lake',
      'https://studio.example:8443/work/lake',
      'https://studio.example/work/lake/',
      'https://studio.example/work/Lake',
      'https://studio.example/work/lake?view=plans'
    ])
      expect(pageIdentity(new URL(other)), other).not.toEqual(base);
  });
});

describe('reading the text a browser shows of malformed HTML (#5561)', () => {
  const read = async (html: string) => richTextToPlain((await readWebPage(html, 'https://x.example/a', {})).pages![0].body);

  it('ends an element it leaves out where a browser ends it, so what follows comes in', async () => {
    // An SVG left open ends at the first HTML block after it, and at the end of a table around it.
    expect(await read('<p>a</p><svg>x<p>after the drawing</p>')).toBe('a\n\nafter the drawing');
    expect(await read('<table><caption><svg>foo</table>bar')).toContain('bar');
    // A button left open ends at the end of an element around it: what is after it in the page still comes in.
    expect(await read('<p>x</p><b><button>foo</b>bar<p>after</p>')).toBe('x\n\nbar\n\nafter');
    expect(await read('<div><button>Menu</div><p>Keep</p>')).toBe('Keep');
    // A menu left open ends at a field, and in a table at its next row.
    expect(await read('<p><select><option>One<input>Two</p>')).toBe('Two');
    expect(await read('<table><select><option>A<tr><td>B</td></tr></table>')).toBe('B');
    // A page's own text inside a drawing's foreign object stays the drawing's.
    expect(
      await read(
        '<div><svg><foreignObject><div><textarea></div><p>fake</p></textarea>inner</div><p>still inside</p></foreignObject></svg><p>kept</p></div>'
      )
    ).toBe('kept');
  });

  it('keeps a form’s text, leaving out its controls', async () => {
    const text = await read('<form id="form1"><h1>Opening hours</h1><p>Monday to Friday</p><input name="q"><button>Send</button></form>');
    expect(text).toContain('Opening hours');
    expect(text).toContain('Monday to Friday');
    expect(text).not.toContain('Send');
  });

  it('reads a table’s cells written without their row, and text written in the table outside a cell', async () => {
    expect(await read('<table><td>B</td></table>')).toContain('B');
    // A browser shows the loose text above the table.
    const loose = await readWebPage('<table>A<td>B</td>C</table>', 'https://x.example/a', {});
    expect(loose.pages![0].body).toEqual([
      { type: 'p', spans: [{ text: 'AC' }] },
      expect.objectContaining({ type: 'table', rows: [[[{ text: 'B' }]]] })
    ]);
    // So does a paragraph written into a row, and a row after it is the table's again.
    expect(await read('<table><tr><p>Above</p><td>Cell</td></tr></table>')).toBe('Above\n\nCell');
  });

  it('says a page that shows only what Import leaves out has nothing to bring, not that a script draws it', async () => {
    const drawing = '<!DOCTYPE html><body><table><svg><g>foo</g></svg></table>';
    await expect(readWebPage(drawing, 'https://x.example/a', {})).rejects.toThrow(
      'x.example/a shows only a drawing, which Import leaves out, so it has no text or pictures to bring.'
    );
    // A page of a player alone, or of a form whose only field is hidden, which shows nothing.
    await expect(readWebPage('<video src="/v.mp4"></video>', 'https://x.example/a', {})).rejects.toThrow(
      leftOutPage('an embedded frame or player')
    );
    await expect(readWebPage('<form><input type="hidden" name="t"></form>', 'https://x.example/a', {})).rejects.toThrow(EMPTY_PAGE);
    // One whose only words say it is loading is waiting for a script.
    await expect(readWebPage('<p>Loading…</p><svg></svg>', 'https://x.example/a', {})).rejects.toThrow(EMPTY_PAGE);
    // So is one with a script of its own in the page, though not data for one.
    await expect(
      readWebPage('<body><svg></svg><script>document.body.append("Hours")</script></body>', 'https://x.example/a', {})
    ).rejects.toThrow(EMPTY_PAGE);
    await expect(
      readWebPage('<body><svg></svg><script type="application/ld+json">{}</script></body>', 'https://x.example/a', {})
    ).rejects.toThrow(leftOutPage('a drawing'));
    // A script named in a comment is no script, and one with a `data-type` attribute is still one.
    await expect(readWebPage('<body><svg></svg><!-- <script> --></body>', 'https://x.example/a', {})).rejects.toThrow(
      leftOutPage('a drawing')
    );
    await expect(
      readWebPage(
        '<body><svg></svg><script data-type="application/json">document.body.append("Hours")</script></body>',
        'https://x.example/a',
        {}
      )
    ).rejects.toThrow(EMPTY_PAGE);
    // A hidden element's own text area is text up to its end, whatever it holds.
    expect(await read('<div hidden><textarea/></div><p>Decoy</p></textarea></div><p>Article</p>')).toBe('Article');
    expect(await read('<div hidden><textarea_shell-widget/></div><p>Article</p>')).toBe('Article');
    await expect(readWebPage('<p><button>Go</button><svg></svg><svg></svg></p>', 'https://x.example/a', {})).rejects.toThrow(
      leftOutPage('drawings and a form field or button')
    );
    // A page with scripts may be drawn by them, whatever else it has.
    await expect(
      readWebPage(
        '<html><head><script src="/app.js"></script></head><body><div id="root"><svg></svg></div></body></html>',
        'https://x.example/a',
        {}
      )
    ).rejects.toThrow(EMPTY_PAGE);
    // An SVG sprite's icons, hidden on a large screen by its style or the page's stylesheet, are no drawing the page shows.
    await expect(
      readWebPage(
        '<html><head><style>@media (min-width: 1200px) { .sprite { display: none } }</style></head><body><svg class="sprite"><symbol id="i"></symbol></svg></body></html>',
        'https://x.example/a',
        {}
      )
    ).rejects.toThrow(EMPTY_PAGE);
    await expect(
      readWebPage('<body><svg style="display:none"><symbol id="i"></symbol></svg></body>', 'https://x.example/a', {})
    ).rejects.toThrow(EMPTY_PAGE);
  });
});
