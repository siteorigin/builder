/**
 * The video player as a visitor uses it, in a real browser: nothing loads from the video's host until Play is
 * pressed, the keyboard alone can play it, and focus moves into the player. The editor's variant runs beside the
 * real preview bridge, which the test drives as the editor does: it plays only in Preview, and the way back to Edit
 * drops the player (issue #73). A video file plays in the browser's own player, with its controls or as a muted loop
 * a visitor can pause, which waits to be played for a visitor who asks for reduced motion (#1899). A clip from the
 * site's own Assets loops by itself on a page the server rendered below the root, hydrated as a published site loads
 * it (#4674).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import type { Component } from 'svelte';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VIDEO_HELPER_FILE, VIDEO_JS, VIDEO_PLAYER_FILE, videoPlayerSvelte } from '@generator/video';
import { generateVisitorTextJs } from '@generator/index';
import { IMAGE_SVELTE } from '@generator/runtime-files';
import { createStarterState } from '@catalogue/starters';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://player.test';
const SESSION = 'so-test';
const YT = 'dQw4w9WgXcQ';
const PLAYER = `https://www.youtube-nocookie.com/embed/${YT}?autoplay=1`;
const GEN = '\0gen:';
/** A four-second WebM (VP8, 32×18, one colour): small enough to keep here, and one any Chromium plays. */
const CLIP = Buffer.from(
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAWUEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggE0TbuMU6uEHFO7a1OsggV+7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjMuMTYuMTAwV0GNTGF2ZjYzLjE2LjEwMESJiECvQAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYgcPp1mEGXYr5yBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAX14QDgkLCBILqBEpqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn/HNzoGPAgGfImkWjh0VOQ09ERVJEh41MYXZmNjMuMTYuMTAwc3PWY8CLY8WIHD6dZhBl2K9nyKFFo4dFTkNPREVSRIeUTGF2YzYzLjI0LjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjA0LjAwMDAwMDAwMAAfQ7Z1Q8PngQCjvYEAAIAQAwCdASogABIAAEcIhYWIhYSIAgICdaoD+AP6AghZDL0A/vnnA//Cy1s0wZ/4WZ/+K1h1nF/4nECjlYEAZACxAQABEBAAGAAYWC/0AAhwAKOVgQDIALEBAAEQEAAYABhYL/QACHAAo5WBASwAsQEAARAQABgAGFgv9AAIcACjlYEBkACxAQABEBAAGAAYWC/0AAhwAKOVgQH0ALEBAAEQEAAYABhYL/QACHAAo5WBAlgAsQEAARAQABgAGFgv9AAIcACjlYECvACxAQABEBAUYABhYL/QACHAAKOVgQMgALEBAAEQEAAYABhYL/QACHAAo5WBA4QAsQEAARAQABgAGFgv9AAIcACjlYED6ACxAQABEBAAGAAYWC/0AAhwAKOVgQRMALEBAAEQEAAYABhYL/QACHAAo5WBBLAAsQEAARAQABgAGFgv9AAIcACjlYEFFACxAQABEBAAGAAYWC/0AAhwAKOVgQV4ALEBAAEQEAAYABhYL/QACHAAo5WBBdwAsQEAARAQABgAGFgv9AAIcACjlYEGQACxAQABEBAAGAAYWC/0AAhwAKOVgQakALEBAAEQEAAYABhYL/QACHAAo5WBBwgAsQEAARAQFGAAYWC/0AAhwACjlYEHbACxAQABEBAAGAAYWC/0AAhwAKOVgQfQALEBAAEQEAAYABhYL/QACHAAo5WBCDQAsQEAARAQABgAGFgv9AAIcACjlYEImACxAQABEBAAGAAYWC/0AAhwAKOVgQj8ALEBAAEQEAAYABhYL/QACHAAo5WBCWAAsQEAARAQABgAGFgv9AAIcACjlYEJxACxAQABEBAAGAAYWC/0AAhwAKOVgQooALEBAAEQEAAYABhYL/QACHAAo5WBCowAsQEAARAQABgAGFgv9AAIcACjlYEK8ACxAQABEBAAGAAYWC/0AAhwAKOVgQtUALEBAAEQEBRgAGFgv9AAIcAAo5WBC7gAsQEAARAQABgAGFgv9AAIcACjlYEMHACxAQABEBAAGAAYWC/0AAhwAKOVgQyAALEBAAEQEAAYABhYL/QACHAAo5WBDOQAsQEAARAQABgAGFgv9AAIcACjlYENSACxAQABEBAAGAAYWC/0AAhwAKOVgQ2sALEBAAEQEAAYABhYL/QACHAAo5WBDhAAsQEAARAQABgAGFgv9AAIcACjlYEOdACxAQABEBAAGAAYWC/0AAhwAKOVgQ7YALEBAAEQEAAYABhYL/QACHAAo5WBDzwAsQEAARAQABgAGFgv9AAIcAAcU7trkbuPs4EAt4r3gQHxggG18IED',
  'base64'
);
/** Where the test serves the clip, as a file host on the web would, and the same bytes as another clip. */
const MEDIA = 'https://media.test';
const CLIP_URL = `${MEDIA}/loop.webm`;
const OTHER_CLIP_URL = `${MEDIA}/other.webm`;
/** SvelteKit's paths, as a site at the root of its domain has them. */
const APP_PATHS = "export const asset = (p) => '/' + p; export const resolve = (p) => p; export const base = '';";

/** A video of the site's own, as a library video is given, and where a page one folder down finds it. */
const SITE_CLIP = '/assets/kiln.webm';
const SUB_PAGE = '/work/';
const SERVED_CLIP = '../assets/kiln.webm';

/** Holds the player's address and title as state, so a test can change them on the mounted player. */
const HARNESS = `<script>
	import Clean from './clean/${VIDEO_PLAYER_FILE}';
	import Dev from './dev/${VIDEO_PLAYER_FILE}';
	let { variant = 'clean', url: first = '', title: firstTitle = '', poster = null, playback: firstPlayback = 'controls' } = $props();
	let url = $state(first);
	let title = $state(firstTitle);
	let playback = $state(firstPlayback);
	window.setVideo = (next) => (url = next);
	window.setPlayback = (next) => (playback = next);
</script>

{#if variant === 'dev'}<Dev {url} {title} {poster} {playback} />{:else}<Clean {url} {title} {poster} {playback} />{/if}
`;

/** Both variants of the player, compiled for the browser into one script that mounts the harness. */
async function bundle(): Promise<string> {
  const files = new Map<string, string>([
    ['Harness.svelte', HARNESS],
    [`clean/${VIDEO_PLAYER_FILE}`, videoPlayerSvelte(false)],
    [`clean/${VIDEO_HELPER_FILE}`, VIDEO_JS],
    [`dev/${VIDEO_PLAYER_FILE}`, videoPlayerSvelte(true)],
    [`dev/${VIDEO_HELPER_FILE}`, VIDEO_JS],
    // The player's own words, as a site in English has them.
    ['clean/visitor-text.js', generateVisitorTextJs(createStarterState('business', 'Test Studio', false))],
    ['dev/visitor-text.js', generateVisitorTextJs(createStarterState('business', 'Test Studio', false))],
    // The poster behind a hosted video's button is the site's own picture helper.
    ['clean/Image.svelte', IMAGE_SVELTE],
    ['dev/Image.svelte', IMAGE_SVELTE]
  ]);
  const entry = [
    "import { mount } from 'svelte';",
    "import { hydrate } from 'svelte';",
    `import Harness from ${JSON.stringify(GEN + 'Harness.svelte')};`,
    `import Clean from ${JSON.stringify(GEN + 'clean/' + VIDEO_PLAYER_FILE)};`,
    "window.mountPlayer = (props) => mount(Harness, { target: document.getElementById('app'), props });",
    "window.hydratePlayer = (props) => hydrate(Clean, { target: document.getElementById('app'), props });"
  ].join('\n');
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'player',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths') return '\0$app/paths';
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0$app/paths') return APP_PATHS;
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          const code = path.endsWith('.svelte')
            ? compile(source, { filename: path, generate: 'client', runes: true, css: 'injected' }).js.code
            : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The player did not bundle');
  return chunk.code;
}

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

/**
 * The clean player rendered on the server for a page one folder below the site's root, hydration markers and all, as
 * a published site ships it: SvelteKit's `asset()` gives the server a path relative to that page.
 */
async function serverPlayer(props: Record<string, unknown>): Promise<string> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'video-player-browser-'));
  roots.push(dir);
  const paths = join(dir, 'app-paths.js');
  writeFileSync(paths, "export const asset = (p) => '../' + p; export const resolve = (p) => p; export const base = '..';\n");
  const files = new Map<string, string>([
    [VIDEO_PLAYER_FILE, videoPlayerSvelte(false)],
    [VIDEO_HELPER_FILE, VIDEO_JS],
    ['visitor-text.js', generateVisitorTextJs(createStarterState('business', 'Test Studio', false))],
    ['Image.svelte', IMAGE_SVELTE]
  ]);
  for (const [path, source] of files) {
    const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
    writeFileSync(
      join(dir, path.endsWith('.svelte') ? `${path}.js` : path),
      code.replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1').replace(/(["'])\$app\/paths\1/g, JSON.stringify(paths))
    );
  }
  const Player = (await import(/* @vite-ignore */ join(dir, `${VIDEO_PLAYER_FILE}.js`))).default as Component<Record<string, unknown>>;
  return render(Player, { props }).body;
}

describe.skipIf(!browserInstalled)('the video player in a browser', () => {
  let browser: Browser;
  let script: string;
  beforeAll(async () => {
    script = await bundle();
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  interface Opened {
    page: Page;
    /** The document the player is in: the page itself, or the preview frame inside the editor. */
    site: Frame;
    /** Every request made to a video host so far. */
    hosts: string[];
    /** Every request the site made for a video file of its own. */
    clips: string[];
  }

  /**
   * The player mounted with these properties. `editor` puts the site in a frame of a stand-in editor, with the real
   * preview bridge (unless `bridgeLater`, which leaves it out until `startBridge`). `served` renders the clean player on
   * the server for a page one folder down and hydrates that markup there, as a published site loads it.
   */
  async function open(
    variant: 'clean' | 'dev',
    props: Record<string, unknown>,
    opts: { editor?: boolean; bridgeLater?: boolean; reducedMotion?: boolean; served?: boolean } = {}
  ): Promise<Opened> {
    const page = await browser.newPage();
    if (opts.reducedMotion) await page.emulateMedia({ reducedMotion: 'reduce' });
    const hosts: string[] = [];
    const clips: string[] = [];
    // The server's markup hydrates from the page's own script, as a published page loads it, with no press from the test.
    // Before it does, the page marks the server's clip and records every write to a `src`.
    const markup = opts.served ? await serverPlayer(props) : '';
    const hydrating = opts.served
      ? `<script>
        window.srcWrites = [];
        document.querySelector('#app video').dataset.server = '';
        new MutationObserver((records) => records.forEach((r) => window.srcWrites.push(r.target.getAttribute('src'))))
          .observe(document.getElementById('app'), { subtree: true, attributes: true, attributeFilter: ['src'] });
      </script><script type="module" src="/app.js"></script><script type="module">
        window.hydratePlayer(${JSON.stringify(props)});
        window.hydrated = true;
      </script>`
      : '';
    const site = `<!doctype html><html><head></head><body><p><a href="#">Before</a></p><div id="app">${markup}</div>${hydrating}</body></html>`;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === ORIGIN) {
        if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script });
        if (url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
        if (url.pathname === '/site') return route.fulfill({ contentType: 'text/html', body: site });
        if (url.pathname === SITE_CLIP) {
          clips.push(url.pathname);
          return route.fulfill({ contentType: 'video/webm', body: CLIP });
        }
        if (url.pathname.startsWith('/assets/'))
          return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"/>' });
        return route.fulfill({
          contentType: 'text/html',
          body: opts.editor
            ? `<!doctype html><title>Editor</title><iframe name="${SESSION}" src="/site" style="width:800px;height:600px;border:0"></iframe>`
            : site
        });
      }
      if (url.origin === MEDIA) {
        clips.push(url.pathname);
        return route.fulfill({ contentType: 'video/webm', body: CLIP });
      }
      hosts.push(route.request().url());
      // The host's player, stood in for: no test reaches the real YouTube or Vimeo.
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Player</title><button>Pause</button>' });
    });
    await page.goto(`${ORIGIN}${opts.served ? SUB_PAGE : '/'}`);
    const frame = opts.editor ? await waitForFrame(page) : page.mainFrame();
    if (opts.served) await frame.waitForFunction('window.hydrated === true');
    else {
      await frame.addScriptTag({ url: '/app.js', type: 'module' });
      await frame.waitForFunction('typeof window.mountPlayer === "function"');
      await frame.evaluate(`window.mountPlayer(${JSON.stringify({ variant, ...props })})`);
    }
    const opened = { page, site: frame, hosts, clips };
    if (opts.editor && !opts.bridgeLater) await startBridge(opened);
    return opened;
  }

  async function waitForFrame(page: Page): Promise<Frame> {
    await expect.poll(() => page.frame({ name: SESSION })?.url()).toBe(`${ORIGIN}/site`);
    const frame = page.frame({ name: SESSION })!;
    await frame.waitForLoadState();
    return frame;
  }

  /** Loads the preview bridge into the site, which starts it in Edit. */
  async function startBridge({ site }: Opened) {
    await site.addScriptTag({ url: '/bridge.js', type: 'module' });
    await site.waitForFunction('window.__siteoriginBridge === true && document.documentElement.hasAttribute("data-so-editing")');
  }

  /** Switches the preview between Edit and Preview, as the editor does. */
  async function mode({ page, site }: Opened, to: 'edit' | 'preview') {
    await page.evaluate(
      `document.querySelector('iframe').contentWindow.postMessage(${JSON.stringify({ protocolVersion: 1, sessionId: SESSION, type: 'mode', payload: { mode: to } })}, '*')`
    );
    await site.waitForFunction(`document.documentElement.hasAttribute('data-so-editing') === ${to === 'edit'}`);
  }

  const active = (site: Frame) =>
    site.evaluate(
      `(() => { const a = document.activeElement; return a ? a.tagName + (a.getAttribute('src') ? ' ' + a.getAttribute('src') : '') : ''; })()`
    );
  const frames = (site: Frame) => site.locator('iframe').count();
  const settle = (site: Frame) => site.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');

  it('plays from the keyboard alone, loading the host only when Play is pressed, with focus moved into the player', async () => {
    const { page, site, hosts } = await open('clean', { url: `https://youtu.be/${YT}`, title: 'Tour of our studio' });
    try {
      expect(await frames(site)).toBe(0);
      const button = site.getByRole('button', { name: /Play video\s*Tour of our studio\s*Loads the player from YouTube/ });
      await expect.poll(() => button.count()).toBe(1);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      expect(await active(site)).toBe('BUTTON');
      expect(hosts).toEqual([]);
      await page.keyboard.press('Enter');
      await expect.poll(() => frames(site)).toBe(1);
      const frame = site.locator('iframe');
      expect(await frame.getAttribute('src')).toBe(PLAYER);
      expect(await frame.getAttribute('title')).toBe('Tour of our studio');
      expect(await frame.getAttribute('allow')).toContain('autoplay');
      await expect.poll(() => active(site)).toBe(`IFRAME ${PLAYER}`);
      await expect.poll(() => hosts).toEqual([PLAYER]);
      expect(await button.count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it('plays with Space, in a 16:9 frame as wide as its column', async () => {
    const { page, site } = await open('clean', { url: 'https://vimeo.com/76979871', title: '' });
    try {
      for (const width of [390, 1200]) {
        await page.setViewportSize({ width, height: 900 });
        const column = (await site.evaluate('document.getElementById("app").clientWidth')) as number;
        const box = (await site.locator('.so-video').boundingBox())!;
        expect(box.width).toBe(column);
        expect(Math.abs(box.height - (box.width * 9) / 16)).toBeLessThan(1);
      }
      const button = site.getByRole('button', { name: /Play video\s*Video from Vimeo/ });
      await button.focus();
      await page.keyboard.press('Space');
      await expect.poll(() => frames(site)).toBe(1);
      const frame = site.locator('iframe');
      expect(await frame.getAttribute('src')).toBe('https://player.vimeo.com/video/76979871?dnt=1&autoplay=1');
      expect(await frame.getAttribute('title')).toBe('Video from Vimeo');
      // The player fills the frame.
      expect(await frame.boundingBox()).toEqual(await site.locator('.so-video').boundingBox());
    } finally {
      await page.close();
    }
  });

  it('keeps the players’ minimum height on the narrowest phones', async () => {
    const { page, site } = await open('clean', { url: `https://youtu.be/${YT}`, title: 'Tour' });
    try {
      await page.setViewportSize({ width: 320, height: 700 });
      expect((await site.locator('.so-video').boundingBox())!.height).toBeGreaterThanOrEqual(200);
    } finally {
      await page.close();
    }
  });

  it('keeps Play, the title and the host’s name inside the frame, however long the title or large the text (issue #1449)', async () => {
    const long = [
      'From the ferry plaza to the accessible entrance, lift, information desk, reading room and hearing loop',
      'Préparer une visite sans marches depuis la place du ferry, choisir une salle de lecture calme et demander une boucle magnétique à l’accueil.'
    ];
    const cases = [
      ...long.map((title) => ({ title, text: 16 })),
      { title: 'A short tour of the reading room', text: 32 },
      { title: 'L’entrée et la salle de lecture', text: 32 }
    ];
    for (const url of [`https://youtu.be/${YT}`, 'https://vimeo.com/76979871']) {
      for (const { title, text } of cases) {
        const { page, site } = await open('clean', { url, title });
        try {
          // The visitor's own text size, which rem and the page's inherited text both follow, with Foundation's line height.
          await site.addStyleTag({ content: `html { font-size: ${text}px; line-height: 1.625 } body { margin: 0 }` });
          for (const width of [320, 390]) {
            await page.setViewportSize({ width, height: 900 });
            await settle(site);
            const clipped = await site.evaluate(`(() => {
              const frame = document.querySelector('.so-video').getBoundingClientRect();
              return [...document.querySelectorAll('.so-video__play > *')].filter((part) => {
                const range = document.createRange();
                range.selectNodeContents(part);
                const rects = part.tagName === 'SPAN' ? [...range.getClientRects()] : [part.getBoundingClientRect()];
                return rects.some((r) => r.top < frame.top - 0.5 || r.bottom > frame.bottom + 0.5 || r.left < frame.left - 0.5 || r.right > frame.right + 0.5);
              }).map((part) => part.getAttribute('class'));
            })()`);
            expect(clipped, `${url} at ${width}px, ${text}px text: ${title}`).toEqual([]);
            for (const part of ['label', 'title', 'note'])
              expect((await site.locator(`.so-video__${part}`).boundingBox())!.height).toBeGreaterThan(0);
            // The whole frame is still the button.
            expect(await site.locator('.so-video__play').boundingBox()).toEqual(await site.locator('.so-video').boundingBox());
          }
        } finally {
          await page.close();
        }
      }
    }
  });

  it('grows in a narrow, short flex column rather than cut off its words, and returns to its shape to play (issue #1449)', async () => {
    const { page, site } = await open('clean', { url: `https://youtu.be/${YT}`, title: `Tour-${'readingroom'.repeat(20)}` });
    try {
      // With Foundation's rule for pictures, which must not squash the play circle.
      await site.addStyleTag({
        content: '#app { display: flex; flex-direction: column; width: 220px; height: 200px } svg { max-width: 100% }'
      });
      const player = site.locator('.so-video');
      const button = site.locator('.so-video__play');
      expect((await player.boundingBox())!.height).toBeGreaterThan(200);
      expect(await button.boundingBox()).toEqual(await player.boundingBox());
      await site.addStyleTag({ content: '.so-video { max-width: 90px }' });
      const icon = (await site.locator('.so-video__icon').boundingBox())!;
      expect(icon.width).toBe(icon.height);
      expect(icon.width).toBeGreaterThanOrEqual(64);
      await site.evaluate('document.head.lastElementChild.remove()');
      // Nothing spills out of the button, down or sideways.
      expect(
        await site.evaluate(
          `(() => { const el = document.querySelector('.so-video__play'); return el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth; })()`
        )
      ).toBe(true);
      await button.click();
      await expect.poll(() => frames(site)).toBe(1);
      expect((await player.boundingBox())!.height).toBe(200);
      expect(await site.locator('iframe').boundingBox()).toEqual(await player.boundingBox());
      // A site's own cap on the height still holds for the player.
      await site.addStyleTag({ content: '#app { width: 800px; height: auto } #app > * { max-height: 240px }' });
      expect((await player.boundingBox())!.height).toBe(240);
      expect(await site.locator('iframe').boundingBox()).toEqual(await player.boundingBox());
    } finally {
      await page.close();
    }
  });

  it('in the editor, keeps the whole empty note inside its box on a narrow phone with large text', async () => {
    const { page, site } = await open('dev', { url: 'https://example.com/tour.html' });
    try {
      await page.setViewportSize({ width: 320, height: 900 });
      await site.addStyleTag({ content: 'html { font-size: 32px; line-height: 1.625 } body, p { margin: 0 }' });
      await settle(site);
      const box = (await site.locator('.so-video--empty').boundingBox())!;
      const note = (await site.locator('.so-video__message').boundingBox())!;
      expect(note.y).toBeGreaterThanOrEqual(box.y);
      expect(note.y + note.height).toBeLessThanOrEqual(box.y + box.height + 0.5);
      expect(note.x + note.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
      // The note shares the frame's one cell: the box is only as tall as the taller of the two.
      expect(Math.abs(box.height - 4 - Math.max(200, note.height))).toBeLessThan(1); // 4: its dashed border
    } finally {
      await page.close();
    }
  });

  it('never plays an address the visitor did not press Play for, even one played before', async () => {
    const { page, site, hosts } = await open('clean', { url: `https://youtu.be/${YT}`, title: 'Tour' });
    try {
      await site.getByRole('button', { name: /Play video/ }).click();
      await expect.poll(() => frames(site)).toBe(1);
      await site.evaluate(`window.setVideo('https://vimeo.com/76979871')`);
      await expect.poll(() => frames(site)).toBe(0);
      expect(await site.getByRole('button', { name: /Loads the player from Vimeo/ }).count()).toBe(1);
      // Back to the first address: its button again, not its player.
      await site.evaluate(`window.setVideo('https://youtu.be/${YT}')`);
      await settle(site);
      expect(await frames(site)).toBe(0);
      expect(await site.getByRole('button', { name: /Loads the player from YouTube/ }).count()).toBe(1);
      // Through an empty address and back: still its button.
      await site.evaluate(`window.setVideo('')`);
      await expect.poll(() => site.getByRole('button').count()).toBe(0);
      await site.evaluate(`window.setVideo('https://youtu.be/${YT}')`);
      await settle(site);
      expect(await frames(site)).toBe(0);
      expect(hosts).toEqual([PLAYER]);
    } finally {
      await page.close();
    }
  });

  it('shows visitors nothing for an empty or unsupported address', async () => {
    for (const url of ['', 'https://example.com/tour.html', 'http://example.com/tour.mp4']) {
      const { page, site, hosts } = await open('clean', { url, title: 'Tour' });
      try {
        await settle(site);
        expect(await site.evaluate('document.getElementById("app").children.length')).toBe(0);
        expect(((await site.evaluate('document.getElementById("app").innerText')) as string).trim()).toBe('');
        expect(hosts).toEqual([]);
      } finally {
        await page.close();
      }
    }
  });

  it('in the editor, plays only in Preview, with focus moved into the player, and drops it on the way back to Edit', async () => {
    const opened = await open('dev', { url: `https://youtu.be/${YT}`, title: 'Tour' }, { editor: true });
    const { page, site, hosts } = opened;
    try {
      const button = site.getByRole('button', { name: /Play video\s*Tour/ });
      // Edit: a press selects the section, so nothing plays.
      await button.click();
      await button.focus();
      await page.keyboard.press('Enter');
      await settle(site);
      expect(await frames(site)).toBe(0);
      expect(hosts).toEqual([]);
      await mode(opened, 'preview');
      await button.focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => frames(site)).toBe(1);
      await expect.poll(() => active(site)).toBe(`IFRAME ${PLAYER}`);
      await expect.poll(() => hosts).toEqual([PLAYER]);
      // Back to Edit: the player goes, and its button comes back for a click to select the section.
      await mode(opened, 'edit');
      await expect.poll(() => frames(site)).toBe(0);
      expect(await button.count()).toBe(1);
    } finally {
      await page.close();
    }
  });

  it('in the editor, never plays before the bridge has taken over the page, and plays in Preview once it has', async () => {
    const opened = await open('dev', { url: `https://youtu.be/${YT}`, title: 'Tour' }, { editor: true, bridgeLater: true });
    const { page, site, hosts } = opened;
    try {
      const button = site.getByRole('button', { name: /Play video\s*Tour/ });
      await button.click();
      await settle(site);
      expect(await frames(site)).toBe(0);
      expect(hosts).toEqual([]);
      await startBridge(opened);
      await mode(opened, 'preview');
      await button.click();
      await expect.poll(() => frames(site)).toBe(1);
    } finally {
      await page.close();
    }
  });

  it('in the editor, tells the author why there is no video, in a note Edit shows and Preview hides', async () => {
    for (const [url, words] of [
      ['', /No video yet\. Choose a video from Assets, or paste the address of a YouTube or Vimeo video or an MP4 or WebM file/],
      ['https://example.com/tour.html', /isn’t a single YouTube or Vimeo video or an MP4 or WebM video file/]
    ] as const) {
      const opened = await open('dev', { url, title: 'Tour' }, { editor: true });
      try {
        const note = opened.site.locator('[data-so-editor-only]');
        expect(await note.innerText()).toMatch(words);
        expect(await note.isVisible()).toBe(true);
        await mode(opened, 'preview');
        expect(await note.isVisible()).toBe(false);
        await mode(opened, 'edit');
        expect(await note.isVisible()).toBe(true);
      } finally {
        await opened.page.close();
      }
    }
  });
  const media = (site: Frame) => site.locator('video.so-video__media');
  /** Whether the clip is paused, as its element says, once it has had time to start. */
  const paused = (site: Frame) => site.evaluate('document.querySelector("video.so-video__media")?.paused ?? null');
  const time = (site: Frame) => site.evaluate('document.querySelector("video.so-video__media")?.currentTime ?? 0');
  /** Runs `start` on the clip (as `v`), which loads it again, and waits for that load to begin. */
  const reload = (site: Frame, start: string) =>
    site.evaluate(
      `new Promise((r) => { const v = document.querySelector('video.so-video__media'); v.addEventListener('loadstart', r, { once: true }); ${start}; })`
    );
  const playedFor = (site: Frame) => site.evaluate('document.querySelector("video.so-video__media")?.currentTime ?? 0') as Promise<number>;

  it('plays a video file in the browser’s own player, with its controls, only when the visitor starts it (#1899)', async () => {
    const { page, site, hosts, clips } = await open('clean', { url: CLIP_URL, title: 'Kiln loop' });
    try {
      await expect.poll(() => media(site).count()).toBe(1);
      const video = media(site);
      expect(await video.getAttribute('src')).toBe(CLIP_URL);
      expect(await video.getAttribute('aria-label')).toBe('Kiln loop');
      expect(
        await site.evaluate(
          '(() => { const v = document.querySelector("video"); return [v.controls, v.muted, v.loop, v.autoplay, v.playsInline]; })()'
        )
      ).toEqual([true, false, false, false, true]);
      // Nothing from a video host, and no button or frame of its own.
      expect(await frames(site)).toBe(0);
      expect(await site.locator('button').count()).toBe(0);
      await expect.poll(() => clips.length).toBeGreaterThan(0);
      await settle(site);
      expect(await paused(site)).toBe(true);
      // The browser's own player plays it, in the 16:9 frame.
      await site.evaluate('document.querySelector("video").muted = true; document.querySelector("video").play()');
      await expect.poll(() => playedFor(site)).toBeGreaterThan(0.2);
      const box = (await site.locator('.so-video').boundingBox())!;
      expect(await video.boundingBox()).toEqual(box);
      expect(hosts).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('loops a muted clip by itself, with a button that pauses and plays it, and forgets a pause for another clip', async () => {
    const { page, site } = await open('clean', { url: CLIP_URL, title: 'Kiln loop', playback: 'loop' });
    try {
      await expect.poll(() => paused(site)).toBe(false);
      expect(await site.evaluate('(() => { const v = document.querySelector("video"); return [v.controls, v.muted, v.loop]; })()')).toEqual(
        [false, true, true]
      );
      const pause = site.getByRole('button', { name: 'Pause video' });
      await expect.poll(() => pause.count()).toBe(1);
      // From the keyboard: the button is in the tab order, and a press pauses the clip.
      await pause.focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => paused(site)).toBe(true);
      const play = site.getByRole('button', { name: 'Play video' });
      await expect.poll(() => play.count()).toBe(1);
      // A pause the visitor chose holds while the page changes around it.
      await site.evaluate(`window.setPlayback('loop')`);
      await settle(site);
      expect(await paused(site)).toBe(true);
      await play.click();
      await expect.poll(() => paused(site)).toBe(false);
      // Paused by something else (the system's media keys): the button says Play, and pressing it plays.
      await site.evaluate('document.querySelector("video").pause()');
      await expect.poll(() => play.count()).toBe(1);
      await play.click();
      await expect.poll(() => paused(site)).toBe(false);
      await pause.click();
      await expect.poll(() => paused(site)).toBe(true);
      // Another clip is another element, which plays by itself.
      await site.evaluate(`window.setVideo(${JSON.stringify(OTHER_CLIP_URL)})`);
      await expect.poll(() => media(site).getAttribute('src')).toBe(OTHER_CLIP_URL);
      await expect.poll(() => paused(site)).toBe(false);
      // With controls, the clip stops being a loop: another element, which plays nothing, and makes no sound, by itself.
      await site.evaluate(`window.setPlayback('controls')`);
      await expect.poll(() => site.evaluate('document.querySelector("video").controls')).toBe(true);
      expect(await site.locator('.so-video__toggle').count()).toBe(0);
      await settle(site);
      expect(await paused(site)).toBe(true);
      expect(await site.evaluate('document.querySelector("video").muted')).toBe(false);
    } finally {
      await page.close();
    }
  });

  it('waits to be played for a visitor who asks for reduced motion, and stops when they ask while it plays', async () => {
    const still = await open('clean', { url: CLIP_URL, title: 'Kiln loop', playback: 'loop' }, { reducedMotion: true });
    try {
      const play = still.site.getByRole('button', { name: 'Play video' });
      await expect.poll(() => play.count()).toBe(1);
      await settle(still.site);
      expect(await paused(still.site)).toBe(true);
      // The visitor can still play it.
      await play.click();
      await expect.poll(() => paused(still.site)).toBe(false);
      // Another clip starts from nothing chosen for the last: paused, its button offering Play.
      await still.site.evaluate(`window.setVideo(${JSON.stringify(OTHER_CLIP_URL)})`);
      await expect.poll(() => media(still.site).getAttribute('src')).toBe(OTHER_CLIP_URL);
      await settle(still.site);
      expect(await paused(still.site)).toBe(true);
      await expect.poll(() => play.count()).toBe(1);
      // And back to the first: still nothing chosen for it.
      await still.site.evaluate(`window.setVideo(${JSON.stringify(CLIP_URL)})`);
      await expect.poll(() => media(still.site).getAttribute('src')).toBe(CLIP_URL);
      await settle(still.site);
      expect(await paused(still.site)).toBe(true);
    } finally {
      await still.page.close();
    }
    const moving = await open('clean', { url: CLIP_URL, title: 'Kiln loop', playback: 'loop' });
    try {
      await expect.poll(() => paused(moving.site)).toBe(false);
      await moving.page.emulateMedia({ reducedMotion: 'reduce' });
      await expect.poll(() => paused(moving.site)).toBe(true);
      expect(await moving.site.getByRole('button', { name: 'Play video' }).count()).toBe(1);
      // No longer asked for, it plays by itself again; a pause the visitor chose then holds through asking and stopping.
      await moving.page.emulateMedia({ reducedMotion: 'no-preference' });
      await expect.poll(() => paused(moving.site)).toBe(false);
      await moving.site.getByRole('button', { name: 'Pause video' }).click();
      await expect.poll(() => paused(moving.site)).toBe(true);
      await moving.page.emulateMedia({ reducedMotion: 'reduce' });
      await moving.page.emulateMedia({ reducedMotion: 'no-preference' });
      await settle(moving.site);
      expect(await paused(moving.site)).toBe(true);
      // Resumed by something else after that pause, it still stops when they ask for reduced motion.
      await moving.site.evaluate('document.querySelector("video").play()');
      await expect.poll(() => paused(moving.site)).toBe(false);
      await moving.page.emulateMedia({ reducedMotion: 'reduce' });
      await expect.poll(() => paused(moving.site)).toBe(true);
    } finally {
      await moving.page.close();
    }
  });

  it('loops a muted clip from Assets by itself on a sub-page the server rendered, and plays again after a new load (#4674)', async () => {
    const props = { url: SITE_CLIP, title: 'Kiln loop', playback: 'loop' };
    const { page, site, clips } = await open('clean', props, { served: true });
    try {
      // The browser's asset() names the clip from the root; the server's string, naming the same file, stays.
      await expect.poll(() => paused(site)).toBe(false);
      await expect.poll(() => site.getByRole('button', { name: 'Pause video' }).count()).toBe(1);
      expect(await media(site).getAttribute('src')).toBe(SERVED_CLIP);
      // The server's own element, never written to: not even for a moment, and not rebuilt by a failed hydration.
      expect(await site.evaluate('window.srcWrites')).toEqual([]);
      expect(await site.evaluate('document.querySelector("video").hasAttribute("data-server")')).toBe(true);
      expect(await site.evaluate('document.querySelector("video").currentSrc')).toBe(`${ORIGIN}${SITE_CLIP}`);
      expect(clips).toContain(SITE_CLIP);
      await expect.poll(() => time(site)).toBeGreaterThan(0);
      // Loaded again by anything else while it should be playing, the clip plays again.
      await reload(site, `v.setAttribute('src', ${JSON.stringify(SITE_CLIP)})`);
      await expect.poll(() => paused(site)).toBe(false);
      await expect.poll(() => time(site)).toBeGreaterThan(0);
      // A pause the visitor chose holds through another load.
      await site.getByRole('button', { name: 'Pause video' }).click();
      await expect.poll(() => paused(site)).toBe(true);
      await reload(site, 'v.load()');
      await settle(site);
      expect(await paused(site)).toBe(true);
    } finally {
      await page.close();
    }
    // Reduced motion still keeps the hydrated loop paused, its button offering Play.
    const still = await open('clean', props, { served: true, reducedMotion: true });
    try {
      await expect.poll(() => still.site.getByRole('button', { name: 'Play video' }).count()).toBe(1);
      await settle(still.site);
      expect(await paused(still.site)).toBe(true);
      expect(await media(still.site).getAttribute('src')).toBe(SERVED_CLIP);
    } finally {
      await still.page.close();
    }
  });

  it('in the editor, keeps a video file still and out of the way in Edit, and plays a loop in Preview', async () => {
    const opened = await open('dev', { url: CLIP_URL, title: 'Kiln loop', playback: 'loop' }, { editor: true });
    const { page, site } = opened;
    try {
      await expect.poll(() => media(site).count()).toBe(1);
      await settle(site);
      // Edit: inert, so a click lands on the section around it, and still.
      expect(await site.evaluate('document.querySelector("video").inert')).toBe(true);
      expect(await site.evaluate('document.querySelector(".so-video__toggle")?.inert ?? true')).toBe(true);
      expect(await paused(site)).toBe(true);
      await mode(opened, 'preview');
      await expect.poll(() => site.evaluate('document.querySelector("video").inert')).toBe(false);
      await expect.poll(() => paused(site)).toBe(false);
      // Back to Edit: it stops, and is out of the way again.
      await mode(opened, 'edit');
      await expect.poll(() => paused(site)).toBe(true);
      expect(await site.evaluate('document.querySelector("video").inert')).toBe(true);
      // A clip with controls that a visitor started in Preview stops on the way back to Edit too.
      await site.evaluate(`window.setPlayback('controls')`);
      await mode(opened, 'preview');
      await expect.poll(() => site.evaluate('document.querySelector("video").inert')).toBe(false);
      await site.evaluate('document.querySelector("video").muted = true; document.querySelector("video").play()');
      await expect.poll(() => paused(site)).toBe(false);
      await mode(opened, 'edit');
      await expect.poll(() => paused(site)).toBe(true);
    } finally {
      await page.close();
    }
  });

  it('puts the poster behind a YouTube or Vimeo video’s Play button, loading nothing from the host until it is pressed', async () => {
    const poster = { src: '/assets/studio-1a2b3c4d.jpg', alt: 'A description the poster never uses', width: 1600, height: 900 };
    const { page, site, hosts } = await open('clean', { url: `https://youtu.be/${YT}`, title: 'Tour', poster });
    try {
      const img = site.locator('img.so-video__poster');
      await expect.poll(() => img.count()).toBe(1);
      expect(await img.getAttribute('src')).toBe('/assets/studio-1a2b3c4d.jpg');
      expect(await img.getAttribute('alt')).toBe('');
      // It fills the frame, under the button, which a click still reaches.
      expect(await img.boundingBox()).toEqual(await site.locator('.so-video').boundingBox());
      const button = site.getByRole('button', { name: /Play video\s*Tour\s*Loads the player from YouTube/ });
      expect(hosts).toEqual([]);
      await button.click();
      await expect.poll(() => frames(site)).toBe(1);
      expect(await img.count()).toBe(0);
    } finally {
      await page.close();
    }
  });
});
