/**
 * The Mailchimp connection (#5794), the app's own `mailchimp` provider: what a Signup form reads from a subscribe
 * address or pasted embedded form code, what it refuses, and what follows from registering it: the checks, the
 * protections, the website's runtime and the handover.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, EnumProp, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import {
  FORM_DESTINATIONS,
  FORM_PROVIDERS,
  NEWSLETTER_IMPORT,
  NEWSLETTER_PROVIDERS,
  NEWSLETTER_RUNTIME_FILE,
  formConnectionProblem,
  formProviders,
  newsletterPasted,
  newsletterSubmission
} from '@shared/form-contract';
import { formDestinationProps } from '@engine/form-destinations';
import { guestDestinationChange } from '@engine/guest-edits';
import { checkEditBatch } from '@shared/live/capabilities';
import { applyOperations } from '@pipeline/apply';
import { websiteFormProblems } from '@pipeline/validate';
import { RUNTIME_DIR, generateLibrary } from '@generator/index';
import { projectHandover } from '../../src/main/handover';
import { allTrees } from '@engine/tree';

const U = '1a2b3c4d5e6f7a8b9c0d1e2f3';
const ID = '0f1e2d3c4b';
const F = '00a1b2e3f0';
const HOST = 'https://harbour.us21.list-manage.com';
const PLAIN = `${HOST}/subscribe/post?u=${U}&id=${ID}`;
const WITH_FORM = `${PLAIN}&f_id=${F}`;

/** The shape of Mailchimp's embedded form code: styles, the form with its hidden anti-bot input, and its scripts. */
const code = (action: string) => `<div id="mc_embed_shell">
  <link href="//cdn-images.mailchimp.com/embedcode/classic-061523.css" rel="stylesheet" type="text/css">
  <style type="text/css">#mc_embed_signup{background:#fff;}</style>
  <div id="mc_embed_signup">
    <form action="${action.replaceAll('&', '&amp;')}" method="post" id="mc-embedded-subscribe-form" name="mc-embedded-subscribe-form" class="validate" target="_blank">
      <input type="email" name="EMAIL" class="required email" id="mce-EMAIL" required="">
      <div aria-hidden="true" style="position: absolute; left: -5000px;"><input type="text" name="b_${U}_${ID}" tabindex="-1" value=""></div>
      <input type="submit" name="subscribe" value="Subscribe">
    </form>
  </div>
  <script type="text/javascript" src="//s3.amazonaws.com/downloads.mailchimp.com/js/mc-validate.js"></script>
  <script type="text/javascript">(function($) { var form = '<form action="https://evil.example">'; }(jQuery));</script>
</div>`;

const FIELDS = [{ label: 'Email', type: 'email' }];

/** A business site whose Signup form, as a version offering Mailchimp would be, is placed on Home. */
function site(mailchimpAction: string, fields: Array<Record<string, unknown>> = FIELDS) {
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
    source: `${NEWSLETTER_IMPORT}\n${def.source}`,
    properties: {
      ...def.properties,
      provider: { ...menu, options: [...menu.options, { value: 'mailchimp', label: 'Mailchimp' }] },
      mailchimpAction: { type: 'string', label: 'Mailchimp form', default: '' }
    }
  };
  state.components[node.definitionId] = offering;
  node.props = { ...node.props, provider: 'mailchimp', mailchimpAction, fields };
  return { state, home, nodeId, def: offering, node };
}

const submission = (typed: string) => {
  const { def, node } = site(typed);
  return newsletterSubmission(def, node.props as Record<string, unknown>);
};

const problem = (typed: string, fields?: Array<Record<string, unknown>>) => {
  const { def, node } = site(typed, fields);
  return formConnectionProblem(def, node.props as Record<string, unknown>, {});
};

const invalid = () => NEWSLETTER_PROVIDERS.get('mailchimp')!.settings[0].invalid;

/** The website's runtime module, not the editor preview's, which posts nothing. */
async function runtime(state: ProjectState) {
  const source = generateLibrary(state).get(`${RUNTIME_DIR}/${NEWSLETTER_RUNTIME_FILE}`)!;
  return import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`);
}

describe('the Mailchimp connection', () => {
  it('is offered to the Signup form alone', () => {
    expect(formProviders('block.signup')).toContainEqual(['mailchimp', 'Mailchimp']);
    for (const other of ['contact.form', 'hero.banner']) expect(formProviders(other)).toEqual(FORM_PROVIDERS);
  });

  it('takes the subscribe address or the embedded form code, keeps the form ID, and posts EMAIL with the honeypot', () => {
    for (const [typed, action] of [
      [PLAIN, PLAIN],
      [`  ${WITH_FORM} `, WITH_FORM],
      [WITH_FORM.replaceAll('&', '&amp;'), WITH_FORM],
      [`${HOST}/subscribe/post?id=${ID}&u=${U}&f_id=&extra=1`, PLAIN],
      [`https://us5.list-manage.com/subscribe/post?u=${U}&id=${ID}`, `https://us5.list-manage.com/subscribe/post?u=${U}&id=${ID}`],
      [code(WITH_FORM), WITH_FORM],
      // Mailchimp's own example names the account by its domain, and tags where a visitor signed up.
      [
        `https://mailchimp.com.us8.list-manage.com/subscribe/post?u=${U}&id=${ID}&SIGNUP=Home%20page`,
        `https://mailchimp.com.us8.list-manage.com/subscribe/post?u=${U}&id=${ID}&SIGNUP=Home%20page`
      ],
      [code(PLAIN.replace('https:', '')), PLAIN]
    ])
      expect(submission(typed), typed).toMatchObject({
        mode: 'native-post',
        action,
        fields: { email: { as: 'EMAIL' } },
        hidden: { [`b_${U}_${ID}`]: '' },
        confirmsDelivery: false
      });
  });

  it('saves the address a pasted form posts to, and leaves any other paste as it is', () => {
    expect(newsletterPasted('mailchimp', 'mailchimpAction', `\n${code(WITH_FORM)}\n`)).toBe(WITH_FORM);
    expect(newsletterPasted('mailchimp', 'mailchimpAction', WITH_FORM)).toBeUndefined();
    expect(newsletterPasted('mailchimp', 'mailchimpAction', code('https://evil.example/subscribe'))).toBeUndefined();
  });

  it('refuses lookalike hosts, other paths, missing IDs and code that posts elsewhere', () => {
    const query = `/subscribe/post?u=${U}&id=${ID}`;
    for (const typed of [
      `http://harbour.us21.list-manage.com${query}`,
      `https://list-manage.com${query}`,
      `https://harbour.list-manage.com${query}`,
      `https://harbour.us21.list-manage.com.evil.example${query}`,
      `https://harbour.us21.evil-list-manage.com${query}`,
      `https://evil.example/harbour.us21.list-manage.com${query}`,
      `https://harbour.us21.list-manage.com@evil.example${query}`,
      `https://evil.example\\@harbour.us21.list-manage.com${query}`,
      `https://harbour.us21.list-manage.com:8443${query}`,
      `${HOST}/subscribe?u=${U}&id=${ID}`,
      `${HOST}/subscribe/post?u=${U}`,
      `${HOST}/subscribe/post?id=${ID}`,
      `${PLAIN}&id=other`,
      `${PLAIN}&f_id=a%20b`,
      `${PLAIN}#top`,
      code(`https://evil.example${query}`),
      `${code(PLAIN)}${code(PLAIN)}`,
      `<!-- <form action="${PLAIN}"> -->`,
      `<iframe><form action="${PLAIN}"></form></iframe>`,
      `<noscript><form action="${PLAIN}"></form></noscript>`,
      `<form action="${PLAIN}"><button formaction="https://evil.example">Go</button></form>`
    ]) {
      expect(problem(typed), typed).toBe(invalid());
      expect(submission(typed), typed).toBeUndefined();
    }
    expect(problem('')).toBe(NEWSLETTER_PROVIDERS.get('mailchimp')!.settings[0].missing);
  });

  it('reads the attributes a browser would, and a broken paste without stalling', () => {
    // A non-breaking space parts nothing in HTML, so this `action` is inside another attribute's name.
    const hidden = `<form data\u00a0action="${PLAIN.replace('harbour', 'other')}" action="${PLAIN}"></form>`;
    expect(newsletterPasted('mailchimp', 'mailchimpAction', hidden)).toBe(PLAIN);
    const started = performance.now();
    expect(newsletterPasted('mailchimp', 'mailchimpAction', `<script>${'</script '.repeat(40_000)}`)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('sends a first and last name under Mailchimp’s merge tags, in the checks and on the website', async () => {
    const fields = [
      { label: 'First name', type: 'text' },
      { label: 'Last name', type: 'text' },
      { label: 'Email', type: 'email' }
    ];
    const { state } = site(PLAIN, fields);
    const { newsletterDestination, newsletterNames } = await runtime(state);
    const to = newsletterDestination('mailchimp', { mailchimpAction: PLAIN });
    expect(newsletterNames(to, ['first-name', 'last-name', 'email'], ['text', 'text', 'email'])).toEqual(['FNAME', 'LNAME', 'EMAIL']);
    expect(newsletterNames(to, ['fname', 'lname', 'address'], ['text', 'text', 'email'])).toEqual(['FNAME', 'LNAME', 'EMAIL']);
    expect(newsletterNames(to, ['name', 'email'], ['text', 'email'])).toEqual(['FNAME', 'EMAIL']);
    expect(problem(PLAIN, fields)).toBeUndefined();
    // Two fields Mailchimp would read as the last name, or as the first.
    expect(problem(PLAIN, [...fields, { label: 'lname', type: 'text' }])).toMatch(/Mailchimp reads “LNAME” as one of its own fields/);
    expect(problem(PLAIN, [...fields, { label: 'Name', type: 'text' }])).toMatch(/Mailchimp reads “FNAME” as one of its own fields/);
  });

  it('is found by the checks before publishing until its form is there', () => {
    const problems = (typed: string) =>
      websiteFormProblems(site(typed).state)
        .map((p) => p.message)
        .join('\n');
    for (const typed of ['', 'https://evil.example/subscribe'])
      expect(problems(typed), typed).toMatch(/not connected to Mailchimp, so visitors cannot sign up/);
    expect(problems(PLAIN)).not.toMatch(/Mailchimp/);
  });

  it('keeps a guest from changing where sign-ups go', () => {
    const { state, home, nodeId, def } = site(PLAIN);
    expect(FORM_DESTINATIONS).toContain('mailchimpAction');
    expect(formDestinationProps(state).get(def.id)).toContain('mailchimpAction');
    const operation = { type: 'instance.setProp', owner: home, nodeId, prop: 'mailchimpAction', value: WITH_FORM } as EditOperation;
    expect(guestDestinationChange(state, applyOperations(state, [operation]).state)).toMatch(/Only the host can change where/);
    expect(checkEditBatch('collaborator', { operations: [operation] })).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED' }
    });
  });

  it('writes a plain POST the page never reports as delivered', async () => {
    const { newsletterDestination, newsletterPost, newsletterReports } = await runtime(site(WITH_FORM).state);
    const to = newsletterDestination('mailchimp', { mailchimpAction: WITH_FORM });
    expect(newsletterPost(to)).toEqual({ method: 'POST', action: WITH_FORM });
    expect(to.hidden).toEqual({ [`b_${U}_${ID}`]: '' });
    expect(newsletterReports(to, { ok: true, type: 'basic' })).toBe(false);
  });

  it('is listed in the handover by its host, without the account or audience', () => {
    const handover = (typed: string) => {
      const { state } = site(typed);
      return projectHandover(
        state,
        [...allTrees(state)].map(({ owner, tree }) => ({ tree, label: owner.kind }))
      );
    };
    const text = handover(WITH_FORM);
    expect(text).toContain('Mailchimp newsletter sign-ups, posted to `harbour.us21.list-manage.com`');
    expect(text).not.toContain(U);
    expect(text).not.toContain(ID);
    expect(handover('')).toContain('Mailchimp newsletter sign-ups (not set up yet)');
  });
});
