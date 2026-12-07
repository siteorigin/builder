/**
 * The contact form as a visitor uses it, in a real headless browser: the generated component is compiled for
 * the client, bundled with Svelte's browser runtime and mounted on a stand-in page, beside the draft keeper the
 * generated layout runs. Its POSTs are intercepted and held, so each reply can be delayed, failed or let through.
 * No real enquiry is ever sent.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page, type Route } from 'playwright';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { validateState } from '@pipeline/validate';
import type { InstanceNode, ListItem, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { ProjectSession } from '../../src/main/project/session';
import { netlifyFormMarkup } from '../../src/main/export';
import { ASSET_STUB, clientRichRuntime, writeServerRichRuntime } from './form-runtime';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'https://site.test';
const FIELDS = [
  { id: 'f1', label: 'Name', name: 'name', type: 'text', required: true, placeholder: '' },
  { id: 'f2', label: 'Email', name: 'email', type: 'email', required: true, placeholder: '' },
  { id: 'f3', label: 'Message', name: 'message', type: 'textarea', required: true, placeholder: '' }
];
/** A required single-choice question, for the rings of an unanswered one. */
const CHOICE = {
  id: 'f4',
  label: 'Service',
  name: 'service',
  type: 'choice',
  required: true,
  placeholder: '',
  options: [
    { id: 'o1', label: 'Kitchen' },
    { id: 'o2', label: 'Lighting' }
  ]
};
const SENT = 'Thank you. Your message has been sent.';
const FAILED = 'Sorry, your message could not be sent. Please try again or contact us directly.';
const UNCONFIRMED = 'Your message may not have been sent. What you entered is still here, so you can send it again.';
const SENDING = 'Sending your message…';

/** An exported site with a contact form (or another of the theme's forms) on its home page. */
function exportedSite(componentId = 'contact.form') {
  const s = createStarterState('business', 'Test Studio', false);
  const def = s.components[installComponent(s, componentId)];
  const node = makeInstance(def, { provider: 'netlify' });
  const home = s.pages[s.site.homePageId];
  home.nodes[node.id] = node;
  home.rootIds.push(node.id);
  return { files: generateProject(s), formFile: defFile(def) };
}

/** The contact form exactly as an exported site ships it. */
function exportedFormSource(): string {
  const { files, formFile } = exportedSite();
  const source = files.get(formFile);
  if (!source) throw new Error('The export has no contact form component');
  return source;
}

/**
 * SvelteKit's `snapshot` as its router drives it (`@sveltejs/kit` 3.4, runtime/client/snapshots.js): a mounted
 * component's registration is captured by id just before the page is left, and handed back after the page it
 * returns to has mounted. The layout's registration stays mounted throughout. Ids must be unique among mounted
 * registrations, as SvelteKit insists in development. Values go through JSON, as SvelteKit stores them in the
 * tab's session storage.
 */
const NAVIGATION_STUB = `import { onMount } from 'svelte';
const registrations = new Set();
export function snapshot(options) {
	const registration = { ...options };
	onMount(() => {
		if ([...registrations].some((r) => r.id === registration.id)) throw new Error('Two snapshots share the id ' + registration.id);
		registrations.add(registration);
		return () => registrations.delete(registration);
	});
}
window.snapshotRegistrations = () => [...registrations].map((r) => ({ id: r.id, reset: typeof r.reset === 'function' }));
window.captureSnapshots = () => Object.fromEntries([...registrations].map((r) => [r.id, JSON.stringify(r.capture() ?? null)]));
window.restoreSnapshots = (values) => {
	for (const r of registrations) if (values && Object.hasOwn(values, r.id)) r.restore(JSON.parse(values[r.id]));
};
// SvelteKit's afterNavigate: on mounting, then after each navigation the router makes (window.navigated()).
const arrivals = new Set();
export function afterNavigate(callback) {
	onMount(() => {
		arrivals.add(callback);
		callback();
		return () => arrivals.delete(callback);
	});
}
window.navigated = () => arrivals.forEach((callback) => callback());`;

/** `$app/state`: the page the router is on, which a test can move to stand for another page of the site. */
const STATE_STUB = `export const page = {
	get url() {
		return new URL(window.pagePath ?? location.pathname, location.href);
	}
};`;

/**
 * `$app/paths`: `resolve` puts the path the site is published under, which a test can set, in front of a route, as
 * SvelteKit does for a site mounted below its host's root.
 */
const PATHS_STUB = `export const resolve = (route) => (window.siteBase ?? '') + route; ${ASSET_STUB}`;

/**
 * The component, the exported draft keeper and Svelte's browser runtime as one script. It mounts a stand-in for
 * the root layout, which runs the keeper for as long as the page is open, and defines `window.mountForm(props,
 * inShell)`, which adds a form to the page's <main> or to the header and footer around it, and
 * `window.unmountForms()`, which takes the page's forms off it as leaving the page does.
 */
async function bundleForm(componentId?: string): Promise<string> {
  const { files, formFile } = exportedSite(componentId);
  const compiled = (source: string, filename: string) =>
    compile(source, { filename, generate: 'client', css: 'injected', runes: true }).js.code;
  const layout = files.get('src/routes/+layout.svelte') ?? '';
  // The keeper exactly as the export ships it, and only if the exported layout really runs it.
  if (!layout.includes("import { keepDrafts } from '../lib/siteorigin/runtime/drafts.js';") || !/^\tkeepDrafts\(text\);$/m.test(layout))
    throw new Error('The exported layout does not keep drafts');
  const modules: Record<string, string> = {
    '\0entry': `import { flushSync, mount, unmount } from 'svelte'; import Form from '\0form'; import Layout from '\0layout';
mount(Layout, { target: document.body.appendChild(document.createElement('div')) });
flushSync();
const forms = [];
window.mountForm = (props, inShell = false) => {
	const target = document.getElementById(inShell ? 'shell' : 'app').appendChild(document.createElement('div'));
	const form = mount(Form, { target, props });
	if (!inShell) forms.push(form);
	flushSync();
};
window.unmountForms = () => {
	for (const form of forms.splice(0)) unmount(form);
	document.getElementById('app').replaceChildren();
};`,
    '\0form': compiled(files.get(formFile)!, 'ContactForm.svelte'),
    // With the site's wording, as the exported layout passes it.
    '\0layout': compiled(
      `<script>\n\timport { keepDrafts } from '\\0drafts';\n\timport { visitorText } from '../runtime/visitor-text.js';\n\tkeepDrafts(visitorText());\n</script>\n`,
      'Layout.svelte'
    ),
    '\0drafts': files.get(`${RUNTIME_DIR}/drafts.js`)!,
    '../runtime/visitor-text.js': files.get(`${RUNTIME_DIR}/visitor-text.js`)!,
    '../runtime/util.js': files.get(`${RUNTIME_DIR}/util.js`)!,
    ...clientRichRuntime(files),
    '$app/navigation': NAVIGATION_STUB,
    '$app/state': STATE_STUB,
    '$app/paths': PATHS_STUB
  };
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [{ name: 'contact-form', resolveId: (id) => (id in modules ? id : null), load: (id) => modules[id] ?? null }],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The form did not bundle');
  return chunk.code;
}

// Counts sends in the page itself, so a second send is seen the moment it starts, not when it is intercepted, and the
// forms the site's analytics are told went (#3613), handing each a report the test settles (window.report).
const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="shell"></div><main id="app"></main>
<script>window.fetches = 0; const send = window.fetch; window.fetch = function (...args) { window.fetches++; return send.apply(this, args); };
window.counted = []; document.addEventListener('siteorigin:form-submitted', (event) => { const keys = Object.keys(event.detail).sort().join(); window.counted.push(keys === 'form,waitUntil' ? event.detail.form : 'other detail: ' + keys); if (window.report) event.detail.waitUntil(window.report); });</script>
<script src="/form.js"></script></body></html>`;

interface Post {
  path: string;
  /** The request's content type: a form's encoding, or its parts with their boundary. */
  contentType: string;
  body: Record<string, string>;
  /** Every submitted entry in order, so a key sent twice is seen twice. */
  entries: Array<[string, string]>;
  respond: (status: number) => Promise<void>;
}

describe.skipIf(!browserInstalled)('contact form with a slow form service', () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    // Settled separately, so a browser that launched is still closed when the bundle fails.
    const [bundled, launched] = await Promise.allSettled([
      bundleForm(),
      chromium.launch({ headless: true, executablePath: chromium.executablePath() })
    ]);
    if (launched.status === 'fulfilled') browser = launched.value;
    if (bundled.status === 'rejected') throw bundled.reason;
    if (launched.status === 'rejected') throw launched.reason;
    script = bundled.value;
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  /** Runs `body` against a fresh page with the form mounted; every POST waits until the test answers it. */
  async function withForm(
    props: Record<string, unknown>,
    body: (form: Awaited<ReturnType<typeof openForm>>) => Promise<void>,
    formScript = script
  ) {
    const context = await browser.newContext();
    const held: Route[] = [];
    try {
      const page = await context.newPage();
      await body(await openForm(page, props, held, formScript));
    } finally {
      for (const route of held.splice(0)) await route.abort().catch(() => {});
      for (const page of context.pages()) await page.unrouteAll({ behavior: 'ignoreErrors' });
      await context.close();
    }
  }

  async function openForm(page: Page, props: Record<string, unknown>, held: Route[], formScript: string) {
    const waiting: Post[] = [];
    const listeners: Array<(p: Post) => void> = [];
    const posts: Post[] = [];
    await page.route(`${ORIGIN}/**`, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === 'GET') {
        if (url.pathname === '/form.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: formScript });
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE });
      }
      held.push(route);
      let entries: Array<[string, string]>;
      try {
        const data = await new Response(request.postDataBuffer(), {
          headers: { 'content-type': request.headers()['content-type'] ?? '' }
        }).formData();
        // A file by its name and size, as the service would list it.
        entries = [...data].map(([k, v]) => [k, typeof v === 'string' ? v : `[file ${v.name} ${v.size}]`]);
      } catch {
        entries = [['unparsed', request.postData() ?? '']];
      }
      const body = Object.fromEntries(entries);
      const post: Post = {
        path: url.pathname,
        contentType: request.headers()['content-type'] ?? '',
        body,
        entries,
        respond: async (status) => {
          held.splice(held.indexOf(route), 1);
          await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ ok: status < 400 }) });
        }
      };
      posts.push(post);
      const listener = listeners.shift();
      if (listener) listener(post);
      else waiting.push(post);
    });
    await page.goto(`${ORIGIN}/contact/`);
    // Runs in the page, so it is passed as text (the Node project has no DOM types).
    await page.evaluate(`window.mountForm(${JSON.stringify(props)})`);
    // Among the forms' fields: a form itself is named by its heading ("Send us a message"), which holds a field's label.
    const field = (label: string) => page.locator('form').getByLabel(label);
    return {
      page,
      field,
      posts,
      button: page.locator('.so-form__actions button'),
      status: () => page.locator('.so-form__status[role="status"]').innerText(),
      alert: () => page.locator('.so-form__status[role="alert"]').innerText(),
      // Why the form cannot be sent, in its status line under the button.
      notice: () => page.locator('.so-form__status--setup[role="status"]').innerText(),
      /** Calls to fetch so far, counted in the page as each send starts. */
      fetches: () => page.evaluate<number>('window.fetches'),
      /** The forms the site's analytics have been told went, by name, in order. */
      counted: () => page.evaluate<string[]>('window.counted'),
      nextPost: () =>
        new Promise<Post>((resolve, reject) => {
          if (waiting.length) return resolve(waiting.shift()!);
          const take = (p: Post) => (clearTimeout(timer), resolve(p));
          const timer = setTimeout(
            () => (listeners.splice(listeners.indexOf(take), 1), reject(new Error('No POST reached the form service within 5s'))),
            5000
          );
          listeners.push(take);
        }),
      editable: async () => Promise.all(['Name', 'Email', 'Message'].map((l) => field(l).isEditable())),
      values: async () => Promise.all(['Name', 'Email', 'Message'].map((l) => field(l).inputValue())),
      /** Types at the end of a field the way a visitor would, with real key presses. */
      typeInto: async (label: string, text: string) => {
        await field(label).focus();
        await page.keyboard.press('End');
        await page.keyboard.type(text);
      },
      /** What the router keeps for this history entry when the visitor moves to another one. */
      capture: () => page.evaluate<Record<string, string>>('window.captureSnapshots()'),
      /** Leaves the page as client-side navigation does: the entry's snapshot is captured, then every form unmounts. */
      leave: async () => {
        const kept = await page.evaluate<Record<string, string>>('window.captureSnapshots()');
        await page.evaluate('window.unmountForms()');
        return kept;
      },
      /**
       * Comes to the page with these forms: a new visit when nothing was kept, or Back to an entry, whose snapshot
       * the router hands back once the page has mounted.
       */
      arrive: async (forms: Array<Record<string, unknown>>, kept?: Record<string, string>) => {
        for (const p of forms) await page.evaluate(`window.mountForm(${JSON.stringify(p)})`);
        if (kept) await page.evaluate(`window.restoreSnapshots(${JSON.stringify(kept)})`);
      },
      /** Adds a form to the header or footer, which stays mounted as the visitor moves between pages. */
      inShell: (props: Record<string, unknown>) => page.evaluate(`window.mountForm(${JSON.stringify(props)}, true)`),
      /** Restores a kept snapshot into the forms still mounted, as a Back between two entries of one page does. */
      restore: (kept: Record<string, string>) => page.evaluate(`window.restoreSnapshots(${JSON.stringify(kept)})`),
      /** The page the router reports, standing for another page of the site. */
      onPage: (path: string) => page.evaluate(`window.pagePath = ${JSON.stringify(path)}`),
      registrations: () => page.evaluate<Array<{ id: string; reset: boolean }>>('window.snapshotRegistrations()')
    };
  }

  it('sends what the visitor saw, keeps the fields read-only until the reply, then resets', async () => {
    await withForm(
      { provider: 'netlify', formName: 'contact', fields: FIELDS },
      async ({ page, field, posts, button, status, nextPost, fetches, editable, values, typeInto }) => {
        await field('Name').fill('Ada');
        await field('Message').fill('First request');
        await field('Email').fill('ada@example.com');
        await field('Email').press('Enter');
        const post = await nextPost();
        expect(post.path).toBe('/contact/');
        expect(post.body).toMatchObject({ 'form-name': 'contact', name: 'Ada', email: 'ada@example.com', message: 'First request' });

        // While the reply is held back the draft cannot change, so the reset after success has nothing newer to discard.
        await expect.poll(() => button.innerText()).toBe('Sending…');
        expect(await status()).toBe('Sending your message…');
        expect(await editable()).toEqual([false, false, false]);
        await typeInto('Message', ', corrected date');
        await typeInto('Name', ' Lovelace');
        expect(await values()).toEqual(['Ada', 'ada@example.com', 'First request']);
        // Neither Enter nor a scripted submit starts a second send while the first is in flight.
        await field('Email').press('Enter');
        await page.evaluate(`document.querySelector('form').requestSubmit()`);
        expect(await fetches()).toBe(1);

        await post.respond(200);
        await expect.poll(status).toBe(SENT);
        expect(await values()).toEqual(['', '', '']);
        expect(await editable()).toEqual([true, true, true]);
        expect(posts).toHaveLength(1);
        expect(await fetches()).toBe(1);
      }
    );
  }, 20_000);

  it('sends to one of the site’s own API endpoints, below the path the site is published under (#1879)', async () => {
    const props = { provider: 'endpoint', endpoint: ' /api/contact ', fields: FIELDS };
    for (const [base, path] of [
      ['', '/api/contact'],
      ['/studio', '/studio/api/contact']
    ]) {
      await withForm({}, async ({ page, field, status, nextPost, button, leave, arrive }) => {
        // The form takes the site's path as it mounts.
        await leave();
        await page.evaluate(`window.siteBase = ${JSON.stringify(base)}`);
        await arrive([props]);
        expect(await button.isEnabled()).toBe(true);
        await field('Name').fill('Ada');
        await field('Email').fill('ada@example.com');
        await field('Message').fill('Hello');
        await button.click();
        const post = await nextPost();
        expect(post.path).toBe(path);
        expect(post.body).toMatchObject({ name: 'Ada', email: 'ada@example.com', message: 'Hello', _gotcha: '' });
        await post.respond(200);
        await expect.poll(status).toBe(SENT);
      });
    }
    // The signup form sends to one the same way.
    const signup = await bundleForm('block.signup');
    await withForm(
      {},
      async ({ page, nextPost, leave, arrive }) => {
        await leave();
        await page.evaluate(`window.siteBase = '/studio'`);
        await arrive([{ provider: 'endpoint', endpoint: '/api/newsletter', fields: [FIELDS[1]] }]);
        await page.locator('form').getByLabel('Email').fill('ada@example.com');
        await page.locator('form button[type="submit"]').click();
        const post = await nextPost();
        expect(post.path).toBe('/studio/api/newsletter');
        expect(post.body).toMatchObject({ email: 'ada@example.com' });
        await post.respond(200);
      },
      signup
    );
    // A path that could leave the site, or one outside /api/, never connects the form.
    for (const endpoint of ['//evil.example/api/contact', '/contact', '/api/../admin']) {
      await withForm({ ...props, endpoint }, async ({ button, notice }) => {
        expect(await button.isDisabled()).toBe(true);
        expect(await notice()).not.toBe('');
      });
    }
  }, 30_000);

  it('shows the sent message on the emptied form, and clears it as soon as the visitor starts the next enquiry', async () => {
    await withForm(
      { provider: 'netlify', formName: 'contact', fields: FIELDS },
      async ({ field, button, status, nextPost, values, typeInto }) => {
        await field('Name').fill('Ada');
        await field('Email').fill('ada@example.com');
        await field('Message').fill('First request');
        await button.click();
        await (await nextPost()).respond(200);
        await expect.poll(status).toBe(SENT);
        expect(await values()).toEqual(['', '', '']);

        // A text input this time; the failure case below edits the textarea.
        await typeInto('Name', 'Grace');
        expect(await status()).toBe('');
        expect(await field('Name').inputValue()).toBe('Grace');
      }
    );
  }, 20_000);

  // Release gap: the release's form announces its sent message from a live region under the button, but its submit never moves the focus there, so the confirmation is not where a visitor far from the button is taken.
  it.fails(
    'takes the focus to the sent message',
    async () => {
      await withForm({ provider: 'netlify', formName: 'contact', fields: FIELDS }, async ({ page, field, button, status, nextPost }) => {
        await field('Name').fill('Ada');
        await field('Email').fill('ada@example.com');
        await field('Message').fill('First request');
        await button.click();
        await (await nextPost()).respond(200);
        await expect.poll(status).toBe(SENT);
        // Out of sight of the button at the form's end, the confirmation takes the focus.
        await expect.poll(() => page.evaluate<string | null>(`document.activeElement?.getAttribute('role') ?? null`)).toBe('status');
      });
    },
    20_000
  );

  it('keeps the draft after a failure, clears the error once it is corrected, and sends the correction on retry', async () => {
    await withForm(
      { provider: 'endpoint', endpoint: `${ORIGIN}/f/abc`, fields: FIELDS },
      async ({ field, button, status, alert, nextPost, editable, values, typeInto }) => {
        await field('Name').fill('Ada');
        await field('Email').fill('ada@example.com');
        await field('Message').fill('First request');
        await button.click();
        const first = await nextPost();
        expect(first.path).toBe('/f/abc');
        expect(first.body).toMatchObject({ name: 'Ada', message: 'First request' });
        expect(first.entries.map(([k]) => k)).toEqual(['name', 'email', 'message', '_gotcha']);
        expect(await editable()).toEqual([false, false, false]);

        await first.respond(500);
        await expect.poll(alert).toBe(FAILED);
        expect(await values()).toEqual(['Ada', 'ada@example.com', 'First request']);
        expect(await editable()).toEqual([true, true, true]);
        expect(await button.innerText()).toBe('Send message');

        // The failure was about the last attempt; once the draft changes it no longer describes it.
        await typeInto('Message', ', corrected date');
        expect(await alert()).toBe('');

        await button.click();
        const retry = await nextPost();
        expect(retry.body).toMatchObject({ name: 'Ada', message: 'First request, corrected date' });
        expect(await editable()).toEqual([false, false, false]);
        await retry.respond(200);
        await expect.poll(status).toBe(SENT);
        expect(await alert()).toBe('');
        expect(await values()).toEqual(['', '', '']);
      }
    );
  }, 20_000);

  /** The computed values of `props` on the first element `selector` finds. */
  const drawn = (page: Page, selector: string, props: string[]) =>
    page.evaluate<string[]>(
      `(() => { const s = getComputedStyle(document.querySelector(${JSON.stringify(selector)})); return ${JSON.stringify(props)}.map((p) => s.getPropertyValue(p)); })()`
    );
  /** The tone the form is drawn in, as its placement hands it the variant. */
  const TONES = ['default', 'inverse'] as const;
  /** The site's colours as the theme's stylesheet sets them, each one distinct so the test can tell which is drawn. */
  const COLORS = `:root { --so-color-text: rgb(17, 17, 17); --so-color-on-inverse: rgb(240, 240, 240); --so-color-surface: rgb(255, 255, 255);
      --so-color-inverse: rgb(20, 33, 29); --so-color-error: rgb(160, 20, 60); --so-color-error-on-inverse: rgb(255, 160, 150); }`;
  /** The error colour each tone draws in, from `COLORS`. */
  const ERROR_BY_TONE = [
    ['default', 'rgb(160, 20, 60)'],
    ['muted', 'rgb(160, 20, 60)'],
    ['inverse', 'rgb(255, 160, 150)']
  ] as const;
  /** Sent from a script, which has the browser refuse every unanswered field in one attempt; resolves once they show. */
  const refuseAll = async (page: Page) => {
    await page.evaluate(`document.querySelector('form').requestSubmit()`);
    await expect.poll(() => page.locator('.so-form__control[aria-invalid="true"]').count()).toBe(3);
  };

  /** An unanswered question's rings. */
  const RING = '.so-form__choices[aria-invalid="true"] .so-form__box';
  /** Under the pointer, read once an edge has had time to ease to whatever it turns to (a poll would take the first). */
  const settle = (page: Page) => page.waitForTimeout(400);

  it('does not present the browser’s field messages as the page’s language or direction (#1525)', async () => {
    await withForm({ provider: 'netlify', formName: 'contact', fields: [...FIELDS, CHOICE] }, async ({ page, field, button, fetches }) => {
      /**
       * The page's direction, and each message: whether it is its control's own words (found as a screen reader
       * does, by description), and whether its first line starts beside the icon, on the page's side of the row.
       */
      const shown = () =>
        page.evaluate(`({
          page: document.documentElement.lang + ' ' + getComputedStyle(document.body).direction,
          messages: [...document.querySelectorAll('.so-form__error bdi')].map((el) => {
            // The box each line of the words takes, read from the text itself.
            const words = document.createRange();
            words.selectNodeContents(el);
            const lines = [...words.getClientRects()], row = el.parentElement.getBoundingClientRect();
            // The rightmost edge of the first line on a right-to-left page, the leftmost on a left-to-right one.
            const first = lines.filter((r) => Math.abs(r.top - lines[0].top) < 2);
            const rtl = getComputedStyle(el.parentElement).direction === 'rtl';
            return {
              lang: el.getAttribute('lang'), direction: getComputedStyle(el).direction,
              own: el.textContent === document.querySelector('[aria-describedby="' + el.closest('p').id + '"]').validationMessage,
              wraps: lines.some((r) => r.top - lines[0].top > 2),
              byIcon: Math.abs(rtl ? row.right - Math.max(...first.map((r) => r.right)) : Math.min(...first.map((r) => r.left)) - row.left) < 2
            };
          })
        })`);
      const each = (direction: string) => Array(4).fill({ lang: '', direction, own: true, wraps: true, byIcon: true });
      // Narrow enough that a message wraps, where a line aligned by its own direction would leave the icon.
      await page.addStyleTag({ content: '#app { width: 7rem }' });
      // The words are the browser's own, in a language the page cannot know: English here, in an Arabic page.
      await page.evaluate(`document.documentElement.lang = 'ar-MA'; document.documentElement.dir = 'rtl'`);
      await button.click();
      await expect.poll(shown).toEqual({ page: 'ar-MA rtl', messages: each('ltr') });
      expect(await fetches()).toBe(0);
      // And the other way about: an Arabic browser on an English page, each control with words of its own.
      await page.evaluate(`
        document.documentElement.lang = 'en'; document.documentElement.dir = 'ltr';
        for (const proto of [HTMLInputElement.prototype, HTMLTextAreaElement.prototype])
          Object.defineProperty(proto, 'validationMessage', { get() { return 'يرجى ملء هذا الحقل المطلوب قبل الإرسال: ' + this.name; } });
      `);
      await field('Name').press('Enter');
      await expect.poll(shown).toEqual({ page: 'en ltr', messages: each('rtl') });
    });
  }, 20_000);

  it('draws what is wrong in one colour on either ground, with a heavier edge kept under the pointer, and a failed send says so in it', async () => {
    for (const tone of TONES)
      await withForm(
        { provider: 'endpoint', endpoint: `${ORIGIN}/f/abc`, fields: [...FIELDS, CHOICE], variant_tone: tone },
        async ({ page, field, button, nextPost, alert }) => {
          await page.addStyleTag({ content: COLORS });
          await refuseAll(page);
          const wrong = page.locator('.so-form__control[aria-invalid="true"]').first();
          const [colour] = await drawn(page, '.so-form__error', ['color']);
          // On the light ground and on the dark one, what is wrong never reads in the ground's own colour.
          expect(colour, tone).not.toBe((await drawn(page, '.so-form', ['background-color']))[0]);
          // The field's edge in that colour, a second pixel inset so nothing moves. Polled: the edge eases in.
          await expect
            .poll(() => drawn(page, '.so-form__control[aria-invalid="true"]', ['border-top-color']), { message: tone })
            .toEqual([colour]);
          expect((await drawn(page, '.so-form__control[aria-invalid="true"]', ['box-shadow']))[0], tone).toMatch(
            /^rgb\(.+\) 0px 0px 0px 1px inset$/
          );
          // The unanswered choices' rings too.
          await expect.poll(() => drawn(page, RING, ['border-top-color']), { message: `${tone} choices` }).toEqual([colour]);
          expect((await drawn(page, RING, ['box-shadow']))[0], `${tone} choices`).toMatch(/^rgb\(.+\) 0px 0px 0px 1px inset$/);
          // A field to put right keeps its edge under the pointer once it no longer has focus.
          await page.evaluate(`document.activeElement.blur()`);
          await wrong.hover();
          await expect
            .poll(() => page.evaluate(`document.querySelector('.so-form__control[aria-invalid="true"]').matches(':hover:not(:focus)')`))
            .toBe(true);
          await settle(page);
          expect(await drawn(page, '.so-form__control[aria-invalid="true"]', ['border-top-color']), `${tone} on hover`).toEqual([colour]);
          // A failed send says so in the same colour.
          await field('Name').fill('Ada');
          await field('Email').fill('ada@example.com');
          await field('Message').fill('Hello');
          await page.getByRole('radio', { name: 'Kitchen' }).check();
          await button.click();
          await (await nextPost()).respond(500);
          await expect.poll(alert).toBe(FAILED);
          expect(await drawn(page, '.so-form__status[role="alert"]', ['color']), tone).toEqual([colour]);
        }
      );
  }, 30_000);

  it('keeps an unanswered question’s rings in the colour of what is wrong under the pointer', async () => {
    for (const tone of TONES)
      await withForm(
        { provider: 'endpoint', endpoint: `${ORIGIN}/f/abc`, fields: [...FIELDS, CHOICE], variant_tone: tone },
        async ({ page }) => {
          await page.addStyleTag({ content: COLORS });
          await refuseAll(page);
          const [colour] = await drawn(page, '.so-form__error', ['color']);
          await page.locator('.so-form__choices[aria-invalid="true"] .so-form__option').first().hover();
          await settle(page);
          expect(await drawn(page, RING, ['border-top-color']), `${tone} choice on hover`).toEqual([colour]);
          // Held down, before the choice is made, it keeps it too.
          await page.mouse.down();
          await settle(page);
          expect(await page.locator('.so-form__choices[aria-invalid="true"]').count(), tone).toBe(1);
          expect(await drawn(page, RING, ['border-top-color']), `${tone} choice pressed`).toEqual([colour]);
        }
      );
  }, 30_000);

  it('draws what is wrong in the error colour of the form’s ground: the light grounds’, or dark sections’ (#1016)', async () => {
    for (const [tone, ground] of ERROR_BY_TONE)
      await withForm({ provider: 'endpoint', endpoint: `${ORIGIN}/f/abc`, fields: FIELDS, variant_tone: tone }, async ({ page }) => {
        await page.addStyleTag({ content: COLORS });
        await refuseAll(page);
        expect(await drawn(page, '.so-form__error', ['color']), tone).toEqual([ground]);
        await expect
          .poll(() => drawn(page, '.so-form__control[aria-invalid="true"]', ['border-top-color']), { message: tone })
          .toEqual([ground]);
      });
  }, 30_000);

  it('draws the signup’s one-row field to put right in the error colour of its card, and a failed send says so in it (#1310)', async () => {
    const signup = await bundleForm('block.signup');
    const edge = ['border-top-color', 'border-top-style', 'box-shadow'];
    const wrong = (colour: string) => [colour, 'solid', `${colour} 0px 0px 0px 1px inset`];
    for (const [tone, colour] of ERROR_BY_TONE)
      await withForm(
        { provider: 'endpoint', endpoint: `${ORIGIN}/f/abc`, fields: [FIELDS[1]], variant_tone: tone },
        async ({ page, field, nextPost, alert }) => {
          await page.addStyleTag({ content: COLORS });
          // Nothing is marked before there is something to put right.
          await expect.poll(async () => (await drawn(page, '.so-form__row', ['border-top-color']))[0], { message: tone }).not.toBe(colour);
          await page.evaluate(`document.querySelector('form').requestSubmit()`);
          await expect.poll(() => drawn(page, '.so-form__error', ['color']), { message: tone }).toEqual([colour]);
          // Wide enough, the row carries the field's edge.
          expect(await drawn(page, '.so-form__row', ['flex-direction']), tone).toEqual(['row']);
          await expect.poll(() => drawn(page, '.so-form__row', edge), { message: tone }).toEqual(wrong(colour));
          // Narrow, the field and its button stack, and the field carries it.
          await page.setViewportSize({ width: 360, height: 700 });
          await expect
            .poll(() => drawn(page, '.so-form__control[aria-invalid="true"]', edge), { message: `${tone} stacked` })
            .toEqual(wrong(colour));
          expect(await drawn(page, '.so-form__row', ['flex-direction']), tone).toEqual(['column']);
          await field('Email').fill('ada@example.com');
          // The signup's button sits with its field rather than in a row of actions.
          await page.locator('.so-form__send').click();
          await (await nextPost()).respond(500);
          await expect.poll(alert).toBe(FAILED);
          expect(await drawn(page, '.so-form__status[role="alert"]', ['color']), tone).toEqual([colour]);
        },
        signup
      );
  }, 60_000);

  it.each(['contact.form', 'block.signup'])(
    'keeps the empty boxes of %s’s unanswered questions in the error colour, hovered and held down (#1310)',
    async (componentId) => {
      const formScript = await bundleForm(componentId);
      const agree = { id: 'f5', label: 'I agree to the terms', name: 'agree', type: 'checkbox', required: true, placeholder: '' };
      for (const [tone, colour] of ERROR_BY_TONE)
        await withForm(
          { provider: 'endpoint', endpoint: `${ORIGIN}/f/abc`, fields: [FIELDS[1], CHOICE, agree], variant_tone: tone },
          async ({ page }) => {
            await page.addStyleTag({ content: COLORS });
            const radio = '.so-form__box--radio';
            const check = '.so-form__box:not(.so-form__box--radio)';
            for (const box of [radio, check])
              expect((await drawn(page, box, ['border-top-color']))[0], `${tone} ${box} before`).not.toBe(colour);
            // A box with nothing wrong still answers the pointer.
            const resting = await drawn(page, radio, ['border-top-color', 'background-color']);
            await page
              .locator('.so-form__option')
              .filter({ has: page.locator(radio) })
              .first()
              .hover();
            await expect
              .poll(() => drawn(page, radio, ['border-top-color', 'background-color']), { message: `${tone} valid hover` })
              .not.toEqual(resting);
            await page.mouse.move(0, 0);
            await page.evaluate(`document.querySelector('form').requestSubmit()`);
            for (const box of [radio, check]) {
              const edge = ['border-top-color', 'box-shadow'];
              const wrong = [colour, `${colour} 0px 0px 0px 1px inset`];
              await page.mouse.move(0, 0);
              await expect.poll(() => drawn(page, box, edge), { message: `${tone} ${box}` }).toEqual(wrong);
              const fill = await drawn(page, box, ['background-color']);
              await page
                .locator('.so-form__option')
                .filter({ has: page.locator(box) })
                .first()
                .hover();
              await settle(page);
              expect(await drawn(page, box, edge), `${tone} ${box} hovered`).toEqual(wrong);
              expect(await drawn(page, box, ['background-color']), `${tone} ${box} hovered fill`).toEqual(fill);
              await page.mouse.down();
              await settle(page);
              expect(await drawn(page, box, edge), `${tone} ${box} held down`).toEqual(wrong);
              // Let go away from the box, so nothing is chosen.
              await page.mouse.move(0, 0);
              await page.mouse.up();
            }
          },
          formScript
        );
    },
    90_000
  );

  it('refuses to send two answers under one key, and says why (issue #198)', async () => {
    // The stock form with "EMAIL" typed into Phone's field name, as in the issue.
    const fields = [
      { id: 'item-1', label: 'Name', name: 'name', type: 'text', required: true, placeholder: '' },
      { id: 'item-2', label: 'Email', name: 'email', type: 'email', required: true, placeholder: '' },
      { id: 'item-3', label: 'Phone', name: 'EMAIL', type: 'tel', required: false, placeholder: '' },
      { id: 'item-4', label: 'Message', name: 'message', type: 'textarea', required: true, placeholder: '' }
    ];
    await withForm({ provider: 'netlify', formName: 'contact', fields }, async ({ page, field, button, notice, posts, fetches }) => {
      // Any POST, a native one included, is counted the moment it starts.
      let sends = 0;
      page.on('request', (r) => void (r.method() === 'POST' && sends++));
      await field('Name').fill('Ada');
      await field('Email').fill('ada@example.com');
      await field('Phone').fill('+44 20 7946 0000');
      await field('Message').fill('Hello');
      expect(await button.isDisabled()).toBe(true);
      expect(await notice()).toBe('Two fields of this form have the same name, so it cannot be sent.');
      // Neither Enter nor a scripted submit sends it.
      await field('Email').press('Enter');
      await page.evaluate(`document.querySelector('form').requestSubmit()`);
      await page.waitForTimeout(250);
      expect(await fetches()).toBe(0);
      expect(sends).toBe(0);
      expect(posts).toHaveLength(0);
    });
  }, 20_000);

  it('sends each answer under its own key after fields are added, renamed, reordered, saved, reopened and exported', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-form-post-'));
    try {
      const start = createStarterState('business', 'Test Studio', false);
      const defId = installComponent(start, 'contact.form');
      const node = makeInstance(start.components[defId], { provider: 'netlify', formName: 'contact' });
      const home = start.pages[start.site.homePageId];
      home.nodes[node.id] = node;
      home.rootIds.push(node.id);
      const session = await ProjectSession.create(dir, start);
      const fieldsIn = (s: ProjectState) => (s.pages[s.site.homePageId].nodes[node.id] as InstanceNode).props.fields as ListItem[];
      const idOf = (label: string) => fieldsIn(session.state).find((f) => f.label === label)!.id;
      const edit = async (op: Record<string, unknown>) => {
        const r = await session.apply(
          { operations: [{ owner: { kind: 'page', id: start.site.homePageId }, nodeId: node.id, prop: 'fields', ...op } as EditOperation] },
          { label: 'Edit fields' }
        );
        expect(r.ok).toBe(true);
      };
      await edit({ type: 'instance.listInsert', item: { label: 'Company' } });
      await edit({ type: 'instance.setProp', itemId: idOf('Phone'), field: 'name', value: 'EMAIL' });
      expect(
        validateState(session.state)
          .filter((d) => d.code === 'FORM_FIELD_KEYS')
          .map((d) => d.message)
      ).toEqual([expect.stringContaining('“Email” and “Phone” fields are both sent as “email”')]);
      await edit({ type: 'instance.setProp', itemId: idOf('Phone'), field: 'name', value: '' });
      await edit({ type: 'instance.setProp', itemId: idOf('Email'), field: 'label', value: 'Courriel' });
      await edit({ type: 'instance.listMove', itemId: idOf('Company'), index: 0 });
      await session.close();

      const again = await ProjectSession.open(dir, 'test');
      let fields: ListItem[];
      try {
        expect(fieldsIn(again.state).map((f) => [f.label, f.name])).toEqual([
          ['Company', 'company'],
          ['Name', 'name'],
          ['Courriel', 'email'],
          ['Phone', 'phone'],
          ['Message', 'message']
        ]);
        const files = generateProject(again.state);
        // The export ships the component this suite runs; the form is mounted with the fields its page passes.
        expect(files.get(defFile(again.state.components[defId]))).toBe(exportedFormSource());
        const emitted = /^\tfields=\{(.*)\}$/m.exec(files.get('src/routes/+page.svelte')!);
        if (!emitted) throw new Error('The exported page passes the form no fields');
        fields = JSON.parse(emitted[1]);
        expect(fields.map((f) => f.name)).toEqual(['company', 'name', 'email', 'phone', 'message']);
      } finally {
        await again.close();
      }

      await withForm({ provider: 'netlify', formName: 'contact', fields }, async ({ field, button, nextPost }) => {
        await field('Company').fill('Acme');
        await field('Name').fill('Ada');
        await field('Courriel').fill('ada@example.com');
        await field('Phone').fill('+44 20 7946 0000');
        await field('Message').fill('Hello');
        await button.click();
        const post = await nextPost();
        expect(post.entries).toEqual([
          ['form-name', 'contact'],
          ['company', 'Acme'],
          ['name', 'Ada'],
          ['email', 'ada@example.com'],
          ['phone', '+44 20 7946 0000'],
          ['message', 'Hello'],
          ['bot-field', '']
        ]);
        await post.respond(200);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  describe('single-choice questions and checkboxes (issue #238)', () => {
    const SERVICE = 'Which service are you interested in?';
    const ENDPOINT = `${ORIGIN}/f/abc`;
    let serverForm: Component<Record<string, unknown>>;
    let dir: string;

    beforeAll(async () => {
      // The exported component rendered on the server, as a page reaches a visitor whose JavaScript is off.
      mkdirSync(resolve('.tmp'), { recursive: true });
      dir = mkdtempSync(join(resolve('.tmp'), 'contact-form-ssr-'));
      // Beside the runtime it imports, as in the exported site.
      mkdirSync(join(dir, 'components'));
      mkdirSync(join(dir, 'runtime'));
      for (const file of ['visitor-text.js', 'util.js'])
        writeFileSync(join(dir, 'runtime', file), exportedSite().files.get(`${RUNTIME_DIR}/${file}`)!);
      // The page the server renders, which a test can name for another page of the site.
      writeFileSync(
        join(dir, 'app-state.js'),
        "export const page = { get url() { return new URL(globalThis.soTestPagePath ?? '/contact/', 'https://site.test/'); } };\n"
      );
      const code = compile(exportedFormSource(), { filename: 'ContactForm.svelte', generate: 'server', runes: true }).js.code;
      writeFileSync(join(dir, 'app-paths.js'), `export const resolve = (route) => (globalThis.soTestBase ?? '') + route; ${ASSET_STUB}\n`);
      const richText = writeServerRichRuntime(dir, exportedSite().files, join(dir, 'app-paths.js'));
      writeFileSync(
        join(dir, 'components', 'form.js'),
        richText(code)
          .replace(/(["'])\$app\/state\1/g, JSON.stringify(join(dir, 'app-state.js')))
          .replace(/(["'])\$app\/paths\1/g, JSON.stringify(join(dir, 'app-paths.js')))
      );
      serverForm = (await import(/* @vite-ignore */ join(dir, 'components', 'form.js'))).default;
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it('is told apart in the built page when it sends through Netlify Forms, which the export preview cannot deliver (#1875)', () => {
      const fields = authoredFields({ provider: 'netlify', formName: 'contact' });
      expect(netlifyFormMarkup(render(serverForm, { props: { provider: 'netlify', formName: 'contact', fields } }).body)).toBe(true);
      expect(netlifyFormMarkup(render(serverForm, { props: { provider: 'endpoint', endpoint: ENDPOINT, fields } }).body)).toBe(false);
      // A form name the server writes before the attribute, with a ">" in it, is still inside the form's tag.
      expect(netlifyFormMarkup(render(serverForm, { props: { provider: 'netlify', formName: 'Sales > Enterprise', fields } }).body)).toBe(
        true
      );
      // Markup written another way: single quotes, an attribute without a value, and the word only as some other value.
      expect(netlifyFormMarkup(`<form novalidate class='a > b' data-netlify='true'>`)).toBe(true);
      expect(netlifyFormMarkup(`<form title="data-netlify=true" data-netlify="false"><p data-netlify="true">`)).toBe(false);
    });

    /**
     * The fields of a form authored in the editor and exported: the stock fields, then a required question whose
     * second choice was renamed after it was made, an optional checkbox and a required one.
     */
    function authoredFields(props: Record<string, unknown>): Array<Record<string, unknown>> {
      const s = createStarterState('business', 'Test Studio', false);
      const defId = installComponent(s, 'contact.form');
      const node = makeInstance(s.components[defId], props);
      const home = s.pages[s.site.homePageId];
      home.nodes[node.id] = node;
      home.rootIds.push(node.id);
      const at = (op: Record<string, unknown>) =>
        ({ owner: { kind: 'page', id: s.site.homePageId }, nodeId: node.id, prop: 'fields', ...op }) as EditOperation;
      let state = applyOperations(s, [
        at({
          type: 'instance.listInsert',
          item: { label: SERVICE, type: 'choice', required: true, options: ['Kitchen', 'Lighting', 'Other'] }
        }),
        at({ type: 'instance.listInsert', item: { label: 'Send me a copy', type: 'checkbox' } }),
        at({ type: 'instance.listInsert', item: { label: 'I agree to be contacted', type: 'checkbox', required: true } })
      ]).state;
      const service = ((state.pages[state.site.homePageId].nodes[node.id] as InstanceNode).props.fields as ListItem[]).find(
        (f) => f.label === SERVICE
      )!;
      const renamed = (service.options as Array<Record<string, string>>).map((o) =>
        o.label === 'Lighting' ? { ...o, label: 'Éclairage' } : o
      );
      state = applyOperations(state, [at({ type: 'instance.setProp', itemId: service.id, field: 'options', value: renamed })]).state;
      const files = generateProject(state);
      expect(files.get(defFile(state.components[defId]))).toBe(exportedFormSource());
      const emitted = /^\tfields=\{(.*)\}$/m.exec(files.get('src/routes/+page.svelte')!);
      if (!emitted) throw new Error('The exported page passes the form no fields');
      return JSON.parse(emitted[1]);
    }

    /** What the service receives: the stock answers, the renamed choice under the value it was made with, consent. */
    const ANSWERS: Array<[string, string]> = [
      ['name', 'Ada'],
      ['email', 'ada@example.com'],
      ['phone', ''],
      ['message', 'A new kitchen'],
      ['which-service-are-you-interested-in', 'Lighting'],
      ['i-agree-to-be-contacted', 'yes']
    ];

    /** Fills in the text answers, then shows that neither the unanswered question nor unticked consent lets it go. */
    async function answerAll(page: Page, submit: () => Promise<void>, sent: () => Promise<number> | number) {
      // The question is a radio group named by its legend.
      const question = page.getByRole('radiogroup', { name: SERVICE });
      expect(await question.getByRole('radio').count()).toBe(3);
      expect(await question.getByRole('radio', { name: 'Éclairage', exact: true }).getAttribute('value')).toBe('Lighting');
      await page.locator('form').getByLabel('Name').fill('Ada');
      await page.locator('form').getByLabel('Email').fill('ada@example.com');
      await page.locator('form').getByLabel('Message').fill('A new kitchen');
      await submit();
      await page.waitForTimeout(250);
      expect(await sent()).toBe(0);
      expect(await page.locator('input[type="radio"]:invalid').count()).toBe(3);
      await question.getByRole('radio', { name: 'Éclairage', exact: true }).check();
      expect(await page.locator('input[type="radio"]:invalid').count()).toBe(0);
      await submit();
      await page.waitForTimeout(250);
      expect(await sent()).toBe(0);
      // Only the required checkbox holds it back; the optional one is simply not sent while unticked.
      expect(await page.locator('input[type="checkbox"]:invalid').count()).toBe(1);
      await page.getByRole('checkbox', { name: 'I agree to be contacted' }).check();
      expect(await page.getByRole('checkbox', { name: 'Send me a copy' }).isChecked()).toBe(false);
    }

    it('asks with labelled native controls, sends nothing until required answers are given, then sends the visitor’s choice', async () => {
      const fields = authoredFields({ provider: 'netlify', formName: 'contact' });
      await withForm(
        { provider: 'netlify', formName: 'contact', fields },
        async ({ page, button, status, alert, nextPost, fetches, posts }) => {
          await answerAll(page, () => button.click(), fetches);
          await button.click();
          const failed = await nextPost();
          expect(failed.entries).toEqual([['form-name', 'contact'], ...ANSWERS, ['bot-field', '']]);
          // While the reply is held back the answers cannot change, as the text fields cannot.
          const kitchen = page.getByRole('radio', { name: 'Kitchen' });
          const agree = page.getByRole('checkbox', { name: 'I agree to be contacted' });
          await expect.poll(() => kitchen.isDisabled()).toBe(true);
          expect(await agree.isDisabled()).toBe(true);
          expect(await page.getByRole('checkbox', { name: 'Send me a copy' }).isDisabled()).toBe(true);
          await failed.respond(500);
          await expect.poll(alert).toBe(FAILED);
          // A failure keeps every answer, and lets the visitor change them again.
          expect(await page.getByRole('radio', { name: 'Éclairage' }).isChecked()).toBe(true);
          expect(await agree.isChecked()).toBe(true);
          expect(await kitchen.isEnabled()).toBe(true);
          await page.getByRole('checkbox', { name: 'Send me a copy' }).check();
          await button.click();
          const sent = await nextPost();
          expect(sent.entries).toEqual([
            ['form-name', 'contact'],
            ...ANSWERS.slice(0, 5),
            ['send-me-a-copy', 'yes'],
            ANSWERS[5],
            ['bot-field', '']
          ]);
          await sent.respond(200);
          await expect.poll(status).toBe(SENT);
          expect(await page.locator('input:checked').count()).toBe(0);
          expect(await kitchen.isEnabled()).toBe(true);
          expect(posts).toHaveLength(2);
        }
      );
    }, 20_000);

    it('refuses to send while a question has nothing to choose from, and says why', async () => {
      const fields = [
        ...FIELDS,
        { id: 'f4', label: SERVICE, name: 'service', type: 'choice', required: true, placeholder: '', options: [] }
      ];
      await withForm({ provider: 'netlify', formName: 'contact', fields }, async ({ page, button, notice, fetches }) => {
        expect(await page.getByRole('radiogroup', { name: SERVICE }).getByRole('radio').count()).toBe(0);
        expect(await button.isDisabled()).toBe(true);
        expect(await notice()).toBe('A question in this form has no answers to choose from yet, so it cannot be sent.');
        await page.evaluate(`document.querySelector('form').requestSubmit()`);
        await page.waitForTimeout(250);
        expect(await fetches()).toBe(0);
      });
    }, 20_000);

    it('sends the same answers without JavaScript, and the browser holds back an unanswered required one', async () => {
      const props = { provider: 'endpoint', endpoint: ENDPOINT };
      const fields = authoredFields(props);
      const html = render(serverForm, { props: { ...props, fields } }).body;
      const context = await browser.newContext({ javaScriptEnabled: false });
      try {
        const page = await context.newPage();
        const posts: Array<{ url: string; type: string; entries: Array<[string, string]> }> = [];
        await page.route(`${ORIGIN}/**`, async (route) => {
          const request = route.request();
          if (request.method() === 'GET')
            return route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><html><head><meta charset="utf-8"></head><body><main>${html}</main></body></html>`
            });
          const type = request.headers()['content-type'] ?? '';
          const data = await new Response(request.postDataBuffer(), { headers: { 'content-type': type } }).formData();
          posts.push({ url: request.url(), type, entries: [...data].map(([k, v]) => [k, String(v)]) });
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><p>Received</p>' });
        });
        await page.goto(`${ORIGIN}/contact/`);
        const button = page.getByRole('button', { name: 'Send message' });
        await answerAll(
          page,
          () => button.click(),
          () => posts.length
        );
        await Promise.all([page.waitForURL(ENDPOINT), button.click()]);
        // An ordinary form post, straight to the service.
        expect(posts).toEqual([{ url: ENDPOINT, type: 'application/x-www-form-urlencoded', entries: [...ANSWERS, ['_gotcha', '']] }]);
      } finally {
        await context.close();
      }
    }, 20_000);

    it('posts to one of the site’s own API endpoints without JavaScript, below the path the site is published under (#1879)', async () => {
      (globalThis as { soTestBase?: string }).soTestBase = '/studio';
      let html: string;
      try {
        html = render(serverForm, { props: { provider: 'endpoint', endpoint: '/api/contact', fields: FIELDS } }).body;
      } finally {
        delete (globalThis as { soTestBase?: string }).soTestBase;
      }
      const context = await browser.newContext({ javaScriptEnabled: false });
      try {
        const page = await context.newPage();
        const posts: string[] = [];
        await page.route(`${ORIGIN}/**`, async (route) => {
          const request = route.request();
          if (request.method() === 'GET')
            return route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><html><head><meta charset="utf-8"></head><body><main>${html}</main></body></html>`
            });
          posts.push(request.url());
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><p>Received</p>' });
        });
        await page.goto(`${ORIGIN}/studio/contact/`);
        for (const [label, value] of [
          ['Name', 'Ada'],
          ['Email', 'ada@example.com'],
          ['Message', 'Hello']
        ])
          await page.locator('form').getByLabel(label).fill(value);
        await Promise.all([page.waitForURL(`${ORIGIN}/studio/api/contact`), page.getByRole('button', { name: 'Send message' }).click()]);
        expect(posts).toEqual([`${ORIGIN}/studio/api/contact`]);
      } finally {
        await context.close();
      }
    }, 20_000);
  });

  describe('dropdowns, dates, times and hidden fields (issue #1337)', () => {
    const ENDPOINT = `${ORIGIN}/f/abc`;
    const SUITES = [
      { id: 's1', label: 'Garden suite', value: 'Garden' },
      { id: 's2', label: 'Harbour suite', value: 'Harbour' }
    ];
    /** An enquiry about a stay: a required dropdown, an optional one with its own prompt, a date, a time, two hidden fields. */
    const STAY = [
      { id: 'f1', label: 'Name', name: 'name', type: 'text', required: true, placeholder: '' },
      { id: 'f2', label: 'Suite', name: 'suite', type: 'select', required: true, placeholder: '', options: SUITES },
      {
        id: 'f3',
        label: 'Budget',
        name: 'budget',
        type: 'select',
        required: false,
        placeholder: 'No preference',
        options: [{ id: 'b1', label: 'Under 500', value: 'Under 500' }]
      },
      { id: 'f4', label: 'Arrival', name: 'arrival', type: 'date', required: true, placeholder: '' },
      { id: 'f5', label: 'Check-in time', name: 'check-in', type: 'time', required: false, placeholder: '' },
      { id: 'f6', label: 'Listing', name: 'listing', type: 'hidden', required: false, placeholder: '', value: '' },
      { id: 'f7', label: 'Campaign', name: 'campaign', type: 'hidden', required: false, placeholder: '', value: ' Spring campaign ' },
      // Only spaces is no value of its own: it sends the page too.
      { id: 'f8', label: 'Page', name: 'page', type: 'hidden', required: false, placeholder: '', value: '   ' }
    ];
    const hidden = (page: Page) =>
      page.evaluate<Array<[string, string]>>(
        `[...document.querySelectorAll('main form input[type="hidden"]')].map((i) => [i.name, i.value])`
      );
    const optionsOf = (page: Page, label: string) => page.locator('form').getByLabel(label).locator('option').allInnerTexts();
    let serverForm: Component<Record<string, unknown>>;
    let dir: string;

    beforeAll(async () => {
      // The exported component rendered on the server, as a page reaches a visitor whose JavaScript is off.
      mkdirSync(resolve('.tmp'), { recursive: true });
      dir = mkdtempSync(join(resolve('.tmp'), 'contact-form-fields-ssr-'));
      mkdirSync(join(dir, 'components'));
      mkdirSync(join(dir, 'runtime'));
      for (const file of ['visitor-text.js', 'util.js'])
        writeFileSync(join(dir, 'runtime', file), exportedSite().files.get(`${RUNTIME_DIR}/${file}`)!);
      writeFileSync(
        join(dir, 'app-state.js'),
        "export const page = { get url() { return new URL(globalThis.soTestPagePath ?? '/contact/', 'https://site.test/'); } };\n"
      );
      const code = compile(exportedFormSource(), { filename: 'ContactForm.svelte', generate: 'server', runes: true }).js.code;
      writeFileSync(join(dir, 'app-paths.js'), `export const resolve = (route) => (globalThis.soTestBase ?? '') + route; ${ASSET_STUB}\n`);
      const richText = writeServerRichRuntime(dir, exportedSite().files, join(dir, 'app-paths.js'));
      writeFileSync(
        join(dir, 'components', 'form.js'),
        richText(code)
          .replace(/(["'])\$app\/state\1/g, JSON.stringify(join(dir, 'app-state.js')))
          .replace(/(["'])\$app\/paths\1/g, JSON.stringify(join(dir, 'app-paths.js')))
      );
      serverForm = (await import(/* @vite-ignore */ join(dir, 'components', 'form.js'))).default;
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it('asks with a labelled dropdown, date and time, holds back what is missing, and sends the answers with the hidden fields', async () => {
      const props = { provider: 'netlify', formName: 'contact', fields: STAY };
      await withForm(props, async ({ page, field, button, status, nextPost, fetches, leave, arrive, onPage }) => {
        expect(await page.evaluate<string[]>(`[...document.querySelectorAll('main form select')].map((el) => el.id)`)).toEqual([
          await field('Suite').getAttribute('id'),
          await field('Budget').getAttribute('id')
        ]);
        // Until an answer is picked the dropdown says so in the site's words, or in its own placeholder.
        expect(await optionsOf(page, 'Suite')).toEqual(['Choose an answer', 'Garden suite', 'Harbour suite']);
        expect(await optionsOf(page, 'Budget')).toEqual(['No preference', 'Under 500']);
        expect(await field('Arrival').getAttribute('type')).toBe('date');
        expect(await field('Check-in time').getAttribute('type')).toBe('time');
        // Hidden fields are sent, never shown: no label, no row.
        expect(await page.locator('form').innerText()).not.toMatch(/Listing|Campaign/);
        expect(await hidden(page)).toEqual([
          ['form-name', 'contact'],
          ['listing', '/contact/'],
          ['campaign', 'Spring campaign'],
          ['page', '/contact/']
        ]);

        await field('Name').fill('Ada');
        await button.click();
        await page.waitForTimeout(250);
        expect(await fetches()).toBe(0);
        // The required dropdown and date are what is wrong, each said under it; the optional ones are not.
        expect(await field('Suite').getAttribute('aria-invalid')).toBe('true');
        expect(await field('Arrival').getAttribute('aria-invalid')).toBe('true');
        expect(await field('Budget').getAttribute('aria-invalid')).toBeNull();
        expect(await page.evaluate<string | null>(`document.activeElement?.getAttribute('name') ?? null`)).toBe('suite');
        await field('Suite').selectOption({ label: 'Harbour suite' });
        expect(await field('Suite').getAttribute('aria-invalid')).toBeNull();
        await field('Arrival').fill('2026-03-14');
        await field('Check-in time').fill('09:30');
        await button.click();
        const post = await nextPost();
        expect(post.entries).toEqual([
          ['form-name', 'contact'],
          ['name', 'Ada'],
          ['suite', 'Harbour'],
          ['budget', ''],
          ['arrival', '2026-03-14'],
          ['check-in', '09:30'],
          ['listing', '/contact/'],
          ['campaign', 'Spring campaign'],
          ['page', '/contact/'],
          ['bot-field', '']
        ]);
        // While the reply is held back the dropdown is locked, as the text fields are.
        await expect.poll(() => field('Suite').isDisabled()).toBe(true);
        expect(await field('Arrival').isEditable()).toBe(false);
        await post.respond(200);
        await expect.poll(status).toBe(SENT);
        // The visitor's answers are emptied; the hidden fields are the page's, and stay.
        expect(await field('Suite').inputValue()).toBe('');
        expect(await field('Arrival').inputValue()).toBe('');
        expect(await field('Suite').isEnabled()).toBe(true);
        expect((await hidden(page)).slice(1)).toEqual([
          ['listing', '/contact/'],
          ['campaign', 'Spring campaign'],
          ['page', '/contact/']
        ]);
        // On a listing's own page the same form sends that page.
        await leave();
        await onPage('/suites/oak/');
        await arrive([props]);
        expect((await hidden(page)).slice(1)).toEqual([
          ['listing', '/suites/oak/'],
          ['campaign', 'Spring campaign'],
          ['page', '/suites/oak/']
        ]);
      });
    }, 20_000);

    it('refuses to send while a dropdown has nothing to choose from, and says why', async () => {
      const fields = [
        ...FIELDS,
        { id: 'f4', label: 'Suite', name: 'suite', type: 'select', required: false, placeholder: '', options: [{ id: 'o1', label: '  ' }] }
      ];
      await withForm({ provider: 'netlify', formName: 'contact', fields }, async ({ page, button, notice, fetches }) => {
        expect(await optionsOf(page, 'Suite')).toEqual(['Choose an answer']);
        expect(await button.isDisabled()).toBe(true);
        expect(await notice()).toBe('A question in this form has no answers to choose from yet, so it cannot be sent.');
        await page.evaluate(`document.querySelector('form').requestSubmit()`);
        await page.waitForTimeout(250);
        expect(await fetches()).toBe(0);
      });
    }, 20_000);

    it('sends the page it was rendered for without JavaScript, and the browser holds back an unpicked required dropdown', async () => {
      const props = { provider: 'endpoint', endpoint: ENDPOINT, fields: STAY };
      // The address the page was rendered for, query and fragment included: only its path is sent.
      (globalThis as { soTestPagePath?: string }).soTestPagePath = '/suites/oak/?campaign=spring#enquire';
      let html: string;
      try {
        html = render(serverForm, { props }).body;
      } finally {
        delete (globalThis as { soTestPagePath?: string }).soTestPagePath;
      }
      const context = await browser.newContext({ javaScriptEnabled: false });
      try {
        const page = await context.newPage();
        const posts: Array<Array<[string, string]>> = [];
        await page.route(`${ORIGIN}/**`, async (route) => {
          const request = route.request();
          if (request.method() === 'GET')
            return route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><html><head><meta charset="utf-8"></head><body><main>${html}</main></body></html>`
            });
          const data = await new Response(request.postDataBuffer(), {
            headers: { 'content-type': request.headers()['content-type'] ?? '' }
          }).formData();
          posts.push([...data].map(([k, v]) => [k, String(v)]));
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><p>Received</p>' });
        });
        await page.goto(`${ORIGIN}/suites/oak/?campaign=spring#enquire`);
        const field = (label: string) => page.locator('form').getByLabel(label);
        const button = page.getByRole('button', { name: 'Send message' });
        await field('Name').fill('Ada');
        await field('Arrival').fill('2026-03-14');
        await button.click();
        await page.waitForTimeout(250);
        expect(posts).toEqual([]);
        expect(await page.locator('select:invalid').count()).toBe(1);
        await field('Suite').selectOption({ label: 'Garden suite' });
        await Promise.all([page.waitForURL(ENDPOINT), button.click()]);
        // The page's path as it was rendered, without the address's query or fragment.
        expect(posts).toEqual([
          [
            ['name', 'Ada'],
            ['suite', 'Garden'],
            ['budget', ''],
            ['arrival', '2026-03-14'],
            ['check-in', ''],
            ['listing', '/suites/oak/'],
            ['campaign', 'Spring campaign'],
            ['page', '/suites/oak/'],
            ['_gotcha', '']
          ]
        ]);
      } finally {
        await context.close();
      }
    }, 20_000);

    it('keeps the signup to one row when its one field has a hidden field beside it', async () => {
      const signup = await bundleForm('block.signup');
      // Before the field, so the one row is the one visible field, not the first.
      const fields = [
        { id: 'f6', label: 'Listing', name: 'listing', type: 'hidden', required: false, placeholder: '', value: '' },
        FIELDS[1]
      ];
      await withForm(
        { provider: 'endpoint', endpoint: ENDPOINT, fields },
        async ({ page, field, nextPost }) => {
          expect(await page.locator('.so-form__row .so-form__send').count()).toBe(1);
          expect(await page.locator('.so-form__actions').count()).toBe(0);
          await field('Email').fill('ada@example.com');
          await page.locator('.so-form__send').click();
          const post = await nextPost();
          expect(post.entries).toEqual([
            ['listing', '/contact/'],
            ['email', 'ada@example.com'],
            ['_gotcha', '']
          ]);
          await post.respond(200);
        },
        signup
      );
    }, 30_000);
  });

  describe('privacy notices, pages after sending, numbers, web addresses, files and groups of checkboxes (issue #1914)', () => {
    const ENDPOINT = `${ORIGIN}/f/abc`;
    const ROOMS = [
      { id: 'r1', label: 'Kitchen', value: 'Kitchen' },
      { id: 'r2', label: 'Bathroom', value: 'Bathroom' },
      { id: 'r3', label: 'Garden room', value: 'Garden' }
    ];
    /** A renovation enquiry: a number, a web address, a required group of checkboxes and a file with a hint. */
    const BRIEF = [
      { id: 'f1', label: 'Name', name: 'name', type: 'text', required: true, placeholder: '' },
      { id: 'f2', label: 'Budget', name: 'budget', type: 'number', required: false, placeholder: '' },
      { id: 'f3', label: 'Website', name: 'website', type: 'url', required: false, placeholder: '' },
      { id: 'f4', label: 'Rooms', name: 'rooms', type: 'checkboxes', required: true, placeholder: '', options: ROOMS },
      {
        id: 'f5',
        label: 'Floor plan',
        name: 'plan',
        type: 'file',
        required: false,
        placeholder: '',
        accept: ' .pdf,image/* ',
        hint: 'PDF or a photo, up to 5 MB'
      }
    ];
    const NOTICE = [
      {
        type: 'p',
        spans: [
          { text: 'We only use your answers to reply. Read our ' },
          { text: 'privacy policy', link: { href: '/privacy/' } },
          { text: '.' }
        ]
      }
    ];
    const PLAN = { name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-') };
    const box = (page: Page, label: string) => page.locator('form').getByRole('checkbox', { name: label });
    let serverForm: Component<Record<string, unknown>>;
    let dir: string;

    beforeAll(async () => {
      // The exported component rendered on the server, as a page reaches a visitor whose JavaScript is off.
      mkdirSync(resolve('.tmp'), { recursive: true });
      dir = mkdtempSync(join(resolve('.tmp'), 'contact-form-1914-ssr-'));
      mkdirSync(join(dir, 'components'));
      mkdirSync(join(dir, 'runtime'));
      for (const file of ['visitor-text.js', 'util.js'])
        writeFileSync(join(dir, 'runtime', file), exportedSite().files.get(`${RUNTIME_DIR}/${file}`)!);
      writeFileSync(
        join(dir, 'app-state.js'),
        "export const page = { get url() { return new URL(globalThis.soTestPagePath ?? '/contact/', 'https://site.test/'); } };\n"
      );
      const code = compile(exportedFormSource(), { filename: 'ContactForm.svelte', generate: 'server', runes: true }).js.code;
      writeFileSync(join(dir, 'app-paths.js'), `export const resolve = (route) => (globalThis.soTestBase ?? '') + route; ${ASSET_STUB}\n`);
      const richText = writeServerRichRuntime(dir, exportedSite().files, join(dir, 'app-paths.js'));
      writeFileSync(
        join(dir, 'components', 'form.js'),
        richText(code)
          .replace(/(["'])\$app\/state\1/g, JSON.stringify(join(dir, 'app-state.js')))
          .replace(/(["'])\$app\/paths\1/g, JSON.stringify(join(dir, 'app-paths.js')))
      );
      serverForm = (await import(/* @vite-ignore */ join(dir, 'components', 'form.js'))).default;
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    /** The form as the server renders it, below `base` when the site is published under a sub-path. */
    const rendered = (props: Record<string, unknown>, base = '') => {
      (globalThis as { soTestBase?: string }).soTestBase = base;
      try {
        return render(serverForm, { props }).body;
      } finally {
        delete (globalThis as { soTestBase?: string }).soTestBase;
      }
    };

    it('asks for a number, a web address, any of a group’s answers and a file, and sends them all as parts', async () => {
      await withForm(
        { provider: 'endpoint', endpoint: ENDPOINT, fields: BRIEF },
        async ({ page, field, button, status, nextPost, fetches }) => {
          expect(await field('Budget').getAttribute('type')).toBe('number');
          // Any amount, pennies included, typed on a keypad that has a decimal point.
          expect(await field('Budget').getAttribute('step')).toBe('any');
          expect(await field('Budget').getAttribute('inputmode')).toBe('decimal');
          expect(await field('Website').getAttribute('type')).toBe('url');
          expect(await field('Website').getAttribute('autocomplete')).toBe('url');
          expect(await field('Floor plan').getAttribute('type')).toBe('file');
          expect(await field('Floor plan').getAttribute('accept')).toBe('.pdf,image/*');
          // The hint is read with the chooser.
          const hintId = await field('Floor plan').getAttribute('aria-describedby');
          expect(await page.locator(`[id="${hintId}"]`).innerText()).toBe('PDF or a photo, up to 5 MB');
          // A group by its legend, not a radio group, and no box is required by itself.
          const group = page.locator('fieldset.so-form__choices');
          expect(await group.getAttribute('role')).toBeNull();
          expect(await page.locator('form').getByRole('group', { name: 'Rooms' }).count()).toBe(1);
          expect(await page.locator('fieldset.so-form__choices input[required]').count()).toBe(0);

          // Nothing ticked: the form says so in the page's words, under the group, and moves to its first box.
          await field('Name').fill('Ada');
          await button.click();
          await page.waitForTimeout(250);
          expect(await fetches()).toBe(0);
          expect(await group.getAttribute('aria-invalid')).toBe('true');
          expect(await group.locator('.so-form__error').innerText()).toBe('Choose at least one answer.');
          expect(await group.locator('.so-form__error bdi').count()).toBe(0);
          expect(await page.evaluate<string | null>(`document.activeElement?.value ?? null`)).toBe('Kitchen');
          await box(page, 'Kitchen').check();
          expect(await group.getAttribute('aria-invalid')).toBeNull();
          await box(page, 'Garden room').check();
          await field('Budget').fill('2500.50');
          // A web address loses the spaces pasted around it.
          await field('Website').fill('  https://ada.example/  ');
          await field('Website').blur();
          expect(await field('Website').inputValue()).toBe('https://ada.example/');
          await field('Floor plan').setInputFiles(PLAN);
          await button.click();
          const post = await nextPost();
          expect(post.contentType).toMatch(/^multipart\/form-data; boundary=/);
          // Each ticked answer under the question's name, in order, and the file with its name.
          expect(post.entries).toEqual([
            ['name', 'Ada'],
            ['budget', '2500.50'],
            ['website', 'https://ada.example/'],
            ['rooms', 'Kitchen'],
            ['rooms', 'Garden'],
            ['plan', '[file plan.pdf 5]'],
            ['_gotcha', '']
          ]);
          // The chooser is locked while its file sends, as the group is.
          await expect.poll(() => field('Floor plan').isDisabled()).toBe(true);
          expect(await box(page, 'Bathroom').isDisabled()).toBe(true);
          await post.respond(200);
          await expect.poll(status).toBe(SENT);
          expect(await page.locator('fieldset.so-form__choices input:checked').count()).toBe(0);
          // The labelled chooser holds no file (its value names the file it holds).
          expect(await field('Floor plan').inputValue()).toBe('');
        }
      );
    }, 20_000);

    it('sends a Netlify group under a list name, and a file as parts, to the page itself', async () => {
      await withForm({ provider: 'netlify', formName: 'brief', fields: BRIEF }, async ({ page, field, button, nextPost }) => {
        await field('Name').fill('Ada');
        await box(page, 'Kitchen').check();
        await box(page, 'Bathroom').check();
        await field('Floor plan').setInputFiles(PLAN);
        await button.click();
        const post = await nextPost();
        expect(post.path).toBe('/contact/');
        expect(post.contentType).toMatch(/^multipart\/form-data; boundary=/);
        expect(post.entries).toEqual([
          ['form-name', 'brief'],
          ['name', 'Ada'],
          ['budget', ''],
          ['website', ''],
          ['rooms[]', 'Kitchen'],
          ['rooms[]', 'Bathroom'],
          ['plan', '[file plan.pdf 5]'],
          ['bot-field', '']
        ]);
        await post.respond(200);
      });
      // Without a file it is the form encoding Netlify reads, the list name and all.
      const fields = BRIEF.filter((f) => f.type !== 'file');
      await withForm({ provider: 'netlify', formName: 'brief', fields }, async ({ page, field, button, nextPost }) => {
        await field('Name').fill('Ada');
        await box(page, 'Garden room').check();
        await button.click();
        const post = await nextPost();
        expect(post.contentType).toBe('application/x-www-form-urlencoded');
        expect(post.entries).toContainEqual(['rooms[]', 'Garden']);
        await post.respond(200);
      });
    }, 30_000);

    it('leaves an optional file nobody chose out of what it sends, and sends a chosen empty file (#2159)', async () => {
      // An empty part named after the chooser is refused by services whose plan takes no files.
      const sent = async (props: Record<string, unknown>, choose?: typeof PLAN, form?: string) => {
        let post!: Post;
        await withForm(
          props,
          async ({ page, nextPost }) => {
            const fields = page.locator('form');
            await fields.getByLabel('Email').fill('ada@example.com');
            if (choose) await fields.getByLabel('Floor plan').setInputFiles(choose);
            await fields.locator('button[type="submit"]').click();
            post = await nextPost();
            await post.respond(200);
          },
          form
        );
        return post;
      };
      const PLANNED = [{ id: 'e1', label: 'Email', name: 'email', type: 'email', required: true, placeholder: '' }, BRIEF[4]];
      // An HTTPS endpoint (and Web3Forms, which sends the same way) still gets parts, without the empty one.
      const endpoint = await sent({ provider: 'endpoint', endpoint: ENDPOINT, fields: PLANNED });
      expect(endpoint.contentType).toMatch(/^multipart\/form-data; boundary=/);
      expect(endpoint.entries).toEqual([
        ['email', 'ada@example.com'],
        ['_gotcha', '']
      ]);
      // Netlify gets the form encoding it reads when no file is attached.
      const netlify = await sent({ provider: 'netlify', formName: 'brief', fields: PLANNED });
      expect(netlify.contentType).toBe('application/x-www-form-urlencoded');
      expect(netlify.entries).toEqual([
        ['form-name', 'brief'],
        ['email', 'ada@example.com'],
        ['bot-field', '']
      ]);
      // A file the visitor chose goes, even an empty one, and so as parts.
      const empty = await sent(
        { provider: 'netlify', formName: 'brief', fields: PLANNED },
        { name: 'blank.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0) }
      );
      expect(empty.contentType).toMatch(/^multipart\/form-data; boundary=/);
      expect(empty.entries).toContainEqual(['plan', '[file blank.pdf 0]']);
      // The signup form sends the same way.
      const signup = await sent({ provider: 'endpoint', endpoint: ENDPOINT, fields: PLANNED }, undefined, await bundleForm('block.signup'));
      expect(signup.entries.map(([key]) => key)).not.toContain('plan');
      expect(signup.entries).toContainEqual(['email', 'ada@example.com']);
    }, 60_000);

    it('goes to the page after sending only once the message is sent, from the page it was sent on, below the site’s path', async () => {
      const props = { provider: 'endpoint', endpoint: ENDPOINT, fields: FIELDS, redirect: { href: '/thanks/' } };
      await withForm({}, async ({ page, field, button, alert, nextPost, leave, arrive }) => {
        await leave();
        await page.evaluate(`window.siteBase = '/studio'`);
        await arrive([props]);
        await field('Name').fill('Ada');
        await field('Email').fill('ada@example.com');
        await field('Message').fill('Hello');
        await button.click();
        // A failed send stays, with what was typed, to send again.
        await (await nextPost()).respond(503);
        await expect.poll(alert).toBe(FAILED);
        expect(new URL(page.url()).pathname).toBe('/contact/');
        expect(await field('Name').inputValue()).toBe('Ada');
        await button.click();
        const post = await nextPost();
        await Promise.all([page.waitForURL(`${ORIGIN}/studio/thanks/`), post.respond(200)]);
      });
      // A visitor who has moved on while it sent stays where they are.
      await withForm(props, async ({ page, field, button, status, nextPost }) => {
        await field('Name').fill('Ada');
        await field('Email').fill('ada@example.com');
        await field('Message').fill('Hello');
        await button.click();
        const post = await nextPost();
        await page.evaluate(`history.pushState({}, '', '/about/')`);
        await post.respond(200);
        await expect.poll(status).toBe(SENT);
        await page.waitForTimeout(250);
        expect(new URL(page.url()).pathname).toBe('/about/');
      });
      // An email address, or a web address that is not one, is nowhere to go: the visitor reads the sent message, and a
      // send the service confirmed is never reported as failed.
      for (const href of ['mailto:hello@example.com', 'https://example.com:typo/thanks/']) {
        await withForm({ ...props, redirect: { href } }, async ({ page, field, button, status, alert, nextPost }) => {
          await field('Name').fill('Ada');
          await field('Email').fill('ada@example.com');
          await field('Message').fill('Hello');
          await button.click();
          await (await nextPost()).respond(200);
          await expect.poll(status).toBe(SENT);
          expect(await alert()).toBe('');
          expect(new URL(page.url()).pathname).toBe('/contact/');
        });
      }
      // A form in the footer stays as the visitor moves on: away and back to the page it was sent on, its late reply takes
      // them nowhere.
      await withForm({}, async ({ page, nextPost, inShell }) => {
        await inShell(props);
        const footer = page.locator('#shell form');
        await footer.getByLabel('Name').fill('Ada');
        await footer.getByLabel('Email').fill('ada@example.com');
        await footer.getByLabel('Message').fill('Hello');
        await footer.locator('.so-form__send').click();
        const post = await nextPost();
        await page.evaluate('window.navigated(); window.navigated()');
        await post.respond(200);
        await expect.poll(() => page.locator('#shell .so-form__status[role="status"]').innerText()).toBe(SENT);
        await page.waitForTimeout(250);
        expect(new URL(page.url()).pathname).toBe('/contact/');
      });
      // A visitor who left and came back to the same page has a new form: the old one's late reply takes them nowhere.
      await withForm(props, async ({ page, field, button, nextPost, leave, arrive }) => {
        await field('Name').fill('Ada');
        await field('Email').fill('ada@example.com');
        await field('Message').fill('Hello');
        await button.click();
        const post = await nextPost();
        await leave();
        await arrive([props]);
        await post.respond(200);
        await page.waitForTimeout(250);
        expect(new URL(page.url()).pathname).toBe('/contact/');
      });
    }, 30_000);

    it('sends Web3Forms a group on one line, never its no-script redirect, then goes to the web address', async () => {
      const props = {
        provider: 'web3forms',
        accessKey: 'key-123',
        fields: BRIEF.slice(0, 4),
        redirect: { href: 'https://studio.example/thanks/' }
      };
      await withForm(props, async ({ page, field, button }) => {
        const sent: Array<Array<[string, string]>> = [];
        await page.route('https://api.web3forms.com/**', async (route) => {
          const request = route.request();
          const data = await new Response(request.postDataBuffer(), {
            headers: { 'content-type': request.headers()['content-type'] ?? '' }
          }).formData();
          sent.push([...data].map(([k, v]) => [k, String(v)]));
          await route.fulfill({ status: 200, contentType: 'application/json', body: '{"success":true}' });
        });
        await page.route('https://studio.example/**', (route) =>
          route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><p>Thanks</p>' })
        );
        // Without JavaScript Web3Forms would send the visitor there itself.
        expect(await page.locator('form input[type="hidden"][name="redirect"]').getAttribute('value')).toBe(
          'https://studio.example/thanks/'
        );
        await field('Name').fill('Ada');
        await box(page, 'Kitchen').check();
        await box(page, 'Garden room').check();
        await Promise.all([page.waitForURL('https://studio.example/thanks/'), button.click()]);
        expect(sent).toEqual([
          [
            ['access_key', 'key-123'],
            ['name', 'Ada'],
            ['budget', ''],
            ['website', ''],
            ['rooms', 'Kitchen, Garden']
          ]
        ]);
      });
    }, 20_000);

    it('keeps every ticked answer of a group in the tab history, and no file', async () => {
      const props = { provider: 'netlify', formName: 'brief', fields: BRIEF };
      await withForm(props, async ({ page, field, leave, arrive, restore }) => {
        await field('Name').fill('Ada');
        await box(page, 'Kitchen').check();
        await box(page, 'Garden room').check();
        await field('Floor plan').setInputFiles(PLAN);
        const kept = await leave();
        // The file is no part of what the tab keeps: neither its name nor its contents.
        expect(JSON.stringify(kept)).not.toContain('plan.pdf');
        await arrive([props], kept);
        expect(await field('Name').inputValue()).toBe('Ada');
        expect(
          await page.evaluate<string[]>(`[...document.querySelectorAll('fieldset.so-form__choices input:checked')].map((el) => el.value)`)
        ).toEqual(['Kitchen', 'Garden']);
        // The labelled chooser holds no file (its value names the file it holds).
        expect(await field('Floor plan').inputValue()).toBe('');
        // A group the visitor has already answered on the page keeps their answer over the kept one.
        await leave();
        await arrive([props]);
        await box(page, 'Bathroom').check();
        await restore(kept);
        expect(
          await page.evaluate<string[]>(`[...document.querySelectorAll('fieldset.so-form__choices input:checked')].map((el) => el.value)`)
        ).toEqual(['Bathroom']);
      });
    }, 20_000);

    it('renders the privacy notice above the button, and the post’s page, encoding and redirect for a visitor without JavaScript', async () => {
      // Without the markers Svelte leaves for hydration.
      const html = rendered({ provider: 'endpoint', endpoint: ENDPOINT, fields: FIELDS, privacyNotice: NOTICE }, '/studio').replace(
        /<!--[\s\S]*?-->/g,
        ''
      );
      // Its link below the site's path, before the button.
      const notice = /<div class="[^"]*so-form__privacy[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(html);
      expect(notice?.[1]).toMatch(/<a href="\/studio\/privacy\/"[^>]*>privacy policy<\/a>/);
      expect(html.indexOf('so-form__privacy')).toBeLessThan(html.indexOf('so-form__actions'));
      expect(rendered({ provider: 'endpoint', endpoint: ENDPOINT, fields: FIELDS })).not.toContain('so-form__privacy');
      // A form with a file posts its parts; others the plain encoding.
      expect(rendered({ provider: 'endpoint', endpoint: ENDPOINT, fields: BRIEF })).toContain('enctype="multipart/form-data"');
      expect(rendered({ provider: 'endpoint', endpoint: ENDPOINT, fields: FIELDS })).not.toContain('enctype');
      // Netlify shows the page of the site its action names; an address elsewhere is never posted to.
      const form = (props: Record<string, unknown>) => /<form\b[^>]*>/.exec(rendered(props))![0];
      expect(form({ provider: 'netlify', formName: 'contact', fields: FIELDS, redirect: { href: '/thanks/' } })).toContain(
        'action="/thanks/"'
      );
      expect(
        form({ provider: 'netlify', formName: 'contact', fields: FIELDS, redirect: { href: 'https://studio.example/thanks/' } })
      ).not.toContain('action=');
      expect(form({ provider: 'endpoint', endpoint: ENDPOINT, fields: FIELDS, redirect: { href: '/thanks/' } })).toContain(
        `action="${ENDPOINT}"`
      );
      // Web3Forms is given a full HTTPS address only.
      const web3 = (href: string) => rendered({ provider: 'web3forms', accessKey: 'k', fields: FIELDS, redirect: { href } });
      expect(web3('https://studio.example/thanks/')).toContain(
        '<input type="hidden" name="redirect" value="https://studio.example/thanks/"'
      );
      expect(web3('/thanks/')).not.toContain('name="redirect"');
      expect(web3('http://studio.example/thanks/')).not.toContain('name="redirect"');

      // Sent without JavaScript, a Netlify form posts to the page after sending, which Netlify then shows.
      const context = await browser.newContext({ javaScriptEnabled: false });
      try {
        const page = await context.newPage();
        const posts: Array<{ path: string; entries: Array<[string, string]> }> = [];
        const body = rendered({ provider: 'netlify', formName: 'contact', fields: FIELDS, redirect: { href: '/thanks/' } });
        await page.route(`${ORIGIN}/**`, async (route) => {
          const request = route.request();
          if (request.method() === 'GET')
            return route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><html><head><meta charset="utf-8"></head><body><main>${body}</main></body></html>`
            });
          const data = await new Response(request.postDataBuffer(), {
            headers: { 'content-type': request.headers()['content-type'] ?? '' }
          }).formData();
          posts.push({ path: new URL(request.url()).pathname, entries: [...data].map(([k, v]) => [k, String(v)]) });
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><p>Thanks</p>' });
        });
        await page.goto(`${ORIGIN}/contact/`);
        const field = (label: string) => page.locator('form').getByLabel(label);
        await field('Name').fill('Ada');
        await field('Email').fill('ada@example.com');
        await field('Message').fill('Hello');
        await Promise.all([page.waitForURL(`${ORIGIN}/thanks/`), page.getByRole('button', { name: 'Send message' }).click()]);
        expect(posts).toEqual([
          {
            path: '/thanks/',
            entries: [
              ['form-name', 'contact'],
              ['name', 'Ada'],
              ['email', 'ada@example.com'],
              ['message', 'Hello'],
              ['bot-field', '']
            ]
          }
        ]);
      } finally {
        await context.close();
      }
    }, 20_000);

    it('neither asks for nor sends an optional group left unticked, and refuses two fields under one key whatever list name Netlify gives', async () => {
      const optional = BRIEF.map((f) => (f.type === 'checkboxes' ? { ...f, required: false } : f)).filter((f) => f.type !== 'file');
      await withForm({ provider: 'endpoint', endpoint: ENDPOINT, fields: optional }, async ({ page, field, button, nextPost }) => {
        await field('Name').fill('Ada');
        await button.click();
        const post = await nextPost();
        expect(post.entries.map(([k]) => k)).toEqual(['name', 'budget', 'website', '_gotcha']);
        expect(await page.locator('fieldset.so-form__choices').getAttribute('aria-invalid')).toBeNull();
        await post.respond(200);
      });
      // A text field and a group both named "rooms": the editor counts one key twice, and so does the form.
      const clash = [...optional, { id: 'f9', label: 'Rooms note', name: 'rooms', type: 'text', required: false, placeholder: '' }];
      await withForm({ provider: 'netlify', formName: 'brief', fields: clash }, async ({ button, notice }) => {
        expect(await button.isDisabled()).toBe(true);
        expect(await notice()).toMatch(/same name/i);
      });
    }, 30_000);

    it('keeps a file’s hint in its chooser’s row, and stacks the signup’s field and button under a privacy notice', async () => {
      await withForm({ provider: 'endpoint', endpoint: ENDPOINT, fields: BRIEF }, async ({ page }) => {
        // Label, control, error: the field's three rows, the hint inside the control's.
        expect(
          await page.evaluate<number>(`document.querySelector('main form input[type="file"]').closest('.so-form__field').children.length`)
        ).toBe(2);
        expect(await page.locator('.so-form__upload .so-form__hint').count()).toBe(1);
      });
      const signup = await bundleForm('block.signup');
      await withForm(
        { provider: 'endpoint', endpoint: ENDPOINT, fields: [FIELDS[1]], privacyNotice: NOTICE },
        async ({ page }) => {
          expect(await page.locator('.so-form__row').count()).toBe(0);
          // The notice, then the button it speaks of, in reading order.
          expect(
            await page.evaluate<string[]>(
              `[...document.querySelectorAll('.so-form__privacy, .so-form__send')].map((el) => el.className.includes('so-form__send') ? 'send' : 'notice')`
            )
          ).toEqual(['notice', 'send']);
        },
        signup
      );
      await withForm(
        { provider: 'endpoint', endpoint: ENDPOINT, fields: [FIELDS[1]] },
        async ({ page }) => expect(await page.locator('.so-form__row .so-form__send').count()).toBe(1),
        signup
      );
    }, 40_000);

    describe('limits on dates and numbers, and a hint on any field (issue #4133)', () => {
      const SIZES = [
        { id: 's1', label: 'Small', value: 'small' },
        { id: 's2', label: 'Large', value: 'large' }
      ];
      /** A booking: fixed limits, today as the earliest date, limits that are not limits, and a hint on each kind of field. */
      const BOOKING = [
        {
          id: 'l1',
          label: 'Arrival',
          name: 'arrival',
          type: 'date',
          required: true,
          placeholder: '',
          minDate: '2026-03-14',
          maxDate: '2026-04-30',
          hint: 'Weekdays only.'
        },
        { id: 'l2', label: 'Dogs', name: 'dogs', type: 'number', required: true, placeholder: '', minNumber: '2', maxNumber: '10' },
        { id: 'l3', label: 'Walk day', name: 'walk', type: 'date', required: false, placeholder: '', minDate: ' Today ', maxDate: '' },
        {
          id: 'l4',
          label: 'Weight',
          name: 'weight',
          type: 'number',
          required: false,
          placeholder: '',
          minNumber: '0.5',
          maxNumber: '2 dogs'
        },
        {
          id: 'l5',
          label: 'Return',
          name: 'return',
          type: 'date',
          required: false,
          placeholder: '',
          minDate: '2026-05-01',
          maxDate: '2026-04-01'
        },
        {
          id: 'l6',
          label: 'Phone',
          name: 'phone',
          type: 'tel',
          required: false,
          placeholder: '',
          minNumber: '3',
          hint: 'We will text to confirm.'
        },
        {
          id: 'l7',
          label: 'Notes',
          name: 'notes',
          type: 'textarea',
          required: false,
          placeholder: '',
          hint: 'Allergies, leads, the gate code.'
        },
        {
          id: 'l8',
          label: 'Size',
          name: 'size',
          type: 'select',
          required: false,
          placeholder: '',
          options: SIZES,
          hint: 'Ask us if unsure.'
        },
        {
          id: 'l9',
          label: 'Length',
          name: 'length',
          type: 'choice',
          required: false,
          placeholder: '',
          options: SIZES,
          hint: 'Longer walks go to the hills.'
        },
        {
          id: 'l10',
          label: 'Social',
          name: 'social',
          type: 'checkbox',
          required: false,
          placeholder: '',
          hint: 'If not, we walk them alone.'
        },
        {
          id: 'l11',
          label: 'Listing',
          name: 'listing',
          type: 'hidden',
          required: false,
          placeholder: '',
          value: 'oak',
          hint: 'Never shown'
        },
        { id: 'l12', label: 'Name', name: 'name', type: 'text', required: false, placeholder: '' }
      ];
      /** The visitor's date in the page, as a date field writes it. */
      const pageDay = (page: Page, days = 0) =>
        page.evaluate<string>(
          `(() => { const d = new Date(); d.setDate(d.getDate() + ${days}); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n, k) => String(n).padStart(k ? 2 : 4, '0')).join('-'); })()`
        );
      /** A field's control as these tests read it in the page (the Node project has no DOM types). */
      type Control = {
        getAttribute(name: string): string | null;
        validationMessage: string;
        validity: { rangeUnderflow: boolean };
        parentElement: { className: string };
        closest(selector: string): { children: { length: number } };
        ownerDocument: { getElementById(id: string): { innerText: string } | null };
      };
      /** A control's limits and what describes it, by its label. */
      const described = (page: Page, label: string) =>
        page
          .locator('form')
          .getByLabel(label)
          .first()
          .evaluate((el) => ({
            min: (el as unknown as Control).getAttribute('min'),
            max: (el as unknown as Control).getAttribute('max'),
            description: ((el as unknown as Control).getAttribute('aria-describedby') ?? '')
              .split(' ')
              .filter(Boolean)
              .map((id) => (el as unknown as Control).ownerDocument.getElementById(id)?.innerText ?? `missing ${id}`)
          }));

      it('writes fixed limits as the browser’s own, which hold back a post without JavaScript', async () => {
        const html = rendered({ provider: 'endpoint', endpoint: ENDPOINT, fields: BOOKING });
        // Today is the visitor's day, which a page rendered ahead of time cannot know.
        expect(html).not.toMatch(/min="\d{4}-\d{2}-\d{2}"[^>]*name="walk"|name="walk"[^>]*min=/);
        const context = await browser.newContext({ javaScriptEnabled: false });
        try {
          const page = await context.newPage();
          const posts: Array<Array<[string, string]>> = [];
          await page.route(`${ORIGIN}/**`, async (route) => {
            const request = route.request();
            if (request.method() === 'GET')
              return route.fulfill({
                contentType: 'text/html; charset=utf-8',
                body: `<!doctype html><html><head><meta charset="utf-8"></head><body><main>${html}</main></body></html>`
              });
            const data = await new Response(request.postDataBuffer(), {
              headers: { 'content-type': request.headers()['content-type'] ?? '' }
            }).formData();
            posts.push([...data].map(([k, v]) => [k, String(v)]));
            return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><p>Received</p>' });
          });
          await page.goto(`${ORIGIN}/contact/`);
          const field = (label: string) => page.locator('form').getByLabel(label);
          expect(await described(page, 'Arrival')).toEqual({ min: '2026-03-14', max: '2026-04-30', description: ['Weekdays only.'] });
          // Compared as numbers: 2 is less than 10.
          expect(await described(page, 'Dogs')).toEqual({ min: '2', max: '10', description: [] });
          expect(await described(page, 'Walk day')).toEqual({ min: null, max: null, description: [] });
          // A limit that is not a number is left out; its partner still holds.
          expect(await described(page, 'Weight')).toEqual({ min: '0.5', max: null, description: [] });
          // Fixed dates the wrong way round would refuse every date: neither is written.
          expect(await described(page, 'Return')).toEqual({ min: null, max: null, description: [] });
          // A limit belongs to a date or a number alone.
          expect(await described(page, 'Phone')).toEqual({ min: null, max: null, description: ['We will text to confirm.'] });
          // A field with none of these settings is as it was: no limits, nothing describing it, no wrapper around it.
          expect(await described(page, 'Name')).toEqual({ min: null, max: null, description: [] });
          expect(await field('Name').evaluate((el) => (el as unknown as Control).parentElement.className)).toMatch(/^so-form__field\b/);
          // A hidden field shows nothing, its hint included.
          expect(html).not.toContain('Never shown');

          const button = page.getByRole('button', { name: 'Send message' });
          await field('Arrival').fill('2026-03-13');
          await field('Dogs').fill('11');
          await button.click();
          await page.waitForTimeout(250);
          expect(posts).toEqual([]);
          expect(await page.locator('input:invalid').count()).toBe(2);
          await field('Arrival').fill('2026-04-30');
          await field('Dogs').fill('1');
          await button.click();
          await page.waitForTimeout(250);
          expect(posts).toEqual([]);
          await field('Dogs').fill('2');
          await field('Weight').fill('0.75');
          await Promise.all([page.waitForURL(ENDPOINT), button.click()]);
          expect(posts.map((p) => p.filter(([k]) => ['arrival', 'dogs', 'weight'].includes(k)))).toEqual([
            [
              ['arrival', '2026-04-30'],
              ['dogs', '2'],
              ['weight', '0.75']
            ]
          ]);
        } finally {
          await context.close();
        }
      }, 30_000);

      it('says under the field what is out of range, takes today as the visitor’s day, and reads every hint with its control', async () => {
        await withForm(
          { provider: 'endpoint', endpoint: ENDPOINT, fields: BOOKING },
          async ({ page, field, button, nextPost, fetches }) => {
            const today = await pageDay(page);
            expect(await described(page, 'Walk day')).toEqual({ min: today, max: null, description: [] });
            // Each kind of field reads its hint with it: a text field, a long one, a dropdown, a choice and a checkbox.
            expect((await described(page, 'Phone')).description).toEqual(['We will text to confirm.']);
            expect((await described(page, 'Notes')).description).toEqual(['Allergies, leads, the gate code.']);
            expect((await described(page, 'Size')).description).toEqual(['Ask us if unsure.']);
            expect((await described(page, 'Small')).description).toEqual(['Longer walks go to the hills.']);
            expect((await described(page, 'Large')).description).toEqual(['Longer walks go to the hills.']);
            expect((await described(page, 'Social')).description).toEqual(['If not, we walk them alone.']);
            // A hint shares its control's row (a date, a text field, a long one and a dropdown here): label, control and hint, error.
            expect(await page.locator('.so-form__hinted .so-form__hint').count()).toBe(4);
            expect(await field('Phone').evaluate((el) => (el as unknown as Control).closest('.so-form__field').children.length)).toBe(2);

            await field('Arrival').fill('2026-03-13');
            await field('Dogs').fill('11');
            await field('Walk day').fill(await pageDay(page, -1));
            await button.click();
            await page.waitForTimeout(250);
            expect(await fetches()).toBe(0);
            // The browser's own words for each, under the field and read after its hint.
            for (const label of ['Arrival', 'Dogs', 'Walk day']) {
              const message = await field(label).evaluate((el) => (el as unknown as Control).validationMessage);
              expect(message).not.toBe('');
              const { description } = await described(page, label);
              expect(description.at(-1)).toBe(message);
            }
            expect((await described(page, 'Arrival')).description[0]).toBe('Weekdays only.');
            expect(await page.evaluate<string | null>(`document.activeElement?.getAttribute('name') ?? null`)).toBe('arrival');
            // Put right, each loses its message.
            await field('Arrival').fill('2026-03-16');
            expect((await described(page, 'Arrival')).description).toEqual(['Weekdays only.']);
            await field('Dogs').fill('4');
            await field('Walk day').fill(today);
            await field('Weight').fill('0.75');
            await button.click();
            const post = await nextPost();
            expect(post.entries.filter(([k]) => ['arrival', 'dogs', 'walk', 'weight'].includes(k))).toEqual([
              ['arrival', '2026-03-16'],
              ['dogs', '4'],
              ['walk', today],
              ['weight', '0.75']
            ]);
            await post.respond(200);
          }
        );
      }, 30_000);

      it('moves today on when the form is sent, or the date focused, after midnight', async () => {
        const fields = [BOOKING[2]];
        await withForm({ provider: 'endpoint', endpoint: ENDPOINT, fields }, async ({ page, field, button, fetches }) => {
          const today = await pageDay(page);
          await field('Walk day').fill(today);
          // The tab stays open into the next day, and the visitor sends without touching the field again.
          const [y, m, d] = today.split('-').map(Number);
          await page.clock.setFixedTime(new Date(y, m - 1, d + 1, 0, 5));
          await button.click();
          await page.waitForTimeout(250);
          expect(await fetches()).toBe(0);
          expect((await described(page, 'Walk day')).min).toBe(await pageDay(page));
          expect(await field('Walk day').evaluate((el) => (el as unknown as Control).validity.rangeUnderflow)).toBe(true);
          expect(await field('Walk day').getAttribute('aria-invalid')).toBe('true');
          // A day later still, focusing the field moves its earliest date on before the picker opens.
          await page.clock.setFixedTime(new Date(y, m - 1, d + 2, 9));
          const later = await pageDay(page);
          expect((await described(page, 'Walk day')).min).not.toBe(later);
          await field('Walk day').blur();
          await field('Walk day').focus();
          expect((await described(page, 'Walk day')).min).toBe(later);
        });
      }, 30_000);
    });

    it('posts a Netlify form without JavaScript to the page after sending below the site’s path, as a path from the site’s root', async () => {
      // SvelteKit renders a site path relative to the page it renders (here /studio/contact/, its resolve() giving
      // ../thanks/); Netlify reads the action as a path from the site's root.
      (globalThis as { soTestPagePath?: string }).soTestPagePath = '/studio/contact/';
      let html: string;
      try {
        html = rendered({ provider: 'netlify', formName: 'contact', fields: FIELDS, redirect: { href: '/thanks/' } }, '..');
      } finally {
        delete (globalThis as { soTestPagePath?: string }).soTestPagePath;
      }
      expect(/<form\b[^>]*>/.exec(html)![0]).toContain('action="/studio/thanks/"');
    }, 20_000);
  });

  describe('in the tab history (issue #274)', () => {
    const PROPS = { provider: 'endpoint', endpoint: `${ORIGIN}/f/abc`, fields: FIELDS };
    const ENQUIRY = ['Ada', 'ada@example.com', 'A question about materials'];
    const EMPTY = ['', '', ''];
    type Kept = Record<string, string>;
    /** What the layout's registration kept for an entry: the page, and a draft per form that had one. */
    const kept = (snapshot: Kept) =>
      JSON.parse(snapshot['siteorigin-drafts'] ?? 'null') as {
        path: string;
        drafts: Array<{ key: string; n: number; message: string; values: string[][]; sending?: true; receipt?: true }>;
      } | null;
    /** Everything the page keeps in storage, as text, to search for answers. */
    const stored = (page: Page) => page.evaluate<string>('JSON.stringify({ session: { ...sessionStorage }, local: { ...localStorage } })');
    const fillEnquiry = async (field: (label: string) => ReturnType<Page['getByLabel']>) => {
      await field('Name').fill('Ada');
      await field('Email').fill('ada@example.com');
      await field('Message').fill('A question about materials');
    };

    it('brings an unsent enquiry back on Back to its entry, not to a new visit, and sends nothing', async () => {
      await withForm(PROPS, async ({ page, field, values, leave, arrive, fetches, posts, registrations }) => {
        // One registration for the whole site, held by the layout, and no reset: a new entry never clears a form.
        expect(await registrations()).toEqual([{ id: 'siteorigin-drafts', reset: false }]);
        // A form that has not opted in is never kept, whatever its controls are marked with.
        await page.evaluate(
          `document.getElementById('app').insertAdjacentHTML('beforeend', '<form><input data-draft-field="f1" value="Not kept"></form>')`
        );
        await fillEnquiry(field);
        const typedIn = await leave();
        // The page, then the answers by field id: never the provider's hidden fields or the spam trap.
        expect(kept(typedIn)).toEqual({
          path: '/contact',
          drafts: [
            {
              key: 'page f1 f2 f3',
              n: 0,
              message: expect.any(String),
              values: [
                ['f1', 'Ada'],
                ['f2', 'ada@example.com'],
                ['f3', 'A question about materials']
              ]
            }
          ]
        });
        // Following a link back to the page is a new visit, which starts empty.
        await arrive([PROPS]);
        expect(await values()).toEqual(EMPTY);
        const newVisit = await leave();
        expect(kept(newVisit)).toBeNull();
        await arrive([PROPS], typedIn);
        expect(await values()).toEqual(ENQUIRY);
        await leave();
        await arrive([PROPS], newVisit);
        expect(await values()).toEqual(EMPTY);
        expect(await fetches()).toBe(0);
        expect(posts).toHaveLength(0);
        // Nothing the visitor typed went into the address or into storage of the site's own.
        expect(page.url()).toBe(`${ORIGIN}/contact/`);
        expect(await stored(page)).not.toMatch(/Ada|example\.com|materials/);
      });
    }, 20_000);

    it('never hands one page’s draft to another page that reuses its history entry', async () => {
      await withForm(PROPS, async ({ field, values, leave, arrive, onPage }) => {
        // A site published under a sub-path, on a host that also answers without the trailing slash.
        await onPage('/studio/contact/');
        await fillEnquiry(field);
        const contact = await leave();
        await onPage('/studio/contact');
        await arrive([PROPS], contact);
        expect(await values()).toEqual(ENQUIRY);
        // SvelteKit reuses an abandoned entry's slot for an in-page link on another page, with the old snapshot in it.
        for (const other of ['/studio/', '/studio/about/', '/']) {
          await leave();
          await onPage(other);
          await arrive([PROPS], contact);
          expect(await values(), other).toEqual(EMPTY);
        }
      });
    }, 20_000);

    it('never brings a sent message back, from its own entry, an older one, or after a reload', async () => {
      await withForm(PROPS, async ({ page, field, button, status, values, capture, leave, arrive, nextPost }) => {
        // The visitor leaves the enquiry unsent and comes back to it with Back, then sends it.
        await fillEnquiry(field);
        const typedIn = await leave();
        await arrive([PROPS], typedIn);
        // SvelteKit also keeps the entry's snapshot when the tab is hidden; here that happens just before sending.
        const hidden = await capture();
        await button.click();
        const post = await nextPost();
        // A message on its way stays with its entry until the form says it went.
        const onItsWay = await capture();
        expect(kept(onItsWay)?.drafts).toEqual([
          expect.objectContaining({
            sending: true,
            values: [
              ['f1', 'Ada'],
              ['f2', 'ada@example.com'],
              ['f3', 'A question about materials']
            ]
          })
        ]);
        await post.respond(200);
        await expect.poll(status).toBe(SENT);

        const sentIn = await leave();
        expect(kept(sentIn)).toBeNull();
        for (const older of [typedIn, hidden, onItsWay]) {
          await arrive([PROPS], older);
          expect(await values()).toEqual(EMPTY);
          await leave();
        }
        await page.reload();
        await arrive([PROPS], typedIn);
        expect(await values()).toEqual(EMPTY);
        // The tab remembers only an opaque id for the sent message.
        expect(await stored(page)).not.toMatch(/Ada|example\.com|materials/);
      });
    }, 20_000);

    it('does not bring back a message the visitor left while it was sending, once it has been sent, and says it went (issue #1415)', async () => {
      await withForm(PROPS, async ({ page, field, button, values, capture, leave, arrive, nextPost }) => {
        const note = () => page.locator('.so-draft-note').innerText();
        await fillEnquiry(field);
        const beforeSending = await capture();
        await button.click();
        const post = await nextPost();
        // Kept with its entry in case it does not go, under the id every copy of it carries.
        const leftWhileSending = await leave();
        const { message } = kept(leftWhileSending)!.drafts[0];
        expect(kept(leftWhileSending)?.drafts).toEqual([
          expect.objectContaining({ sending: true, message: kept(beforeSending)!.drafts[0].message })
        ]);
        // The form resets once it is sent, though it has left the page, and that retires the message.
        await post.respond(200);
        await expect.poll(() => stored(page)).toContain(message);
        await arrive([PROPS], leftWhileSending);
        expect(await values()).toEqual(EMPTY);
        // The visitor did not stay to see it go: the entry says so, and goes on saying so on the next Back to it.
        await expect.poll(note).toBe(SENT);
        await expect.poll(() => page.locator('.so-draft-announce').textContent()).toBe(SENT);
        const receipt = await leave();
        expect(kept(receipt)?.drafts).toEqual([{ key: 'page f1 f2 f3', n: 0, message, values: [], sending: true, receipt: true }]);
        await arrive([PROPS], receipt);
        await expect.poll(note).toBe(SENT);
        await leave();
        await arrive([PROPS], beforeSending);
        expect(await values()).toEqual(EMPTY);
        expect(await page.locator('.so-draft-note').count()).toBe(0);
        // Nothing the visitor typed went into storage of the site's own.
        expect(await stored(page)).not.toMatch(/Ada|example\.com|materials/);
      });
    }, 20_000);

    it('gives a message back when its send fails after the visitor has left, says it did not go, and retires it once sent again (issue #1415)', async () => {
      const CHOICES = {
        ...PROPS,
        fields: [
          ...FIELDS,
          { ...CHOICE, required: false },
          { id: 'f5', label: 'Send me a copy', name: 'copy', type: 'checkbox', required: false, placeholder: '' }
        ]
      };
      await withForm(CHOICES, async ({ page, field, button, status, values, leave, arrive, nextPost }) => {
        const note = () => page.locator('.so-draft-note').innerText();
        const ticked = () => page.evaluate<string[]>(`[...document.querySelectorAll('main input:checked')].map((i) => i.value)`);
        await fillEnquiry(field);
        await page.getByLabel('Lighting').check();
        await page.getByLabel('Send me a copy').check();
        await button.click();
        const failing = await nextPost();
        await page.evaluate(`document.querySelector('main form').addEventListener('draftsendfailed', () => (window.failedHeard = true))`);
        // The visitor follows a link while it is still sending, and the service refuses it once they have gone.
        const leftWhileSending = await leave();
        await failing.respond(503);
        // The form that left the page says so before the visitor comes back.
        await expect.poll(() => page.evaluate('window.failedHeard === true')).toBe(true);
        await arrive([CHOICES], leftWhileSending);
        expect(await values()).toEqual(ENQUIRY);
        expect(await ticked()).toEqual(['Lighting', 'yes']);
        // Beside the form, as plain text, and read out by the site's one polite live region. The form heard it fail.
        await expect.poll(note).toBe(FAILED);
        expect(await page.locator('.so-draft-note').getAttribute('role')).toBeNull();
        await expect.poll(() => page.locator('.so-draft-announce[role="status"]').textContent()).toBe(FAILED);
        // Sent again from there: the note gives way to the form's own progress, the same answers go, and no copy returns.
        await button.click();
        expect(await page.locator('.so-draft-note').count()).toBe(0);
        const retried = await nextPost();
        expect(retried.body).toMatchObject({
          name: 'Ada',
          email: 'ada@example.com',
          message: 'A question about materials',
          service: 'Lighting',
          copy: 'yes'
        });
        await retried.respond(200);
        await expect.poll(status).toBe(SENT);
        await leave();
        await arrive([CHOICES], leftWhileSending);
        expect(await values()).toEqual(EMPTY);
        expect(await ticked()).toEqual([]);
      });
    }, 20_000);

    it('empties a copy given back before the reply once the message turns out to have gone, unless it shows other answers (issue #1415)', async () => {
      await withForm(PROPS, async ({ page, field, button, status, values, editable, leave, arrive, restore, nextPost }) => {
        const note = () => page.locator('.so-draft-note').innerText();
        await fillEnquiry(field);
        await button.click();
        const first = await nextPost();
        // Back before the service has answered: it may yet go, so the answers come back showing it on its way.
        const left = await leave();
        await arrive([PROPS], left);
        expect(await values()).toEqual(ENQUIRY);
        await expect.poll(status).toBe(SENDING);
        expect(await page.locator('.so-draft-note').count()).toBe(0);
        await first.respond(200);
        await expect.poll(values).toEqual(EMPTY);
        await expect.poll(note).toBe(SENT);
        await leave();

        // Another answer kept over the message's (the browser's own, from before the page was ready): a message of its
        // own, which can be sent, and which the first one going never empties, retires or calls sent.
        await arrive([PROPS]);
        await fillEnquiry(field);
        await button.click();
        const second = await nextPost();
        const leftAgain = await leave();
        await arrive([PROPS]);
        await page.evaluate(`document.querySelector('main textarea').value = 'A question about materials, and timber'`);
        await restore(leftAgain);
        expect(await values()).toEqual(['Ada', 'ada@example.com', 'A question about materials, and timber']);
        expect(await editable()).toEqual([true, true, true]);
        await expect.poll(note).toBe(UNCONFIRMED);
        await second.respond(200);
        await expect.poll(() => stored(page)).toContain(kept(leftAgain)!.drafts[0].message);
        expect(await values()).toEqual(['Ada', 'ada@example.com', 'A question about materials, and timber']);
        expect(await page.locator('.so-draft-note').allInnerTexts()).toEqual([UNCONFIRMED]);
        const changed = await leave();
        expect(kept(changed)?.drafts[0].message).not.toBe(kept(leftAgain)!.drafts[0].message);
        await arrive([PROPS], changed);
        expect(await values()).toEqual(['Ada', 'ada@example.com', 'A question about materials, and timber']);
      });
    }, 20_000);

    describe('Back while the message is still sending (issue #1840)', () => {
      const SIGNUP_PROPS = { provider: 'endpoint', endpoint: `${ORIGIN}/f/abc`, fields: [FIELDS[1]] };
      /** Every way a visitor or a script can ask the copy to send: the button, Enter, and requestSubmit(). */
      const tryToSend = async (page: Page, field: (label: string) => ReturnType<Page['getByLabel']>, label: string) => {
        await page.evaluate(`document.querySelector('main form button[type="submit"]').click()`);
        await field(label).press('Enter');
        await page.evaluate(`document.querySelector('main form').requestSubmit()`);
      };

      it('shows the copy given back sending, never sends it again, and empties it once the first send goes', async () => {
        await withForm(PROPS, async ({ page, field, button, status, values, editable, leave, arrive, nextPost, fetches, posts }) => {
          await fillEnquiry(field);
          await button.click();
          const first = await nextPost();
          const left = await leave();
          await arrive([PROPS], left);
          expect(await values()).toEqual(ENQUIRY);
          // The first send can still answer in this tab: the copy is that send, on its way, as though the visitor had stayed.
          await expect.poll(status).toBe(SENDING);
          expect(await page.locator('main form').getAttribute('aria-busy')).toBe('true');
          expect(await button.getAttribute('aria-disabled')).toBe('true');
          expect(await editable()).toEqual([false, false, false]);
          expect(await page.locator('.so-draft-note').count()).toBe(0);
          // Refused before the form hears it, so even a form that ignored draftsendstate could not send it again.
          await page.evaluate(
            `window.formHeard = 0; document.querySelector('main form').addEventListener('submit', () => window.formHeard++)`
          );
          await tryToSend(page, field, 'Name');
          expect(await page.evaluate('window.formHeard')).toBe(0);
          expect(await fetches()).toBe(1);
          // Away and Back again while it still sends: still the same send.
          const leftAgain = await leave();
          await arrive([PROPS], leftAgain);
          await expect.poll(status).toBe(SENDING);
          await tryToSend(page, field, 'Name');
          expect(await fetches()).toBe(1);
          await first.respond(200);
          await expect.poll(values).toEqual(EMPTY);
          await expect.poll(() => page.locator('.so-draft-note').innerText()).toBe(SENT);
          expect(await editable()).toEqual([true, true, true]);
          expect(await status()).not.toBe(SENDING);
          expect(await fetches()).toBe(1);
          expect(posts).toHaveLength(1);
        });
      }, 20_000);

      it('gives the answers back to send again once the first send fails, and sends them once', async () => {
        await withForm(PROPS, async ({ page, field, button, status, values, editable, leave, arrive, nextPost, fetches }) => {
          await fillEnquiry(field);
          await button.click();
          const failing = await nextPost();
          await arrive([PROPS], await leave());
          await expect.poll(status).toBe(SENDING);
          await tryToSend(page, field, 'Name');
          expect(await fetches()).toBe(1);
          await failing.respond(503);
          await expect.poll(() => page.locator('.so-draft-note').innerText()).toBe(FAILED);
          expect(await values()).toEqual(ENQUIRY);
          expect(await editable()).toEqual([true, true, true]);
          expect(await button.getAttribute('aria-disabled')).toBeNull();
          // Away and Back again before sending it again: still the visitor's, and still said to have failed.
          await arrive([PROPS], await leave());
          expect(await values()).toEqual(ENQUIRY);
          await expect.poll(() => page.locator('.so-draft-note').innerText()).toBe(FAILED);
          expect(await editable()).toEqual([true, true, true]);
          expect(await status()).not.toBe(SENDING);
          await button.click();
          const retried = await nextPost();
          expect(retried.body).toMatchObject({ name: 'Ada', email: 'ada@example.com', message: 'A question about materials' });
          expect(await fetches()).toBe(2);
          await retried.respond(200);
          await expect.poll(status).toBe(SENT);
          expect(await values()).toEqual(EMPTY);
        });
      }, 20_000);

      it('locks a copy from an older entry that held the same message before it was sent, but not other answers', async () => {
        await withForm(
          PROPS,
          async ({ page, field, button, status, values, editable, capture, leave, arrive, restore, nextPost, fetches }) => {
            await fillEnquiry(field);
            // The entry as SvelteKit kept it when the tab was hidden, just before the visitor sent the message.
            const beforeSending = await capture();
            expect(kept(beforeSending)?.drafts[0].sending).toBeUndefined();
            await button.click();
            const first = await nextPost();
            await leave();
            await arrive([PROPS], beforeSending);
            await expect.poll(status).toBe(SENDING);
            await tryToSend(page, field, 'Name');
            expect(await fetches()).toBe(1);
            await leave();
            // The same entry with an answer the browser kept over the message's: a message of its own, free to send.
            await arrive([PROPS]);
            await page.evaluate(`document.querySelector('main input').value = 'Ada Lovelace'`);
            await restore(beforeSending);
            expect(await values()).toEqual(['Ada Lovelace', ...ENQUIRY.slice(1)]);
            expect(await editable()).toEqual([true, true, true]);
            const firstMessage = kept(beforeSending)!.drafts[0].message;
            expect(kept(await capture())!.drafts[0].message).not.toBe(firstMessage);
            await button.click();
            const own = await nextPost();
            expect(own.body).toMatchObject({ name: 'Ada Lovelace' });
            await first.respond(200);
            await expect
              .poll(() => page.evaluate<string>('sessionStorage.getItem("siteorigin-drafts-sent") ?? ""'))
              .toContain(firstMessage);
            await own.respond(200);
            await expect.poll(status).toBe(SENT);
            await leave();
            // Once sent, the older entry's copy of the first message never comes back.
            await arrive([PROPS], beforeSending);
            expect(await values()).toEqual(EMPTY);
          }
        );
      }, 20_000);

      it('never takes answers changed on the sending form, and refused, for the message on its way', async () => {
        await withForm(PROPS, async ({ page, field, button, status, values, editable, capture, leave, arrive, nextPost, fetches }) => {
          await fillEnquiry(field);
          await button.click();
          const first = await nextPost();
          // A script changes an answer of the form while it sends, and asks it to send again: the form refuses.
          await page.evaluate(`document.querySelector('main textarea').value = 'Something else'`);
          await page.evaluate(`document.querySelector('main form').requestSubmit()`);
          expect(await fetches()).toBe(1);
          await arrive([PROPS], await leave());
          const changed = ['Ada', 'ada@example.com', 'Something else'];
          expect(await values()).toEqual(changed);
          // Not what is on its way: a message of its own, kept once the first one goes.
          expect(await editable()).toEqual([true, true, true]);
          await first.respond(200);
          await expect.poll(() => page.evaluate<string>(`JSON.stringify({ ...sessionStorage })`)).toContain('siteorigin-drafts-sent');
          expect(await values()).toEqual(changed);
          await arrive([PROPS], await leave());
          expect(await values()).toEqual(changed);
          await leave();

          // The same, with the first send going before the visitor comes back: the changed answers still come back.
          await arrive([PROPS]);
          await fillEnquiry(field);
          await button.click();
          const second = await nextPost();
          await page.evaluate(`document.querySelector('main textarea').value = 'Something else'`);
          const leftChanged = await leave();
          await second.respond(200);
          await expect.poll(() => page.evaluate<string>('sessionStorage.getItem("siteorigin-drafts-sent") ?? ""')).toMatch(/,/);
          await arrive([PROPS], leftChanged);
          expect(await values()).toEqual(changed);
          expect(await page.locator('.so-draft-note').count()).toBe(0);
          await leave();

          // Changed and kept by the entry, then changed back before the visitor leaves: the message on its way again.
          await arrive([PROPS]);
          await fillEnquiry(field);
          await button.click();
          const third = await nextPost();
          await page.evaluate(`document.querySelector('main textarea').value = 'Something else'`);
          await capture();
          await page.evaluate(`document.querySelector('main textarea').value = 'A question about materials'`);
          const sent = await fetches();
          await arrive([PROPS], await leave());
          await expect.poll(status).toBe(SENDING);
          await tryToSend(page, field, 'Name');
          expect(await fetches()).toBe(sent);
          await third.respond(200);
          await expect.poll(values).toEqual(EMPTY);
        });
      }, 20_000);

      it('never takes a send the form refused for a message on its way', async () => {
        await withForm(PROPS, async ({ page, field, button, values, editable, status, leave, arrive, nextPost, fetches }) => {
          // Two required answers missing: the form says so and sends nothing.
          await field('Name').fill('Ada');
          await button.click();
          expect(await fetches()).toBe(0);
          await arrive([PROPS], await leave());
          expect(await values()).toEqual(['Ada', '', '']);
          expect(await editable()).toEqual([true, true, true]);
          expect(await status()).not.toBe(SENDING);
          await field('Email').fill('ada@example.com');
          await field('Message').fill('A question about materials');
          await button.click();
          await (await nextPost()).respond(200);
          await expect.poll(status).toBe(SENT);
          expect(await fetches()).toBe(1);
        });
      }, 20_000);

      it('keeps a send with every answer left blank, and shows it sending on Back', async () => {
        const OPTIONAL = { ...PROPS, fields: FIELDS.map((f) => ({ ...f, required: false })) };
        await withForm(OPTIONAL, async ({ page, field, button, status, leave, arrive, nextPost, fetches }) => {
          await button.click();
          const first = await nextPost();
          await arrive([OPTIONAL], await leave());
          await expect.poll(status).toBe(SENDING);
          await tryToSend(page, field, 'Name');
          expect(await fetches()).toBe(1);
          await first.respond(200);
          await expect.poll(() => page.locator('.so-draft-note').innerText()).toBe(SENT);
          expect(await fetches()).toBe(1);
        });
      }, 20_000);

      it('says the message failed when it fails after its entry was kept, before the form leaves the page', async () => {
        await withForm(PROPS, async ({ page, field, button, alert, values, capture, arrive, nextPost }) => {
          await fillEnquiry(field);
          await button.click();
          const failing = await nextPost();
          // SvelteKit keeps the entry as Back begins, and the form stays on the page until the next page is ready.
          const keptWhileSending = await capture();
          await failing.respond(503);
          await expect.poll(alert).toBe(FAILED);
          await page.evaluate('window.unmountForms()');
          await arrive([PROPS], keptWhileSending);
          expect(await values()).toEqual(ENQUIRY);
          await expect.poll(() => page.locator('.so-draft-note').innerText()).toBe(FAILED);
        });
      }, 20_000);

      it('says only that the message may not have gone after the page loads again', async () => {
        await withForm(PROPS, async ({ page, field, button, status, values, editable, leave, arrive, nextPost }) => {
          await fillEnquiry(field);
          await button.click();
          await nextPost();
          const left = await leave();
          await page.reload();
          await arrive([PROPS], left);
          expect(await values()).toEqual(ENQUIRY);
          await expect.poll(() => page.locator('.so-draft-note').innerText()).toBe(UNCONFIRMED);
          expect(await status()).not.toBe(SENDING);
          expect(await editable()).toEqual([true, true, true]);
          // As the note says, it can be sent again.
          await button.click();
          expect((await nextPost()).body).toMatchObject({ name: 'Ada', message: 'A question about materials' });
        });
      }, 20_000);

      it('shows a signup given back sending too, and sends it once', async () => {
        const signup = await bundleForm('block.signup');
        await withForm(
          SIGNUP_PROPS,
          async ({ page, field, nextPost, leave, arrive, fetches, status }) => {
            await field('Email').fill('ada@example.com');
            await page.locator('main form button[type="submit"]').click();
            const first = await nextPost();
            await arrive([SIGNUP_PROPS], await leave());
            await expect.poll(() => field('Email').inputValue()).toBe('ada@example.com');
            await expect.poll(status).toBe(SENDING);
            await tryToSend(page, field, 'Email');
            expect(await fetches()).toBe(1);
            await first.respond(200);
            await expect.poll(() => field('Email').inputValue()).toBe('');
            await expect.poll(() => page.locator('.so-draft-note').innerText()).toBe(SENT);
            expect(await status()).not.toBe(SENDING);
            expect(await field('Email').isEditable()).toBe(true);
            expect(await fetches()).toBe(1);
            await leave();

            // A signup that fails once the visitor is back gives the address back to send again.
            await arrive([SIGNUP_PROPS]);
            await field('Email').fill('grace@example.com');
            await page.locator('main form button[type="submit"]').click();
            const failing = await nextPost();
            await arrive([SIGNUP_PROPS], await leave());
            await expect.poll(status).toBe(SENDING);
            await failing.respond(503);
            await expect.poll(() => page.locator('.so-draft-note').innerText()).toBe(FAILED);
            expect(await field('Email').inputValue()).toBe('grace@example.com');
            expect(await field('Email').isEditable()).toBe(true);
            await page.locator('main form button[type="submit"]').click();
            expect((await nextPost()).body).toMatchObject({ email: 'grace@example.com' });
            expect(await fetches()).toBe(3);
          },
          signup
        );
      }, 30_000);
    });

    it('gives a message back after a failed send, older copies included, and keeps an unsent draft from another visit after a send', async () => {
      await withForm(PROPS, async ({ page, field, button, status, alert, values, capture, leave, arrive, nextPost }) => {
        await fillEnquiry(field);
        const typedIn = await leave();
        await arrive([PROPS], typedIn);
        await button.click();
        const failing = await nextPost();
        // A second submit while the first is on its way is refused by the form and changes nothing here.
        await page.evaluate(`document.querySelector('main form').requestSubmit()`);
        await failing.respond(500);
        await expect.poll(alert).toBe(FAILED);
        const failedIn = await leave();
        expect(kept(failedIn)?.drafts.map((d) => d.message)).toEqual(kept(typedIn)?.drafts.map((d) => d.message));
        for (const entry of [failedIn, typedIn]) {
          await arrive([PROPS], entry);
          expect(await values()).toEqual(ENQUIRY);
          await leave();
        }

        // A later visit sends a different enquiry, kept by its entry before it went; the unsent one is still the visitor's.
        await arrive([PROPS]);
        await field('Name').fill('Grace');
        await field('Email').fill('grace@example.com');
        await field('Message').fill('Something else');
        const laterVisit = await capture();
        await button.click();
        await (await nextPost()).respond(200);
        await expect.poll(status).toBe(SENT);
        await leave();
        await arrive([PROPS], laterVisit);
        expect(await values()).toEqual(EMPTY);
        await leave();
        await arrive([PROPS], typedIn);
        expect(await values()).toEqual(ENQUIRY);
      });
    }, 20_000);

    it('reads out the notes of two forms given back at once in one update, each by its heading (issue #1415)', async () => {
      const ENQUIRY_FORM = { ...PROPS, heading: 'Ask about a project' };
      const CALLBACK_FORM = { ...PROPS, heading: 'Book a callback', fields: FIELDS.map((f) => ({ ...f, id: `cb-${f.id}` })) };
      await withForm(ENQUIRY_FORM, async ({ page, leave, arrive, nextPost }) => {
        await arrive([CALLBACK_FORM]);
        const posts: Post[] = [];
        for (const n of [0, 1]) {
          const form = page.locator('main form').nth(n);
          await form.getByLabel('Name').fill('Ada');
          await form.getByLabel('Email').fill('ada@example.com');
          await form.getByLabel('Message').fill('A question about materials');
          await form.getByRole('button').click();
          posts.push(await nextPost());
        }
        await page.evaluate(
          `window.failedHeard = 0; for (const f of document.querySelectorAll('main form')) f.addEventListener('draftsendfailed', () => window.failedHeard++)`
        );
        const left = await leave();
        for (const post of posts) await post.respond(503);
        await expect.poll(() => page.evaluate('window.failedHeard')).toBe(2);
        await arrive([ENQUIRY_FORM, CALLBACK_FORM], left);
        await expect.poll(() => page.locator('.so-draft-note').allInnerTexts()).toEqual([FAILED, FAILED]);
        await expect
          .poll(() => page.locator('.so-draft-announce').textContent())
          .toBe(`Ask about a project: ${FAILED} Book a callback: ${FAILED}`);
        // One ends when the visitor types in its form; the other's stands, and nothing is read out again.
        await page.locator('main form').nth(0).getByLabel('Name').fill('Ada Lovelace');
        expect(await page.locator('.so-draft-note').allInnerTexts()).toEqual([FAILED]);
        expect(await page.locator('.so-draft-announce').textContent()).toBe(`Ask about a project: ${FAILED} Book a callback: ${FAILED}`);
      });
    }, 20_000);

    it('keeps and retires the drafts of a form whose answers are named like the form’s own methods', async () => {
      // Each named control shadows the form's property of that name (form.matches is the "matches" answer).
      const SHADOWING = {
        ...PROPS,
        fields: [
          { id: 'm1', label: 'Matches', name: 'matches', type: 'text', required: true, placeholder: '' },
          { id: 'm2', label: 'Closest', name: 'closest', type: 'text', required: true, placeholder: '' },
          { id: 'm3', label: 'Query', name: 'querySelectorAll', type: 'textarea', required: true, placeholder: '' }
        ]
      };
      await withForm(SHADOWING, async ({ field, button, status, leave, arrive, nextPost }) => {
        const answers = () => Promise.all(['Matches', 'Closest', 'Query'].map((l) => field(l).inputValue()));
        await field('Matches').fill('a');
        await field('Closest').fill('b');
        await field('Query').fill('c');
        const typedIn = await leave();
        await arrive([SHADOWING], typedIn);
        expect(await answers()).toEqual(['a', 'b', 'c']);
        await button.click();
        await (await nextPost()).respond(200);
        await expect.poll(status).toBe(SENT);
        await leave();
        await arrive([SHADOWING], typedIn);
        expect(await answers()).toEqual(['', '', '']);
      });
    }, 20_000);

    it('keeps each copy of one form apart, and a form in the header or footer apart from the page’s', async () => {
      const OTHER = { ...PROPS, fields: FIELDS.map((f) => ({ ...f, id: `other-${f.id}` })) };
      await withForm(PROPS, async ({ page, leave, arrive, inShell }) => {
        // Two copies with the same fields, as a project component that wraps the form and is placed twice renders,
        // with a different form between them. Only the second copy is filled in.
        await arrive([OTHER, PROPS]);
        const input = (n: number, name: string) => page.locator('main .so-form__form').nth(n).locator(`[name="${name}"]`);
        await input(2, 'name').fill('Grace');
        const twoCopies = await leave();
        // Back to the page with the other form not shown this time: each copy is still known by its own place.
        await arrive([PROPS, PROPS], twoCopies);
        expect([await input(0, 'name').inputValue(), await input(1, 'name').inputValue()]).toEqual(['', 'Grace']);
        await leave();

        // The same form in the footer and on the page: the page's draft never moves into the footer when the page's
        // form is not there to take it.
        await inShell(PROPS);
        await arrive([PROPS]);
        await input(0, 'name').fill('Ada');
        const withPageForm = await leave();
        await arrive([], withPageForm);
        expect(await page.locator('#shell [name="name"]').inputValue()).toBe('');
      });
    }, 20_000);

    it('never puts an older draft over what the visitor has since typed, emptied or been given back, and fills only empty answers', async () => {
      await withForm(PROPS, async ({ page, field, button, status, values, leave, arrive, restore, nextPost }) => {
        await fillEnquiry(field);
        const older = await leave();
        await arrive([PROPS]);
        await field('Name').fill('Newer');
        const newer = await leave();

        // Back between two entries of one page leaves the form on screen and hands back the older entry's draft.
        await arrive([PROPS], newer);
        // Emptied without an input event, which typing would fire: being given a draft back already settles it.
        await page.evaluate(`document.querySelector('main [name="message"]').value = ''`);
        await restore(older);
        expect(await values()).toEqual(['Newer', '', '']);
        await leave();

        // Typed in, then emptied: the visitor's emptiness stands.
        await arrive([PROPS]);
        await field('Name').fill('Briefly');
        await field('Name').fill('');
        await restore(older);
        expect(await values()).toEqual(EMPTY);
        await leave();

        // Filled in before the page was ready (no input event reached the keeper): that answer stays, the rest return.
        await arrive([PROPS]);
        await page.evaluate(`document.querySelector('main [name="email"]').value = 'early@example.com'`);
        await restore(older);
        expect(await values()).toEqual(['Ada', 'early@example.com', 'A question about materials']);
        // That form now holds the older message, so sending it retires every copy of it.
        await button.click();
        await (await nextPost()).respond(200);
        await expect.poll(status).toBe(SENT);
        await leave();
        await arrive([PROPS], older);
        expect(await values()).toEqual(EMPTY);
      });
    }, 20_000);

    it('brings back a ticked choice and checkbox, never takes untouched ones for a draft, and keeps one ticked since (issue #238)', async () => {
      const CHOICES = {
        provider: 'endpoint',
        endpoint: `${ORIGIN}/f/abc`,
        fields: [
          { id: 'f1', label: 'Name', name: 'name', type: 'text', required: false, placeholder: '' },
          {
            id: 'f4',
            label: 'Service',
            name: 'service',
            type: 'choice',
            required: true,
            placeholder: '',
            options: [
              { id: 'c1', label: 'Kitchen', value: 'Kitchen' },
              { id: 'c2', label: 'Éclairage', value: 'Lighting' }
            ]
          },
          { id: 'f5', label: 'Send me a copy', name: 'copy', type: 'checkbox', required: false, placeholder: '' }
        ]
      };
      await withForm(CHOICES, async ({ page, leave, arrive, restore }) => {
        const ticked = () => page.evaluate<string[]>(`[...document.querySelectorAll('main input:checked')].map((i) => i.value)`);
        // Radio buttons and a checkbox nobody touched hold no draft, whatever their values are.
        expect(kept(await leave())).toBeNull();
        await arrive([CHOICES]);
        await page.getByLabel('Éclairage').check();
        await page.getByLabel('Send me a copy').check();
        const answered = await leave();
        // Each answer once, by field id: the id of the ticked choice, and the checkbox's value.
        expect(kept(answered)).toEqual({
          path: '/contact',
          drafts: [
            {
              key: 'page f1 f4:radio f5:checkbox',
              n: 0,
              message: expect.any(String),
              values: [
                ['f1', ''],
                ['f4', 'c2'],
                ['f5', 'yes']
              ]
            }
          ]
        });
        await arrive([CHOICES]);
        expect(await ticked()).toEqual([]);
        await leave();
        await arrive([CHOICES], answered);
        expect(await ticked()).toEqual(['Lighting', 'yes']);
        await leave();
        // A choice made before the draft came back (no input event reached the keeper) stays; the checkbox returns.
        await arrive([CHOICES]);
        await page.evaluate(`document.querySelector('main input[value="Kitchen"]').checked = true`);
        await restore(answered);
        expect(await ticked()).toEqual(['Kitchen', 'yes']);
        await leave();
        // The choice was removed and another made with its value: the visitor never picked that one.
        const REPLACED = {
          ...CHOICES,
          fields: CHOICES.fields.map((f) =>
            f.id === 'f4' ? { ...f, options: [f.options![0], { id: 'c3', label: 'Call me', value: 'Lighting' }] } : f
          )
        };
        await arrive([REPLACED], answered);
        expect(await ticked()).toEqual(['yes']);
      });
    }, 20_000);

    it('brings back a dropdown’s choice by the choice picked, never a choice made since with its value (issue #1337)', async () => {
      const PICK = {
        provider: 'endpoint',
        endpoint: `${ORIGIN}/f/abc`,
        fields: [
          { id: 'f1', label: 'Name', name: 'name', type: 'text', required: false, placeholder: '' },
          {
            id: 'f2',
            label: 'Suite',
            name: 'suite',
            type: 'select',
            required: true,
            placeholder: '',
            options: [
              { id: 'c1', label: 'Garden suite', value: 'Garden' },
              { id: 'c2', label: 'Harbour suite', value: 'Harbour' }
            ]
          },
          { id: 'f3', label: 'Listing', name: 'listing', type: 'hidden', required: false, placeholder: '', value: '' }
        ]
      };
      await withForm(PICK, async ({ page, field, leave, arrive }) => {
        const picked = () => field('Suite').inputValue();
        // A dropdown nobody touched holds no draft, and a hidden field is never one.
        expect(kept(await leave())).toBeNull();
        await arrive([PICK]);
        await field('Suite').selectOption({ label: 'Harbour suite' });
        const answered = await leave();
        expect(kept(answered)).toEqual({
          path: '/contact',
          drafts: [
            {
              key: 'page f1 f2:select',
              n: 0,
              message: expect.any(String),
              values: [
                ['f1', ''],
                ['f2', 'c2']
              ]
            }
          ]
        });
        await arrive([PICK], answered);
        expect(await picked()).toBe('Harbour');
        await leave();
        // A choice picked before the draft came back stays.
        await arrive([PICK]);
        await page.evaluate(`document.querySelector('main select').value = 'Garden'`);
        await page.evaluate(`window.restoreSnapshots(${JSON.stringify(answered)})`);
        expect(await picked()).toBe('Garden');
        await leave();
        // The choice was removed and another made with its value: the visitor never picked that one.
        const REPLACED = {
          ...PICK,
          fields: PICK.fields.map((f) =>
            f.id === 'f2' ? { ...f, options: [f.options![0], { id: 'c3', label: 'Call me', value: 'Harbour' }] } : f
          )
        };
        await arrive([REPLACED], answered);
        expect(await picked()).toBe('');
        await leave();
        // A text answer never picks anything: a question that became a dropdown is another form.
        const TYPED = { ...PICK, fields: PICK.fields.map((f) => (f.id === 'f2' ? { ...f, type: 'text' } : f)) };
        await arrive([TYPED]);
        // Typed as the id of a choice, so only the kind of control keeps it from picking that choice.
        await field('Suite').fill('c2');
        const typed = await leave();
        expect(kept(typed)?.drafts[0]).toMatchObject({
          key: 'page f1 f2',
          values: [
            ['f1', ''],
            ['f2', 'c2']
          ]
        });
        await arrive([PICK], typed);
        expect(await picked()).toBe('');
      });
    }, 20_000);
  });
  describe('counted in the site’s analytics (#3613)', () => {
    const PROPS = { provider: 'endpoint', endpoint: `${ORIGIN}/f/abc`, fields: FIELDS };
    const fill = async (field: (label: string) => ReturnType<Page['locator']>) => {
      await field('Name').fill('Ada');
      await field('Email').fill('ada@example.com');
      await field('Message').fill('Hello');
    };

    it('tells them once per message the service took, by the form’s name, and never of a failed, refused or dropped one', async () => {
      await withForm(
        { ...PROPS, provider: 'netlify', formName: ' Enquiries ' },
        async ({ page, field, button, status, alert, counted, nextPost }) => {
          // Refused before it sends: nothing to count.
          await button.click();
          expect(await counted()).toEqual([]);
          await fill(field);
          await button.click();
          await (await nextPost()).respond(500);
          await expect.poll(alert).toBe(FAILED);
          expect(await counted()).toEqual([]);
          // A send that never reaches the service.
          await page.route(`${ORIGIN}/contact/`, (route) => (route.request().method() === 'POST' ? route.abort() : route.fallback()), {
            times: 1
          });
          await button.click();
          await expect.poll(alert).toBe(FAILED);
          expect(await counted()).toEqual([]);
          await button.click();
          await (await nextPost()).respond(200);
          await expect.poll(status).toBe(SENT);
          expect(await counted()).toEqual(['Enquiries']);
          await fill(field);
          await button.click();
          await (await nextPost()).respond(201);
          await expect.poll(status).toBe(SENT);
          expect(await counted()).toEqual(['Enquiries', 'Enquiries']);
        }
      );
      // A bot's message, dropped quietly without a send, looks sent and is never counted.
      await withForm(PROPS, async ({ page, field, button, status, counted, fetches }) => {
        await fill(field);
        await page.evaluate(
          `for (const bait of document.querySelectorAll('.so-form__bait')) bait.type === 'checkbox' ? (bait.checked = true) : (bait.value = 'bot')`
        );
        await button.click();
        await expect.poll(status).toBe(SENT);
        await page.waitForTimeout(100);
        expect(await fetches()).toBe(0);
        expect(await counted()).toEqual([]);
      });
    }, 30_000);

    it('names a form by its name whatever sends it, by its default without one, and counts the signup form too', async () => {
      for (const [formName, named] of [
        [' Sales ', 'Sales'],
        ['', 'contact']
      ]) {
        await withForm({ ...PROPS, formName }, async ({ field, button, status, counted, nextPost }) => {
          await fill(field);
          await button.click();
          await (await nextPost()).respond(200);
          await expect.poll(status).toBe(SENT);
          expect(await counted()).toEqual([named]);
        });
      }
      const signup = await bundleForm('block.signup');
      const email = [{ id: 'f1', label: 'Email', name: 'email', type: 'email', required: true, placeholder: '' }];
      for (const [formName, named] of [
        ['Updates', 'Updates'],
        [undefined, 'newsletter']
      ]) {
        await withForm(
          { provider: 'endpoint', endpoint: `${ORIGIN}/f/abc`, fields: email, ...(formName === undefined ? {} : { formName }) },
          async ({ field, page, nextPost, counted }) => {
            const send = page.locator('form button[type="submit"]');
            await field('Email').fill('ada@example.com');
            // Its failed send and its spam trap count nothing either.
            await send.click();
            await (await nextPost()).respond(500);
            await page.waitForTimeout(100);
            expect(await counted()).toEqual([]);
            await page.evaluate(
              `for (const bait of document.querySelectorAll('.so-form__bait')) bait.type === 'checkbox' ? (bait.checked = true) : (bait.value = 'bot')`
            );
            await send.click();
            await page.waitForTimeout(100);
            expect(await counted()).toEqual([]);
            await page.evaluate(
              `for (const bait of document.querySelectorAll('.so-form__bait')) bait.type === 'checkbox' ? (bait.checked = false) : (bait.value = '')`
            );
            await field('Email').fill('ada@example.com');
            await send.click();
            await (await nextPost()).respond(200);
            await expect.poll(counted).toEqual([named]);
          },
          signup
        );
      }
    }, 90_000);

    it('counts a message once when it goes after the visitor has left, never its copy given back, and not one that failed', async () => {
      await withForm(PROPS, async ({ page, field, button, counted, leave, arrive, nextPost }) => {
        await fill(field);
        await button.click();
        const post = await nextPost();
        const kept = await leave();
        // Back gives the copy back as still sending: it neither sends nor counts.
        await arrive([PROPS], kept);
        await post.respond(200);
        await expect.poll(counted).toEqual(['contact']);
        await page.waitForTimeout(200);
        expect(await counted()).toEqual(['contact']);
      });
      await withForm(PROPS, async ({ page, field, button, counted, leave, arrive, nextPost, values }) => {
        await fill(field);
        await button.click();
        const post = await nextPost();
        const kept = await leave();
        await post.respond(503);
        // The answers come back to send again, and nothing was counted.
        await arrive([PROPS], kept);
        await expect.poll(values).toEqual(['Ada', 'ada@example.com', 'Hello']);
        await page.waitForTimeout(200);
        expect(await counted()).toEqual([]);
      });
    }, 30_000);

    it('waits for the reports before the page after sending, a second at most', async () => {
      const props = { ...PROPS, redirect: { href: '/thanks/' } };
      await withForm(props, async ({ page, field, button, status, nextPost, fetches }) => {
        await page.evaluate(`void (window.report = new Promise((done) => (window.reported = done)))`);
        await fill(field);
        await button.click();
        await (await nextPost()).respond(200);
        await expect.poll(status).toBe(SENT);
        // On its way to the page after sending, the form sends nothing more.
        await fill(field);
        await button.click();
        await page.waitForTimeout(300);
        expect(await fetches()).toBe(1);
        expect(new URL(page.url()).pathname).toBe('/contact/');
        await Promise.all([page.waitForURL(`${ORIGIN}/thanks/`), page.evaluate('window.reported()')]);
      });
      // A form in the footer, left behind as the visitor moves to another page while it waits, sends again there.
      await withForm({}, async ({ page, field, button, status, nextPost, inShell, leave }) => {
        await page.evaluate(`void (window.report = new Promise(() => {}))`);
        await leave();
        await inShell(props);
        await fill(field);
        await button.click();
        await (await nextPost()).respond(200);
        await expect.poll(status).toBe(SENT);
        await page.evaluate(`history.pushState({}, '', '/about/'); window.navigated()`);
        await fill(field);
        await button.click();
        await (await nextPost()).respond(200);
        expect(new URL(page.url()).pathname).toBe('/about/');
      });
      // A report that never settles holds the visitor a second, then they go.
      await withForm(props, async ({ page, field, button, nextPost }) => {
        await page.evaluate(`void (window.report = new Promise(() => {}))`);
        await fill(field);
        await button.click();
        const post = await nextPost();
        const answered = Date.now();
        await Promise.all([page.waitForURL(`${ORIGIN}/thanks/`, { timeout: 4000 }), post.respond(200)]);
        expect(Date.now() - answered).toBeGreaterThanOrEqual(900);
        expect(Date.now() - answered).toBeLessThan(1900);
      });
    }, 30_000);
  });
});

describe('the page after sending for a Web3Forms visitor without JavaScript (#3684)', () => {
  let dir: string;
  beforeAll(() => {
    mkdirSync(resolve('.tmp'), { recursive: true });
    dir = mkdtempSync(join(resolve('.tmp'), 'contact-form-3684-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  /**
   * The site's address module and both of the theme's forms as a site with this Public URL exports them, each form
   * rendered on the server, as a visitor whose JavaScript is off gets it, below `base` (the sub-path SvelteKit adds to
   * links: the editor's preview runs at the root).
   */
  async function exported(baseUrl: string | undefined) {
    const s = createStarterState('business', 'Test Studio', false);
    if (baseUrl !== undefined) s.site.baseUrl = baseUrl;
    const defs = ['contact.form', 'block.signup'].map((id) => s.components[installComponent(s, id)]);
    // A form placed on Home, set to go to the About page, as the author stores it.
    const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
    const placed = makeInstance(defs[0], { provider: 'web3forms', accessKey: 'k', redirect: { type: 'page', target: about.id } });
    s.pages[s.site.homePageId].nodes[placed.id] = placed;
    s.pages[s.site.homePageId].rootIds.push(placed.id);
    const files = generateProject(s);
    const at = mkdtempSync(join(dir, 'site-'));
    mkdirSync(join(at, 'components'));
    mkdirSync(join(at, 'runtime'));
    for (const file of ['visitor-text.js', 'util.js']) writeFileSync(join(at, 'runtime', file), files.get(`${RUNTIME_DIR}/${file}`)!);
    writeFileSync(join(at, 'app-state.js'), "export const page = { url: new URL('https://site.test/contact/') };\n");
    writeFileSync(join(at, 'app-paths.js'), `export const resolve = (route) => (globalThis.soTestBase ?? '') + route; ${ASSET_STUB}\n`);
    const richText = writeServerRichRuntime(at, files, join(at, 'app-paths.js'));
    const forms: Array<Component<Record<string, unknown>>> = [];
    for (const [i, def] of defs.entries()) {
      const code = compile(files.get(defFile(def))!, { filename: `Form${i}.svelte`, generate: 'server', runes: true }).js.code;
      writeFileSync(
        join(at, 'components', `form${i}.js`),
        richText(code)
          .replace(/(["'])\$app\/state\1/g, JSON.stringify(join(at, 'app-state.js')))
          .replace(/(["'])\$app\/paths\1/g, JSON.stringify(join(at, 'app-paths.js')))
      );
      forms.push((await import(/* @vite-ignore */ join(at, 'components', `form${i}.js`))).default);
    }
    /** The redirect each form gives Web3Forms for this link, or null when it gives none. */
    const redirects = (href: string, base = '', service: Record<string, unknown> = { provider: 'web3forms', accessKey: 'k' }) => {
      (globalThis as { soTestBase?: string }).soTestBase = base;
      try {
        return forms.map(
          (form) =>
            /<input type="hidden" name="redirect" value="([^"]*)"/.exec(
              render(form, { props: { ...service, fields: FIELDS, redirect: { href } } }).body
            )?.[1] ?? null
        );
      } finally {
        delete (globalThis as { soTestBase?: string }).soTestBase;
      }
    };
    /** The link the placed form is given on Home, as the generated page passes it. */
    const placedLink = /\bredirect=\{(\{[^}]*\})\}/.exec(files.get('src/routes/+page.svelte')!)?.[1];
    return {
      module: files.get(`${RUNTIME_DIR}/site-address.js`),
      redirects,
      placedLink: placedLink ? (JSON.parse(placedLink) as { href: string }) : undefined
    };
  }

  it('gives Web3Forms a page of the site at the site’s full address, under its sub-path once, in the preview and once published', async () => {
    const site = await exported('https://example.com/handbook');
    expect(site.module).toContain('export const siteAddress = "https://example.com/handbook";');
    // A page of the site reaches the form as its own path, without the sub-path SvelteKit adds to links.
    expect(site.placedLink).toEqual({ href: '/about/' });
    expect(site.redirects(site.placedLink!.href)).toEqual(Array(2).fill('https://example.com/handbook/about/'));
    const page = 'https://example.com/handbook/about/#team';
    expect(site.redirects('/about/#team')).toEqual([page, page]);
    expect(site.redirects('/about/#team', '/handbook')).toEqual([page, page]);
    // An entry's address keeps what follows it.
    expect(site.redirects('/journal/first-post/?mode=briefing')).toEqual(
      Array(2).fill('https://example.com/handbook/journal/first-post/?mode=briefing')
    );
    // A web address goes as it is, and Web3Forms is never given an http:// one.
    expect(site.redirects('https://studio.example/thanks/')).toEqual(Array(2).fill('https://studio.example/thanks/'));
    expect(site.redirects('https://other.example/merci')).toEqual(Array(2).fill('https://other.example/merci'));
    expect(site.redirects('http://studio.example/thanks/')).toEqual([null, null]);
    // Only Web3Forms is given one: the other services reach the page another way.
    expect(site.redirects('/about/', '', { provider: 'endpoint', endpoint: 'https://formspree.io/f/abc' })).toEqual([null, null]);
    expect(site.redirects('/about/', '', { provider: 'netlify', formName: 'contact' })).toEqual([null, null]);
    expect((await exported('https://example.com')).redirects('/about/')).toEqual(Array(2).fill('https://example.com/about/'));
  }, 30_000);

  it('gives none for a page of a site without a full https:// address: none set, a folder alone, or an http:// one on a private network', async () => {
    for (const baseUrl of [undefined, '/handbook', 'http://intranet.local/handbook']) {
      const site = await exported(baseUrl);
      expect(site.module, String(baseUrl)).toContain(
        baseUrl?.startsWith('http:') ? 'export const siteAddress = "http://intranet.local/handbook";' : 'export const siteAddress = "";'
      );
      expect(site.redirects('/about/'), String(baseUrl)).toEqual([null, null]);
      // A web address is still given.
      expect(site.redirects('https://studio.example/thanks/'), String(baseUrl)).toEqual(Array(2).fill('https://studio.example/thanks/'));
    }
  }, 30_000);
});
