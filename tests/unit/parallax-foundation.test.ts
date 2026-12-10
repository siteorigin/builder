/**
 * Parallax on Foundation's own pictures (#3504): the centred hero's and the Section's background image, the call to
 * action's panel (which now takes a background image too) and the split hero's image offer the Parallax style (#3494)
 * on a placement, from the Inspector and to the AI. It is off by default. A placement that turns it on tells the code
 * which of its parts to frame (`so_px`): a box takes the host class and the moving layer as its first child, the image
 * sits in SoImage's frame. Everything that moves is the site's CSS, so a page served as plain HTML stays plain, and a
 * placement that leaves it off is written exactly as before.
 */
import { describe, expect, it } from 'vitest';
import type { AssetRecord, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { partStyleControls, placementStyleControls } from '@shared/styles';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, convertEditedDesign } from '@pipeline/apply';
import { GenerationCache } from '@generator/cache';
import { RUNTIME_DIR, STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { overrideClass } from '@shared/component-names';
import { defFile as defFileOf } from '@shared/component-paths';
import { PARALLAX_CSS } from '@generator/parallax';
import { staticHtmlVerdict } from '@generator/static-pages';
import { componentDetail } from '@agent/context';
import { eagerCodeImage } from '@generator/checks';
import { renderRoute } from './fixtures/render-route';
import { routeCss } from './fixtures/route-css';

const HERO: AssetRecord = {
  id: 'a_hero',
  name: 'Harbour',
  file: 'static/assets/harbour.jpg',
  mime: 'image/jpeg',
  bytes: 1,
  width: 2400,
  height: 1600,
  hash: 'h',
  kind: 'image',
  createdAt: ''
};

/** Each Foundation picture that drifts: the component, the part it is on, and how that part frames it. */
const CASES = [
  { componentId: 'hero.centered', part: 'root', frame: 'box' },
  { componentId: 'layout.section', part: 'root', frame: 'box' },
  { componentId: 'cta.banner', part: 'panel', frame: 'box' },
  { componentId: 'hero.split', part: 'media', frame: 'image' }
] as const;
type Case = (typeof CASES)[number];

const pageOwner = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
function apply(s: ProjectState, ops: unknown[]): ProjectState {
  return applyOperations(
    s,
    ops.map((o) => {
      const v = validateOperation(o);
      if (!v.ok) throw new Error(v.message);
      return v.op as EditOperation;
    })
  ).state;
}

/** A blank site, asking for plain HTML, whose Home places the component twice; and both placements. */
function twice(c: Case) {
  let s = createStarterState('blank', 'Harbour Studio', false);
  s.assets.assets.a_hero = structuredClone(HERO);
  s = apply(s, [
    { type: 'node.insert', owner: pageOwner(s), componentId: c.componentId, index: 0 },
    { type: 'node.insert', owner: pageOwner(s), componentId: c.componentId, index: 1 }
  ]);
  const page = s.pages[s.site.homePageId];
  page.preferStaticHtml = true;
  const [one, other] = page.rootIds
    .map((id) => page.nodes[id] as InstanceNode)
    .filter((n) => s.components[n.definitionId]?.componentId === c.componentId);
  // Each placement shows the photograph: the split hero as its image, the rest behind the part, under a dark scrim.
  for (const inst of [one, other])
    s =
      c.frame === 'image'
        ? apply(s, [
            {
              type: 'instance.setProp',
              owner: pageOwner(s),
              nodeId: inst.id,
              prop: 'image',
              value: { assetId: 'a_hero', alt: 'The harbour' }
            }
          ])
        : apply(s, [
            {
              type: 'node.setStyle',
              owner: pageOwner(s),
              nodeId: inst.id,
              partId: c.part,
              scope: 'base',
              property: 'backgroundImage',
              value: {
                layers: [
                  { type: 'color', color: 'rgba(0, 0, 0, 0.6)' },
                  { type: 'image', assetId: 'a_hero' }
                ]
              }
            }
          ]);
  return { s, one, other, def: s.components[one.definitionId] };
}
const parallax = (s: ProjectState, nodeId: string, part: string, value: string | null, scope = 'base') =>
  apply(s, [{ type: 'node.setStyle', owner: pageOwner(s), nodeId, partId: part, scope, property: 'parallax', value }]);
const route = (s: ProjectState, files = generateProject(s)) => renderRoute(files, pageFile(s.pages[s.site.homePageId]));

/** The parts a rendered page frames: each box's class list with its layer first, and each framed image's class list. */
function framed(body: string): { boxes: string[]; images: string[]; layers: number } {
  const boxes = [
    ...body.matchAll(
      /<(?:section|div) class="((?:[^"]* )?so-px(?: [^"]*)?)"[^>]*>\s*<span class="so-px-layer(?: [^"]*)?" aria-hidden="true"><\/span>/g
    )
  ].map((m) => m[1]);
  const images = [...body.matchAll(/<span class="((?:[^"]* )?so-px-frame(?: [^"]*)?)"/g)].map((m) => m[1]);
  return { boxes, images, layers: body.split('"so-px-layer').length - 1 };
}

describe.each(CASES)("Foundation's $componentId", (c) => {
  it(`offers Parallax on its ${c.part} part, to the Inspector and the AI, and nowhere else in it`, () => {
    const { def } = twice(c);
    expect(partStyleControls(def, c.part)).toContain('parallax');
    expect(placementStyleControls(def, c.part, true)).toContain('parallax');
    const detail = componentDetail(def) as { parts: Record<string, { styleControls: string[] }> };
    expect(detail.parts[c.part].styleControls).toContain('parallax');
    // A box's picture is its background image; the split hero's is the image it frames, cropped to its Image
    // container's shape (#4903).
    if (c.frame === 'box') expect(detail.parts[c.part].styleControls).toContain('backgroundImage');
    else expect(detail.parts[c.part].styleControls).toEqual(expect.arrayContaining(['objectFit', 'objectPosition']));
    for (const other of Object.keys(def.parts).filter((p) => p !== c.part))
      expect(partStyleControls(def, other) ?? [], other).not.toContain('parallax');
  });

  it('leaves a placement with a picture and no Parallax written as before, still, and the page plain HTML', async () => {
    const { s } = twice(c);
    const files = generateProject(s);
    expect(files.get(pageFile(s.pages[s.site.homePageId]))).not.toContain('so_px');
    expect(files.get(`${STYLES_DIR}/site.css`)).not.toContain('@keyframes so-parallax');
    expect(files.get(`${STYLES_DIR}/site.css`)).not.toContain('--so-px-');
    expect(staticHtmlVerdict(s, s.site.homePageId)).toEqual({ static: true });
    const body = await route(s, files);
    expect(framed(body)).toEqual({ boxes: [], images: [], layers: 0 });
    // The picture is still there: the image in the page, a background in the part's own rule.
    if (c.frame === 'image') expect(body).toContain('harbour.jpg');
    else expect(routeCss(files)).toContain('--so-bg-image: var(--so-bg-paint-0), url("/assets/harbour.jpg") !important');
  });

  it('frames the picture of the one placement that turns Parallax on, in CSS alone, and keeps the page plain HTML', async () => {
    const { s: base, one, other } = twice(c);
    const s = parallax(base, one.id, c.part, 'subtle');
    expect((s.pages[s.site.homePageId].nodes[one.id] as InstanceNode).overrides?.[c.part]?.base).toMatchObject({ parallax: 'subtle' });
    const files = generateProject(s);
    const page = files.get(pageFile(s.pages[s.site.homePageId]))!;
    // Only that placement is told which part to frame.
    expect(page.match(/so_px=\{[^}]*\}\}?/g)).toEqual([`so_px={${JSON.stringify({ [c.part]: true })}}`]);
    expect(files.get(`${STYLES_DIR}/site.css`)).toContain(PARALLAX_CSS);
    // The placement's own rules are in its page's stylesheet (#5314).
    const css = routeCss(files);
    // The part's own rule sets the preset; a box's picture moves to its layer, painted by the box only while that is hidden.
    const cls = overrideClass(one.id, c.part);
    const rule = css.slice(css.indexOf(`.${cls}.${cls}.${cls} {`), css.indexOf('}', css.indexOf(`.${cls}.${cls}.${cls} {`)));
    expect(rule).toContain('--so-px-shift: 3% !important');
    expect(rule).toContain('--so-px-scale: 1.08 !important');
    if (c.frame === 'box') {
      expect(rule).toMatch(/--so-bg-image: var\(--so-px-hide, /);
      expect(rule).toMatch(/--so-px-image: url\("\/assets\/harbour\.jpg"\)/);
      expect(rule).toContain('--so-px-scrim: var(--so-bg-paint-0)');
    } else expect(rule).not.toContain('--so-px-image');
    expect(css).not.toContain(overrideClass(other.id, c.part) + ' {\n\t--so-px');
    const body = await route(s, files);
    const seen = framed(body);
    if (c.frame === 'box') {
      expect(seen.boxes).toHaveLength(1);
      expect(seen.boxes[0]).toContain(cls);
      expect(seen).toMatchObject({ images: [], layers: 1 });
    } else {
      expect(seen.images).toHaveLength(1);
      expect(seen.images[0]).toMatch(new RegExp(`^so-img so-img-frame so-px-frame hero__media ${cls}\\b`));
      expect(seen).toMatchObject({ boxes: [], layers: 0 });
    }
    // The editor's preview tells the code the same, beside the part marks it picks parts by.
    const preview = generateProject(s, { instrument: true }).get(pageFile(s.pages[s.site.homePageId]))!;
    expect(preview).toContain(`so_px={${JSON.stringify({ [c.part]: true })}}`);
    // No script is added: the page is still served as plain HTML.
    expect(body).not.toContain('<script');
    expect(staticHtmlVerdict(s, s.site.homePageId)).toEqual({ static: true });
  });

  it('keeps the frame where a size turns Parallax off, so that size is still, and drops it once the placement clears it', () => {
    const { s: base, one } = twice(c);
    const s = parallax(parallax(base, one.id, c.part, 'standard'), one.id, c.part, 'none', 'phone');
    const files = generateProject(s);
    expect(files.get(pageFile(s.pages[s.site.homePageId]))).toContain(`so_px={${JSON.stringify({ [c.part]: true })}}`);
    const css = routeCss(files);
    expect(css).toContain('--so-px-shift: 6% !important');
    expect(css).toContain('--so-px-shift: 0% !important');
    expect(css).toContain('--so-px-scale: 1 !important');
    // A placement that only ever says None frames nothing.
    const none = generateProject(parallax(base, one.id, c.part, 'none'));
    expect(none.get(pageFile(base.pages[base.site.homePageId]))).not.toContain('so_px');
    expect(none.get(`${STYLES_DIR}/site.css`)).not.toContain('@keyframes so-parallax');
    const cleared = parallax(parallax(s, one.id, c.part, null), one.id, c.part, null, 'phone');
    const after = generateProject(cleared);
    expect(after.get(pageFile(cleared.pages[cleared.site.homePageId]))).not.toContain('so_px');
    expect(after.get(`${STYLES_DIR}/site.css`)).not.toContain('@keyframes so-parallax');
  });

  it('frames and unframes it through the generation cache as a fresh run does', () => {
    const cache = new GenerationCache();
    const { s, one } = twice(c);
    const on = parallax(s, one.id, c.part, 'subtle');
    const standard = parallax(on, one.id, c.part, 'standard');
    const off = parallax(standard, one.id, c.part, null);
    for (const state of [s, on, standard, off, on]) {
      const cached = generateProject(state, {}, cache);
      const fresh = generateProject(state);
      for (const path of [pageFile(state.pages[state.site.homePageId]), `${STYLES_DIR}/site.css`, `${RUNTIME_DIR}/Image.svelte`])
        expect(cached.get(path), path).toBe(fresh.get(path));
    }
  });
});

describe("Foundation's other pictures", () => {
  it('offer no Parallax: the screenshot hero’s picture is a UI in a browser’s frame, and the banner’s band is the page’s ground', () => {
    const { def: shot } = twice({ componentId: 'hero.screenshot', part: 'media', frame: 'image' } as unknown as Case);
    for (const part of Object.keys(shot.parts)) expect(partStyleControls(shot, part) ?? [], part).not.toContain('parallax');
    // Set anyway (a hand-edited project), it frames nothing: the code is told only of parts its manifest offers it on.
    const { s, one } = twice({ componentId: 'hero.screenshot', part: 'media', frame: 'image' } as unknown as Case);
    const files = generateProject(parallax(s, one.id, 'media', 'standard'));
    expect(files.get(pageFile(s.pages[s.site.homePageId]))).not.toContain('so_px');
    const { def: cta } = twice(CASES[2]);
    expect(partStyleControls(cta, 'root')).not.toContain('parallax');
  });
});

describe("Foundation's centred hero inside a design", () => {
  const OTHER: AssetRecord = { ...HERO, id: 'a_other', name: 'Field', file: 'static/assets/field.jpg' };
  /** A site whose Home places a design made from a centred hero, the hero's photograph and Parallax set as given. */
  function wrapped(own: Record<string, unknown>) {
    const { s: base, one } = twice(CASES[0]);
    let s = base;
    s.assets.assets.a_other = structuredClone(OTHER);
    for (const [property, value] of Object.entries(own))
      s = apply(s, [{ type: 'node.setStyle', owner: pageOwner(s), nodeId: one.id, partId: 'root', scope: 'base', property, value }]);
    const made = applyOperations(s, [
      { type: 'component.createFromNode', owner: pageOwner(s), nodeId: one.id, name: 'Our hero' } as EditOperation
    ]);
    s = made.state;
    const design = s.components[made.results[0].definitionId as string];
    const placed = Object.values(s.pages[s.site.homePageId].nodes).find(
      (n) => n.kind === 'instance' && n.definitionId === design.id
    ) as InstanceNode;
    const nested = Object.values(design.tree!.nodes).find((n) => n.kind === 'instance') as InstanceNode;
    return { s, design, placed, nested };
  }
  const allCss = (files: Map<string, string>) =>
    [...files]
      .filter(([p]) => p.endsWith('.css') || p.endsWith('.svelte'))
      .map(([, v]) => v)
      .join('\n');

  it('frames the hero where the design’s own placement of it turns Parallax on', async () => {
    const { s, design, nested } = wrapped({ parallax: 'standard' });
    expect(nested.overrides?.root?.base).toMatchObject({ parallax: 'standard' });
    const files = generateProject(s);
    expect(files.get(defFileOf(design))).toContain(`so_px={${JSON.stringify({ root: true })}}`);
    expect(framed(await route(s, files)).boxes).toHaveLength(1);
  });

  it('offers no Parallax on the design’s own root: its placements pass nothing on to the hero’s code', () => {
    const { design } = wrapped({});
    expect(partStyleControls(design, 'root')).toEqual(expect.arrayContaining(['background', 'backgroundImage']));
    expect(partStyleControls(design, 'root')).not.toContain('parallax');
  });

  it('moves the photograph a placement of the design puts in place of the design’s own, never painting it still beneath', async () => {
    const { s: base, placed } = wrapped({ backgroundImage: { layers: [{ type: 'image', assetId: 'a_hero' }] }, parallax: 'standard' });
    const s = apply(base, [
      {
        type: 'node.setStyle',
        owner: pageOwner(base),
        nodeId: placed.id,
        partId: 'root',
        scope: 'base',
        property: 'backgroundImage',
        value: { layers: [{ type: 'image', assetId: 'a_other' }] }
      }
    ]);
    const css = allCss(generateProject(s));
    expect(css).not.toMatch(/--so-bg-image: url\("\/assets\/field\.jpg"\)/);
    expect(css).toMatch(/--so-px-image: url\("\/assets\/field\.jpg"\)/);
    // Still, it is the box's own picture, where the moving one would be.
    expect(css).toMatch(/--so-bg-image: var\(--so-px-hide, url\("\/assets\/field\.jpg"\)\)/);
  });

  it('does the same through a design made around that design', () => {
    const { s: base, placed } = wrapped({ backgroundImage: { layers: [{ type: 'image', assetId: 'a_hero' }] }, parallax: 'standard' });
    const made = applyOperations(base, [
      { type: 'component.createFromNode', owner: pageOwner(base), nodeId: placed.id, name: 'Outer hero' } as EditOperation
    ]);
    let s = made.state;
    const outer = Object.values(s.pages[s.site.homePageId].nodes).find(
      (n) => n.kind === 'instance' && n.definitionId === made.results[0].definitionId
    ) as InstanceNode;
    s = apply(s, [
      {
        type: 'node.setStyle',
        owner: pageOwner(s),
        nodeId: outer.id,
        partId: 'root',
        scope: 'base',
        property: 'backgroundImage',
        value: { layers: [{ type: 'image', assetId: 'a_other' }] }
      }
    ]);
    const css = allCss(generateProject(s));
    expect(css).not.toMatch(/--so-bg-image: url\("\/assets\/field\.jpg"\)/);
    expect(css).toMatch(/--so-px-image: url\("\/assets\/field\.jpg"\)/);
  });

  it('refuses Parallax in a look on the hero a design places, which its code would never be told of', () => {
    const { s, design, nested } = wrapped({ backgroundImage: { layers: [{ type: 'image', assetId: 'a_hero' }] } });
    const withLook = apply(s, [{ type: 'component.setVariant', definitionId: design.id, axis: 'style', variant: 'dark', label: 'Dark' }]);
    const look = {
      type: 'node.setStyle',
      owner: { kind: 'component', id: design.id },
      nodeId: nested.id,
      variant: 'dark',
      axis: 'style',
      scope: 'base',
      property: 'parallax'
    };
    expect(() => apply(withLook, [{ ...look, value: 'standard' }])).toThrow(
      /Parallax on a placed component is set on that placement itself/
    );
    // Clearing one is always allowed.
    expect(() => apply(withLook, [{ ...look, value: null }])).not.toThrow();
  });

  it('moves a placement’s photograph through code converted from the design, as through the design', () => {
    const {
      s: base,
      design,
      placed
    } = wrapped({ backgroundImage: { layers: [{ type: 'image', assetId: 'a_hero' }] }, parallax: 'standard' });
    // The design's file, edited outside the app and made code (generatedFrom): its placements now place the code.
    const s = structuredClone(base);
    convertEditedDesign(s, design.id, '<script>let { so_o = undefined } = $props();</script><div class={so_o?.root}></div>');
    const moved = s.pages[s.site.homePageId].nodes[placed.id] as InstanceNode;
    expect(s.components[moved.definitionId].generatedFrom).toBe(design.id);
    moved.overrides = { ...moved.overrides, root: { base: { backgroundImage: { layers: [{ type: 'image', assetId: 'a_other' }] } } } };
    const css = allCss(generateProject(s));
    expect(css).not.toMatch(/--so-bg-image: url\("\/assets\/field\.jpg"\)/);
    expect(css).toMatch(/--so-px-image: url\("\/assets\/field\.jpg"\)/);
  });

  it('leaves a design’s photograph still where the hero it places has no Parallax of its own', () => {
    const { s: base, placed } = wrapped({ backgroundImage: { layers: [{ type: 'image', assetId: 'a_hero' }] } });
    const s = apply(base, [
      {
        type: 'node.setStyle',
        owner: pageOwner(base),
        nodeId: placed.id,
        partId: 'root',
        scope: 'base',
        property: 'backgroundImage',
        value: { layers: [{ type: 'image', assetId: 'a_other' }] }
      }
    ]);
    const files = generateProject(s);
    expect(allCss(files)).not.toContain('--so-px-image');
    expect([...files.values()].some((v) => v.includes('so_px='))).toBe(false);
  });
});

describe('code that hands a Foundation part its frame itself', () => {
  it('keeps the parallax rules and the image’s frame, as a design converted to code does once its design is gone', () => {
    const { s, def } = twice(CASES[3]);
    const before = generateProject(s);
    expect(before.get(`${RUNTIME_DIR}/Image.svelte`)).not.toContain('frame = false');
    // Code of the project's that places the split hero, telling it to frame its image (as converted code is written).
    const converted = {
      ...def,
      id: 'c_converted',
      componentId: 'project.converted',
      name: 'Converted',
      owner: 'project' as const,
      source: def.source!.replace('</section>', '</section>\n<HeroSplit so_px={{ media: true }} />')
    };
    const files = generateProject({ ...s, components: { ...s.components, [converted.id]: converted } });
    expect(files.get(`${STYLES_DIR}/site.css`)).toContain(PARALLAX_CSS);
    expect(files.get(`${RUNTIME_DIR}/Image.svelte`)).toContain('frame = false');
  });
});

describe("Foundation's split hero image, framed", () => {
  it('is still preloaded from the page’s head as the first section’s picture: its frame loads the same picture the same way', () => {
    const { def } = twice(CASES[3]);
    expect(def.source).toContain('frame={so_px?.media}');
    expect(eagerCodeImage(def.source!, 'image', true)).toEqual({
      thumbnail: false,
      sizes: '(min-width: 1280px) 690px, (min-width: 1024px) 58vw, 100vw'
    });
  });
});

describe('a design made from a design whose own photo box drifts', () => {
  it('keeps Parallax on its root, which its own rules frame for every placement', () => {
    let s = createStarterState('blank', 'Harbour Studio', false);
    s.assets.assets.a_hero = structuredClone(HERO);
    const page = s.pages[s.site.homePageId];
    page.nodes.n_band = {
      id: 'n_band',
      kind: 'element',
      tag: 'section',
      children: [],
      styles: { base: { minHeight: '480px', backgroundImage: { layers: [{ type: 'image', assetId: 'a_hero' }] }, parallax: 'subtle' } }
    } as unknown as InstanceNode;
    page.rootIds = ['n_band'];
    const first = applyOperations(s, [
      { type: 'component.createFromNode', owner: pageOwner(s), nodeId: 'n_band', name: 'Band' } as EditOperation
    ]);
    s = first.state;
    const inner = Object.values(s.pages[s.site.homePageId].nodes).find((n) => n.kind === 'instance') as InstanceNode;
    expect(partStyleControls(s.components[first.results[0].definitionId as string], 'root')).toContain('parallax');
    const second = applyOperations(s, [
      { type: 'component.createFromNode', owner: pageOwner(s), nodeId: inner.id, name: 'Outer band' } as EditOperation
    ]);
    expect(partStyleControls(second.state.components[second.results[0].definitionId as string], 'root')).toContain('parallax');
  });
});
