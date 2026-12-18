import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compile, compileModule } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import type { ComponentDefinition, InstanceNode, LinkNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { footerSocialUnlinked, unlabelledButtonsAt, unlinkedButtons, unlinkedMenuLinks, unlinkedSocialLinks } from '@generator/checks';
import { linkSvelte } from '@generator/runtime-files';
import { unlinkedButtonWarnings, unlinkedMenuLinkWarnings } from '../../src/main/export';
import {
  hideAt,
  hideButtonOp,
  unlabelledAt,
  unlabelledNote,
  unlinkedAt,
  unlinkedField,
  unlinkedNote,
  UNLABELLED_NOTE
} from '../../src/renderer/src/lib/unlinked';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';
import { bannerDesign, heroDesign, pricingDesign, sectionDesign } from './fixtures/unlinked-buttons-designs';

const fresh = () => createStarterState('business', 'Test Studio', false);
const home = (s: ProjectState) => s.pages[s.site.homePageId];
const pageNamed = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!;

/** Place a component at the end of a page (Home unless another is given). */
function place(s: ProjectState, def: ComponentDefinition, props: Record<string, unknown> = {}, page = home(s)): InstanceNode {
  const node = makeInstance(def, props);
  page.nodes[node.id] = node;
  page.rootIds.push(node.id);
  return node;
}

/**
 * The Business starter with a Pricing section added to Home, none of its cards' buttons with a destination, and a
 * standalone button placed on Home. Foundation's Pricing unless `design` asks for one made in the editor, whose cards'
 * buttons the editor finds node by node.
 */
function withPricing(design = false) {
  const s = fresh();
  const def = design ? pricingDesign(s) : s.components[installComponent(s, 'pricing.plans')];
  const plans = (def.properties.plans as { default: Array<Record<string, unknown>> }).default.map((p) => ({
    ...p,
    actionLink: { type: 'none', target: '' }
  }));
  const pricing = place(s, def, { plans });
  const button: LinkNode = {
    id: 'n_standalone',
    kind: 'link',
    link: { type: 'none', target: '' },
    label: 'Call us today',
    appearance: 'primary'
  };
  home(s).nodes[button.id] = button;
  home(s).rootIds.push(button.id);
  return { s, pricing: pricing as InstanceNode, button };
}

/** Give one pricing card a destination, keeping the other cards as they are. */
function linkPlan(s: ProjectState, pricing: InstanceNode, index: number, link: unknown) {
  const def = s.components[pricing.definitionId];
  const plans = structuredClone(
    (pricing.props.plans ?? (def.properties.plans as { default: unknown[] }).default) as Array<Record<string, unknown>>
  );
  plans[index] = { ...plans[index], actionLink: link };
  pricing.props.plans = plans;
}

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

/**
 * Server-render the generated Home page the way the exported site (or, with `instrument`, the editor's preview)
 * renders it: every generated Svelte file compiled for the server, with SvelteKit's `$app/paths` stubbed as a site
 * published under /studio, so a page link that skips resolve() shows.
 */
async function renderHome(s: ProjectState, opts: { instrument?: boolean } = {}): Promise<string> {
  return (await renderSite(s, opts))('src/routes/+page.svelte');
}

/** The same render for any generated route file: the site is compiled once, then each file is rendered on request. */
async function renderSite(s: ProjectState, opts: { instrument?: boolean } = {}): Promise<(file: string) => Promise<string>> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'unlinked-'));
  roots.push(dir);
  const paths = join(dir, 'app-paths.js');
  writeFileSync(
    paths,
    'export const resolve = (p) => "/studio" + p; export const asset = (p) => "/studio/" + p; export const base = "/studio";\n'
  );
  // Navigation callbacks never run while rendering on the server.
  const navigation = join(dir, 'app-navigation.js');
  writeFileSync(
    navigation,
    'export const beforeNavigate = () => {}; export const afterNavigate = () => {}; export const onNavigate = () => {}; export const snapshot = () => {};\n'
  );
  const state = join(dir, 'app-state.js');
  writeFileSync(
    state,
    'export const page = { url: new URL("https://example.com/studio/"), status: 200, error: null, params: {}, data: {}, route: { id: "/" } };\n'
  );
  for (const [path, source] of generateProject(s, opts)) {
    if (!path.startsWith('src/') || !/\.(svelte|js|ts)$/.test(path)) continue;
    const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
    mkdirSync(dirname(out), { recursive: true });
    const code = path.endsWith('.svelte')
      ? compile(source, { filename: path, generate: 'server', runes: true }).js.code
      : path.endsWith('.svelte.js')
        ? compileModule(source, { filename: path, generate: 'server' }).js.code
        : source;
    writeFileSync(
      out,
      code
        .replace(/^import (["'])[^"'\n]+\.css\1;?$/gm, '')
        .replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1')
        .replace(/^\s*import\s+(["'])[^"'\n]+\.css\1;?$/gm, '')
        .replace(/(["'])\$app\/paths\1/g, JSON.stringify(paths))
        .replace(/(["'])\$app\/navigation\1/g, JSON.stringify(navigation))
        .replace(/(["'])\$app\/state\1/g, JSON.stringify(state))
    );
  }
  return async (file) => {
    const Page = (await import(/* @vite-ignore */ join(dir, `${file}.js`))).default as Component<Record<string, unknown>>;
    // A layout renders what is inside it; the pages are rendered on their own.
    return render(Page, { props: { children: () => {} } }).body.replace(/<!--[\s\S]*?-->/g, '');
  };
}

/** The element that carries `text` as its whole content, or undefined. */
const elementWith = (html: string, text: string) => new RegExp(`<(a|span)\\b[^>]*>\\s*${text}\\s*</\\1>`).exec(html)?.[0];
/** The Pricing section and what follows it on Home (the standalone button comes last). */
const fromPricing = (html: string) => html.slice(html.indexOf('<section class="pricing '));

/** The Business starter with a split hero on Home after its own sections, its buttons going to Contact and About. */
function withHero(s = fresh()) {
  const def = heroDesign(s);
  const hero = place(s, def, {
    primaryLink: { type: 'page', target: pageNamed(s, 'Contact').id },
    secondaryLink: { type: 'page', target: pageNamed(s, 'About').id }
  });
  return { s, hero, heroDef: def };
}

/** A call to action banner on Home, whose design a test puts more inside, its own button going to Contact. */
function withBanner(s = fresh()) {
  const banner = bannerDesign(s);
  const placed = place(s, banner, { primaryLink: { type: 'page', target: pageNamed(s, 'Contact').id } });
  return { banner, placed };
}

describe('buttons without a destination in visitor output', () => {
  it('leaves unlinked pricing actions and a standalone button out of the exported page', async () => {
    const { s } = withPricing();
    const page = await renderHome(s);
    const html = fromPricing(page);
    // The section and every card still render, and so does the hero's working "Start a project".
    for (const text of ['Clear packages, fixed fees', 'Consultation', 'Full service', '$4,800']) expect(html).toContain(text);
    expect(page).toMatch(/<a\b[^>]*href="\/studio\/contact\/"[^>]*>Start a project<\/a>/);
    for (const label of ['Book a visit', 'Start a project', 'Talk to us', 'Call us today']) expect(html).not.toContain(label);
    expect(page).not.toContain('so-btn--static');
    expect(page).not.toMatch(/<span\b[^>]*class="[^"]*so-btn/);
    // Nothing stands in for a button that has no anchor.
    expect(html).not.toMatch(/<span\b[^>]*><\/span>/);
  });

  it('keeps an unlinked button’s anchor so links to it still land', async () => {
    const { s, button } = withPricing();
    button.anchor = 'booking';
    const html = fromPricing(await renderHome(s));
    expect(html).toMatch(/<span id="booking"><\/span>/);
    expect(html.match(/id="booking"/g)).toHaveLength(1);
    expect(html).not.toContain('Call us today');
  });

  it('keeps working calls to action as real links that navigate', async () => {
    const { s, pricing, button } = withPricing();
    const about = pageNamed(s, 'About');
    linkPlan(s, pricing, 1, { type: 'page', target: about.id });
    linkPlan(s, pricing, 2, { type: 'email', target: 'hello@example.com' });
    button.link = { type: 'url', target: 'https://example.com/book', newTab: true };
    const html = fromPricing(await renderHome(s));
    const start = elementWith(html, 'Start a project');
    expect(start).toMatch(new RegExp(`^<a\\b[^>]*href="/studio${about.route}"[^>]*class="[^"]*so-btn so-btn--primary`));
    expect(start).not.toMatch(/target=|rel=/);
    expect(elementWith(html, 'Talk to us')).toMatch(/^<a\b[^>]*href="mailto:hello@example\.com"/);
    expect(elementWith(html, 'Call us today')).toMatch(
      /^<a\b[^>]*href="https:\/\/example\.com\/book"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/
    );
    // Only the card still without a destination is left out.
    expect(html).not.toContain('Book a visit');
  });

  it('still renders a text link without a destination as its text', async () => {
    const { s, button } = withPricing();
    button.appearance = 'link';
    const html = fromPricing(await renderHome(s));
    expect(elementWith(html, 'Call us today')).toMatch(/^<span\b/);
    // It is not left out, so it is not reported as a button visitors won't see.
    expect(unlinkedButtons(s, home(s)).map((b) => b.label)).not.toContain('Call us today');
    expect(validateState(s).filter((d) => d.code === 'BUTTON_UNLINKED' && d.message.includes('Call us today'))).toEqual([]);
  });
});

describe('a fresh starter', () => {
  for (const starter of ['business', 'showcase'] as const)
    it(`has no unfinished link on any page of the ${starter} starter`, async () => {
      const s = createStarterState(starter, 'Test Studio', false);
      const files = [...generateProject(s, { instrument: true }).keys()].filter((f) => /^src\/routes\/.*\+(page|layout)\.svelte$/.test(f));
      expect(files.length).toBeGreaterThan(Object.keys(s.pages).length);
      const render = await renderSite(s, { instrument: true });
      const found: string[] = [];
      for (const file of files)
        for (const m of (await render(file)).matchAll(/<(\w+)\b[^>]*data-so-unlinked[^>]*>([\s\S]*?)<\/\1>/g))
          found.push(`${file}: ${m[2].replace(/<[^>]*>/g, '').trim()}`);
      expect(found).toEqual([]);
    });

  it('keeps the showcase’s buttons where they go, and gives one without words no destination', () => {
    const s = createStarterState('showcase', 'Test Studio', false);
    const placedProps = (id: string) =>
      Object.values(s.pages)
        .flatMap((p) => Object.values(p.nodes))
        .find((n): n is InstanceNode => n.kind === 'instance' && s.components[n.definitionId].componentId === id)!.props;
    // Foundation ships no button with words and nowhere to go (a kit sets a button's words with its link), so the
    // comparison table's plans show no button and the showcase gives none of them a page. A design's button with words
    // and no destination going to another page is checked in showcase-starter.test.ts.
    const compareDef = Object.values(s.components).find((d) => d.componentId === 'pricing.compare')!;
    for (const plan of ['planOne', 'planTwo', 'planThree']) {
      const shipped = (compareDef.properties[plan] as { default: Record<string, unknown> }).default;
      expect(placedProps('pricing.compare')[plan], plan).toMatchObject({ actionLabel: '', actionLink: shipped.actionLink });
    }
    // The plans that come with a destination keep it.
    for (const id of ['pricing.plans', 'pricing.toggle']) {
      const plans = placedProps(id).plans as Array<{ actionLink: { type: string } }>;
      expect(
        plans.map((p) => p.actionLink.type),
        id
      ).toEqual(plans.map(() => 'email'));
    }
    // Rows without a button's words stay as they are: facts, contact details and the footer's address lead nowhere.
    for (const id of ['block.facts', 'contact.details']) {
      const rows = placedProps(id).items as Array<{ label: string; link: { type: string } }>;
      expect(
        rows.filter((r) => r.link.type === 'page'),
        id
      ).toEqual([]);
    }
  });

  it('leaves a section a person adds asking where its buttons go', () => {
    const s = createStarterState('showcase', 'Test Studio', false);
    const added = makeInstance(s.components[installComponent(s, 'content.media')]);
    expect([added.props.actionLink, added.props.link]).toEqual([
      { type: 'none', target: '' },
      { type: 'none', target: '' }
    ]);
  });
});

describe('buttons without a destination in the editor preview', () => {
  it('shows each unlinked button of a design flagged, selectable and not a link', async () => {
    const { s, pricing } = withPricing(true);
    const about = pageNamed(s, 'About');
    linkPlan(s, pricing, 1, { type: 'page', target: about.id });
    const page = await renderHome(s, { instrument: true });
    // The design's section and what follows it on Home (the standalone button comes last).
    const html = page.slice(page.indexOf('so-foundation-project-pricing__root'));
    for (const label of ['Book a session', 'Talk to us', 'Call us today']) {
      const el = elementWith(html, label);
      expect(el, label).toMatch(/^<span\b/);
      expect(el).toContain('data-so-unlinked');
      expect(el).toMatch(/class="[^"]*so-btn so-btn--primary/);
      expect(el).toMatch(/data-so-node="[^"]+"/);
      expect(el).toMatch(/data-so-ctx="[^"]+"/);
      expect(el).toMatch(/title="[^"]*no link[^"]*"/i);
    }
    // Each card's button carries its own item, so a click selects that card.
    const items = [
      ...html.matchAll(/data-so-unlinked=""[^>]*data-so-items="([^"]+)"|data-so-items="([^"]+)"[^>]*data-so-unlinked=""/g)
    ].map((m) => m[1] ?? m[2]);
    expect(items).toHaveLength(2);
    expect(new Set(items).size).toBe(2);
    expect(elementWith(html, 'Start a project')).toMatch(new RegExp(`^<a\\b[^>]*href="/studio${about.route}"`));
    expect(elementWith(html, 'Start a project')).not.toContain('data-so-unlinked');
  });

  it('flags a button a code component places, which has no editor identity of its own', async () => {
    const build = async (source: string) => {
      const dir = mkdtempSync(join(resolve('.tmp'), 'unlinked-link-'));
      roots.push(dir);
      writeFileSync(join(dir, 'paths.js'), 'export const resolve = (p) => p;\n');
      writeFileSync(
        join(dir, 'Link.js'),
        compile(source, { filename: 'Link.svelte', generate: 'server', runes: true }).js.code.replace(
          /(["'])\$app\/paths\1/g,
          "'./paths.js'"
        )
      );
      return (await import(/* @vite-ignore */ join(dir, 'Link.js'))).default as Component<Record<string, unknown>>;
    };
    mkdirSync(resolve('.tmp'), { recursive: true });
    const [dev, clean] = [await build(linkSvelte(true)), await build(linkSvelte())];
    for (const appearance of ['primary', 'secondary', 'text', 'light']) {
      const props = { link: null, appearance, class: 'x' };
      expect(render(dev, { props }).body).toMatch(new RegExp(`<span class="so-btn so-btn--${appearance} x" data-so-unlinked=""`));
      expect(render(clean, { props }).body.replace(/<!--[\s\S]*?-->/g, '')).toBe('');
    }
    // A button the code gives a click handler is an action, not a missing link: a real button for visitors too.
    for (const Link of [dev, clean]) {
      const action = (props: Record<string, unknown>) =>
        /<button\b[^>]*>/.exec(
          render(Link, { props: { link: null, appearance: 'primary', class: 'x', onclick: () => undefined, ...props } }).body
        )?.[0] ?? '';
      expect(action({})).toContain('class="so-btn so-btn--primary x"');
      expect(action({})).toContain('type="button"');
      expect(action({})).not.toContain('data-so-unlinked');
      // A type the code leaves undefined still never submits a form; one it asks for is kept.
      expect(action({ type: undefined })).toContain('type="button"');
      expect(action({ type: 'submit' })).toContain('type="submit"');
      expect(action({ type: 'RESET' })).toContain('type="RESET"');
      // Code that gives a text link or a plain link a click handler keeps the text it always had; a control (a design's
      // button that changes what its component shows) is a real button whatever it looks like.
      for (const appearance of ['link', 'plain']) {
        const shown = (props: Record<string, unknown>) =>
          render(Link, { props: { link: null, appearance, onclick: () => undefined, ...props } }).body;
        expect(shown({})).not.toContain('<button');
        expect(shown({ control: true })).not.toContain('<button');
        expect(shown({ so_control: true })).toMatch(/<button\b[^>]*type="button"/);
      }
    }
  });

  it('keeps editor-only markup out of the project source', () => {
    const { s } = withPricing();
    for (const [path, source] of generateProject(s)) expect(source, path).not.toContain('data-so-unlinked');
    expect(generateProject(s, { instrument: true }).get('src/lib/siteorigin/runtime/Link.svelte')).toContain('data-so-unlinked');
  });
});

describe('finding buttons without a destination', () => {
  const plans = (s: ProjectState, pricing: InstanceNode) => pricing.props.plans as Array<{ id: string; actionLabel: string }>;

  it('names the exact pricing card fields that set and show each button', () => {
    const { s, pricing } = withPricing(true);
    const found = unlinkedAt(s, { kind: 'page', id: s.site.homePageId }, pricing.id);
    const ids = plans(s, pricing).map((p) => p.id);
    expect(found).toEqual(
      ids.map((itemId, i) => ({
        nodeId: pricing.id,
        label: ['Book a session', 'Start a project', 'Talk to us'][i],
        defNodeId: 'plan-action',
        itemPath: [itemId],
        link: { prop: 'plans', itemId, field: 'actionLink' },
        hide: { prop: 'plans', itemId, field: 'actionLabel' }
      }))
    );
    expect(unlinkedField(found, 'plans', ids[1], 'actionLink')?.label).toBe('Start a project');
    expect(unlinkedNote(found[0])).toContain('or hide it');
  });

  it('names a section property, and reports a standalone button as itself', () => {
    const { s, button } = withPricing(true);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const { hero } = withHero(s);
    hero.props.secondaryLink = { type: 'none', target: '' };
    // The label is the placement's own, so the design's default changing below leaves it showing (#2831).
    hero.props.secondaryLabel = 'About the studio';
    expect(unlinkedAt(s, owner, hero.id)).toEqual([
      {
        nodeId: hero.id,
        label: 'About the studio',
        defNodeId: 'secondary',
        link: { prop: 'secondaryLink' },
        hide: { prop: 'secondaryLabel' }
      }
    ]);
    expect(unlinkedAt(s, owner, button.id)).toEqual([{ nodeId: button.id, label: 'Call us today' }]);
    expect(unlinkedNote(unlinkedAt(s, owner, button.id)[0])).not.toContain('hide');
    // A label that cannot be empty, or that is not the button's condition, is no way to hide it.
    const heroDef = s.components[hero.definitionId];
    heroDef.properties.secondaryLabel = {
      type: 'enum',
      label: 'Secondary label',
      default: 'About the studio',
      options: [{ value: 'About the studio', label: 'About' }]
    };
    expect(unlinkedAt(s, owner, hero.id)[0].hide).toBeUndefined();
    heroDef.properties.secondaryLabel = { type: 'string', label: 'Secondary label', default: '' };
    (heroDef.tree!.nodes['secondary'] as LinkNode).when = { $prop: 'heading' };
    expect(unlinkedAt(s, owner, hero.id)[0]).toMatchObject({ link: { prop: 'secondaryLink' } });
    expect(unlinkedAt(s, owner, hero.id)[0].hide).toBeUndefined();
  });

  it('never points at a placement’s own field for a button a component inside it sets', () => {
    const s = fresh();
    // The banner has its own primaryLink and primaryLabel; a hero inside its design has fields of the same names.
    const { banner } = withBanner(s);
    const heroDef = heroDesign(s);
    const inner = makeInstance(heroDef, { primaryLabel: 'Inner go', primaryLink: { type: 'none', target: '' }, secondaryLabel: '' });
    banner.tree!.nodes[inner.id] = inner;
    (banner.tree!.nodes[banner.tree!.rootIds[0]] as { children: string[] }).children.push(inner.id);
    const placed = Object.values(home(s).nodes).find((n) => n.kind === 'instance' && n.definitionId === banner.id)!;
    const found = unlinkedAt(s, { kind: 'page', id: s.site.homePageId }, placed.id).find((b) => b.label === 'Inner go');
    expect(found).toEqual({ nodeId: placed.id, label: 'Inner go', defNodeId: 'primary' });
    // The banner's own button, with the same field names, still points at the banner's fields.
    (placed as InstanceNode).props.primaryLink = { type: 'none', target: '' };
    expect(unlinkedAt(s, { kind: 'page', id: s.site.homePageId }, placed.id).find((b) => b.label !== 'Inner go')).toMatchObject({
      link: { prop: 'primaryLink' },
      hide: { prop: 'primaryLabel' }
    });
  });

  it('follows a component inside a design back to the placement field its bindings read', () => {
    const s = fresh();
    const { banner } = withBanner(s);
    const heroDef = heroDesign(s);
    // The inner hero's primary button takes the banner's own "inner" label and link, which nothing else reads.
    banner.properties.innerLabel = { type: 'string', label: 'Inner label', default: '' };
    banner.properties.innerLink = { type: 'link', label: 'Inner link', default: { type: 'none', target: '' } };
    const inner = makeInstance(heroDef, { primaryLabel: { $prop: 'innerLabel' }, primaryLink: { $prop: 'innerLink' }, secondaryLabel: '' });
    banner.tree!.nodes[inner.id] = inner;
    (banner.tree!.nodes[banner.tree!.rootIds[0]] as { children: string[] }).children.push(inner.id);
    const placed = Object.values(home(s).nodes).find((n) => n.kind === 'instance' && n.definitionId === banner.id) as InstanceNode;
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    placed.props.innerLabel = 'Forwarded';
    expect(unlinkedAt(s, owner, placed.id).filter((b) => b.label === 'Forwarded')).toEqual([
      { nodeId: placed.id, label: 'Forwarded', defNodeId: 'primary', link: { prop: 'innerLink' }, hide: { prop: 'innerLabel' } }
    ]);
    // Once the banner's own working button shows the same label, clearing it would hide that one too.
    (inner.props as Record<string, unknown>).primaryLabel = { $prop: 'primaryLabel' };
    const shared = unlinkedAt(s, owner, placed.id).find((b) => b.defNodeId === 'primary' && b.link?.prop === 'innerLink');
    expect(shared).toMatchObject({ link: { prop: 'innerLink' } });
    expect(shared?.hide).toBeUndefined();
  });

  it('offers no Hide when anything else around the button reads its label, or it carries an id', () => {
    const { s, hero, heroDef } = withHero();
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    hero.props.secondaryLink = { type: 'none', target: '' };
    expect(unlinkedAt(s, owner, hero.id)[0].hide).toEqual({ prop: 'secondaryLabel' });
    // The wrapper around both buttons shows only with the secondary label: hiding would take the working primary too.
    const wrapper = Object.values(heroDef.tree!.nodes).find((n) => n.kind === 'element' && n.children.includes('secondary'))!;
    wrapper.when = { $prop: 'secondaryLabel' };
    expect(unlinkedAt(s, owner, hero.id)[0]).toMatchObject({ link: { prop: 'secondaryLink' } });
    expect(unlinkedAt(s, owner, hero.id)[0].hide).toBeUndefined();
    delete wrapper.when;
    // An anchored button may be where another link goes.
    heroDef.tree!.nodes['secondary'].anchor = 'more';
    expect(unlinkedAt(s, owner, hero.id)[0].hide).toBeUndefined();
  });

  it('names every list a button sits in, and offers no Hide inside a list within a list', () => {
    const { s, pricing } = withPricing(true);
    const def = s.components[pricing.definitionId];
    const none = { type: 'none', target: '' };
    def.properties.extras = {
      type: 'list',
      label: 'Extras',
      itemLabel: 'Extra',
      fields: { label: { type: 'string', label: 'Label', default: '' }, link: { type: 'link', label: 'Link', default: none } },
      default: []
    } as never;
    pricing.props.extras = [{ id: 'x1', label: 'Add-on', link: none }];
    def.tree!.nodes['extra-link'] = {
      id: 'extra-link',
      kind: 'link',
      link: { $item: 'link' },
      label: { $item: 'label' },
      appearance: 'secondary',
      when: { $item: 'label' }
    } as LinkNode;
    def.tree!.nodes['extra-items'] = { id: 'extra-items', kind: 'repeat', list: { $prop: 'extras' }, children: ['extra-link'] };
    (def.tree!.nodes['plan'] as { children: string[] }).children.push('extra-items');
    const found = unlinkedAt(s, { kind: 'page', id: s.site.homePageId }, pricing.id).filter((b) => b.defNodeId === 'extra-link');
    const plans = (pricing.props.plans as Array<{ id: string }>).map((p) => p.id);
    expect(found.map((b) => b.itemPath)).toEqual(plans.map((id) => [id, 'x1']));
    expect(found.every((b) => b.link?.prop === 'extras' && b.link.itemId === 'x1' && !b.hide)).toBe(true);
  });

  it('offers no Hide for a button a second slot of the same name shows again', () => {
    const s = fresh();
    const section = sectionDesign(s);
    const slotNode = Object.values(section.tree!.nodes).find((n) => n.kind === 'slot')!;
    const holder = Object.values(section.tree!.nodes).find((n) => n.kind === 'element' && n.children.includes(slotNode.id)) as {
      children: string[];
    };
    section.tree!.nodes['slot-again'] = { ...slotNode, id: 'slot-again' };
    holder.children.push('slot-again');
    const { banner } = withBanner(s);
    banner.properties.innerLabel = { type: 'string', label: 'Inner label', default: 'Again' };
    banner.properties.innerLink = { type: 'link', label: 'Inner link', default: { type: 'none', target: '' } };
    const heroDef = heroDesign(s);
    const hero = makeInstance(heroDef, { primaryLabel: { $prop: 'innerLabel' }, primaryLink: { $prop: 'innerLink' }, secondaryLabel: '' });
    const holderInstance = makeInstance(section, {});
    holderInstance.slots = { [(slotNode as { slot: string }).slot]: [hero.id] };
    banner.tree!.nodes[hero.id] = hero;
    banner.tree!.nodes[holderInstance.id] = holderInstance;
    (banner.tree!.nodes[banner.tree!.rootIds[0]] as { children: string[] }).children.push(holderInstance.id);
    const placed = Object.values(home(s).nodes).find((n) => n.kind === 'instance' && n.definitionId === banner.id) as InstanceNode;
    const found = unlinkedAt(s, { kind: 'page', id: s.site.homePageId }, placed.id).filter((b) => b.label === 'Again');
    // Reported once, like any slot content, but the label it would clear shows twice.
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ link: { prop: 'innerLink' } });
    expect(found[0].hide).toBeUndefined();
  });

  it('walks content one child placed in two slots shows once per supplier, however deep', () => {
    const s = fresh();
    const section = sectionDesign(s);
    const slotNode = Object.values(section.tree!.nodes).find((n) => n.kind === 'slot') as { id: string; slot: string };
    const holder = Object.values(section.tree!.nodes).find((n) => n.kind === 'element' && n.children.includes(slotNode.id)) as {
      children: string[];
    };
    section.tree!.nodes['slot-b'] = { ...slotNode, id: 'slot-b', slot: 'b' } as never;
    holder.children.push('slot-b');
    const button: LinkNode = {
      id: 'n_deep_button',
      kind: 'link',
      link: { type: 'none', target: '' },
      label: 'Deep',
      appearance: 'primary'
    };
    home(s).nodes[button.id] = button;
    let inner = button.id;
    for (let i = 0; i < 12; i++) {
      const level = makeInstance(section, {});
      level.slots = { [slotNode.slot]: [inner], b: [inner] };
      home(s).nodes[level.id] = level;
      inner = level.id;
    }
    home(s).rootIds = [inner];
    const started = Date.now();
    // The innermost section shows the button through both its slots; nothing above multiplies that.
    expect(unlinkedButtons(s, home(s)).filter((b) => b.label === 'Deep')).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('offers no Hide for a button a slot inside a list shows more than once', () => {
    const s = fresh();
    const section = sectionDesign(s);
    const slotNode = Object.values(section.tree!.nodes).find((n) => n.kind === 'slot')!;
    const holder = Object.values(section.tree!.nodes).find((n) => n.kind === 'element' && n.children.includes(slotNode.id)) as {
      children: string[];
    };
    section.properties.rows = { type: 'list', label: 'Rows', itemLabel: 'Row', fields: {}, default: [{ id: 'r1' }, { id: 'r2' }] } as never;
    section.tree!.nodes['rows'] = { id: 'rows', kind: 'repeat', list: { $prop: 'rows' }, children: [slotNode.id] };
    holder.children = holder.children.map((c) => (c === slotNode.id ? 'rows' : c));
    // The banner's design puts a section inside it, and in the section's slot a hero whose button reads the banner's fields.
    const { banner } = withBanner(s);
    banner.properties.innerLabel = { type: 'string', label: 'Inner label', default: 'Twice' };
    banner.properties.innerLink = { type: 'link', label: 'Inner link', default: { type: 'none', target: '' } };
    const heroDef = heroDesign(s);
    const hero = makeInstance(heroDef, { primaryLabel: { $prop: 'innerLabel' }, primaryLink: { $prop: 'innerLink' }, secondaryLabel: '' });
    const holderInstance = makeInstance(section, {});
    holderInstance.slots = { [slotNode.kind === 'slot' ? slotNode.slot : 'content']: [hero.id] };
    banner.tree!.nodes[hero.id] = hero;
    banner.tree!.nodes[holderInstance.id] = holderInstance;
    (banner.tree!.nodes[banner.tree!.rootIds[0]] as { children: string[] }).children.push(holderInstance.id);
    const placed = Object.values(home(s).nodes).find((n) => n.kind === 'instance' && n.definitionId === banner.id) as InstanceNode;
    const found = unlinkedAt(s, { kind: 'page', id: s.site.homePageId }, placed.id).find((b) => b.label === 'Twice');
    expect(found).toMatchObject({ link: { prop: 'innerLink' } });
    expect(found?.hide).toBeUndefined();
  });

  it('offers Hide only for a label that clears and belongs to that one button', () => {
    const { s, pricing } = withPricing(true);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const def = s.components[pricing.definitionId];
    const action = def.tree!.nodes['plan-action'] as LinkNode;
    const ids = (pricing.props.plans as Array<{ id: string }>).map((p) => p.id);
    // One link shared by every card, labels per card: each card's Hide is its own, never offered at the shared field.
    def.properties.sharedLink = { type: 'link', label: 'Shared link', default: { type: 'none', target: '' } };
    action.link = { $prop: 'sharedLink' };
    let found = unlinkedAt(s, owner, pricing.id);
    expect(found.map((b) => [b.itemPath, b.link, b.hide])).toEqual(
      ids.map((id) => [[id], { prop: 'sharedLink' }, { prop: 'plans', itemId: id, field: 'actionLabel' }])
    );
    expect(hideAt(unlinkedField(found, 'sharedLink'))).toBeUndefined();
    // One label shared by every card: clearing it would hide every card's button, so no Hide.
    action.link = { $item: 'actionLink' };
    def.properties.sharedLabel = { type: 'string', label: 'Shared label', default: 'Enquire' };
    action.label = { $prop: 'sharedLabel' };
    action.when = { $prop: 'sharedLabel' };
    found = unlinkedAt(s, owner, pricing.id);
    expect(found.map((b) => b.label)).toEqual(['Enquire', 'Enquire', 'Enquire']);
    expect(found.every((b) => b.link && !b.hide)).toBe(true);
    expect(hideAt(unlinkedField(found, 'plans', ids[0], 'actionLink'), ids[0])).toBeUndefined();
    // A label that cannot be empty.
    def.properties.sharedLabel = {
      type: 'enum',
      label: 'Shared label',
      default: 'Book',
      options: [
        { value: 'Book', label: 'Book' },
        { value: 'Enquire', label: 'Enquire' }
      ]
    };
    action.label = { $item: 'actionLabel' };
    action.when = { $item: 'actionLabel' };
    expect(unlinkedAt(s, owner, pricing.id).every((b) => b.hide)).toBe(true);
    def.properties.plans = {
      ...(def.properties.plans as object),
      fields: { ...(def.properties.plans as { fields: object }).fields, actionLabel: def.properties.sharedLabel }
    } as never;
    expect(unlinkedAt(s, owner, pricing.id).some((b) => b.hide)).toBe(false);
  });

  it('counts a broken page link and a rejected address as no destination, and a section link as one', () => {
    const { s, pricing } = withPricing(true);
    linkPlan(s, pricing, 0, { type: 'page', target: 'pg_gone' });
    linkPlan(s, pricing, 1, { type: 'url', target: 'javascript:alert(1)' });
    linkPlan(s, pricing, 2, { type: 'anchor', target: 'contact' });
    expect(unlinkedButtons(s, home(s)).map((b) => b.label)).toEqual(['Book a session', 'Start a project', 'Call us today']);
  });
});

describe('fixing a button without a destination', () => {
  it('hides one card’s button, or gives it a page, without touching the other cards', () => {
    const { s: start, pricing } = withPricing(true);
    const owner = { kind: 'page' as const, id: start.site.homePageId };
    const [first, second] = unlinkedAt(start, owner, pricing.id);
    let s = applyOperations(start, [hideButtonOp(owner, pricing.id, first.hide!)]).state;
    expect(unlinkedAt(s, owner, pricing.id).map((b) => b.label)).toEqual(['Start a project', 'Talk to us']);
    const about = pageNamed(s, 'About');
    const to = second.link!;
    s = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner,
        nodeId: pricing.id,
        prop: to.prop,
        itemId: to.itemId!,
        field: to.field!,
        value: { type: 'page', target: about.id }
      }
    ]).state;
    expect(unlinkedAt(s, owner, pricing.id).map((b) => b.label)).toEqual(['Talk to us']);
    const after = (s.pages[s.site.homePageId].nodes[pricing.id] as InstanceNode).props.plans as Array<Record<string, unknown>>;
    const before = pricing.props.plans as Array<Record<string, unknown>>;
    expect(after.map((p) => p.actionLabel)).toEqual(['', 'Start a project', 'Talk to us']);
    expect(after.map((p) => p.actionLink)).toEqual([before[0].actionLink, { type: 'page', target: about.id }, before[2].actionLink]);
    expect(after.map((p) => [p.id, p.name, p.price])).toEqual(before.map((p) => [p.id, p.name, p.price]));
  });

  it('fixes a card of a placement that still shows the design’s own list', () => {
    const { s: start, pricing } = withPricing(true);
    delete pricing.props.plans;
    const owner = { kind: 'page' as const, id: start.site.homePageId };
    const [first, second] = unlinkedAt(start, owner, pricing.id);
    expect(first.itemPath).toEqual(['item-1']);
    const design = JSON.stringify(start.components[pricing.definitionId].properties.plans);
    let s = applyOperations(start, [hideButtonOp(owner, pricing.id, first.hide!)]).state;
    const to = second.link!;
    s = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner,
        nodeId: pricing.id,
        prop: to.prop,
        itemId: to.itemId!,
        field: to.field!,
        value: { type: 'page', target: pageNamed(s, 'About').id }
      }
    ]).state;
    expect(unlinkedAt(s, owner, pricing.id).map((b) => b.label)).toEqual(['Talk to us']);
    expect(((s.pages[s.site.homePageId].nodes[pricing.id] as InstanceNode).props.plans as Array<{ id: string }>).map((p) => p.id)).toEqual([
      'item-1',
      'item-2',
      'item-3'
    ]);
    // The design's own list is untouched.
    expect(JSON.stringify(s.components[pricing.definitionId].properties.plans)).toBe(design);
  });

  it('hides a section’s own button by clearing its label', () => {
    const { s: s0, hero } = withHero();
    const owner = { kind: 'page' as const, id: s0.site.homePageId };
    const s1 = applyOperations(s0, [
      { type: 'instance.setProp', owner, nodeId: hero.id, prop: 'secondaryLink', value: { type: 'none', target: '' } }
    ]).state;
    const [found] = unlinkedAt(s1, owner, hero.id);
    const s2 = applyOperations(s1, [hideButtonOp(owner, hero.id, found.hide!)]).state;
    expect(unlinkedAt(s2, owner, hero.id)).toEqual([]);
    expect((s2.pages[s2.site.homePageId].nodes[hero.id] as InstanceNode).props.secondaryLabel).toBe('');
  });
});

describe('reporting buttons without a destination', () => {
  const unlinked = (s: ProjectState) =>
    validateState(s)
      .filter((d) => d.code === 'BUTTON_UNLINKED')
      .map((d) => d.message);

  it('says visitors will not see the button', () => {
    // The Pricing built in the editor (fixtures/unlinked-buttons-designs.ts): the release's is code (the Release gap
    // test below).
    const { s } = withPricing(true);
    expect(unlinked(s)).toEqual(
      expect.arrayContaining([expect.stringContaining('the “Book a session” button has no link, so visitors won’t see it')])
    );
  });

  it('says visitors will not see a button of the page’s own beside the shipped theme’s Pricing', () => {
    expect(unlinked(withPricing().s)).toEqual(
      expect.arrayContaining([expect.stringContaining('the “Call us today” button has no link, so visitors won’t see it')])
    );
  });

  it('says visitors will not see a button of the shipped theme’s Pricing', () => {
    expect(unlinked(withPricing().s)).toEqual(
      expect.arrayContaining([expect.stringContaining('the “Book a visit” button has no link, so visitors won’t see it')])
    );
  });

  it('reports a shipped Centered hero’s labelled buttons with no destination, as the Inspector and export notes do', () => {
    const s = fresh();
    const hero = place(s, s.components[installComponent(s, 'hero.centered')], {
      primaryLabel: 'Book a Private Consultation',
      primaryLink: { type: 'none', target: '' },
      secondaryLabel: 'See our work',
      secondaryLink: { type: 'none', target: '' }
    });
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    expect(unlinked(s)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('the “Book a Private Consultation” button has no link, so visitors won’t see it'),
        expect.stringContaining('the “See our work” button has no link, so visitors won’t see it')
      ])
    );
    // Each found once, by the placement's own fields: the design read for the code is no node a selection can name.
    expect(unlinkedAt(s, owner, hero.id)).toEqual([
      { nodeId: hero.id, label: 'Book a Private Consultation', link: { prop: 'primaryLink' }, hide: { prop: 'primaryLabel' } },
      { nodeId: hero.id, label: 'See our work', link: { prop: 'secondaryLink' }, hide: { prop: 'secondaryLabel' } }
    ]);
    expect(unlinkedButtonWarnings(s).filter((w) => w.includes('Centered hero'))).toEqual([
      'Centered hero on Home: “Book a Private Consultation”',
      'Centered hero on Home: “See our work”'
    ]);
    // Hiding clears the label the shipped code shows the button for, and the finding goes with it.
    const found = unlinkedAt(s, owner, hero.id);
    const s1 = applyOperations(s, [hideButtonOp(owner, hero.id, unlinkedField(found, 'primaryLink')!.hide!)]).state;
    expect(unlinkedAt(s1, owner, hero.id).map((b) => b.label)).toEqual(['See our work']);
    const s2 = applyOperations(s1, [hideButtonOp(owner, hero.id, unlinkedField(found, 'secondaryLink')!.hide!)]).state;
    expect(unlinkedAt(s2, owner, hero.id)).toEqual([]);
    // A linked button, or one with no label, is no finding.
    hero.props.primaryLink = { type: 'page', target: pageNamed(s, 'Contact').id };
    hero.props.secondaryLabel = '';
    expect(unlinkedAt(s, owner, hero.id)).toEqual([]);
  });

  it('reports each shipped Pricing card on its own, and hides one without touching the others', () => {
    const { s, pricing } = withPricing();
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const found = unlinkedAt(s, owner, pricing.id);
    const plans = pricing.props.plans as Array<{ id: string; actionLabel: string }>;
    expect(found.map((b) => [b.label, b.link, b.hide, b.itemPath])).toEqual(
      plans.map((p) => [
        p.actionLabel,
        { prop: 'plans', itemId: p.id, field: 'actionLink' },
        { prop: 'plans', itemId: p.id, field: 'actionLabel' },
        [p.id]
      ])
    );
    const first = hideAt(unlinkedField(found, 'plans', plans[0].id, 'actionLink'), plans[0].id)!;
    const s1 = applyOperations(s, [hideButtonOp(owner, pricing.id, first.hide!)]).state;
    expect(unlinkedAt(s1, owner, pricing.id).map((b) => b.link?.itemId)).toEqual(plans.slice(1).map((p) => p.id));
  });

  it('reports a shipped Schedule’s button given words and no destination (#4206)', () => {
    const s = fresh();
    const def = s.components[installComponent(s, 'content.schedule')];
    const schedule = place(s, def);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    // It ships without words for its button, so it shows none to report.
    expect(unlinkedAt(s, owner, schedule.id)).toEqual([]);
    schedule.props.actionLabel = 'Get tickets';
    expect(unlinkedAt(s, owner, schedule.id).map((b) => [b.link, b.hide])).toEqual([[{ prop: 'actionLink' }, { prop: 'actionLabel' }]]);
    schedule.props.actionLink = { type: 'url', target: 'https://tickets.example.com/' };
    expect(unlinkedAt(s, owner, schedule.id)).toEqual([]);
  });

  it('reports a shipped Pricing comparison’s plan actions, leaving out a third or fourth plan with no name', () => {
    const s = fresh();
    const def = s.components[installComponent(s, 'pricing.compare')];
    const compare = place(s, def);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const plan = (name: string) => (def.properties[name] as { default: Record<string, unknown> }).default;
    // Its plans ship without words, so with their defaults they show no button to report.
    expect(unlinkedAt(s, owner, compare.id)).toEqual([]);
    // Given words and no destination, each is a button with nowhere to go.
    const words: Record<string, string> = { planOne: 'Book a session', planTwo: 'Start a project', planThree: 'Talk to us' };
    for (const name of Object.keys(words)) compare.props[name] = { ...plan(name), actionLabel: words[name] };
    expect(unlinkedAt(s, owner, compare.id).map((b) => [b.link, b.hide])).toEqual(
      ['planOne', 'planTwo', 'planThree'].map((plan) => [
        { prop: plan, field: 'actionLink' },
        { prop: plan, field: 'actionLabel' }
      ])
    );
    expect(unlinked(s)).toHaveLength(3);
    compare.props.planOne = { ...plan('planOne'), actionLabel: words.planOne, actionLink: { type: 'email', target: 'hello@example.com' } };
    compare.props.planThree = { ...plan('planThree'), actionLabel: words.planThree, name: '' };
    expect(unlinkedAt(s, owner, compare.id).map((b) => b.link?.prop)).toEqual(['planTwo']);
    // The fourth plan starts without a name, so its words show no button until it has one.
    compare.props.planFour = { ...plan('planFour'), actionLabel: 'Book a tour' };
    expect(unlinkedAt(s, owner, compare.id).map((b) => b.link?.prop)).toEqual(['planTwo']);
    compare.props.planFour = { ...plan('planFour'), actionLabel: 'Book a tour', name: 'Private office' };
    expect(unlinkedAt(s, owner, compare.id).map((b) => [b.link, b.hide])).toEqual([
      [
        { prop: 'planTwo', field: 'actionLink' },
        { prop: 'planTwo', field: 'actionLabel' }
      ],
      [
        { prop: 'planFour', field: 'actionLink' },
        { prop: 'planFour', field: 'actionLabel' }
      ]
    ]);
  });

  it('leaves out a shipped Feature card with words and no destination, which shows no button at all', () => {
    const s = fresh();
    const card = place(s, s.components[installComponent(s, 'block.feature')], {
      linkLabel: 'Read more',
      link: { type: 'none', target: '' }
    });
    expect(unlinkedAt(s, { kind: 'page', id: s.site.homePageId }, card.id)).toEqual([]);
  });

  it('finds no unlinked button in a fresh starter', () => {
    for (const starter of ['business', 'showcase'] as const) {
      const s = createStarterState(starter, 'Test Studio', false);
      expect(unlinked(s), starter).toEqual([]);
      expect(unlinkedButtonWarnings(s), starter).toEqual([]);
    }
  });

  it('warns on export about each button left out, naming where it is', () => {
    expect(unlinkedButtonWarnings(fresh())).toEqual([]);
    const { s, pricing } = withPricing(true);
    expect(unlinkedButtonWarnings(s)).toEqual([
      '4 buttons have no link, so they were left out of the site. Choose where each one goes in the editor, or hide it:',
      'Pricing on Home: “Book a session”',
      'Pricing on Home: “Start a project”',
      'Pricing on Home: “Talk to us”',
      'Home: “Call us today”'
    ]);
    linkPlan(s, pricing, 0, { type: 'page', target: pageNamed(s, 'About').id });
    linkPlan(s, pricing, 1, { type: 'page', target: pageNamed(s, 'About').id });
    linkPlan(s, pricing, 2, { type: 'page', target: pageNamed(s, 'About').id });
    expect(unlinkedButtonWarnings(s)).toEqual([
      'A button has no link, so it was left out of the site. Choose where it goes in the editor, or hide it:',
      'Home: “Call us today”'
    ]);
  });

  it('sums up a long list', () => {
    const { s } = withPricing(true);
    for (let i = 0; i < 6; i++) {
      const b: LinkNode = {
        id: `n_more${i}`,
        kind: 'link',
        link: { type: 'none', target: '' },
        label: `More ${i}`,
        appearance: 'secondary'
      };
      home(s).nodes[b.id] = b;
      home(s).rootIds.push(b.id);
    }
    const w = unlinkedButtonWarnings(s);
    expect(w[0]).toMatch(/^10 buttons/);
    expect(w).toHaveLength(8);
    expect(w[7]).toBe('…and 4 more.');
  });
});

describe('header menu links without a destination (#208)', () => {
  const none = { type: 'none', target: '' };
  const headerOf = (s: ProjectState) => s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
  const about = (s: ProjectState) => ({ type: 'page', target: pageNamed(s, 'About').id });

  it('finds each menu link with words and nowhere to go, but not a heading whose submenu still opens', () => {
    const s = fresh();
    const header = headerOf(s);
    expect(unlinkedMenuLinks(s, s.site.shell.header)).toEqual([]);
    header.props.links = [
      { id: 'svc', label: 'Services', link: none },
      { id: 'dsg', label: 'Design', link: none, sub: true },
      { id: 'abt', label: 'About', link: about(s), sub: true },
      { id: 'soon', label: 'Soon', link: none },
      { id: 'blank', label: '  ', link: none },
      { id: 'gone', label: 'Gone', link: { type: 'page', target: 'pg_missing' } }
    ];
    expect(unlinkedMenuLinks(s, s.site.shell.header)).toEqual([
      { nodeId: header.id, itemId: 'dsg', label: 'Design' },
      { nodeId: header.id, itemId: 'soon', label: 'Soon' },
      { nodeId: header.id, itemId: 'gone', label: 'Gone' }
    ]);
    // A first link marked to go under the one above has none above it: it heads the next one's submenu.
    header.props.links = [
      { id: 'shop', label: 'Shop', link: none, sub: true },
      { id: 'gifts', label: 'Gifts', link: none, sub: true }
    ];
    expect(unlinkedMenuLinks(s, s.site.shell.header)).toEqual([{ nodeId: header.id, itemId: 'gifts', label: 'Gifts' }]);
    // An item saved without its label shows the field's default words.
    header.props.links = [{ id: 'bare', link: none }];
    expect(unlinkedMenuLinks(s, s.site.shell.header)).toEqual([{ nodeId: header.id, itemId: 'bare', label: 'Page' }]);
    // A code component that is not a header is not read as one, whatever its properties are called.
    expect(unlinkedMenuLinks(s, { ...s.site.shell.footer })).toEqual([]);
  });

  it('says so in Project health, on the header', () => {
    const s = fresh();
    headerOf(s).props.links = [
      { id: 'i1', label: 'About', link: about(s) },
      { id: 'i2', label: 'Soon', link: none }
    ];
    const found = validateState(s).filter((d) => d.code === 'MENU_LINK_UNLINKED');
    expect(found).toEqual([
      expect.objectContaining({ severity: 'warning', owner: { kind: 'shell', id: 'header' }, nodeId: headerOf(s).id })
    ]);
    expect(found[0].message).toMatch(/the “Soon” menu link has no destination/);
    // It is not a button left out of the site.
    expect(validateState(s).filter((d) => d.code === 'BUTTON_UNLINKED')).toEqual([]);
  });

  it('warns on export about each one, and not when no page shows the header', () => {
    const s = fresh();
    headerOf(s).props.links = [
      { id: 'i1', label: 'Soon', link: none },
      { id: 'i2', label: 'Later', link: none }
    ];
    expect(unlinkedMenuLinkWarnings(s)).toEqual([
      '2 menu links have no destination, so they go nowhere. Choose where each one goes in the editor, or remove it from the menu:',
      'Header: “Soon”',
      'Header: “Later”'
    ]);
    expect(unlinkedButtonWarnings(s)).toEqual([]);
    headerOf(s).props.links = [{ id: 'i1', label: 'Soon', link: none }];
    const one = [
      'A menu link has no destination, so it goes nowhere. Choose where it goes in the editor, or remove it from the menu:',
      'Header: “Soon”'
    ];
    expect(unlinkedMenuLinkWarnings(s)).toEqual(one);
    // One page showing the header is enough; with none, nothing visitors see goes nowhere.
    const [first, ...rest] = s.site.pageOrder;
    for (const id of rest) s.pages[id].showHeader = false;
    expect(unlinkedMenuLinkWarnings(s)).toEqual(one);
    s.pages[first].showHeader = false;
    expect(unlinkedMenuLinkWarnings(s)).toEqual([]);
    // A collection's index (#397) shows the header too, before anything in it is published, and so does a published entry.
    const drafted = applyOperations(s, [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_soon', title: 'Coming soon' }
    ]).state;
    expect(unlinkedMenuLinkWarnings(drafted)).toEqual(one);
    const published = applyOperations(drafted, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_soon', draft: false }]).state;
    expect(unlinkedMenuLinkWarnings(published)).toEqual(one);
  });

  it('names one menu link once, however often a design repeats the header around it', () => {
    const s = fresh();
    const headerDef = s.components[headerOf(s).definitionId];
    const { banner } = withBanner(s);
    // The banner's design shows a header for each of its two rows.
    banner.properties.rows = {
      type: 'list',
      label: 'Rows',
      itemLabel: 'Row',
      fields: { label: { type: 'string', label: 'Label', default: '' } },
      default: [
        { id: 'r1', label: 'One' },
        { id: 'r2', label: 'Two' }
      ]
    } as never;
    const inner = makeInstance(headerDef, { links: [{ id: 'soon', label: 'Soon', link: none }] });
    banner.tree!.nodes[inner.id] = inner;
    banner.tree!.nodes.rows = { id: 'rows', kind: 'repeat', list: { $prop: 'rows' }, children: [inner.id] } as never;
    (banner.tree!.nodes[banner.tree!.rootIds[0]] as { children: string[] }).children.push('rows');
    const placed = Object.values(home(s).nodes).find((n) => n.kind === 'instance' && n.definitionId === banner.id)!;
    const soon = (inner.props.links as Array<{ id: string }>)[0].id;
    expect(unlinkedMenuLinks(s, home(s))).toEqual([{ nodeId: placed.id, itemId: soon, label: 'Soon' }]);
    // Each placement of the banner is its own finding.
    const again = { ...structuredClone(placed), id: 'n_banner_again' };
    home(s).nodes[again.id] = again;
    home(s).rootIds.push(again.id);
    expect(unlinkedMenuLinks(s, home(s)).map((m) => m.nodeId)).toEqual([placed.id, again.id]);
  });
});

describe('footer social links without a profile (#4049)', () => {
  const footerOf = (s: ProjectState) => s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
  const owner = { kind: 'shell', id: 'footer' } as const;
  /** Two social links added as the Inspector's Add social link adds them: with nothing but the footer's defaults. */
  const withTwoAdded = () => {
    const s = fresh();
    const footer = footerOf(s);
    const add = { type: 'instance.listInsert' as const, owner, nodeId: footer.id, prop: 'social' };
    const next = applyOperations(s, [add, add]).state;
    const items = footerOf(next).props.social as Array<{ id: string; label: string; link: unknown }>;
    return { s: next, footer: footerOf(next), items };
  };

  it('adds social links with no profile, and finds each one, even when two share a name', () => {
    const { s, footer, items } = withTwoAdded();
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.link)).toEqual([
      { type: 'none', target: '' },
      { type: 'none', target: '' }
    ]);
    expect(unlinkedSocialLinks(s, s.site.shell.footer)).toEqual([
      { nodeId: footer.id, itemId: items[0].id, label: 'Instagram', direct: true },
      { nodeId: footer.id, itemId: items[1].id, label: 'Instagram', direct: true }
    ]);
    // A footer's social links are not a header's menu links.
    expect(unlinkedMenuLinks(s, s.site.shell.footer)).toEqual([]);
  });

  it('says so in Project health at each one’s Profile, until it has an address', () => {
    const { s, footer, items } = withTwoAdded();
    const found = validateState(s).filter((d) => d.code === 'SOCIAL_LINK_UNLINKED');
    expect(found).toEqual(
      items.map((it) =>
        expect.objectContaining({
          severity: 'warning',
          owner,
          nodeId: footer.id,
          at: { prop: 'social', itemId: it.id, field: 'link' }
        })
      )
    );
    expect(found[0].message).toMatch(/the “Instagram” social link has no profile address/);
    // Two findings with the same words are still two.
    expect(new Set(found.map((d) => d.site)).size).toBe(2);
    // Each leads to its own social link's Profile.
    expect(destinationForDiagnostic(s, found[1])).toEqual({
      kind: 'prop',
      owner,
      nodeId: footer.id,
      prop: 'social',
      itemId: items[1].id,
      field: 'link'
    });
    const linked = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner,
        nodeId: footer.id,
        prop: 'social',
        itemId: items[0].id,
        field: 'link',
        value: { type: 'url', target: 'https://instagram.com/studio' }
      }
    ]).state;
    expect(validateState(linked).filter((d) => d.code === 'SOCIAL_LINK_UNLINKED')).toEqual([
      expect.objectContaining({ at: { prop: 'social', itemId: items[1].id, field: 'link' } })
    ]);
    expect(footerSocialUnlinked(linked, linked.components[footer.definitionId], footerOf(linked).props)).toEqual([
      { itemId: items[1].id, label: 'Instagram' }
    ]);
  });

  it('names a social link with no name by what it is, and leaves other components’ lists alone', () => {
    const s = fresh();
    const footer = footerOf(s);
    footer.props.social = [{ id: 'nameless', icon: 'facebook', label: '  ', link: { type: 'none', target: '' } }];
    expect(unlinkedSocialLinks(s, s.site.shell.footer)).toEqual([
      { nodeId: footer.id, itemId: 'nameless', label: 'Social link', direct: true }
    ]);
    // A header is not a footer, whatever its properties are called.
    const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
    const social = [{ id: 'x', label: 'X', link: { type: 'none', target: '' } }];
    expect(footerSocialUnlinked(s, s.components[header.definitionId], { social })).toEqual([]);
    expect(footerSocialUnlinked(s, s.components[footer.definitionId], { social })).toEqual([{ itemId: 'x', label: 'X' }]);
  });
});

describe('buttons with a destination waiting for a label', () => {
  const email = { type: 'email', target: 'repairs@spoke.example' };
  const waiting = (s: ProjectState, node: InstanceNode) => unlabelledButtonsAt(s, home(s), node.id).map((b) => b.label);

  it('asks for the label once a centered hero’s button has somewhere to go, until it has words or loses its link', () => {
    const s = fresh();
    const hero = place(s, s.components[installComponent(s, 'hero.centered')]);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    // Untouched optional buttons stay quiet.
    expect(waiting(s, hero)).toEqual([]);
    hero.props.secondaryLink = email;
    expect(waiting(s, hero)).toEqual([{ prop: 'secondaryLabel' }]);
    const found = unlabelledAt(s, owner, hero.id);
    expect(unlabelledNote(found, 'secondaryLabel')).toBe(UNLABELLED_NOTE);
    expect(unlabelledNote(found, 'primaryLabel')).toBeUndefined();
    // Nothing is reported to Project health or export: an empty label is how a button is hidden.
    expect(unlinkedButtons(s, home(s)).filter((b) => b.nodeId === hero.id)).toEqual([]);
    hero.props.secondaryLabel = '  ';
    expect(waiting(s, hero)).toEqual([{ prop: 'secondaryLabel' }]);
    hero.props.secondaryLabel = 'Ask for a quote';
    expect(waiting(s, hero)).toEqual([]);
    hero.props.secondaryLabel = '';
    hero.props.secondaryLink = { type: 'none', target: '' };
    expect(waiting(s, hero)).toEqual([]);
  });

  it('finds a button in a design, also when the group holding only it collapses', () => {
    const s = fresh();
    const def = heroDesign(s);
    const actions = def.tree!.nodes.actions as { collapseEmpty?: boolean };
    const hero = place(s, def, { primaryLabel: '', secondaryLabel: '', secondaryLink: email });
    expect(waiting(s, hero)).toEqual([{ prop: 'secondaryLabel' }]);
    actions.collapseEmpty = true;
    expect(waiting(s, hero)).toEqual([{ prop: 'secondaryLabel' }]);
  });

  it('follows the conditions around a button to what a label would do', () => {
    const s = fresh();
    const def = heroDesign(s);
    const actions = def.tree!.nodes.actions as { when?: unknown; unless?: unknown };
    const hero = place(s, def, { primaryLabel: '', secondaryLabel: '', secondaryLink: email });
    // A wrapper shown only with the label: the label brings both.
    actions.when = { $prop: 'secondaryLabel' };
    expect(waiting(s, hero)).toEqual([{ prop: 'secondaryLabel' }]);
    // A wrapper the label would hide, and one only another field opens: a label shows nothing.
    delete actions.when;
    actions.unless = { $prop: 'secondaryLabel' };
    expect(waiting(s, hero)).toEqual([]);
    // One another label would hide, while that one is empty too.
    actions.unless = { $prop: 'primaryLabel' };
    expect(waiting(s, hero)).toEqual([{ prop: 'secondaryLabel' }]);
    delete actions.unless;
    // Two buttons on one label: the one with nowhere to go does not speak for the other.
    const primary = def.tree!.nodes.primary as { label: unknown; when: unknown };
    primary.label = primary.when = { $prop: 'secondaryLabel' };
    expect(waiting(s, hero)).toEqual([{ prop: 'secondaryLabel' }]);
    // Nor does one drawn without words, on the same label and going to the same place.
    const both = def.tree!.nodes.primary as { link: unknown; when?: unknown };
    both.link = { $prop: 'secondaryLink' };
    delete both.when;
    expect(waiting(s, hero)).toEqual([{ prop: 'secondaryLabel' }]);
    // Nor does the same drawing node shown already, going somewhere else (a component placed twice).
    const actionsNode = def.tree!.nodes.actions as { kind: 'element'; children: string[] };
    expect(actionsNode.children).toEqual(['primary', 'secondary']);
    both.link = { $prop: 'primaryLink' };
    primary.label = primary.when = { $prop: 'primaryLabel' };
    actions.when = { $prop: 'primaryLabel' };
    expect(waiting(s, hero)).toEqual([]);
  });

  it('asks for the label of one copy of a component placed twice while the other already shows', () => {
    const s = fresh();
    const def = heroDesign(s);
    const outer = bannerDesign(s);
    outer.properties = { words: def.properties.secondaryLabel, a: def.properties.primaryLink, b: def.properties.secondaryLink };
    const copy = (id: string, link: string, when?: unknown) => ({
      id,
      kind: 'instance' as const,
      definitionId: def.id,
      props: { primaryLabel: '', secondaryLabel: { $prop: 'words' }, secondaryLink: { $prop: link } },
      ...(when ? { when } : {})
    });
    delete def.tree!.nodes.secondary.when;
    delete def.tree!.nodes.primary.when;
    def.tree!.nodes.primary.kind === 'link' && (def.tree!.nodes.primary.link = { type: 'none', target: '' });
    outer.tree!.nodes = {
      root: { ...outer.tree!.nodes.root, children: ['one', 'two'] } as never,
      one: copy('one', 'a') as never,
      two: copy('two', 'b', { $prop: 'words' }) as never
    };
    const node = place(s, outer, { words: '', a: email, b: email });
    expect(waiting(s, node)).toEqual([{ prop: 'words' }]);
  });

  it('leaves quiet a link the component starts with, and a button no label would show', () => {
    const s = fresh();
    const def = heroDesign(s);
    (def.properties.secondaryLink as { default: unknown }).default = email;
    const hero = place(s, def, { secondaryLabel: '' });
    expect(waiting(s, hero)).toEqual([]);
    hero.props.secondaryLink = { type: 'email', target: 'sales@spoke.example' };
    expect(waiting(s, hero)).toEqual([{ prop: 'secondaryLabel' }]);
    // Without the condition on its words, the button is drawn whether it has them or not.
    delete def.tree!.nodes.secondary.when;
    expect(waiting(s, hero)).toEqual([]);
  });

  it('names the one pricing card’s label, by its item', () => {
    const { s, pricing } = withPricing();
    const def = s.components[pricing.definitionId];
    const plans = structuredClone(pricing.props.plans ?? (def.properties.plans as { default: unknown }).default) as Array<
      Record<string, unknown>
    >;
    plans[1] = { ...plans[1], actionLabel: '', actionLink: email };
    pricing.props.plans = plans;
    expect(waiting(s, pricing)).toEqual([{ prop: 'plans', itemId: plans[1].id, field: 'actionLabel' }]);
    // A sample row's destination keeps only that untouched row quiet, not one the author added with the same one.
    const starts = def.properties.plans as { default: Array<Record<string, unknown>> };
    starts.default[0] = { ...starts.default[0], actionLabel: '', actionLink: email };
    pricing.props.plans = [
      { ...starts.default[0], id: 'kept' },
      { ...plans[1], id: 'added', name: 'Repairs' }
    ];
    expect(waiting(s, pricing)).toEqual([{ prop: 'plans', itemId: 'added', field: 'actionLabel' }]);
  });
});
