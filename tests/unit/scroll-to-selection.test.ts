/**
 * A section the editor asks the page to show ends up in view once the page settles (issue #902): the real preview
 * bridge, in a real browser frame, with smooth scrolling, on a page taller than the frame. A page just opened from the
 * command menu still lays out (an image above the section loads) or scrolls itself after the bridge's scroll has
 * started, and a section moved from the keyboard is still in its old place until the site's hot update has the move.
 * The author scrolling or clicking meanwhile has the last word.
 */
import { existsSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge as bundled } from './bridge-script';

// The site's hot updates, played by the test: `window.applyRevision(n)` is a batch's revision arriving.
const bridge = bundled.replaceAll('import.meta.hot', 'window.__hot');
const browserInstalled = existsSync(chromium.executablePath());

const SECTIONS = ['hero', 'about', 'team', 'faq', 'contact', 'footer'];
const section = (node: string) => `<section id="${node}" data-so-ctx="page:p" data-so-node="${node}">${node}</section>`;
// The browser's own scroll anchoring is off, so what moves the page is the bridge (or the test) alone.
const FRAME = `<!doctype html><html><head><style>
html{overflow-anchor:none}body{margin:0;font:16px/20px sans-serif}
section{box-sizing:border-box;margin:0;height:450px}
</style></head><body><main id="main">${SECTIONS.map(section).join('')}</main>
<script>
  const main = document.getElementById('main');
  const initial = main.innerHTML;
  window.unmount = () => (main.innerHTML = initial);
  const handlers = {};
  window.__hot = { on: (name, fn) => (handlers[name] = fn), send: () => undefined };
  window.applyRevision = (revision) => handlers['siteorigin:revision']({ revision, batch: revision });
</script>
<script type="module" src="/bridge.js"></script></body></html>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:900px;height:600px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type, payload }, '*');
</script>`;

const sel = (node: string) => ({ ctx: 'page:p', node, items: '' });
/** Longer than a smooth scroll of the frame takes, and the bridge's wait for the page to stop scrolling. */
const SCROLLED_MS = 1200;

describe.skipIf(!browserInstalled)('showing the section the editor asks for once the page settles', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;
  let revision = 0;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ reducedMotion: 'no-preference' });
    const origin = 'http://shown.test';
    await page.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      return route.fulfill({ contentType: 'text/html', body: HOST });
    });
    await page.goto(`${origin}/`);
    await page.waitForFunction(`window.replies.some((m) => m.type === 'ready')`);
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  /** Waits two frames in the page, so a command's effects and the next outline report have landed. */
  const settle = () =>
    page.frames()[1].evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))`);
  const send = async (type: string, payload: unknown) => {
    await page.evaluate(`window.post(${JSON.stringify(type)}, ${JSON.stringify(payload)})`);
    await settle();
  };
  const inFrame = <T>(code: string) => page.evaluate<T>(`(() => { const win = frames[0]; const doc = win.document; ${code} })()`);
  const scrollY = () => inFrame<number>(`return win.scrollY;`);
  const scrolled = async () => {
    await page.waitForTimeout(SCROLLED_MS);
    await settle();
  };
  /** The element is in the frame's view, top and bottom. */
  const inView = (id: string) =>
    inFrame<boolean>(`const r = doc.getElementById('${id}').getBoundingClientRect(); return r.top >= 0 && r.bottom <= win.innerHeight;`);
  /** Grows the section `id` by `by` pixels, as an image in it loading does. */
  const grow = (id: string, by: number) => inFrame(`doc.getElementById('${id}').style.height = '${450 + by}px';`);
  /** Moves the section `id` to the top of the page, as the site's hot update does with a move. */
  const moveToTop = (id: string) => inFrame(`const main = doc.getElementById('main'); main.prepend(doc.getElementById('${id}'));`);

  beforeEach(async () => {
    // Ends any hold from the test before, as the author scrolling would.
    await inFrame(
      `win.dispatchEvent(new win.WheelEvent('wheel', { deltaY: 1 })); win.unmount(); win.scrollTo({ top: 0, behavior: 'instant' });`
    );
    await send('mode', { mode: 'edit' });
    await send('track', { selected: null, hovered: null });
    await settle();
  });

  it('keeps a section in view when the page above it grows after the scroll to it', async () => {
    await send('track', { selected: sel('faq'), hovered: null });
    await send('scrollTo', { desc: sel('faq'), show: true });
    await scrolled();
    expect(await inView('faq')).toBe(true);
    // An image above it loads: the section is pushed down, most of it below the frame.
    await grow('about', 420);
    await scrolled();
    expect(await inView('faq')).toBe(true);
  });

  it('shows a section whose scroll the page cut short, as the site scrolls itself when a page opens', async () => {
    await send('track', { selected: sel('faq'), hovered: null });
    await page.evaluate(`window.post('scrollTo', { desc: ${JSON.stringify(sel('faq'))} })`);
    await page.waitForTimeout(80);
    await inFrame(`win.scrollTo({ top: 0, behavior: 'instant' });`);
    await scrolled();
    expect(await inView('faq')).toBe(true);
  });

  it('leaves the page where the author scrolls it once the section has been shown', async () => {
    await send('track', { selected: sel('faq'), hovered: null });
    await send('scrollTo', { desc: sel('faq') });
    await scrolled();
    await inFrame(`win.dispatchEvent(new win.WheelEvent('wheel', { deltaY: -100 })); win.scrollTo({ top: 100, behavior: 'instant' });`);
    await grow('about', 420);
    await scrolled();
    expect(await scrollY()).toBe(100);
  });

  it('stops keeping it in view when something else is selected', async () => {
    await send('track', { selected: sel('faq'), hovered: null });
    await send('scrollTo', { desc: sel('faq') });
    await scrolled();
    await send('track', { selected: sel('hero'), hovered: null });
    const at = await scrollY();
    await grow('about', 420);
    await scrolled();
    expect(await scrollY()).toBe(at);
  });

  it('leaves the page to the author after a pick of a section already in view', async () => {
    // A click on the page: the editor asks for the section, which shows already, so nothing scrolls or holds.
    await send('track', { selected: sel('about'), hovered: null });
    await inFrame(`win.scrollTo({ top: 360, behavior: 'instant' });`);
    await settle();
    await send('scrollTo', { desc: sel('about') });
    expect(await scrollY()).toBe(360);
    // A search in the page, or the site's own code, then scrolls it away, with no input the bridge sees.
    await inFrame(`win.scrollTo({ top: 1800, behavior: 'instant' });`);
    await scrolled();
    expect(await scrollY()).toBe(1800);
  });

  it('keeps a section picked from the command menu in view when it showed already and the page above it grows', async () => {
    await send('track', { selected: sel('about'), hovered: null });
    await inFrame(`win.scrollTo({ top: 360, behavior: 'instant' });`);
    await settle();
    await send('scrollTo', { desc: sel('about'), show: true });
    expect(await scrollY()).toBe(360);
    await grow('hero', 420);
    await scrolled();
    expect(await inView('about')).toBe(true);
  });

  it('lets a scrollbar drag after the section has shown have the last word', async () => {
    await send('track', { selected: sel('faq'), hovered: null });
    await send('scrollTo', { desc: sel('faq') });
    await scrolled();
    expect(await inView('faq')).toBe(true);
    // Dragging the scrollbar sends the page no wheel, pointer or key; nothing on the page moved.
    await inFrame(`win.scrollTo({ top: 0, behavior: 'instant' });`);
    await scrolled();
    expect(await scrollY()).toBe(0);
  });

  it('gives up on a selection fixed in the frame, without scrolling the page to its top', async () => {
    await inFrame(
      `const el = doc.getElementById('team'); el.style.position = 'fixed'; el.style.top = '0'; el.style.left = '0'; el.style.right = '0'; el.style.height = '80px';`
    );
    await inFrame(`win.scrollTo({ top: 1200, behavior: 'instant' });`);
    await settle();
    await send('track', { selected: sel('team'), hovered: null });
    await send('scrollTo', { desc: sel('team') });
    await scrolled();
    expect(await scrollY()).toBeGreaterThan(600);
    await inFrame(`doc.getElementById('team').removeAttribute('style');`);
  });

  it('leaves a section at the end of the page where the page can show it, without scrolling on and on', async () => {
    await send('track', { selected: sel('footer'), hovered: null });
    await send('scrollTo', { desc: sel('footer') });
    await scrolled();
    const end = await inFrame<number>(`return doc.documentElement.scrollHeight - win.innerHeight;`);
    expect(await scrollY()).toBe(end);
    expect(await inView('footer')).toBe(true);
  });

  it('shows a section moved above the frame once the page has the move', async () => {
    // The author is at the end of the page with the FAQ in view, and moves it to the top.
    await send('track', { selected: sel('faq'), hovered: null });
    await inFrame(`win.scrollTo({ top: doc.getElementById('faq').offsetTop - 60, behavior: 'instant' });`);
    await settle();
    const before = await scrollY();
    revision += 1;
    // The editor asks before the page has the move: nothing moves yet.
    await send('scrollTo', { desc: sel('faq'), revision });
    expect(await scrollY()).toBe(before);
    await moveToTop('faq');
    await inFrame(`win.applyRevision(${revision});`);
    await scrolled();
    expect(await inView('faq')).toBe(true);
  });

  it('shows a moved section at once when the page already has the move', async () => {
    await send('track', { selected: sel('faq'), hovered: null });
    await inFrame(`win.scrollTo({ top: doc.getElementById('faq').offsetTop - 60, behavior: 'instant' });`);
    revision += 1;
    await moveToTop('faq');
    await inFrame(`win.applyRevision(${revision});`);
    await settle();
    await send('scrollTo', { desc: sel('faq'), revision });
    await scrolled();
    expect(await inView('faq')).toBe(true);
  });

  it('leaves the page where the author scrolls it while the move is on its way', async () => {
    await send('track', { selected: sel('faq'), hovered: null });
    await inFrame(`win.scrollTo({ top: doc.getElementById('faq').offsetTop - 60, behavior: 'instant' });`);
    revision += 1;
    await send('scrollTo', { desc: sel('faq'), revision });
    await inFrame(`win.dispatchEvent(new win.WheelEvent('wheel', { deltaY: 100 })); win.scrollTo({ top: 1500, behavior: 'instant' });`);
    await settle();
    await moveToTop('faq');
    await inFrame(`win.applyRevision(${revision});`);
    await scrolled();
    expect(await scrollY()).toBe(1500);
  });

  describe('what an Undo or Redo changed (#4060)', () => {
    /** The author at the contact section, with it selected: the hero and team are out of view. */
    const atContact = async () => {
      await send('track', { selected: sel('contact'), hovered: null });
      await inFrame(`win.scrollTo({ top: doc.getElementById('contact').offsetTop - 60, behavior: 'instant' });`);
      await settle();
      expect(await inView('hero')).toBe(false);
    };
    /** The editor's request for the step at `revision`, which the page does not have yet. */
    const askAhead = (descs: unknown[], extra: Record<string, unknown> = {}) =>
      send('showChange', { descs, revision, wait: true, ...extra });

    it('shows a section changed above the frame once the page has the step, with another still selected', async () => {
      await atContact();
      const before = await scrollY();
      revision += 1;
      await askAhead([sel('hero')]);
      // The pointer resting on the page reports what it is over meanwhile: the selection is the same, and the wait goes on.
      await send('track', { selected: sel('contact'), hovered: sel('faq') });
      await page.waitForTimeout(300);
      expect(await scrollY()).toBe(before);
      await inFrame(`win.applyRevision(${revision});`);
      await scrolled();
      expect(await inView('hero')).toBe(true);
    });

    it('leaves the page where it is when the change shows already, close to the frame’s top', async () => {
      await send('track', { selected: sel('contact'), hovered: null });
      await inFrame(`win.scrollTo({ top: doc.getElementById('team').offsetTop - 20, behavior: 'instant' });`);
      await settle();
      const before = await scrollY();
      await send('showChange', { descs: [sel('team')] });
      await scrolled();
      expect(await scrollY()).toBe(before);
    });

    it('judges by the first change that shows', async () => {
      await atContact();
      const before = await scrollY();
      // The first in sight: the page stays, whatever comes after it.
      await send('showChange', { descs: [sel('gone'), sel('contact'), sel('hero')] });
      await scrolled();
      expect(await scrollY()).toBe(before);
      // The first out of sight: it is shown, though a later one is in sight.
      await send('showChange', { descs: [sel('hero'), sel('contact')] });
      await scrolled();
      expect(await inView('hero')).toBe(true);
    });

    it('takes a section taller than the frame as in sight while it fills half of it', async () => {
      await grow('team', 1050);
      // The team section runs from 900px to 2400px: 400px of it fills the frame's lower part.
      await inFrame(`win.scrollTo({ top: 700, behavior: 'instant' });`);
      await settle();
      await send('showChange', { descs: [sel('team')] });
      await scrolled();
      expect(await scrollY()).toBe(700);
      // 200px of it: shown from its top.
      await inFrame(`win.scrollTo({ top: 500, behavior: 'instant' });`);
      await settle();
      await send('showChange', { descs: [sel('team')] });
      await scrolled();
      expect(await inFrame<number>(`return Math.round(doc.getElementById('team').getBoundingClientRect().top);`)).toBe(0);
    });

    it('brings a change on a slide scrolled aside into view', async () => {
      await inFrame(`
        const track = doc.createElement('div');
        track.id = 'track';
        track.style.cssText = 'overflow-x:auto;white-space:nowrap;width:900px';
        track.innerHTML = ['one', 'two', 'three']
          .map((n) => '<section data-so-ctx="page:p" data-so-node="' + n + '" style="display:inline-block;width:900px;height:200px">' + n + '</section>')
          .join('');
        doc.getElementById('main').prepend(track);`);
      await settle();
      await send('showChange', { descs: [sel('three')] });
      await scrolled();
      expect(await inFrame<number>(`return doc.getElementById('track').scrollLeft;`)).toBeGreaterThan(0);
    });

    it('leaves a scroll on its way alone when the change shows already, or the request is too late', async () => {
      await send('track', { selected: sel('contact'), hovered: null });
      await inFrame(`win.scrollTo({ top: doc.getElementById('team').offsetTop - 20, behavior: 'instant' });`);
      await settle();
      revision += 1;
      await inFrame(`win.applyRevision(${revision});`);
      // The author picks the contact section in Layers, and the page sets off for it, as an Undo's request for a change
      // in sight, and one for the step before, reach it.
      const late = { descs: [sel('hero')], revision: revision - 1 };
      await page.evaluate(
        `window.post('scrollTo', ${JSON.stringify({ desc: sel('contact') })}); window.post('showChange', ${JSON.stringify({ descs: [sel('team')] })}); window.post('showChange', ${JSON.stringify(late)});`
      );
      await scrolled();
      expect(await inView('contact')).toBe(true);
    });

    it('stops the reveal of the step before, still scrolling, for a change that shows where the page is', async () => {
      await atContact();
      revision += 1;
      await inFrame(`win.applyRevision(${revision});`);
      // The first reveal sets off for the hero; the next step reaches the page on the way, and its own change shows
      // where the page is then.
      const shown = await page.evaluate<string>(`(async () => {
        const win = frames[0];
        const frame = () => new Promise((r) => win.requestAnimationFrame(() => r()));
        window.post('showChange', { descs: [${JSON.stringify(sel('hero'))}], revision: ${revision} });
        await new Promise((r) => setTimeout(r, 120));
        win.applyRevision(${revision + 1});
        await frame();
        await frame();
        await frame();
        const seen = (id) => {
          const r = win.document.getElementById(id).getBoundingClientRect();
          return Math.min(r.bottom, win.innerHeight) - Math.max(r.top, 0);
        };
        const id = ${JSON.stringify(SECTIONS)}.reduce((a, b) => (seen(b) > seen(a) ? b : a));
        window.post('showChange', { descs: [{ ctx: 'page:p', node: id, items: '' }], revision: ${revision + 1} });
        return id;
      })()`);
      revision += 1;
      expect(shown).not.toBe('hero');
      await scrolled();
      expect(
        await inFrame<number>(
          `const r = doc.getElementById('${shown}').getBoundingClientRect(); return Math.min(r.bottom, win.innerHeight) - Math.max(r.top, 0);`
        )
      ).toBeGreaterThanOrEqual(299);
    });

    it('leaves the site’s own smooth scroll alone once a reveal has come to rest', async () => {
      await atContact();
      await send('showChange', { descs: [sel('hero')] });
      await scrolled();
      expect(await inView('hero')).toBe(true);
      // Still within the reveal's settling time, the site sets off down the page as the next step's request arrives (for
      // a change still on its way to the page).
      await page.evaluate(
        `frames[0].scrollTo({ top: 1500, behavior: 'smooth' }); window.post('showChange', ${JSON.stringify({ descs: [sel('gone')] })});`
      );
      await scrolled();
      expect(await scrollY()).toBe(1500);
    });

    it('shows the first change the page shows, past one it does not', async () => {
      await send('track', { selected: null, hovered: null });
      await send('showChange', { descs: [sel('gone'), sel('faq'), sel('footer')] });
      await scrolled();
      expect(await inView('faq')).toBe(true);
    });

    it('lets the author selecting something else, or nothing, end the wait', async () => {
      for (const other of [sel('faq'), null]) {
        await atContact();
        const before = await scrollY();
        revision += 1;
        await askAhead([sel('hero')]);
        await send('track', { selected: other, hovered: null });
        await inFrame(`win.applyRevision(${revision});`);
        await scrolled();
        expect(await scrollY()).toBe(before);
      }
    });

    it('goes on when the selection the step let go of reaches the page after the request', async () => {
      await atContact();
      revision += 1;
      await askAhead([sel('hero')], { selected: null });
      await send('track', { selected: null, hovered: null });
      await inFrame(`win.applyRevision(${revision});`);
      await scrolled();
      expect(await inView('hero')).toBe(true);
    });

    it('lets go of a change the page has moved past, before or as it is asked', async () => {
      await atContact();
      const before = await scrollY();
      revision += 1;
      await askAhead([sel('hero')]);
      revision += 1;
      await inFrame(`win.applyRevision(${revision});`);
      await scrolled();
      expect(await scrollY()).toBe(before);
      // Asked about the step before the one the page already has.
      await send('showChange', { descs: [sel('hero')], revision: revision - 1 });
      await scrolled();
      expect(await scrollY()).toBe(before);
    });

    it('leaves the page where the author scrolled it after the step was asked for and before the request came', async () => {
      await atContact();
      const asked = await inFrame<number>(`return win.Date.now();`);
      await inFrame(`win.dispatchEvent(new win.WheelEvent('wheel', { deltaY: 100 })); win.scrollTo({ top: 1500, behavior: 'instant' });`);
      await settle();
      await send('showChange', { descs: [sel('hero')], asked: asked - 1 });
      await scrolled();
      expect(await scrollY()).toBe(1500);
      // Asked for after the author's scroll: shown.
      await send('showChange', { descs: [sel('hero')], asked: await inFrame<number>(`return win.Date.now();`) });
      await scrolled();
      expect(await inView('hero')).toBe(true);
    });
  });
});
