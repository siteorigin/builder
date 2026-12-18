/**
 * Contact forms in the editor's preview (issue #193): the real preview bridge, the submission hold the instrumented
 * layout installs, and the contact form exactly as an export ships it, in a frame of a real headless browser, driven
 * the way the editor drives them. Every request the frame makes to the form service, and every POST to the site
 * itself, is captured and counted here, so nothing ever reaches a real service.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page, type Request } from 'playwright';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { AFTER_NAVIGATE_STUB, ASSET_STUB, clientRichRuntime } from './form-runtime';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site.test';
const SERVICE = 'https://forms.test';
const ENDPOINT = `${SERVICE}/f/abc123`;
const SESSION = 'so-test';
const FIELDS = [
  { id: 'f1', label: 'Name', name: 'name', type: 'text', required: true, placeholder: '' },
  { id: 'f2', label: 'Email', name: 'email', type: 'email', required: true, placeholder: '' },
  { id: 'f3', label: 'Message', name: 'message', type: 'textarea', required: true, placeholder: '' }
];
const SENT = 'Thank you. Your message has been sent.';
const FAILED = 'Sorry, your message could not be sent. Please try again or contact us directly.';
const SENDING = 'Sending your message…';

/** A site with a contact form on its home page: its clean export and its instrumented preview. */
function site() {
  const s = createStarterState('business', 'Test Studio', false);
  const def = s.components[installComponent(s, 'contact.form')];
  const home = s.pages[s.site.homePageId];
  const node = makeInstance(def, { provider: 'endpoint', endpoint: ENDPOINT });
  home.nodes[node.id] = node;
  home.rootIds.push(node.id);
  return { files: generateProject(s), dev: generateProject(s, { instrument: true }), formFile: defFile(def) };
}

/**
 * The exported contact form, compiled for the browser with Svelte's runtime and the export's runtime modules it
 * imports; `window.mountForm(props)` places one.
 */
async function bundleForm(source: string, files: Map<string, string>): Promise<string> {
  const modules: Record<string, string> = {
    '\0entry': `import { flushSync, mount } from 'svelte'; import Form from '\0form';
window.mountForm = (props) => {
	mount(Form, { target: document.getElementById('app').appendChild(document.createElement('div')), props });
	flushSync();
};`,
    '\0form': compile(source, { filename: 'ContactForm.svelte', generate: 'client', css: 'injected', runes: true }).js.code,
    '../runtime/visitor-text.js': files.get(`${RUNTIME_DIR}/visitor-text.js`)!,
    '../runtime/util.js': files.get(`${RUNTIME_DIR}/util.js`)!,
    ...clientRichRuntime(files),
    // The page the router is on, which a hidden field sends when it has no value of its own.
    '$app/state': 'export const page = { get url() { return new URL(location.href); } };',
    '$app/paths': `export const resolve = (route) => route; ${ASSET_STUB}`,
    '$app/navigation': AFTER_NAVIGATE_STUB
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

/** The submission hold exactly as the instrumented layout installs it, before the page's own code runs. */
function holdFrom(layout: string): string {
  const hold =
    /\tconst standalone = [^\n]*\n\tif \(typeof window !== 'undefined' && !standalone && !window\.__siteoriginLiveViewer && !window\.__siteoriginBridge[\s\S]*?\n\t\}/.exec(
      layout
    )?.[0];
  if (!hold) throw new Error('The instrumented layout holds no submissions');
  return hold;
}

/**
 * The site's page in the editor's frame: the layout's hold, the form, then the bridge, in the order the preview
 * loads them (the bridge is imported once the page has mounted). `/held/` is the same page before its bridge loads.
 */
const framePage = (
  hold: string,
  withBridge: boolean
) => `<!doctype html><html><head><meta charset="utf-8"><script>${hold}</script></head><body><main id="app"></main>
<script src="/form.js"></script>${withBridge ? '<script type="module" src="/bridge.js"></script>' : ''}</body></html>`;

/** The editor: it frames the page under the session's name and keeps every bridge message it receives. */
const hostPage = (path: string) => `<!doctype html><html><head><meta charset="utf-8"></head><body>
<iframe name="${SESSION}" src="${path}" style="width:900px;height:900px;border:0"></iframe>
<script>
	window.received = [];
	window.addEventListener('message', (e) => window.received.push(e.data));
	window.toFrame = (type, payload) => document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: '${SESSION}', type, payload }, '*');
</script></body></html>`;

interface PreviewForm {
  id: string;
  label: string;
  place: string;
  service: string;
  destination: string;
  live: boolean;
}

describe('the instrumented layout', () => {
  it('holds submissions until the bridge runs, and only in the preview', () => {
    const { files, dev } = site();
    const hold = holdFrom(dev.get('src/routes/+layout.svelte')!);
    expect(hold).toContain("document.addEventListener('submit', window.__siteoriginHold, true)");
    expect(hold).toContain('!window.__siteoriginLiveViewer');
    for (const [path, content] of files) expect(content.includes('__siteorigin'), path).toBe(false);
  });
});

describe.skipIf(!browserInstalled)('contact forms in the preview (issue #193)', () => {
  let browser: Browser;
  let script: string;
  let hold: string;

  beforeAll(async () => {
    const { files, dev, formFile } = site();
    hold = holdFrom(dev.get('src/routes/+layout.svelte')!);
    // The preview's own Turnstile check, which loads nothing from Cloudflare.
    const check = `${RUNTIME_DIR}/Turnstile.svelte`;
    const previewed = new Map(files).set(check, dev.get(check)!);
    const [bundled, launched] = await Promise.allSettled([
      bundleForm(files.get(formFile)!, previewed),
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

  /** A fresh editor with a contact form placed. The service answers every request it gets with `service.status`. */
  async function withPreview(
    body: (t: Awaited<ReturnType<typeof open>>) => Promise<void>,
    props: Record<string, unknown> = {},
    path = '/contact/'
  ) {
    const context = await browser.newContext();
    try {
      await body(await open(await context.newPage(), props, path));
    } finally {
      await context.close();
    }
  }

  async function open(page: Page, props: Record<string, unknown>, path: string) {
    /** Every request that reached the service. */
    const service = { requests: [] as Array<{ method: string; url: string; body: string }>, status: 200 };
    const capture = (r: Request) => service.requests.push({ method: r.method(), url: r.url(), body: r.postData() ?? '' });
    await page.route(`${SERVICE}/**`, async (route) => {
      capture(route.request());
      await route.fulfill({
        status: service.status,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ ok: service.status < 400 })
      });
    });
    await page.route(`${SITE}/**`, (route) => {
      const request = route.request();
      // A POST to the site itself (Netlify Forms post to their own page) is a send too. The site's own API endpoints
      // answer as the service does.
      if (request.method() !== 'GET') {
        capture(request);
        return new URL(request.url()).pathname.startsWith('/api/')
          ? route.fulfill({ status: service.status, contentType: 'application/json', body: JSON.stringify({ ok: service.status < 400 }) })
          : route.fulfill({ status: 404, body: '' });
      }
      const at = new URL(request.url()).pathname;
      if (at === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (at === '/form.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      if (at === '/contact/' || at === '/held/')
        return route.fulfill({ contentType: 'text/html', body: framePage(hold, at === '/contact/') });
      return route.fulfill({ contentType: 'text/html', body: hostPage(path) });
    });
    // The host's load waits for its frame's.
    await page.goto(`${SITE}/`);
    const frame = page.frame({ name: SESSION });
    if (!frame) throw new Error('The editor has no preview frame');
    const mount = (p: Record<string, unknown>) =>
      frame.evaluate(
        `window.mountForm(${JSON.stringify({ heading: 'Send us a message', provider: 'endpoint', endpoint: ENDPOINT, fields: FIELDS, ...p })})`
      );
    await mount(props);
    const received = () => page.evaluate<Array<{ type: string; payload: Record<string, unknown> }>>('window.received');
    /** Payloads of one type the bridge has sent the editor, in order. */
    const sent = async (type: string) => (await received()).filter((m) => m.type === type).map((m) => m.payload);
    if (path === '/contact/') await expect.poll(async () => (await sent('ready')).length).toBe(1);
    const contact = frame.locator('form.so-form__form').first();
    const field = (label: string) => contact.getByLabel(label);
    const form = {
      page,
      frame,
      service,
      field,
      sent,
      mount,
      toFrame: (type: string, payload: Record<string, unknown> = {}) =>
        page.evaluate(`window.toFrame(${JSON.stringify(type)}, ${JSON.stringify(payload)})`),
      button: contact.locator('.so-form__actions button'),
      status: () => frame.locator('.so-form__status[role="status"]').first().innerText(),
      alert: () => frame.locator('.so-form__status[role="alert"]').first().innerText(),
      values: () => Promise.all(['Name', 'Email', 'Message'].map((l) => field(l).inputValue())),
      fill: async (email = 'ada@example.com') => {
        await field('Name').fill('Ada');
        await field('Email').fill(email);
        await field('Message').fill('A rehearsal enquiry');
      },
      /** Whether the browser's own checks would let the form be submitted. */
      valid: () => frame.evaluate<boolean>(`document.querySelector('form.so-form__form').checkValidity()`),
      /** The forms the bridge last listed for the editor. */
      forms: async () => ((await sent('forms')).at(-1)?.forms ?? []) as PreviewForm[],
      /** The id of the nth listed form, once the bridge has listed `count` of them. */
      formId: async (n = 0, count = 1) => {
        await expect.poll(async () => (await form.forms()).length).toBe(count);
        return (await form.forms())[n].id;
      },
      /** What the bridge has told the editor about sends, without form ids. */
      results: async () => (await sent('formResult')).map(({ id: _id, ...rest }) => rest),
      /** Which listed form each report was about. */
      resultIds: async () => (await sent('formResult')).map((r) => r.id),
      setMode: async (mode: 'edit' | 'preview') => {
        await form.toFrame('mode', { mode });
        // Commands arrive in order: once this one is answered, the mode has changed.
        const before = (await sent('measured')).length;
        await form.toFrame('measure', { requestId: 'mode', descs: [] });
        await expect.poll(async () => (await sent('measured')).length).toBeGreaterThan(before);
      },
      preview: () => form.setMode('preview'),
      /** Adds a form of the page's own code that posts with `send` (JavaScript run in the page, given the form as `form`). */
      addCustomForm: (id: string, action: string, send: string, fields = '<input name="q" value="Hello">') =>
        frame.evaluate(`(() => {
          document.getElementById('app').insertAdjacentHTML('beforeend', '<form id="${id}" method="post" action="${action}">${fields}</form>');
          const form = document.getElementById('${id}');
          form.addEventListener('submit', async (e) => {
            e.preventDefault();
            window.customResults ??= {};
            try {
              window.customResults['${id}'] = await (async () => { ${send} })();
            } catch (error) {
              window.customResults['${id}'] = String(error.name);
            }
          });
        })()`),
      submitCustom: (id: string) => frame.evaluate(`document.getElementById('${id}').requestSubmit()`),
      customResult: (id: string) => frame.evaluate(`window.customResults?.['${id}']`)
    };
    return form;
  }

  it('sends nothing in Edit, however the form is submitted', async () => {
    await withPreview(
      async ({ frame, fill, field, service, status, values, results, valid, addCustomForm, submitCustom, customResult }) => {
        await fill();
        // The answers would pass the browser's checks: only Edit stops them.
        expect(await valid()).toBe(true);
        await field('Email').press('Enter');
        await frame.evaluate(`document.querySelector('form').requestSubmit()`);
        // A form of the page's own code too.
        await addCustomForm(
          'own',
          `${SERVICE}/f/own`,
          `return (await fetch('${SERVICE}/f/own', { method: 'POST', body: new FormData(form) })).status;`
        );
        await submitCustom('own');
        await frame.waitForTimeout(400);
        expect(await customResult('own')).toBeUndefined();
        expect(service.requests).toHaveLength(0);
        expect(await status()).toBe('');
        expect(await values()).toEqual(['Ada', 'ada@example.com', 'A rehearsal enquiry']);
        expect(await results()).toEqual([]);
      }
    );
  }, 30_000);

  it('lists each form with where it sends when published, and where it is', async () => {
    await withPreview(async ({ frame, forms }) => {
      await frame.evaluate(
        `document.body.insertAdjacentHTML('beforeend', '<footer data-so-ctx="shell:footer"><form method="post" action="${SERVICE}/f/news?list=monthly#top" aria-label="Newsletter"></form></footer>')`
      );
      await expect.poll(forms).toEqual([
        { id: expect.any(String), label: 'Send us a message', place: 'page', service: 'endpoint', destination: ENDPOINT, live: true },
        {
          id: expect.any(String),
          label: 'Newsletter',
          place: 'footer',
          service: 'endpoint',
          destination: `${SERVICE}/f/news?list=monthly`,
          live: true
        }
      ]);
    });
  }, 30_000);

  it('still lists a form one of whose fields is named like a form method', async () => {
    await withPreview(
      async ({ forms }) => {
        await expect.poll(async () => (await forms()).map((f) => f.label)).toEqual(['Send us a message']);
      },
      { fields: [...FIELDS, { id: 'f4', label: 'Closest branch', name: 'closest', type: 'text', required: false, placeholder: '' }] }
    );
  }, 30_000);

  it('practises a send in Preview: the form shows sending, then its sent message, and nothing is sent', async () => {
    await withPreview(async ({ fill, field, service, status, values, button, results, preview }) => {
      await preview();
      // The browser's own checks still run: a form with a required answer missing, or not valid, is never submitted.
      await field('Name').fill('Ada');
      await field('Email').press('Enter');
      await field('Email').fill('not an email');
      await field('Email').press('Enter');
      await field('Email').fill('ada@example.com');
      await field('Email').press('Enter');
      expect(await status()).toBe('');
      expect(await results()).toEqual([]);

      await fill();
      await field('Email').press('Enter');
      await expect.poll(status).toBe(SENDING);
      expect(await button.innerText()).toBe('Sending…');
      await expect.poll(results).toEqual([{ kind: 'practice', result: 'sending' }]);
      await expect.poll(status, { timeout: 5000 }).toBe(SENT);
      expect(await values()).toEqual(['', '', '']);
      await expect.poll(results).toEqual([
        { kind: 'practice', result: 'sending' },
        { kind: 'practice', result: 'success' }
      ]);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('practises a failed send when the author asks for one, keeping the answers', async () => {
    await withPreview(async ({ fill, field, service, status, alert, values, results, toFrame, preview }) => {
      await preview();
      await toFrame('formPractice', { result: 'error' });
      await fill();
      await field('Email').press('Enter');
      await expect.poll(status).toBe(SENDING);
      await expect.poll(alert, { timeout: 5000 }).toBe(FAILED);
      expect(await values()).toEqual(['Ada', 'ada@example.com', 'A rehearsal enquiry']);
      await expect.poll(results).toEqual([
        { kind: 'practice', result: 'sending' },
        { kind: 'practice', result: 'error' }
      ]);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('sends no real message from a component previewed on its own in Component Studio (#2206)', async () => {
    await withPreview(async ({ fill, field, service, results, toFrame, formId, preview, frame }) => {
      await preview();
      await fill();
      const id = await formId();
      await frame.evaluate(`window.__siteoriginPreview = { key: 'abcdefabcdefabcdef', mounted: true }`);
      await toFrame('formLiveTest', { id, target: ENDPOINT, requestId: 'live-1' });
      await expect.poll(results).toEqual([{ requestId: 'live-1', kind: 'live', result: 'unavailable' }]);
      expect(service.requests).toHaveLength(0);
      // The visitor's answers stay: nothing was submitted.
      expect(await field('Name').inputValue()).toBe('Ada');
    });
  }, 30_000);

  it('sends exactly one real message for a confirmed live test, and practises again after it', async () => {
    await withPreview(async ({ fill, field, service, status, values, results, toFrame, formId, preview }) => {
      await preview();
      await fill();
      service.status = 202;
      await toFrame('formLiveTest', { id: await formId(), target: ENDPOINT, requestId: 'live-1' });
      await expect.poll(() => service.requests.length).toBe(1);
      expect(service.requests[0]).toMatchObject({ method: 'POST', url: ENDPOINT });
      expect(service.requests[0].body).toContain('A rehearsal enquiry');
      await expect.poll(status).toBe(SENT);
      await expect.poll(results).toEqual([
        { requestId: 'live-1', kind: 'live', result: 'sending', destination: ENDPOINT },
        { requestId: 'live-1', kind: 'live', result: 'sent', status: 202, destination: ENDPOINT }
      ]);
      expect(await field('Name').inputValue()).toBe('');

      // The next ordinary send is a practice again.
      await fill();
      await field('Email').press('Enter');
      await expect.poll(results, { timeout: 5000 }).toHaveLength(4);
      expect((await results()).slice(2)).toEqual([
        { kind: 'practice', result: 'sending' },
        { kind: 'practice', result: 'success' }
      ]);
      expect(await values()).toEqual(['', '', '']);
      expect(service.requests).toHaveLength(1);
    });
  }, 30_000);

  it('practises a send of a form with Cloudflare Turnstile’s check, and offers no live test of it (#2625)', async () => {
    await withPreview(
      async ({ fill, field, service, status, results, forms, preview, frame }) => {
        await preview();
        await expect
          .poll(forms)
          .toEqual([
            { id: expect.any(String), label: 'Send us a message', place: 'page', service: 'endpoint', destination: ENDPOINT, live: false }
          ]);
        expect(await frame.locator('[data-so-check]').innerText()).toContain('shows here on the published site');
        await fill();
        await field('Email').press('Enter');
        await expect.poll(results, { timeout: 5000 }).toEqual([
          { kind: 'practice', result: 'sending' },
          { kind: 'practice', result: 'success' }
        ]);
        await expect.poll(status).toBe(SENT);
        // A viewer of a live session has no practice sends, so theirs stops at the check instead of going out with a
        // stand-in for a token.
        await frame.evaluate('window.__siteoriginLiveViewer = true');
        await fill();
        await field('Email').press('Enter');
        await frame.waitForTimeout(400);
        expect(await results()).toHaveLength(2);
        expect(await frame.evaluate(`document.activeElement.hasAttribute('data-so-check')`)).toBe(true);
        // Nothing went to the form service or to Cloudflare.
        expect(service.requests).toHaveLength(0);
        expect(await frame.evaluate(`[...document.scripts].some((s) => s.src.includes('cloudflare'))`)).toBe(false);
      },
      { turnstileSiteKey: '0x4AAAAAAADnPIDROrmt1Wwj' }
    );
  }, 30_000);

  it('practises a send to one of the site’s own API endpoints, and sends one confirmed live test to it (#1879)', async () => {
    const own = `${SITE}/api/contact`;
    await withPreview(
      async ({ fill, field, service, status, results, toFrame, formId, forms, preview }) => {
        await preview();
        await expect
          .poll(forms)
          .toEqual([
            { id: expect.any(String), label: 'Send us a message', place: 'page', service: 'endpoint', destination: own, live: true }
          ]);
        await fill();
        await field('Email').press('Enter');
        await expect.poll(results, { timeout: 5000 }).toEqual([
          { kind: 'practice', result: 'sending' },
          { kind: 'practice', result: 'success' }
        ]);
        expect(service.requests).toHaveLength(0);
        await fill();
        service.status = 202;
        await toFrame('formLiveTest', { id: await formId(), target: own, requestId: 'live-1' });
        await expect.poll(() => service.requests.length).toBe(1);
        expect(service.requests[0]).toMatchObject({ method: 'POST', url: own });
        expect(service.requests[0].body).toContain('A rehearsal enquiry');
        await expect.poll(status).toBe(SENT);
        expect((await results()).slice(2)).toEqual([
          { requestId: 'live-1', kind: 'live', result: 'sending', destination: own },
          { requestId: 'live-1', kind: 'live', result: 'sent', status: 202, destination: own }
        ]);
      },
      { endpoint: '/api/contact' }
    );
  }, 30_000);

  it('lets a form of the page’s own code reach the site’s own API endpoint, while a third-party service still practises (#2828)', async () => {
    await withPreview(async ({ frame, service, results, preview, addCustomForm, submitCustom, customResult }) => {
      await preview();
      service.status = 400;
      const reply = `const r = await REQUEST; return r.status + ' ' + (await r.text());`;
      const json = `JSON.stringify({ email: new FormData(form).get('q'), topic: 'SiteOrigin Studio demo' })`;
      // By fetch, from a form that posts to the endpoint and from one with no method or action, as a code component's is.
      await addCustomForm(
        'own',
        '/api/interest',
        reply.replace(
          'REQUEST',
          `fetch('/api/interest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${json} })`
        )
      );
      await submitCustom('own');
      await expect.poll(() => customResult('own'), { timeout: 5000 }).toBe('400 {"ok":false}');
      await frame.evaluate(`document.getElementById('own').remove()`);
      // A theme form elsewhere on the page that sends to the same endpoint (#1879) claims none of another form's sends.
      await frame.evaluate(
        `document.getElementById('app').insertAdjacentHTML('beforeend', '<form method="post" action="/api/interest" aria-label="Theme" data-project-endpoint></form><form id="plain"><input name="q" value="ada@example.com"></form>')`
      );
      service.status = 201;
      await frame.evaluate(`(() => {
        const form = document.getElementById('plain');
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const r = await fetch('/api/interest', { method: 'POST', body: ${json} });
          window.customResults = { ...window.customResults, plain: r.status + ' ' + (await r.text()) };
        });
        form.requestSubmit();
      })()`);
      await expect.poll(() => customResult('plain'), { timeout: 5000 }).toBe('201 {"ok":true}');
      service.status = 400;
      // By XMLHttpRequest.
      await addCustomForm(
        'xhr',
        '/api/interest',
        `return await new Promise((done) => { const x = new XMLHttpRequest(); x.open('POST', '/api/interest'); x.onloadend = () => done(x.status + ' ' + x.responseText); x.send(${json}); });`
      );
      await submitCustom('xhr');
      await expect.poll(() => customResult('xhr'), { timeout: 5000 }).toBe('400 {"ok":false}');
      expect(service.requests.map((r) => [r.method, r.url])).toEqual([
        ['POST', `${SITE}/api/interest`],
        ['POST', `${SITE}/api/interest`],
        ['POST', `${SITE}/api/interest`]
      ]);
      expect(service.requests[1].body).toContain('ada@example.com');
      // A form sending the same answers to a third-party service is practised: nothing leaves the page.
      // A third-party address under /api/ too: only the site's own origin is its server.
      await addCustomForm(
        'third',
        `${SERVICE}/api/interest`,
        `const r = await fetch('${SERVICE}/api/interest', { method: 'POST', body: new FormData(form) }); return r.status + ' ' + (await r.text());`
      );
      await submitCustom('third');
      await expect.poll(() => customResult('third'), { timeout: 5000 }).toBe('200 {"ok":true}');
      expect(service.requests).toHaveLength(3);
      expect(await results()).toEqual([
        { kind: 'practice', result: 'sending' },
        { kind: 'practice', result: 'success' }
      ]);
    });
  }, 30_000);

  it('still practises a theme form’s send to the site’s own API made with no submission just before it, and drops a form’s beacon there (#2828)', async () => {
    await withPreview(async ({ frame, service, preview, addCustomForm, submitCustom, customResult }) => {
      await preview();
      await frame.evaluate(
        `document.getElementById('app').insertAdjacentHTML('beforeend', '<form method="post" action="/api/contact" aria-label="Theme" data-project-endpoint></form>')`
      );
      // A theme form's code that waited past the submission still sends no real message.
      expect(
        await frame.evaluate(
          `fetch('/api/contact', { method: 'POST', body: 'name=Ada' }).then(async (r) => r.status + ' ' + (await r.text()))`
        )
      ).toBe('200 {"ok":true}');
      await addCustomForm('beacon', '/api/interest', `return navigator.sendBeacon('/api/interest', new FormData(form));`);
      await submitCustom('beacon');
      await expect.poll(() => customResult('beacon'), { timeout: 5000 }).toBe(true);
      await new Promise((r) => setTimeout(r, 500));
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('lets a component previewed on its own in Component Studio reach the site’s own API endpoint, while a theme form there still practises (#3039)', async () => {
    await withPreview(async ({ frame, service, results, preview, toFrame, addCustomForm, submitCustom, customResult }) => {
      await preview();
      await frame.evaluate(`window.__siteoriginPreview = { key: 'abcdefabcdefabcdef', mounted: true }`);
      // The editor's canvas says so with each mode.
      await toFrame('mode', { mode: 'preview', canvas: true });
      // A theme form that says it sends to the site's own endpoint still practises there, with no submission just
      // before its send and as it is submitted.
      await addCustomForm(
        'theme',
        '/api/contact',
        `const r = await fetch('/api/contact', { method: 'POST', body: new FormData(form) }); return r.status + ' ' + (await r.text());`,
        '<input name="q" value="ada@example.com">'
      );
      await frame.evaluate(`document.getElementById('theme').setAttribute('data-project-endpoint', '')`);
      expect(
        await frame.evaluate(
          `fetch('/api/contact', { method: 'POST', body: 'name=Ada' }).then(async (r) => r.status + ' ' + (await r.text()))`
        )
      ).toBe('200 {"ok":true}');
      await submitCustom('theme');
      await expect.poll(() => customResult('theme'), { timeout: 5000 }).toBe('200 {"ok":true}');
      expect(service.requests).toHaveLength(0);
      await frame.evaluate(`document.getElementById('theme').remove()`);
      await new Promise((r) => setTimeout(r, 50));
      service.status = 201;
      // A code component's form, with no method or action, posting the visitor's answers to its own endpoint.
      await frame.evaluate(`(() => {
        document.getElementById('app').insertAdjacentHTML('beforeend', '<form id="studio"><input name="q" value="ada@example.com"></form>');
        const form = document.getElementById('studio');
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const r = await fetch('/api/inquiries', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: new FormData(form).get('q') }) });
          window.customResults = { ...window.customResults, studio: r.status + ' ' + (await r.text()) };
        });
        form.requestSubmit();
      })()`);
      await expect.poll(() => customResult('studio'), { timeout: 5000 }).toBe('201 {"ok":true}');
      expect(service.requests.map((r) => [r.method, r.url])).toEqual([['POST', `${SITE}/api/inquiries`]]);
      expect(service.requests[0].body).toContain('ada@example.com');
      // By XMLHttpRequest too.
      service.status = 400;
      await addCustomForm(
        'xhr',
        '/api/inquiries',
        `return await new Promise((done) => { const x = new XMLHttpRequest(); x.open('POST', '/api/inquiries'); x.onloadend = () => done(x.status + ' ' + x.responseText); x.send(new FormData(form).get('q')); });`,
        '<input name="q" value="ada@example.com">'
      );
      await submitCustom('xhr');
      await expect.poll(() => customResult('xhr'), { timeout: 5000 }).toBe('400 {"ok":false}');
      expect(service.requests).toHaveLength(2);
      // Only the theme form's practices were reported.
      expect(await results()).toEqual([
        { kind: 'practice', result: 'sending' },
        { kind: 'practice', result: 'success' },
        { kind: 'practice', result: 'sending' },
        { kind: 'practice', result: 'success' }
      ]);
    });
  }, 30_000);

  it('still practises a component’s send to the site’s own API in a frame the editor only shows or measures it in (#3039)', async () => {
    await withPreview(async ({ page, frame, service, preview, toFrame }) => {
      /** Submits a component's form, with no method or action, whose code posts the answers to its own endpoint. */
      const send = (f: typeof frame) =>
        f.evaluate(`new Promise((done) => {
          document.body.insertAdjacentHTML('beforeend', '<form id="studio"><input name="q" value="ada@example.com"></form>');
          const form = document.getElementById('studio');
          form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const r = await fetch('/api/inquiries', { method: 'POST', body: new FormData(form).get('q') });
            form.remove();
            done(r.status + ' ' + (await r.text()));
          });
          form.requestSubmit();
        })`);
      // Shown in a frame of the editor's own (Insert, the Inspector): in Preview, but not told it is the canvas. Each
      // mode says it afresh.
      await toFrame('mode', { mode: 'preview', canvas: true });
      await preview();
      await frame.evaluate(`window.__siteoriginPreview = { key: 'abcdefabcdefabcdef', mounted: true }`);
      expect(await send(frame)).toBe('200 {"ok":true}');
      // Measured in a frame of its own.
      const name = 'so-measure-studio';
      await page.evaluate(`new Promise((done) => {
        const frame = document.createElement('iframe');
        frame.name = '${name}';
        frame.src = '/contact/';
        frame.onload = () => done();
        document.body.appendChild(frame);
      })`);
      const measured = page.frame({ name })!;
      await measured.evaluate(`window.__siteoriginPreview = { key: 'abcdefabcdefabcdef', mounted: true }`);
      await page.evaluate(
        `document.querySelector('iframe[name="${name}"]').contentWindow.postMessage({ protocolVersion: 1, sessionId: '${name}', type: 'mode', payload: { mode: 'preview' } }, '*')`
      );
      await expect.poll(() => measured.evaluate(`document.documentElement.hasAttribute('data-so-editing')`)).toBe(false);
      expect(await send(measured)).toBe('200 {"ok":true}');
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('offers no live test of a form of the page’s own code that posts to the site itself, an API endpoint included', async () => {
    await withPreview(async ({ frame, forms }) => {
      await frame.evaluate(
        `document.getElementById('app').insertAdjacentHTML('beforeend', '<form method="post" action="/contact/" aria-label="Own page" data-project-endpoint></form><form method="post" action="/api/contact" aria-label="Own code"></form>')`
      );
      await expect
        .poll(async () => (await forms()).find((f) => f.label === 'Own page'))
        .toMatchObject({ service: 'endpoint', destination: `${SITE}/contact/`, live: false });
      expect((await forms()).find((f) => f.label === 'Own code')).toMatchObject({
        service: 'endpoint',
        destination: `${SITE}/api/contact`,
        live: false
      });
    });
  }, 30_000);

  it('reports what a live test got back when the service refuses it', async () => {
    await withPreview(async ({ fill, service, alert, results, toFrame, formId, preview }) => {
      await preview();
      await fill();
      service.status = 422;
      await toFrame('formLiveTest', { id: await formId(), target: ENDPOINT, requestId: 'live-1' });
      await expect.poll(alert).toBe(FAILED);
      await expect
        .poll(async () => (await results()).at(-1))
        .toEqual({ requestId: 'live-1', kind: 'live', result: 'refused', status: 422, destination: ENDPOINT });
      expect(service.requests).toHaveLength(1);
    });
  }, 30_000);

  it('never lets a live test confirmed during a practice send deliver a later, ordinary send (review)', async () => {
    await withPreview(async ({ fill, field, service, status, alert, results, toFrame, formId, preview }) => {
      await preview();
      await toFrame('formPractice', { result: 'error' });
      await fill();
      await field('Email').press('Enter');
      await expect.poll(status).toBe(SENDING);
      // The form is still sending its practice, so it does not send for the live test.
      await toFrame('formLiveTest', { id: await formId(), target: ENDPOINT, requestId: 'live-1' });
      await expect.poll(alert, { timeout: 5000 }).toBe(FAILED);
      await field('Message').fill('A different enquiry');
      await field('Email').press('Enter');
      await expect
        .poll(async () => (await results()).filter((r) => r.kind === 'live'))
        .toEqual([{ requestId: 'live-1', kind: 'live', result: 'not-sent' }]);
      await expect.poll(async () => (await results()).at(-1), { timeout: 5000 }).toEqual({ kind: 'practice', result: 'error' });
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('sends nothing for a live test the form cannot pass, or one confirmed for settings that have changed', async () => {
    await withPreview(async ({ frame, fill, field, service, results, toFrame, forms, formId, preview }) => {
      // Not in Preview.
      await fill();
      await toFrame('formLiveTest', { id: await formId(), target: ENDPOINT, requestId: 'edit' });
      await expect.poll(results).toEqual([{ requestId: 'edit', kind: 'live', result: 'unavailable' }]);

      await preview();
      await field('Email').fill('not an email');
      await toFrame('formLiveTest', { id: await formId(), target: ENDPOINT, requestId: 'invalid' });
      await expect.poll(results).toHaveLength(2);
      // Refused, whether the browser or the form's own check stops it (what the bridge calls it: see the Release gap below).
      expect((await results())[1]).toEqual({ requestId: 'invalid', kind: 'live', result: expect.stringMatching(/^(?:invalid|not-sent)$/) });
      await field('Email').fill('ada@example.com');

      // The author was shown another address than the one the form sends to.
      await toFrame('formLiveTest', { id: await formId(), target: `${SERVICE}/f/other`, requestId: 'elsewhere' });
      await expect.poll(results).toHaveLength(3);
      expect((await results())[2]).toEqual({ requestId: 'elsewhere', kind: 'live', result: 'unavailable' });

      // The author confirmed the test for one destination; the form now sends somewhere else.
      const confirmed = await formId();
      await frame.evaluate(`document.querySelector('form').setAttribute('action', '${SERVICE}/f/other')`);
      await expect.poll(async () => (await forms())[0].id).not.toBe(confirmed);
      await toFrame('formLiveTest', { id: confirmed, target: ENDPOINT, requestId: 'stale' });
      await expect.poll(results).toHaveLength(4);
      expect((await results())[3]).toEqual({ requestId: 'stale', kind: 'live', result: 'unavailable' });

      // Or its service's key changed, where it posts staying the same.
      const keyed = (await forms())[0].id;
      await frame.evaluate(
        `document.querySelector('form').insertAdjacentHTML('afterbegin', '<input type="hidden" name="access_key" value="another-inbox">')`
      );
      await expect.poll(async () => (await forms())[0].id).not.toBe(keyed);
      await toFrame('formLiveTest', { id: keyed, target: `${SERVICE}/f/other`, requestId: 'rekeyed' });
      await expect.poll(results).toHaveLength(5);
      expect((await results())[4]).toEqual({ requestId: 'rekeyed', kind: 'live', result: 'unavailable' });
      await frame.waitForTimeout(200);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  // Release gap: the release's form sets novalidate and checks its answers in its own submit handler, so the browser submits a live test with bad answers and liveTestForm (src/runtime/bridge/forms.js) reports it as a send that did not happen ('not-sent') rather than one the form cannot pass ('invalid'). Nothing is sent.
  it.fails(
    'tells the editor a live test the form cannot pass is invalid',
    async () => {
      await withPreview(async ({ fill, service, results, toFrame, formId, preview }) => {
        await preview();
        await fill('not an email');
        await toFrame('formLiveTest', { id: await formId(), target: ENDPOINT, requestId: 'invalid' });
        await expect.poll(results).toHaveLength(1);
        expect(service.requests).toHaveLength(0);
        expect((await results())[0]).toEqual({ requestId: 'invalid', kind: 'live', result: 'invalid' });
      });
    },
    30_000
  );

  it('rings the form a real test sends from, says what it holds by counts and names only, and sends nothing from it once hidden (#6852)', async () => {
    await withPreview(async ({ frame, field, service, results, sent, toFrame, formId, preview }) => {
      await preview();
      const id = await formId();
      const marked = async () => (await sent('formMarked')).at(-1);
      await toFrame('formMark', { id, show: true });
      await expect
        .poll(marked)
        .toEqual({ id, shown: true, inView: expect.any(Boolean), fields: 3, answered: 0, missing: ['Name', 'Email', 'Message'] });
      // The ring is the editor's own: a host of its own, hidden from assistive technology, taking no pointer.
      const host = `(() => { const h = document.getElementById('so-form-mark-test'); return h && [h.getAttribute('aria-hidden'), h.style.pointerEvents]; })()`;
      expect(await frame.evaluate(host)).toEqual(['true', 'none']);
      // What the form holds is said by counts and the required fields still empty, never by the answers.
      await field('Name').fill('Ada Lovelace');
      await expect.poll(marked).toMatchObject({ answered: 1, missing: ['Email', 'Message'] });
      await field('Email').fill('ada@example.com');
      await field('Message').fill('A rehearsal enquiry');
      await expect.poll(marked).toMatchObject({ answered: 3, missing: [] });
      expect(JSON.stringify(await sent('formMarked'))).not.toMatch(/Ada|rehearsal/);

      // Hidden on the page while it keeps its place in the layout (an inactive tab's panel): no longer shown, and a real
      // test confirmed for it sends nothing, since the author could not see the answers it would send.
      await frame.evaluate(`document.querySelector('form.so-form__form').style.visibility = 'hidden'`);
      await expect.poll(marked).toMatchObject({ shown: false });
      await toFrame('formLiveTest', { id, target: ENDPOINT, requestId: 'hidden' });
      await expect.poll(results).toEqual([{ requestId: 'hidden', kind: 'live', result: 'unavailable' }]);
      await frame.waitForTimeout(200);
      expect(service.requests).toHaveLength(0);

      // Taken off the page when the editor is done with it.
      await toFrame('formMark', { id: '' });
      await expect.poll(() => frame.evaluate(host)).toBeNull();
    });
  }, 30_000);

  it('tests the form the author confirmed when two forms send to the same service (review)', async () => {
    await withPreview(async ({ frame, service, results, resultIds, toFrame, formId, mount, preview }) => {
      await mount({ heading: 'Book a visit' });
      const second = frame.locator('form.so-form__form').nth(1);
      await preview();
      await second.getByLabel('Name').fill('Grace');
      await second.getByLabel('Email').fill('grace@example.com');
      await second.getByLabel('Message').fill('A visit next week');
      const id = await formId(1, 2);
      await toFrame('formLiveTest', { id, target: ENDPOINT, requestId: 'live-1' });
      await expect.poll(() => service.requests.length).toBe(1);
      expect(service.requests[0].body).toContain('A visit next week');
      await expect.poll(async () => (await results()).at(-1)).toMatchObject({ kind: 'live', result: 'sent' });
      expect(new Set(await resultIds())).toEqual(new Set([id]));
    });
  }, 30_000);

  it('practises a Netlify form, which posts to its own page, and offers no live test', async () => {
    await withPreview(
      async ({ fill, field, service, status, forms, preview }) => {
        await expect
          .poll(forms)
          .toEqual([
            { id: expect.any(String), label: 'Send us a message', place: 'page', service: 'netlify', destination: '', live: false }
          ]);
        await preview();
        await fill();
        await field('Email').press('Enter');
        await expect.poll(status, { timeout: 5000 }).toBe(SENT);
        expect(service.requests).toHaveLength(0);
      },
      { provider: 'netlify', formName: 'contact' }
    );
  }, 30_000);

  it('practises a Netlify form with a page after sending, whose answers are only a file and ticked boxes (issue #1914)', async () => {
    // The action names the page Netlify shows after a send without JavaScript; the form still posts to its own page,
    // and nothing in what it sends is text the practice could recognise it by.
    const fields = [
      { id: 'f1', label: 'Floor plan', name: 'plan', type: 'file', required: true, placeholder: '' },
      {
        id: 'f2',
        label: 'Rooms',
        name: 'rooms',
        type: 'checkboxes',
        required: true,
        placeholder: '',
        options: [{ id: 'r1', label: 'Kitchen', value: 'Kitchen' }]
      }
    ];
    await withPreview(
      async ({ frame, field, service, results, preview, button }) => {
        expect(await frame.locator('form.so-form__form').getAttribute('action')).toBe('/thanks/');
        await preview();
        await field('Floor plan').setInputFiles({ name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-') });
        await frame.getByRole('checkbox', { name: 'Kitchen' }).check();
        await button.click();
        await expect.poll(async () => (await results()).map((r) => r.result), { timeout: 5000 }).toEqual(['sending', 'success']);
        // Then the preview goes where a visitor would.
        await expect.poll(() => new URL(frame.url()).pathname, { timeout: 5000 }).toBe('/thanks/');
        expect(service.requests).toHaveLength(0);
      },
      { provider: 'netlify', formName: 'brief', fields, redirect: { href: '/thanks/' } }
    );
  }, 30_000);

  it('lets the page’s own write to a Netlify form’s page after sending through, when no form was sent (issue #1914)', async () => {
    await withPreview(
      async ({ frame, service, preview }) => {
        await preview();
        expect(await frame.evaluate<number>(`fetch('/thanks/', { method: 'POST', body: 'unrelated' }).then((r) => r.status)`)).toBe(404);
        expect(service.requests.map((r) => new URL(r.url).pathname)).toEqual(['/thanks/']);
      },
      { provider: 'netlify', formName: 'contact', redirect: { href: '/thanks/' } }
    );
  }, 30_000);

  it('practises a Netlify form of the page’s own code that sends only a file to its action (issue #1914)', async () => {
    await withPreview(async ({ frame, service, preview, addCustomForm, submitCustom, customResult }) => {
      await preview();
      await addCustomForm(
        'upload',
        `${SITE}/uploads/`,
        `return (await fetch('${SITE}/uploads/', { method: 'POST', body: new FormData(form) })).status;`,
        '<input type="file" name="plan">'
      );
      await frame.evaluate(
        `(() => { const form = document.getElementById('upload'); form.setAttribute('data-netlify', 'true'); form.setAttribute('name', 'upload'); })()`
      );
      await frame
        .locator('#upload input[type="file"]')
        .setInputFiles({ name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-') });
      await submitCustom('upload');
      await expect.poll(() => customResult('upload'), { timeout: 5000 }).toBe(200);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('practises a form whose own code waits, then sends somewhere other than its action', async () => {
    await withPreview(async ({ service, preview, addCustomForm, submitCustom, customResult }) => {
      await preview();
      await addCustomForm(
        'custom',
        `${SERVICE}/f/custom`,
        `await new Promise((r) => setTimeout(r, 300)); return (await fetch('${SERVICE}/relay', { method: 'POST', body: new FormData(form) })).status;`
      );
      await submitCustom('custom');
      await expect.poll(() => customResult('custom'), { timeout: 5000 }).toBe(200);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('practises a form whose only answers are a date and a time, sent somewhere other than its action (issue #1337)', async () => {
    await withPreview(async ({ service, preview, addCustomForm, submitCustom, customResult }) => {
      await preview();
      await addCustomForm(
        'dated',
        `${SERVICE}/f/dated`,
        `return (await fetch('${SERVICE}/relay', { method: 'POST', body: new FormData(form) })).status;`,
        '<input type="date" name="day" value="2026-03-14"><input type="time" name="at" value="09:30">'
      );
      await submitCustom('dated');
      await expect.poll(() => customResult('dated'), { timeout: 5000 }).toBe(200);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('practises a form that sends with XMLHttpRequest, and lets a confirmed live test of it through', async () => {
    const xhr = (result: string) =>
      `return await new Promise((resolve) => { const x = new XMLHttpRequest(); x.open('POST', '${SERVICE}/f/xhr'); x.onload = () => resolve('${result}:' + x.status); x.onerror = () => resolve('${result}:error'); x.send(new FormData(form)); });`;
    await withPreview(async ({ service, results, preview, toFrame, addCustomForm, submitCustom, customResult, forms }) => {
      await preview();
      await addCustomForm('ok', `${SERVICE}/f/xhr`, xhr('ok'));
      await submitCustom('ok');
      await expect.poll(() => customResult('ok'), { timeout: 5000 }).toBe('ok:200');
      await toFrame('formPractice', { result: 'error' });
      await submitCustom('ok');
      await expect.poll(() => customResult('ok'), { timeout: 5000 }).toBe('ok:error');
      expect(service.requests).toHaveLength(0);
      await expect.poll(async () => (await results()).map((r) => r.result)).toEqual(['sending', 'success', 'sending', 'error']);

      await expect.poll(async () => (await forms()).length).toBe(2);
      const id = (await forms()).find((f) => f.destination === `${SERVICE}/f/xhr`)!.id;
      await toFrame('formLiveTest', { id, target: `${SERVICE}/f/xhr`, requestId: 'live-xhr' });
      await expect.poll(() => customResult('ok'), { timeout: 5000 }).toBe('ok:200');
      expect(service.requests).toMatchObject([{ method: 'POST', url: `${SERVICE}/f/xhr` }]);
      await expect.poll(async () => (await results()).at(-1)).toMatchObject({ kind: 'live', result: 'sent', status: 200 });
    });
  }, 30_000);

  it('lets only a send made within the confirmed submission be live: a form that waits first practises', async () => {
    await withPreview(async ({ service, results, preview, toFrame, addCustomForm, customResult, forms }) => {
      await preview();
      await addCustomForm(
        'slow',
        `${SERVICE}/f/slow`,
        `await new Promise((r) => setTimeout(r, 300)); return (await fetch('${SERVICE}/f/slow', { method: 'POST', body: new FormData(form) })).status;`
      );
      await expect.poll(async () => (await forms()).length).toBe(2);
      const id = (await forms()).find((f) => f.destination === `${SERVICE}/f/slow`)!.id;
      await toFrame('formLiveTest', { id, target: `${SERVICE}/f/slow`, requestId: 'live-1' });
      await expect.poll(results).toEqual([{ requestId: 'live-1', kind: 'live', result: 'not-sent' }]);
      await expect.poll(() => customResult('slow'), { timeout: 5000 }).toBe(200);
      await expect
        .poll(async () => (await results()).slice(1))
        .toEqual([
          { kind: 'practice', result: 'sending' },
          { kind: 'practice', result: 'success' }
        ]);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('practises a send that comes after the visitor has moved to another page, and says nothing of one left behind', async () => {
    await withPreview(async ({ frame, fill, field, service, results, preview, setMode, addCustomForm, submitCustom, customResult }) => {
      await preview();
      // A form that waits, then sends to an address of its own; the visitor moves on, and the form leaves the page.
      await addCustomForm(
        'relay',
        `${SERVICE}/f/relay`,
        `await new Promise((r) => setTimeout(r, 400)); return (await fetch('${SERVICE}/relay', { method: 'POST', body: new FormData(form) })).status;`
      );
      await submitCustom('relay');
      await frame.evaluate(
        `(() => { window.dispatchEvent(new Event('siteorigin:navigated')); document.getElementById('relay').remove(); })()`
      );
      await expect.poll(() => customResult('relay'), { timeout: 5000 }).toBe(200);
      expect(service.requests).toHaveLength(0);
      const before = (await results()).length;

      // A practice send still waiting when the author leaves Preview tells the editor nothing more.
      await fill();
      await field('Email').press('Enter');
      await expect.poll(async () => (await results()).length).toBe(before + 1);
      await setMode('edit');
      await frame.waitForTimeout(1200);
      expect((await results()).slice(before)).toEqual([{ kind: 'practice', result: 'sending' }]);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('practises a form without method="post" whose own code posts', async () => {
    await withPreview(async ({ frame, service, preview, customResult }) => {
      await preview();
      await frame.evaluate(`(() => {
        document.getElementById('app').insertAdjacentHTML('beforeend', '<form id="plain"><input name="q" value="Hello"></form>');
        const form = document.getElementById('plain');
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          window.customResults = { plain: (await fetch('${SERVICE}/subscribe', { method: 'POST', body: new FormData(form) })).status };
        });
        form.requestSubmit();
      })()`);
      await expect.poll(() => customResult('plain'), { timeout: 5000 }).toBe(200);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('lets the storefront’s search ask the store for real, and practises any other search form (#3219)', async () => {
    await withPreview(async ({ frame, service, preview, customResult }) => {
      await preview();
      await frame.evaluate(`(() => {
        document.getElementById('app').insertAdjacentHTML('beforeend', '<form id="find" method="get" role="search" data-so-store-search action="/search/"><input name="q" value="candle"></form>');
        const form = document.getElementById('find');
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          window.customResults = { find: (await fetch('${SERVICE}/api/2026-10/graphql.json', { method: 'POST', body: JSON.stringify({ variables: { query: 'candle' } }) })).status };
        });
        form.requestSubmit();
      })()`);
      await expect.poll(() => customResult('find'), { timeout: 5000 }).toBe(200);
      expect(service.requests).toHaveLength(1);
      // A search of someone else's making can send what was typed to a service: practised, as before.
      await frame.evaluate(`(() => {
        const form = document.getElementById('find');
        form.removeAttribute('data-so-store-search');
        window.customResults = {};
        form.requestSubmit();
      })()`);
      await expect.poll(() => customResult('find'), { timeout: 5000 }).toBe(200);
      expect(service.requests).toHaveLength(1);
    });
  }, 30_000);

  it('never answers a practice XMLHttpRequest the page gave up, and lets the page hear its abort', async () => {
    await withPreview(async ({ frame, service, preview, addCustomForm, submitCustom, customResult }) => {
      await preview();
      await addCustomForm(
        'gaveup',
        `${SERVICE}/f/xhr`,
        `return await new Promise((resolve) => { const x = new XMLHttpRequest(); window.xhrLoads = 0; x.open('POST', '${SERVICE}/f/xhr'); x.onload = () => window.xhrLoads++; x.onabort = () => resolve('aborted'); x.send(new FormData(form)); setTimeout(() => x.abort(), 100); });`
      );
      await submitCustom('gaveup');
      await expect.poll(() => customResult('gaveup')).toBe('aborted');
      await frame.waitForTimeout(1300);
      expect(await frame.evaluate('window.xhrLoads')).toBe(0);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('never lets a second submission inside a confirmed one use the confirmation (review)', async () => {
    await withPreview(async ({ frame, service, results, preview, toFrame, forms, customResult }) => {
      await preview();
      // Submitting A submits B, whose code posts B's answers to A's address.
      await frame.evaluate(`(() => {
        document.getElementById('app').insertAdjacentHTML('beforeend', '<form id="a" method="post" action="${SERVICE}/f/a"><input name="q" value="Confirmed answers"></form><form id="b" method="post" action="${SERVICE}/f/b"><input name="q" value="Other answers"></form>');
        window.customResults = {};
        document.getElementById('b').addEventListener('submit', (e) => {
          e.preventDefault();
          fetch('${SERVICE}/f/a', { method: 'POST', body: new FormData(e.target) }).then((r) => (window.customResults.b = r.status));
        });
        document.getElementById('a').addEventListener('submit', (e) => {
          e.preventDefault();
          document.getElementById('b').requestSubmit();
          fetch('${SERVICE}/f/a', { method: 'POST', body: new FormData(e.target) }).then((r) => (window.customResults.a = r.status));
        });
      })()`);
      await expect.poll(async () => (await forms()).length).toBe(3);
      const id = (await forms()).find((f) => f.destination === `${SERVICE}/f/a`)!.id;
      await toFrame('formLiveTest', { id, target: `${SERVICE}/f/a`, requestId: 'live-1' });
      await expect.poll(() => customResult('b'), { timeout: 5000 }).toBe(200);
      await expect.poll(() => customResult('a'), { timeout: 5000 }).toBe(200);
      await expect
        .poll(async () => (await results()).filter((r) => r.kind === 'live'))
        .toEqual([{ requestId: 'live-1', kind: 'live', result: 'not-sent' }]);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('never sends an XMLHttpRequest live to an address it failed to open (review)', async () => {
    await withPreview(async ({ service, results, preview, toFrame, forms, addCustomForm, customResult }) => {
      await preview();
      // Opened to one address; opening it again to the confirmed one throws, and the code sends anyway.
      await addCustomForm(
        'reopen',
        `${SERVICE}/f/b`,
        `const x = new XMLHttpRequest(); x.open('POST', '${SERVICE}/f/a'); x.timeout = 5; try { x.open('POST', '${SERVICE}/f/b', false); } catch {} return await new Promise((resolve) => { x.onload = () => resolve(x.status); x.onerror = () => resolve('error'); x.send(new FormData(form)); });`
      );
      await expect.poll(async () => (await forms()).length).toBe(2);
      const id = (await forms()).find((f) => f.destination === `${SERVICE}/f/b`)!.id;
      await toFrame('formLiveTest', { id, target: `${SERVICE}/f/b`, requestId: 'live-1' });
      await expect.poll(() => customResult('reopen'), { timeout: 5000 }).toBe(200);
      await expect
        .poll(async () => (await results()).filter((r) => r.kind === 'live'))
        .toEqual([{ requestId: 'live-1', kind: 'live', result: 'not-sent' }]);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('practises an XMLHttpRequest sent as it opens, and a request whose body comes from a Request (review)', async () => {
    await withPreview(async ({ service, preview, addCustomForm, submitCustom, customResult }) => {
      await preview();
      await addCustomForm(
        'onopen',
        `${SERVICE}/f/open`,
        `return await new Promise((resolve) => { const x = new XMLHttpRequest(); const body = new FormData(form); x.onreadystatechange = () => { if (x.readyState === 1 && !x.sent) { x.sent = true; x.send(body); } }; x.onload = () => resolve(x.status); x.onerror = () => resolve('error'); x.open('POST', '${SERVICE}/relay'); });`
      );
      await submitCustom('onopen');
      await expect.poll(() => customResult('onopen'), { timeout: 5000 }).toBe(200);
      await addCustomForm(
        'request',
        `${SERVICE}/f/request`,
        `return (await fetch(new Request('${SERVICE}/relay', { method: 'POST', body: new FormData(form) }), { body: null })).status;`
      );
      await submitCustom('request');
      await expect.poll(() => customResult('request'), { timeout: 5000 }).toBe(200);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('practises a request that carries the answers in its query, and leaves writes that carry none alone (review)', async () => {
    await withPreview(async ({ frame, service, preview, addCustomForm, submitCustom, customResult }) => {
      await preview();
      await addCustomForm(
        'subscribe',
        `${SERVICE}/f/news`,
        `return (await fetch('${SERVICE}/subscribe?email=' + encodeURIComponent(new FormData(form).get('q')))).status;`
      );
      await frame.evaluate(`document.querySelector('#subscribe input').value = 'ada@example.com'`);
      await submitCustom('subscribe');
      await expect.poll(() => customResult('subscribe'), { timeout: 5000 }).toBe(200);
      expect(service.requests).toHaveLength(0);
      // Soon after, a write of the page's own that carries nothing the visitor typed goes out as usual, and so does a read.
      expect(
        await frame.evaluate(
          `fetch('${SERVICE}/api/preferences', { method: 'POST', body: JSON.stringify({ theme: 'dark' }) }).then((r) => r.status)`
        )
      ).toBe(200);
      expect(await frame.evaluate(`fetch('${SERVICE}/api/news').then((r) => r.status)`)).toBe(200);
      // An answer counts only as a whole value: one of "form" does not claim ?format=json.
      await frame.evaluate(`document.querySelector('#subscribe input').value = 'form'`);
      await submitCustom('subscribe');
      await expect.poll(() => customResult('subscribe'), { timeout: 5000 }).toBe(200);
      expect(await frame.evaluate(`fetch('${SERVICE}/api/news?format=json').then((r) => r.status)`)).toBe(200);
      expect(service.requests.map((r) => [r.method, r.url])).toEqual([
        ['POST', `${SERVICE}/api/preferences`],
        ['GET', `${SERVICE}/api/news`],
        ['GET', `${SERVICE}/api/news?format=json`]
      ]);
    });
  }, 30_000);

  it('gives up a practice send its page cancels', async () => {
    await withPreview(async ({ service, results, preview, addCustomForm, submitCustom, customResult }) => {
      await preview();
      await addCustomForm(
        'cancel',
        `${SERVICE}/f/cancel`,
        `const c = new AbortController(); setTimeout(() => c.abort(), 100); return (await fetch('${SERVICE}/f/cancel', { method: 'POST', body: new FormData(form), signal: c.signal })).status;`
      );
      await submitCustom('cancel');
      await expect.poll(() => customResult('cancel'), { timeout: 5000 }).toBe('AbortError');
      await new Promise((r) => setTimeout(r, 1000));
      expect(await results()).toEqual([{ kind: 'practice', result: 'sending' }]);
      expect(service.requests).toHaveLength(0);
    });
  }, 30_000);

  it('leaves a request no form made alone', async () => {
    await withPreview(async ({ frame, service, results, preview }) => {
      await preview();
      expect(await frame.evaluate(`fetch('${SERVICE}/api/search', { method: 'POST', body: 'q=rooms' }).then((r) => r.status)`)).toBe(200);
      expect(service.requests).toMatchObject([{ method: 'POST', url: `${SERVICE}/api/search` }]);
      expect(await results()).toEqual([]);
    });
  }, 30_000);

  it('holds every submission while the page is loading, before the bridge runs', async () => {
    await withPreview(
      async ({ frame, fill, field, service, status, addCustomForm, submitCustom, customResult }) => {
        await fill();
        await field('Email').press('Enter');
        await frame.evaluate(`document.querySelector('form').requestSubmit()`);
        // A form of the page's own code is held too.
        await addCustomForm(
          'own',
          `${SERVICE}/f/own`,
          `return (await fetch('${SERVICE}/f/own', { method: 'POST', body: new FormData(form) })).status;`
        );
        await submitCustom('own');
        await frame.waitForTimeout(600);
        expect(await status()).toBe('');
        expect(await customResult('own')).toBeUndefined();
        expect(service.requests).toHaveLength(0);
      },
      {},
      '/held/'
    );
  }, 30_000);
});
