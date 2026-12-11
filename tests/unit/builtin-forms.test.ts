/**
 * The site's built-in form handler (#5503): the contract a theme's form takes part in it with, the endpoint a site with
 * a server is generated with, what that endpoint does with a message, and what publishing says of a form that sends
 * with it. The theme's forms adopt the contract in builder-themes, so the form here is Foundation's with its snippets.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { compile } from 'svelte/compiler';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import {
  BUILTIN_FORM_ROUTE,
  BUILTIN_FORM_RUNTIME_FILE,
  BUILTIN_FORM_WORDS,
  BUILTIN_ID_SOURCE,
  BUILTIN_IMPORT,
  BUILTIN_SERVICE_SOURCE,
  BUILTIN_SITE_KEY_SOURCE,
  FORM_PROVIDERS,
  FORM_SERVICES,
  PROJECT_SERVICE_SOURCE,
  builtinFormId,
  formConnectionProblem,
  formFieldKey,
  formServiceSetup,
  formUnsendable,
  readsFormServices,
  sendsToBuiltIn,
  sendsToProjectEndpoints,
  turnstileOn,
  type FormField
} from '@shared/form-contract';
import { pickedDeployTarget } from '@shared/deploy-target';
import { installComponent, makeInstance } from '@engine/install';
import { generateProject, RUNTIME_DIR } from '@generator/index';
import {
  BUILTIN_FORM_ENDPOINT_FILE,
  builtinFormEnvNames,
  builtinFormSpec,
  builtinForms,
  placesBuiltinForms
} from '@generator/builtin-forms';
import { formServiceHostWarning, hostFormNotes, sendsNowhereOn } from '@pipeline/website-forms';
import { pickedModeText } from '../../src/renderer/src/panels/PublishPanel';

const SITE_KEY_BEFORE = `	const siteKey = $derived(connected && /^https:\\/\\//i.test(action ?? '') ? String(turnstileSiteKey ?? '').trim() : '');`;

/** A theme form as builder-themes will write it: Foundation's, taking part in the built-in handler's contract. */
function withBuiltin(def: ComponentDefinition): ComponentDefinition {
  const source = def
    .source!.replace(PROJECT_SERVICE_SOURCE, BUILTIN_SERVICE_SOURCE)
    .replace(SITE_KEY_BEFORE, BUILTIN_SITE_KEY_SOURCE)
    .replace(
      `\timport SoTurnstile from '../runtime/Turnstile.svelte';`,
      `\timport SoTurnstile from '../runtime/Turnstile.svelte';\n\t${BUILTIN_IMPORT}`
    )
    .replace('\tasync function submit(event) {', `${BUILTIN_ID_SOURCE}\n\n\tasync function submit(event) {`);
  const provider = def.properties.provider;
  if (provider.type !== 'enum') throw new Error('no provider');
  return {
    ...def,
    source,
    properties: {
      ...def.properties,
      provider: { ...provider, options: [...provider.options, { value: 'builtin', label: 'Built-in (the site’s own server)' }] }
    }
  };
}

const foundation = (id: string) => getTheme('foundation').components.find((c) => c.componentId === id)!;
const contactForm = withBuiltin(foundation('contact.form'));
const signupForm = withBuiltin(foundation('block.signup'));
const NODE = { deployTarget: 'node' as const };
const STATIC = {};

/** A starter site with the built-in contact form placed on its home page, with `props`. */
function siteWith(props: Record<string, unknown>, deployTarget?: 'node' | 'static'): ProjectState {
  const s = createStarterState('business', 'Test Studio', false);
  const id = installComponent(s, 'contact.form');
  s.components[id] = { ...withBuiltin(s.components[id]), id };
  const node = makeInstance(s.components[id], props);
  const home = s.pages[s.site.homePageId];
  home.nodes[node.id] = node;
  home.rootIds.push(node.id);
  if (deployTarget) s.site.deployTarget = deployTarget;
  return s;
}

const FIELDS = [
  { label: 'Name', type: 'text', required: true },
  { label: 'Email', type: 'email', required: true },
  { label: 'Message', type: 'textarea', required: false }
];

describe('the built-in form handler’s contract', () => {
  it('is a form service of its own, with words for its setting', () => {
    expect(FORM_PROVIDERS.map(([v]) => v)).toContain('builtin');
    expect(FORM_SERVICES.builtin.prop).toBe('formName');
    // Where its messages go is the host's to say: each variable is named.
    for (const name of [
      'SITEORIGIN_FORM_EMAIL_TO',
      'SITEORIGIN_FORM_EMAIL_FROM',
      'SITEORIGIN_FORM_RESEND_API_KEY',
      'SITEORIGIN_FORM_WEBHOOK_URL'
    ])
      expect(FORM_SERVICES.builtin.setup).toContain(name);
    expect(FORM_SERVICES.builtin.setup).not.toMatch(/[·•]/);
  });

  it('is told apart by the code that takes part in it', () => {
    for (const def of [contactForm, signupForm]) {
      expect(sendsToBuiltIn(def)).toBe(true);
      expect(readsFormServices(def)).toBe(true);
      // Its endpoint setting still takes the site's own endpoints.
      expect(sendsToProjectEndpoints(def)).toBe(true);
    }
    // Foundation's form as it is now takes no part in it, nor does one that offers the service without the code.
    expect(sendsToBuiltIn(foundation('contact.form'))).toBe(false);
    const offersOnly = { ...foundation('contact.form'), properties: contactForm.properties };
    expect(sendsToBuiltIn(offersOnly)).toBe(false);
    for (const part of [BUILTIN_IMPORT, BUILTIN_SITE_KEY_SOURCE, BUILTIN_ID_SOURCE])
      expect(sendsToBuiltIn({ ...contactForm, source: contactForm.source!.replace(part, '') })).toBe(false);
  });

  it('compiles as part of the form', () => {
    for (const def of [contactForm, signupForm])
      expect(() => compile(def.source!, { filename: 'Form.svelte', generate: 'server', runes: true })).not.toThrow();
  });

  it('connects a form only on a site with a server', () => {
    const props = { provider: 'builtin', fields: FIELDS };
    expect(formConnectionProblem(contactForm, props, NODE)).toBeUndefined();
    expect(formConnectionProblem(contactForm, props, STATIC)).toBe(FORM_SERVICES.builtin.missing);
    expect(formUnsendable(contactForm, props, NODE)).toBeUndefined();
    expect(formUnsendable(contactForm, props, STATIC)).toBe('it is not connected to a form service yet');
    // A form whose code takes no part in it can't send with it, wherever it runs.
    expect(formConnectionProblem(foundation('contact.form'), props, NODE)).toBe(BUILTIN_FORM_WORDS.unsupported);
  });

  it('says a form that asks for a file can’t send with it', () => {
    const props = { provider: 'builtin', fields: [...FIELDS, { label: 'CV', type: 'file' }] };
    expect(formConnectionProblem(contactForm, props, NODE)).toBe(BUILTIN_FORM_WORDS.files);
    expect(formUnsendable(contactForm, props, NODE)).toBe('it asks for a file, which the built-in form handler doesn’t take');
  });

  it('shows the form’s name in the inspector, and Turnstile’s secret going to the host', () => {
    const setup = formServiceSetup(contactForm, { provider: 'builtin', fields: FIELDS }, NODE)!;
    expect(setup.prop).toBe('formName');
    expect(setup.hidden).toEqual(expect.arrayContaining(['endpoint', 'accessKey']));
    expect(setup.hidden).not.toContain('formName');
    expect(setup.hidden).not.toContain('turnstileSiteKey');
    expect(setup.problem).toBeUndefined();
    expect(setup.turnstile?.setup).toContain('SITEORIGIN_TURNSTILE_SECRET_KEY');
    expect(setup.files).toBeUndefined();
    expect(turnstileOn(contactForm, { provider: 'builtin', turnstileSiteKey: '0x4AAAAAAA' })).toBe(true);
    expect(turnstileOn(contactForm, { provider: 'builtin' })).toBe(false);
  });

  it('works out a form’s ID exactly as the form’s own code does', () => {
    const own = runInNewContext(`${BUILTIN_ID_SOURCE}\nbuiltinFormId;`) as (...args: unknown[]) => string;
    const cases: Array<{ name: unknown; fields: FormField[]; checked: boolean }> = [
      { name: 'contact', fields: FIELDS, checked: false },
      { name: ' contact ', fields: FIELDS, checked: true },
      { name: '', fields: [], checked: false },
      { name: 'Anfrage', fields: [{ label: 'E-Mail-Adresse', type: 'email', required: true }, { label: 'お名前' }], checked: false },
      {
        name: 'x',
        fields: [
          { label: 'Kept', type: 'hidden', required: true },
          { name: 'rooms', type: 'checkboxes', required: true }
        ],
        checked: true
      }
    ];
    for (const { name, fields, checked } of cases) {
      const names = fields.map((f, i) => formFieldKey(f, i));
      expect(builtinFormId(name, fields, names, checked)).toBe(own(name, fields, names, checked));
    }
    // Whatever the handler checks makes another ID: a required field, a label, the name, Turnstile.
    const names = FIELDS.map((f, i) => formFieldKey(f, i));
    const id = builtinFormId('contact', FIELDS, names, false);
    expect(builtinFormId('contact', FIELDS, names, true)).not.toBe(id);
    expect(builtinFormId('enquiry', FIELDS, names, false)).not.toBe(id);
    expect(builtinFormId('contact', [{ ...FIELDS[0], required: false }, ...FIELDS.slice(1)], names, false)).not.toBe(id);
    expect(builtinFormId('contact', [{ ...FIELDS[0], label: 'Your name' }, ...FIELDS.slice(1)], names, false)).not.toBe(id);
  });
});

describe('the endpoint a site is generated with', () => {
  it('serves a site with a server whose form sends with it', () => {
    const s = siteWith({ provider: 'builtin', formName: 'contact', fields: FIELDS }, 'node');
    const files = generateProject(s);
    const runtime = files.get(`${RUNTIME_DIR}/${BUILTIN_FORM_RUNTIME_FILE}`)!;
    expect(runtime).toContain(`resolve(${JSON.stringify(BUILTIN_FORM_ROUTE)})`);
    const endpoint = files.get(BUILTIN_FORM_ENDPOINT_FILE)!;
    const [spec] = builtinForms(s).forms;
    expect(spec.fields.map((f) => [f.key, f.required])).toEqual([
      ['name', true],
      ['email', true],
      ['message', false]
    ]);
    expect(endpoint).toContain(JSON.stringify(spec.id));
    // Nothing of the editor, and no secret: those are read from the environment as a message arrives.
    expect(endpoint).toContain("from '$env/dynamic/private'");
    expect(endpoint).not.toMatch(/siteorigin\/(?:bridge|cache)/);
    // The editor's preview runs it too.
    expect(generateProject(s, { instrument: true }).get(BUILTIN_FORM_ENDPOINT_FILE)).toBe(endpoint);
    // An export as a Node.js server names what to set where it runs.
    expect(builtinFormEnvNames(s)).toEqual([
      'SITEORIGIN_FORM_EMAIL_TO',
      'SITEORIGIN_FORM_EMAIL_FROM',
      'SITEORIGIN_FORM_RESEND_API_KEY',
      'SITEORIGIN_FORM_WEBHOOK_URL'
    ]);
    const checked = siteWith({ provider: 'builtin', fields: FIELDS, turnstileSiteKey: '0x4AAAAAAA' }, 'node');
    expect(builtinFormEnvNames(checked)).toContain('SITEORIGIN_TURNSTILE_SECRET_KEY');
  });

  it('knows each form once, and two forms that differ apart', () => {
    const s = siteWith({ provider: 'builtin', formName: 'contact', fields: FIELDS }, 'node');
    const home = s.pages[s.site.homePageId];
    const def = Object.values(s.components).find((d) => sendsToBuiltIn(d))!;
    for (const props of [
      { provider: 'builtin', formName: 'contact', fields: FIELDS },
      { provider: 'builtin', formName: 'contact', fields: [{ label: 'Phone', type: 'tel', required: true }] },
      { provider: 'endpoint', endpoint: 'https://formspree.io/f/abc', fields: FIELDS }
    ]) {
      const node = makeInstance(def, props);
      home.nodes[node.id] = node;
      home.rootIds.push(node.id);
    }
    expect(builtinForms(s).forms.map((f) => f.fields.map((x) => x.key))).toEqual(
      expect.arrayContaining([['name', 'email', 'message'], ['phone']])
    );
    expect(builtinForms(s).forms).toHaveLength(2);
  });

  it('is not made for a static website, whose forms then send nowhere', () => {
    const s = siteWith({ provider: 'builtin', fields: FIELDS }, 'static');
    const files = generateProject(s);
    expect(files.has(BUILTIN_FORM_ENDPOINT_FILE)).toBe(false);
    expect(files.get(`${RUNTIME_DIR}/${BUILTIN_FORM_RUNTIME_FILE}`)).toContain("builtinFormAction = ''");
    expect(placesBuiltinForms(s)).toBe(true);
    expect(builtinFormEnvNames(s)).toEqual([]);
  });

  it('is not made where no form sends with it', () => {
    const s = siteWith({ provider: 'endpoint', endpoint: 'https://formspree.io/f/abc', fields: FIELDS }, 'node');
    expect(generateProject(s).has(BUILTIN_FORM_ENDPOINT_FILE)).toBe(false);
    expect(placesBuiltinForms(s)).toBe(false);
    // A site with only the theme's forms of now has no module for it either.
    const plain = createStarterState('business', 'Test Studio', false);
    plain.site.deployTarget = 'node';
    expect(generateProject(plain).has(`${RUNTIME_DIR}/${BUILTIN_FORM_RUNTIME_FILE}`)).toBe(false);
  });
});

describe('the endpoint with a message', () => {
  const roots: string[] = [];
  afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
  afterEach(() => vi.unstubAllGlobals());

  type Post = (event: unknown) => Promise<Response>;

  /** The endpoint as SvelteKit would load it, with `env` as the server's environment. Each call loads a fresh copy. */
  async function endpoint(env: Record<string, string>, props: Record<string, unknown> = {}): Promise<{ POST: Post; id: string }> {
    const s = siteWith({ provider: 'builtin', formName: 'contact', fields: FIELDS, ...props }, 'node');
    const source = generateProject(s).get(BUILTIN_FORM_ENDPOINT_FILE)!;
    mkdirSync(resolve('.tmp'), { recursive: true });
    const dir = mkdtempSync(join(resolve('.tmp'), 'builtin-forms-'));
    roots.push(dir);
    writeFileSync(join(dir, 'env.js'), `export const env = ${JSON.stringify(env)};\n`);
    writeFileSync(join(dir, 'paths.js'), `export const resolve = (path) => '/studio' + path;\n`);
    writeFileSync(
      join(dir, 'endpoint.mjs'),
      source.replace("from '$env/dynamic/private'", "from './env.js'").replace("from '$app/paths'", "from './paths.js'")
    );
    const module = (await import(/* @vite-ignore */ pathToFileURL(join(dir, 'endpoint.mjs')).href)) as { POST: Post };
    return { POST: module.POST, id: builtinForms(s).forms[0].id };
  }

  const EMAIL = {
    SITEORIGIN_FORM_EMAIL_TO: 'owner@example.com',
    SITEORIGIN_FORM_EMAIL_FROM: 'site@example.com',
    SITEORIGIN_FORM_RESEND_API_KEY: 're_test'
  };

  /** A message from the form, as its code sends it (JSON asked for) or as a browser posts it without JavaScript. */
  function post(answers: Record<string, string>, opts: { json?: boolean; from?: string; headers?: Record<string, string> } = {}) {
    const body = new FormData();
    for (const [k, v] of Object.entries(answers)) body.append(k, v);
    const request = new Request('https://example.com/studio/api/siteorigin/forms', {
      method: 'POST',
      headers: {
        ...(opts.json === false ? {} : { accept: 'application/json' }),
        referer: 'https://example.com/studio/contact/',
        ...opts.headers
      },
      body
    });
    return { request, url: new URL(request.url), getClientAddress: () => opts.from ?? '203.0.113.1' };
  }

  /** What was sent on, by address, with each body read as JSON. */
  function outbound(reply: (url: string) => Response = () => Response.json({ id: 'sent' })) {
    const calls: Array<{ url: string; body: unknown; headers: Headers }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init: RequestInit) => {
        const text = typeof init.body === 'string' ? init.body : String(init.body);
        calls.push({ url: String(url), body: text.startsWith('{') ? JSON.parse(text) : text, headers: new Headers(init.headers) });
        return reply(String(url));
      })
    );
    return calls;
  }

  const good = (id: string) => ({ 'form-name': id, name: 'Ana', email: 'ana@example.com', message: 'Hello there', _gotcha: '' });

  it('emails a message through Resend, with the visitor to reply to', async () => {
    const { POST, id } = await endpoint(EMAIL);
    const calls = outbound();
    const response = await POST(post(good(id)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    expect(calls[0].headers.get('authorization')).toBe('Bearer re_test');
    expect(calls[0].body).toMatchObject({ from: 'site@example.com', to: ['owner@example.com'], reply_to: 'ana@example.com' });
    expect((calls[0].body as { text: string }).text).toContain('Message:\nHello there');
  });

  it('posts a message to a webhook', async () => {
    const { POST, id } = await endpoint({ SITEORIGIN_FORM_WEBHOOK_URL: 'https://hooks.example.com/forms' });
    const calls = outbound();
    expect((await POST(post(good(id)))).status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual(['https://hooks.example.com/forms']);
    expect(calls[0].body).toMatchObject({
      form: 'contact',
      fields: [
        { key: 'name', label: 'Name', value: 'Ana' },
        { key: 'email', label: 'Email', value: 'ana@example.com' },
        { key: 'message', label: 'Message', value: 'Hello there' }
      ]
    });
  });

  it('drops a message whose honeypot is filled in, telling the sender nothing', async () => {
    const { POST, id } = await endpoint(EMAIL);
    const calls = outbound();
    const response = await POST(post({ ...good(id), _gotcha: 'http://spam.example' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(calls).toHaveLength(0);
  });

  it('refuses a message without its required answers, naming them', async () => {
    const { POST, id } = await endpoint(EMAIL);
    const calls = outbound();
    const response = await POST(post({ 'form-name': id, name: '  ', message: 'Hi' }));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: 'required_fields', message: 'Fill in the required fields.', fields: ['name', 'email'] }
    });
    expect(calls).toHaveLength(0);
  });

  it('limits how often one visitor sends', async () => {
    const { POST, id } = await endpoint(EMAIL);
    outbound();
    for (let i = 0; i < 5; i++) expect((await POST(post(good(id)))).status).toBe(200);
    const limited = await POST(post(good(id)));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // Another visitor sends all the same.
    expect((await POST(post(good(id), { from: '198.51.100.7' }))).status).toBe(200);
  });

  it('refuses a form it doesn’t know, a message too long, files and other bodies', async () => {
    const { POST, id } = await endpoint(EMAIL);
    const calls = outbound();
    expect((await POST(post({ ...good(id), 'form-name': 'f0-0' }))).status).toBe(400);
    expect((await POST(post({ ...good(id), message: 'x'.repeat(70000) }, { from: '1' }))).status).toBe(413);
    const files = post(good(id), { from: '2' });
    const body = new FormData();
    for (const [k, v] of Object.entries(good(id))) body.append(k, v);
    body.append('cv', new File(['hello'], 'cv.txt'));
    expect(
      (await POST({ ...files, request: new Request(files.request.url, { method: 'POST', headers: { accept: 'application/json' }, body }) }))
        .status
    ).toBe(415);
    const json = new Request(files.request.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect((await POST({ ...files, request: json })).status).toBe(415);
    expect(calls).toHaveLength(0);
  });

  it('says when the server has nowhere to deliver to', async () => {
    const { POST, id } = await endpoint({ SITEORIGIN_FORM_WEBHOOK_URL: 'http://hooks.example.com/forms' });
    const calls = outbound();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await POST(post(good(id)));
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('not_configured');
    expect(error.mock.calls[0][0]).toContain('SITEORIGIN_FORM_WEBHOOK_URL');
    expect(calls).toHaveLength(0);
    error.mockRestore();
  });

  it('says when delivery fails', async () => {
    const { POST, id } = await endpoint(EMAIL);
    outbound(() => new Response('no', { status: 500 }));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await POST(post(good(id)))).status).toBe(502);
    error.mockRestore();
  });

  it('verifies Cloudflare Turnstile’s token for a form with the check', async () => {
    const env = { ...EMAIL, SITEORIGIN_TURNSTILE_SECRET_KEY: 'secret' };
    const { POST, id } = await endpoint(env, { turnstileSiteKey: '0x4AAAAAAA' });
    let pass = false;
    const calls = outbound((url) => (url.includes('siteverify') ? Response.json({ success: pass }) : Response.json({ id: 'sent' })));
    // Without a token, and with one Turnstile refuses, nothing goes.
    expect((await POST(post(good(id)))).status).toBe(403);
    expect((await POST(post({ ...good(id), 'cf-turnstile-response': 'token' }, { from: '2' }))).status).toBe(403);
    pass = true;
    expect((await POST(post({ ...good(id), 'cf-turnstile-response': 'token' }, { from: '3' }))).status).toBe(200);
    expect(calls.filter((c) => c.url.includes('resend'))).toHaveLength(1);
    expect(calls.find((c) => c.url.includes('siteverify'))!.body).toContain('secret=secret');
  });

  it('answers a browser without JavaScript with a page, or the site’s page after sending', async () => {
    const { POST, id } = await endpoint(EMAIL);
    outbound();
    const page = await POST(post(good(id), { json: false }));
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    const html = await page.text();
    expect(html).toContain('Your message was sent.');
    expect(html).toContain('href="/studio/contact/"');
    const on = await POST(post({ ...good(id), redirect: '/studio/thanks/' }, { json: false, from: '2' }));
    expect(on.status).toBe(303);
    expect(on.headers.get('location')).toBe('/studio/thanks/');
    // Never to another site.
    const away = await POST(post({ ...good(id), redirect: '//evil.example/' }, { json: false, from: '3' }));
    expect(away.status).toBe(200);
    const refused = await POST(post({ 'form-name': id }, { json: false, from: '4' }));
    expect(refused.status).toBe(422);
    expect(await refused.text()).toContain('Fill in the required fields.');
  });
});

describe('publishing a site with a built-in form', () => {
  it('picks a site with a server for it, and says why', () => {
    expect(pickedDeployTarget({ routes: [], forms: true })).toBe('node');
    expect(pickedModeText({ routes: [], forms: true })).toBe(
      'Your site has a form that sends with the built-in form handler, so it publishes with a server.'
    );
    expect(pickedModeText({ routes: ['/api/a'], hook: 'src/hooks.server.ts', forms: true })).toBe(
      'Your site has 1 API endpoint, /api/a, its own server hook, src/hooks.server.ts, and a form that sends with the built-in form handler, so it publishes with a server.'
    );
  });

  it('says a static website has no server for it, wherever it publishes', () => {
    const s = siteWith({ provider: 'builtin', fields: FIELDS }, 'static');
    const notes = hostFormNotes(s, 'vercel');
    expect(notes).toHaveLength(1);
    expect(notes[0].message).toContain(
      'sends with the site’s built-in form handler, which runs on a server, and this site publishes to Vercel as a static site'
    );
    expect(notes[0].destination).toMatchObject({ kind: 'form', setting: 'service' });
    // Netlify too, which takes Netlify Forms but runs no handler on a static website.
    expect(hostFormNotes(s, 'netlify')).toHaveLength(1);
    const def = Object.values(s.components).find((d) => sendsToBuiltIn(d))!;
    expect(formServiceHostWarning({ def, props: { provider: 'builtin' } }, 'cloudflare', s.site)).toContain('as a static site');
  });

  it('says nothing of it on a site with a server', () => {
    const s = siteWith({ provider: 'builtin', fields: FIELDS }, 'node');
    expect(hostFormNotes(s, 'vercel')).toEqual([]);
    const def = Object.values(s.components).find((d) => sendsToBuiltIn(d))!;
    expect(sendsNowhereOn({ def, props: { provider: 'builtin' } }, 'vercel', s.site)).toBe(false);
    expect(formServiceHostWarning({ def, props: { provider: 'builtin' } }, 'vercel', s.site)).toBeUndefined();
  });

  it('keeps a form whose fields are set from outside out of what the handler knows', () => {
    expect(builtinFormSpec(contactForm, { provider: 'builtin', fields: { $prop: 'fields' } })).toBeNull();
  });
});
