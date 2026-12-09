/**
 * New project with several themes (#3756): the themes are cards side by side, each with its whole name, a sample of
 * its colours and type, and what it comes with, chosen as radios; the line under them speaks of style variations only
 * for a theme that has some; and the taller row still leaves the dialog fitting the smallest window. The real dialog
 * and its styles run in a real browser, with six themes registered as the editor registers them.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTheme, type ThemePack } from '@catalogue/index';
import { kitSheetPages, sheetPreviewFile } from '@catalogue/kit-sheets';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://new-project-themes.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
// Long enough to wrap in every UI font, and short enough to stay within the two lines each card keeps for a name: a
// name that needs a third line leaves the smallest window's previews at their floor, where the body scrolls instead.
const LONG = 'Harbor Lane Editorial Magazine';

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { NewProjectModal } from ${renderer('components/ProjectDialogs')};`,
  `import { useStore } from ${renderer('store')};`,
  'registerPacks(window.__packs);',
  "useStore.setState({ packs: { ready: true, refused: [], userDir: '' } });",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(NewProjectModal, { onClose: () => undefined })));"
].join('\n');

/**
 * The preload bridge: what the form asks for on opening, answered; anything else answers nothing. The theme
 * thumbnails asked for are kept in `window.__previews`, by file; with `window.__drawPreviews` set to 'hold' none is
 * answered, and with it true each is answered
 * with a picture that names its file, a dark band across a light ground.
 */
const BRIDGE = `
  const answers = { 'dialogs.defaultProjectsFolder': '/Users/test/Sites', 'projects.websiteTools': 'local', 'app.info': { dev: false } };
  window.__previews = [];
  // Where a project would go (#4562): each check asked, answered with window.__destination.
  window.__checks = [];
  const picture = (file) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><desc>' + file + '</desc><rect width="320" height="200" fill="#eeeeee"/><rect y="40" width="320" height="80" fill="#222222"/></svg>');
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'dialogs.chooseFolder') return Promise.resolve(window.__folder ?? null);
      if (path === 'projects.checkCreateDestination') {
        window.__checks.push(args);
        return Promise.resolve(window.__destination ?? null);
      }
      if (path === 'app.packPreview') {
        window.__previews.push(args[1]);
        if (window.__drawPreviews === 'hold') return new Promise(() => {});
        if (window.__drawPreviews) return Promise.resolve(picture(args[1]));
      }
      return path === 'on' ? () => undefined : Promise.resolve(answers[path] ?? null);
    }
  });
  window.builder = any('');
`;

const css = [
  ...['tokens', 'reset', 'primitives'].map((n) => `src/renderer/src/styles/${n}.css`),
  'src/renderer/src/components/ProjectDialogs.css',
  'src/renderer/src/components/KitCoverPreview.css'
]
  .map((p) => readFileSync(resolve(p), 'utf8'))
  .join('\n');

/**
 * Foundation first (the default), then five more: one with a long name, one site kit, no style variations and colours
 * and a display face of its own; the rest Foundation under other names.
 */
function packs(): ThemePack[] {
  const foundation = getTheme('foundation');
  const slim = { ...foundation, components: [], baseCss: '' };
  const own: Record<string, string> = {
    'color.background': '#102030',
    'color.text': '#f0e0d0',
    'color.brand': '#aa0000',
    'color.accent': '#00aa00',
    'color.inverse': '#0000aa',
    'font.display': 'monospace'
  };
  const harbor = {
    ...slim,
    id: 'harbor',
    name: LONG,
    tokens: foundation.tokens.map((t) => (t.id in own ? { ...t, value: own[t.id] } : t)),
    siteKits: foundation.siteKits!.slice(0, 1),
    styleVariations: [],
    defaults: { ...foundation.defaults, siteKit: foundation.siteKits![0].id }
  };
  return [foundation, harbor, ...['Atelier', 'Meridian', 'Quarry', 'Tidewater'].map((name) => ({ ...slim, id: name.toLowerCase(), name }))];
}

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'new-project-themes',
        enforce: 'pre',
        // Stylesheets are left out (the page loads them), and the editor's code never arrives: the form is all this is about.
        resolveId: (id, importer) =>
          id === '\0entry' || id === '\0editor'
            ? id
            : /\/editor-module$/.test(id)
              ? '\0editor'
              : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id))
                ? '\0empty'
                : null,
        load: (id) =>
          id === '\0entry'
            ? ENTRY
            : id === '\0empty'
              ? ''
              : id === '\0editor'
                ? 'export const loadEditor = () => new Promise(() => {}); export const editorModule = () => null;'
                : null
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('New project did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('New project’s theme switcher (#3756)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const json = (list: ThemePack[]) => JSON.stringify(list).replace(/</g, '\\u003c');
  const six = json(packs());
  const one = json(packs().slice(0, 1));

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(height = 700, themes = six, motion: 'reduce' | 'no-preference' = 'reduce', draw: boolean | 'hold' = false) {
    context = await browser.newContext({ viewport: { width: 1100, height }, reducedMotion: motion });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>window.__drawPreviews = ${JSON.stringify(draw)};${BRIDGE}window.__packs = ${themes};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.starter-grid').waitFor();
    // The rest of the dialog, the switcher included, is measured once it is laid out; nothing is judged before that.
    await expect
      .poll(() => page.evaluate<string>(`document.querySelector('.new-project-form').style.getPropertyValue('--np-rest')`))
      .toMatch(/^[1-9]\d*px$/);
  }
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  // Page code goes in as strings: this file is type-checked without the DOM lib.
  const group = () => page.getByRole('radiogroup', { name: 'Theme' });
  const card = (name: string) => group().getByRole('radio', { name, exact: true });
  const about = () => page.locator('#new-project-theme-about').innerText();
  const meta = async (id: string) => (await page.locator(`#theme-${id}-meta`).innerText()).replace(/\u00a0/g, ' ');
  const focused = () => page.evaluate<string | null>(`document.activeElement && document.activeElement.getAttribute('data-theme')`);
  /** Each card's sample: its page colour, text colour, face and swatches. */
  const sample = (id: string) =>
    page.evaluate<{ bg: string; color: string; font: string; swatches: string[] }>(`(() => {
      const el = document.querySelector('.theme-card[data-theme="${id}"] .theme-sample');
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, color: cs.color, font: cs.fontFamily, swatches: [...el.querySelectorAll('.theme-sample-swatches > i')].map((i) => getComputedStyle(i).backgroundColor) };
    })()`);

  it('says where a project can’t go as its name is typed, before Create is pressed, and lets Create go once it can (#4562)', async () => {
    await open();
    const create = page.getByRole('button', { name: 'Create project' });
    const taken = '/Users/test/Sites/riverside already exists and is not empty. Choose another name or folder.';
    await page.evaluate(`window.__destination = { about: 'name', message: ${JSON.stringify(taken)} }`);
    await page.locator('#new-project-name').fill('Riverside');
    await expect.poll(() => page.locator('#new-project-error').textContent()).toBe(taken);
    expect(await create.isDisabled()).toBe(true);
    // Only the name and folder in the form now are checked: an earlier one's answer never shows for them.
    expect(await page.evaluate(`window.__checks.at(-1).slice(0, 2)`)).toEqual(['Riverside', '/Users/test/Sites']);
    // Focus stays where the author is typing.
    expect(await page.evaluate(`document.activeElement.id`)).toBe('new-project-name');
    // Emptied meanwhile, and the same folder chosen again: checked afresh, not cleared on the old answer.
    const asked = await page.evaluate(`window.__checks.length`);
    await page.evaluate(`window.__destination = null; window.__folder = '/Users/test/Sites'`);
    await page.getByRole('button', { name: 'Choose…' }).click();
    await expect.poll(() => page.evaluate(`window.__checks.length`)).toBeGreaterThan(asked as number);
    await expect.poll(() => page.locator('#new-project-error').count()).toBe(0);
    expect(await create.isDisabled()).toBe(false);
    await page.locator('#new-project-name').fill('Riverside Bakery');
    await expect.poll(() => page.evaluate(`window.__checks.at(-1)[0]`)).toBe('Riverside Bakery');
    expect(await page.locator('#new-project-error').count()).toBe(0);
    // A folder that can't take it is said as the folder's problem, and Create waits for another.
    const denied =
      'SiteOrigin Builder does not have permission to write to that folder. Choose a folder in your projects folder and try again.';
    await page.evaluate(`window.__destination = { about: 'location', message: ${JSON.stringify(denied)} }`);
    await page.locator('#new-project-name').fill('Riverside Bakers');
    await expect.poll(() => page.locator('#new-project-error').textContent()).toBe(denied);
    expect(await create.isDisabled()).toBe(true);
  });

  it('shows every theme as a card with its whole name and what it comes with, in place of a list', async () => {
    await open();
    expect(await page.locator('select#new-project-theme').count()).toBe(0);
    expect(await group().getByRole('radio').count()).toBe(6);
    expect(await card('Foundation').getAttribute('aria-checked')).toBe('true');
    // The long name is all there: wrapped inside its card, never cut off or run out of it.
    const long = card(LONG);
    expect(await long.locator('strong').innerText()).toBe(LONG);
    const fits = await page.evaluate<boolean>(`(() => {
      const el = document.querySelector('.theme-card[data-theme="harbor"]');
      const name = el.querySelector('strong');
      const c = el.getBoundingClientRect();
      const n = name.getBoundingClientRect();
      const cs = getComputedStyle(name);
      return cs.textOverflow !== 'ellipsis' && cs.webkitLineClamp === 'none' && name.scrollWidth <= name.clientWidth && name.scrollHeight <= name.clientHeight + 1 && n.left >= c.left && n.right <= c.right && n.bottom <= c.bottom;
    })()`);
    expect(fits).toBe(true);
    // What each comes with, read with its name.
    expect(await long.getAttribute('aria-describedby')).toBe('theme-harbor-meta');
    expect(await meta('harbor')).toBe('1 site kit, no style variations');
    expect(await meta('foundation')).toMatch(/^\d+ site kits, \d+ styles$/);
    // A sample in each theme's own colours and display face.
    expect(await sample('foundation')).toEqual({
      bg: 'rgb(251, 250, 247)',
      color: 'rgb(25, 26, 24)',
      font: expect.stringContaining('Fraunces'),
      swatches: ['rgb(31, 90, 76)', 'rgb(217, 143, 72)', 'rgb(20, 33, 29)']
    });
    expect(await sample('harbor')).toEqual({
      bg: 'rgb(16, 32, 48)',
      color: 'rgb(240, 224, 208)',
      font: 'monospace',
      swatches: ['rgb(170, 0, 0)', 'rgb(0, 170, 0)', 'rgb(0, 0, 170)']
    });
  });

  it('speaks of style variations only for a theme that has some, and offers a Style only then', async () => {
    await open();
    expect(await about()).toContain('Site styles');
    expect(await page.locator('.np-variation').count()).toBe(1);
    await card(LONG).click();
    expect(await card(LONG).getAttribute('aria-checked')).toBe('true');
    expect(await about()).not.toContain('Site styles');
    expect(await about()).toContain('no style variations');
    expect(await page.locator('.np-variation').count()).toBe(0);
    // Its one site kit and the blank site are the starting points.
    expect(await page.locator('.starter-card strong').allInnerTexts()).toEqual([getTheme('foundation').siteKits![0].name, 'Blank site']);
  });

  it('is one stop for Tab, moved through by the arrow keys, keeping the chosen theme in view', async () => {
    await open();
    /** The one card Tab reaches, and every other card's tab index. */
    const stops = () =>
      page.evaluate<string[]>(`[...document.querySelectorAll('.theme-card')].filter((c) => c.tabIndex === 0).map((c) => c.dataset.theme)`);
    expect(await stops()).toEqual(['foundation']);
    // Tab from the folder's Choose… lands on the chosen theme, and leaves the row in one press.
    await page.getByRole('button', { name: 'Choose…' }).focus();
    await page.keyboard.press('Tab');
    expect(await focused()).toBe('foundation');
    await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toBe('harbor');
    expect(await card(LONG).getAttribute('aria-checked')).toBe('true');
    expect(await stops()).toEqual(['harbor']);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(focused).toBe('foundation');
    // Back from the first goes round to the last; Home and End go to the ends.
    await page.keyboard.press('ArrowUp');
    await expect.poll(focused).toBe('tidewater');
    await page.keyboard.press('Home');
    await expect.poll(focused).toBe('foundation');
    await page.keyboard.press('End');
    await expect.poll(focused).toBe('tidewater');
    expect(await stops()).toEqual(['tidewater']);
    // Six themes are wider than the dialog: the row scrolls sideways to the chosen one, and the dialog stays put.
    const shown = () =>
      page.evaluate<{ scrolls: boolean; inView: boolean; body: number }>(`(() => {
        const row = document.querySelector('.theme-row');
        const r = row.getBoundingClientRect();
        const c = row.querySelector('[aria-checked="true"]').getBoundingClientRect();
        return { scrolls: row.scrollWidth > row.clientWidth, inView: c.left >= r.left - 1 && c.right <= r.right + 1, body: document.querySelector('.modal-body').scrollTop };
      })()`);
    expect(await shown()).toEqual({ scrolls: true, inView: true, body: 0 });
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toBe('foundation');
    expect(await shown()).toEqual({ scrolls: true, inView: true, body: 0 });
    await page.keyboard.press('Tab');
    expect(await focused()).toBeNull();
  });

  it('brings a theme chosen by pointer into view without moving the dialog', async () => {
    await open();
    // The last card is partly past the row's edge: choosing it scrolls the row, not the dialog's body.
    await page.evaluate(`document.querySelector('.theme-row').scrollLeft = 0`);
    await card('Tidewater').click({ position: { x: 10, y: 10 } });
    expect(
      await page.evaluate<{ inView: boolean; body: number }>(`(() => {
        const row = document.querySelector('.theme-row');
        const r = row.getBoundingClientRect();
        const c = row.querySelector('[aria-checked="true"]').getBoundingClientRect();
        return { inView: c.left >= r.left - 1 && c.right <= r.right + 1, body: document.querySelector('.modal-body').scrollTop };
      })()`)
    ).toEqual({ inView: true, body: 0 });
  });

  const measure = () =>
    page.evaluate<{ scroll: number; modal: number; art: number }>(`({
      scroll: document.querySelector('.modal-body').scrollHeight,
      modal: document.querySelector('.modal').getBoundingClientRect().height,
      art: document.querySelector('.starter-art').getBoundingClientRect().height
    })`);

  // The row is taller than the list it replaced, with two lines kept for every name: on the smallest window the
  // previews give that height back, measured, so the dialog stands as tall as it does with one theme and still fits.
  it('takes the switcher’s height from the previews on the smallest window', async () => {
    await open(700, one);
    expect(await page.locator('.np-theme').count()).toBe(0);
    const alone = await measure();
    await context.close();
    await open(700);
    // The long name wraps onto both of the lines its card keeps, in whatever font the platform draws it.
    expect(await page.evaluate<number>(`document.querySelector('#theme-harbor-name').offsetHeight`)).toBe(34);
    const many = await measure();
    expect(Math.abs(many.scroll - alone.scroll)).toBeLessThanOrEqual(1);
    expect(Math.abs(many.modal - alone.modal)).toBeLessThanOrEqual(1);
    expect(many.art).toBeLessThan(alone.art);
    expect(many.art).toBeGreaterThanOrEqual(80);
  });

  // The dialog opens with a slight scale; the switcher is measured by layout, so the reading taken while it scales is
  // the one it settles at.
  it('measures the switcher the same while the dialog opens with motion', async () => {
    await open(700);
    const still = await measure();
    await context.close();
    await open(700, six, 'no-preference');
    await page.waitForTimeout(400);
    expect(await measure()).toEqual(still);
  });

  // When the switcher grows after opening (a narrower window wraps names onto more lines), the previews follow.
  it('follows the switcher when it changes height', async () => {
    await open(760);
    const before = await measure();
    const theme = () => page.evaluate<number>(`document.querySelector('.np-theme').offsetHeight`);
    const was = await theme();
    // Every card 20px taller than the tallest is now: a growth the previews have the room to give back.
    const tallest = await page.evaluate<number>(`Math.max(...[...document.querySelectorAll('.theme-copy')].map((c) => c.offsetHeight))`);
    await page.addStyleTag({ content: `.theme-copy { min-height: ${tallest + 20}px; }` });
    await expect.poll(theme).toBeGreaterThan(was);
    const grown = (await theme()) - was;
    await expect.poll(async () => before.art - (await measure()).art).toBe(grown);
    expect((await measure()).scroll).toBe(before.scroll);
  });

  it('keeps the previews whole on a tall window', async () => {
    await open(1000);
    expect((await measure()).art).toBe(300);
  });

  /** Foundation as a release built without covers: its kits are drawn from their sections (StarterArt). */
  const uncovered = (): ThemePack => {
    const foundation = getTheme('foundation');
    return { ...foundation, siteKits: foundation.siteKits!.map((k) => ({ ...k, covers: undefined })) };
  };

  it('draws a kit’s sections in the style chosen, not only the page around them (#4053)', async () => {
    await open(700, json([uncovered()]), 'reduce', true);
    const foundation = getTheme('foundation');
    const kit = foundation.siteKits!.find((k) => k.id === foundation.defaults?.siteKit) ?? foundation.siteKits![0];
    // The thumbnails the kit's sheets show in `variation`, as the pack drew them, in the order they are drawn.
    const shots = (variation?: string) =>
      kitSheetPages(foundation, kit).flatMap((p) =>
        p.sections.map((s) => sheetPreviewFile(foundation.previews?.[s.componentId], s, variation)!)
      );
    // What the kit's card draws: the file each of its pictures was answered for, and whether it is still loading.
    const drawn = () =>
      page.evaluate<{ files: string[]; loading: boolean }>(`(() => {
        const art = document.querySelector('.starter-card[aria-labelledby="starter-${kit.id}-name"] .starter-art');
        const files = [...art.querySelectorAll('.sheet-shot img')].map((i) => decodeURIComponent(i.src).split('<desc>')[1]?.split('</desc>')[0]);
        return { files, loading: art.hasAttribute('data-loading') };
      })()`);
    await expect.poll(drawn).toEqual({ files: shots(), loading: false });
    // Foundation's own look draws none drawn in a style variation.
    expect(shots().filter((f) => /^previews\/[a-z0-9-]+_/.test(f))).toEqual([]);
    for (const v of foundation.styleVariations!) {
      const want = shots(v.id);
      // Every one of the sheet's sections has its own thumbnail in the style.
      expect(
        want.every((f) => f.startsWith(`previews/${v.id}_`)),
        JSON.stringify(want)
      ).toBe(true);
      await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: v.name, exact: true }).click();
      await expect.poll(drawn).toEqual({ files: want, loading: false });
    }
    // Back to the theme's own look.
    await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: 'Foundation default', exact: true }).click();
    await expect.poll(drawn).toEqual({ files: shots(), loading: false });
  });

  it('stops waiting on a theme’s thumbnails once another theme takes its place (#4053)', async () => {
    const foundation = uncovered();
    const kit = foundation.siteKits!.find((k) => k.id === foundation.defaults?.siteKit) ?? foundation.siteKits![0];
    // The same kit with Home alone: the side sheets Foundation was still drawing go, and nothing stands in for them.
    const short = {
      ...foundation,
      id: 'short',
      name: 'Short',
      components: [],
      baseCss: '',
      styleVariations: [],
      siteKits: [{ ...kit, pages: kit.pages.slice(0, 1) }],
      defaults: { ...foundation.defaults, siteKit: kit.id }
    };
    // No thumbnail arrives until Foundation's sheets are gone.
    await open(700, json([foundation, short]), 'reduce', 'hold');
    const art = page.locator(`.starter-card[aria-labelledby="starter-${kit.id}-name"] .starter-art`);
    expect(await art.locator('.sheet.side').count()).toBeGreaterThan(0);
    await expect.poll(() => art.getAttribute('data-loading')).toBe('');
    await page.evaluate('window.__drawPreviews = true');
    await card('Short').click();
    await expect.poll(() => art.getAttribute('data-theme')).toBe('short');
    await expect.poll(() => art.locator('.sheet.side').count()).toBe(0);
    await expect.poll(() => art.getAttribute('data-loading')).toBeNull();
  });
  /** The file each picture in a starter's card was answered for. */
  const pictured = (id: string) =>
    page.evaluate<string[]>(
      `[...document.querySelectorAll('.starter-card[aria-labelledby="starter-${id}-name"] img')].map((i) => decodeURIComponent(i.src).split('<desc>')[1]?.split('</desc>')[0])`
    );

  it('pictures each kit by its release’s cover of Home, kept as another style is chosen and named beside it (#4990)', async () => {
    await open(700, one, 'reduce', true);
    const foundation = getTheme('foundation');
    for (const kit of foundation.siteKits!) {
      const home = kit.covers!.find((c) => c.page === kit.pages.find((p) => p.route === '/')!.key && c.viewport === 'desktop')!;
      await expect.poll(() => pictured(kit.id)).toEqual([home.file]);
    }
    const kit = foundation.siteKits!.find((k) => k.id === foundation.defaults?.siteKit)!;
    const card = page.locator(`.starter-card[aria-labelledby="starter-${kit.id}-name"]`);
    // In the frame the drawn starters have, so the dialog measures it as it measures them.
    expect(await card.locator('.starter-art.cover .kit-cover').count()).toBe(1);
    expect(await card.locator('.kit-variation-name').innerText()).toBe('Foundation default');
    // The blank site has no covers: it is drawn as before.
    expect(await page.locator('.starter-card[aria-labelledby="starter-blank-name"] .starter-art.blank').count()).toBe(1);
    const night = foundation.styleVariations![0];
    await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: night.name, exact: true }).click();
    await expect.poll(() => card.locator('.kit-variation-name').innerText()).toBe(night.name);
    expect(await card.locator('.kit-swatches i').count()).toBe(3);
    // The cover is the kit's own: a style chosen changes its name and swatches beside it, not the picture.
    expect(await pictured(kit.id)).toEqual([kit.covers!.find((c) => c.page === 'home' && c.viewport === 'desktop')!.file]);
  });

  it('previews the chosen kit’s pages on a desktop and a phone, and goes back to the button on Escape (#4990)', async () => {
    await open(700, one, 'reduce', true);
    const foundation = getTheme('foundation');
    const studio = foundation.siteKits!.find((k) => k.id === 'studio')!;
    await page.getByRole('radio', { name: studio.name, exact: true }).click();
    const button = page.getByRole('button', { name: `Preview ${studio.name} pages` });
    await button.click();
    const dialog = page.getByRole('dialog', { name: studio.name });
    await dialog.waitFor();
    const pages = dialog.getByRole('group', { name: `${studio.name} pages` }).getByRole('button');
    expect(await pages.allInnerTexts()).toEqual(studio.pages.map((p) => p.title));
    const shown = () =>
      page.evaluate<string[]>(
        `[...document.querySelectorAll('[role="dialog"] .kit-screen img')].map((i) => decodeURIComponent(i.src).split('<desc>')[1]?.split('</desc>')[0])`
      );
    const file = (key: string, viewport: string) => studio.covers!.find((c) => c.page === key && c.viewport === viewport)!.file;
    await expect.poll(shown).toEqual([file('home', 'desktop'), file('home', 'phone')]);
    expect(await dialog.getByRole('img').first().getAttribute('alt')).toBe(studio.covers!.find((c) => c.page === 'home')!.alt);
    const last = studio.pages[studio.pages.length - 1];
    await pages.last().click();
    await expect.poll(shown).toEqual([file(last.key, 'desktop'), file(last.key, 'phone')]);
    await page.keyboard.press('Escape');
    await expect.poll(() => dialog.count()).toBe(0);
    await expect
      .poll(() => page.evaluate<string | null>('document.activeElement && document.activeElement.textContent'))
      .toBe(`Preview ${studio.name} pages`);
  });
});
