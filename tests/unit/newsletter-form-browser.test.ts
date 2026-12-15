/**
 * A newsletter provider's own embedded sign-up form on the published website (#5775), in a real headless Chromium:
 * NewsletterForm.svelte as the generator writes it, its runtime and words stood in for. The provider's form loads only
 * once the visitor presses Show and, on a site that asks for consent, only after their yes; a withdrawn yes takes the
 * form away and forgets the press. The provider's site is held, so the test sees each request the page makes to it.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { NEWSLETTER_FORM_FILE } from '@shared/form-contract';
import { CONSENT_PURPOSE_ATTRS } from '@shared/integrations';
import { builtInVisitorText } from '@shared/visitor-text';
import { newsletterFormSvelte } from '@generator/newsletter';
import { CONSENT_CHOICE_EVENT } from '@generator/turnstile';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'https://signup.test';
const PROVIDER = 'https://embeds.frame.example';
const DESTINATION = {
  provider: 'frame',
  label: 'Frame',
  mode: 'provider-form',
  form: { kind: 'embed', url: `${PROVIDER}/f/1` },
  confirmsDelivery: false
};
const words = builtInVisitorText('en') as Record<string, string>;

async function bundle(asks: boolean): Promise<string> {
  const modules: Record<string, string> = {
    '\0entry': `import { flushSync, mount, unmount } from 'svelte'; import Form from '\0host';
window.place = (props) => {
  const target = document.createElement('section');
  document.getElementById('form').append(target);
  const form = mount(Form, { target, props: { props } });
  flushSync();
  return () => { unmount(form); target.remove(); };
};
window.place(window.PROPS);`,
    '\0form': compile(newsletterFormSvelte(false), { filename: NEWSLETTER_FORM_FILE, generate: 'client', css: 'injected', runes: true }).js
      .code,
    // Passes the form its properties, which window.change replaces, as a page changes a placement it keeps.
    '\0host': compile(
      `<script>import Form from '\0form'; let { props } = $props(); let now = $derived(props); window.change = (next) => (now = next);</script><Form {...now} />`,
      { filename: 'Host.svelte', generate: 'client', runes: true }
    ).js.code,
    './newsletter.js': `export const NEWSLETTER_ASKS = ${asks};`,
    './visitor-text.js': `export const fill = (t, o) => t.replace(/\\{(\\w+)\\}/g, (_, k) => o[k] ?? '');
export const visitorText = () => () => (${JSON.stringify(words)});`
  };
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [{ name: 'newsletter-form', resolveId: (id) => (id in modules ? id : null), load: (id) => modules[id] ?? null }],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The form did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('a newsletter provider’s embedded form on the published website', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  let scripts: Record<'asks' | 'free', string>;
  /** What the page asked the provider's site for. */
  let asked: string[];
  let errors: string[];

  beforeAll(async () => {
    const [asks, free, launched] = await Promise.allSettled([bundle(true), bundle(false), chromium.launch({ headless: true })]);
    if (launched.status === 'fulfilled') browser = launched.value;
    for (const r of [asks, free, launched]) if (r.status === 'rejected') throw r.reason;
    scripts = { asks: (asks as PromiseFulfilledResult<string>).value, free: (free as PromiseFulfilledResult<string>).value };
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  async function open(props: Record<string, unknown>, asks = false, before?: (context: BrowserContext) => Promise<unknown>) {
    [asked, errors] = [[], []];
    context = await browser.newContext();
    context.setDefaultTimeout(5_000);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${PROVIDER}/**`, (route) => {
      asked.push(route.request().url());
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><form><input type="email"></form>' });
    });
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title></head><body><main id="form"></main><script>window.PROPS = ${JSON.stringify(props)};</script><script src="/form.js"></script></body></html>`;
    await context.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/form.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: scripts[asks ? 'asks' : 'free'] })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
    );
    await before?.(context);
    await tab.goto(`${SITE}/`);
  }

  const show = () => tab.getByRole('button', { name: /Show content/ });
  /**
   * The visitor's Analytics answer, as the consent script keeps it on <html> and announces it, beside a no to Marketing:
   * the form goes by Analytics alone.
   */
  const choose = (choice: 'accept' | 'reject' | null) =>
    tab.evaluate(`(() => {
      const root = document.documentElement;
      const choice = ${JSON.stringify(choice)};
      for (const [name, value] of [[${JSON.stringify(CONSENT_PURPOSE_ATTRS.analytics)}, choice], [${JSON.stringify(CONSENT_PURPOSE_ATTRS.marketing)}, choice && 'reject']])
        value ? root.setAttribute(name, value) : root.removeAttribute(name);
      document.dispatchEvent(new Event(${JSON.stringify(CONSENT_CHOICE_EVENT)}));
    })()`);
  const settle = () => tab.waitForTimeout(200);
  const frames = () => tab.locator('iframe').count();
  const shows = () => show().count();
  /** The frame's attributes, once it is on the page. */
  const framed = async () => {
    await tab.waitForSelector('iframe');
    return tab.evaluate<{ src: string; title: string; sandbox: string; focused: boolean }>(`(() => {
      const f = document.querySelector('iframe');
      return { src: f.getAttribute('src'), title: f.getAttribute('title'), sandbox: f.getAttribute('sandbox'), focused: document.activeElement === f };
    })()`);
  };
  const consentButton = () => tab.locator('[data-so-consent="open"]');

  it('loads the provider’s form only once the visitor presses Show, sandboxed, and moves to it', async () => {
    await open({ destination: DESTINATION, title: 'Our newsletter' });
    await expect.poll(shows).toBe(1);
    expect(await show().innerText()).toContain('Loads from embeds.frame.example');
    await settle();
    expect(await frames()).toBe(0);
    expect(asked).toEqual([]);
    await show().click();
    expect(await framed()).toEqual({
      src: `${PROVIDER}/f/1`,
      title: 'Our newsletter',
      sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox',
      focused: true
    });
    await expect.poll(() => asked).toEqual([`${PROVIDER}/f/1`]);
  });

  it('loads it at once where the form asks for no press', async () => {
    await open({ destination: DESTINATION, clickToLoad: false });
    expect((await framed()).src).toBe(`${PROVIDER}/f/1`);
    expect(await shows()).toBe(0);
  });

  it('waits for the visitor’s yes on a site that asks, and forgets the press when they withdraw it', async () => {
    await open({ destination: DESTINATION, clickToLoad: false }, true);
    // No yes yet: the reason, and the button that opens the privacy settings, but no Show and nothing loaded.
    await expect.poll(() => consentButton().count()).toBe(1);
    expect(await consentButton().innerText()).toBe('Privacy settings');
    expect(await tab.locator('.so-newsletter__note').innerText()).toContain('embeds.frame.example');
    await settle();
    expect([await frames(), await shows()]).toEqual([0, 0]);
    await choose('reject');
    await settle();
    expect(await frames()).toBe(0);
    expect(asked).toEqual([]);
    // A yes loads a form that asks for no press.
    await choose('accept');
    expect((await framed()).src).toBe(`${PROVIDER}/f/1`);
    // Withdrawn, the form goes, and the page asks again.
    await choose(null);
    await expect.poll(frames).toBe(0);
    expect(await consentButton().count()).toBe(1);
    expect(asked).toEqual([`${PROVIDER}/f/1`]);
  });

  it('asks for a press again after a withdrawn yes, never loading the form unasked', async () => {
    await open({ destination: DESTINATION }, true);
    await choose('accept');
    await expect.poll(shows).toBe(1);
    await show().click();
    await expect.poll(() => asked).toEqual([`${PROVIDER}/f/1`]);
    await choose('reject');
    await expect.poll(frames).toBe(0);
    await choose('accept');
    await expect.poll(shows).toBe(1);
    await settle();
    expect(await frames()).toBe(0);
    expect(asked).toEqual([`${PROVIDER}/f/1`]);
    // A second press loads it again.
    await show().click();
    await expect.poll(() => asked.length).toBe(2);
  });

  /**
   * MailerLite's embed (#5777), its script stood in for by one that does what MailerLite's does: it starts once a page
   * load (`__ml__initialized`), reads the queue, then asks for each container's form under the one account it was given,
   * whose answer fills the first empty container of that form.
   */
  describe('put in the page by MailerLite’s script', () => {
    const MAILERLITE = 'https://assets.mailerlite.com';
    const SCRIPT = `${MAILERLITE}/js/universal.js`;
    const made = (account: string, form: string) => ({
      provider: 'mailerlite',
      label: 'MailerLite',
      mode: 'provider-form',
      form: { kind: 'script', url: SCRIPT, data: { account, form } },
      confirmsDelivery: false
    });
    const UNIVERSAL = `(() => {
  if (window.__ml__initialized) return;
  let account, popups = true;
  const run = { account: (id) => (account = id), enablePopups: (on) => (popups = on) };
  for (const c of window.ml.q) { const [name, ...args] = Array.prototype.slice.call(c); run[name](...args); }
  const ask = (path) => { const s = document.createElement('script'); s.src = '${MAILERLITE}' + path; document.head.append(s); };
  window.ml = () => {};
  window.ml.fn = { renderEmbeddedForm({ code, owner }) {
    for (const el of document.querySelectorAll('.ml-embedded[data-form="' + code + '"]'))
      if (!el.childElementCount) { el.innerHTML = '<form data-of="' + owner + '/' + code + '"><input type="email"><button>Join</button></form>'; return; }
  } };
  for (const el of document.getElementsByClassName('ml-embedded')) ask('/test/' + account + '/' + el.dataset.form);
  if (popups) ask('/test/popups');
  window.__ml__initialized = true;
})();`;
    /** The forms each account has: asked for under another account, MailerLite has none to give. */
    const FORMS = ['111/aaa111', '111/bbb222', '222/ccc333'];

    async function openMailerLite(props: Record<string, unknown>, asks = false) {
      await open(props, asks, (context) =>
        context.route(`${MAILERLITE}/**`, (route) => {
          const path = new URL(route.request().url()).pathname;
          asked.push(path);
          const id = path.replace('/test/', '');
          const [owner, code] = id.split('/');
          const body =
            path === '/js/universal.js'
              ? UNIVERSAL
              : FORMS.includes(id)
                ? `ml.fn.renderEmbeddedForm(${JSON.stringify({ owner, code })})`
                : '';
          return route.fulfill({ contentType: 'text/javascript', body });
        })
      );
    }
    const shown = () => tab.evaluate<string[]>(`[...document.querySelectorAll('.ml-embedded form')].map((el) => el.dataset.of)`);
    const place = (props: Record<string, unknown>) => tab.evaluate(`void (window.last = window.place(${JSON.stringify(props)}))`);

    it('loads only once the visitor presses Show, names and moves to the form, and reports no sign-up', async () => {
      await openMailerLite({ destination: made('111', 'aaa111'), title: 'Our newsletter' });
      await expect.poll(shows).toBe(1);
      expect(await show().innerText()).toContain('Loads from assets.mailerlite.com');
      await settle();
      expect(asked).toEqual([]);
      await show().click();
      await expect.poll(shown).toEqual(['111/aaa111']);
      expect(await tab.getByRole('region', { name: 'Our newsletter' }).count()).toBe(1);
      expect(await tab.evaluate(`document.activeElement.getAttribute('aria-label')`)).toBe('Our newsletter');
      // Its form alone, and no pop-ups of the account's.
      expect(asked).toEqual(['/js/universal.js', '/test/111/aaa111']);
      await tab.evaluate(`document.addEventListener('siteorigin:form-submitted', () => (window.reported = true));
document.querySelector('.ml-embedded form').addEventListener('submit', (e) => e.preventDefault());`);
      await tab.getByRole('button', { name: 'Join' }).click();
      await settle();
      expect(await tab.evaluate('window.reported')).toBeUndefined();
    });

    it('waits for the visitor’s yes on a site that asks, and goes when they withdraw it', async () => {
      await openMailerLite({ destination: made('111', 'aaa111'), clickToLoad: false }, true);
      await expect.poll(() => consentButton().count()).toBe(1);
      await settle();
      expect(asked).toEqual([]);
      await choose('accept');
      await expect.poll(shown).toEqual(['111/aaa111']);
      await choose('reject');
      await expect.poll(shown).toEqual([]);
      expect(await consentButton().count()).toBe(1);
    });

    it('asks for a press again when the form becomes another one, whose script has the same address', async () => {
      await openMailerLite({ destination: made('111', 'aaa111') });
      await show().click();
      await expect.poll(shown).toEqual(['111/aaa111']);
      await tab.evaluate(`void window.change(${JSON.stringify({ destination: made('111', 'bbb222') })})`);
      await expect.poll(shows).toBe(1);
      expect(await shown()).toEqual([]);
      await show().click();
      await expect.poll(shown).toEqual(['111/bbb222']);
    });

    it('asks MailerLite for nothing more when the yes goes while its script is on its way', async () => {
      await openMailerLite({ destination: made('111', 'aaa111'), clickToLoad: false }, true);
      let release = () => {};
      const held = new Promise<void>((done) => (release = done));
      await context.route(SCRIPT, async (route) => {
        await held;
        await route.fallback();
      });
      const requested = tab.waitForRequest(SCRIPT);
      await choose('accept');
      await requested;
      await choose(null);
      release();
      await settle();
      expect(asked).toEqual(['/js/universal.js']);
      // A later yes loads the form.
      await choose('accept');
      await expect.poll(shown).toEqual(['111/aaa111']);
    });

    it('gives the Show button back when the script is blocked, to try again', async () => {
      await openMailerLite({ destination: made('111', 'aaa111'), clickToLoad: false });
      await expect.poll(shown).toEqual(['111/aaa111']);
      await context.route(SCRIPT, (route) => route.abort(), { times: 1 });
      await place({ destination: made('111', 'bbb222'), clickToLoad: false });
      await expect.poll(shows).toBe(1);
      await show().click();
      await expect.poll(shown).toEqual(['111/aaa111', '111/bbb222']);
    });

    it('shows every form of a page, two accounts’ and the same one twice, though the script starts once', async () => {
      await openMailerLite({ destination: made('111', 'aaa111'), clickToLoad: false });
      for (const [account, form] of [
        ['222', 'ccc333'],
        ['111', 'bbb222'],
        ['111', 'aaa111']
      ])
        await place({ destination: made(account, form), clickToLoad: false });
      await expect.poll(shown).toEqual(['111/aaa111', '222/ccc333', '111/bbb222', '111/aaa111']);
    });

    it('shows a form on a page opened later without a reload, and one after a form that never came', async () => {
      await openMailerLite({ destination: null });
      await place({ destination: made('111', 'aaa111'), clickToLoad: false });
      await expect.poll(shown).toEqual(['111/aaa111']);
      await tab.evaluate('window.last()');
      await place({ destination: made('111', 'aaa111'), clickToLoad: false });
      await expect.poll(shown).toEqual(['111/aaa111']);
      await tab.evaluate('window.last()');
      // A form MailerLite has no answer for, left before its wait is over, holds up nothing.
      await place({ destination: made('111', 'gone'), clickToLoad: false });
      await settle();
      await tab.evaluate('window.last()');
      await place({ destination: made('222', 'ccc333'), clickToLoad: false });
      await expect.poll(shown).toEqual(['222/ccc333']);
    });
  });
});
