/**
 * The MailerLite connection (#5777), the app's own `mailerlite` provider: what a Signup form reads from the two
 * JavaScript snippets MailerLite gives an embedded form, or from its Share URL, what it refuses, and what follows from
 * registering it: the checks, the protections, the website's runtime, the consent it waits for and the handover.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, EnumProp, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import {
  FORM_DESTINATIONS,
  FORM_PROVIDERS,
  NEWSLETTER_FORM_IMPORT,
  NEWSLETTER_IMPORT,
  NEWSLETTER_NOTES,
  NEWSLETTER_PROVIDERS,
  NEWSLETTER_RUNTIME_FILE,
  formConnectionProblem,
  formProviders,
  formServiceSetup,
  newsletterSubmission
} from '@shared/form-contract';
import { collectionSourceProblems } from '@engine/collection-sources';
import { formDestinationLookup, formDestinationProps } from '@engine/form-destinations';
import { guestDestinationChange } from '@engine/guest-edits';
import { unkeptProp } from '@shared/draft-copies';
import { checkEditBatch } from '@shared/live/capabilities';
import { applyOperations } from '@pipeline/apply';
import { websiteFormProblems } from '@pipeline/validate';
import { RUNTIME_DIR, generateLibrary } from '@generator/index';
import { newsletterEmbedHosts } from '@generator/newsletter';
import { showsConsent } from '@generator/privacy-consent';
import { projectHandover } from '../../src/main/handover';
import { allTrees } from '@engine/tree';

const SCRIPT_URL = 'https://assets.mailerlite.com/js/universal.js';
/** The two snippets on an embedded form's Overview, as MailerLite gives them (mailerlite.com/help/how-to-add-a-form-to-your-website). */
const UNIVERSAL = `<!-- MailerLite Universal -->
<script>
    (function(w,d,e,u,f,l,n){w[f]=w[f]||function(){(w[f].q=w[f].q||[])
    .push(arguments);},l=d.createElement(e),l.async=1,l.src=u,
    n=d.getElementsByTagName(e)[0],n.parentNode.insertBefore(l,n);})
    (window,document,'script','${SCRIPT_URL}','ml');
    ml('account', '1234567');
</script>
<!-- End MailerLite Universal -->`;
const CONTAINER = '<div class="ml-embedded" data-form="a1b2D3"></div>';
const SNIPPETS = `${UNIVERSAL}\n${CONTAINER}`;
const SHARE = 'https://dashboard.mailerlite.com/forms/1234567/99298147153479157/share';

/** A business site whose Signup form, as a version offering MailerLite would be, is placed on Home. */
function site(mailerliteForm: unknown) {
  let state: ProjectState = createStarterState('business', 'Studio', false);
  const home: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const r = applyOperations(state, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'block.signup' } as EditOperation]);
  state = r.state;
  const nodeId = r.results[0].nodeId as string;
  const node = state.pages[home.id].nodes[nodeId] as InstanceNode;
  const def = state.components[node.definitionId];
  const menu = def.properties.provider as EnumProp;
  const offering: ComponentDefinition = {
    ...def,
    source: `${NEWSLETTER_IMPORT}\n${NEWSLETTER_FORM_IMPORT}\n${def.source}`,
    properties: {
      ...def.properties,
      provider: { ...menu, options: [...menu.options, { value: 'mailerlite', label: 'MailerLite' }] },
      mailerliteForm: { type: 'string', label: 'MailerLite form', default: '' }
    }
  };
  state.components[node.definitionId] = offering;
  node.props = { ...node.props, provider: 'mailerlite', mailerliteForm } as InstanceNode['props'];
  return { state, home, nodeId, def: offering, node };
}

const submission = (typed: unknown) => {
  const { def, node } = site(typed);
  return newsletterSubmission(def, node.props as Record<string, unknown>);
};
const problem = (typed: unknown) => {
  const { def, node } = site(typed);
  return formConnectionProblem(def, node.props as Record<string, unknown>, {});
};
const setting = NEWSLETTER_PROVIDERS.get('mailerlite')!.settings[0];

describe('the MailerLite connection', () => {
  it('is offered to the Signup form alone', () => {
    expect(formProviders('block.signup')).toContainEqual(['mailerlite', 'MailerLite']);
    for (const other of ['contact.form', 'hero.banner']) expect(formProviders(other)).toEqual(FORM_PROVIDERS);
  });

  it('reads the account and form from the two snippets, however they were pasted', () => {
    const embedded = {
      provider: 'mailerlite',
      mode: 'provider-form',
      form: { kind: 'script', url: SCRIPT_URL, data: { account: '1234567', form: 'a1b2D3' } },
      confirmsDelivery: false
    };
    for (const [how, typed] of Object.entries({
      'as given': SNIPPETS,
      'the form first': `${CONTAINER}\n\n${UNIVERSAL}`,
      // A one-line field drops the line breaks of what is pasted into it.
      'on one line': SNIPPETS.replace(/\n/g, ''),
      'without its comments': SNIPPETS.replace(/<!--.*?-->/g, ''),
      'with double quotes': SNIPPETS.replace(/'/g, '"'),
      'with Windows line breaks': `  ${SNIPPETS.replace(/\n/g, '\r\n')}  `
    }))
      expect(submission(typed), how).toEqual(embedded);
  });

  it('links to the page a Share URL names', () => {
    for (const typed of [SHARE, ` ${SHARE}/ `])
      expect(submission(typed), typed).toEqual({
        provider: 'mailerlite',
        mode: 'provider-form',
        form: { kind: 'hosted', url: SHARE },
        confirmsDelivery: false
      });
  });

  it('refuses anything else, and says what to paste', () => {
    const swap = (from: string, to: string) => {
      expect(SNIPPETS).toContain(from);
      return SNIPPETS.replace(from, to);
    };
    for (const typed of [
      // Half of the two snippets, or one twice.
      UNIVERSAL,
      CONTAINER,
      `${SNIPPETS}\n${CONTAINER}`,
      `${UNIVERSAL}\n${SNIPPETS}`,
      // Another script, or one on a lookalike host or over http.
      swap(SCRIPT_URL, 'https://evil.example/js/universal.js'),
      swap(SCRIPT_URL, 'https://assets.mailerlite.com.evil.example/js/universal.js'),
      swap(SCRIPT_URL, 'http://assets.mailerlite.com/js/universal.js'),
      swap(SCRIPT_URL, 'https://assets.mailerlite.com/js/other.js'),
      // More than the snippets say.
      swap("ml('account', '1234567');", "ml('account', '1234567'); ml('account', '7654321');"),
      swap("ml('account', '1234567');", "ml('account', '1234567'); alert(1);"),
      swap('(function(w', 'alert(1);(function(w'),
      swap("'1234567'", "'12 34567'"),
      swap("'1234567'", '\'1234567"'),
      `${SNIPPETS}<!--><p>Other content</p>-->`,
      swap(CONTAINER, '<div class="ml-embedded" data-form="a1b2D3" data-form="other1"></div>'),
      swap("ml('account', '1234567');", "ml('account', '12/34');"),
      swap("ml('account', '1234567');", "ml('account', '');"),
      swap('<script>', '<script src="https://evil.example/x.js">'),
      swap('<script>', '<script onload="alert(1)">'),
      swap(CONTAINER, '<div class="ml-embedded" data-form="a1b2D3" onclick="alert(1)"></div>'),
      swap(CONTAINER, '<div class="ml-embedded" data-form="a1b2D3"><img src="https://evil.example/x.png"></div>'),
      swap(CONTAINER, '<div class="other" data-form="a1b2D3"></div>'),
      swap(CONTAINER, '<div class="ml-embedded" data-form="../x"></div>'),
      swap(CONTAINER, '<div class="ml-embedded"></div>'),
      `${SNIPPETS}<iframe src="https://evil.example"></iframe>`,
      `${SNIPPETS}<script>alert(1)</script>`,
      `${SNIPPETS} my newsletter`,
      `${SNIPPETS}${' <!-- x -->'.repeat(500)}`,
      // MailerLite's HTML code, which posts to an address it documents nowhere.
      '<form action="https://assets.mailerlite.com/jsonp/1234567/forms/99298147153479157/subscribe" method="post"></form>',
      // Addresses that are not a form's Share URL.
      'a1b2D3',
      '1234567/a1b2D3',
      'javascript:alert(1)',
      SHARE.replace('https:', 'http:'),
      SHARE.replace('dashboard.mailerlite.com', 'dashboard.mailerlite.com.evil.example'),
      SHARE.replace('https://', 'https://user@'),
      SHARE.replace('/share', ''),
      SHARE.replace('/share', '/../share'),
      `${SHARE}?next=https://evil.example`,
      `${SHARE}#top`,
      'https://assets.mailerlite.com/jsonp/1234567/forms/99298147153479157/subscribe',
      'https://www.mailerlite.com/'
    ]) {
      expect(problem(typed), typed).toBe(setting.invalid);
      expect(submission(typed), typed).toBeUndefined();
    }
    expect(problem('')).toBe(setting.missing);
  });

  it('is found by the checks before publishing until it is set up', () => {
    const problems = (typed: string) => websiteFormProblems(site(typed).state).map((p) => p.message);
    for (const typed of ['', CONTAINER])
      expect(problems(typed).join('\n'), typed).toMatch(/not connected to MailerLite, so visitors cannot sign up/);
    for (const typed of [SNIPPETS, SHARE]) expect(problems(typed).join('\n'), typed).not.toMatch(/MailerLite/);
  });

  it('shows its setup words in the inspector, and no setting MailerLite’s own form makes useless', () => {
    const service = (typed: string) => {
      const { state, def, node } = site(typed);
      return formServiceSetup(def, node.props as Record<string, unknown>, state.site)!;
    };
    const shown = service(SNIPPETS);
    expect(shown.prop).toBe('mailerliteForm');
    expect(shown.setup).toContain('copy both JavaScript snippets');
    expect(shown.newsletter?.note).toBe(NEWSLETTER_NOTES.script('MailerLite'));
    expect(shown.hidden).not.toContain('mailerliteForm');
    expect(shown.hidden).toEqual(expect.arrayContaining(['endpoint', 'successMessage', 'redirect', 'fields', 'submitLabel']));
    // A link to its page is the form's own button.
    const linked = service(SHARE);
    expect(linked.newsletter?.note).toBe(NEWSLETTER_NOTES.hosted('MailerLite'));
    expect(linked.hidden).not.toContain('submitLabel');
    expect(service(UNIVERSAL).newsletter?.errors).toEqual({ mailerliteForm: setting.invalid });
  });

  it('keeps a guest from changing where sign-ups go', () => {
    const { state, home, nodeId, def } = site(SNIPPETS);
    const value = SNIPPETS.replace('a1b2D3', 'mallory');
    expect(FORM_DESTINATIONS).toContain('mailerliteForm');
    expect(formDestinationProps(state).get(def.id)).toContain('mailerliteForm');
    const operation = { type: 'instance.setProp', owner: home, nodeId, prop: 'mailerliteForm', value } as EditOperation;
    expect(guestDestinationChange(state, applyOperations(state, [operation]).state)).toMatch(/Only the host can change where/);
    expect(checkEditBatch('collaborator', { operations: [operation] })).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(unkeptProp('mailerliteForm')).toBe(true);
  });

  it('never takes the form from a collection’s entry', () => {
    const { state: from } = site(SNIPPETS);
    const state = applyOperations(from, [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'One', draft: false, excerpt: SHARE }
    ] as EditOperation[]).state;
    const r = applyOperations(state, [
      { type: 'node.insert', owner: { kind: 'template', id: 'posts' }, parentId: null, componentId: 'block.signup' } as EditOperation
    ]);
    const hand = structuredClone(r.state);
    const nodeId = r.results[0].nodeId as string;
    const node = hand.collections.posts.settings.template!.nodes[nodeId] as InstanceNode;
    node.props = { ...node.props, provider: 'mailerlite', mailerliteForm: { $entry: 'excerpt' } };
    expect(
      collectionSourceProblems(hand, undefined, formDestinationLookup(hand))
        .filter((p) => p.destination)
        .map((p) => p.nodeId)
    ).toEqual([nodeId]);
    expect(submission({ $entry: 'excerpt' })).toBeUndefined();
  });

  it('writes the website’s destination from what it read, never the pasted code to run, and reports no sign-up', async () => {
    const { state } = site(SNIPPETS);
    const source = generateLibrary(state).get(`${RUNTIME_DIR}/${NEWSLETTER_RUNTIME_FILE}`)!;
    const runtime = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`);
    const to = runtime.newsletterDestination('mailerlite', { mailerliteForm: SNIPPETS });
    expect(to.form).toEqual({ kind: 'script', url: SCRIPT_URL, data: { account: '1234567', form: 'a1b2D3' } });
    expect(runtime.newsletterPost(to)).toBeNull();
    expect(runtime.newsletterReports(to, { ok: true, type: 'basic' })).toBe(false);
  });

  it('asks for the visitor’s consent before the script, and not for a link', () => {
    const asking = (typed: string) => {
      const { state } = site(typed);
      state.site.privacyConsent = true;
      return state;
    };
    expect(newsletterEmbedHosts(asking(SNIPPETS))).toEqual(['assets.mailerlite.com']);
    expect(showsConsent(asking(SNIPPETS))).toBe(true);
    expect(newsletterEmbedHosts(asking(SHARE))).toEqual([]);
    expect(showsConsent(asking(SHARE))).toBe(false);
  });

  it('is listed in the handover by its host and place, without the account or form', () => {
    const handover = (typed: string) => {
      const { state, home } = site(typed);
      return projectHandover(
        state,
        [...allTrees(state)].map(({ owner, tree }) => ({
          tree,
          label: owner.kind === 'page' ? state.pages[owner.id].title : owner.kind
        }))
      )
        .split('\n')
        .filter((line) => line.includes('MailerLite'))
        .map((line) => ({ line, placed: line.includes(state.pages[home.id].title) }));
    };
    const [shown] = handover(SNIPPETS);
    expect(shown.line).toContain('MailerLite newsletter sign-ups, through its own form embedded from `assets.mailerlite.com`');
    expect(shown.placed).toBe(true);
    expect(shown.line).not.toMatch(/1234567|a1b2D3/);
    const [linked] = handover(SHARE);
    expect(linked.line).toContain('MailerLite newsletter sign-ups, on its own sign-up page at `dashboard.mailerlite.com`');
    expect(linked.line).not.toMatch(/1234567|99298147153479157/);
    expect(handover('')[0].line).toContain('MailerLite newsletter sign-ups (not set up yet)');
  });
});
