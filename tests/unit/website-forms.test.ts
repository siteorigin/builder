/**
 * Forms that won't work on the chosen host (#2657): the readiness area names each form whose service can't take its
 * messages where the site is published (Netlify Forms anywhere but Netlify), leading to its choice of service, and a
 * publish's receipt asks for a test inquiry from the pages of the forms new or changed since the last one.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, NodeTree, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { websiteFormNotes } from '@pipeline/validate';
import {
  formPageAt,
  formPrint,
  formServiceHostWarning,
  formTestPage,
  formTestPages,
  hostFormNotes,
  websiteForms,
  withHostFormNotes,
  type WebsiteForm
} from '@pipeline/website-forms';
import { publishedState } from '@engine/published-state';
import { formDestinationField, noteState } from '../../src/renderer/src/lib/destinations';
import { receiptFormsOk } from '../../src/main/hosting/binding';
import { formTestLine } from '../../src/renderer/src/lib/form-tests';

const NETLIFY = { provider: 'netlify', formName: 'enquiries' };
const ENDPOINT = { provider: 'endpoint', endpoint: 'https://forms.example.com/f/abc' };

/** A blank site with a Lookbook page holding one contact form with `props`. */
function lookbook(props: Record<string, unknown>): { s: ProjectState; node: InstanceNode } {
  const s = applyOperations(createStarterState('blank', 'Test Studio', false), [
    { type: 'page.create', pageId: 'pg_lookbook', title: 'Lookbook', route: '/lookbook/' }
  ]).state;
  return { s, node: place(s, s.pages.pg_lookbook, props) };
}

function place(s: ProjectState, tree: NodeTree, props: Record<string, unknown>): InstanceNode {
  const def = s.components[installComponent(s, 'contact.form')];
  const node = makeInstance(def, props);
  tree.nodes[node.id] = node;
  tree.rootIds.push(node.id);
  return node;
}

const prints = (s: ProjectState) => websiteForms(publishedState(s)).map((form) => ({ form, print: formPrint(form) }));
const before = (s: ProjectState) => Object.fromEntries(prints(s).map(({ form, print }) => [form.key, print]));

describe('a form whose service can’t work on the bound host', () => {
  it.each(['cloudflare', 'vercel'] as const)('is named on %s, leading to its choice of service', (host) => {
    const { s, node } = lookbook(NETLIFY);
    const name = host === 'cloudflare' ? 'Cloudflare' : 'Vercel';
    expect(hostFormNotes(s, host)).toEqual([
      {
        message: `Lookbook: the contact form “enquiries” sends to Netlify Forms, which only takes messages for a site hosted on Netlify, so visitors’ messages won’t reach you on ${name}. Choose another form service in its settings.`,
        destination: { kind: 'form', owner: { kind: 'page', id: 'pg_lookbook' }, nodeId: node.id, setting: 'service' }
      }
    ]);
  });

  it('names the author’s own web server as theirs, leading to its choice of service', () => {
    const { s, node } = lookbook(NETLIFY);
    expect(hostFormNotes(s, 'web-server')).toEqual([
      {
        message:
          'Lookbook: the contact form “enquiries” sends to Netlify Forms, which only takes messages for a site hosted on Netlify, so visitors’ messages won’t reach you on your web server. Choose another form service in its settings.',
        destination: { kind: 'form', owner: { kind: 'page', id: 'pg_lookbook' }, nodeId: node.id, setting: 'service' }
      }
    ]);
  });

  it('is fine on Netlify, and says nothing without a target', () => {
    const { s } = lookbook(NETLIFY);
    expect(hostFormNotes(s, 'netlify')).toEqual([]);
    expect(hostFormNotes(s, null)).toEqual([]);
    expect(hostFormNotes(s, undefined)).toEqual([]);
  });

  it.each(['netlify', 'cloudflare', 'vercel'] as const)('says nothing of a form posting to an endpoint of its own on %s', (host) => {
    const { s } = lookbook(ENDPOINT);
    expect(hostFormNotes(s, host)).toEqual([]);
  });

  it('leaves out a form on a draft page, which the website leaves out', () => {
    const { s } = lookbook(NETLIFY);
    const draft = applyOperations(s, [{ type: 'page.update', pageId: 'pg_lookbook', draft: true }]).state;
    expect(hostFormNotes(draft, 'cloudflare')).toEqual([]);
  });

  it('names a form in the shared header by where it is', () => {
    const s = createStarterState('blank', 'Test Studio', false);
    place(s, s.site.shell.header, NETLIFY);
    expect(hostFormNotes(s, 'vercel').map((n) => n.message)).toEqual([
      expect.stringMatching(/^Header: the contact form “enquiries” sends to Netlify Forms/)
    ]);
  });

  it('is said once with the forms visitors can’t send: as the host’s, whose fix is another service', () => {
    // A Netlify form with no name yet is not connected either: its fix there (a form name) would not help on Cloudflare.
    const { s, node } = lookbook({ provider: 'netlify', formName: '' });
    const unsent = websiteFormNotes(s);
    expect(unsent.map((n) => n.destination?.kind === 'form' && n.destination.nodeId)).toContain(node.id);
    const host = hostFormNotes(s, 'cloudflare');
    expect(host).toHaveLength(1);
    expect(host[0].message).toMatch(/^Lookbook: the contact form sends to Netlify Forms/);
    const both = withHostFormNotes(unsent, host);
    expect(both.filter((n) => n.destination?.kind === 'form' && n.destination.nodeId === node.id)).toEqual(host);
    // On Netlify, the form name is what it needs.
    expect(withHostFormNotes(unsent, hostFormNotes(s, 'netlify'))).toEqual(unsent);
  });

  it('stays open on a receipt until the form sends with another service', () => {
    const { s, node } = lookbook(NETLIFY);
    const [note] = hostFormNotes(s, 'cloudflare');
    expect(noteState(s, note, websiteFormNotes(s))).toBe('open');
    const owner = { kind: 'page' as const, id: 'pg_lookbook' };
    // Another service with nothing set for it can't send either.
    const moved = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: node.id, prop: 'provider', value: 'endpoint' }]).state;
    expect(noteState(moved, note, websiteFormNotes(moved))).toBe('open');
    const connected = applyOperations(moved, [
      { type: 'instance.setProp', owner, nodeId: node.id, prop: 'endpoint', value: ENDPOINT.endpoint }
    ]).state;
    expect(noteState(connected, note, websiteFormNotes(connected))).toBe('fixed');
  });

  it('keeps an earlier receipt’s note open when its check is turned off since, and leaves it out of new notes (#4553)', () => {
    const { s, node } = lookbook({ provider: 'endpoint', endpoint: '' });
    const [note] = websiteFormNotes(s);
    expect(note.destination).toMatchObject({ kind: 'form', nodeId: node.id, setting: 'connection' });
    const off = applyOperations(s, [{ type: 'health.setRule', code: 'FORM_UNCONNECTED', level: 'off' }]).state;
    expect(websiteFormNotes(off, { ruled: true })).toEqual([]);
    // Turning the check off fixed nothing: the receipt still says the form sends nowhere, and leads to it.
    expect(websiteFormNotes(off)).toEqual([note]);
    expect(noteState(off, note, websiteFormNotes(off))).toBe('open');
  });

  it('opens the form’s Form service setting', () => {
    const { s, node } = lookbook(NETLIFY);
    const dest = hostFormNotes(s, 'cloudflare')[0].destination!;
    if (dest.kind !== 'form') throw new Error('not a form');
    expect(formDestinationField(s, dest)).toEqual({ prop: 'provider', label: s.components[node.definitionId].properties.provider.label });
  });
});

describe('the warning under a form’s Form service menu (#2989)', () => {
  const form = (props: Record<string, unknown>) => {
    const { s, node } = lookbook(props);
    return { def: s.components[node.definitionId], props: node.props };
  };

  it.each([
    ['cloudflare', 'Cloudflare'],
    ['vercel', 'Vercel'],
    ['web-server', 'your web server']
  ] as const)('names %s, where Netlify Forms can’t take messages', (host, name) => {
    expect(formServiceHostWarning(form(NETLIFY), host)).toBe(
      `This site publishes to ${name}. Netlify Forms can’t receive messages here, so visitors’ messages won’t reach you. Choose another form service.`
    );
  });

  it('says nothing on Netlify, or with no host chosen yet', () => {
    expect(formServiceHostWarning(form(NETLIFY), 'netlify')).toBeUndefined();
    expect(formServiceHostWarning(form(NETLIFY), null)).toBeUndefined();
    expect(formServiceHostWarning(form(NETLIFY), undefined)).toBeUndefined();
  });

  it.each(['netlify', 'cloudflare', 'vercel', 'web-server'] as const)(
    'says nothing of a form that sends with another service on %s',
    (host) => {
      expect(formServiceHostWarning(form(ENDPOINT), host)).toBeUndefined();
      expect(formServiceHostWarning(form({ provider: 'web3forms', accessKey: 'k' }), host)).toBeUndefined();
    }
  );

  it('follows the host as it changes: a site moved off Netlify, then back', () => {
    const f = form(NETLIFY);
    expect([undefined, 'netlify', 'cloudflare', 'netlify'].map((host) => !!formServiceHostWarning(f, host))).toEqual([
      false,
      false,
      true,
      false
    ]);
  });

  it('labels the menu’s Netlify Forms with where it works, still a choice', () => {
    const { s, node } = lookbook(NETLIFY);
    const schema = s.components[node.definitionId].properties.provider;
    expect(schema.type === 'enum' && schema.options.find((o) => o.value === 'netlify')?.label).toBe('Netlify Forms (Netlify hosting only)');
  });
});

describe('the receipt’s test inquiry', () => {
  it('names the page of every form that can send on a first publish', () => {
    const { s } = lookbook(ENDPOINT);
    expect(formTestPages(prints(s), null, 'cloudflare', s.site)).toEqual([{ page: 'Lookbook (/lookbook/)', form: 'contact' }]);
    // Netlify Forms sends on Netlify alone.
    const netlify = lookbook(NETLIFY).s;
    expect(formTestPages(prints(netlify), null, 'netlify', netlify.site)).toEqual([{ page: 'Lookbook (/lookbook/)', form: 'contact' }]);
    expect(formTestPages(prints(netlify), null, 'cloudflare', netlify.site)).toEqual([]);
  });

  it('says nothing when no form changed since the last publish, and names the page again once one did', () => {
    const { s, node } = lookbook(ENDPOINT);
    const last = before(s);
    expect(formTestPages(prints(s), last, 'vercel', s.site)).toEqual([]);
    const changed = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: 'pg_lookbook' },
        nodeId: node.id,
        prop: 'endpoint',
        value: 'https://forms.example.com/f/new'
      }
    ]).state;
    expect(formTestPages(prints(changed), last, 'vercel', changed.site)).toEqual([{ page: 'Lookbook (/lookbook/)', form: 'contact' }]);
    // A form added elsewhere is new: only its page is named.
    const added = applyOperations(s, [{ type: 'page.create', pageId: 'pg_quote', title: 'Quote', route: '/quote/' }]).state;
    place(added, added.pages.pg_quote, ENDPOINT);
    expect(formTestPages(prints(added), last, 'vercel', added.site)).toEqual([{ page: 'Quote (/quote/)', form: 'contact' }]);
  });

  it('leaves out a form that can’t send yet, and names a header form by a page that shows it', () => {
    const s = createStarterState('blank', 'Test Studio', false);
    place(s, s.site.shell.header, ENDPOINT);
    const home = s.pages[s.site.homePageId];
    expect(formTestPages(prints(s), null, 'netlify', s.site)).toEqual([
      { page: `the header on ${home.title} (${home.route})`, form: 'contact' }
    ]);
    const { s: unsent } = lookbook({ provider: 'endpoint', endpoint: '' });
    expect(formTestPages(prints(unsent), null, 'netlify', unsent.site)).toEqual([]);
  });

  it('leaves out a connected form that still refuses to send: two fields sent under one name', () => {
    const { s, node } = lookbook(ENDPOINT);
    const fields = s.components[node.definitionId].properties.fields.default as Array<Record<string, unknown>>;
    expect(fields.length).toBeGreaterThan(0);
    node.props.fields = [...fields, { ...fields[0], id: 'twin' }];
    expect(formTestPages(prints(s), null, 'netlify', s.site)).toEqual([]);
  });

  it('keeps a fingerprint the same whatever order the settings are in', () => {
    const { s } = lookbook(ENDPOINT);
    const [form] = websiteForms(publishedState(s));
    const reordered: WebsiteForm = { ...form, props: Object.fromEntries(Object.entries(form.props).reverse()) };
    expect(formPrint(reordered)).toBe(formPrint(form));
  });

  it('opens one form’s page from a first publish’s next steps: a contact form before a signup form (#3526)', () => {
    const LIVE = 'https://studio.netlify.app/';
    const at = (title: string, route: string, form: 'contact' | 'signup' = 'contact') => ({
      form,
      title,
      url: `https://studio.netlify.app${route}`
    });
    const { s } = lookbook(ENDPOINT);
    expect(formTestPage(prints(s), null, 'netlify', s.site, LIVE)).toEqual(at('Lookbook', '/lookbook/'));
    // Only forms that can send on the host: Netlify Forms on Cloudflare reaches no one.
    const netlify = lookbook(NETLIFY).s;
    expect(formTestPage(prints(netlify), null, 'cloudflare', netlify.site, LIVE)).toBeNull();
    expect(formTestPage(prints(netlify), null, 'netlify', netlify.site, LIVE)).toEqual(at('Lookbook', '/lookbook/'));
    // A signup form on a page before it: the contact form's page is still the one opened.
    const both = applyOperations(s, [{ type: 'page.create', pageId: 'pg_news', title: 'News', route: '/news/' }]).state;
    const signup = makeInstance(both.components[installComponent(both, 'block.signup')], ENDPOINT);
    both.pages.pg_news.nodes[signup.id] = signup;
    both.pages.pg_news.rootIds.push(signup.id);
    both.site.pageOrder = ['pg_news', ...both.site.pageOrder.filter((id) => id !== 'pg_news')];
    expect(formTestPage(prints(both), null, 'netlify', both.site, LIVE)).toEqual(at('Lookbook', '/lookbook/'));
    // With the contact form unable to send, the signup form's page, called by its own kind.
    const lookbookForm = prints(both).find(({ form }) => form.page.startsWith('Lookbook'))!.form;
    (both.pages.pg_lookbook.nodes[lookbookForm.nodeId] as InstanceNode).props.endpoint = '';
    expect(formTestPage(prints(both), null, 'netlify', both.site, LIVE)).toEqual(at('News', '/news/', 'signup'));
    // None that can send: no page.
    const { s: unsent } = lookbook({ provider: 'endpoint', endpoint: '' });
    expect(formTestPage(prints(unsent), null, 'netlify', unsent.site, LIVE)).toBeNull();
    // A header form is tested from the first page that shows it, here Home, the live site's own address: no step.
    const header = createStarterState('blank', 'Test Studio', false);
    place(header, header.site.shell.header, ENDPOINT);
    expect(formTestPage(prints(header), null, 'netlify', header.site, LIVE)).toBeNull();
    // A form on Home ahead of one on Contact: Contact's page, not none (Home is what Open live site opens).
    const home = createStarterState('blank', 'Test Studio', false);
    place(home, home.pages[home.site.homePageId], ENDPOINT);
    const withContact = applyOperations(home, [{ type: 'page.create', pageId: 'pg_contact', title: 'Contact', route: '/contact/' }]).state;
    place(withContact, withContact.pages.pg_contact, ENDPOINT);
    expect(prints(withContact).map(({ form }) => form.page)).toEqual([expect.stringContaining('(/)'), 'Contact (/contact/)']);
    expect(formTestPage(prints(withContact), null, 'netlify', withContact.site, LIVE)).toEqual(at('Contact', '/contact/'));
  });

  it('puts the form’s page on the live site, and leaves out the live site’s own address (#3526)', () => {
    const page = { form: 'contact' as const, title: 'Contact', route: '/contact/' };
    const site = (baseUrl?: string) => ({ ...createStarterState('blank', 'Test Studio', false).site, baseUrl });
    expect(formPageAt(page, 'https://studio.netlify.app', site())).toEqual({
      form: 'contact',
      title: 'Contact',
      url: 'https://studio.netlify.app/contact/'
    });
    expect(formPageAt(page, 'https://studio.netlify.app/', site())).toEqual({
      form: 'contact',
      title: 'Contact',
      url: 'https://studio.netlify.app/contact/'
    });
    // Under the site's mount, once, whichever way the receipt's address ends.
    expect(formPageAt(page, 'https://example.com/studio', site('https://example.com/studio'))?.url).toBe(
      'https://example.com/studio/contact/'
    );
    expect(formPageAt(page, 'https://example.com/studio/', site('https://example.com/studio'))?.url).toBe(
      'https://example.com/studio/contact/'
    );
    // A route in another language, escaped as an address carries it.
    expect(formPageAt({ ...page, route: '/ja/お問い合わせ/' }, 'https://studio.netlify.app/', site())?.url).toBe(
      'https://studio.netlify.app/ja/%E3%81%8A%E5%95%8F%E3%81%84%E5%90%88%E3%82%8F%E3%81%9B/'
    );
    // Home is the live site's own address, which the receipt opens already.
    expect(formPageAt({ ...page, title: 'Home', route: '/' }, 'https://studio.netlify.app/', site())).toBeNull();
    expect(formPageAt({ ...page, title: 'Home', route: '/' }, 'https://example.com/studio', site('https://example.com/studio'))).toBeNull();
    expect(formPageAt(page, 'not an address', site())).toBeNull();
  });

  it('says where to send it from, each test called by its own form’s kind (#3679)', () => {
    const contact = (page: string) => ({ page, form: 'contact' as const });
    const signup = (page: string) => ({ page, form: 'signup' as const });
    expect(formTestLine([])).toBe('');
    expect(formTestLine([contact('Contact (/contact/)')])).toBe(
      'Send a test inquiry from Contact (/contact/) on the live site, and check that it reaches you.'
    );
    expect(formTestLine([signup('Newsletter (/news/)')])).toBe(
      'Send a test signup from Newsletter (/news/) on the live site, and check that it reaches you.'
    );
    expect(formTestLine([contact('Contact (/contact/)'), contact('Quote (/quote/)'), contact('the header on Home (/)')], true)).toBe(
      'Once the live site answers, send a test inquiry from Contact (/contact/), Quote (/quote/) and the header on Home (/) on the live site, and check that each reaches you.'
    );
    // Both kinds: inquiries first, then signups, each kind's pages in the website's order.
    expect(formTestLine([signup('Home (/)'), contact('Contact (/contact/)')])).toBe(
      'Send a test inquiry from Contact (/contact/) and a test signup from Home (/) on the live site, and check that each reaches you.'
    );
    // A kind from several pages: a comma before the next kind, so its "and" doesn't read as one more page.
    expect(formTestLine([signup('Home (/)'), contact('Contact (/contact/)'), signup('News (/news/)')], true)).toBe(
      'Once the live site answers, send a test inquiry from Contact (/contact/), and a test signup from Home (/) and News (/news/) on the live site, and check that each reaches you.'
    );
    // Pages kept in the website's order, not sorted, with the comma whichever kind lists several.
    expect(formTestLine([contact('Quote (/quote/)'), signup('Home (/)'), contact('Contact (/contact/)')])).toBe(
      'Send a test inquiry from Quote (/quote/) and Contact (/contact/), and a test signup from Home (/) on the live site, and check that each reaches you.'
    );
    // One page with both kinds: a test of each from it.
    expect(formTestLine([contact('Contact (/contact/)'), signup('Contact (/contact/)')])).toBe(
      'Send a test inquiry from Contact (/contact/) and a test signup from Contact (/contact/) on the live site, and check that each reaches you.'
    );
  });

  it('keeps each page’s form kind with it: a Journal site’s signup on Home and contact form on Contact (#3679)', () => {
    const s = createStarterState('journal', 'Test Studio', false);
    const [home, contact] = websiteForms(publishedState(s));
    expect([home.page, home.def.componentId, contact.page, contact.def.componentId]).toEqual([
      'Home (/)',
      'block.signup',
      'Contact (/contact/)',
      'contact.form'
    ]);
    const connect = (state: ProjectState, form: WebsiteForm, endpoint: string) =>
      applyOperations(state, [{ type: 'instance.setProp', owner: form.owner, nodeId: form.nodeId, prop: 'endpoint', value: endpoint }])
        .state;
    const last = before(s);
    const both = connect(connect(s, home, 'https://forms.example.com/f/home'), contact, 'https://forms.example.com/f/contact');
    const tests = formTestPages(prints(both), last, 'netlify', both.site);
    expect(tests).toEqual([
      { page: 'Home (/)', form: 'signup' },
      { page: 'Contact (/contact/)', form: 'contact' }
    ]);
    expect(formTestLine(tests)).toBe(
      'Send a test inquiry from Contact (/contact/) and a test signup from Home (/) on the live site, and check that each reaches you.'
    );
    // Only the signup form changed next: a test signup alone, though the site still shows a contact form.
    const signupOnly = connect(both, home, 'https://forms.example.com/f/home-2');
    const next = formTestPages(prints(signupOnly), before(both), 'netlify', signupOnly.site);
    expect(next).toEqual([{ page: 'Home (/)', form: 'signup' }]);
    expect(formTestLine(next)).toBe('Send a test signup from Home (/) on the live site, and check that it reaches you.');
  });

  it('names a page that shows both kinds once for each kind (#3679)', () => {
    const { s } = lookbook(ENDPOINT);
    const signup = makeInstance(s.components[installComponent(s, 'block.signup')], ENDPOINT);
    s.pages.pg_lookbook.nodes[signup.id] = signup;
    s.pages.pg_lookbook.rootIds.push(signup.id);
    // A second contact form there adds no test of its own.
    place(s, s.pages.pg_lookbook, { ...ENDPOINT, endpoint: 'https://forms.example.com/f/two' });
    expect(formTestPages(prints(s), null, 'netlify', s.site)).toEqual([
      { page: 'Lookbook (/lookbook/)', form: 'contact' },
      { page: 'Lookbook (/lookbook/)', form: 'signup' }
    ]);
  });

  it('is kept on the receipt as the app writes it', () => {
    expect(receiptFormsOk({})).toBe(true);
    const print = (i: number) => i.toString(16).padStart(16, '0');
    expect(receiptFormsOk({ [print(1)]: print(2) })).toBe(true);
    expect(receiptFormsOk({ [print(1)]: 'not-a-print' })).toBe(false);
    // A form's place is kept by its fingerprint, never as written, so the file stays small however long its IDs are.
    expect(receiptFormsOk({ 'page:pg_contact:n_1': print(2) })).toBe(false);
    expect(receiptFormsOk(Object.fromEntries(Array.from({ length: 500 }, (_, i) => [print(i), print(i)])))).toBe(true);
    expect(receiptFormsOk(Object.fromEntries(Array.from({ length: 501 }, (_, i) => [print(i), print(i)])))).toBe(false);
    expect(receiptFormsOk(undefined)).toBe(false);
  });
});
