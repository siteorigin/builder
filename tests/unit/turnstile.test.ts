/**
 * Cloudflare Turnstile on the theme's forms (#2625), as the editor and the generator know it: which services offer it,
 * what is said of its keys, which websites show it (and so ask for consent and carry its words), and that the editor's
 * preview and SiteOrigin Studio's hidden windows never load it. tests/unit/turnstile-browser.test.ts drives the check itself.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { installComponent, makeInstance } from '@engine/install';
import { startFreshSite } from '@engine/fresh-site';
import { validateState, websiteFormNotes } from '@pipeline/validate';
import { RUNTIME_DIR, generateProject, generateVisitorTextJs, publishedHead } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { consentPolicy, showsConsent } from '@generator/privacy-consent';
import { TURNSTILE_KEYS, showsTurnstile } from '@generator/turnstile';
import { formServiceSetup, formUnsendable, siteKeyTooLong, turnstileKeyProblem, turnstileOn } from '@shared/form-contract';
import { TURNSTILE_ORIGIN, quietRequest } from '@shared/integrations';
import { destinationForDiagnostic, formDestinationField, noteState } from '../../src/renderer/src/lib/destinations';

const KEY = '0x4AAAAAAADnPIDROrmt1Wwj';
const ENDPOINT = 'https://formspree.io/f/mknqwzrb';
const ON = { provider: 'endpoint', endpoint: ENDPOINT, turnstileSiteKey: KEY };
const forms = ['contact.form', 'block.signup'].map(
  (id) => [id, getTheme('foundation').components.find((c) => c.componentId === id)!] as const
);
const fresh = () => createStarterState('business', 'Test Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/** A site with one of the theme's forms on its home page. */
function withForm(props: Record<string, unknown>, componentId = 'contact.form') {
  const s = fresh();
  const def = s.components[installComponent(s, componentId)];
  const node = makeInstance(def, props);
  const home = s.pages[s.site.homePageId];
  home.nodes[node.id] = node;
  home.rootIds.push(node.id);
  return { s, node, def, owner: { kind: 'page' as const, id: home.id } };
}

describe.each(forms)('the site key of %s', (_id, def) => {
  const setup = (props: Record<string, unknown>, deployTarget?: 'node') =>
    formServiceSetup(def, props, deployTarget ? { deployTarget } : {})!;

  it('is offered for a form service’s endpoint and Web3Forms alone, and kept for a switch back', () => {
    expect(def.properties.turnstileSiteKey).toMatchObject({ type: 'string', default: '' });
    for (const props of [{}, { endpoint: ENDPOINT }, { provider: 'web3forms' }])
      expect(setup(props).hidden).not.toContain('turnstileSiteKey');
    for (const [props, target] of [
      [{ provider: 'netlify' }, undefined],
      [{ endpoint: '/api/contact' }, 'node'],
      [{ endpoint: '/api/contact' }, undefined]
    ] as const) {
      expect(setup(props, target).hidden).toContain('turnstileSiteKey');
      expect(setup(props, target).turnstile).toBeUndefined();
      expect(turnstileOn(def, { ...props, turnstileSiteKey: KEY, formName: 'contact' })).toBe(false);
    }
  });

  it('says where the secret key goes, and that Web3Forms needs a paid plan for it', () => {
    const words = (props: Record<string, unknown>) => setup(props).turnstile!.setup;
    expect(words({ provider: 'web3forms' })).toMatch(/secret key goes in the form’s settings at Web3Forms, which needs a paid plan/);
    expect(words({ endpoint: ENDPOINT })).toMatch(
      /At Formspree, open the form’s CAPTCHA section, choose Cloudflare Turnstile under Adjust settings, then paste the secret key/
    );
    // Basin checks nothing until its switch is on, so the hint names the site key, the secret and the switch (#3950).
    expect(words({ endpoint: 'https://usebasin.com/f/abc' })).toMatch(
      /At Basin, open the form’s Settings, then Spam: paste the site key and the secret key, and turn on Require valid a Turnstile response/
    );
    expect(words({ endpoint: 'https://forminit.com/f/abc' })).toMatch(
      /secret key goes in the form’s settings at Forminit \(formerly Getform\), under CAPTCHA/
    );
    // Any other service: whether it verifies anything is the author's to find out.
    for (const endpoint of ['', 'https://forms.example/x', 'https://notformspree.io/f/x'])
      expect(words({ endpoint })).toMatch(/Check that the service verifies Turnstile/);
  });

  it('is on only with a key and a connected service that takes it', () => {
    expect(turnstileOn(def, ON)).toBe(true);
    // The example address takes no check: nothing is sent there (#6861).
    expect(turnstileOn(def, { ...ON, endpoint: 'https://formspree.io/f/abc123' })).toBe(false);
    expect(turnstileOn(def, { provider: 'web3forms', accessKey: 'abc', turnstileSiteKey: KEY })).toBe(true);
    expect(turnstileOn(def, { ...ON, turnstileSiteKey: '  ' })).toBe(false);
    expect(turnstileOn(def, { ...ON, endpoint: '' })).toBe(false);
    expect(turnstileOn(def, { provider: 'web3forms', turnstileSiteKey: KEY })).toBe(false);
    // A connection only known where it is placed may be one too, unless it is known to take none.
    for (const props of [
      { ...ON, endpoint: { $prop: 'to' } },
      { provider: 'web3forms', accessKey: { $prop: 'key' }, turnstileSiteKey: KEY },
      { ...ON, provider: { $prop: 'service' } }
    ])
      expect(turnstileOn(def, props)).toBe(true);
    expect(turnstileOn(def, { ...ON, provider: 'netlify', turnstileSiteKey: { $prop: 'siteKey' } })).toBe(false);
    // A value only known where it is placed may be one.
    expect(turnstileOn(def, { ...ON, turnstileSiteKey: { $prop: 'siteKey' } })).toBe(true);
  });
});

describe('a site key that is not one', () => {
  it('is caught, a secret key above all', () => {
    for (const key of ['', ' ', 'x', KEY, '1x00000000000000000000AA', ` ${KEY} `, 'x'.repeat(32)])
      expect(turnstileKeyProblem(key)).toBeUndefined();
    // Cloudflare's own test secret, and the shortest text too long to be a site key.
    for (const key of ['1x0000000000000000000000000000000AA', 'x'.repeat(33)])
      expect(turnstileKeyProblem(key)).toMatch(/secret key, take it out/);
    for (const key of ['https://example.com', '<div data-sitekey="x">', 'two words here'])
      expect(turnstileKeyProblem(key)).toMatch(/not a Turnstile site key/);
  });

  it.each(['contact.form', 'block.signup'])(
    'is refused before it is saved when it is as long as a secret, and says it may be the secret (%s)',
    (componentId) => {
      const { s, node, owner } = withForm(ON, componentId);
      const set = (value: string) => run(s, { type: 'instance.setProp', owner, nodeId: node.id, prop: 'turnstileSiteKey', value });
      // A secret is never told to be shortened, which would put part of it on the website (#3683).
      for (const secret of ['1x0000000000000000000000000000000AA', `0x4AAAAAAA${'Bq7_k-'.repeat(8)}xy`]) {
        expect(() => set(secret)).toThrow(
          /Cloudflare Turnstile site key: This is too long for a site key\. If it is the secret key, take it out/
        );
        expect(() => set(secret)).not.toThrow(/shorten|longer than/i);
      }
      expect(() => set(`https://example.com/${'x'.repeat(40)}`)).toThrow(/This is not a Turnstile site key/);
      // A key too long only for the spaces around it is told to lose them, never to be cut short.
      for (const padded of [`${'x'.repeat(32)} `, `${' '.repeat(20)}${KEY}`, ' '.repeat(33)]) {
        expect(() => set(padded)).toThrow(/Take out the spaces around the site key/);
        expect(() => set(padded)).not.toThrow(/shorten|longer than/i);
      }
      expect(() => set('x'.repeat(32))).not.toThrow();
      // Placed with the secret already in it, the same.
      expect(() =>
        run(s, {
          type: 'node.insert',
          owner,
          parentId: null,
          index: 0,
          componentId,
          props: { turnstileSiteKey: '1x0000000000000000000000000000000AA' }
        })
      ).toThrow(/If it is the secret key, take it out/);
    }
  );

  it('keeps its words to a form that asks for Turnstile', () => {
    const { def } = withForm(ON);
    const secret = '1x0000000000000000000000000000000AA';
    expect(siteKeyTooLong(def, 'turnstileSiteKey', secret)).toMatch(/secret key, take it out/);
    expect(siteKeyTooLong(def, 'turnstileSiteKey', 'x'.repeat(32))).toBeUndefined();
    expect(siteKeyTooLong(def, 'heading', secret)).toBeUndefined();
    expect(
      siteKeyTooLong(
        { ...def, source: def.source!.replaceAll('/runtime/Turnstile.svelte', '/runtime/Other.svelte') },
        'turnstileSiteKey',
        secret
      )
    ).toBeUndefined();
  });

  it('is a Project health warning that leads to the field, and keeps the form from being called ready', () => {
    const { s, node, def, owner } = withForm({ ...ON, turnstileSiteKey: 'two words here' });
    const found = validateState(s).filter((d) => d.code === 'FORM_TURNSTILE_KEY');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'warning', owner, nodeId: node.id });
    const dest = destinationForDiagnostic(s, found[0])!;
    expect(dest).toEqual({ kind: 'form', owner, nodeId: node.id, setting: 'turnstile' });
    expect(formDestinationField(s, dest as Extract<typeof dest, { kind: 'form' }>)).toEqual({
      prop: 'turnstileSiteKey',
      label: 'Cloudflare Turnstile site key'
    });
    expect(formUnsendable(def, node.props, s.site)).toMatch(/Turnstile site key/);
    // Kept while the form sends elsewhere, where it does nothing, it is no problem.
    const netlify = run(s, { type: 'instance.setProp', owner, nodeId: node.id, prop: 'provider', value: 'netlify' });
    expect(validateState(netlify).filter((d) => d.code === 'FORM_TURNSTILE_KEY')).toEqual([]);
    // Inside a component of the project's own, it is reported there.
    const { [node.definitionId]: form } = s.components;
    const wrapped = structuredClone(s);
    wrapped.components.band = {
      ...structuredClone(form),
      kind: 'managed',
      source: undefined,
      id: 'band',
      componentId: 'band',
      name: 'Band',
      owner: 'project',
      provenance: undefined,
      properties: {},
      tree: { rootIds: [node.id], nodes: { [node.id]: structuredClone(node) } }
    } as unknown as ComponentDefinition;
    expect(
      validateState(wrapped)
        .filter((d) => d.code === 'FORM_TURNSTILE_KEY')
        .map((d) => d.owner)
    ).toContainEqual({ kind: 'component', id: 'band' });
    // A corrected key clears it, and the form is ready to send.
    const right = run(s, { type: 'instance.setProp', owner, nodeId: node.id, prop: 'turnstileSiteKey', value: KEY });
    expect(validateState(right).filter((d) => d.code === 'FORM_TURNSTILE_KEY')).toEqual([]);
    expect(formUnsendable(def, (right.pages[owner.id].nodes[node.id] as InstanceNode).props, right.site)).toBeUndefined();
  });
});

describe('the notes of an export and a publish', () => {
  it('say which form visitors cannot send for its site key, until it is corrected', () => {
    const { s, node, owner } = withForm({ ...ON, turnstileSiteKey: 'two words here' });
    const notes = websiteFormNotes(s);
    expect(notes).toEqual([
      {
        message: expect.stringContaining('site key is not one'),
        // Its words in parts too, for the Publish dialog to say once for every form they are true of (#5946).
        place: expect.any(String),
        subject: expect.any(String),
        cause: 'Its Cloudflare Turnstile site key isn’t a valid key.',
        remedy: expect.any(String),
        destination: { kind: 'form', owner, nodeId: node.id, setting: 'turnstile' }
      }
    ]);
    const said = (state: ProjectState) => noteState(state, notes[0], websiteFormNotes(state));
    expect(said(s)).toBe('open');
    const fix = (value: string) => run(s, { type: 'instance.setProp', owner, nodeId: node.id, prop: 'turnstileSiteKey', value });
    expect(said(fix(KEY))).toBe('fixed');
    // Not connected any more either: the key's own note is fixed all the same.
    const unconnected = run(fix(KEY), { type: 'instance.setProp', owner, nodeId: node.id, prop: 'endpoint', value: '' });
    expect(said(unconnected)).toBe('fixed');
    expect(websiteFormNotes(unconnected).map((n) => n.destination)).toEqual([expect.objectContaining({ setting: 'connection' })]);
  });
});

describe('the website', () => {
  it('has no trace of Turnstile while no form has a key', () => {
    const { s } = withForm({ provider: 'endpoint', endpoint: ENDPOINT });
    const asking = run(s, { type: 'site.update', privacyConsent: true });
    for (const state of [s, asking]) {
      expect(showsTurnstile(state)).toBe(false);
      expect(showsConsent(state)).toBe(false);
      const files = generateProject(state);
      // The loader is there for a key to turn on; nothing on the site calls it, and no page, style or word names it.
      expect(publishedHead(state)).not.toMatch(/turnstile|challenges\.cloudflare/i);
      for (const [path, text] of files)
        if (path !== `${RUNTIME_DIR}/turnstile.js` && path !== `${RUNTIME_DIR}/Turnstile.svelte` && !path.startsWith('siteorigin/'))
          expect(text, path).not.toContain('challenges.cloudflare.com');
      const words = generateVisitorTextJs(state);
      for (const key of TURNSTILE_KEYS) expect(words).not.toContain(key);
    }
    // A key kept on a form that sends elsewhere is no check either.
    expect(showsTurnstile(withForm({ provider: 'netlify', turnstileSiteKey: KEY }).s)).toBe(false);
    expect(showsTurnstile(withForm({ endpoint: '/api/contact', turnstileSiteKey: KEY }).s)).toBe(false);
  });

  it('writes the helper only while a component can show it', () => {
    expect([...generateProject(createStarterState('blank', 'Test', false)).keys()].filter((f) => /turnstile/i.test(f))).toEqual([]);
    const { s } = withForm(ON);
    expect([...generateProject(s).keys()].filter((f) => /turnstile/i.test(f)).sort()).toEqual([
      `${RUNTIME_DIR}/Turnstile.svelte`,
      `${RUNTIME_DIR}/turnstile.js`
    ]);
  });

  it('never loads it in the editor’s preview or SiteOrigin Studio’s hidden windows', () => {
    const files = generateProject(withForm(ON).s, { instrument: true });
    expect(files.has(`${RUNTIME_DIR}/turnstile.js`)).toBe(false);
    expect(files.get(`${RUNTIME_DIR}/Turnstile.svelte`)).not.toMatch(/turnstile\.js|import |<script src/);
    for (const [path, text] of files) if (!path.startsWith('siteorigin/')) expect(text, path).not.toContain('challenges.cloudflare.com');
    expect(quietRequest(`${TURNSTILE_ORIGIN}/turnstile/v0/api.js?render=explicit&onload=soTurnstileReady`, 'script')).toBe(true);
    expect(quietRequest(`${TURNSTILE_ORIGIN}/cdn-cgi/challenge-platform/x`, 'subFrame')).toBe(true);
    expect(quietRequest('https://cloudflare.com/turnstile/v0/api.js', 'script')).toBe(false);
  });

  it('waits for consent on a site that asks, with nothing else to ask about', () => {
    const { s, node, owner } = withForm(ON);
    expect(generateProject(s).get(`${RUNTIME_DIR}/turnstile.js`)).toContain('const ASKS = false;');
    expect(publishedHead(s)).toBe('');
    const asking = run(s, { type: 'site.update', privacyConsent: true });
    expect(showsConsent(asking)).toBe(true);
    const files = generateProject(asking);
    expect(files.get(`${RUNTIME_DIR}/turnstile.js`)).toContain('const ASKS = true;');
    expect(files.get('src/routes/+layout.svelte')).toContain('class="so-consent"');
    expect(files.get('src/lib/siteorigin/styles/site.css')).toContain('.so-consent-settings');
    for (const key of [...TURNSTILE_KEYS, 'consentSettings']) expect(generateVisitorTextJs(asking)).toContain(`"${key}"`);
    // Another key is the same service: the visitor is not asked again. The last one going takes the banner with it.
    const set = (value: string) => run(asking, { type: 'instance.setProp', owner, nodeId: node.id, prop: 'turnstileSiteKey', value });
    expect(publishedHead(set('1x00000000000000000000AA'))).toBe(publishedHead(asking));
    expect(showsConsent(set(''))).toBe(false);
    // A choice made before Turnstile was added does not answer for it.
    expect(consentPolicy('<script></script>', true)).not.toBe(consentPolicy('<script></script>'));
  });

  it('counts a form wherever the website shows it, and nowhere else', () => {
    // On a draft, it is not on the website.
    const { s, node, owner } = withForm(ON);
    const contact = Object.values(s.pages).find((p) => p.id !== s.site.homePageId)!;
    const moved = structuredClone(s);
    delete moved.pages[s.site.homePageId].nodes[node.id];
    moved.pages[s.site.homePageId].rootIds = moved.pages[s.site.homePageId].rootIds.filter((id) => id !== node.id);
    expect(showsTurnstile(moved)).toBe(false);
    moved.pages[contact.id].nodes[node.id] = structuredClone(node);
    moved.pages[contact.id].rootIds.push(node.id);
    expect(showsTurnstile(moved)).toBe(true);
    expect(showsTurnstile(run(moved, { type: 'page.update', pageId: contact.id, draft: true }))).toBe(false);
    // A copy made the project's own still shows the check.
    const unique = run(s, { type: 'component.makeUnique', owner, nodeId: node.id });
    expect((unique.components[(unique.pages[owner.id].nodes[node.id] as InstanceNode).definitionId] as ComponentDefinition).owner).toBe(
      'project'
    );
    expect(showsTurnstile(unique)).toBe(true);
    // The shared footer's.
    const footer = fresh();
    const signup = makeInstance(footer.components[installComponent(footer, 'block.signup')], ON);
    footer.site.shell.footer.nodes[signup.id] = signup;
    footer.site.shell.footer.rootIds.push(signup.id);
    expect(showsTurnstile(footer)).toBe(true);
  });

  it('counts a key the author’s own code hands a form, and not one it leaves empty', () => {
    const { s, node, def, owner } = withForm({ provider: 'endpoint', endpoint: ENDPOINT });
    const wrap = (attribute: string) => {
      const state = structuredClone(s);
      const source = `<script>\n\timport Form from './${defFile(def).split('/').pop()}';\n</script>\n\n<Form endpoint="${ENDPOINT}" ${attribute} />\n`;
      state.components['code.wrap'] = {
        ...structuredClone(def),
        id: 'code.wrap',
        componentId: 'code.wrap',
        name: 'Wrap',
        owner: 'project',
        provenance: undefined,
        properties: {},
        source
      } as ComponentDefinition;
      (state.pages[owner.id].nodes[node.id] as InstanceNode).definitionId = 'code.wrap';
      (state.pages[owner.id].nodes[node.id] as InstanceNode).props = {};
      return showsTurnstile(state);
    };
    expect(wrap(`turnstileSiteKey="${KEY}"`)).toBe(true);
    expect(wrap('turnstileSiteKey=""')).toBe(false);
    expect(wrap("turnstileSiteKey={''}")).toBe(false);
    expect(wrap('')).toBe(false);
    // Values spread from elsewhere may hold one.
    expect(wrap('{...settings}')).toBe(true);
    expect(wrap("heading={2 > 1 ? 'A' : 'B'} {...settings}")).toBe(true);
  });

  it('counts a form whose code shows the check with a key of its own', () => {
    const { s, node, def, owner } = withForm({ provider: 'endpoint', endpoint: ENDPOINT });
    const place = (source: string) => {
      const state = structuredClone(s);
      const { turnstileSiteKey: _, ...properties } = def.properties;
      state.components['code.mine'] = {
        ...structuredClone(def),
        id: 'code.mine',
        componentId: 'code.mine',
        name: 'Mine',
        owner: 'project',
        provenance: undefined,
        properties,
        source
      } as ComponentDefinition;
      (state.pages[owner.id].nodes[node.id] as InstanceNode).definitionId = 'code.mine';
      return showsTurnstile(state);
    };
    expect(
      place(`<script>\n\timport SoTurnstile from '../runtime/Turnstile.svelte';\n</script>\n\n<SoTurnstile siteKey="${KEY}" />\n`)
    ).toBe(true);
    expect(place("<script>\n\tconst title = 'Turnstile';\n</script>\n\n<p>{title}</p>\n")).toBe(false);
  });

  it('counts a form a visitor opens, and the key kept while a form sends elsewhere', () => {
    const { s, node, owner } = withForm(ON);
    const set = (prop: string, value: unknown, from = s) =>
      run(from, { type: 'instance.setProp', owner, nodeId: node.id, prop, value: value as string });
    const away = set('provider', 'netlify');
    expect(showsTurnstile(away)).toBe(false);
    expect((away.pages[owner.id].nodes[node.id] as InstanceNode).props.turnstileSiteKey).toBe(KEY);
    expect(showsTurnstile(set('provider', 'endpoint', away))).toBe(true);
    // Closed as the page opens, in a panel of a project component that a button opens.
    const band = structuredClone(s);
    const host = {
      ...structuredClone(band.components[node.definitionId]),
      kind: 'managed',
      source: undefined
    } as unknown as ComponentDefinition;
    const form = structuredClone(band.pages[owner.id].nodes[node.id]) as InstanceNode;
    Object.assign(host, {
      id: 'band',
      componentId: 'band',
      name: 'Band',
      owner: 'project',
      provenance: undefined,
      properties: {},
      state: { open: { type: 'boolean', default: false } }
    });
    host.tree = {
      rootIds: ['b'],
      nodes: { b: { kind: 'element', id: 'b', tag: 'div', children: [form.id] }, [form.id]: { ...form, when: { $state: 'open' } } }
    } as unknown as ComponentDefinition['tree'];
    band.components.band = host;
    (band.pages[owner.id].nodes[node.id] as InstanceNode).definitionId = 'band';
    (band.pages[owner.id].nodes[node.id] as InstanceNode).props = {};
    expect(showsTurnstile(band)).toBe(true);
  });

  it('leaves the first client’s site key behind when a project starts a new site', () => {
    const { s, node, owner } = withForm(ON);
    expect(startFreshSite(s, 'Another Studio')).toBeNull();
    expect((s.pages[owner.id].nodes[node.id] as InstanceNode).props).not.toHaveProperty('turnstileSiteKey');
  });
});
