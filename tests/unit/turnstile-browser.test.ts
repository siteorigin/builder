/**
 * Cloudflare Turnstile's check on the theme's forms (#2625), in a real headless Chromium: the exported contact and signup
 * forms, the draft keeper, and the head and banner of a site that asks for consent or does not. Cloudflare's script is a
 * stand-in whose widgets the test answers, and the form service's POSTs are held. Each form has its own widget and sends
 * its own token once; nothing is sent without one, and the form says why.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { installComponent, makeInstance } from '@engine/install';
import { RUNTIME_DIR, generateProject, publishedHead } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { CONSENT_BANNER, CONSENT_CSS, CONSENT_SETTINGS } from '@generator/privacy-consent';
import { builtInVisitorText } from '@shared/visitor-text';
import { ASSET_STUB, clientRichRuntime, writeServerRichRuntime } from './form-runtime';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'https://forms.test';
const SERVICE = 'https://service.test';
const CLOUDFLARE = 'https://challenges.cloudflare.com';
const KEY = '0x4AAAAAAADnPIDROrmt1Wwj';
const EMAIL = [{ id: 'f1', label: 'Email', name: 'email', type: 'email', required: true, placeholder: '' }];
const CONTACT = { provider: 'endpoint', endpoint: `${SERVICE}/contact`, turnstileSiteKey: KEY, fields: EMAIL, heading: 'Contact us' };
const SIGNUP = { ...CONTACT, endpoint: `${SERVICE}/signup`, heading: 'Newsletter', turnstileSiteKey: '0x4BBBBBBBBnPIDROrmt1Wwk' };
const WEB3FORMS = 'https://api.web3forms.com';
const words = builtInVisitorText('en') as Record<string, string>;

/** Turnstile as a page sees it: each widget's options are kept for the test to answer, and nothing is verified. */
const TURNSTILE = `(() => {
	// A second copy of the script answers as the first does.
	if (window.turnstile) return window[new URL(document.currentScript.src).searchParams.get('onload')]();
	let n = 0;
	window.widgets = [];
	const at = (id) => window.widgets.find((w) => w.id === id);
	window.turnstile = {
		render(el, options) {
			if (options.sitekey === 'refused') throw new Error('Invalid input for parameter "sitekey"');
			const frame = el.appendChild(document.createElement('div'));
			const w = { id: 'w' + n++, form: el.closest('form').getAttribute('action').split('/').pop(), options, resets: 0, expired: false, frame, width: el.clientWidth };
			window.widgets.push(w);
			return w.id;
		},
		reset: (id) => at(id).resets++,
		remove(id) { at(id).frame.remove(); window.widgets = window.widgets.filter((w) => w.id !== id); },
		isExpired: (id) => at(id).expired
	};
	window[new URL(document.currentScript.src).searchParams.get('onload')]();
})();`;

function site(asks: boolean) {
  const s = createStarterState('business', 'Test Studio', false);
  const defs = ['contact.form', 'block.signup'].map((id) => s.components[installComponent(s, id)]);
  const node = makeInstance(defs[0], CONTACT);
  const home = s.pages[s.site.homePageId];
  home.nodes[node.id] = node;
  home.rootIds.push(node.id);
  const state = asks ? applyOperations(s, [{ type: 'site.update', privacyConsent: true }]).state : s;
  return { state, files: generateProject(state), contact: defFile(defs[0]), signup: defFile(defs[1]) };
}

async function bundle({ files, contact, signup }: ReturnType<typeof site>): Promise<string> {
  const compiled = (source: string, filename: string) =>
    compile(source, { filename, generate: 'client', css: 'injected', runes: true }).js.code;
  const modules: Record<string, string> = {
    '\0entry': `import { flushSync, mount, unmount } from 'svelte'; import Contact from '\0contact'; import Signup from '\0signup'; import Layout from '\0layout';
mount(Layout, { target: document.body.appendChild(document.createElement('div')) });
const forms = {};
window.mountForm = (name, props) => { forms[name] = mount(name === 'signup' ? Signup : Contact, { target: document.getElementById(name), props }); flushSync(); };
window.unmountForm = (name) => unmount(forms[name]);
for (const [name, props] of Object.entries(window.FORMS)) window.mountForm(name, props);`,
    '\0contact': compiled(files.get(contact)!, 'ContactForm.svelte'),
    '\0signup': compiled(files.get(signup)!, 'BlockSignup.svelte'),
    '\0layout': compiled(
      `<script>\n\timport { keepDrafts } from '\\0drafts';\n\timport { visitorText } from '../runtime/visitor-text.js';\n\tkeepDrafts(visitorText());\n</script>\n`,
      'Layout.svelte'
    ),
    '\0drafts': files.get(`${RUNTIME_DIR}/drafts.js`)!,
    '../runtime/visitor-text.js': files.get(`${RUNTIME_DIR}/visitor-text.js`)!,
    '../runtime/util.js': files.get(`${RUNTIME_DIR}/util.js`)!,
    ...clientRichRuntime(files),
    '$app/navigation': `import { onMount } from 'svelte';
const kept = new Set();
export const snapshot = (options) => onMount(() => (kept.add(options), () => kept.delete(options)));
export const afterNavigate = () => {};
window.captureSnapshots = () => [...kept].map((r) => JSON.stringify(r.capture() ?? null));
window.restoreSnapshots = (values) => [...kept].forEach((r, i) => r.restore(JSON.parse(values[i])));`,
    '$app/state': 'export const page = { get url() { return new URL(location.href); } };',
    '$app/paths': `export const resolve = (route) => route; ${ASSET_STUB}`
  };
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [{ name: 'turnstile-forms', resolveId: (id) => (id in modules ? id : null), load: (id) => modules[id] ?? null }],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The forms did not bundle');
  return chunk.code;
}

/** The layout's Svelte markup as a page in English shows it. */
const plain = (svelte: string) =>
  svelte.replace(/ lang=\{textLang\('\w+'\)\}/g, '').replace(/\{text\(\)\.(\w+)\}/g, (_, k: string) => words[k]);

describe.skipIf(!browserInstalled)('Turnstile’s check on the published website', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  let scripts: Record<'asks' | 'free', string>;
  let head: string;
  /** What the form service was sent, and the requests that went to Cloudflare. */
  let posts: Array<{ to: string; tokens: string[]; email: string; respond: (status: number) => Promise<void> }>;
  let asked: string[];
  let held: Route[];
  let errors: string[];
  /** How Cloudflare's script answers: loaded, or not. */
  let loads: boolean;

  beforeAll(async () => {
    const [asks, free] = [site(true), site(false)];
    head = publishedHead(asks.state);
    const [bundledAsks, bundledFree, launched] = await Promise.allSettled([
      bundle(asks),
      bundle(free),
      chromium.launch({ headless: true })
    ]);
    if (launched.status === 'fulfilled') browser = launched.value;
    for (const r of [bundledAsks, bundledFree, launched]) if (r.status === 'rejected') throw r.reason;
    scripts = { asks: (bundledAsks as PromiseFulfilledResult<string>).value, free: (bundledFree as PromiseFulfilledResult<string>).value };
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(() => {
    [posts, asked, held, errors, loads] = [[], [], [], [], true];
  });
  afterEach(async () => {
    for (const route of held.splice(0)) await route.abort().catch(() => {});
    await context?.close();
    expect(errors).toEqual([]);
  });

  async function open(
    forms: Record<string, Record<string, unknown>>,
    { asks = false, width = 800, hold }: { asks?: boolean; width?: number; hold?: Route[] } = {}
  ) {
    context = await browser.newContext({ viewport: { width, height: 900 } });
    context.setDefaultTimeout(5_000);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${CLOUDFLARE}/**`, (route) => {
      asked.push(route.request().url());
      if (hold) return void hold.push(route);
      return loads ? route.fulfill({ contentType: 'text/javascript', body: TURNSTILE }) : route.abort();
    });
    await context.route(
      (url) => [SERVICE, WEB3FORMS].includes(url.origin),
      async (route) => {
        const request = route.request();
        const data = await new Response(request.postDataBuffer(), {
          headers: { 'content-type': request.headers()['content-type'] ?? '' }
        }).formData();
        held.push(route);
        posts.push({
          to: new URL(request.url()).pathname.slice(1),
          tokens: data.getAll('cf-turnstile-response').map(String),
          email: String(data.get('email')),
          respond: async (status) => {
            held.splice(held.indexOf(route), 1);
            await route.fulfill({ status, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: '{}' });
          }
        });
      }
    );
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title>${asks ? `<style>${CONSENT_CSS}</style>${head}` : ''}</head><body>${asks ? plain(CONSENT_BANNER) : ''}<main id="main"><div id="contact"></div></main><footer><div id="signup"></div></footer>${asks ? plain(CONSENT_SETTINGS) : ''}<script>window.FORMS = ${JSON.stringify(forms)};</script><script src="/forms.js"></script></body></html>`;
    await context.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/forms.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: scripts[asks ? 'asks' : 'free'] })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
    );
    // A load held back is given up on by a clock the test moves.
    if (hold) await tab.clock.install();
    await tab.goto(`${SITE}/`, { waitUntil: hold ? 'commit' : 'load' });
  }

  const form = (name: string) => tab.locator(`#${name}`);
  const box = (name: string) => form(name).locator('[data-so-check]');
  const button = (name: string) => form(name).locator('button[type="submit"]');
  const status = (name: string) => form(name).locator('.so-form__status[role="status"]').innerText();
  /** Fills the form's one field and presses its button. */
  const send = async (name: string, email = 'ada@example.com') => {
    await form(name).getByLabel('Email').fill(email);
    await button(name).click();
  };
  /** The forms whose widgets are on the page, and the answer Turnstile gives one of them. */
  const widgets = () => tab.evaluate<string[]>('(window.widgets ?? []).map((w) => w.form).sort()');
  const answer = (name: string, what: string) =>
    tab.evaluate(`(() => { const w = window.widgets.find((w) => w.form === ${JSON.stringify(name)}); ${what} })()`);
  const pass = (name: string, token: string) => answer(name, `w.options.callback(${JSON.stringify(token)});`);
  const resets = (name: string) => tab.evaluate<number>(`window.widgets.find((w) => w.form === ${JSON.stringify(name)}).resets`);
  const settle = () => tab.waitForTimeout(200);

  it('gives each form its own widget from one script, and sends each form’s own token once', async () => {
    await open({ contact: CONTACT, signup: SIGNUP });
    await expect.poll(widgets).toEqual(['contact', 'signup']);
    expect(asked).toEqual([`${CLOUDFLARE}/turnstile/v0/api.js?render=explicit&onload=soTurnstileReady`]);
    expect(await tab.evaluate(`window.widgets.map((w) => [w.options.sitekey, w.options['response-field']])`)).toEqual([
      [KEY, false],
      [SIGNUP.turnstileSiteKey, false]
    ]);
    // A send before the check is done goes nowhere, and says so where the visitor lands.
    await send('contact');
    await expect.poll(() => box('contact').innerText()).toContain(words.formCheckNeeded);
    expect(await tab.evaluate(`document.activeElement === document.querySelector('#contact [data-so-check]')`)).toBe(true);
    expect(posts).toEqual([]);
    await pass('contact', 'token-c1');
    await pass('signup', 'token-s1');
    expect(await box('contact').innerText()).not.toContain(words.formCheckNeeded);
    await button('contact').click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0]).toMatchObject({ to: 'contact', tokens: ['token-c1'], email: 'ada@example.com' });
    await posts[0].respond(200);
    await expect.poll(() => status('contact')).toBe(words.formSent);
    expect(await resets('contact')).toBe(1);
    expect(await resets('signup')).toBe(0);
    // The used token is never sent again: the next message waits for another.
    await send('contact', 'bea@example.com');
    await settle();
    expect(posts).toHaveLength(1);
    await pass('contact', 'token-c2');
    await button('contact').click();
    await send('signup', 'cleo@example.com');
    await expect.poll(() => posts.length).toBe(3);
    expect(posts.slice(1).map((p) => [p.to, p.tokens])).toEqual([
      ['contact', ['token-c2']],
      ['signup', ['token-s1']]
    ]);
  });

  it('asks for a fresh token after a failed send, for a message the visitor comes back to while it is on its way too', async () => {
    await open({ contact: CONTACT, signup: SIGNUP });
    await expect.poll(widgets).toEqual(['contact', 'signup']);
    await pass('contact', 'token-c1');
    await pass('signup', 'token-s1');
    await send('signup', 'ada@example.com');
    await expect.poll(() => posts.length).toBe(1);
    // Away from the page and back, the footer's form still sending: nothing sends it twice.
    await tab.evaluate(`window.kept = window.captureSnapshots(); window.unmountForm('contact')`);
    expect(await widgets()).toEqual(['signup']);
    await tab.evaluate(`window.mountForm('contact', ${JSON.stringify(CONTACT)}); window.restoreSnapshots(window.kept)`);
    await expect.poll(widgets).toEqual(['contact', 'signup']);
    await tab.evaluate(`document.querySelector('#signup form').requestSubmit()`);
    await settle();
    expect(posts).toHaveLength(1);
    // Nor with a token ready.
    await pass('signup', 'token-early');
    await tab.evaluate(`document.querySelector('#signup form').requestSubmit()`);
    await settle();
    expect(posts).toHaveLength(1);
    expect(await resets('signup')).toBe(0);
    await posts[0].respond(500);
    await expect.poll(() => form('signup').locator('[role="alert"]').innerText()).toBe(words.formFailed);
    expect(await resets('signup')).toBe(1);
    expect(await form('signup').getByLabel('Email').inputValue()).toBe('ada@example.com');
    await button('signup').click();
    await settle();
    expect(posts).toHaveLength(1);
    await pass('signup', 'token-s2');
    await button('signup').click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[1]).toMatchObject({ to: 'signup', tokens: ['token-s2'] });
    // The contact form that came back has a widget of its own, with no token left from before.
    await send('contact');
    await settle();
    expect(posts).toHaveLength(2);
    expect(await box('contact').innerText()).toContain(words.formCheckNeeded);
  });

  it('never sends an expired token, whether Turnstile says so or the page slept through it', async () => {
    await open({ contact: CONTACT });
    await expect.poll(widgets).toEqual(['contact']);
    await pass('contact', 'old');
    await answer('contact', `w.options['expired-callback']();`);
    await send('contact');
    await settle();
    await pass('contact', 'older');
    await answer('contact', 'w.expired = true;');
    await button('contact').click();
    await settle();
    expect(posts).toEqual([]);
    expect(await resets('contact')).toBe(1);
    await answer('contact', 'w.expired = false;');
    // Sent before the page hears it has woken, by the clock alone.
    await pass('contact', 'late');
    await tab.evaluate(`(() => { window.slept = Date.now; Date.now = () => window.slept() + 300000; })()`);
    await button('contact').click();
    await settle();
    expect(posts).toEqual([]);
    expect(await resets('contact')).toBe(2);
    await tab.evaluate('Date.now = window.slept;');
    await pass('contact', 'oldest');
    await tab.evaluate(`(() => { const now = Date.now; Date.now = () => now() + 300000; })()`);
    // Woken, the page asks for a new one before the visitor sends: opened again from the back-forward cache, or in view again.
    await tab.evaluate(`dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))`);
    await expect.poll(() => resets('contact')).toBe(3);
    await pass('contact', 'again');
    await tab.evaluate(
      `(() => { const now = Date.now; Date.now = () => now() + 300000; document.dispatchEvent(new Event('visibilitychange')); })()`
    );
    await expect.poll(() => resets('contact')).toBe(4);
    await button('contact').click();
    await settle();
    expect(posts).toEqual([]);
    await pass('contact', 'fresh');
    await button('contact').click();
    await expect.poll(() => posts.map((p) => p.tokens)).toEqual([['fresh']]);
  });

  it('says when the check cannot load, and tries again', async () => {
    loads = false;
    await open({ contact: CONTACT });
    await expect.poll(() => box('contact').innerText()).toContain(words.formCheckFailed);
    // Read as it comes only once a send was turned away.
    const heard = box('contact').locator('[aria-live="polite"]');
    expect(await heard.count()).toBe(0);
    await send('contact');
    await settle();
    expect(await heard.count()).toBe(1);
    expect(posts).toEqual([]);
    loads = true;
    await tab.getByRole('button', { name: words.formCheckRetry }).click();
    await expect.poll(widgets).toEqual(['contact']);
    expect(asked).toHaveLength(2);
    // An error in the widget says so too, until Turnstile's own retry gives a token; one it had is not sent.
    await pass('contact', 'before-error');
    await answer('contact', `if (w.options['error-callback']('300030') !== true) throw new Error('left to Turnstile');`);
    await expect.poll(() => box('contact').innerText()).toContain(words.formCheckFailed);
    await button('contact').click();
    await settle();
    expect(posts).toEqual([]);
    await pass('contact', 'after-error');
    expect(await box('contact').innerText()).not.toContain(words.formCheckFailed);
    await button('contact').click();
    await expect.poll(() => posts.map((p) => p.tokens)).toEqual([['after-error']]);
  });

  it('sends a Web3Forms form’s token with it, and a form without a key as before', async () => {
    await open({ contact: { ...CONTACT, provider: 'web3forms', accessKey: 'abc-123' }, signup: { ...SIGNUP, turnstileSiteKey: '' } });
    await expect.poll(widgets).toEqual(['submit']);
    await answer('submit', `w.options.callback('token-w');`);
    await send('contact');
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0]).toMatchObject({ to: 'submit', tokens: ['token-w'] });
    await send('signup');
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[1]).toMatchObject({ to: 'signup', tokens: [] });
  });

  it('takes a script that comes after it was given up on for the retry', async () => {
    const late: Route[] = [];
    await open({ contact: CONTACT }, { hold: late });
    await expect.poll(() => late.length).toBe(1);
    // The first load is given up on, as after its time runs out.
    await tab.evaluate(`window.first = document.querySelector('script[src*="turnstile"]')`);
    await tab.clock.runFor(21_000);
    await expect.poll(() => box('contact').innerText()).toContain(words.formCheckFailed);
    await tab.getByRole('button', { name: words.formCheckRetry }).click();
    expect(await box('contact').innerText()).not.toContain(words.formCheckFailed);
    // Its failure, heard only now, is not the retry's: another form waits for the same load.
    await tab.evaluate(`window.first.onerror(); window.mountForm('signup', ${JSON.stringify(SIGNUP)})`);
    expect(await tab.locator('script[src*="turnstile"]').count()).toBe(1);
    expect(await box('contact').innerText()).not.toContain(words.formCheckFailed);
    // The browser asks once for the two: the first answer is the retry's, though it was the one given up on.
    for (const route of late) await route.fulfill({ contentType: 'text/javascript', body: TURNSTILE }).catch(() => {});
    await expect.poll(widgets).toEqual(['contact', 'signup']);
  });

  it('says so when Turnstile refuses the site key', async () => {
    await open({ contact: { ...CONTACT, turnstileSiteKey: 'refused' } });
    await expect.poll(() => box('contact').innerText()).toContain(words.formCheckFailed);
  });

  it('draws the compact widget where the form is narrower than the full one', async () => {
    await open({ contact: CONTACT });
    await expect.poll(widgets).toEqual(['contact']);
    expect(await tab.evaluate('window.widgets[0].options.size')).toBe('normal');
    await context.close();
    await open({ contact: CONTACT }, { width: 280 });
    await expect.poll(widgets).toEqual(['contact']);
    expect(await tab.evaluate('window.widgets[0].options.size')).toBe('compact');
  });

  it('waits for the visitor’s consent, says what it needs, and stops when it is taken back', async () => {
    await open({ contact: CONTACT, signup: SIGNUP }, { asks: true });
    expect(await tab.getByRole('region', { name: words.consentTitle }).isVisible()).toBe(true);
    for (const name of ['contact', 'signup']) expect(await box(name).innerText()).toContain(words.formCheckConsent);
    await send('contact');
    await settle();
    expect([asked, posts]).toEqual([[], []]);
    expect(await tab.evaluate(`document.activeElement === document.querySelector('#contact [data-so-check]')`)).toBe(true);
    await tab.getByRole('button', { name: words.consentReject }).click();
    await settle();
    expect(asked).toEqual([]);
    expect(await box('contact').innerText()).toContain(words.formCheckConsent);
    // The form's own button opens the choice, and accepting brings the visitor back to the form.
    await box('contact').getByRole('button', { name: words.consentSettings }).click();
    await tab.getByRole('button', { name: words.consentAccept }).click();
    await expect.poll(widgets).toEqual(['contact', 'signup']);
    expect(asked).toHaveLength(1);
    expect(await tab.evaluate(`document.activeElement === document.querySelector('#contact [data-so-check]')`)).toBe(true);
    await pass('contact', 'token-c1');
    // Woken with an old token and the choice withdrawn by then, the page asks Cloudflare for no other.
    await tab.evaluate(
      `(() => { window.slept = Date.now; Date.now = () => window.slept() + 300000; document.dispatchEvent(new Event('visibilitychange')); document.documentElement.removeAttribute('data-so-consent-choice'); })()`
    );
    await settle();
    expect(await resets('contact')).toBe(0);
    await tab.evaluate(`Date.now = window.slept; document.documentElement.setAttribute('data-so-consent-choice', 'accept');`);
    // Remembered on the next page, and withdrawn there: the page reloads without it and asks nothing of Cloudflare.
    await tab.reload({ waitUntil: 'load' });
    await expect.poll(widgets).toEqual(['contact', 'signup']);
    asked = [];
    await tab.locator('.so-consent-settings button').click();
    await Promise.all([tab.waitForEvent('load'), tab.getByRole('button', { name: words.consentReject }).click()]);
    await settle();
    expect([asked, posts]).toEqual([[], []]);
    expect(await box('contact').innerText()).toContain(words.formCheckConsent);
  });

  it('has nothing to do with a form sending elsewhere, or one without a key', async () => {
    const elsewhere = [
      { ...CONTACT, turnstileSiteKey: ' ' },
      { ...CONTACT, provider: 'netlify', formName: 'contact' },
      { ...CONTACT, endpoint: '/api/contact' },
      { ...CONTACT, endpoint: '' }
    ];
    for (const props of elsewhere) {
      await open({ contact: props });
      await settle();
      expect(await box('contact').count()).toBe(0);
      expect(asked).toEqual([]);
      await context.close();
    }
  });

  it('keeps a page without scripts from posting a message the service would reject, and says what it needs', async () => {
    const { files, contact } = site(false);
    mkdirSync(resolve('.tmp'), { recursive: true });
    const dir = mkdtempSync(join(resolve('.tmp'), 'turnstile-'));
    try {
      for (const name of ['components', 'runtime']) mkdirSync(join(dir, name));
      for (const name of ['util.js', 'visitor-text.js']) writeFileSync(join(dir, 'runtime', name), files.get(`${RUNTIME_DIR}/${name}`)!);
      writeFileSync(join(dir, 'app-state.js'), `export const page = { url: new URL('${SITE}/') };\n`);
      writeFileSync(join(dir, 'app-paths.js'), `export const resolve = (route) => route; ${ASSET_STUB}\n`);
      const pointed = writeServerRichRuntime(dir, files, join(dir, 'app-paths.js'));
      const code = compile(files.get(contact)!, { filename: 'ContactForm.svelte', generate: 'server', runes: true }).js.code;
      const file = join(dir, 'components', 'form.js');
      writeFileSync(
        file,
        pointed(code)
          .replace(/(["'])\$app\/state\1/g, JSON.stringify(join(dir, 'app-state.js')))
          .replace(/(["'])\$app\/paths\1/g, JSON.stringify(join(dir, 'app-paths.js')))
      );
      const Form = ((await import(/* @vite-ignore */ file)) as { default: Component<Record<string, unknown>> }).default;
      const { body } = render(Form, { props: CONTACT });
      context = await browser.newContext({ javaScriptEnabled: false });
      tab = await context.newPage();
      await context.route('**/*', (route) =>
        route.request().method() === 'POST'
          ? (errors.push('posted'), route.abort())
          : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html lang="en"><body>${body}</body></html>` })
      );
      await tab.goto(`${SITE}/`);
      expect(await tab.locator('[data-so-check]').innerText()).toBe(words.formCheck);
      expect(await tab.locator('button[type="submit"]').isDisabled()).toBe(true);
      await tab.getByLabel('Email').fill('ada@example.com');
      await tab.getByLabel('Email').press('Enter');
      await settle();
      // Without a key it is still the ordinary post it was.
      const off = render(Form, { props: { ...CONTACT, turnstileSiteKey: '' } }).body;
      expect(off).not.toContain('data-so-check');
      expect(off).not.toMatch(/type="submit"[^>]*disabled/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
