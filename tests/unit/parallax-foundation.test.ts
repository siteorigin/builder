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
import { applyOperations } from '@engine/apply';
import { GenerationCache } from '@generator/cache';
import { RUNTIME_DIR, STYLES_DIR, generateProject, overrideClass, pageFile } from '@generator/index';
import { PARALLAX_CSS } from '@generator/parallax';
import { staticHtmlVerdict } from '@generator/static-pages';
import { componentDetail } from '@agent/context';
import { renderRoute } from './fixtures/render-route';

const HERO: AssetRecord = { id: 'a_hero', name: 'Harbour', file: 'static/assets/harbour.jpg', mime: 'image/jpeg', bytes: 1, width: 2400, height: 1600, hash: 'h', kind: 'image', createdAt: '' };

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
  const [one, other] = page.rootIds.map((id) => page.nodes[id] as InstanceNode).filter((n) => s.components[n.definitionId]?.componentId === c.componentId);
  // Each placement shows the photograph: the split hero as its image, the rest behind the part, under a dark scrim.
  for (const inst of [one, other])
    s =
      c.frame === 'image'
        ? apply(s, [{ type: 'instance.setProp', owner: pageOwner(s), nodeId: inst.id, prop: 'image', value: { assetId: 'a_hero', alt: 'The harbour' } }])
        : apply(s, [{ type: 'node.setStyle', owner: pageOwner(s), nodeId: inst.id, partId: c.part, scope: 'base', property: 'backgroundImage', value: { assetId: 'a_hero', scrim: 'rgba(0, 0, 0, 0.6)' } }]);
  return { s, one, other, def: s.components[one.definitionId] };
}
const parallax = (s: ProjectState, nodeId: string, part: string, value: string | null, scope = 'base') => apply(s, [{ type: 'node.setStyle', owner: pageOwner(s), nodeId, partId: part, scope, property: 'parallax', value }]);
const route = (s: ProjectState, files = generateProject(s)) => renderRoute(files, pageFile(s.pages[s.site.homePageId]));

/** The parts a rendered page frames: each box's class list with its layer first, and each framed image's class list. */
function framed(body: string): { boxes: string[]; images: string[]; layers: number } {
  const boxes = [...body.matchAll(/<(?:section|div) class="([^"]*\bso-px\b[^"]*)"[^>]*>\s*<span class="so-px-layer\b[^"]*" aria-hidden="true"><\/span>/g)].map((m) => m[1]);
  const images = [...body.matchAll(/<span class="([^"]*\bso-px-frame\b[^"]*)"/g)].map((m) => m[1]);
  return { boxes, images, layers: body.split('so-px-layer').length - 1 };
}

describe.each(CASES)("Foundation's $componentId", (c) => {
  it(`offers Parallax on its ${c.part} part, to the Inspector and the AI, and nowhere else in it`, () => {
    const { def } = twice(c);
    expect(partStyleControls(def, c.part)).toContain('parallax');
    expect(placementStyleControls(def, c.part, true)).toContain('parallax');
    const detail = componentDetail(def) as { parts: Record<string, { styleControls: string[] }> };
    expect(detail.parts[c.part].styleControls).toContain('parallax');
    // A box's picture is its background image; the split hero's is the image it crops.
    if (c.frame === 'box') expect(detail.parts[c.part].styleControls).toContain('backgroundImage');
    else expect(detail.parts[c.part].styleControls).toEqual(expect.arrayContaining(['aspectRatio', 'objectPosition']));
    for (const other of Object.keys(def.parts).filter((p) => p !== c.part)) expect(partStyleControls(def, other) ?? [], other).not.toContain('parallax');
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
    else expect(files.get(`${STYLES_DIR}/site.css`)).toContain('--so-bg-image: var(--so-bg-scrim), url("/assets/harbour.jpg") !important');
  });

  it('frames the picture of the one placement that turns Parallax on, in CSS alone, and keeps the page plain HTML', async () => {
    const { s: base, one, other } = twice(c);
    const s = parallax(base, one.id, c.part, 'subtle');
    expect((s.pages[s.site.homePageId].nodes[one.id] as InstanceNode).overrides?.[c.part]?.base).toMatchObject({ parallax: 'subtle' });
    const files = generateProject(s);
    const page = files.get(pageFile(s.pages[s.site.homePageId]))!;
    // Only that placement is told which part to frame.
    expect(page.match(/so_px=\{[^}]*\}\}?/g)).toEqual([`so_px={${JSON.stringify({ [c.part]: true })}}`]);
    const css = files.get(`${STYLES_DIR}/site.css`)!;
    expect(css).toContain(PARALLAX_CSS);
    // The part's own rule sets the preset; a box's picture moves to its layer, painted by the box only while that is hidden.
    const cls = overrideClass(one.id, c.part);
    const rule = css.slice(css.indexOf(`.${cls}.${cls}.${cls} {`), css.indexOf('}', css.indexOf(`.${cls}.${cls}.${cls} {`)));
    expect(rule).toContain('--so-px-shift: 3% !important');
    expect(rule).toContain('--so-px-scale: 1.08 !important');
    if (c.frame === 'box') {
      expect(rule).toMatch(/--so-bg-image: var\(--so-px-hide, /);
      expect(rule).toMatch(/--so-px-image: url\("\/assets\/harbour\.jpg"\)/);
      expect(rule).toContain('--so-px-scrim: var(--so-bg-scrim)');
    }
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
    // No script is added: the page is still served as plain HTML.
    expect(body).not.toContain('<script');
    expect(staticHtmlVerdict(s, s.site.homePageId)).toEqual({ static: true });
  });

  it('keeps the frame where a size turns Parallax off, so that size is still, and drops it once the placement clears it', () => {
    const { s: base, one } = twice(c);
    const s = parallax(parallax(base, one.id, c.part, 'standard'), one.id, c.part, 'none', 'phone');
    const files = generateProject(s);
    expect(files.get(pageFile(s.pages[s.site.homePageId]))).toContain(`so_px={${JSON.stringify({ [c.part]: true })}}`);
    const css = files.get(`${STYLES_DIR}/site.css`)!;
    expect(css).toContain('--so-px-shift: 6% !important');
    expect(css).toContain('--so-px-shift: 0% !important');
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
      for (const path of [pageFile(state.pages[state.site.homePageId]), `${STYLES_DIR}/site.css`, `${RUNTIME_DIR}/Image.svelte`]) expect(cached.get(path), path).toBe(fresh.get(path));
    }
  });
});

describe("Foundation's other pictures", () => {
  it('offer no Parallax: the screenshot hero’s picture is a UI in a browser’s frame, and the banner’s band is the page’s ground', () => {
    const { def: shot } = twice({ componentId: 'hero.screenshot', part: 'media', frame: 'image' } as unknown as Case);
    for (const part of Object.keys(shot.parts)) expect(partStyleControls(shot, part) ?? [], part).not.toContain('parallax');
    const { def: cta } = twice(CASES[2]);
    expect(partStyleControls(cta, 'root')).not.toContain('parallax');
  });
});
