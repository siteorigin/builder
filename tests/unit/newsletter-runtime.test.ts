/**
 * The website's newsletter runtime (#5775): what a Signup form sending with a newsletter provider reads on the published
 * site, as the generator writes it. Every destination the site's forms make is plain data in newsletter.js, looked up by
 * provider and settings, with the names the form's fields are posted under, the provider's hidden inputs, how a native
 * post goes, and whether the page may report a sign-up to the site's analytics: never for a native post or a provider's
 * own form, which the page can't see the provider take. The editor's variant never posts to a provider. A provider's
 * own form (NewsletterForm.svelte) is a link to its page, or a frame that waits for Show and the visitor's consent.
 * Fixture providers stand in for each way of sending; the app's own have tests of their own.
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { ComponentDefinition, EnumProp, ProjectState, RepeatNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { P } from '@catalogue/dsl';
import { installComponent, makeInstance } from '@engine/install';
import {
  NEWSLETTER_FORM_FILE,
  NEWSLETTER_FORM_IMPORT,
  NEWSLETTER_IMPORT,
  NEWSLETTER_RUNTIME_FILE,
  formFieldKey,
  newsletterFieldNames,
  newsletterRegistry,
  type NewsletterDestination,
  type NewsletterProvider,
  type PostingNewsletterProvider,
  type ProviderFormNewsletterProvider
} from '@shared/form-contract';
import { RUNTIME_DIR, generateLibrary } from '@generator/index';
import { findNewsletters, newsletterEmbedHosts, newsletterFormSvelte, newsletterJs, newsletterKey } from '@generator/newsletter';
import { consentPolicy } from '@generator/privacy-consent';
import { projectDesign } from './fixtures/packs';

const POSTAL: PostingNewsletterProvider = {
  id: 'postal',
  label: 'Postal',
  setup: 'Paste your Postal username.',
  links: [{ name: 'Postal', url: 'https://postal.example' }],
  hosts: ['postal.example'],
  mode: 'native-post',
  settings: [
    {
      prop: 'postalUsername',
      label: 'Postal username',
      missing: 'Add your Postal username.',
      invalid: 'Use your Postal username.',
      read: (text) => /^(?:https:\/\/postal\.example\/subscribe\/)?([a-z0-9-]+)\/?$/i.exec(text)?.[1]?.toLowerCase()
    },
    {
      prop: 'postalTag',
      label: 'Postal tag',
      optional: true,
      missing: 'Add a tag.',
      invalid: 'One word.',
      read: (t) => (/^\w+$/.test(t) ? t : undefined)
    }
  ],
  action: (v) => `https://postal.example/subscribe/${v.postalUsername}?list=main`,
  fields: { email: 'EMAIL', name: 'fields[first_name]' },
  hidden: (v) => ({ embed: '1', [`b_${v.postalUsername}`]: '', ...(v.postalTag ? { tag: v.postalTag } : {}) }),
  confirmsDelivery: false
};
const KIOSK: ProviderFormNewsletterProvider = {
  id: 'kiosk',
  label: 'Kiosk',
  setup: 'Paste the address of your Kiosk sign-up page.',
  links: [],
  hosts: ['*.kiosk.example'],
  mode: 'provider-form',
  settings: [
    {
      prop: 'kioskPage',
      label: 'Kiosk page',
      missing: 'Add it.',
      invalid: 'Use its address.',
      read: (t) => (/^https:\/\/\S+$/.test(t) ? t : undefined)
    }
  ],
  form: (v) => ({ kind: 'hosted', url: v.kioskPage }),
  confirmsDelivery: false
};
const FRAME: ProviderFormNewsletterProvider = {
  ...KIOSK,
  id: 'frame',
  label: 'Frame',
  hosts: ['embeds.frame.example'],
  settings: [{ ...KIOSK.settings[0], prop: 'frameForm', label: 'Frame form' }],
  form: (v) => ({ kind: 'embed', url: v.frameForm, data: { list: 'main' } })
};
const COURIER: PostingNewsletterProvider = {
  ...POSTAL,
  id: 'courier',
  label: 'Courier',
  hosts: ['api.courier.example'],
  mode: 'fetch',
  settings: [{ ...POSTAL.settings[0], prop: 'courierList', label: 'Courier list' }],
  action: (v) => `https://api.courier.example/lists/${v.courierList}`,
  fields: { email: 'email' },
  hidden: undefined,
  confirmsDelivery: true
};
/** A provider the page sends to itself, whose answer never says whether it took the sign-up. */
const PARCEL: PostingNewsletterProvider = {
  ...COURIER,
  id: 'parcel',
  label: 'Parcel',
  hosts: ['api.parcel.example'],
  settings: [{ ...POSTAL.settings[0], prop: 'parcelList', label: 'Parcel list' }],
  action: (v) => `https://api.parcel.example/lists/${v.parcelList}`,
  confirmsDelivery: false
};
const FIXTURES = newsletterRegistry([POSTAL, KIOSK, FRAME, COURIER, PARCEL]);

/** What newsletter.js exports. */
interface Runtime {
  NEWSLETTER_ASKS: boolean;
  newsletterDestination(provider: unknown, settings: Record<string, unknown>): NewsletterDestination | null;
  newsletterNames(destination: NewsletterDestination | null, keys: string[], types: string[]): string[];
  newsletterPost(destination: NewsletterDestination | null): { method: string; action: string } | null;
  newsletterPreviewNote(destination: NewsletterDestination | null): string;
  newsletterReports(destination: NewsletterDestination | null, response: unknown): boolean;
}
const load = async (source: string): Promise<Runtime> =>
  (await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`)) as Runtime;

/** The Signup form as a version taking the fixture providers would be: its menu lists them, it has their settings, and its code imports the runtime. */
function offering(def: ComponentDefinition, providers: readonly NewsletterProvider[] = FIXTURES.providers): ComponentDefinition {
  const menu = def.properties.provider as EnumProp;
  return {
    ...def,
    source: `${NEWSLETTER_IMPORT}\n${NEWSLETTER_FORM_IMPORT}\n${def.source ?? ''}`,
    properties: {
      ...def.properties,
      provider: { ...menu, options: [...menu.options, ...providers.map((p) => ({ value: p.id, label: p.label }))] },
      ...Object.fromEntries(
        providers.flatMap((p) => p.settings.map((s) => [s.prop, { type: 'string' as const, label: s.label, default: '' }]))
      )
    }
  };
}

/** A business site whose Signup form takes the fixture providers, with a placement on Home for each of `placements`. */
function site(...placements: Array<Record<string, unknown>>) {
  const s: ProjectState = createStarterState('business', 'Studio', false);
  const id = installComponent(s, 'block.signup');
  s.components[id] = offering(s.components[id]);
  const home = s.pages[s.site.homePageId];
  const nodes = placements.map((props) => {
    const node = makeInstance(s.components[id], props);
    home.nodes[node.id] = node;
    home.rootIds.push(node.id);
    return node;
  });
  return { s, def: s.components[id], nodes };
}

const NAMED = [
  { id: 'item-0', label: 'Name', name: 'name', type: 'text' },
  { id: 'item-1', label: 'Email', name: 'email', type: 'email', required: true },
  { id: 'item-2', label: 'Message', name: '', type: 'textarea' }
];

describe('the website’s newsletter runtime', () => {
  it('looks a form’s destination up by its provider and settings, as the editor read them', async () => {
    const { s } = site(
      { provider: 'postal', postalUsername: ' Acme ' },
      { provider: 'postal', postalUsername: 'https://postal.example/subscribe/beta', postalTag: 'spring' },
      { provider: 'kiosk', kioskPage: 'https://acme.kiosk.example/join' },
      { provider: 'endpoint', endpoint: 'https://formspree.io/f/abc' },
      { provider: 'postal', postalUsername: 'not a name' }
    );
    const r = await load(newsletterJs(s, false, FIXTURES));
    // The settings as the form holds them (spaces trimmed), whatever the provider read them as.
    expect(r.newsletterDestination('postal', { postalUsername: ' Acme ', postalTag: '' })).toEqual({
      provider: 'postal',
      label: 'Postal',
      mode: 'native-post',
      action: 'https://postal.example/subscribe/acme?list=main',
      names: { email: 'EMAIL', name: 'fields[first_name]' },
      hidden: { embed: '1', b_acme: '' },
      confirmsDelivery: false
    });
    // Two placements of one provider send to their own lists, each with its own hidden inputs.
    expect(
      r.newsletterDestination('postal', { postalUsername: 'https://postal.example/subscribe/beta', postalTag: 'spring' })
    ).toMatchObject({
      action: 'https://postal.example/subscribe/beta?list=main',
      hidden: { embed: '1', b_beta: '', tag: 'spring' }
    });
    expect(r.newsletterDestination('kiosk', { kioskPage: 'https://acme.kiosk.example/join' })).toEqual({
      provider: 'kiosk',
      label: 'Kiosk',
      mode: 'provider-form',
      form: { kind: 'hosted', url: 'https://acme.kiosk.example/join' },
      confirmsDelivery: false
    });
    // Settings that make nothing, settings no form of the site has, a form service and anything else find none.
    expect(r.newsletterDestination('postal', { postalUsername: 'not a name' })).toBeNull();
    expect(r.newsletterDestination('postal', { postalUsername: 'someone-else' })).toBeNull();
    expect(r.newsletterDestination('postal', { postalUsername: 'acme', postalTag: 'other' })).toBeNull();
    for (const provider of ['endpoint', 'netlify', '__proto__', 'constructor', undefined, 42])
      expect(r.newsletterDestination(provider, { postalUsername: 'acme' })).toBeNull();
    expect(r.newsletterDestination('postal', null as never)).toBeNull();
    // A setting that isn't text makes no destination, as the editor reads it, though its text would.
    const { s: numbered } = site({ provider: 'postal', postalUsername: '42' });
    const n = await load(newsletterJs(numbered, false, FIXTURES));
    expect(n.newsletterDestination('postal', { postalUsername: '42' })).toMatchObject({
      action: 'https://postal.example/subscribe/42?list=main'
    });
    expect(n.newsletterDestination('postal', { postalUsername: 42 })).toBeNull();
    expect(n.newsletterDestination('postal', { postalUsername: ['42'] })).toBeNull();
  });

  it('posts the email address and name under the provider’s names, with its hidden inputs, as a plain HTML form', async () => {
    const { s } = site({ provider: 'postal', postalUsername: 'acme' });
    const r = await load(newsletterJs(s, false, FIXTURES));
    const to = r.newsletterDestination('postal', { postalUsername: 'acme' });
    expect(r.newsletterPost(to)).toEqual({ method: 'POST', action: 'https://postal.example/subscribe/acme?list=main' });
    expect(r.newsletterNames(to, ['name', 'email', 'message'], ['text', 'email', 'textarea'])).toEqual([
      'fields[first_name]',
      'EMAIL',
      'message'
    ]);
    // The first Email field is the address; a second keeps its own key, and so does a "name" field that is the Email field.
    expect(r.newsletterNames(to, ['work', 'home'], ['email', 'email'])).toEqual(['EMAIL', 'home']);
    expect(r.newsletterNames(to, ['name'], ['email'])).toEqual(['EMAIL']);
    // A form service, or a provider's own form, sends its fields as they are, if at all.
    expect(r.newsletterNames(null, ['name', 'email'], ['text', 'email'])).toEqual(['name', 'email']);
    expect(r.newsletterPost(null)).toBeNull();
    // A provider that takes no name leaves the name field's key.
    const { s: c } = site({ provider: 'courier', courierList: 'acme' });
    const courier = await load(newsletterJs(c, false, FIXTURES));
    const list = courier.newsletterDestination('courier', { courierList: 'acme' });
    expect(courier.newsletterNames(list, ['name', 'email'], ['text', 'email'])).toEqual(['name', 'email']);
    // A form the page sends itself never posts as an HTML form.
    expect(courier.newsletterPost(list)).toBeNull();
  });

  it('names the fields exactly as the editor’s checks do', async () => {
    const { s } = site({ provider: 'postal', postalUsername: 'acme' });
    const r = await load(newsletterJs(s, false, FIXTURES));
    const to = r.newsletterDestination('postal', { postalUsername: 'acme' })!;
    const lists = [
      NAMED,
      [{ label: 'Email', type: 'email' }],
      [
        { label: 'Name', type: 'email' },
        { label: 'Name', type: 'text' }
      ],
      [
        { label: 'Phone', type: 'tel' },
        { label: 'Your name', name: 'name', type: 'text' },
        { label: 'Email', type: 'email' }
      ],
      [{ label: 'Note', type: 'text' }]
    ];
    if (to.mode === 'provider-form') throw new Error('Postal posts its form');
    for (const fields of lists)
      expect(
        r.newsletterNames(
          to,
          fields.map((f, i) => formFieldKey(f, i)),
          fields.map((f) => f.type)
        )
      ).toEqual(newsletterFieldNames(to.names, to.hidden, fields).sent);
  });

  it('reports a sign-up to the site’s analytics only where the page read the provider take it', async () => {
    const { s } = site(
      { provider: 'postal', postalUsername: 'acme' },
      { provider: 'kiosk', kioskPage: 'https://acme.kiosk.example/join' },
      { provider: 'courier', courierList: 'acme' },
      { provider: 'parcel', parcelList: 'acme' }
    );
    const r = await load(newsletterJs(s, false, FIXTURES));
    const ok = new Response('{}', { status: 200 });
    const posted = r.newsletterDestination('postal', { postalUsername: 'acme' });
    const hosted = r.newsletterDestination('kiosk', { kioskPage: 'https://acme.kiosk.example/join' });
    const fetched = r.newsletterDestination('courier', { courierList: 'acme' });
    // A native post's answer is the provider's own page, and a provider's own form never answers the page at all.
    expect(r.newsletterReports(posted, ok)).toBe(false);
    expect(r.newsletterReports(posted, { ok: true, type: 'basic' })).toBe(false);
    expect(r.newsletterReports(hosted, ok)).toBe(false);
    // One the page sends itself counts only an answer it could read, saying the provider took it.
    expect(r.newsletterReports(fetched, ok)).toBe(true);
    expect(r.newsletterReports(fetched, new Response('', { status: 422 }))).toBe(false);
    expect(r.newsletterReports(fetched, { ok: true, type: 'opaque' })).toBe(false);
    expect(r.newsletterReports(fetched, undefined)).toBe(false);
    expect(r.newsletterReports(null, ok)).toBe(false);
    // Nor one whose provider's answer never says it took the sign-up, however it reads.
    const parcel = r.newsletterDestination('parcel', { parcelList: 'acme' });
    expect(parcel).toMatchObject({ mode: 'fetch', confirmsDelivery: false });
    expect(r.newsletterReports(parcel, ok)).toBe(false);
    // Only what the page sent itself counts, whatever a destination claims.
    expect(r.newsletterReports({ ...posted!, confirmsDelivery: true } as never, ok)).toBe(false);
    // A provider's own form is neither posted nor sent field by field.
    expect(r.newsletterPost(hosted)).toBeNull();
    expect(r.newsletterNames(hosted, ['name', 'email'], ['text', 'email'])).toEqual(['name', 'email']);
  });

  it('never posts to a provider from the editor’s preview, and says what the published site would do instead', async () => {
    const { s } = site({ provider: 'postal', postalUsername: 'acme' }, { provider: 'kiosk', kioskPage: 'https://acme.kiosk.example/join' });
    const site_ = await load(newsletterJs(s, false, FIXTURES));
    const editor = await load(newsletterJs(s, true, FIXTURES));
    const to = editor.newsletterDestination('postal', { postalUsername: 'acme' });
    // The same destinations and names: the form looks connected in the preview as on the site.
    expect(to).toEqual(site_.newsletterDestination('postal', { postalUsername: 'acme' }));
    expect(editor.newsletterNames(to, ['email'], ['email'])).toEqual(['EMAIL']);
    expect(editor.newsletterPost(to)).toBeNull();
    expect(editor.newsletterPreviewNote(to)).toBe(
      'The published site sends this sign-up to Postal at postal.example, whose own page then answers the visitor. The editor’s preview doesn’t send it.'
    );
    expect(editor.newsletterPreviewNote(editor.newsletterDestination('kiosk', { kioskPage: 'https://acme.kiosk.example/join' }))).toBe('');
    expect(site_.newsletterPreviewNote(to)).toBe('');
  });

  it('finds the destination of a form whose settings each placement of its design gives', async () => {
    const s: ProjectState = createStarterState('business', 'Studio', false);
    const id = installComponent(s, 'block.signup');
    s.components[id] = offering(s.components[id]);
    const card = projectDesign(s, {
      componentId: 'project.signup-card',
      name: 'Signup card',
      properties: { list: P.str('List', '') },
      parts: { root: { nodeId: 'root', label: 'Card' } },
      build: (b) => b.el('root', 'section', { name: 'Card' }, [])
    });
    const inner = makeInstance(s.components[id], { provider: 'postal', postalUsername: { $prop: 'list' } });
    card.tree!.nodes[inner.id] = inner;
    (card.tree!.nodes[card.tree!.rootIds[0]] as { children: string[] }).children.push(inner.id);
    const home = s.pages[s.site.homePageId];
    for (const list of ['alpha', 'beta']) {
      const node = makeInstance(card, { list });
      home.nodes[node.id] = node;
      home.rootIds.push(node.id);
    }
    expect(findNewsletters(s, FIXTURES).map(([key]) => key)).toEqual([
      newsletterKey('postal', ['alpha', '']),
      newsletterKey('postal', ['beta', ''])
    ]);
    const r = await load(newsletterJs(s, false, FIXTURES));
    expect(r.newsletterDestination('postal', { postalUsername: 'beta' })).toMatchObject({
      action: 'https://postal.example/subscribe/beta?list=main'
    });
    // One inside a page's list of a collection's entries counts, whatever its rows.
    const loop: RepeatNode = { id: 'loop', kind: 'repeat', list: { $query: { collectionId: 'posts' } }, children: [] };
    home.nodes[loop.id] = loop;
    home.rootIds.push(loop.id);
    const looped = makeInstance(card, { list: 'gamma' });
    home.nodes[looped.id] = looped;
    loop.children.push(looped.id);
    expect(findNewsletters(s, FIXTURES).map(([key]) => key)).toContain(newsletterKey('postal', ['gamma', '']));
  });

  it('holds what the sample settings of a form shown on its own make, for Component Studio’s preview', async () => {
    const { s, def } = site();
    // Not placed anywhere: the preview's own placement, and a design's placement of the form inside it.
    const shown = makeInstance(def, { provider: 'postal', postalUsername: 'sample' });
    expect(findNewsletters(s, FIXTURES).map(([key]) => key)).toEqual([]);
    const r = await load(newsletterJs(s, true, FIXTURES, shown));
    expect(r.newsletterDestination('postal', { postalUsername: 'sample' })).toMatchObject({
      action: 'https://postal.example/subscribe/sample?list=main'
    });
    const card = projectDesign(s, {
      componentId: 'project.signup-card',
      name: 'Signup card',
      properties: { list: P.str('List', '') },
      parts: { root: { nodeId: 'root', label: 'Card' } },
      build: (b) => b.el('root', 'section', { name: 'Card' }, [])
    });
    const inner = makeInstance(def, { provider: 'postal', postalUsername: { $prop: 'list' } });
    card.tree!.nodes[inner.id] = inner;
    (card.tree!.nodes[card.tree!.rootIds[0]] as { children: string[] }).children.push(inner.id);
    const sample = await load(newsletterJs(s, true, FIXTURES, makeInstance(card, { list: 'studio' })));
    expect(sample.newsletterDestination('postal', { postalUsername: 'studio' })).toMatchObject({
      action: 'https://postal.example/subscribe/studio?list=main'
    });
  });

  it('holds what a form design’s own settings make, for a placement without its own and for the design itself', async () => {
    const { s, def, nodes } = site({ provider: 'postal' });
    // A placement stored without the setting sends with the design's default.
    delete (nodes[0].props as Record<string, unknown>).postalUsername;
    (def.properties.postalUsername as { default: string }).default = 'house';
    const r = await load(newsletterJs(s, false, FIXTURES));
    expect(r.newsletterDestination('postal', { postalUsername: 'house' })).toMatchObject({
      action: 'https://postal.example/subscribe/house?list=main'
    });
    // A design whose own defaults choose a provider and make a destination, as it shows on its own in Component Studio.
    (def.properties.provider as { default: string }).default = 'kiosk';
    (def.properties.kioskPage as { default: string }).default = 'https://studio.kiosk.example/join';
    const own = await load(newsletterJs(s, false, FIXTURES));
    expect(own.newsletterDestination('kiosk', { kioskPage: 'https://studio.kiosk.example/join' })).toMatchObject({ mode: 'provider-form' });
  });

  it('is written into the website only where a form of the site imports it, and the provider’s form only where one shows it', () => {
    const runtime = `${RUNTIME_DIR}/${NEWSLETTER_RUNTIME_FILE}`;
    const form = `${RUNTIME_DIR}/${NEWSLETTER_FORM_FILE}`;
    // Foundation's Signup form as it ships imports neither.
    for (const instrument of [false, true]) {
      const files = generateLibrary(createStarterState('business', 'Studio', false), { instrument });
      expect(files.has(runtime) || files.has(form)).toBe(false);
    }
    const { s, def } = site();
    const files = generateLibrary(s);
    expect(files.get(runtime)).toContain('export function newsletterDestination(provider, settings)');
    expect(files.get(form)).toContain('<iframe');
    const editor = generateLibrary(s, { instrument: true });
    expect(editor.get(runtime)).toContain('export function newsletterPost() {');
    expect(editor.get(form)).not.toContain('<iframe');
    def.source = def.source!.replace(NEWSLETTER_FORM_IMPORT, '');
    const posting = generateLibrary(s);
    expect([posting.has(runtime), posting.has(form)]).toEqual([true, false]);
  });

  it('counts a provider’s embedded form among what waits for consent, by the site it loads from', () => {
    const { s } = site(
      { provider: 'frame', frameForm: 'https://embeds.frame.example/f/1' },
      { provider: 'frame', frameForm: 'https://embeds.frame.example/f/2' },
      { provider: 'kiosk', kioskPage: 'https://acme.kiosk.example/join' },
      { provider: 'postal', postalUsername: 'acme' }
    );
    // A link to a provider's page and a native post load nothing into the site.
    expect(newsletterEmbedHosts(s, FIXTURES)).toEqual(['embeds.frame.example']);
    expect(newsletterEmbedHosts(createStarterState('business', 'Studio', false), FIXTURES)).toEqual([]);
    // A new site to load from asks again.
    expect(consentPolicy('', false, [], [], ['embeds.frame.example'])).not.toBe(consentPolicy('', false, [], []));
    expect(consentPolicy('', false, [], [], ['embeds.frame.example'])).not.toBe(consentPolicy('', false, [], ['embeds.frame.example']));
  });
});

describe('a newsletter provider’s own form on the page', () => {
  const words = {
    embedShow: 'Show content',
    embedFrom: 'Content from {host}',
    embedLoads: 'Loads from {host}',
    embedOpen: 'Open on {host}',
    embedConsent: 'This content loads from {host}.',
    consentSettings: 'Privacy settings'
  };
  /** The component rendered on the server, as SvelteKit renders it before the page runs, with its two imports stood in for. */
  async function rendered(instrument: boolean, props: Record<string, unknown>): Promise<string> {
    mkdirSync(join(process.cwd(), '.tmp'), { recursive: true });
    const dir = mkdtempSync(join(process.cwd(), '.tmp', 'so-newsletter-'));
    try {
      writeFileSync(join(dir, NEWSLETTER_RUNTIME_FILE), 'export const NEWSLETTER_ASKS = true;\n');
      writeFileSync(
        join(dir, 'visitor-text.js'),
        `export const fill = (t, o) => t.replace(/\\{(\\w+)\\}/g, (_, k) => o[k] ?? '');\nexport const visitorText = () => () => (${JSON.stringify(words)});\n`
      );
      const file = join(dir, 'NewsletterForm.js');
      writeFileSync(file, compile(newsletterFormSvelte(instrument), { filename: NEWSLETTER_FORM_FILE, generate: 'server' }).js.code);
      const { default: Form } = (await import(pathToFileURL(file).href)) as {
        default: import('svelte').Component<Record<string, unknown>>;
      };
      return render(Form, { props }).body;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const hosted = {
    provider: 'kiosk',
    label: 'Kiosk',
    mode: 'provider-form',
    form: { kind: 'hosted', url: 'https://acme.kiosk.example/join' },
    confirmsDelivery: false
  };
  const embedded = { ...hosted, provider: 'frame', label: 'Frame', form: { kind: 'embed', url: 'https://embeds.frame.example/f/1' } };

  it('compiles for the website and the editor', () => {
    for (const instrument of [false, true])
      for (const generate of ['client', 'server'] as const)
        expect(() => compile(newsletterFormSvelte(instrument), { filename: NEWSLETTER_FORM_FILE, generate, runes: true })).not.toThrow();
  });

  it('links to the provider’s own page with the form’s button words and classes', async () => {
    for (const instrument of [false, true])
      expect(await rendered(instrument, { destination: hosted, label: 'Join the list', class: 'so-btn so-btn--primary' })).toMatch(
        /<a class="so-btn so-btn--primary[^"]*" href="https:\/\/acme\.kiosk\.example\/join">Join the list<\/a>/
      );
  });

  it('frames nothing from the provider before the page runs, or in the editor', async () => {
    const site_ = await rendered(false, { destination: embedded, title: 'Our newsletter' });
    expect(site_).not.toContain('<iframe');
    expect(site_).toMatch(
      /<a class="so-newsletter__show[^"]*" href="https:\/\/embeds\.frame\.example\/f\/1" rel="noopener">Open on embeds\.frame\.example<\/a>/
    );
    const editor = await rendered(true, { destination: embedded });
    expect(editor).not.toContain('<iframe');
    expect(editor).not.toContain('href=');
    expect(editor).toContain('Frame’s sign-up form loads from embeds.frame.example here on your published site.');
    // A destination that is no provider's own form shows nothing.
    expect(await rendered(false, { destination: null })).not.toMatch(/<a|<iframe|so-newsletter/);
  });

  it('loads the frame only once the visitor presses Show, after their yes on a site that asks, and forgets it when they withdraw', () => {
    const source = newsletterFormSvelte(false);
    expect(source).toContain("consented = document.documentElement.getAttribute('data-so-consent-analytics') === 'accept'");
    expect(source).toMatch(/if \(!consented\) shown = '';/);
    expect(source).toContain("document.removeEventListener('so-consent-choice', heard)");
    expect(source).toContain(
      'const loads = $derived(mounted && consented && !!form && failed !== showing && (!clickToLoad || shown === showing));'
    );
    expect(source).toMatch(
      /<iframe [^>]*sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"/
    );
  });
});
