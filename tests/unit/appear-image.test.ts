/**
 * The entrances for images, settling in (#3493) and revealing (#3501): set and cleared through operations on a page's image and a design's,
 * refused where it does not belong, offered to the AI, and what the generator writes for it: the preset on the image
 * SoImage draws, the helper that frames it, its rules and observer, and a page that keeps its scripts for it.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { ComponentDefinition, ImageNode, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { IMAGE_APPEAR_PRESETS, REVEAL_EDGES, revealParts, revealPreset } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { P, item, prop } from '@catalogue/dsl';
import { applyOperations } from '@pipeline/apply';
import { entranceCapable } from '@engine/tree';
import { RUNTIME_DIR, STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { naturalDisplay } from '@engine/design-styles';
import { defFile } from '@shared/component-paths';
import { APPEAR_FILE, appearCss, appearJs, usesAppear } from '@generator/appear';
import { IMAGE_SVELTE, imageSvelte } from '@generator/runtime-files';
import { staticHtmlVerdict } from '@generator/static-pages';
import { placementFields } from '@agent/placement-fields';
import { nodeFields } from '@agent/selection';
import { managedComponentSchema } from '@agent/managed-component';
import { projectDesign, withoutThemeMotion } from './fixtures/packs';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const appear = (o: OwnerRef, nodeId: string, value: unknown): EditOperation => ({
  type: 'node.setContent',
  owner: o,
  nodeId,
  field: 'appear',
  value
});
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const runtime = `${RUNTIME_DIR}/${APPEAR_FILE}`;
const imageFile = `${RUNTIME_DIR}/Image.svelte`;

/** A blank site with a layout section on Home, a stack inside it, and an image in the stack. */
function withImage() {
  let s = createStarterState('blank', 'Blank', false);
  s = apply(s, [{ type: 'node.insert', owner: owner(s), componentId: 'layout.section' }]);
  const sec = home(s).nodes[home(s).rootIds[0]] as InstanceNode;
  s = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: sec.id, slot: 'content', primitive: 'stack' }]);
  const stack = (home(s).nodes[sec.id] as InstanceNode).slots!.content.at(-1)!;
  s = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: stack, primitive: 'image' }]);
  const image = Object.values(home(s).nodes).find((n) => n.kind === 'image')!.id;
  return { s, section: sec.id, stack, image };
}

/** A gallery of the project's own: a cover image, and a grid of photos repeated from a list. */
const GALLERY = {
  componentId: 'project.gallery',
  name: 'Gallery',
  properties: {
    cover: P.image('Cover'),
    photos: P.list('Photos', 'Photo', { photo: P.image('Photo') }, [
      { photo: { assetId: null, alt: '' } },
      { photo: { assetId: null, alt: '' } }
    ])
  },
  parts: { root: { nodeId: 'root', label: 'Gallery' } },
  build: (b: { el: Function; image: Function; repeat: Function }) =>
    b.el('root', 'section', { name: 'Gallery' }, [
      b.image('cover', prop('cover'), { name: 'Cover' }),
      b.el('grid', 'div', { name: 'Grid' }, [b.repeat('photos', 'photos', [b.image('photo', item('photo'), { name: 'Photo' })])])
    ])
} as const;

/** A design that is one image. */
const PHOTO = {
  componentId: 'project.photo',
  name: 'Photo',
  properties: { photo: P.image('Photo') },
  parts: { root: { nodeId: 'root', label: 'Photo' } },
  build: (b: { image: Function }) => b.image('root', prop('photo'), { name: 'Photo' })
} as const;

/** The blank site with `spec`'s design placed on Home, and the design as an owner. */
function withDesign(spec: typeof GALLERY | typeof PHOTO) {
  let s = createStarterState('blank', 'Blank', false);
  const def = projectDesign(s, spec as never) as ComponentDefinition;
  s = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: null, definitionId: def.id }]);
  const placed = home(s)
    .rootIds.map((id) => home(s).nodes[id])
    .find((n) => n.kind === 'instance' && n.definitionId === def.id) as InstanceNode;
  return { s, def, design: { kind: 'component', id: def.id } as OwnerRef, placed };
}

/** Every generated Svelte file compiles, for the client and the server. */
function compiles(files: Map<string, string>) {
  for (const [path, source] of files) {
    if (!path.endsWith('.svelte')) continue;
    for (const generate of ['client', 'server'] as const)
      expect(() => compile(source, { filename: path, generate, runes: true }), path).not.toThrow();
  }
}

describe('an image’s entrance through operations', () => {
  it('sets and clears a page image’s entrance, where "none" and "" simply clear it', () => {
    let { s, image } = withImage();
    s = apply(s, [appear(owner(s), image, 'settle')]);
    expect((home(s).nodes[image] as ImageNode).appear).toBe('settle');
    s = apply(s, [appear(owner(s), image, 'none')]);
    expect(Object.hasOwn(home(s).nodes[image], 'appear')).toBe(false);
    s = apply(s, [appear(owner(s), image, 'settle'), appear(owner(s), image, '')]);
    expect(Object.hasOwn(home(s).nodes[image], 'appear')).toBe(false);
    s = apply(s, [appear(owner(s), image, 'settle'), appear(owner(s), image, null)]);
    expect(Object.hasOwn(home(s).nodes[image], 'appear')).toBe(false);
  });

  it('sets a design image’s entrance', () => {
    let { s, design } = withDesign(GALLERY);
    s = apply(s, [appear(design, 'photo', 'settle')]);
    expect((s.components[design.id].tree!.nodes.photo as ImageNode).appear).toBe('settle');
  });

  it('keeps the presets apart: an image only settles, and only an image does', () => {
    const { s, stack, image, section } = withImage();
    for (const preset of ['fade', 'lift', 'scale-subtle', 'spin', true])
      expect(() => apply(s, [appear(owner(s), image, preset)])).toThrow(/An image's entrance is settle, reveal, reveal-top, .*, or none/);
    expect(() => apply(s, [appear(owner(s), stack, 'settle')])).toThrow(/fade, lift, scale-subtle or none/);
    expect(() => apply(s, [appear(owner(s), section, 'settle')])).toThrow(/fade, lift, scale-subtle or none/);
    expect(() => apply(s, [appear(owner(s), stack, 'reveal')])).toThrow(/fade, lift, scale-subtle or none/);
    expect(() => apply(s, [appear(owner(s), section, 'reveal-left-settle')])).toThrow(/fade, lift, scale-subtle or none/);
    for (const preset of ['reveal-bottom', 'reveal-settle-top', 'reveal-up'])
      expect(() => apply(s, [appear(owner(s), image, preset)])).toThrow(/An image's entrance is/);
  });

  it('gives a design that is one image its image’s entrance, which its placements follow', () => {
    let { s, def, design, placed } = withDesign(PHOTO);
    expect(entranceCapable(s, s.components[def.id])).toBe(false);
    expect(() => apply(s, [appear(owner(s), placed.id, 'fade')])).toThrow(/Entrances can only be set/);
    s = apply(s, [appear(design, 'root', 'settle')]);
    expect((s.components[def.id].tree!.nodes.root as ImageNode).appear).toBe('settle');
    // A placement left with "none" (by hand) turns nothing off: the image's entrance is its own.
    (home(s).nodes[placed.id] as InstanceNode).appear = 'none';
    expect(usesAppear(s)).toBe(true);
  });

  it('builds a design whose image settles in, and refuses a section’s preset on its image', () => {
    const s = createStarterState('blank', 'Blank', false);
    const nodes = (photoAppear: string) => [
      { kind: 'element', id: 'root', tag: 'figure', children: ['photo'] },
      { kind: 'image', id: 'photo', image: { assetId: null, alt: '' }, appear: photoAppear }
    ];
    const made = applyOperations(s, [{ type: 'component.upsert', name: 'Photo card', properties: {}, nodes: nodes('settle') } as never]);
    const id = made.results[0].definitionId as string;
    expect((made.state.components[id].tree!.nodes.photo as ImageNode).appear).toBe('settle');
    expect(() =>
      applyOperations(s, [{ type: 'component.upsert', name: 'Photo card', properties: {}, nodes: nodes('lift') } as never])
    ).toThrow(/an image's entrance is settle, reveal, .* or none/);
  });
});

describe('an image’s entrance for the AI', () => {
  it('offers a selected image its entrance as one of its props, settle or none', () => {
    const { s, image } = withImage();
    const node = home(s).nodes[image];
    expect(nodeFields(node).appear).toMatchObject({ type: 'enum', options: ['', ...IMAGE_APPEAR_PRESETS].map((value) => ({ value })) });
    // Not a second time as a placement field, and a heading still has none.
    expect(placementFields(s, undefined, node).get('appear')).toMatch(/props\.appear/);
    expect(placementFields(s, undefined, { ...node, kind: 'text' } as never).get('appear')).toMatch(/only sections, containers and images/);
    expect(nodeFields({ ...node, kind: 'text' } as never)).not.toHaveProperty('appear');
  });

  it('lets the AI give an image in a design it builds the settle-in entrance', () => {
    expect(JSON.stringify(managedComponentSchema())).toContain('"settle"');
  });
});

describe('an image’s entrance in the generated site', () => {
  it('writes nothing of it on a site without entrances: the plain image helper and no observer', () => {
    const { s } = withImage();
    const files = generateProject(s);
    expect(files.get(imageFile)).toBe(IMAGE_SVELTE);
    expect(files.has(runtime)).toBe(false);
    expect(files.get(`${STYLES_DIR}/site.css`)).not.toContain('so-img-frame');
  });

  it('puts the preset on a page’s image, frames it in the image helper and starts the observer', () => {
    let { s, image } = withImage();
    s = apply(s, [appear(owner(s), image, 'settle')]);
    expect(usesAppear(s)).toBe(true);
    for (const instrument of [false, true]) {
      const files = generateProject(s, { instrument });
      expect(files.get(pageFile(home(s)))).toMatch(/<SoImage image=\{[^}]*\}[^>]*\bdata-appear="settle"/);
      const helper = files.get(imageFile)!;
      expect(helper).toContain(
        "<span class={['so-img', 'so-img-frame', className]} {...frameAttrs}>\n\t\t\t<picture class=\"so-img-mask\">"
      );
      expect(helper).toContain(`const entering = $derived([${IMAGE_APPEAR_PRESETS.map((p) => `'${p}'`).join(', ')}].includes(appear));`);
      expect(helper).toContain('const framed = $derived(entering && !!image?.src);');
      expect(files.get(runtime)).toBe(appearJs(instrument));
      expect(files.get(`${STYLES_DIR}/site.css`)).toContain(appearCss());
      compiles(files);
    }
  });

  it('moves only the image, inside its frame, and only on a screen where motion is welcome', () => {
    const APPEAR_CSS = appearCss();
    expect(APPEAR_CSS).toContain('@keyframes so-appear-settle { from { transform: scale(1.03); } }');
    const motion = APPEAR_CSS.match(/@media screen and \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/)![0];
    expect(motion).toContain(
      '.so-img-frame > picture > [data-appear="settle"][data-appear-state="running"] { animation-name: so-appear-fade, so-appear-settle; }'
    );
    expect(APPEAR_CSS.replace(motion, '')).not.toMatch(/\[data-appear/);
    // The frame's layout is the image helper's own, so it holds wherever SoImage draws it (an isolated preview, print,
    // without JavaScript), and gives way to any style of the image's.
    const helper = imageSvelte(true);
    expect(helper).toMatch(/:global\(:where\(\.so-img-frame\)\) \{[^}]*display: flex;[^}]*overflow: clip;/);
    expect(helper).toMatch(
      /:global\(\.so-img-frame > picture\) \{[^}]*display: flex;[^}]*align-self: stretch;[^}]*overflow: clip;[^}]*object-fit: inherit;/
    );
    expect(helper).toMatch(
      /:global\(\.so-img-frame > picture > img\) \{[^}]*align-self: stretch;[^}]*height: auto;[^}]*object-fit: inherit;[^}]*object-position: inherit;/
    );
    expect(IMAGE_SVELTE).not.toContain('so-img-frame');
  });

  it('shows a hidden settling image again as its frame lays out, a flex box', () => {
    expect(naturalDisplay({ id: 'p', kind: 'image', image: { assetId: null, alt: '' }, appear: 'settle' })).toBe('flex');
    expect(naturalDisplay({ id: 'p', kind: 'image', image: { assetId: null, alt: '' } })).toBe('block');
  });

  it('keeps on the picture only how it loads and its words, and everything else on its frame', async () => {
    // The helper rendered on the server as SvelteKit renders it, with its one SvelteKit import stood in for.
    const source = imageSvelte(true).replace("import { asset } from '$app/paths';", "const asset = (p) => '/' + p;");
    mkdirSync(join(process.cwd(), '.tmp'), { recursive: true });
    const dir = mkdtempSync(join(process.cwd(), '.tmp', 'so-image-'));
    try {
      const file = join(dir, 'Image.js');
      writeFileSync(file, compile(source, { filename: 'Image.svelte', generate: 'server' }).js.code);
      const { default: Image } = (await import(pathToFileURL(file).href)) as {
        default: import('svelte').Component<Record<string, unknown>>;
      };
      const { body } = render(Image, {
        props: {
          image: { src: '/a.png', alt: 'A photo', width: 8, height: 6 },
          class: 'photo',
          'data-appear': 'settle',
          tabindex: 0,
          role: 'button',
          'aria-label': 'Open',
          id: 'look',
          crossorigin: 'anonymous',
          alt: 'Own words',
          onclick: () => {}
        }
      });
      const frame = /<span [^>]*>/.exec(body)![0];
      expect(body).toMatch(/<span [^>]*>(?:\s|<!--[^>]*-->)*<picture class="so-img-mask[^"]*">(?:\s|<!--[^>]*-->)*<img /);
      const picture = /<img [^>]*>/.exec(body)![0];
      expect(frame).toMatch(/class="so-img so-img-frame photo[^"]*"/);
      for (const attr of ['tabindex="0"', 'role="button"', 'aria-label="Open"', 'id="look"']) expect(frame).toContain(attr);
      for (const attr of ['crossorigin="anonymous"', 'alt="Own words"', 'data-appear="settle"', 'loading="lazy"'])
        expect(picture).toContain(attr);
      expect(picture).not.toMatch(/tabindex|role=|aria-label|id="look"/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('marks each photo of a staggered gallery with its item, and a cover with nothing more', () => {
    let { s, design, def } = withDesign(GALLERY);
    s = apply(s, [
      appear(design, 'photo', 'settle'),
      appear(design, 'cover', 'settle'),
      { type: 'node.setContent', owner: design, nodeId: 'photos', field: 'appearStagger', value: true }
    ]);
    const files = generateProject(s);
    const file = files.get(defFile(s.components[def.id]))!;
    // The key names the list and then the item, as a container's does, so the photos count their steps together.
    expect(file).toMatch(
      /<SoImage image=\{item\.photo\}[^>]*data-appear="settle" data-appear-stagger=\{`\$\{uid\}\.photos \$\{item\.id\}`\}/
    );
    expect(file).toMatch(/<SoImage image=\{cover\}[^>]*data-appear="settle"(?! data-appear-stagger)/);
    compiles(files);
  });

  it('settles a design that is one image in by its own choice, taking its place in a staggered list', () => {
    let { s, design, def } = withDesign(PHOTO);
    s = apply(s, [appear(design, 'root', 'settle')]);
    const file = generateProject(s).get(defFile(s.components[def.id]))!;
    expect(file).toMatch(/<SoImage [^>]*data-appear="settle" data-appear-stagger=\{so_stagger\}/);
    expect(file).not.toContain('data-appear={so_appear');
  });

  it('keeps a page whose image settles in off plain HTML: its entrance runs in the site’s script', () => {
    let { s, image } = withImage();
    expect(staticHtmlVerdict(s, s.site.homePageId)).toMatchObject({ static: true });
    s = apply(s, [appear(owner(s), image, 'settle')]);
    expect(staticHtmlVerdict(s, s.site.homePageId)).toMatchObject({ static: false, blocker: 'appear' });
  });

  it('lets a placement entrance an image-root design cannot place block nothing', () => {
    const { s, placed } = withDesign(PHOTO);
    // Left from before the design became one image (rebuilt with an image at its root).
    (home(s).nodes[placed.id] as InstanceNode).appear = 'lift';
    expect(usesAppear(s)).toBe(false);
    expect(staticHtmlVerdict(s, s.site.homePageId)).toMatchObject({ static: true });
  });

  it('lets the observer take the settle preset, wait for a picture to load, and let go of its listeners', () => {
    const js = appearJs();
    expect(js).toContain(
      `const PRESETS = ['fade', 'lift', 'scale-subtle', ${IMAGE_APPEAR_PRESETS.map((p) => `'${p}'`).join(', ')}, 'words', 'lines'];`
    );
    expect(js).toContain("document.addEventListener('load', loaded, true);");
    expect(js).toContain("document.removeEventListener('load', loaded, true);");
    expect(js).toContain("document.removeEventListener('error', loaded, true);");
  });
});

describe('the reveal entrance for images (#3501)', () => {
  it('names every edge, settling in or not, as one value', () => {
    expect(IMAGE_APPEAR_PRESETS.filter((p) => p !== 'settle')).toHaveLength(8);
    for (const edge of REVEAL_EDGES)
      for (const settle of [false, true]) expect(revealParts(revealPreset(edge, settle))).toEqual({ edge, settle });
    expect(revealPreset('bottom', false)).toBe('reveal');
    expect(revealPreset('left', true)).toBe('reveal-left-settle');
    expect(revealParts('settle')).toBeUndefined();
    expect(revealParts('reveal-bottom')).toBeUndefined();
    expect(revealParts('reveal-leftover')).toBeUndefined();
  });

  it('sets, changes and clears a page image’s and a design image’s reveal', () => {
    let { s, image } = withImage();
    for (const preset of IMAGE_APPEAR_PRESETS) {
      s = apply(s, [appear(owner(s), image, preset)]);
      expect((home(s).nodes[image] as ImageNode).appear).toBe(preset);
    }
    s = apply(s, [appear(owner(s), image, null)]);
    expect(Object.hasOwn(home(s).nodes[image], 'appear')).toBe(false);
    let { s: d, design } = withDesign(GALLERY);
    d = apply(d, [appear(design, 'photo', 'reveal-top')]);
    expect((d.components[design.id].tree!.nodes.photo as ImageNode).appear).toBe('reveal-top');
  });

  it('builds a design whose image reveals, for the AI', () => {
    const s = createStarterState('blank', 'Blank', false);
    const made = applyOperations(s, [
      {
        type: 'component.upsert',
        name: 'Photo card',
        properties: {},
        nodes: [
          { kind: 'element', id: 'root', tag: 'figure', children: ['photo'] },
          { kind: 'image', id: 'photo', image: { assetId: null, alt: '' }, appear: 'reveal-left-settle' }
        ]
      } as never
    ]);
    expect((made.state.components[made.results[0].definitionId as string].tree!.nodes.photo as ImageNode).appear).toBe(
      'reveal-left-settle'
    );
    const schema = JSON.stringify(managedComponentSchema());
    for (const preset of IMAGE_APPEAR_PRESETS) expect(schema).toContain(`"${preset}"`);
  });

  it('frames a revealing image, starts the observer, and keeps its page off plain HTML', () => {
    let { s, image } = withImage();
    s = apply(s, [appear(owner(s), image, 'reveal-right-settle')]);
    expect(usesAppear(s)).toBe(true);
    expect(naturalDisplay(home(s).nodes[image])).toBe('flex');
    expect(staticHtmlVerdict(s, s.site.homePageId)).toMatchObject({ static: false, blocker: 'appear' });
    const files = generateProject(s);
    expect(files.get(pageFile(home(s)))).toMatch(/<SoImage image=\{[^}]*\}[^>]*\bdata-appear="reveal-right-settle"/);
    expect(files.has(runtime)).toBe(true);
    expect(files.get(imageFile)).toContain('so-img-mask');
    compiles(files);
  });

  it('uncovers the picture by sliding its <picture> in and its <img> out by as much, on one curve, without a fade', () => {
    const APPEAR_CSS = appearCss();
    const motion = APPEAR_CSS.match(/@media screen and \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/)![0];
    // From the bottom: the <picture> starts a frame below, the <img> inside it a frame above, so the photo holds still.
    expect(APPEAR_CSS).toContain('@keyframes so-appear-mask-bottom { from { transform: translateY(100%); } }');
    expect(APPEAR_CSS).toContain('@keyframes so-appear-reveal-bottom { from { transform: translateY(-100%); } }');
    expect(APPEAR_CSS).toContain('@keyframes so-appear-reveal-left-settle { from { transform: translateX(100%) scale(1.03); } }');
    // Each edge exactly: the <picture> starts past that edge, the <img> as far the other way.
    const from = {
      bottom: ['translateY(100%)', 'translateY(-100%)'],
      top: ['translateY(-100%)', 'translateY(100%)'],
      left: ['translateX(-100%)', 'translateX(100%)'],
      right: ['translateX(100%)', 'translateX(-100%)']
    };
    for (const [edge, [mask, image]] of Object.entries(from)) {
      expect(APPEAR_CSS).toContain(`@keyframes so-appear-mask-${edge} { from { transform: ${mask}; } }`);
      expect(APPEAR_CSS).toContain(`@keyframes so-appear-reveal-${edge} { from { transform: ${image}; } }`);
      expect(APPEAR_CSS).toContain(`@keyframes so-appear-reveal-${edge}-settle { from { transform: ${image} scale(1.03); } }`);
    }
    // Every stagger step delays the <picture> as the <img>'s own rule delays it.
    for (const step of [1, 2, 3, 4]) {
      expect(motion).toContain(
        `.so-img-frame > picture:has(> [data-appear-state="running"][data-appear-step="${step}"]) { animation-delay: calc(var(--so-appear-step) * ${step}); }`
      );
      expect(motion).toContain(
        `[data-appear][data-appear-state="running"][data-appear-step="${step}"] { animation-delay: calc(var(--so-appear-step) * ${step}); }`
      );
    }
    for (const edge of REVEAL_EDGES) {
      const [mask, img] = [
        new RegExp(`so-appear-mask-${edge} \\{ from \\{ transform: (\\w+)\\((-?)100%\\)`),
        new RegExp(`so-appear-reveal-${edge} \\{ from \\{ transform: (\\w+)\\((-?)100%\\)`)
      ].map((r) => r.exec(APPEAR_CSS)!);
      expect(mask[1]).toBe(img[1]);
      expect(mask[2]).not.toBe(img[2]);
      for (const settle of [false, true]) {
        const preset = revealPreset(edge, settle);
        const own = new RegExp(
          `\\.so-img-frame > picture > \\[data-appear="${preset}"\\]\\[data-appear-state="running"\\] \\{ animation-name: so-appear-reveal-${edge}${settle ? '-settle' : ''}; animation-timing-function: ([^;]+); \\}`
        ).exec(motion);
        const frame = new RegExp(
          `\\.so-img-frame > picture:has\\(> \\[data-appear="${preset}"\\]\\[data-appear-state="running"\\]\\) \\{ animation: so-appear-mask-${edge} var\\(--so-appear-duration\\) ([^;]+) backwards; \\}`
        ).exec(motion);
        expect(own, preset).not.toBeNull();
        expect(frame, preset).not.toBeNull();
        expect(own![1]).toBe(frame![1]);
      }
    }
    // The base rule gives the <img> the same duration and its stagger delay; the <picture> takes the same delay.
    expect(motion).toContain(
      '[data-appear][data-appear-state="running"]:not(:focus-within) { animation: so-appear-fade var(--so-appear-duration)'
    );
    expect(motion).toContain(
      '.so-img-frame > picture:has(> [data-appear-state="running"][data-appear-step="2"]) { animation-delay: calc(var(--so-appear-step) * 2); }'
    );
    expect(motion).not.toMatch(/so-appear-fade, so-appear-reveal|so-appear-reveal[^;]*so-appear-fade/);
    expect(APPEAR_CSS.replace(motion, '')).not.toMatch(/\[data-appear/);
  });

  it('lets the observer take every reveal, end it with the picture’s own movement, and show it when its frame takes focus', () => {
    const js = appearJs();
    for (const preset of IMAGE_APPEAR_PRESETS) expect(js).toContain(`'${preset}'`);
    expect(js).toContain("(e.animationName === 'so-appear-fade' || e.animationName.startsWith('so-appear-reveal-'))");
    expect(js).toContain("e.target.matches('a[href], button, .so-img-frame')");
  });
});
