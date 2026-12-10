/**
 * Foundation's Page introduction breadcrumb (#2740) on a nested page, in a real browser as the exported site prerenders
 * it, measured by the preview's own readability checks (src/runtime/bridge/readability.js): every tone is inspected at phone and desktop
 * widths with no contrast, tap-target or overlap finding, left to right and right to left, and nothing scrolls sideways.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { InspectionChecks, InspectionIssue } from '../../src/shared/inspection';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { bridge } from './bridge-script';
import { routeCss } from './fixtures/route-css';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://crumbs.test';
const TONES = ['default', 'muted', 'inverse'] as const;
type Tone = (typeof TONES)[number];
/** Each tone's ground, from Foundation's tokens, as the browser computes it. */
const GROUND: Record<Tone, string> = { default: 'rgb(251, 250, 247)', muted: 'rgb(242, 239, 232)', inverse: 'rgb(20, 33, 29)' };

/** A title of one unbroken word, wider than a phone, so its link has to break inside it. */
const UNBROKEN = 'Handthrownstonewaretablewareandgardenpotsmadetoorderinourownworkshop';

/**
 * A page four levels down whose Page introduction shows its breadcrumb. Two ancestors' titles are a letter or two, so
 * their links' own text is far narrower than a fingertip, and one is a long unbroken word.
 */
function project(tone: Tone): ProjectState {
  const created = applyOperations(createStarterState('business', 'Riverside Studio', false), [
    { type: 'page.create', pageId: 'pg_us', title: 'U', route: '/us/' },
    { type: 'page.create', pageId: 'pg_team', title: UNBROKEN, route: '/us/team/' },
    { type: 'page.create', pageId: 'pg_crew', title: 'Go', route: '/us/team/go/' },
    { type: 'page.create', pageId: 'pg_jo', title: 'Jo', route: '/us/team/go/jo/' }
  ] as EditOperation[]).state;
  return applyOperations(created, [
    {
      type: 'node.insert',
      owner: { kind: 'page', id: 'pg_jo' },
      componentId: 'intro.page',
      index: 0,
      props: { showBreadcrumbs: true },
      variants: { tone }
    } as EditOperation
  ]).state;
}

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The exported nested page rendered on the server, with the styles it ships with. */
async function exported(tone: Tone): Promise<string> {
  const files = generateProject(project(tone));
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'foundation-breadcrumb-browser-'));
  roots.push(dir);
  const stubs: Record<string, string> = {
    '$app/paths': 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";\n',
    '$app/navigation': 'export const beforeNavigate = () => {}; export const afterNavigate = () => {}; export const goto = () => {};\n',
    '$app/state':
      'export const page = { route: { id: "/us/team/go/jo" }, url: new URL("http://crumbs.test/us/team/go/jo/"), params: {}, data: {} };\n'
  };
  const stubPaths = Object.fromEntries(
    Object.entries(stubs).map(([id, code]) => {
      const file = join(dir, `${id.replace(/\W/g, '-')}.js`);
      writeFileSync(file, code);
      return [id, file];
    })
  );
  for (const [path, source] of files) {
    if (!path.startsWith('src/') || !/\.(svelte|js)$/.test(path)) continue;
    const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
    mkdirSync(dirname(out), { recursive: true });
    let code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
    code = code.replace(/^import (["'])[^"'\n]+\.css\1;?$/gm, '').replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1');
    for (const [id, file] of Object.entries(stubPaths))
      code = code.replaceAll(`'${id}'`, JSON.stringify(file)).replaceAll(`"${id}"`, JSON.stringify(file));
    writeFileSync(out, code);
  }
  const Page = (await import(/* @vite-ignore */ join(dir, 'src/routes/us/team/go/jo/+page.svelte.js'))).default as Component<
    Record<string, unknown>
  >;
  const scoped = [...files]
    .filter(([path]) => path.startsWith('src/') && path.endsWith('.svelte'))
    .map(([path, source]) => compile(source, { filename: path, generate: 'client', runes: true }).css?.code ?? '');
  const css = [
    ...[...['tokens', 'theme', 'components', 'site'].map((f) => files.get(`src/lib/siteorigin/styles/${f}.css`) ?? ''), routeCss(files)],
    ...scoped
  ].join('\n');
  return `<!doctype html><html lang="en" class="so-js"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body><div id="app">${render(Page, { props: {} }).body}</div><script type="module" src="/bridge.js"></script></body></html>`;
}

interface Box {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Result {
  checks: InspectionChecks;
  issues: InspectionIssue[];
  links: Box[];
  /** The separators and the current page's name, which a link's box must leave clear. */
  others: Box[];
  /** The section's painted background and the direction its breadcrumb runs. */
  ground: string;
  direction: string;
  sideways: number;
}

describe.skipIf(!browserInstalled)('Foundation’s breadcrumb on a nested page', () => {
  let browser: Browser;
  const pages = new Map<Tone, string>();
  beforeAll(async () => {
    for (const tone of TONES) pages.set(tone, await exported(tone));
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** The preview's inspection of the page in a frame `width` wide, and where the breadcrumb's links lie in it. */
  async function inspect(tone: Tone, width: number, dir: 'ltr' | 'rtl' = 'ltr'): Promise<Result> {
    const page = await browser.newPage();
    try {
      await page.route(`${ORIGIN}/**`, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
        if (path === '/frame')
          return route.fulfill({ contentType: 'text/html', body: pages.get(tone)!.replace('<html ', `<html dir="${dir}" `) });
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>editor</title>' });
      });
      await page.goto(`${ORIGIN}/`);
      // Runs in the browser, so it is passed as text (the Node project has no DOM types).
      return await page.evaluate<Result>(`new Promise((done, fail) => {
        const frame = document.createElement('iframe');
        frame.name = 'so-test';
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '${width}px', height: '900px', border: '0', visibility: 'hidden', pointerEvents: 'none' });
        window.addEventListener('message', (e) => {
          if (e.data?.sessionId !== 'so-test') return;
          if (e.data.type === 'ready') frame.contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'inspect', payload: { requestId: 'r' } }, '*');
          if (e.data.type !== 'inspectResult') return;
          const doc = frame.contentDocument;
          const boxes = (selector) => [...doc.querySelectorAll(selector)].map((el) => {
            const r = el.getBoundingClientRect();
            return { text: el.textContent.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom };
          });
          done({
            checks: e.data.payload.report.checks,
            issues: e.data.payload.report.issues,
            links: boxes('.intro__crumb-link'),
            others: boxes('.intro__crumb-sep, .intro__crumb [aria-current]'),
            ground: frame.contentWindow.getComputedStyle(doc.querySelector('.intro')).backgroundColor,
            direction: frame.contentWindow.getComputedStyle(doc.querySelector('.intro__crumbs')).direction,
            sideways: doc.documentElement.scrollWidth - doc.documentElement.clientWidth
          });
        });
        setTimeout(() => fail(new Error('No inspection result.')), 15000);
        frame.src = '/frame';
        document.body.appendChild(frame);
      })`);
    } finally {
      await page.close();
    }
  }

  /** Nothing else on the page has a finding to begin with, so every one of these is the breadcrumb's. */
  const readability = (r: Result) =>
    r.issues.filter((i) => ['low-contrast', 'small-tap-target', 'overlap', 'clipped-text', 'contrast-unverified'].includes(i.kind));

  const cases = TONES.flatMap((tone) => [320, 390, 767, 768, 1280].map((width) => [tone, width, 'ltr'] as const));

  it.each([...cases, ['muted', 320, 'rtl'] as const])('reports nothing on the %s tone at %ipx, %s', async (tone, width, dir) => {
    const r = await inspect(tone, width, dir);
    expect(r.links.map((l) => l.text)).toEqual(['Home', 'U', UNBROKEN, 'Go']);
    expect([r.ground, r.direction]).toEqual([GROUND[tone], dir]);
    expect(readability(r)).toEqual([]);
    // The links and their separators were all measured, not passed over.
    expect(r.checks.contrast.checked).toBeGreaterThanOrEqual(11);
    expect(r.checks.contrast.incomplete).toBeFalsy();
    expect(r.sideways).toBeLessThanOrEqual(0);
    if (width < 768) {
      expect(r.checks.tapTargets.checked).toBeGreaterThanOrEqual(4);
      for (const link of r.links) {
        expect(link.right - link.left, `${link.text} width`).toBeGreaterThanOrEqual(43.5);
        expect(link.bottom - link.top, `${link.text} height`).toBeGreaterThanOrEqual(43.5);
      }
    } else {
      // From tablet width up a step is a line of small text again.
      for (const link of r.links) expect(link.bottom - link.top, `${link.text} height`).toBeLessThan(43.5);
    }
    expect(r.others).toHaveLength(5);
    for (const [i, a] of r.links.entries()) {
      for (const b of [...r.links.slice(i + 1), ...r.others]) {
        const overlapping =
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
        expect(overlapping, `${a.text} over ${b.text}`).toBe(false);
      }
    }
  });
});
