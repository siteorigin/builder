/**
 * Motion helpers for code components (#3508): the runtime module a component's own code imports to reveal, split a
 * heading's words, follow its scroll progress or move a marquee. Written only while some code imports it, with its rules
 * in the site stylesheet at the site's speed, loadable while a page renders on the server, resolved for a draft before
 * its first save, and open to a theme's code as to a project's. Its behaviour in a browser is
 * motion-helpers-browser.test.ts's.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { GenerationCache } from '@generator/cache';
import { RUNTIME_DIR, STYLES_DIR, generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { APPEAR_FILE, appearCss } from '@generator/appear';
import { MOTION_FILE, importsMotion, motionCss, motionJs, usesMotion } from '@generator/motion';
import { generateComponentPreview } from '@generator/preview';
import { checkSvelteSource } from '../../src/main/codecheck';
import { withoutThemeMotion } from './fixtures/packs';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const MOTION = `${RUNTIME_DIR}/${MOTION_FILE}`;
const SITE_CSS = `${STYLES_DIR}/site.css`;
const COMPONENTS_CSS = `${STYLES_DIR}/components.css`;
const apply = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/** Code that uses every helper, importing them by `from`, and the site's speed in its own styles. */
const usingAll = (from = '../runtime/motion.js') => `<script>
	import { reveal, revealWords, scrollProgress, marquee } from '${from}';
	let { heading = 'Homes built around the way you live', items = ['One', 'Two', 'Three'], paused = false } = $props();
</script>

<section use:reveal={{ effect: 'fade' }}>
	<h2 use:revealWords>{heading}</h2>
	<ul use:reveal={{ stagger: true }}>
		{#each items as item}<li>{item}</li>{/each}
	</ul>
	<div class="band" use:scrollProgress><span style="translate: 0 calc(var(--so-scroll-progress) * -2rem)">Band</span></div>
	<div class="ticker" use:marquee={{ paused }}><ul>{#each items as item}<li>{item}</li>{/each}</ul></div>
</section>

<style>
	.band span { transition: translate var(--so-appear-duration) linear; transition-delay: var(--so-appear-step); }
</style>
`;

/** The business starter with a code component of the project's own holding `source`, and that component. */
function withCode(
  source: string,
  start = createStarterState('business', 'Motion Studio', false)
): { s: ProjectState; def: ComponentDefinition } {
  const r = applyOperations(start, [{ type: 'component.createCode', name: 'Showcase', source }]);
  return { s: r.state, def: r.state.components[r.results[0].definitionId as string] };
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('the motion helpers module', () => {
  it('loads on the server without touching the page, and offers the four actions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-motion-'));
    dirs.push(dir);
    for (const instrument of [false, true]) {
      const file = join(dir, `motion-${instrument}.mjs`);
      writeFileSync(file, motionJs(instrument));
      // Node has no window, document or matchMedia: importing the module must not reach for any of them.
      const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
      expect(Object.keys(mod).sort()).toEqual(['marquee', 'reveal', 'revealWords', 'scrollProgress']);
      for (const name of Object.keys(mod)) expect(typeof mod[name], name).toBe('function');
    }
  });

  it('keeps the editor’s Edit-mode watch out of the website’s copy', () => {
    const clean = motionJs(false);
    const dev = motionJs(true);
    expect(clean).not.toMatch(/__siteoriginBridge|data-so-editing/);
    // In the editor's Preview (or a live session's viewer), never in Edit, and looking again as the editor's bridge takes the page over.
    expect(dev).toContain(
      "!!(window.__siteoriginBridge || window.__siteoriginLiveViewer) && !document.documentElement.hasAttribute('data-so-editing')"
    );
    expect(dev).toContain("attributeFilter: ['data-so-editing', 'data-so-bridge']");
    // Both wait for a screen whose visitor has not asked for reduced motion before arming anything.
    for (const source of [clean, dev]) expect(source).toContain("const MOTION = 'screen and (prefers-reduced-motion: no-preference)';");
  });

  it('only animates what an action armed, only on screens without reduced motion, at the site’s speed', () => {
    const css = motionCss('brisk');
    expect(css).toContain(':root { --so-appear-duration: 400ms; --so-appear-step: 60ms; }');
    // The media query's own block, by its braces, and what is left outside it.
    const open = css.indexOf('@media screen and (prefers-reduced-motion: no-preference) {');
    let depth = 0;
    let close = open;
    for (let i = css.indexOf('{', open); i < css.length; i++) {
      if (css[i] === '{') depth++;
      if (css[i] === '}' && --depth === 0) {
        close = i;
        break;
      }
    }
    expect(open).toBeGreaterThan(0);
    const inside = css.slice(css.indexOf('{', open) + 1, close);
    const outside = css.slice(0, open) + css.slice(close + 1);
    // Outside the media query there are only keyframes and the speed: nothing that applies to an element.
    expect(
      outside
        .replace(/\/\*[^]*?\*\//g, '')
        .replace(/@keyframes [^{]+\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, '')
        .replace(/:root \{[^}]*\}/, '')
        .trim()
    ).toBe('');
    // Every rule inside it needs an attribute only the helpers set.
    const rules = inside.split('\n').filter((l) => l.includes('{'));
    expect(rules.length).toBeGreaterThan(10);
    for (const rule of rules) {
      // Each selector of the rule (commas inside :is() and :not() aside).
      const selectors = rule
        .slice(0, rule.indexOf('{'))
        .replace(/\((?:[^()]|\([^()]*\))*\)/g, '()')
        .split(',');
      for (const selector of selectors) expect(selector.trim(), rule).toMatch(/^\[data-so-(?:reveal|marquee)/);
    }
    expect(inside).toContain('[data-so-marquee="moving"] > * { animation: so-motion-marquee');
    expect(inside).toContain('animation: so-motion-fade var(--so-appear-duration, 600ms) cubic-bezier(0.22, 1, 0.36, 1) backwards;');
    // As many steps as the site's own entrances take, a list's place and a delay together.
    for (let i = 1; i <= 6; i++)
      expect(inside).toContain(`[data-so-reveal-step="${i}"] { animation-delay: calc(var(--so-appear-step, 90ms) * ${i}); }`);
    expect(inside).not.toContain('[data-so-reveal-step="7"]');
    // A lift from above comes down, as the entrances' own does.
    expect(inside).toContain(
      '[data-so-reveal="running"][data-so-reveal-effect="lift"][data-so-reveal-from="above"]:not(:focus-within) { animation-name: so-motion-fade, so-motion-drop; }'
    );
    // Opacity and transforms only.
    for (const frames of css.match(/@keyframes [^{]+\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g)!)
      expect(
        frames.replace(
          /@keyframes [\w-]+|var\(--so-marquee-shift, 0px\)|opacity|transform|from|to|translateY|translateX|scale|rem|[\s{}:;,.()\d-]/g,
          ''
        ),
        frames
      ).toBe('');
  });
});

describe('shipping the helpers', () => {
  it('writes the module and its rules only while some code imports it', () => {
    const start = createStarterState('business', 'Motion Studio', false);
    expect(usesMotion(start)).toBe(false);
    const plain = generateProject(start);
    expect(plain.has(MOTION)).toBe(false);
    for (const path of [SITE_CSS, COMPONENTS_CSS])
      expect(plain.get(path), path).not.toMatch(/so-motion|data-so-reveal|--so-appear-duration/);
    // Code that only shows something, imports nothing of the helpers.
    expect(usesMotion(withCode('<p>Plain</p>\n').s)).toBe(false);

    const { s, def } = withCode(usingAll());
    expect(importsMotion(def)).toBe(true);
    const clean = generateProject(s);
    const dev = generateProject(s, { instrument: true });
    expect(clean.get(MOTION)).toBe(motionJs(false));
    expect(dev.get(MOTION)).toBe(motionJs(true));
    // Written before the code that imports it, so a preview never loads the component without its helpers.
    for (const files of [clean, dev]) {
      const order = [...files.keys()];
      expect(order.indexOf(MOTION)).toBeGreaterThanOrEqual(0);
      expect(order.indexOf(MOTION)).toBeLessThan(order.indexOf(defFile(def)));
    }
    // The rules with the site's speed, in the component styles; the site has no entrances of its own.
    const css = clean.get(COMPONENTS_CSS)!;
    expect(clean.has(`${RUNTIME_DIR}/${APPEAR_FILE}`)).toBe(false);
    expect(css).toContain(motionCss('standard'));
    expect(css.match(/--so-appear-duration:/g)).toHaveLength(1);
    expect(clean.get(SITE_CSS)).not.toMatch(/so-motion|--so-appear-duration/);
    // The editor's copy has them too, in the same place.
    expect(dev.get(COMPONENTS_CSS)).toContain(motionCss('standard'));
    expect(dev.get(SITE_CSS)).not.toMatch(/so-motion|--so-appear-duration/);
  });

  it('counts every way of naming the module, whoever’s code names it, and stops once none does', () => {
    for (const from of [
      '../runtime/motion.js',
      '#lib/siteorigin/runtime/motion.js',
      '../runtime/motion',
      '../../lib/siteorigin/runtime/motion.js',
      '../runtime/./motion.js',
      '../runtime//motion.js',
      '../custom/../runtime/motion.js',
      '../runtime/motion.js?v=2',
      '../runtime/motion.js?raw'
    ])
      expect(usesMotion(withCode(usingAll(from)).s), from).toBe(true);
    for (const from of ['../runtime/motion.js/x.js', '../runtime/emotion.js', '../runtime/motion/index.js', '../runtime/../motion.js'])
      expect(usesMotion(withCode(usingAll(from)).s), from).toBe(false);
    // Another module of the same name elsewhere is not the helpers.
    expect(usesMotion(withCode(`<script>\n\timport { reveal } from './my-motion.js';\n</script>\n<p use:reveal>x</p>\n`).s)).toBe(false);
    // A theme's own code may use the helpers too, placed on a page or not.
    const start = createStarterState('business', 'Motion Studio', false);
    const theme = Object.values(start.components).find((d) => d.kind === 'code' && d.owner === 'theme' && typeof d.source === 'string')!;
    const source = theme.source!.replace('<script>', "<script>\n\timport { reveal } from '../runtime/motion.js';");
    expect(source).not.toBe(theme.source);
    const themed: ProjectState = { ...start, components: { ...start.components, [theme.id]: { ...theme, source } } };
    expect(usesMotion(themed)).toBe(true);
    expect(generateProject(themed).has(MOTION)).toBe(true);
    // Dropping the last import drops the module and its rules, through cached runs of the website and the preview.
    const cache = new GenerationCache();
    const { s, def } = withCode(usingAll());
    const without = apply(s, { type: 'component.updateSource', definitionId: def.id, source: '<p>Plain</p>\n' });
    for (const opts of [{}, { instrument: true }]) {
      for (const [state, on] of [
        [s, true],
        [without, false],
        [s, true]
      ] as const) {
        const files = generateProject(state, opts, cache);
        expect([...files]).toEqual([...generateProject(state, opts)]);
        expect(files.has(MOTION)).toBe(on);
        expect(files.get(COMPONENTS_CSS)!.includes('data-so-reveal')).toBe(on);
      }
    }
  });

  it('moves at the site’s speed, the same speed its entrances take', () => {
    const { s } = withCode(usingAll());
    const TIMING = { brisk: [400, 60], standard: [600, 90], leisurely: [800, 120] } as const;
    const cache = new GenerationCache();
    for (const speed of ['brisk', 'leisurely', 'standard', 'brisk'] as const) {
      const root = `:root { --so-appear-duration: ${TIMING[speed][0]}ms; --so-appear-step: ${TIMING[speed][1]}ms; }`;
      const both = apply(s, { type: 'token.setMotion', motion: { entrance: 'lift', speed } });
      const files = generateProject(both, {}, cache);
      expect(files.has(`${RUNTIME_DIR}/${APPEAR_FILE}`), speed).toBe(true);
      expect(files.get(SITE_CSS), speed).toContain(appearCss(speed));
      expect(files.get(COMPONENTS_CSS), speed).toContain(motionCss(speed));
      for (const path of [SITE_CSS, COMPONENTS_CSS]) {
        expect(files.get(path)!.match(/:root \{ --so-appear-duration: \d+ms; --so-appear-step: \d+ms; \}/g), `${speed} ${path}`).toEqual([
          root
        ]);
        expect(files.get(path)!.match(/--so-appear-(?:duration|step):/g), `${speed} ${path}`).toHaveLength(2);
      }
      // Without entrances, the helpers' rules set the same speed.
      const alone = apply(s, { type: 'token.setMotion', motion: { entrance: 'none', speed } });
      expect(generateProject(alone, {}, cache).get(COMPONENTS_CSS), speed).toContain(motionCss(speed));
    }
  });

  it('comes with a code component previewed alone, rules and all', () => {
    const { s, def } = withCode(usingAll());
    const preview = generateComponentPreview(apply(s, { type: 'token.setMotion', motion: { entrance: 'none', speed: 'leisurely' } }), {
      definitionId: def.id
    });
    expect('error' in preview).toBe(false);
    const files = (preview as { files: Map<string, string> }).files;
    expect(files.get(MOTION)).toBe(motionJs(true));
    expect(files.get(COMPONENTS_CSS)).toContain(motionCss('leisurely'));
  });
});

describe('checking code that uses the helpers', () => {
  it('passes the assistant’s policy with every file it imports there, and takes the scroll progress as the site’s own', async () => {
    const { s } = withCode(usingAll());
    const files = generateProject(s);
    const problems = await checkSvelteSource(usingAll(), {
      strict: true,
      filename: 'src/lib/siteorigin/custom/Showcase.svelte',
      modules: (p) => files.has(p),
      tokens: new Set(['--so-color-brand'])
    });
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
    expect(problems.map((p) => p.message).join('\n')).not.toMatch(/--so-scroll-progress|--so-appear-duration|--so-appear-step/);
    expect(usingAll()).toMatch(
      /var\(--so-appear-duration\)[^]*var\(--so-appear-step\)[^]*var\(--so-scroll-progress\)|var\(--so-scroll-progress\)[^]*var\(--so-appear-duration\)[^]*var\(--so-appear-step\)/
    );
    // A site that does not write the helpers has no such file to import.
    const none = generateProject(createStarterState('business', 'Motion Studio', false));
    const missing = await checkSvelteSource(usingAll(), {
      strict: true,
      filename: 'src/lib/siteorigin/custom/Showcase.svelte',
      modules: (p) => none.has(p)
    });
    expect(
      missing
        .filter((p) => p.severity === 'error')
        .map((p) => p.message)
        .join('\n')
    ).toMatch(/runtime\/motion\.js/);
  });
});
