/**
 * The contact form's service settings (issue #18): the inspector shows only the setting the selected service needs,
 * with how to get it and why the form cannot send without it, and keeps the other services' values for a switch back.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import {
  ENDPOINT_ACTION_SOURCE,
  EXAMPLE_ENDPOINT_PROBLEM,
  formConnected,
  FORM_FILE_PLANS,
  FORM_PROVIDERS,
  FORM_SERVICES,
  PROJECT_ENDPOINT_STATIC,
  SITE_ADDRESS_IMPORT,
  WEB3FORMS_REDIRECT_NOTES,
  PROJECT_ENDPOINT_WORDS,
  PROJECT_SERVICE_SOURCE,
  SERVICE_SOURCE,
  formConnectionProblem as connectionProblemOn,
  formServiceSetup as serviceSetupOn,
  projectEndpointPath,
  readsFormServices,
  sendsToProjectEndpoints,
  type FormSite
} from '@shared/form-contract';
import { installComponent, makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';

/** Foundation's contact form, as the app loads it. */
const contactForm = getTheme('foundation').components.find((c) => c.componentId === 'contact.form')!;
/** The same form reading its endpoint as a full HTTPS address only, as a customised copy may be written. */
const httpsOnly: ComponentDefinition = { ...contactForm, source: contactForm.source!.replace(PROJECT_SERVICE_SOURCE, SERVICE_SOURCE) };
/** The Turnstile site key's own words, tested below: shown for a service that can verify its token. */
const TURNSTILE = { setup: expect.any(String) as string, problem: undefined };
const STATIC: FormSite = {};
const NODE: FormSite = { deployTarget: 'node' };
/** The settings as the inspector sorts them on a static website, unless another site is named. */
const formServiceSetup = (def: ComponentDefinition | undefined, props: Record<string, unknown>, site: FormSite = STATIC) =>
  serviceSetupOn(def, props, site);
const formConnectionProblem = (def: ComponentDefinition, props: Record<string, unknown>, site: FormSite = STATIC) =>
  connectionProblemOn(def, props, site);
const fresh = () => createStarterState('business', 'Test Studio', false);
const home = (s: ProjectState) => s.pages[s.site.homePageId];

function withForm(props: Record<string, unknown> = {}): { s: ProjectState; node: InstanceNode; def: ComponentDefinition } {
  const s = fresh();
  const def = s.components[installComponent(s, 'contact.form')];
  const node = makeInstance(def, props);
  home(s).nodes[node.id] = node;
  home(s).rootIds.push(node.id);
  return { s, node, def };
}

const unconnected = (s: ProjectState) =>
  validateState(s)
    .filter((d) => d.code === 'FORM_UNCONNECTED')
    .map((d) => d.message);

describe('contact form service settings', () => {
  it('has setup text for every service the form offers', () => {
    expect(Object.keys(FORM_SERVICES).sort()).toEqual(FORM_PROVIDERS.map(([v]) => v).sort());
    for (const { prop, setup, missing } of Object.values(FORM_SERVICES)) {
      expect(contactForm.properties[prop]?.type).toBe('string');
      expect([setup.trim(), missing.trim()]).not.toContain('');
    }
    // Each note says where the setting comes from, not just what it is, and how the messages reach the author.
    expect(FORM_SERVICES.endpoint.setup).toMatch(/form service receives each message for you, keeps it and can email it to you/);
    expect(FORM_SERVICES.endpoint.setup).toMatch(/Make a free form at Formspree or Basin, then paste the address the service gives/);
    expect(FORM_SERVICES.web3forms.setup).toMatch(/at Web3Forms, and it emails you an access key/);
    expect(FORM_SERVICES.netlify.setup).toMatch(/hosted on Netlify.*form detection.*deploy/);
    expect(FORM_SERVICES.netlify.setup).toMatch(/publishing to Netlify from SiteOrigin Studio turns it on/);
  });

  it('takes the example address in its setup words for unfinished setup, never a destination (#6861)', () => {
    const printed = /https:\/\/\S+?(?=\.?$)/.exec(FORM_SERVICES.endpoint.setup)![0];
    expect(printed).toBe('https://formspree.io/f/your-form-id');
    // The address Foundation's property description still prints is one too.
    for (const endpoint of [
      printed,
      `${printed}.`,
      'https://formspree.io/f/abc123',
      '  HTTPS://Formspree.io/f/abc123/ ',
      'https://formspree.io:443/f/abc123#form'
    ]) {
      expect(formConnectionProblem(contactForm, { provider: 'endpoint', endpoint }, NODE), endpoint).toBe(EXAMPLE_ENDPOINT_PROBLEM);
      expect(formConnected(contactForm, { provider: 'endpoint', endpoint }, STATIC)).toBe(false);
    }
    for (const endpoint of ['https://formspree.io/f/abc1234', 'https://forms.example.com/f/abc123'])
      expect(formConnectionProblem(contactForm, { provider: 'endpoint', endpoint }), endpoint).toBeUndefined();
  });

  it('links each service its setup names to the service’s own site (#4052)', () => {
    for (const { setup, links = [] } of Object.values(FORM_SERVICES))
      for (const { name, url } of links) {
        expect(setup).toContain(name);
        expect(url).toMatch(/^https:\/\/[a-z0-9.]+$/);
      }
    expect(FORM_SERVICES.endpoint.links).toEqual([
      { name: 'Formspree', url: 'https://formspree.io' },
      { name: 'Basin', url: 'https://usebasin.com' }
    ]);
    expect(FORM_SERVICES.web3forms.links).toEqual([{ name: 'Web3Forms', url: 'https://web3forms.com' }]);
    // Getform's forms made since it became Forminit keep only answers sent under its own fi- names: never suggested.
    for (const { setup } of Object.values(FORM_SERVICES)) expect(setup).not.toMatch(/Getform|Forminit/);
    expect(PROJECT_ENDPOINT_WORDS.setup).not.toMatch(/Getform|Forminit/);
    // The setup the Inspector shows carries its service's links, the endpoint's on a Node.js server too.
    expect(formServiceSetup(contactForm, {})?.links).toEqual(FORM_SERVICES.endpoint.links);
    expect(formServiceSetup(contactForm, { provider: 'web3forms' })?.links).toEqual(FORM_SERVICES.web3forms.links);
    expect(formServiceSetup(contactForm, { provider: 'netlify' })?.links).toEqual([]);
  });

  it('shows only the selected service’s setting, with how to get it', () => {
    // A new form stores nothing for its service: the schema default decides, as in the export.
    expect(formServiceSetup(contactForm, {})).toEqual({
      prop: 'endpoint',
      hidden: ['accessKey'],
      setup: FORM_SERVICES.endpoint.setup,
      links: FORM_SERVICES.endpoint.links,
      problem: FORM_SERVICES.endpoint.missing,
      turnstile: TURNSTILE
    });
    const web3 = formServiceSetup(contactForm, { provider: 'web3forms' })!;
    expect([web3.prop, web3.hidden, web3.problem]).toEqual(['accessKey', ['endpoint'], FORM_SERVICES.web3forms.missing]);
    expect(web3.setup).toMatch(/Web3Forms/);
    // Netlify's form name has a default, so a new Netlify form is connected.
    const netlify = formServiceSetup(contactForm, { provider: 'netlify' })!;
    expect([netlify.prop, netlify.hidden, netlify.problem]).toEqual(['formName', ['endpoint', 'accessKey', 'turnstileSiteKey'], undefined]);
    expect(netlify.setup).toMatch(/form detection/);
  });

  it('says what each service is missing until the form can send', () => {
    const problem = (props: Record<string, unknown>) => formServiceSetup(contactForm, props)?.problem;
    expect(problem({ provider: 'endpoint', endpoint: '   ' })).toBe(FORM_SERVICES.endpoint.missing);
    expect(problem({ provider: 'endpoint', endpoint: 'http://insecure.example/f' })).toBe(FORM_SERVICES.endpoint.invalid);
    expect(problem({ provider: 'endpoint', endpoint: 'formspree.io/f/abc' })).toBe(FORM_SERVICES.endpoint.invalid);
    expect(problem({ provider: 'endpoint', endpoint: 'https://formspree.io/f/mknqwzrb' })).toBeUndefined();
    expect(problem({ provider: 'web3forms', accessKey: '  ' })).toBe(FORM_SERVICES.web3forms.missing);
    expect(problem({ provider: 'web3forms', accessKey: 'abc-123' })).toBeUndefined();
    expect(problem({ provider: 'netlify', formName: ' ' })).toBe(FORM_SERVICES.netlify.missing);
    expect(formServiceSetup(contactForm, { provider: 'netlify', formName: ' enquiries ' })).toMatchObject({
      prop: 'formName',
      problem: undefined
    });
    // A stored null is exported as the default name, so it connects the form.
    expect(formServiceSetup(contactForm, { provider: 'netlify', formName: null })).toMatchObject({ prop: 'formName', problem: undefined });
    // Another service's setting never connects this one.
    expect(problem({ provider: 'web3forms', endpoint: 'https://formspree.io/f/mknqwzrb' })).toBe(FORM_SERVICES.web3forms.missing);
  });

  it('says a form asking for a file needs a service whose plan takes files (#2159)', () => {
    const text = { id: 'f1', label: 'Name', name: 'name', type: 'text', required: true };
    const file = { id: 'f2', label: 'Floor plan', name: 'plan', type: 'file', required: false };
    const files = (props: Record<string, unknown>, site?: FormSite) =>
      formServiceSetup(contactForm, { fields: [text, file], ...props }, site)?.files;
    expect(files({ provider: 'endpoint', endpoint: 'https://formspree.io/f/mknqwzrb' })).toBe(FORM_FILE_PLANS.endpoint);
    // Before the endpoint is in, too: the plan decides which service to sign up with.
    expect(files({ provider: 'endpoint' })).toBe(FORM_FILE_PLANS.endpoint);
    expect(files({ provider: 'web3forms', accessKey: 'abc-123' })).toBe(FORM_FILE_PLANS.web3forms);
    expect(FORM_FILE_PLANS.web3forms).toMatch(/Pro plan/);
    // Netlify Forms takes files on every plan.
    expect(files({ provider: 'netlify', formName: 'contact' })).toBeUndefined();
    // The site's own API endpoint takes what its code does.
    expect(files({ provider: 'endpoint', endpoint: '/api/contact' }, { deployTarget: 'node' })).toBeUndefined();
    // A static website runs no endpoint of its own, so the form still needs a service.
    expect(files({ provider: 'endpoint', endpoint: '/api/contact' })).toBe(FORM_FILE_PLANS.endpoint);
    // No file asked for, a field list bound from outside, or the default fields: nothing to say.
    expect(formServiceSetup(contactForm, { provider: 'web3forms', fields: [text] })).not.toHaveProperty('files');
    expect(formServiceSetup(contactForm, { provider: 'web3forms', fields: { $prop: 'fields' } })).not.toHaveProperty('files');
    expect(formServiceSetup(contactForm, { provider: 'web3forms' })).not.toHaveProperty('files');
  });

  it('says when a Web3Forms visitor without JavaScript never reaches the page after sending (#3684)', () => {
    const signup = getTheme('foundation').components.find((c) => c.componentId === 'block.signup')!;
    const page = { type: 'page', target: 'about' };
    for (const form of [contactForm, signup]) {
      const note = (redirect: unknown, baseUrl?: string, provider = 'web3forms') =>
        formServiceSetup(form, { provider, accessKey: 'k', redirect }, { baseUrl })?.redirect;
      // A page of the site, while the site has no full https:// address for it.
      expect(note(page)).toBe(WEB3FORMS_REDIRECT_NOTES.unset);
      expect(note(page, '/handbook')).toBe(WEB3FORMS_REDIRECT_NOTES.unset);
      expect(note(page, 'http://intranet.local/handbook')).toBe(WEB3FORMS_REDIRECT_NOTES.http);
      expect(note({ type: 'entry', target: 'e1' })).toBe(WEB3FORMS_REDIRECT_NOTES.unset);
      expect(note(page, 'https://example.com/handbook')).toBeUndefined();
      // A web address needs no Public URL, only https://.
      expect(note({ type: 'url', target: 'http://studio.example/thanks/' }, 'https://example.com')).toBe(WEB3FORMS_REDIRECT_NOTES.insecure);
      expect(note({ type: 'url', target: 'https://studio.example/thanks/' })).toBeUndefined();
      // Nowhere to go, a bound value, or a service that reaches the page another way.
      expect(note({ type: 'none', target: 'about' })).toBeUndefined();
      expect(note({ type: 'page', target: '' })).toBeUndefined();
      expect(note({ type: 'email', target: 'a@b.example' })).toBeUndefined();
      expect(note({ type: 'tel', target: '+44 20 7946 0000' })).toBeUndefined();
      expect(note({ type: 'anchor', target: 'top' })).toBeUndefined();
      expect(note({ $prop: 'thanks', type: 'page', target: 'about' })).toBeUndefined();
      // The other links to the site's own pages.
      for (const type of ['collection', 'feed', 'storefront', 'document'])
        expect(note({ type, target: 'x' }), type).toBe(WEB3FORMS_REDIRECT_NOTES.unset);
      expect(note(page, undefined, 'netlify')).toBeUndefined();
      expect(note(page, undefined, 'endpoint')).toBeUndefined();
    }
    // A copy whose code never reads the site's address can't be helped by one.
    const unaware = { ...contactForm, source: contactForm.source!.replace(SITE_ADDRESS_IMPORT, '') };
    expect(contactForm.source).toContain(SITE_ADDRESS_IMPORT);
    expect(formServiceSetup(unaware, { provider: 'web3forms', accessKey: 'k', redirect: page })?.redirect).toBeUndefined();
    // One that reads it however its import is spelled can.
    const respelled = {
      ...contactForm,
      source: contactForm.source!.replace(SITE_ADDRESS_IMPORT, 'import {siteAddress} from "../runtime/site-address.js";')
    };
    expect(formServiceSetup(respelled, { provider: 'web3forms', accessKey: 'k', redirect: page })?.redirect).toBe(
      WEB3FORMS_REDIRECT_NOTES.unset
    );
    // The note follows the schema's default when the placement stores none.
    const thanks = {
      ...contactForm,
      properties: { ...contactForm.properties, redirect: { ...contactForm.properties.redirect, default: page } }
    } as ComponentDefinition;
    expect(formServiceSetup(thanks, { provider: 'web3forms', accessKey: 'k' })?.redirect).toBe(WEB3FORMS_REDIRECT_NOTES.unset);
    expect(formServiceSetup(thanks, { provider: 'web3forms', accessKey: 'k', redirect: null })?.redirect).toBe(
      WEB3FORMS_REDIRECT_NOTES.unset
    );
  });

  it('shows every setting when the settings cannot be sorted by service', () => {
    expect(formServiceSetup(contactForm, { provider: 'carrierpigeon' })).toBeUndefined();
    expect(formServiceSetup(contactForm, { provider: { $prop: 'service' } })).toBeUndefined();
    const { accessKey: _, ...rest } = contactForm.properties;
    expect(formServiceSetup({ ...contactForm, properties: rest }, {})).toBeUndefined();
    // Project code that no longer reads the settings the theme's way may use them for something else.
    const edited = contactForm.source!.replace(
      "provider === 'web3forms' ? 'https://api.web3forms.com/submit'",
      "provider === 'web3forms' ? 'https://relay.example/submit'"
    );
    expect(edited).not.toBe(contactForm.source);
    expect(formServiceSetup({ ...contactForm, source: edited }, {})).toBeUndefined();
    // Code whose sending condition changed may need more than one setting.
    const stricter = contactForm.source!.replace(
      "provider === 'web3forms' ? !!key : !!action",
      "provider === 'web3forms' ? !!key && !!endpoint : !!action"
    );
    expect(stricter).not.toBe(contactForm.source);
    expect(formServiceSetup({ ...contactForm, source: stricter }, {})).toBeUndefined();
    expect(formServiceSetup({ ...contactForm, kind: 'managed' }, {})).toBeUndefined();
    expect(
      formServiceSetup(
        {
          ...contactForm,
          properties: { ...contactForm.properties, provider: { type: 'string', label: 'Form service', default: 'endpoint' } }
        },
        {}
      )
    ).toBeUndefined();
    expect(
      formServiceSetup(
        { ...contactForm, properties: { ...contactForm.properties, accessKey: { type: 'number', label: 'Key', default: 0 } } },
        {}
      )
    ).toBeUndefined();
    expect(
      formServiceSetup({ ...contactForm, componentId: 'project.enquiry', provenance: { componentId: 'enquiry.form' } }, {})
    ).toBeUndefined();
    expect(formServiceSetup(contactForm, { provider: 'constructor' })).toBeUndefined();
    // A setting bound from outside is only known where the form is placed: no problem is claimed for it.
    expect(formServiceSetup(contactForm, { provider: 'web3forms', accessKey: { $prop: 'key' } })).toMatchObject({
      prop: 'accessKey',
      problem: undefined
    });
    expect(formConnectionProblem(contactForm, { provider: { $prop: 'service' } })).toBeUndefined();
    expect(formConnectionProblem(contactForm, { provider: 'endpoint', endpoint: { $prop: 'url' } })).toBeUndefined();
  });

  it('takes the service a definition defaults to when the form stores none', () => {
    const netlifyFirst = {
      ...contactForm,
      properties: { ...contactForm.properties, provider: { ...contactForm.properties.provider, default: 'netlify' } }
    } as ComponentDefinition;
    expect(formServiceSetup(netlifyFirst, {})?.prop).toBe('formName');
    expect(formServiceSetup(netlifyFirst, { provider: null })?.prop).toBe('formName');
  });

  it('reads only settings the schema declares, as the export does', () => {
    const { accessKey: _, ...rest } = contactForm.properties;
    // The form falls back to an empty key when the schema no longer passes one, whatever the instance stored.
    expect(formConnectionProblem({ ...contactForm, properties: rest }, { provider: 'web3forms', accessKey: 'abc-123' })).toBe(
      FORM_SERVICES.web3forms.missing
    );
  });

  it('sorts the settings of a form that takes only an HTTPS address, and of project copies', () => {
    expect(formServiceSetup(httpsOnly, { provider: 'web3forms' })).toMatchObject({ prop: 'accessKey', hidden: ['endpoint'] });
    const { s, node } = withForm({ provider: 'web3forms' });
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const after = applyOperations(s, [{ type: 'component.makeUnique', owner, nodeId: node.id }]).state;
    const copy = after.components[(home(after).nodes[node.id] as InstanceNode).definitionId];
    expect(copy.owner).toBe('project');
    expect(copy.componentId).not.toBe('contact.form');
    expect(formServiceSetup(copy, { provider: 'web3forms' })).toEqual({
      prop: 'accessKey',
      hidden: ['endpoint'],
      setup: FORM_SERVICES.web3forms.setup,
      links: FORM_SERVICES.web3forms.links,
      problem: FORM_SERVICES.web3forms.missing,
      turnstile: TURNSTILE
    });
    // A copy restyled in code still reads its settings the theme's way.
    const restyled = { ...copy, source: copy.source!.replace('<style>', '<style>\n\t.so-form { outline: 1px solid; }') };
    expect(restyled.source).not.toBe(copy.source);
    expect(formServiceSetup(restyled, { provider: 'netlify' })).toMatchObject({
      prop: 'formName',
      hidden: ['endpoint', 'accessKey', 'turnstileSiteKey']
    });
  });

  it('keeps each service’s setting when the author switches away and back', () => {
    const { s: start, node } = withForm();
    const owner = { kind: 'page' as const, id: start.site.homePageId };
    const set = (s: ProjectState, prop: string, value: unknown) =>
      applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: node.id, prop, value }]).state;
    let s = set(start, 'endpoint', 'https://formspree.io/f/mknqwzrb');
    s = set(s, 'provider', 'web3forms');
    s = set(s, 'accessKey', 'abc-123');
    s = set(s, 'provider', 'netlify');
    s = set(s, 'formName', 'enquiries');
    s = set(s, 'provider', 'endpoint');
    expect(home(s).nodes[node.id]).toMatchObject({
      props: { provider: 'endpoint', endpoint: 'https://formspree.io/f/mknqwzrb', accessKey: 'abc-123', formName: 'enquiries' }
    });
    expect(unconnected(s)).toEqual([]);
    s = set(s, 'provider', 'web3forms');
    expect(formServiceSetup(s.components[node.definitionId], (home(s).nodes[node.id] as InstanceNode).props)).toMatchObject({
      prop: 'accessKey',
      problem: undefined
    });
  });

  it('names the selected service’s missing setting in the project check', () => {
    const { s, node } = withForm();
    expect(validateState(s).filter((d) => d.code === 'FORM_UNCONNECTED')).toEqual([
      {
        severity: 'warning',
        code: 'FORM_UNCONNECTED',
        message: `Home: the contact form is not connected to a form service, so visitors cannot send it. ${FORM_SERVICES.endpoint.missing}`,
        owner: { kind: 'page', id: s.site.homePageId },
        nodeId: node.id
      }
    ]);
    node.props.endpoint = 'http://insecure.example/f';
    expect(unconnected(s)).toEqual([expect.stringContaining(FORM_SERVICES.endpoint.invalid!)]);
    node.props.provider = 'web3forms';
    expect(unconnected(s)).toEqual([expect.stringContaining(FORM_SERVICES.web3forms.missing)]);
    node.props.provider = 'netlify';
    node.props.formName = '';
    expect(unconnected(s)).toEqual([expect.stringContaining(FORM_SERVICES.netlify.missing)]);
    node.props.formName = null;
    expect(unconnected(s)).toEqual([]);
    node.props.provider = 'carrierpigeon';
    expect(unconnected(s)).toEqual([expect.stringContaining('Choose a form service')]);
    // A page has nothing to bind to: the form is exported with the default service, which still needs its endpoint.
    node.props.provider = { $prop: 'service' };
    expect(unconnected(s)).toEqual([expect.stringContaining(FORM_SERVICES.endpoint.invalid!)]);
    expect(formConnectionProblem(contactForm, { provider: 'carrierpigeon' })).toMatch(/Choose a form service/);
  });

  describe('the site’s own API endpoints (#1879)', () => {
    const signupForm = getTheme('foundation').components.find((c) => c.componentId === 'block.signup')!;

    it('is how both of the theme’s forms read their endpoint', () => {
      for (const def of [contactForm, signupForm]) {
        expect(def.source).toContain(PROJECT_SERVICE_SOURCE);
        expect(def.source).toContain(ENDPOINT_ACTION_SOURCE);
        expect(def.source).toContain("import { resolve } from '$app/paths';");
        // The preview offers a live test of a form that says it sends to one (src/runtime/bridge/forms.js).
        expect(def.source).toContain(
          "data-project-endpoint={provider === 'endpoint' && action && !/^https:/i.test(action) ? '' : undefined}"
        );
        expect(readsFormServices(def)).toBe(true);
        expect(sendsToProjectEndpoints(def)).toBe(true);
      }
      // A form that takes only a full HTTPS address is still sorted by service.
      expect(readsFormServices(httpsOnly)).toBe(true);
      expect(sendsToProjectEndpoints(httpsOnly)).toBe(false);
    });

    it('takes a plain path under /api/, and nothing that could leave the site', () => {
      for (const ok of ['/api/contact', ' /api/contact ', '/api/newsletter/', '/api/v1/forms.contact', '/api/a~b_c-d'])
        expect(projectEndpointPath(ok)).toBe(ok.trim());
      for (const bad of [
        '',
        '/api',
        '/api/',
        '/contact',
        'api/contact',
        '//evil.example/api/contact',
        '/\\evil.example',
        '/api//contact',
        '/api/../admin',
        '/api/./contact',
        '/api/contact?to=x',
        '/api/contact#x',
        '/api/posts/[id]',
        '/api/%2e%2e/admin',
        'https://site.example/api/contact',
        null,
        42,
        { $prop: 'url' }
      ])
        expect(projectEndpointPath(bad)).toBeUndefined();
    });

    it('connects a form to one on a Node.js server, and says what a static website needs', () => {
      const endpoint = '/api/contact';
      for (const def of [contactForm, signupForm]) {
        expect(formConnectionProblem(def, { provider: 'endpoint', endpoint }, NODE)).toBeUndefined();
        expect(formConnectionProblem(def, { provider: 'endpoint', endpoint }, STATIC)).toBe(PROJECT_ENDPOINT_STATIC);
        // A full HTTPS address works on either.
        expect(formConnectionProblem(def, { provider: 'endpoint', endpoint: 'https://formspree.io/f/mknqwzrb' }, NODE)).toBeUndefined();
      }
      expect(formServiceSetup(contactForm, { endpoint }, NODE)).toEqual({
        prop: 'endpoint',
        hidden: ['accessKey', 'turnstileSiteKey'],
        setup: PROJECT_ENDPOINT_WORDS.setup,
        links: FORM_SERVICES.endpoint.links,
        problem: undefined,
        projectEndpoints: true
      });
      expect(formServiceSetup(contactForm, {}, NODE)?.problem).toBe(PROJECT_ENDPOINT_WORDS.missing);
      expect(formServiceSetup(contactForm, { endpoint: '/contact' }, NODE)?.problem).toBe(PROJECT_ENDPOINT_WORDS.invalid);
      expect(formServiceSetup(contactForm, { endpoint: '//evil.example/api/contact' }, NODE)?.problem).toBe(PROJECT_ENDPOINT_WORDS.invalid);
      // A static website keeps the form service's words, and offers no endpoints to pick.
      expect(formServiceSetup(contactForm, {}, STATIC)).toEqual({
        prop: 'endpoint',
        hidden: ['accessKey'],
        setup: FORM_SERVICES.endpoint.setup,
        links: FORM_SERVICES.endpoint.links,
        problem: FORM_SERVICES.endpoint.missing,
        turnstile: TURNSTILE
      });
      // Another service never takes the path.
      expect(formServiceSetup(contactForm, { provider: 'web3forms', endpoint }, NODE)).toMatchObject({
        prop: 'accessKey',
        problem: FORM_SERVICES.web3forms.missing
      });
      expect(formServiceSetup(contactForm, { provider: 'web3forms', endpoint }, NODE)).not.toHaveProperty('projectEndpoints');
    });

    it('leaves a copy whose code takes only an HTTPS address asking for one', () => {
      expect(formConnectionProblem(httpsOnly, { provider: 'endpoint', endpoint: '/api/contact' }, NODE)).toBe(
        FORM_SERVICES.endpoint.invalid
      );
      expect(formServiceSetup(httpsOnly, {}, NODE)).toMatchObject({
        setup: FORM_SERVICES.endpoint.setup,
        problem: FORM_SERVICES.endpoint.missing
      });
      expect(formServiceSetup(httpsOnly, {}, NODE)).not.toHaveProperty('projectEndpoints');
      // Nor does one whose endpoint check was changed.
      const edited = {
        ...contactForm,
        source: contactForm.source!.replace("part === '..')) return resolve(address);", "part === '..')) return address;")
      };
      expect(edited.source).not.toBe(contactForm.source);
      expect(readsFormServices(edited)).toBe(true);
      expect(formConnectionProblem(edited, { provider: 'endpoint', endpoint: '/api/contact' }, NODE)).toBe(FORM_SERVICES.endpoint.invalid);
      // Or one that keeps the endpoint check but no longer sends with it.
      const unused = {
        ...contactForm,
        source: contactForm.source!.replace(
          "provider === 'endpoint' ? endpointAction(endpoint) : undefined",
          "provider === 'endpoint' ? undefined : undefined"
        )
      };
      expect(unused.source).not.toBe(contactForm.source);
      expect(unused.source).toContain(ENDPOINT_ACTION_SOURCE);
      expect(sendsToProjectEndpoints(unused)).toBe(false);
    });

    it('is not flagged by the project check on a Node.js server, and is on a static website', () => {
      const { s, node } = withForm({ provider: 'endpoint', endpoint: '/api/contact' });
      expect(unconnected(s)).toEqual([
        `Home: the contact form is not connected to a form service, so visitors cannot send it. ${PROJECT_ENDPOINT_STATIC}`
      ]);
      s.site.deployTarget = 'node';
      expect(unconnected(s)).toEqual([]);
      node.props.endpoint = '/api/../contact';
      expect(unconnected(s)).toEqual([expect.stringContaining(PROJECT_ENDPOINT_WORDS.invalid)]);
    });
  });
});
