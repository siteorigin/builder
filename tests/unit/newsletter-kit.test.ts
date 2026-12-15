/**
 * The Kit connection (#5793), the app's own `kit` provider: what a Signup form reads from a form ID, a pasted
 * subscription address or Kit's HTML embed code, what it refuses, and what follows from registering it: the checks,
 * the protections, the website's runtime and pages, and the handover.
 */
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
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
  formServiceSetup,
  newsletterPasted,
  newsletterSubmission
} from '@shared/form-contract';
import { formDestinationProps } from '@engine/form-destinations';
import { guestDestinationChange } from '@engine/guest-edits';
import { unkeptProp } from '@shared/draft-copies';
import { checkEditBatch } from '@shared/live/capabilities';
import { applyOperations } from '@pipeline/apply';
import { websiteFormProblems } from '@pipeline/validate';
import { RUNTIME_DIR, generateLibrary, generateProject } from '@generator/index';
import { projectHandover } from '../../src/main/handover';
import { allTrees } from '@engine/tree';

const ACTION = 'https://app.kit.com/forms/8708244/subscriptions';
const LEGACY = 'https://app.convertkit.com/forms/8708244/subscriptions';

/** Kit's HTML embed code, as its form's Embed dialog gives it (shortened). */
const embed = (action: string) => `<script src="https://f.convertkit.com/ckjs/ck.5.js"></script>
<form action="${action}" class="seva-form formkit-form" method="post" data-sv-form="8708244" data-uid="81607928f0" data-options="{&quot;settings&quot;:{&quot;after_subscribe&quot;:{&quot;success_message&quot;:&quot;Check your email &gt; confirm&quot;}}}" data-note='a > b'>
  <div class="formkit-field"><input class="formkit-input" name="fields[first_name]" type="text"></div>
  <div class="formkit-field"><input class="formkit-input" name="email_address" required=""></div>
  <button data-element="submit">Subscribe</button>
</form>`;

/** A business site whose Signup form, as a version offering Kit would be, is placed on Home. */
function site(kitForm: string) {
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
    source: def.source!.includes(NEWSLETTER_IMPORT) ? def.source : def.source!.replace('<script>', `<script>\n\t${NEWSLETTER_IMPORT}`),
    properties: {
      ...def.properties,
      provider: { ...menu, options: [...menu.options.filter((o) => o.value !== 'kit'), { value: 'kit', label: 'Kit' }] },
      kitForm: { type: 'string', label: 'Kit form', default: '', multiline: true }
    }
  };
  state.components[node.definitionId] = offering;
  const fields = [
    { id: 'f1', label: 'Name', type: 'text' },
    { id: 'f2', label: 'Email', type: 'email' }
  ];
  node.props = { ...node.props, provider: 'kit', kitForm, fields };
  return { state, home, nodeId, def: offering, node };
}

const submission = (typed: string) => {
  const { def, node } = site(typed);
  return newsletterSubmission(def, node.props as Record<string, unknown>);
};

describe('the Kit connection', () => {
  it('is offered to the Signup form alone', () => {
    expect(formProviders('block.signup')).toContainEqual(['kit', 'Kit']);
    for (const other of ['contact.form', 'hero.banner']) expect(formProviders(other)).toEqual(FORM_PROVIDERS);
  });

  it('takes a form ID, a subscription address or the embed code, and posts to Kit under its field names', () => {
    for (const typed of ['8708244', '  8708244 ', ACTION, `${ACTION}/`, embed(ACTION), embed(ACTION).replace(/\n */g, ' ')])
      expect(submission(typed), typed).toMatchObject({
        mode: 'native-post',
        action: ACTION,
        fields: { email: { as: 'email_address' }, name: { as: 'fields[first_name]' } },
        hidden: {},
        confirmsDelivery: false
      });
    // An older ConvertKit address is posted to where it says.
    for (const typed of [LEGACY, embed(LEGACY)]) expect(submission(typed), typed).toMatchObject({ action: LEGACY });
    expect(submission(`<FORM method=post ACTION='${ACTION}'></FORM>`)).toMatchObject({ action: ACTION });
  });

  it('refuses anything else, and says what to paste', () => {
    for (const typed of [
      'harbour',
      '0',
      '-1',
      '12a',
      '12.5',
      '87 08244',
      'http://app.kit.com/forms/8708244/subscriptions',
      'https://evil.example/forms/8708244/subscriptions',
      'https://app.kit.com.evil.example/forms/8708244/subscriptions',
      'https://kit.com/forms/8708244/subscriptions',
      'https://user@app.kit.com/forms/8708244/subscriptions',
      'https://app.kit.com:8443/forms/8708244/subscriptions',
      'https://app.kit.com/forms/harbour/subscriptions',
      'https://app.kit.com/forms/8708244',
      `${ACTION}/extra`,
      `${ACTION}?tag=spring`,
      `${ACTION}#top`,
      'https://app.kit.com/forms/1/../2/subscriptions',
      'javascript:alert(1)',
      embed('https://evil.example/forms/8708244/subscriptions'),
      embed('/forms/8708244/subscriptions'),
      `<form data-action="${ACTION}" action="https://evil.example/"></form>`,
      `<form data-action="${ACTION}"></form>`,
      `<form action="https://evil.example/" action="${ACTION}"></form>`,
      `${embed(ACTION)}\n${embed('https://app.kit.com/forms/2/subscriptions')}`,
      `<!-- ${embed(ACTION)} -->`,
      `<a href="${ACTION}">Subscribe</a>`,
      `<script>const example = '<form action="${ACTION}"></form>';</script>`,
      `<style>/* <form action="${ACTION}"> */</style>`,
      `<textarea><form action="${ACTION}"></textarea>`,
      `<div data-example='<form action="${ACTION}">'></div>`,
      `<template><template></template><form action="${ACTION}"></form></template>`,
      embed(ACTION).replace('<button', '<button formaction="https://app.kit.com/forms/2/subscriptions"'),
      '<script async data-uid="81607928f0" src="https://studio.kit.com/81607928f0/index.js"></script>'
    ]) {
      const { def, node } = site(typed);
      expect(formConnectionProblem(def, node.props as Record<string, unknown>, {}), typed).toBe(
        NEWSLETTER_PROVIDERS.get('kit')!.settings[0].invalid
      );
      expect(submission(typed), typed).toBeUndefined();
    }
    const { def, node } = site('');
    expect(formConnectionProblem(def, node.props as Record<string, unknown>, {})).toBe(
      NEWSLETTER_PROVIDERS.get('kit')!.settings[0].missing
    );
  });

  it('saves a pasted embed code as its address, however long the code is', () => {
    // Kit's own code carries its styles with it, far past what a setting may hold.
    const long = embed(ACTION).replace('<button', `<style>${'.formkit-field { margin: 0 }\n'.repeat(400)}</style><button`);
    expect(long.length).toBeGreaterThan(4096);
    expect(newsletterPasted('kit', 'kitForm', `\n${long}\n`)).toBe(ACTION);
    for (const typed of ['8708244', ACTION, embed('https://evil.example/forms/1/subscriptions')])
      expect(newsletterPasted('kit', 'kitForm', typed), typed).toBeUndefined();
    expect(newsletterPasted('buttondown', 'buttondownUsername', embed(ACTION))).toBeUndefined();
    expect(newsletterPasted('endpoint', 'kitForm', long)).toBeUndefined();
  });

  // Backtracking over these would outlast the test's time limit.
  it('reads a large malformed paste without stalling', () => {
    for (const typed of [`<a${'x'.repeat(200_000)}`, '<a '.repeat(60_000)])
      expect(newsletterPasted('kit', 'kitForm', typed)).toBeUndefined();
  });

  it('is found by the checks before publishing until its form is there', () => {
    const problems = (typed: string) => websiteFormProblems(site(typed).state).map((p) => p.message);
    for (const typed of ['', 'https://evil.example/harbour'])
      expect(problems(typed).join('\n'), typed).toMatch(/not connected to Kit, so visitors cannot sign up/);
    expect(problems('8708244').join('\n')).not.toMatch(/Kit/);
  });

  it('shows its setup words, with what Kit keeps, and a link in the inspector', () => {
    const { state, def, node } = site('8708244');
    const service = formServiceSetup(def, node.props as Record<string, unknown>, state.site)!;
    expect(service.prop).toBe('kitForm');
    expect(service.links).toEqual([{ name: 'Kit', url: 'https://kit.com' }]);
    expect(service.setup).toContain('make anything else your Kit form requires optional');
    expect(service.hidden).not.toContain('kitForm');
    expect(service.hidden).toEqual(expect.arrayContaining(['endpoint', 'accessKey', 'successMessage', 'redirect']));
  });

  it('keeps a guest from changing where sign-ups go', () => {
    const { state, home, nodeId, def } = site('8708244');
    expect(FORM_DESTINATIONS).toContain('kitForm');
    expect(formDestinationProps(state).get(def.id)).toContain('kitForm');
    const changed = applyOperations(state, [
      { type: 'instance.setProp', owner: home, nodeId, prop: 'kitForm', value: '999' } as EditOperation
    ]).state;
    expect(guestDestinationChange(state, changed)).toMatch(/Only the host can change where/);
    expect(
      checkEditBatch('collaborator', {
        operations: [{ type: 'instance.setProp', owner: home, nodeId, prop: 'kitForm', value: '999' }]
      })
    ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(unkeptProp('kitForm')).toBe(true);
  });

  it('writes the website’s destination, found by the pasted embed code, and pages that still compile', async () => {
    const pasted = embed(ACTION);
    const { state } = site(pasted);
    const source = generateLibrary(state).get(`${RUNTIME_DIR}/${NEWSLETTER_RUNTIME_FILE}`)!;
    const runtime = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`);
    const to = runtime.newsletterDestination('kit', { kitForm: pasted });
    expect(to).toMatchObject({ action: ACTION, names: { email: 'email_address', name: 'fields[first_name]' }, hidden: {} });
    expect(runtime.newsletterPost(to)).toEqual({ method: 'POST', action: ACTION });
    expect(runtime.newsletterNames(to, ['name', 'email'], ['text', 'email'])).toEqual(['fields[first_name]', 'email_address']);
    expect(runtime.newsletterReports(to, { ok: true, type: 'basic' })).toBe(false);
    // The embed code holds a </script>: the pages that carry it as a setting must still be Svelte, and load nothing of Kit's.
    const pages = [...generateProject(state)].filter(([path]) => path.endsWith('.svelte'));
    const carrying = pages.filter(([, code]) => String(code).includes('81607928f0'));
    expect(carrying.length).toBeGreaterThan(0);
    for (const [path, code] of carrying) expect(() => compile(String(code), { filename: path }), path).not.toThrow();
  });

  it('is listed in the handover by its host, without the form ID', () => {
    const handover = (state: ProjectState) =>
      projectHandover(
        state,
        [...allTrees(state)].map(({ owner, tree }) => ({ tree, label: owner.kind }))
      );
    const text = handover(site('8708244').state);
    expect(text).toContain('Kit newsletter sign-ups, posted to `app.kit.com`');
    expect(text).not.toContain('8708244');
    expect(handover(site('').state)).toContain('Kit newsletter sign-ups (not set up yet)');
  });
});
