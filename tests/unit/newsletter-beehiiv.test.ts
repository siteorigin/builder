/**
 * The Beehiiv connection (#5778), the app's own `beehiiv` provider: the form or subscribe page a Signup form reads from
 * a pasted embed code or address, what it refuses, and what follows from registering it: the checks, the protections,
 * the website's runtime, consent and the handover.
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
import { formDestinationProps } from '@engine/form-destinations';
import { guestDestinationChange } from '@engine/guest-edits';
import { unkeptProp } from '@shared/draft-copies';
import { checkEditBatch } from '@shared/live/capabilities';
import { applyOperations } from '@pipeline/apply';
import { websiteFormProblems } from '@pipeline/validate';
import { compile } from 'svelte/compiler';
import { RUNTIME_DIR, generateLibrary, generateProject } from '@generator/index';
import { newsletterHosts } from '@generator/privacy-consent';
import { projectHandover } from '../../src/main/handover';
import { allTrees } from '@engine/tree';

const ID = 'edf41519-9892-48c8-ae15-411e4bd20d5e';
const SLIM = `https://embeds.beehiiv.com/${ID}?slim=true`;
const FRAMED = `https://subscribe-forms.beehiiv.com/${ID}`;
const FORM = `https://subscribe-forms.beehiiv.com/v3/forms/${ID}`;
const HOSTED = 'https://harbour-notes.beehiiv.com/subscribe';
const STYLE = 'style="margin: 0; border-radius: 0px !important; background-color: transparent;"';
/** The three embed codes Beehiiv has given out, as it writes them. */
const LOADER_CODE = `<script async src="https://subscribe-forms.beehiiv.com/v3/loader.js" data-beehiiv-form="${ID}"></script>`;
const FRAME_CODE = `<script async src="https://subscribe-forms.beehiiv.com/embed.js"></script><iframe src="${FRAMED}" class="beehiiv-embed" data-test-id="beehiiv-embed" frameborder="0" scrolling="no" style="width: 660px; height: 291px; margin: 0; max-width: 100%;"></iframe>`;
const ATTRIBUTION = '<script type="text/javascript" async src="https://subscribe-forms.beehiiv.com/attribution.js"></script>';
const SLIM_CODE = `<iframe src="${SLIM}" data-test-id="beehiiv-embed" height="52" frameborder="0" scrolling="no" ${STYLE}></iframe>`;

/** A business site whose Signup form, as a version offering Beehiiv would be, is placed on Home. */
function site(beehiivForm: string) {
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
    source: def.source!.replace(/<script[^>]*>/, (open) => `${open}\n\t${NEWSLETTER_IMPORT}\n\t${NEWSLETTER_FORM_IMPORT}`),
    properties: {
      ...def.properties,
      provider: { ...menu, options: [...menu.options, { value: 'beehiiv', label: 'Beehiiv' }] },
      beehiivForm: { type: 'string', label: 'Beehiiv form', default: '' }
    }
  };
  state.components[node.definitionId] = offering;
  node.props = { ...node.props, provider: 'beehiiv', beehiivForm };
  return { state, home, nodeId, def: offering, node };
}

const submission = (typed: string) => {
  const { def, node } = site(typed);
  return newsletterSubmission(def, node.props as Record<string, unknown>);
};
const problem = (typed: string) => {
  const { def, node } = site(typed);
  return formConnectionProblem(def, node.props as Record<string, unknown>, {});
};
const handover = (state: ProjectState) =>
  projectHandover(
    state,
    [...allTrees(state)].map(({ owner, tree }) => ({ tree, label: owner.kind === 'page' ? state.pages[owner.id].title : owner.kind }))
  );

describe('the Beehiiv connection', () => {
  it('is offered to the Signup form alone', () => {
    expect(formProviders('block.signup')).toContainEqual(['beehiiv', 'Beehiiv']);
    for (const other of ['contact.form', 'hero.banner']) expect(formProviders(other)).toEqual(FORM_PROVIDERS);
  });

  it('reads the form’s address from each embed code Beehiiv gives, or the address itself', () => {
    for (const [typed, url] of [
      [LOADER_CODE, FORM],
      [`<!-- BEEHIIV:START -->\n${LOADER_CODE}\n<!-- BEEHIIV:END -->`, FORM],
      [FRAME_CODE, FRAMED],
      [`${FRAME_CODE}\n${ATTRIBUTION}`, FRAMED],
      [SLIM_CODE, SLIM],
      [`  ${SLIM_CODE}  `, SLIM],
      [SLIM_CODE.replaceAll('"', "'"), SLIM],
      [SLIM_CODE.replace('?slim=true', ''), SLIM.replace('?slim=true', '')],
      [SLIM, SLIM],
      [FRAMED, FRAMED],
      [FORM, FORM],
      [FORM.replace(ID, ID.toUpperCase()), FORM]
    ])
      expect(submission(typed), typed).toEqual({
        provider: 'beehiiv',
        mode: 'provider-form',
        form: { kind: 'embed', url },
        confirmsDelivery: false
      });
  });

  it('links to a publication’s subscribe page at its beehiiv.com address', () => {
    for (const typed of [HOSTED, `${HOSTED}/`, 'https://Harbour-Notes.beehiiv.com/subscribe'])
      expect(submission(typed), typed).toMatchObject({ mode: 'provider-form', form: { kind: 'hosted', url: HOSTED } });
  });

  it('refuses anything else, and says what to paste', () => {
    for (const typed of [
      'harbour-notes',
      ID,
      'javascript:alert(1)',
      `data:text/html,${SLIM}`,
      SLIM.replace('https:', 'http:'),
      SLIM.replace('https:', ''),
      HOSTED.replace('https:', 'http:'),
      // Lookalikes, and addresses that only mention Beehiiv's.
      `https://embeds.beehiiv.com.evil.example/${ID}`,
      `https://embeds.beehiiv.com@evil.example/${ID}`,
      `https://user@embeds.beehiiv.com/${ID}`,
      `https://embeds.beehiiv.com:8443/${ID}`,
      `https://embeds-beehiiv.com/${ID}`,
      `https://evil.example/?u=${SLIM}`,
      'https://harbour.beehiiv.com.evil.example/subscribe',
      'https://harbourbeehiiv.com/subscribe',
      'https://a.b.beehiiv.com/subscribe',
      // Beehiiv's, but no form or subscribe page.
      'https://embeds.beehiiv.com/',
      `${SLIM}&redirect=https://evil.example`,
      `${SLIM}#top`,
      `https://embeds.beehiiv.com/${ID}/../other`,
      'https://subscribe-forms.beehiiv.com/v3/loader.js',
      'https://www.beehiiv.com/subscribe',
      'https://app.beehiiv.com/subscribe',
      'https://embeds.beehiiv.com/subscribe',
      'https://harbour.beehiiv.com',
      'https://harbour.beehiiv.com/p/first-edition',
      `${HOSTED}?email=a@example.com`,
      // A custom domain can't be told from any other site.
      'https://news.harbour.example/subscribe',
      // Codes that aren't one of Beehiiv's, whole and alone.
      SLIM_CODE.replace('embeds.beehiiv.com', 'evil.example'),
      SLIM_CODE.replace('src=', 'src="https://evil.example" src='),
      SLIM_CODE.replace('</iframe>', ''),
      SLIM_CODE.replace('</iframe>', '<b>x</b></iframe>'),
      `${SLIM_CODE}${SLIM_CODE}`,
      `${SLIM_CODE}<p>Join us</p>`,
      `${LOADER_CODE}<script>alert(1)</script>`,
      `${LOADER_CODE}<script src="https://evil.example/x.js"></script>`,
      LOADER_CODE.replace('></script>', '>alert(1)</script>'),
      LOADER_CODE.replace(ID, '../../evil'),
      LOADER_CODE.replace(/ data-beehiiv-form="[^"]*"/, ''),
      LOADER_CODE.replace('subscribe-forms.beehiiv.com', 'subscribe-forms.beehiiv.com.evil.example'),
      ATTRIBUTION,
      `<iframe srcdoc="<script>alert(1)</script>"></iframe>`,
      SLIM_CODE.replace('></iframe>', ' srcdoc="Win a prize"></iframe>'),
      SLIM_CODE.replace('></iframe>', ' onload="alert(1)"></iframe>'),
      `${SLIM_CODE}<!--${'x'.repeat(5000)}-->`
    ]) {
      expect(problem(typed), typed).toBe(NEWSLETTER_PROVIDERS.get('beehiiv')!.settings[0].invalid);
      expect(submission(typed), typed).toBeUndefined();
    }
    expect(problem('')).toBe('Add your Beehiiv form’s embed code, or your publication’s subscribe page address.');
  });

  it('is found by the checks before publishing until its form is there', () => {
    const problems = (typed: string) => websiteFormProblems(site(typed).state).map((p) => p.message);
    for (const typed of ['', 'https://evil.example/subscribe'])
      expect(problems(typed).join('\n'), typed).toMatch(/not connected to Beehiiv, so visitors cannot sign up/);
    for (const typed of [LOADER_CODE, HOSTED]) expect(problems(typed).join('\n'), typed).not.toMatch(/Beehiiv/);
  });

  it('says how to set it up and how its form takes the sign-up, and hides what the form leaves unused', () => {
    const setup = (typed: string) => {
      const { state, def, node } = site(typed);
      return formServiceSetup(def, node.props as Record<string, unknown>, state.site)!;
    };
    const embedded = setup(LOADER_CODE);
    expect(embedded.prop).toBe('beehiivForm');
    expect(embedded.setup).toContain('choose Get embed code');
    expect(embedded.newsletter?.note).toBe(NEWSLETTER_NOTES.embed('Beehiiv'));
    expect(embedded.hidden).not.toContain('beehiivForm');
    expect(embedded.hidden).toEqual(expect.arrayContaining(['endpoint', 'accessKey', 'fields', 'submitLabel', 'successMessage']));
    const hosted = setup(HOSTED);
    expect(hosted.newsletter?.note).toBe(NEWSLETTER_NOTES.hosted('Beehiiv'));
    expect(hosted.hidden).not.toContain('submitLabel');
  });

  it('keeps a guest from changing where sign-ups go', () => {
    const { state, home, nodeId, def } = site(LOADER_CODE);
    expect(FORM_DESTINATIONS).toContain('beehiivForm');
    expect(formDestinationProps(state).get(def.id)).toContain('beehiivForm');
    const mallory = { type: 'instance.setProp', owner: home, nodeId, prop: 'beehiivForm', value: 'https://mallory.beehiiv.com/subscribe' };
    expect(guestDestinationChange(state, applyOperations(state, [mallory as EditOperation]).state)).toMatch(
      /Only the host can change where/
    );
    expect(checkEditBatch('collaborator', { operations: [mallory] })).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    // Nor is it kept with a draft copy of a form's settings.
    expect(unkeptProp('beehiivForm')).toBe(true);
  });

  it('writes the website’s destination from a pasted code, posting nothing and reporting no sign-up', async () => {
    for (const [typed, form] of [
      [FRAME_CODE, { kind: 'embed', url: FRAMED }],
      [HOSTED, { kind: 'hosted', url: HOSTED }]
    ] as const) {
      const source = generateLibrary(site(typed).state).get(`${RUNTIME_DIR}/${NEWSLETTER_RUNTIME_FILE}`)!;
      const runtime = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`);
      const to = runtime.newsletterDestination('beehiiv', { beehiivForm: typed });
      expect(to).toMatchObject({ mode: 'provider-form', form });
      expect(runtime.newsletterPost(to)).toBeNull();
      expect(runtime.newsletterReports(to, { ok: true, type: 'basic' })).toBe(false);
    }
  });

  it('holds the embedded form back for consent by the site it loads from, and a link to the subscribe page not at all', () => {
    expect(newsletterHosts(site(LOADER_CODE).state)).toEqual(['subscribe-forms.beehiiv.com']);
    expect(newsletterHosts(site(SLIM_CODE).state)).toEqual(['embeds.beehiiv.com']);
    expect(newsletterHosts(site(HOSTED).state)).toEqual([]);
  });

  it('keeps a pasted code as text in the page’s source, which still compiles', () => {
    const files = generateProject(site(FRAME_CODE).state);
    const pages = [...files].filter(([path, text]) => path.endsWith('.svelte') && String(text).includes('beehiiv-embed'));
    expect(pages.length).toBeGreaterThan(0);
    for (const [path, text] of pages) {
      const { js } = compile(String(text), { filename: path, generate: 'server' });
      // Handed to the form as a setting, never written out as markup of the page's own.
      expect(js.code, path).not.toMatch(/push\([^)]*<iframe/);
    }
  });

  it('is listed in the handover by its host and page, without the form’s address', () => {
    const embedded = handover(site(LOADER_CODE).state);
    expect(embedded).toMatch(/- Home: .*Beehiiv newsletter sign-ups, through its own form embedded from `subscribe-forms\.beehiiv\.com`/);
    expect(embedded).not.toContain(ID);
    expect(handover(site(HOSTED).state)).toContain('Beehiiv newsletter sign-ups, on its own sign-up page at `harbour-notes.beehiiv.com`');
    expect(handover(site('').state)).toContain('Beehiiv newsletter sign-ups (not set up yet)');
  });
});
