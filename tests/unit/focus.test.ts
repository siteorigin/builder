import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';
import { itemOverrideClass } from '@shared/item-styles';
import { codeContractNames, packManifestProblems } from '../../src/main/codecheck';
import type { EditOperation } from '@shared/ops';
import {
  FocusCommits,
  cascadedStyle,
  coverCrop,
  cropAxis,
  describeFocus,
  focusFromPoint,
  formatFocus,
  parseFocus,
  parseRatio,
  type FocusState
} from '@shared/focus';
import { RADIUS_CORNERS, MEDIA_QUERIES, partStyleControls, placementStyleControls, styleToCss, validateStyleValue } from '@shared/styles';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateComponentsCss, generateProject, generateSiteCss, routeCssFile } from '@generator/index';
import { overrideClass } from '@shared/component-names';
import { codePartImage } from '@generator/checks';
import { componentDetail } from '@agent/context';
import { executeTool, type ToolHost } from '@agent/tools';
import { selectionTarget, selectionTools } from '@agent/selection';
import { ProjectSession } from '../../src/main/project/session';
import { managedStarter } from './fixtures/agent-designs';
import { managedSection } from './fixtures/component-contract-designs';
import { team } from './fixtures/component-reusability-designs';
import { contentMedia } from './fixtures/focus-designs';

const fresh = () => createStarterState('business', 'Focus Studio', false);
const pageOf = (s: ProjectState, title: string) => s.site.pageOrder.map((id) => s.pages[id]).find((p) => p.title === title)!;
const instanceOf = (s: ProjectState, title: string, componentId: string) => {
  const page = pageOf(s, title);
  return page.rootIds.map((id) => page.nodes[id] as InstanceNode).find((n) => s.components[n.definitionId]?.componentId === componentId)!;
};
const ownerOf = (s: ProjectState, title: string) => ({ kind: 'page' as const, id: pageOf(s, title).id });
const setStyle = (
  s: ProjectState,
  title: string,
  inst: InstanceNode,
  partId: string,
  scope: string,
  property: string,
  value: unknown
): EditOperation => ({ type: 'node.setStyle', owner: ownerOf(s, title), nodeId: inst.id, partId, scope, property, value }) as EditOperation;

/** The rules outside any media query (null), or inside one media query, of a stylesheet. */
const blockOf = (css: string, media: string | null) =>
  media === null ? css.split('@media')[0] : (css.split(`@media ${media}`)[1] ?? '').split('@media')[0];

/** The declarations of the rule whose whole selector is `selector`, inside one media query (or none). */
function ruleIn(css: string, media: string | null, selector: string): string {
  const body = blockOf(css, media);
  const m = new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(body);
  if (!m) throw new Error(`no rule for ${selector} in ${media ?? 'the base block'}`);
  return m[1];
}

describe('focal point values', () => {
  it('reads the keywords the style list offers and two percentages', () => {
    expect(parseFocus('center')).toEqual({ x: 50, y: 50 });
    expect(parseFocus('top')).toEqual({ x: 50, y: 0 });
    expect(parseFocus('right')).toEqual({ x: 100, y: 50 });
    expect(parseFocus('bottom')).toEqual({ x: 50, y: 100 });
    expect(parseFocus('left')).toEqual({ x: 0, y: 50 });
    expect(parseFocus('30% 20%')).toEqual({ x: 30, y: 20 });
    expect(parseFocus(' 12.5% 100% ')).toEqual({ x: 12.5, y: 100 });
    // Any CSS whitespace separates them.
    expect(parseFocus('12.5%\t100%')).toEqual({ x: 12.5, y: 100 });
    expect(parseFocus('12.5%\n 100%')).toEqual({ x: 12.5, y: 100 });
  });

  it('refuses anything else', () => {
    for (const bad of [
      '150% 20%',
      '50% 150%',
      '50% 100.1%',
      '50%',
      '50% 20% 10%',
      '-10% 20%',
      '30px 20px',
      '12.55% 20%',
      'left top',
      'url(x) 1%',
      '',
      'calc(50%) 20%'
    ])
      expect(parseFocus(bad), bad).toBeNull();
    // Names an object inherits are not keywords, and a no-break space is not CSS whitespace.
    for (const bad of ['constructor', 'toString', '__proto__', 'hasOwnProperty', '50%\u00A020%']) expect(parseFocus(bad), bad).toBeNull();
    expect(parseFocus(50)).toBeNull();
  });

  it('stores a point clamped to the picture and rounded to a tenth', () => {
    expect(formatFocus({ x: 33.333, y: 66.666 })).toBe('33.3% 66.7%');
    expect(formatFocus({ x: -5, y: 140 })).toBe('0% 100%');
    expect(formatFocus({ x: 140, y: -5 })).toBe('100% 0%');
    expect(parseFocus(formatFocus({ x: 12.34, y: 0 }))).toEqual({ x: 12.3, y: 0 });
  });

  it('validates and writes object-position for a point, as it does for a keyword', () => {
    expect(validateStyleValue('objectPosition', '30% 20%')).toBeNull();
    expect(validateStyleValue('objectPosition', 'top')).toBeNull();
    expect(validateStyleValue('objectPosition', '130% 20%')).toMatch(/percentages/);
    expect(validateStyleValue('objectPosition', 'top; color: red')).not.toBeNull();
    expect(styleToCss('objectPosition', '30% 20%')).toEqual(['object-position: 30% 20%']);
    expect(styleToCss('objectPosition', 'top')).toEqual(['object-position: top']);
    for (const bad of ['constructor', '50%\u00A020%']) {
      expect(validateStyleValue('objectPosition', bad), bad).not.toBeNull();
      expect(styleToCss('objectPosition', bad), bad).toEqual([]);
    }
    expect(validateStyleValue('objectPosition', { token: 'space.lg' })).not.toBeNull();
    // A hand-edited document with a value outside the grammar writes nothing.
    expect(styleToCss('objectPosition', '30% 20%; display: none')).toEqual([]);
    expect(styleToCss('objectPosition', '999% 0%')).toEqual([]);
  });

  it('reads aspect ratios as width over height', () => {
    expect(parseRatio('16/9')).toBeCloseTo(16 / 9);
    expect(parseRatio('4 / 5')).toBeCloseTo(0.8);
    expect(parseRatio('1.5')).toBeCloseTo(1.5);
    expect(parseRatio('auto')).toBeNull();
    expect(parseRatio('0/1')).toBeNull();
    expect(parseRatio('1/0')).toBeNull();
  });

  it('names a point for screen readers', () => {
    expect(describeFocus({ x: 50, y: 50 })).toBe('Center');
    expect(describeFocus({ x: 30, y: 12.5 })).toBe('30% from the left, 12.5% from the top');
    expect(describeFocus({ x: 30.04, y: -2 })).toBe('30% from the left, 0% from the top');
  });
});

describe('the crop a focal point gives', () => {
  it('moves a portrait up and down inside a landscape box', () => {
    // A 4:5 portrait in a 16:9 box keeps its full width and 45% of its height.
    expect(cropAxis(4 / 5, 16 / 9)).toBe('y');
    const center = coverCrop(4 / 5, 16 / 9, { x: 50, y: 50 });
    expect(center.w).toBe(1);
    expect(center.h).toBeCloseTo(0.45);
    expect(center.y).toBeCloseTo(0.275);
    expect(coverCrop(4 / 5, 16 / 9, { x: 50, y: 0 }).y).toBe(0);
    expect(coverCrop(4 / 5, 16 / 9, { x: 50, y: 100 }).y).toBeCloseTo(0.55);
    expect(coverCrop(4 / 5, 16 / 9, { x: 50, y: 20 }).y).toBeCloseTo(0.11);
    expect(coverCrop(4 / 5, 16 / 9, { x: 50, y: 12.5 }).y).toBeCloseTo(0.55 * 0.125);
    // Across makes no difference when nothing is cut from the sides.
    expect(coverCrop(4 / 5, 16 / 9, { x: 0, y: 20 })).toEqual(coverCrop(4 / 5, 16 / 9, { x: 100, y: 20 }));
  });

  it('moves a landscape photo sideways inside a square box', () => {
    expect(cropAxis(3 / 2, 1)).toBe('x');
    const crop = coverCrop(3 / 2, 1, { x: 25, y: 50 });
    expect(crop.h).toBe(1);
    expect(crop.w).toBeCloseTo(2 / 3);
    expect(crop.x).toBeCloseTo((1 / 3) * 0.25);
    // A 16:9 photo in a square keeps 56.25% of its width; at 80% across the crop starts 35% in.
    const wide = coverCrop(16 / 9, 1, { x: 80, y: 0 });
    expect(wide.w).toBeCloseTo(0.5625);
    expect(wide.x).toBeCloseTo(0.35);
    expect(wide.y).toBe(0);
  });

  it('keeps a picked point inside the crop', () => {
    // To within the tenth of a percent a point is stored to.
    for (const [px, py] of [
      [0, 0],
      [0.1, 0.9],
      [0.5, 0.5],
      [1, 1],
      [0.73, 0.21],
      [0.12345, 0.98765],
      [0.00051, 0.99949]
    ]) {
      const crop = coverCrop(4 / 5, 16 / 9, focusFromPoint(px, py));
      expect(py).toBeGreaterThanOrEqual(crop.y - 1e-3);
      expect(py).toBeLessThanOrEqual(crop.y + crop.h + 1e-3);
      const wide = coverCrop(3 / 2, 1, focusFromPoint(px, py));
      expect(px).toBeGreaterThanOrEqual(wide.x - 1e-3);
      expect(px).toBeLessThanOrEqual(wide.x + wide.w + 1e-3);
    }
    expect(focusFromPoint(0.12345, 0.98765)).toEqual({ x: 12.3, y: 98.8 });
  });

  it('calls a box of the picture’s own shape uncropped', () => {
    expect(cropAxis(1.5, 1.5)).toBeNull();
    // Within half a percent of the picture's shape counts as uncropped; beyond it, the crop shows.
    expect(cropAxis(1.5, 1.5 * 1.004)).toBeNull();
    expect(cropAxis(1.5, 1.5 / 1.004)).toBeNull();
    expect(cropAxis(1.5, 1.5 * 1.01)).toBe('y');
    expect(cropAxis(1.5, 1.5 / 1.01)).toBe('x');
    expect(coverCrop(1.5, 1.5, { x: 10, y: 90 })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });
});

describe('sending focal point changes one after another', () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('builds a typed coordinate on what the project holds once a refused drag has answered', async () => {
    // The project holds 20% 30% at revision 5. A drag to 80% 90% goes out while an Undo is ahead of it.
    let project: FocusState = { point: { x: 20, y: 30 }, revision: 5 };
    const commits = new FocusCommits(() => project);
    const sent: Array<[string, number | undefined]> = [];
    let answerDrag!: (r: unknown) => void;
    const drag = commits.send(
      () => '80% 90%',
      (text, rev) => {
        sent.push([text, rev]);
        return new Promise((r) => (answerDrag = r));
      },
      5
    );
    // Down is typed before the drag has an answer.
    const down = commits.send(
      (base) => formatFocus({ ...base, y: 60 }),
      (text, rev) => {
        sent.push([text, rev]);
        return { revision: 7 };
      },
      'base'
    );
    await settle();
    expect(sent).toEqual([['80% 90%', 5]]);
    // The Undo lands, and the project refuses the drag planned before it.
    project = { point: { x: 20, y: 30 }, revision: 6 };
    answerDrag(null);
    expect(await drag).toEqual({ text: '80% 90%', made: undefined });
    // Down keeps the saved Across, not the refused drag's, and applies only where it was built.
    expect(await down).toEqual({ text: '20% 60%', made: 7 });
    expect(sent[1]).toEqual(['20% 60%', 6]);
  });

  it('builds on an accepted change before its snapshot arrives, and applies at the revision it made', async () => {
    const project: FocusState = { point: { x: 50, y: 50 }, revision: 3 };
    const commits = new FocusCommits(() => project);
    const sent: Array<[string, number | undefined]> = [];
    const apply = (made: number) => (text: string, rev?: number) => (sent.push([text, rev]), { revision: made });
    await commits.send((b) => formatFocus({ ...b, x: 20 }), apply(4), 'base');
    // The snapshot is still at 3: Down builds on the accepted Across, at the revision Across made.
    await commits.send((b) => formatFocus({ ...b, y: 75 }), apply(5), 'base');
    expect(sent).toEqual([
      ['20% 50%', 3],
      ['20% 75%', 4]
    ]);
    // An unrelated change landing first doesn't end it; the snapshot reaching it does.
    project.revision = 4;
    expect(commits.base()).toEqual({ point: { x: 20, y: 75 }, revision: 5 });
    Object.assign(project, { point: { x: 20, y: 75 }, revision: 5 });
    expect(commits.base()).toEqual(project);
    // A drag goes at its own revision, and Center as it is.
    await commits.send(() => '10% 10%', apply(6), 5);
    await commits.send(() => formatFocus({ x: 50, y: 50 }), apply(7));
    expect(sent.slice(2)).toEqual([
      ['10% 10%', 5],
      ['50% 50%', undefined]
    ]);
  });

  it('sends at once when nothing is on its way, so a typed edit keeps the context it was made in', () => {
    const commits = new FocusCommits(() => ({ point: { x: 50, y: 50 }, revision: 2 }));
    const sent: string[] = [];
    void commits.send(
      (b) => formatFocus({ ...b, x: 10 }),
      (text) => (sent.push(text), new Promise(() => undefined)),
      'base'
    );
    expect(sent).toEqual(['10% 50%']);
    // The next waits for that one's answer.
    void commits.send(
      () => '20% 20%',
      (text) => sent.push(text)
    );
    expect(sent).toEqual(['10% 50%']);
  });

  it('sends nothing still queued once the editor has moved on to another element or size', async () => {
    let here = true;
    const commits = new FocusCommits(() => (here ? { point: { x: 50, y: 50 }, revision: 1 } : null));
    const sent: string[] = [];
    let answer!: (r: unknown) => void;
    void commits.send(
      () => '10% 10%',
      (text) => (sent.push(text), new Promise((r) => (answer = r)))
    );
    const queued = commits.send(
      (b) => formatFocus({ ...b, y: 90 }),
      (text) => sent.push(text),
      'base'
    );
    here = false;
    answer({ revision: 2 });
    expect(await queued).toEqual({ text: '', made: undefined });
    expect(sent).toEqual(['10% 10%']);
  });

  it('joins held arrows into the one change waiting behind the save on its way (#4596)', async () => {
    const project: FocusState = { point: { x: 50, y: 50 }, revision: 1 };
    const commits = new FocusCommits(() => project);
    const sent: Array<[string, number | undefined]> = [];
    const answers: Array<(r: unknown) => void> = [];
    const apply = (text: string, rev?: number) => (sent.push([text, rev]), new Promise((r) => answers.push(r)));
    // Across is stepped from the keyboard: the first step goes, every step after it waits behind that save.
    const steps = [51, 52, 53, 54].map((x) => commits.send((b) => formatFocus({ ...b, x }), apply, 'base'));
    // Then Down, held while Across's first save is still on its way: it joins the same waiting change, which is sent by
    // the newest change's own save.
    const newest = (text: string, rev?: number) => apply(`${text} (down)`, rev);
    steps.push(commits.send((b) => formatFocus({ ...b, y: 70 }), newest, 'base'));
    await settle();
    expect(sent).toEqual([['51% 50%', 1]]);
    // Those after the first are one change: one promise, one save.
    expect(new Set(steps.slice(1)).size).toBe(1);
    answers[0]({ revision: 2 });
    await settle();
    // Built on the accepted first step, with both the last Across and Down, at the revision the first step made.
    expect(sent).toEqual([
      ['51% 50%', 1],
      ['54% 70% (down)', 2]
    ]);
    answers[1]({ revision: 3 });
    expect(await steps[0]).toEqual({ text: '51% 50%', made: 2 });
    expect(await steps[4]).toEqual({ text: '54% 70%', made: 3 });
    // A drag (made on its own revision) never joins typed steps waiting: it waits its own turn.
    void commits.send((b) => formatFocus({ ...b, x: 60 }), apply, 'base');
    void commits.send((b) => formatFocus({ ...b, x: 61 }), apply, 'base');
    void commits.send(() => '10% 10%', apply, 3);
    answers[2]({ revision: 4 });
    await settle();
    answers[3]({ revision: 5 });
    await settle();
    expect(sent.slice(2)).toEqual([
      ['60% 70%', 3],
      ['61% 70%', 4],
      ['10% 10%', 3]
    ]);
  });

  it('treats a failed send as refused, and carries on with the next', async () => {
    const project: FocusState = { point: { x: 50, y: 50 }, revision: 1 };
    const commits = new FocusCommits(() => project);
    expect(
      await commits.send(
        () => '1% 1%',
        () => Promise.reject(new Error('closed'))
      )
    ).toEqual({ text: '1% 1%', made: undefined });
    expect(commits.base()).toEqual(project);
    expect(
      await commits.send(
        () => '30% 30%',
        () => ({ revision: 2 })
      )
    ).toEqual({ text: '30% 30%', made: 2 });
    expect(commits.base()?.point).toEqual({ x: 30, y: 30 });
  });
});

describe('where Image focus is offered', () => {
  it('adds it after the aspect ratio of every image part that can be cropped, in managed designs a project already has', () => {
    // The split hero, and Content with image, Gallery and Team as Foundation designed them in the editor: a picture
    // beside the copy, and pictures repeated in a list, one per item.
    const s = managedStarter();
    for (const managed of [contentMedia(), managedSection('media.gallery'), team()]) s.components[managed.id] = managed;
    const def = (componentId: string) => {
      const d = Object.values(s.components).find((d) => d.componentId === componentId)!;
      expect(d.kind, componentId).toBe('managed');
      return d;
    };
    // The stored list is what the issue saw: no focus control.
    expect(def('hero.split').parts.media.styleControls).toEqual(['aspectRatio', 'radius', 'shadow']);
    expect(partStyleControls(def('hero.split'), 'media')).toEqual([
      'aspectRatio',
      'objectPosition',
      'parallax',
      'radius',
      ...RADIUS_CORNERS,
      'shadow',
      'clipPath'
    ]);
    expect(partStyleControls(def('content.media'), 'media')).toContain('objectPosition');
    // The repeated pictures are image parts inside a list, and offer focus as a single picture does.
    for (const [componentId, part] of [
      ['media.gallery', 'image'],
      ['team.grid', 'portrait']
    ]) {
      const d = def(componentId);
      const node = d.tree!.nodes[d.parts[part].nodeId];
      expect(node.kind, componentId).toBe('image');
      const repeated = Object.values(d.tree!.nodes).filter((n) => n.kind === 'repeat');
      const under = (id: string, seen = new Set<string>()): boolean =>
        !seen.has(id) &&
        (seen.add(id), ((d.tree!.nodes[id] as { children?: string[] }).children ?? []).some((c) => c === node.id || under(c, seen)));
      expect(
        repeated.some((r) => under(r.id)),
        `${componentId}: ${part} inside its list`
      ).toBe(true);
      expect(partStyleControls(d, part), componentId).toEqual([
        'aspectRatio',
        'objectPosition',
        'parallax',
        'radius',
        ...RADIUS_CORNERS,
        'clipPath'
      ]);
    }
  });

  // Issue #1777: release sections are code, with no tree to say a part is an image, and offered no focus at all.
  it('adds it after the aspect ratio of every image part the release lets authors crop', () => {
    const s = fresh();
    const def = (componentId: string) => Object.values(s.components).find((d) => d.componentId === componentId)!;
    expect(def('hero.split').kind).toBe('code');
    // The Split hero's picture takes its shape from its Image container (#4903), which hands it its fit and focus too.
    expect(partStyleControls(def('hero.split'), 'figure')).toEqual([
      'width',
      'maxWidth',
      'height',
      'aspectRatio',
      'objectFit',
      'objectPosition',
      'columnSpan'
    ]);
    expect(partStyleControls(def('hero.split'), 'media')).toEqual([
      'objectFit',
      'objectPosition',
      'parallax',
      'radius',
      ...RADIUS_CORNERS,
      'shadow'
    ]);
    expect(partStyleControls(def('content.media'), 'media')).toContain('objectPosition');
    expect(partStyleControls(def('media.gallery'), 'image')).toEqual([
      'aspectRatio',
      'objectFit',
      'objectPosition',
      'radius',
      ...RADIUS_CORNERS,
      'scale',
      'transform',
      'transformOrigin',
      'backfaceVisibility',
      'transition',
      'transitionDuration',
      'transitionEasing'
    ]);
    expect(partStyleControls(def('team.grid'), 'portrait')).toEqual([
      'aspectRatio',
      'objectFit',
      'objectPosition',
      'radius',
      ...RADIUS_CORNERS,
      'scale',
      'transform',
      'transformOrigin',
      'backfaceVisibility',
      'transition',
      'transitionDuration',
      'transitionEasing'
    ]);
    // The inspector offers what the part does.
    expect(placementStyleControls(def('hero.split'), 'figure', true)).toEqual([
      'width',
      'maxWidth',
      'height',
      'aspectRatio',
      'objectFit',
      'objectPosition',
      'columnSpan',
      'hidden'
    ]);
  });

  it('trusts only the release: every release part with an aspect ratio is a picture, or hands its fit and focus to one', () => {
    // The derivation above assumes the release crops nothing but pictures to an aspect ratio. Each such part must
    // pass its override class to an SoImage, which the release always covers with object-fit, so focus moves it; or be
    // the box around one (a hero's Image container, #4903), covering with object-fit itself, which the picture inside
    // takes by inheriting its fit and focus.
    for (const file of ['resources/packs/foundation/pack.json', 'resources/packs-dev/foundation-alt/pack.json']) {
      const pack = JSON.parse(readFileSync(file, 'utf8')) as {
        components: Array<{ id: string; source?: string; parts?: Record<string, { styleControls?: string[] }> }>;
      };
      let seen = 0;
      for (const c of pack.components) {
        for (const [part, p] of Object.entries(c.parts ?? {})) {
          if (!p.styleControls?.includes('aspectRatio')) continue;
          seen++;
          const at = `${file} ${c.id}: ${part}`;
          // A shop component's picture is the store's, not an SoImage: its own <img>, or that of the runtime helper
          // given the part's class, each covering its box.
          if (c.source?.includes('../runtime/shop.svelte.js')) {
            const helper = [...c.source.matchAll(/<(Shop[A-Z]\w*)\b[^>]*?\bimageClass=\{so_o\?\.(\w+)\}/g)].find((m) => m[2] === part)?.[1];
            const source = helper ? readFileSync(`src/generator/commerce/${helper}.svelte`, 'utf8') : c.source;
            const own = new RegExp(`<img class=\\{\\['([\\w-]+)', ${helper ? 'imageClass' : `so_o\\?\\.${part}`}\\]`).exec(source)?.[1];
            expect(own, at).toBeDefined();
            expect(new RegExp(`\\.${own} \\{[^}]*object-fit: cover;`).test(source), at).toBe(true);
            continue;
          }
          const cls = new RegExp(`<SoImage\\b[^>]*\\bclass=\\{\\['([\\w-]+)', so_o\\?\\.${part}\\b`, 's').exec(c.source ?? '')?.[1];
          const box = cls
            ? undefined
            : new RegExp(`<(div|figure)\\b[^>]*\\bclass=\\{\\['([\\w-]+)', so_o\\?\\.${part}\\]`).exec(c.source ?? '')?.[2];
          if (box) {
            expect(new RegExp(`\\n\\t\\.${box} \\{[^}]*object-fit: cover;`).test(c.source!), at).toBe(true);
            expect(c.source!.includes('object-fit: inherit;') && c.source!.includes('object-position: inherit;'), at).toBe(true);
            continue;
          }
          expect(cls, at).toBeDefined();
          // Covering its box, or taking the fit of the box around it (the Screenshot hero's, from its Screenshot part).
          const fit = new RegExp(`:global\\(\\.${cls}\\) \\{[^}]*object-fit: (cover|inherit);`).exec(c.source!)?.[1];
          expect(fit, at).toBeDefined();
          if (fit === 'inherit') expect(c.source!.includes('object-fit: cover;'), at).toBe(true);
        }
      }
      expect(seen, file).toBeGreaterThan(5);
    }
  });

  it('adds nothing to code a project wrote, where no tree says a part is a picture', () => {
    const s = fresh();
    const hero = Object.values(s.components).find((d) => d.componentId === 'hero.split')!;
    expect(partStyleControls({ ...hero, owner: 'project' }, 'figure')).toEqual([
      'width',
      'maxWidth',
      'height',
      'aspectRatio',
      'columnSpan'
    ]);
    // Parallax is listed by the manifest itself (#3504), so it stays wherever the manifest goes.
    expect(partStyleControls({ ...hero, owner: 'project' }, 'media')).toEqual(
      hero.parts.media.styleControls!.flatMap((p) => (p === 'radius' ? [p, ...RADIUS_CORNERS] : [p]))
    );
    expect(partStyleControls({ ...hero, owner: 'project' }, 'media')).toContain('parallax');
  });

  it('still offers a background image on a release photo section whose root also names an aspect ratio', () => {
    const hero = Object.values(fresh().components).find((d) => d.componentId === 'hero.split')!;
    const root = { ...hero.parts.root, styleControls: ['aspectRatio', 'background'] };
    const section = { ...hero, componentId: 'layout.section', parts: { ...hero.parts, root } };
    expect(partStyleControls(section, 'root')).toEqual(['aspectRatio', 'objectPosition', 'background', 'backgroundImage']);
  });

  it('keeps it on a copy Make unique takes of a release section, so its picture can still be framed', () => {
    const s = fresh();
    const hero = instanceOf(s, 'Home', 'hero.split');
    const made = applyOperations(s, [{ type: 'component.makeUnique', owner: ownerOf(s, 'Home'), nodeId: hero.id, name: 'Our hero' }]);
    const copy = Object.values(made.state.components).find((d) => d.provenance?.forkedFrom === hero.definitionId)!;
    expect(copy.owner).toBe('project');
    expect(copy.kind).toBe('code');
    expect(partStyleControls(copy, 'figure')).toEqual([
      'width',
      'maxWidth',
      'height',
      'aspectRatio',
      'objectFit',
      'objectPosition',
      'columnSpan'
    ]);
    // The other parts keep the lists the release gave them.
    expect(partStyleControls(copy, 'heading')).toEqual(s.components[hero.definitionId].parts.heading.styleControls);
    const placed = instanceOf(made.state, 'Home', copy.componentId);
    const out = applyOperations(made.state, [setStyle(made.state, 'Home', placed, 'media', 'base', 'objectPosition', '20% 30%')]);
    expect((out.state.pages[pageOf(out.state, 'Home').id].nodes[placed.id] as InstanceNode).overrides?.media?.base?.objectPosition).toBe(
      '20% 30%'
    );
  });

  it('leaves other parts as they are', () => {
    const s = fresh();
    const hero = Object.values(s.components).find((d) => d.componentId === 'hero.split')!;
    expect(partStyleControls(hero, 'heading')).toEqual(hero.parts.heading.styleControls);
    expect(partStyleControls(hero, 'missing')).toBeUndefined();
    // An image part with no aspect ratio to crop to is unchanged; one that already offers focus and fit is too.
    const media = { ...hero.parts.media, styleControls: ['radius'] };
    expect(partStyleControls({ ...hero, parts: { ...hero.parts, media } }, 'media')).toEqual(['radius', ...RADIUS_CORNERS]);
    const offered = { ...hero.parts.media, styleControls: ['objectPosition', 'aspectRatio', 'objectFit'] };
    expect(partStyleControls({ ...hero, parts: { ...hero.parts, media: offered } }, 'media')).toEqual([
      'objectPosition',
      'aspectRatio',
      'objectFit'
    ]);
    // One that offers focus but not fit (the Screenshot hero's) gains fit after its aspect ratio, and keeps focus where it was.
    const focusOnly = { ...hero.parts.media, styleControls: ['objectPosition', 'aspectRatio'] };
    expect(partStyleControls({ ...hero, parts: { ...hero.parts, media: focusOnly } }, 'media')).toEqual([
      'objectPosition',
      'aspectRatio',
      'objectFit'
    ]);
  });

  it('tells the AI about the control and the grammar', async () => {
    const s = fresh();
    const managed = Object.values(managedStarter().components).find((d) => d.componentId === 'hero.split')!;
    expect(componentDetail(managed).parts.media.styleControls).toContain('objectPosition');
    const host = { state: () => s, revision: () => 1 } as unknown as ToolHost;
    const read = await executeTool('read_project', '{}', host, 'c1');
    const listed = (read.content as unknown as { styleProperties: string[] }).styleProperties;
    const focus = listed.find((p) => p.startsWith('objectPosition'));
    expect(focus).toContain('"X% Y%"');
    // Transforms and transitions say their range and unit (#351).
    expect(listed).toEqual(
      expect.arrayContaining(['rotate (-360 to 360 deg)', 'scale (0 to 3)', 'transitionDuration (whole number 0 to 3000 ms)'])
    );
    expect(listed.find((p) => p.startsWith('translateY '))).toContain('500px, 32rem or em, or 100%');
    // A transition is taught as a list timed by itself (#4601), never the preset words a list at another size would retime.
    expect(listed.find((p) => p.startsWith('transition '))).toBe(
      'transition {"transitions":[{"property","duration","delay","easing"}]}, timed by itself'
    );
    expect(listed.find((p) => p.startsWith('opacity'))).toBe('opacity');
    // Frosted glass: a blur and its limit, and a color token at part strength (#353).
    expect(listed.find((p) => p.startsWith('backdropBlur '))).toBe(
      'backdropBlur [0|4px|12px|24px] or one length in px, rem or em up to 64px or 4rem, 0 for none: blurs what shows through a background at less than full strength, for frosted glass'
    );
    for (const id of ['background ', 'color '])
      expect(
        listed.find((p) => p.startsWith(id)),
        id
      ).toContain('{"token": "color.surface", "alpha": 0.7}');
    const inst = instanceOf(s, 'Home', 'hero.split');
    const tools = selectionTools(
      s,
      selectionTarget({ owner: ownerOf(s, 'Home'), instancePath: [inst.id], nodeId: 'media', partId: 'media' })
    );
    const style = tools?.find((t) => t.name === 'style_selected_element');
    expect(style?.description).toContain('"X% Y%"');
    expect(JSON.stringify(style?.parameters)).toContain('"objectPosition"');
  });

  it("lists the control among the image part's controls the AI reads for the release hero", () => {
    const hero = Object.values(fresh().components).find((d) => d.componentId === 'hero.split')!;
    expect(componentDetail(hero).parts.media.styleControls).toContain('objectPosition');
  });

  it('tells the AI about custom column sizes, card widths and row spans (#352)', async () => {
    const s = fresh();
    const host = { state: () => s, revision: () => 1 } as unknown as ToolHost;
    const listed = ((await executeTool('read_project', '{}', host, 'c1')).content as unknown as { styleProperties: string[] })
      .styleProperties;
    const template = listed.find((p) => p.startsWith('gridTemplate '))!;
    // The presets are still listed, then the grammar beyond them.
    expect(template).toContain('[site|1fr 1fr|1fr 2fr|');
    for (const part of ['up to 12 column sizes', '"16rem 1fr 14rem"', '"repeat(auto-fit, minmax(18rem, 1fr))"', 'auto-fill', 'scope phone'])
      expect(template).toContain(part);
    expect(listed.find((p) => p.startsWith('rowSpan '))).toBe(
      'rowSpan [1|2|3|4|5|6] (a grid child; above 1 for all sizes it applies from tablet up, set it at scope phone to span there)'
    );
    expect(listed.find((p) => p.startsWith('columnSpan '))).toContain('scope phone');
    // Packing and row heights (#666): what each takes.
    expect(listed.find((p) => p.startsWith('gridAutoFlow '))).toContain('[row|dense]');
    expect(listed.find((p) => p.startsWith('gridAutoRows '))).toContain('"minmax(12rem, auto)"');
    const inst = instanceOf(s, 'Home', 'hero.split');
    const tools = selectionTools(
      s,
      selectionTarget({ owner: ownerOf(s, 'Home'), instancePath: [inst.id], nodeId: 'media', partId: 'media' })
    );
    const style = tools?.find((t) => t.name === 'style_selected_element');
    for (const part of [
      'gridAutoFlow "dense"',
      'gridAutoRows takes row heights',
      'repeat(auto-fit, minmax(18rem, 1fr))',
      'rowSpan (1 to 6)',
      'apply from tablet up, so phones keep their own columns unless scope "phone" sets them'
    ])
      expect(style?.description).toContain(part);
    expect(JSON.stringify(style?.parameters)).toContain('"rowSpan"');
  });
});

// Issue #1967: the release's sections that show a photo per list item framed every photo together, or offered no
// picture part at all, so one portrait or room could not be framed on its own.
// Issue #2225: a release section's picture parts showed no picture to frame in the inspector, and the photography
// sections offered no way to show a whole picture instead of the crop their code gives it.
describe("the picture a release section's part shows", () => {
  // The section as a project has it once placed: a starter carries only the sections it uses.
  const defOf = (s: ProjectState, componentId: string) => {
    const has = (st: ProjectState) => Object.values(st.components).find((d) => d.componentId === componentId);
    return has(s) ?? has(applyOperations(s, [{ type: 'node.insert', owner: ownerOf(s, 'Home'), parentId: null, componentId }]).state)!;
  };

  it.each([
    ['hero.split', 'media', { $prop: 'image' }],
    ['hero.screenshot', 'media', { $prop: 'image' }],
    ['block.feature', 'image', { $prop: 'image' }],
    ['features.bento', 'cardImage', { $item: 'image' }],
    // An image field of a group, read optionally (`featured?.image`).
    ['features.bento', 'featuredImage', { $prop: 'featured', field: 'image' }],
    ['features.alternating', 'rowImage', { $item: 'image' }],
    // Shown through a thumbnail when the picture opens larger: still the item's own picture.
    ['media.gallery', 'image', { $item: 'image' }],
    ['media.carousel', 'image', { $item: 'image' }],
    ['team.grid', 'portrait', { $item: 'portrait' }]
  ])('reads %s %s as the property or item field its SoImage shows', (componentId, part, binding) => {
    const def = defOf(fresh(), componentId);
    expect(def.kind, componentId).toBe('code');
    expect(codePartImage(def, part)).toEqual(binding);
  });

  it("names no picture it can't tell from the part alone", () => {
    const s = fresh();
    // Repeated pictures with no item to tell them apart (no PartDef.list), rows of a feed, and parts that are no picture.
    expect(codePartImage(defOf(s, 'content.steps-media'), 'picture')).toBeNull();
    expect(codePartImage(defOf(s, 'blog.posts'), 'cardImage')).toBeNull();
    expect(codePartImage(defOf(s, 'hero.split'), 'heading')).toBeNull();
    expect(codePartImage(defOf(s, 'hero.split'), 'root')).toBeNull();
    expect(codePartImage(defOf(s, 'hero.split'), 'missing')).toBeNull();
    const hero = defOf(s, 'hero.split');
    const source = hero.source!;
    const tag = /<SoImage\b[^>]*so_o\?\.media[^>]*\/>/.exec(source)![0];
    // Two pictures placing the same part, or one whose picture is its own (src), could show either.
    expect(codePartImage({ ...hero, source: source.replace(tag, `${tag}${tag}`) }, 'media')).toBeNull();
    expect(codePartImage({ ...hero, source: source.replace(tag, tag.replace('<SoImage', '<SoImage src="/x.jpg"')) }, 'media')).toBeNull();
    // A part whose name only starts the hook's (so_o?.mediaFrame) is not that part.
    expect(codePartImage({ ...hero, source: source.replace(tag, tag.replace('so_o?.media', 'so_o?.mediaFrame')) }, 'media')).toBeNull();
    // Plain text naming the hook places no class; a picture that is the property only one way it goes could be another.
    expect(
      codePartImage({ ...hero, source: source.replace(tag, tag.replace(/class=\{[^}]*\}/, 'class="so_o?.media"')) }, 'media')
    ).toBeNull();
    expect(
      codePartImage(
        { ...hero, source: source.replace(tag, tag.replace(/(\{image\}|image=\{image\})/, 'image={so_eager ? image : other}')) },
        'media'
      )
    ).toBeNull();
    // A managed design reads its pictures from its tree instead.
    expect(codePartImage({ ...hero, kind: 'managed' }, 'media')).toBeNull();
  });

  it('names no item field when another loop gives its items the same name', () => {
    const gallery = defOf(fresh(), 'media.gallery');
    const source = gallery.source!;
    expect(codePartImage(gallery, 'image')).toEqual({ $item: 'image' });
    // `item` is also another list's row somewhere else in the markup: which list a picture of `item.image` shows can't be told.
    const shadowed = source.replace(/(<\/section>|<\/div>\s*$)/, '{#each other as item (item.id)}{item.id}{/each}$1');
    expect(shadowed).not.toBe(source);
    expect(codePartImage({ ...gallery, source: shadowed }, 'image')).toBeNull();
    const computed = source.replace(/(<\/section>|<\/div>\s*$)/, '{#each (other ?? []) as item (item.id)}{item.id}{/each}$1');
    expect(codePartImage({ ...gallery, source: computed }, 'image')).toBeNull();
  });

  it('offers Image fit beside the focus on the cropped photography parts', () => {
    const s = fresh();
    for (const [componentId, part] of [
      ['media.gallery', 'image'],
      ['media.carousel', 'image'],
      ['hero.split', 'media'],
      ['team.grid', 'portrait'],
      ['hero.screenshot', 'media']
    ]) {
      const offered = placementStyleControls(defOf(s, componentId), part, true)!;
      expect(offered, componentId).toContain('objectFit');
      expect(offered.indexOf('objectFit'), componentId).toBe(offered.indexOf('aspectRatio') + 1);
      expect(offered.indexOf('objectPosition'), componentId).toBe(offered.indexOf('objectFit') + 1);
    }
    expect(partStyleControls(defOf(s, 'content.media'), 'media')).toEqual([
      'aspectRatio',
      'objectFit',
      'objectPosition',
      'radius',
      ...RADIUS_CORNERS
    ]);
    // A picture with no aspect ratio to crop to gains neither, even one that offers a fit.
    const hero = defOf(s, 'hero.split');
    const fitOnly = { ...hero.parts.media, styleControls: ['objectFit', 'radius'] };
    expect(partStyleControls({ ...hero, parts: { ...hero.parts, media: fitOnly } }, 'media')).toEqual([
      'objectFit',
      'radius',
      ...RADIUS_CORNERS
    ]);
  });

  it('shows a whole gallery photo where the code crops it', () => {
    const s = fresh();
    const gallery = applyOperations(s, [
      { type: 'node.insert', owner: ownerOf(s, 'Home'), parentId: null, componentId: 'media.gallery' }
    ]).state;
    const placed = instanceOf(gallery, 'Home', 'media.gallery');
    const r = applyOperations(gallery, [setStyle(gallery, 'Home', placed, 'image', 'base', 'objectFit', 'contain')]);
    expect(instanceOf(r.state, 'Home', 'media.gallery').overrides?.image).toEqual({ base: { objectFit: 'contain' } });
    const cls = overrideClass(placed.id, 'image');
    // A class stronger than the code's own `object-fit: cover`, as the focus is.
    expect(ruleIn(generateSiteCss(r.state), null, `.${cls}.${cls}.${cls}`)).toContain('object-fit: contain');
  });
});

describe('a focal point on one photo of a list', () => {
  const REPEATED: Array<[componentId: string, part: string, list: string]> = [
    ['media.gallery', 'image', 'images'],
    ['media.carousel', 'image', 'slides'],
    ['team.grid', 'portrait', 'people'],
    ['features.bento', 'cardImage', 'items'],
    ['features.alternating', 'rowImage', 'items'],
    ['content.pages', 'cardImage', 'items']
  ];

  it.each(REPEATED)('frames one photo of %s without moving the others', (componentId, part, list) => {
    let s = fresh();
    const home = ownerOf(s, 'Home');
    // Two photos of the list's own, where the section starts empty: Page cards link to pages of the site.
    const page = { type: 'page', target: s.site.homePageId };
    const SEEDED: Record<string, Array<Record<string, unknown>>> = {
      'media.gallery': [{ caption: 'Lounge' }, { caption: 'Suite' }],
      'media.carousel': [{ caption: 'Lounge' }, { caption: 'Suite' }],
      'content.pages': [
        { pageLink: page, title: 'Lounge' },
        { pageLink: page, title: 'Suite' }
      ]
    };
    const seeded = SEEDED[componentId]?.map((item, i) => ({ id: `i_photo${i}`, image: { assetId: null, alt: '' }, ...item }));
    s = applyOperations(s, [
      { type: 'node.insert', owner: home, parentId: null, componentId, ...(seeded ? { props: { [list]: seeded } } : {}) }
    ]).state;
    // The section just inserted, the last on the page: the starter may already show one.
    const placedOf = (state: ProjectState) => {
      const p = pageOf(state, 'Home');
      return p.nodes[p.rootIds[p.rootIds.length - 1]] as InstanceNode;
    };
    const placed = placedOf(s);
    const def = s.components[placed.definitionId];
    expect(def.componentId).toBe(componentId);
    expect(def.kind, componentId).toBe('code');
    expect(def.parts[part]?.list, componentId).toBe(list);
    expect(partStyleControls(def, part), componentId).toContain('objectPosition');
    const listed = (Array.isArray(placed.props[list]) ? placed.props[list] : def.properties[list].default) as Array<{ id: string }>;
    expect(listed.length, componentId).toBeGreaterThan(1);
    const [one, other] = listed.map((i) => i.id);
    const out = applyOperations(s, [
      { ...setStyle(s, 'Home', placed, part, 'base', 'objectPosition', '80% 20%'), itemId: one } as EditOperation
    ]).state;
    const after = placedOf(out);
    expect(after.itemOverrides?.[part]?.list).toBe(list);
    expect(Object.keys(after.itemOverrides?.[part]?.items ?? {}), componentId).toHaveLength(1);
    expect(after.overrides?.[part]?.base?.objectPosition).toBeUndefined();
    // The theme's code hands the photo the class the page gives that one item, beside the class every photo shares.
    expect(def.source, componentId).toMatch(
      new RegExp(`<SoImage\\b[^>]*\\bclass=\\{\\['[\\w-]+', so_o\\?\\.${part}, so_oi\\?\\.\\[\\w+\\.id\\]\\?\\.${part}\\]\\}`, 's')
    );
    const css = generateSiteCss(out);
    const styled = Object.keys(after.itemOverrides![part]!.items)[0];
    // The item styled is the one asked for (a default's copy keeps the default's ID), and the page hands its class over.
    expect(styled).toBe(one);
    expect(generateProject(out).get('src/routes/+page.svelte')).toContain(
      `so_oi={${JSON.stringify({ [one]: { [part]: itemOverrideClass(placed.id, part, one) } })}}`
    );
    expect(css, componentId).toMatch(new RegExp(`\\.${itemOverrideClass(placed.id, part, styled)}[^{]*\\{[^}]*object-position: 80% 20%`));
    expect(css).not.toContain(itemOverrideClass(placed.id, part, other));
  });

  it('declares each list photo where the code repeats it, in both release designs', async () => {
    for (const file of ['resources/packs/foundation/pack.json', 'resources/packs-dev/foundation-alt/pack.json']) {
      const pack = JSON.parse(readFileSync(file, 'utf8')) as { components: ComponentDefinition[] };
      for (const [componentId, part, list] of REPEATED) {
        const c = pack.components.find((d) => d.componentId === componentId)!;
        expect(c.parts[part]?.list, `${file} ${componentId}`).toBe(list);
        expect((await codeContractNames(c.source!))?.lists[part], `${file} ${componentId}`).toBe(list);
      }
      expect(await packManifestProblems(pack.components), file).toEqual([]);
    }
  });
});

describe('the rules a crop is worked out from', () => {
  const placement = { phone: { objectPosition: '50% 10%' } };
  it('takes a stronger tier over a weaker one, whatever its screen size', () => {
    // A selected variant's all-sizes rule beats the design's phone rule: its selector is more specific.
    expect(
      cascadedStyle(
        [[undefined], [{ base: { aspectRatio: '16/9' } }], [{ phone: { aspectRatio: '1/1' }, base: { aspectRatio: '4/5' } }]],
        'phone',
        'aspectRatio'
      )
    ).toBe('16/9');
    // The placement's own all-sizes value beats a variant's phone value.
    expect(cascadedStyle([[{ base: { aspectRatio: '3/2' } }], [{ phone: { aspectRatio: '16/9' } }]], 'phone', 'aspectRatio')).toBe('3/2');
  });

  it('within a tier, takes the size over all sizes and a later layer over an earlier one', () => {
    expect(cascadedStyle([[placement], [{ base: { objectPosition: 'top' } }]], 'phone', 'objectPosition')).toBe('50% 10%');
    expect(cascadedStyle([[placement], [{ base: { objectPosition: 'top' } }]], 'tablet', 'objectPosition')).toBe('top');
    expect(cascadedStyle([[{ base: { aspectRatio: '1/1' } }, { base: { aspectRatio: '3/2' } }]], 'desktop', 'aspectRatio')).toBe('3/2');
    expect(cascadedStyle([[{ phone: { aspectRatio: '1/1' } }, { base: { aspectRatio: '3/2' } }]], 'phone', 'aspectRatio')).toBe('1/1');
    // Two layers with rules for the size: the later one wins, as two selected variant axes do.
    expect(cascadedStyle([[{ phone: { aspectRatio: '1/1' } }, { phone: { aspectRatio: '3/2' } }]], 'phone', 'aspectRatio')).toBe('3/2');
    // One layer with both: the size's rule wins.
    expect(cascadedStyle([[{ base: { aspectRatio: '1/1' }, phone: { aspectRatio: '3/2' } }]], 'phone', 'aspectRatio')).toBe('3/2');
    expect(cascadedStyle([[{ base: { aspectRatio: '1/1' }, phone: { aspectRatio: '3/2' } }]], 'desktop', 'aspectRatio')).toBe('1/1');
    expect(cascadedStyle([[undefined]], 'phone', 'aspectRatio')).toBeUndefined();
  });

  it('skips a value the export would drop', () => {
    const tiers = [[{ phone: { objectPosition: '50% 10%; color: red' } }], [{ base: { objectPosition: 'bottom' } }]];
    expect(cascadedStyle(tiers, 'phone', 'objectPosition', (v) => parseFocus(v) !== null)).toBe('bottom');
    const base = [[{ base: { objectPosition: 'constructor' } }], [{ base: { objectPosition: 'top' } }]];
    expect(cascadedStyle(base, 'desktop', 'objectPosition', (v) => parseFocus(v) !== null)).toBe('top');
    expect(cascadedStyle(base, 'desktop', 'objectPosition')).toBe('constructor');
  });
});

describe('a focal point on one placement', () => {
  it('exports a portrait-to-landscape crop for phones on that hero only', () => {
    // A second split hero on About: another placement of the same component.
    const start = fresh();
    const s = applyOperations(start, [
      { type: 'node.insert', owner: ownerOf(start, 'About'), parentId: null, componentId: 'hero.split' }
    ]).state;
    const hero = instanceOf(s, 'Home', 'hero.split');
    const otherHero = instanceOf(s, 'About', 'hero.split');
    const team = instanceOf(s, 'About', 'team.grid');
    expect(otherHero.definitionId).toBe(hero.definitionId);
    const r = applyOperations(s, [
      setStyle(s, 'Home', hero, 'media', 'phone', 'aspectRatio', '16/9'),
      setStyle(s, 'Home', hero, 'media', 'phone', 'objectPosition', '50% 20%')
    ]);
    expect(instanceOf(r.state, 'Home', 'hero.split').overrides?.media).toEqual({
      phone: { aspectRatio: '16/9', objectPosition: '50% 20%' }
    });
    const css = generateSiteCss(r.state);
    const cls = overrideClass(hero.id, 'media');
    // Foundation's hero is code: a placement's rule for its part is written a class stronger, to beat the code's own CSS.
    const phone = ruleIn(css, MEDIA_QUERIES.phone, `.${cls}.${cls}.${cls}`);
    expect(phone).toContain('object-position: 50% 20%');
    expect(phone).toContain('aspect-ratio: 16/9');
    // Not at the other sizes, not on the other hero or the team portraits, and not in the shared design.
    for (const media of [null, MEDIA_QUERIES.tablet, MEDIA_QUERIES.desktop]) expect(blockOf(css, media)).not.toContain('object-position');
    expect(css.match(/object-position/g)).toHaveLength(1);
    expect(css).not.toContain(overrideClass(otherHero.id, 'media'));
    expect(instanceOf(r.state, 'About', 'hero.split').overrides).toEqual(otherHero.overrides);
    expect(instanceOf(r.state, 'About', 'team.grid').overrides).toEqual(team.overrides);
    expect(generateComponentsCss(r.state)).toBe(generateComponentsCss(s));
  });

  it('exports a landscape-to-square crop for tablets', () => {
    const s = fresh();
    const media = instanceOf(s, 'Home', 'content.media');
    const r = applyOperations(s, [
      setStyle(s, 'Home', media, 'media', 'tablet', 'aspectRatio', '1/1'),
      setStyle(s, 'Home', media, 'media', 'tablet', 'objectPosition', '20% 50%')
    ]);
    const cls = overrideClass(media.id, 'media');
    const css = generateSiteCss(r.state);
    const tablet = ruleIn(css, MEDIA_QUERIES.tablet, `.${cls}.${cls}.${cls}`);
    expect(tablet).toContain('aspect-ratio: 1/1');
    expect(tablet).toContain('object-position: 20% 50%');
    for (const media of [null, MEDIA_QUERIES.phone, MEDIA_QUERIES.desktop]) expect(blockOf(css, media)).not.toContain('object-position');
    // The About page's own media section is another placement of the same component.
    const about = instanceOf(r.state, 'About', 'content.media');
    expect(about.overrides?.media).toBeUndefined();
  });

  it('refuses a focal point outside the picture', () => {
    const s = fresh();
    const hero = instanceOf(s, 'Home', 'hero.split');
    expect(() => applyOperations(s, [setStyle(s, 'Home', hero, 'media', 'phone', 'objectPosition', '120% 20%')])).toThrow(/Image focus/);
  });
});

describe('undoing a focal point', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('takes back one drag at a time and rewrites the exported stylesheet', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-focus-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, fresh());
    const hero = instanceOf(session.state, 'Home', 'hero.split');
    // The placement's rules are in its page's own stylesheet on the website (#5314).
    const siteCss = () => readFileSync(join(dir, routeCssFile({ kind: 'page', id: session.state.site.homePageId })), 'utf8');
    const media = () => instanceOf(session.state, 'Home', 'hero.split').overrides?.media;
    await session.apply(
      { operations: [setStyle(session.state, 'Home', hero, 'media', 'phone', 'aspectRatio', '16/9')] },
      { label: 'Style Image' }
    );
    // Two drags in quick succession, each committed on release with no history key (as the inspector sends them).
    for (const y of [30, 20]) {
      const r = await session.apply(
        {
          operations: [setStyle(session.state, 'Home', hero, 'media', 'phone', 'objectPosition', `50% ${y}%`)],
          expectedRevision: session.revision
        },
        { label: 'Style Image' }
      );
      expect(r.ok).toBe(true);
    }
    expect(siteCss()).toContain('object-position: 50% 20%');
    await session.undo();
    expect(media()).toEqual({ phone: { aspectRatio: '16/9', objectPosition: '50% 30%' } });
    expect(siteCss()).toContain('object-position: 50% 30%');
    await session.undo();
    expect(media()).toEqual({ phone: { aspectRatio: '16/9' } });
    expect(siteCss()).not.toContain('object-position');
    expect(siteCss()).toContain('aspect-ratio: 16/9');
    // A drag started before an Undo is refused when it lands: it was planned against a project that moved on.
    const stale = await session.apply(
      {
        operations: [setStyle(session.state, 'Home', hero, 'media', 'phone', 'objectPosition', '50% 90%')],
        expectedRevision: session.revision - 1
      },
      { label: 'Style Image' }
    );
    expect(stale.ok).toBe(false);
    expect(media()).toEqual({ phone: { aspectRatio: '16/9' } });
    await session.redo();
    expect(siteCss()).toContain('object-position: 50% 30%');
    await session.close();
  });
});
