/**
 * A new site started from a project (#2133): Duplicate project's second choice keeps the pages, designs and styles and
 * leaves out everything of the first client's: the site's name, public URL, publisher and their contact details,
 * analytics, verification, redirects and exported addresses, where its forms send, and the brief and to-do list.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, ListItem, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { clearFormDestinations, formDestinationProp, startFreshSite } from '@engine/fresh-site';
import { makeInstance } from '@engine/install';
import { SAMPLE_CONTACT } from '@shared/sample-contact';

const FORM = 'foundation.contact.form';
const SALES = 'https://forms.fernfield.example/sales';
const SUPPORT = 'https://forms.fernfield.example/support';
const DESK = 'https://forms.fernfield.example/desk';
const KEY = 'a1b2c3d4-fern-field-key';
const FLORIST = {
  kind: 'LocalBusiness',
  name: 'Fern & Field (Pty) Ltd',
  email: 'orders@fernfield.co.za',
  telephone: '+27 21 555 0199',
  address: '4 Bree Street, Cape Town',
  openingHours: ['Mo-Fr 08:30-17:30'],
  sameAs: ['https://instagram.com/fernfield']
};

const footer = (s: ProjectState) => s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
const header = (s: ProjectState) => s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
const contactPage = (s: ProjectState) => Object.values(s.pages).find((p) => p.route === '/contact/')!;
const contactSection = (s: ProjectState) =>
  Object.values(contactPage(s).nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && s.components[n.definitionId]?.componentId === 'contact.details'
  )!;
const rows = (node: InstanceNode, prop: string) => node.props[prop] as ListItem[];

/** The Business starter as one client's finished site: their details, settings, forms, brief and tasks. */
function clientSite() {
  let state = createStarterState('business', 'Fern & Field', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const step = (ops: EditOperation[]) => {
    const r = applyOperations(state, ops);
    state = r.state;
    return r.results;
  };
  step([{ type: 'site.update', identity: FLORIST } as EditOperation]);
  // The client's name and description in another language (#3127).
  step([{ type: 'site.update', siteText: { language: 'fr', name: 'Fougère et Champ', description: 'Fleuriste.' } }]);
  // A form for Sales, and one through Web3Forms whose key mails the client.
  const sales = step([
    { type: 'node.insert', owner, parentId: null, componentId: 'contact.form', props: { provider: 'endpoint', endpoint: SALES } }
  ])[0].nodeId as string;
  const web3 = step([
    {
      type: 'node.insert',
      owner,
      parentId: null,
      componentId: 'contact.form',
      props: { provider: 'web3forms', accessKey: KEY, formName: 'enquiries' }
    }
  ])[0].nodeId as string;
  // A design around a form that passes its own `recipient` on as the form's endpoint, with a default of the client's.
  const section = step([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }])[0].nodeId as string;
  step([
    {
      type: 'node.insert',
      owner,
      parentId: section,
      slot: 'content',
      componentId: 'contact.form',
      props: { provider: 'endpoint', endpoint: SUPPORT }
    }
  ]);
  const band = step([{ type: 'component.createFromNode', owner, nodeId: section, name: 'Contact band' }])[0].definitionId as string;
  const inner = Object.values(state.components[band].tree!.nodes).find((n) => n.kind === 'instance' && n.definitionId === FORM)!.id;
  step([
    {
      type: 'component.setPropSchema',
      definitionId: band,
      prop: 'recipient',
      schema: { type: 'string', label: 'Recipient', default: DESK }
    },
    {
      type: 'node.setBinding',
      owner: { kind: 'component', id: band },
      nodeId: inner,
      field: 'prop',
      prop: 'endpoint',
      binding: { $prop: 'recipient' }
    }
  ]);
  const placed = step([{ type: 'node.insert', owner, parentId: null, definitionId: band, props: { recipient: SUPPORT } }])[0]
    .nodeId as string;
  const s = structuredClone(state);
  s.site.baseUrl = 'https://fernfield.co.za';
  s.site.twitterSite = '@fernfield';
  s.site.integrations = { googleAnalytics: { measurementId: 'G-FERNFIELD1' } };
  s.site.verification = { google: 'fernfield-google-code' };
  s.site.redirects = [{ from: '/old-contact/', pageId: contactPage(s).id }];
  s.site.droppedAddresses = [{ from: '/gone/', pageId: contactPage(s).id }];
  s.published = { pages: { '/': s.site.homePageId }, entries: {} };
  s.brief = { schemaVersion: 1, description: 'Fern & Field’s shop.', notes: 'Client: Ana.' } as ProjectState['brief'];
  s.tasks = { schemaVersion: 1, items: [{ id: 't_1', text: 'Ask Ana for photos', done: false }] } as unknown as ProjectState['tasks'];
  // The action opens a mail to the client with their manager copied in.
  contactSection(s).props.actionLink = { type: 'email', target: 'orders@fernfield.co.za?subject=Order&cc=ana@fernfield.co.za' };
  return { state: s, owner, sales, web3, band, placed };
}

describe('a new site from a project (#2133)', () => {
  it('leaves out a contact detail the first client cleared, which their pages still show (#6841)', () => {
    let s = createStarterState('business', 'Fern & Field', false);
    const set = (telephone: string | null) => ({ type: 'site.update', identity: { telephone } }) as EditOperation;
    s = applyOperations(s, [set('+27 21 555 0148'), set(null)]).state;
    expect(rows(contactSection(s), 'items')[1].value).toBe('+27 21 555 0148');
    expect(s.site.identity?.telephone).toBeUndefined();
    expect(JSON.stringify(contactSection(s).keepsText)).toContain('cleared:telephone');
    expect(startFreshSite(s, 'Harbor Bakery')).toBeNull();
    expect(JSON.stringify([s.pages, s.site])).not.toMatch(/555 ?0148/);
    expect(rows(contactSection(s), 'items')[1]).toMatchObject({
      value: SAMPLE_CONTACT.phone,
      link: { type: 'tel', target: SAMPLE_CONTACT.phoneDial }
    });
    expect(contactSection(s).keepsText).toBeUndefined();
  });

  it('keeps the pages, designs and styles and leaves out every detail of the first client', () => {
    const { state: original, owner, sales, web3, band, placed } = clientSite();
    const before = JSON.stringify(original);
    const s = structuredClone(original);
    expect(startFreshSite(s, '  Harbor   Bakery ')).toBeNull();
    // Only the copy changed.
    expect(JSON.stringify(original)).toBe(before);

    expect(s.site.name).toBe('Harbor Bakery');
    expect(header(s).props.siteName).toBe('Harbor Bakery');
    expect(original.site.siteText).toBeDefined();
    for (const k of [
      'baseUrl',
      'identity',
      'twitterSite',
      'integrations',
      'verification',
      'redirects',
      'droppedAddresses',
      'siteText'
    ] as const)
      expect(s.site[k], k).toBeUndefined();
    expect(s.published).toBeUndefined();
    expect(s.brief).toBeUndefined();
    expect(s.tasks).toBeUndefined();

    // The places that showed the client's details show the samples again, for Project health to flag; the mail link
    // opens the sample alone, with none of the client's copies.
    expect(rows(contactSection(s), 'items').map((i) => i.value)).toEqual([
      SAMPLE_CONTACT.email,
      SAMPLE_CONTACT.phone,
      SAMPLE_CONTACT.address,
      SAMPLE_CONTACT.hours
    ]);
    expect(rows(contactSection(s), 'items')[1].link).toEqual({ type: 'tel', target: SAMPLE_CONTACT.phoneDial });
    expect(contactSection(s).props.actionLink).toEqual({ type: 'email', target: SAMPLE_CONTACT.email });
    expect(rows(footer(s), 'contact').map((i) => i.label)).toEqual([SAMPLE_CONTACT.email, SAMPLE_CONTACT.phone, SAMPLE_CONTACT.address]);
    // The rows keep their IDs.
    expect(rows(contactSection(s), 'items').map((i) => i.id)).toEqual(rows(contactSection(original), 'items').map((i) => i.id));

    // Each form keeps its service and fields, and sends nowhere until the new site's account is set.
    const page = s.pages[owner.id];
    expect(page.nodes[sales]).toMatchObject({ props: { provider: 'endpoint' } });
    expect(Object.hasOwn((page.nodes[sales] as InstanceNode).props, 'endpoint')).toBe(false);
    expect((page.nodes[web3] as InstanceNode).props).toMatchObject({ provider: 'web3forms', formName: 'enquiries' });
    expect(Object.hasOwn((page.nodes[web3] as InstanceNode).props, 'accessKey')).toBe(false);
    // The design's own value passed on to its form is emptied where it is placed and in the design's default.
    expect(Object.hasOwn((page.nodes[placed] as InstanceNode).props, 'recipient')).toBe(false);
    expect((s.components[band].properties.recipient as { default?: unknown }).default).toBe('');
    // Its form still reads the design's value.
    const inner = Object.values(s.components[band].tree!.nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === FORM
    )!;
    expect(inner.props.endpoint).toEqual({ $prop: 'recipient' });

    // Nothing of the client's is left anywhere in the site.
    const all = JSON.stringify(s);
    for (const t of ['fernfield', SALES, SUPPORT, DESK, KEY, 'G-FERNFIELD1', 'Bree Street', '555 0199']) expect(all, t).not.toContain(t);
    // The structure is the same: every page, design and token.
    expect(Object.keys(s.pages)).toEqual(Object.keys(original.pages));
    expect(Object.keys(s.components)).toEqual(Object.keys(original.components));
    expect(s.tokens).toEqual(original.tokens);
  });

  it('knows a design property that hands its value on to a form destination as one (#3838: never kept for a crash)', () => {
    const { state, band } = clientSite();
    const form = Object.values(state.components).find((d) => d.id === FORM || d.componentId === 'contact.form')!;
    expect(formDestinationProp(state.components, band, 'recipient')).toBe(true);
    expect(formDestinationProp(state.components, form.id, 'endpoint')).toBe(true);
    expect(formDestinationProp(state.components, form.id, 'accessKey')).toBe(true);
    expect(formDestinationProp(state.components, form.id, 'formName')).toBe(false);
    expect(formDestinationProp(state.components, band, 'title')).toBe(false);
  });

  it('keeps a contact detail the author made their own, and needs a name', () => {
    const { state } = clientSite();
    const own = structuredClone(state);
    // The footer's first row says another address of the author's own.
    rows(footer(own), 'contact')[0].label = 'press@studio.example';
    expect(startFreshSite(own, 'Harbor Bakery')).toBeNull();
    expect(rows(footer(own), 'contact')[0].label).toBe('press@studio.example');

    const tooLong = structuredClone(state);
    expect(startFreshSite(tooLong, '   ')).toBe('The site needs a name.');
  });

  it('empties a form destination each item of a list hands on, the list field’s default too, and leaves a property that only shares a name', () => {
    const { state } = clientSite();
    const s = structuredClone(state);
    // A form repeated per office, sending to each office's inbox.
    const form = makeInstance(s.components[FORM], { provider: 'endpoint', endpoint: { $item: 'inbox' } });
    const repeat = { id: 'n_offrep1', kind: 'repeat', list: { $prop: 'offices' }, children: [form.id] };
    const root = { id: 'n_offroot', kind: 'element', tag: 'div', children: [repeat.id] };
    s.components['project.offices'] = {
      schemaVersion: 1,
      id: 'project.offices',
      componentId: 'project.offices',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Office forms',
      description: '',
      category: 'custom',
      tags: [],
      properties: {
        offices: {
          type: 'list',
          label: 'Offices',
          itemLabel: 'Office',
          fields: { name: { type: 'string', label: 'Name', default: 'Office' }, inbox: { type: 'string', label: 'Inbox', default: DESK } },
          default: [{ id: 'i_cpt', name: 'Cape Town', inbox: SALES }]
        },
        // An outside service's address that is no form's.
        endpoint: { type: 'string', label: 'Catalog API', default: '/api/catalog' }
      },
      parts: { root: { nodeId: root.id, label: 'Root' } },
      tree: { rootIds: [root.id], nodes: { [root.id]: root, [repeat.id]: repeat, [form.id]: form } }
    } as unknown as ComponentDefinition;
    // A copy of the form made the project's own, whose code reads its settings in its own way now.
    s.components['project.own-form'] = {
      ...structuredClone(s.components[FORM]),
      id: 'project.own-form',
      componentId: 'project.own-form',
      owner: 'project',
      provenance: { componentId: 'contact.form', createdBy: 'user' },
      source: '<form></form>'
    } as ComponentDefinition;
    (s.components['project.own-form'].properties.endpoint as { default?: unknown }).default = SALES;
    const page = s.pages[s.site.homePageId];
    const ownForm = makeInstance(s.components['project.own-form'], { provider: 'endpoint', endpoint: SUPPORT });
    page.nodes[ownForm.id] = ownForm;
    page.rootIds.push(ownForm.id);
    const placed = makeInstance(s.components['project.offices'], {
      offices: [{ id: 'i_jhb', name: 'Joburg', inbox: SUPPORT }],
      endpoint: '/api/products'
    });
    page.nodes[placed.id] = placed;
    page.rootIds.push(placed.id);

    clearFormDestinations(s);
    const def = s.components['project.offices'].properties as Record<
      string,
      { default?: unknown; fields?: Record<string, { default?: unknown }> }
    >;
    expect(def.offices.default).toEqual([{ id: 'i_cpt', name: 'Cape Town', inbox: '' }]);
    // A new office starts with no inbox.
    expect(def.offices.fields!.inbox.default).toBe('');
    expect(def.offices.fields!.name.default).toBe('Office');
    expect((page.nodes[placed.id] as InstanceNode).props.offices).toEqual([expect.objectContaining({ name: 'Joburg', inbox: '' })]);
    // The form still reads each office's inbox.
    expect((s.components['project.offices'].tree!.nodes[form.id] as InstanceNode).props.endpoint).toEqual({ $item: 'inbox' });
    expect(def.endpoint.default).toBe('/api/catalog');
    expect((s.components['project.own-form'].properties.endpoint as { default?: unknown }).default).toBe('');
    expect(Object.hasOwn((page.nodes[ownForm.id] as InstanceNode).props, 'endpoint')).toBe(false);
    expect((page.nodes[placed.id] as InstanceNode).props.endpoint).toBe('/api/products');
  });
});
