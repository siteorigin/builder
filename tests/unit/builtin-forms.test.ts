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
  BUILTIN_IMPORT,
  BUILTIN_SERVICE_SOURCE,
  BUILTIN_SITE_KEY_SOURCE,
  BUILTIN_SPEC_SOURCE,
  FORM_PROVIDERS,
  FORM_SERVICES,
  PROJECT_SERVICE_SOURCE,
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
  builtinForms,
  placesBuiltinForms,
  publishesBuiltinForms
} from '@generator/builtin-forms';
import { formServiceHostWarning, hostFormNotes, sendsNowhereOn } from '@pipeline/website-forms';

const SITE_KEY_BEFORE = `	const siteKey = $derived(connected && /^https:\\/\\//i.test(action ?? '') ? String(turnstileSiteKey ?? '').trim() : '');`;
const NETLIFY_NAME_INPUT = `{#if provider === 'netlify'}<input type="hidden" name="form-name" value={netlifyName} />{/if}`;

/** A theme form as builder-themes will write it: Foundation's, taking part in the built-in handler's contract. */
function withBuiltin(def: ComponentDefinition): ComponentDefinition {
  const source = def
    .source!.replace(PROJECT_SERVICE_SOURCE, BUILTIN_SERVICE_SOURCE)
    .replace(SITE_KEY_BEFORE, BUILTIN_SITE_KEY_SOURCE)
    .replace(
      `\timport SoTurnstile from '../runtime/Turnstile.svelte';`,
      `\timport SoTurnstile from '../runtime/Turnstile.svelte';\n\t${BUILTIN_IMPORT}`
    )
    .replace('\tasync function submit(event) {', `${BUILTIN_SPEC_SOURCE}\n\n\tasync function submit(event) {`)
    .replace(
      NETLIFY_NAME_INPUT,
      `${NETLIFY_NAME_INPUT}{#if provider === 'builtin'}<input type="hidden" name="form-name" value={builtinFormSpec(netlifyName, fields, names, !!siteKey)} />{/if}`
    );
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

const FIELDS: FormField[] = [
  { label: 'Name', type: 'text', required: true },
  { label: 'Email', type: 'email', required: true },
  { label: 'Message', type: 'textarea', required: false }
];

/** What a form says it is, as its own code says it (BUILTIN_SPEC_SOURCE): its form-name field. */
function specOf(name: string, fields: FormField[], checked = false): string {
  const own = runInNewContext(`${BUILTIN_SPEC_SOURCE}\nbuiltinFormSpec;`) as (...args: unknown[]) => string;
  return own(
    name,
    fields,
    fields.map((f, i) => formFieldKey(f, i)),
    checked
  );
}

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
    for (const part of [BUILTIN_IMPORT, BUILTIN_SERVICE_SOURCE, BUILTIN_SITE_KEY_SOURCE, BUILTIN_SPEC_SOURCE])
      expect(sendsToBuiltIn({ ...contactForm, source: contactForm.source!.replace(part, '') })).toBe(false);
  });

  it('compiles as part of the form', () => {
    for (const def of [contactForm, signupForm])
      expect(() => compile(def.source!, { filename: 'Form.svelte', generate: 'server', runes: true })).not.toThrow();
  });

  it('says what the form is: its name, its check and each field’s key, label, type and whether it is required', () => {
    const fields: FormField[] = [
      ...FIELDS,
      { label: ' Kept ', type: 'hidden', required: true },
      { name: 'rooms', type: 'checkboxes', required: true },
      { label: 'お名前' }
    ];
    expect(JSON.parse(specOf(' contact ', fields, true))).toEqual({
      name: 'contact',
      checked: true,
      fields: [
        ['name', 'Name', 'text', true],
        ['email', 'Email', 'email', true],
        ['message', 'Message', 'textarea', false],
        // A hidden field is never asked of the visitor.
        ['kept', 'Kept', 'hidden', false],
        ['rooms', '', 'checkboxes', true],
        ['お名前', 'お名前', 'text', false]
      ]
    });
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
});

describe('the endpoint a site is generated with', () => {
  it('serves a site with a server whose form sends with it', () => {
    const s = siteWith({ provider: 'builtin', formName: 'contact', fields: FIELDS }, 'node');
    const files = generateProject(s);
    const runtime = files.get(`${RUNTIME_DIR}/${BUILTIN_FORM_RUNTIME_FILE}`)!;
    expect(runtime).toContain(`resolve(${JSON.stringify(BUILTIN_FORM_ROUTE)})`);
    const endpoint = files.get(BUILTIN_FORM_ENDPOINT_FILE)!;
    // Nothing of the editor, and no secret: those are read from the environment as a message arrives.
    expect(endpoint).toContain("from '$env/dynamic/private'");
    // Every message reaches the server: no page of it is made ahead.
    expect(endpoint).toContain('export const prerender = false;');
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
  });

  it('names Turnstile’s secret for a site where a form has the check, or may', () => {
    const s = siteWith({ provider: 'builtin', fields: FIELDS, turnstileSiteKey: '0x4AAAAAAA' }, 'node');
    expect(builtinForms(s)).toEqual({ placed: true, someChecked: true });
    expect(builtinFormEnvNames(s)).toContain('SITEORIGIN_TURNSTILE_SECRET_KEY');
    // A site key bound from outside may be one.
    const bound = siteWith({ provider: 'builtin', turnstileSiteKey: { $prop: 'siteKey' } }, 'node');
    expect(builtinForms(bound)).toEqual({ placed: true, someChecked: true });
    expect(builtinForms(siteWith({ provider: 'builtin', turnstileSiteKey: '  ' }, 'node'))).toEqual({ placed: true, someChecked: false });
  });

  it('publishes with a server for a form anywhere the published website has it', () => {
    const s = siteWith({ provider: 'builtin', fields: FIELDS });
    expect(publishesBuiltinForms(s)).toBe(true);
    // Coming soon and Maintenance: visitors get the holding page alone, which has no forms.
    for (const mode of ['coming-soon', 'maintenance'] as const) {
      const holding = siteWith({ provider: 'builtin', fields: FIELDS });
      holding.site.visibility = mode;
      expect(publishesBuiltinForms(holding), mode).toBe(false);
    }
    // A form on a draft page alone: the editor's preview runs the handler, the website doesn't need it.
    const draft = siteWith({ provider: 'endpoint', endpoint: 'https://formspree.io/f/abc' });
    const def = Object.values(draft.components).find((d) => sendsToBuiltIn(d))!;
    const page = Object.values(draft.pages).find((p) => p.id !== draft.site.homePageId)!;
    const form = makeInstance(def, { provider: 'builtin' });
    page.nodes[form.id] = form;
    page.rootIds.push(form.id);
    expect(publishesBuiltinForms(draft)).toBe(true);
    page.draft = true;
    const drafted = structuredClone(draft);
    expect(publishesBuiltinForms(drafted)).toBe(false);
    expect(placesBuiltinForms(drafted)).toBe(true);
  });

  it('finds a form however it is placed: inside a design too', () => {
    const s = siteWith({ provider: 'endpoint', endpoint: 'https://formspree.io/f/abc' }, 'node');
    expect(placesBuiltinForms(s)).toBe(false);
    const def = Object.values(s.components).find((d) => sendsToBuiltIn(d))!;
    const inner = makeInstance(def, { provider: 'builtin' });
    s.components.design = {
      ...def,
      id: 'design',
      kind: 'managed',
      source: undefined,
      tree: { rootIds: [inner.id], nodes: { [inner.id]: inner } }
    } as ComponentDefinition;
    expect(placesBuiltinForms(s)).toBe(true);
    expect(generateProject(s).has(BUILTIN_FORM_ENDPOINT_FILE)).toBe(true);
  });

  it('counts a form of another theme whose code takes part, and one in the header', () => {
    const s = siteWith({ provider: 'endpoint', endpoint: 'https://formspree.io/f/abc' }, 'node');
    const def = Object.values(s.components).find((d) => sendsToBuiltIn(d))!;
    s.components.other = { ...def, id: 'other', componentId: 'acme.enquiry', provenance: undefined } as ComponentDefinition;
    const form = makeInstance(s.components.other, { provider: 'builtin' });
    s.site.shell.header.nodes[form.id] = form;
    s.site.shell.header.rootIds.push(form.id);
    expect(placesBuiltinForms(s)).toBe(true);
    expect(publishesBuiltinForms(s)).toBe(true);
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
    // The form still reads the handler's address: it has one, which is none.
    expect(generateProject(s).get(`${RUNTIME_DIR}/${BUILTIN_FORM_RUNTIME_FILE}`)).toContain("builtinFormAction = ''");
    // A site with only the theme's forms of now has no module for it either.
    const plain = createStarterState('business', 'Test Studio', false);
    plain.site.deployTarget = 'node';
    expect(generateProject(plain).has(`${RUNTIME_DIR}/${BUILTIN_FORM_RUNTIME_FILE}`)).toBe(false);
  });

  it('keeps the module for a copy of the form whose code reads it, whatever else it changed', () => {
    const s = siteWith({ provider: 'endpoint', endpoint: 'https://formspree.io/f/abc' }, 'static');
    const def = Object.values(s.components).find((d) => sendsToBuiltIn(d))!;
    s.components[def.id] = { ...def, source: def.source!.replace(BUILTIN_SPEC_SOURCE, '') };
    expect(generateProject(s).has(`${RUNTIME_DIR}/${BUILTIN_FORM_RUNTIME_FILE}`)).toBe(true);
  });
});

describe('the endpoint with a message', () => {
  const roots: string[] = [];
  afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  type Post = (event: unknown) => Promise<Response>;

  /** The endpoint as SvelteKit would load it, with `env` as the server's environment. Each call loads a fresh copy. */
  async function endpoint(env: Record<string, string>, props: Record<string, unknown> = {}, paths = 'absolute'): Promise<Post> {
    const s = siteWith({ provider: 'builtin', formName: 'contact', fields: FIELDS, ...props }, 'node');
    const source = generateProject(s).get(BUILTIN_FORM_ENDPOINT_FILE)!;
    mkdirSync(resolve('.tmp'), { recursive: true });
    const dir = mkdtempSync(join(resolve('.tmp'), 'builtin-forms-'));
    roots.push(dir);
    writeFileSync(join(dir, 'env.js'), `export const env = ${JSON.stringify(env)};\n`);
    // Published under /studio, as SvelteKit resolves an address there: whole, or (relative paths) from the endpoint's.
    writeFileSync(
      join(dir, 'paths.js'),
      paths === 'absolute' ? `export const resolve = (path) => '/studio' + path;\n` : `export const resolve = (path) => '../..' + path;\n`
    );
    writeFileSync(
      join(dir, 'endpoint.mjs'),
      source.replace("from '$env/dynamic/private'", "from './env.js'").replace("from '$app/paths'", "from './paths.js'")
    );
    return ((await import(/* @vite-ignore */ pathToFileURL(join(dir, 'endpoint.mjs')).href)) as { POST: Post }).POST;
  }

  const EMAIL = {
    SITEORIGIN_FORM_EMAIL_TO: 'owner@example.com, team@example.com',
    SITEORIGIN_FORM_EMAIL_FROM: 'site@example.com',
    SITEORIGIN_FORM_RESEND_API_KEY: 're_test'
  };
  const HOOK = { SITEORIGIN_FORM_WEBHOOK_URL: 'https://hooks.example.com/forms' };

  /** A message from the form, as its code sends it (JSON asked for) or as a browser posts it without JavaScript. */
  function post(answers: Array<[string, string | File]> | Record<string, string>, opts: { json?: boolean; from?: string } = {}) {
    const body = new FormData();
    for (const [k, v] of Array.isArray(answers) ? answers : Object.entries(answers)) body.append(k, v);
    const request = new Request('https://example.com/studio/api/siteorigin/forms', {
      method: 'POST',
      headers: { ...(opts.json === false ? {} : { accept: 'application/json' }), referer: 'https://example.com/studio/contact/' },
      body
    });
    return { request, url: new URL(request.url), getClientAddress: () => opts.from ?? '203.0.113.1' };
  }

  /** What was sent on, by address, with each body read as JSON where it is JSON. */
  function outbound(reply: (url: string) => Response = () => Response.json({ id: 'sent' })) {
    const calls: Array<{ url: string; body: unknown; init: RequestInit }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init: RequestInit) => {
        const text = typeof init.body === 'string' ? init.body : String(init.body);
        calls.push({ url: String(url), body: text.startsWith('{') ? JSON.parse(text) : text, init });
        return reply(String(url));
      })
    );
    return calls;
  }

  const SPEC = specOf('contact', FIELDS);
  const good = { 'form-name': SPEC, name: 'Ana', email: 'ana@example.com', message: 'Hello there', _gotcha: '' };

  it('emails a message through Resend, with the visitor to reply to', async () => {
    const POST = await endpoint(EMAIL);
    const calls = outbound();
    const response = await POST(post(good));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    expect(calls[0].init.method).toBe('POST');
    expect(new Headers(calls[0].init.headers).get('authorization')).toBe('Bearer re_test');
    expect(calls[0].body).toEqual({
      from: 'site@example.com',
      to: ['owner@example.com', 'team@example.com'],
      subject: 'New message from the “contact” form',
      text: 'New message from the “contact” form on your website.\n\nName:\nAna\n\nEmail:\nana@example.com\n\nMessage:\nHello there\n',
      reply_to: 'ana@example.com'
    });
  });

  it('posts a message to a webhook, with a group of checkboxes’ answers as a list', async () => {
    const POST = await endpoint(HOOK);
    const calls = outbound();
    const fields: FormField[] = [...FIELDS, { name: 'rooms', label: 'Rooms', type: 'checkboxes' }];
    const response = await POST(
      post([
        ['form-name', specOf('contact', fields)],
        ['name', 'Ana'],
        ['email', 'ana@example.com'],
        ['rooms', 'Kitchen'],
        ['rooms', 'Hall, upstairs']
      ])
    );
    expect(response.status).toBe(200);
    expect(calls.map((c) => [c.url, c.init.method, c.init.redirect])).toEqual([['https://hooks.example.com/forms', 'POST', 'manual']]);
    expect(calls[0].body).toMatchObject({
      form: 'contact',
      sentAt: expect.any(String),
      fields: [
        { key: 'name', label: 'Name', values: ['Ana'], value: 'Ana' },
        { key: 'email', label: 'Email', values: ['ana@example.com'], value: 'ana@example.com' },
        { key: 'rooms', label: 'Rooms', values: ['Kitchen', 'Hall, upstairs'], value: 'Kitchen, Hall, upstairs' }
      ]
    });
  });

  it('drops a message whose honeypot is filled in, telling the sender nothing', async () => {
    const POST = await endpoint(EMAIL);
    const calls = outbound();
    const response = await POST(post([['_gotcha', 'http://spam.example'], ...Object.entries(good)]));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(calls).toHaveLength(0);
  });

  it('refuses a message without its required answers, naming them', async () => {
    const POST = await endpoint(EMAIL);
    const calls = outbound();
    const response = await POST(post({ 'form-name': SPEC, name: '  ', message: 'Hi' }));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: 'required_fields', message: 'Fill in the required fields.', fields: ['name', 'email'] }
    });
    const group = specOf('g', [{ name: 'rooms', type: 'checkboxes', required: true }]);
    const second = await POST(
      post(
        [
          ['form-name', group],
          ['rooms', ''],
          ['rooms', 'Hall']
        ],
        { from: '3' }
      )
    );
    expect(second.status).toBe(200);
    const onlyName = await POST(post({ 'form-name': SPEC, email: 'ana@example.com' }, { from: '2' }));
    expect(((await onlyName.json()) as { error: { fields: string[] } }).error.fields).toEqual(['name']);
    expect(calls).toHaveLength(1);
  });

  it('limits how often one visitor sends', async () => {
    const POST = await endpoint(EMAIL);
    outbound();
    for (let i = 0; i < 5; i++) expect((await POST(post(good))).status).toBe(200);
    const limited = await POST(post(good));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(55);
    expect(Number(limited.headers.get('retry-after'))).toBeLessThanOrEqual(60);
    // Another visitor sends all the same.
    expect((await POST(post(good, { from: '198.51.100.7' }))).status).toBe(200);
  });

  it('counts only what would be sent: a refused or dropped message uses up nobody’s messages', async () => {
    const POST = await endpoint(EMAIL);
    const calls = outbound();
    for (let i = 0; i < 6; i++) expect((await POST(post({ 'form-name': SPEC, name: 'Ana' }))).status).toBe(422);
    for (let i = 0; i < 6; i++) expect((await POST(post({ ...good, _gotcha: 'spam' }))).status).toBe(200);
    expect(calls).toHaveLength(0);
    expect((await POST(post(good))).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it('lets a visitor send again once their minute is up', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const POST = await endpoint(EMAIL);
    outbound();
    for (let i = 0; i < 5; i++) await POST(post(good));
    expect((await POST(post(good))).status).toBe(429);
    vi.spyOn(Date, 'now').mockReturnValue(1_060_001);
    expect((await POST(post(good))).status).toBe(200);
  });

  it('refuses what is not a form’s message before counting it', async () => {
    const POST = await endpoint(EMAIL);
    const calls = outbound();
    const at = post(good);
    const json = new Request(at.request.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    for (let i = 0; i < 6; i++) expect((await POST({ ...at, request: json.clone() })).status).toBe(415);
    const declared = new Request(at.request.url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '70000' },
      body: 'x=1'
    });
    for (let i = 0; i < 6; i++) expect((await POST({ ...at, request: declared.clone() })).status).toBe(413);
    // None of them counted against the visitor.
    expect((await POST(post(good))).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it('refuses a message that doesn’t say what form it is, one too long, files and a field sent twice', async () => {
    const POST = await endpoint(EMAIL);
    const calls = outbound();
    const unknown = async (spec: string) =>
      ((await (await POST(post({ ...good, 'form-name': spec }, { from: spec }))).json()) as { error: { code: string } }).error.code;
    expect(await unknown('contact')).toBe('unknown_form');
    expect(await unknown(JSON.stringify({ name: 'x', fields: [['_gotcha', 'Trap', 'text', false]] }))).toBe('unknown_form');
    expect(await unknown(JSON.stringify({ name: 'x', fields: [['a'], ['a']] }))).toBe('unknown_form');
    expect(await unknown(JSON.stringify({ name: 'x', fields: Array.from({ length: 101 }, (_, i) => [`f${i}`]) }))).toBe('unknown_form');
    // A long name the editor allows is a field like any other.
    const key = 'k'.repeat(300);
    const long = await POST(post({ 'form-name': specOf('x', [{ name: key, required: true }]), [key]: 'yes' }, { from: 'long-key' }));
    expect(long.status).toBe(200);
    const huge = await POST(post({ ...good, message: 'x'.repeat(70000) }, { from: '1' }));
    expect(huge.status).toBe(413);
    const file = await POST(post([...Object.entries(good), ['cv', new File(['hello'], 'cv.txt')]], { from: '2' }));
    expect(file.status).toBe(415);
    const twice = await POST(post([...Object.entries(good), ['email', 'other@example.com']], { from: '3' }));
    expect(twice.status).toBe(400);
    expect(calls).toHaveLength(1);
  });

  it('says when the server has nowhere to deliver to, naming no value', async () => {
    const envs: Array<Record<string, string>> = [
      { SITEORIGIN_FORM_WEBHOOK_URL: 'http://hooks.example.com/forms' },
      { SITEORIGIN_FORM_WEBHOOK_URL: 'https://user:secret@hooks.example.com/forms' },
      { SITEORIGIN_FORM_WEBHOOK_URL: 'https://secret@hooks.example.com/forms' },
      { SITEORIGIN_FORM_EMAIL_TO: 'owner@example.com', SITEORIGIN_FORM_RESEND_API_KEY: 're_test' }
    ];
    for (const env of envs) {
      const POST = await endpoint(env);
      const calls = outbound();
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const response = await POST(post(good));
      expect(response.status).toBe(503);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('not_configured');
      expect(error.mock.calls[0][0]).toContain('SITEORIGIN_FORM_WEBHOOK_URL');
      expect(error.mock.calls[0][0]).not.toContain('secret');
      expect(calls).toHaveLength(0);
    }
  });

  it('takes a message one way takes, and says when neither does', async () => {
    const both = await endpoint({ ...EMAIL, ...HOOK });
    const calls = outbound((url) => (url.includes('resend') ? Response.json({ id: 'sent' }) : new Response('no', { status: 500 })));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await both(post(good))).status).toBe(200);
    expect(calls.map((c) => c.url).sort()).toEqual(['https://api.resend.com/emails', 'https://hooks.example.com/forms']);
    expect(error.mock.calls.map((c) => c[0])).toEqual(['The form handler could not deliver a message by webhook: it answered 500.']);
    const email = await endpoint(EMAIL);
    outbound(() => new Response('no', { status: 500 }));
    const failed = await email(post(good));
    expect(failed.status).toBe(502);
    expect(((await failed.json()) as { error: { code: string } }).error.code).toBe('delivery_failed');
  });

  it('takes only messages that pass Turnstile’s check once the server has its secret, whatever a message says', async () => {
    const POST = await endpoint({ ...EMAIL, SITEORIGIN_TURNSTILE_SECRET_KEY: 'secret' }, { turnstileSiteKey: '0x4AAAAAAA' });
    let verdict = () => Response.json({ success: false });
    const calls = outbound((url) => (url.includes('siteverify') ? verdict() : Response.json({ id: 'sent' })));
    // A message that says its form has no check still needs a token.
    expect((await POST(post(good))).status).toBe(403);
    const checked = { ...good, 'form-name': specOf('contact', FIELDS, true), 'cf-turnstile-response': 'token' };
    expect((await POST(post({ ...good, 'cf-turnstile-response': 'token' }, { from: '2' }))).status).toBe(403);
    verdict = () => new Response('down', { status: 500 });
    expect((await POST(post(checked, { from: '3' }))).status).toBe(503);
    verdict = () => Response.json({ success: false, 'error-codes': ['internal-error'] });
    expect((await POST(post(checked, { from: '5' }))).status).toBe(503);
    verdict = () => Response.json({ success: true });
    // A token longer than any Turnstile gives is never sent on, nor is a second one.
    expect((await POST(post({ ...checked, 'cf-turnstile-response': 'x'.repeat(2049) }, { from: '6' }))).status).toBe(403);
    expect((await POST(post([...Object.entries(checked), ['cf-turnstile-response', 'again']], { from: '7' }))).status).toBe(403);
    expect((await POST(post({ ...checked, 'cf-turnstile-response': 'x'.repeat(2048) }, { from: '8' }))).status).toBe(200);
    expect((await POST(post(checked, { from: '4' }))).status).toBe(200);
    expect(calls.filter((c) => c.url.includes('resend'))).toHaveLength(2);
    expect(calls.filter((c) => c.url.includes('siteverify'))).toHaveLength(5);
    const asked = calls.find((c) => c.url.includes('siteverify'))!.body as URLSearchParams;
    expect(String(asked)).toBe('secret=secret&response=token&remoteip=2');
  });

  it('says a form with the check can’t send from a server without Turnstile’s secret, and takes the rest', async () => {
    const POST = await endpoint(EMAIL);
    const calls = outbound();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refused = await POST(post({ ...good, 'form-name': specOf('contact', FIELDS, true), 'cf-turnstile-response': 'token' }));
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('not_configured');
    expect(error.mock.calls[0][0]).toContain('SITEORIGIN_TURNSTILE_SECRET_KEY');
    // With no token either: it is the server that isn't ready.
    expect((await POST(post({ ...good, 'form-name': specOf('contact', FIELDS, true) }, { from: '3' }))).status).toBe(503);
    expect((await POST(post(good, { from: '2' }))).status).toBe(200);
    expect(calls.filter((c) => c.url.includes('siteverify'))).toHaveLength(0);
  });

  it.each(['absolute', 'relative'])(
    'answers a browser without JavaScript with a page, or the site’s page after sending (%s paths)',
    async (paths) => {
      const POST = await endpoint(EMAIL, {}, paths);
      outbound();
      const page = await POST(post(good, { json: false }));
      expect(page.status).toBe(200);
      expect(page.headers.get('content-type')).toContain('text/html');
      const html = await page.text();
      expect(html).toContain('Your message was sent.');
      expect(html).toContain('href="https://example.com/studio/contact/"');
      const on = await POST(post({ ...good, redirect: '/studio/thanks/' }, { json: false, from: '2' }));
      expect(on.status).toBe(303);
      expect(on.headers.get('location')).toBe('https://example.com/studio/thanks/');
      // Never to another site, nor out of the site's own address.
      for (const [i, away] of [
        '//evil.example/',
        '/studio/../..//evil.example/',
        '/elsewhere/',
        '/studiox/',
        'https://evil.example/'
      ].entries()) {
        const r = await POST(post({ ...good, redirect: away }, { json: false, from: `away-${i}` }));
        expect(r.status, away).toBe(200);
      }
      // The site's own address, slash or none.
      const home = await POST(post({ ...good, redirect: '/studio' }, { json: false, from: '5' }));
      expect(home.headers.get('location')).toBe('https://example.com/studio');
      // Sent from another site, the way back is the site's home page.
      const elsewhere = post(good, { json: false, from: '6' });
      elsewhere.request.headers.set('referer', 'https://evil.example/');
      expect(await (await POST(elsewhere)).text()).toContain('href="https://example.com/studio/"');
      // The form's own code reads JSON, and goes on by itself.
      expect((await POST(post({ ...good, redirect: '/studio/thanks/' }, { from: '3' }))).status).toBe(200);
      const refused = await POST(post({ 'form-name': SPEC }, { json: false, from: '4' }));
      expect(refused.status).toBe(422);
      expect(await refused.text()).toContain('Fill in the required fields.');
    }
  );
});

describe('publishing a site with a built-in form', () => {
  it('picks a site with a server for it', () => {
    expect(pickedDeployTarget({ routes: [], forms: true })).toBe('node');
    expect(pickedDeployTarget({ routes: [], forms: false })).toBe('static');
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
    expect(hostFormNotes(s, 'netlify').map((n) => n.message)).toEqual([expect.stringContaining('publishes to Netlify as a static site')]);
    const def = Object.values(s.components).find((d) => sendsToBuiltIn(d))!;
    expect(formServiceHostWarning({ def, props: { provider: 'builtin' } }, 'cloudflare', s.site)).toContain('as a static site');
  });

  it('says nothing of it on a site with a server, and still says Netlify Forms works only on Netlify', () => {
    const s = siteWith({ provider: 'builtin', fields: FIELDS }, 'node');
    expect(hostFormNotes(s, 'vercel')).toEqual([]);
    const def = Object.values(s.components).find((d) => sendsToBuiltIn(d))!;
    expect(sendsNowhereOn({ def, props: { provider: 'builtin' } }, 'vercel', s.site)).toBe(false);
    expect(formServiceHostWarning({ def, props: { provider: 'builtin' } }, 'vercel', s.site)).toBeUndefined();
    const netlify = siteWith({ provider: 'netlify', formName: 'enquiries', fields: FIELDS }, 'static');
    expect(hostFormNotes(netlify, 'netlify')).toEqual([]);
    expect(hostFormNotes(netlify, 'vercel').map((n) => n.message)).toEqual([expect.stringContaining('sends to Netlify Forms')]);
  });
});
