/**
 * The Carousel section (issue #381): a list of slides that scrolls sideways with CSS alone, and the runtime helper that
 * adds Previous and Next buttons and the count of the slides showing, in the page's language. Found in Insert and by
 * the AI, placed and edited through the ordinary operations, written into the site with its helper, and refused where
 * it cannot work.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ComponentDefinition, ElementNode, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { CATEGORY_LABELS, catalogueComponent, catalogueEntries, getTheme, searchCatalogue } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { introducedDiagnostics } from '@pipeline/validate';
import { validateOperation, type EditOperation } from '@shared/ops';
import { nodeFields } from '../../src/agent/selection';
import { validateState } from '@pipeline/validate';
import { RUNTIME_DIR, generateProject, generateVisitorTextJs } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { CAROUSEL_JS, CAROUSEL_SVELTE } from '@generator/carousel';
import { isCarouselTrack } from '@engine/card-links';
import { builtInVisitorText, type VisitorText } from '@shared/visitor-text';
import { pickImagesField } from '../../src/renderer/src/lib/gallery-picks';
import { projectDesign } from './fixtures/packs';
import { CAROUSEL } from './fixtures/carousel-designs';

interface Measured {
  rtl: boolean;
  at: number;
  size: number;
  max: number;
  /** Where the list shows as its slides are measured; view() takes at and size when it is left out. */
  shows?: { start: number; size: number };
  slides: { start: number; size: number }[];
}
interface Shown {
  total: number;
  first: number;
  last: number;
  scrolls: boolean;
  back: boolean;
  forward: boolean;
}
type Fill = (text: string, values: Record<string, unknown>) => string;
interface Geometry {
  measure: (list: unknown) => Measured;
  view: (m: Measured) => Shown;
  status: (v: Shown, text: VisitorText, fill: Fill) => string;
  step: (m: Measured, dir: number) => number | null;
  place: (list: unknown, el: unknown) => { start: number; size: number };
  reveal: (m: Measured, slide: { start: number; size: number }, target: { start: number; size: number }) => number | null;
}

/** A list `size` wide scrolled to `at`, of `n` slides `width` wide with `gap` between them. */
function laidOut(n: number, width: number, gap: number, size: number, at = 0): Measured {
  const slides = Array.from({ length: n }, (_, i) => ({ start: i * (width + gap), size: width }));
  const total = n ? n * width + (n - 1) * gap : 0;
  return { rtl: false, at, size, max: Math.max(0, total - size), slides };
}

describe('where a carousel is', () => {
  let dir: string;
  let g: Geometry;
  let fill: Fill;
  /** What the count says, in a language's built-in wording, filled in by the site's own visitor-text.js. */
  const say = (v: Shown, language = 'en') => g.status(v, builtInVisitorText(language), fill);
  beforeAll(async () => {
    // Under the project, where the site's wording finds the svelte it imports.
    mkdirSync(resolve('.tmp'), { recursive: true });
    dir = mkdtempSync(join(resolve('.tmp'), 'so-carousel-'));
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'carousel.js'), CAROUSEL_JS);
    writeFileSync(join(dir, 'visitor-text.js'), generateVisitorTextJs(createStarterState('business', 'Test Studio', false)));
    g = await import(pathToFileURL(join(dir, 'carousel.js')).href);
    ({ fill } = await import(pathToFileURL(join(dir, 'visitor-text.js')).href));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(() => vi.unstubAllGlobals());

  it('steps a slide at a time through five slides three at a time, and stops where the last one shows', () => {
    // 1200px showing three 384px slides with 24px between them: the list stops at 0, 408 and 816.
    const at = (x: number) => laidOut(5, 384, 24, 1200, x);
    expect(g.view(at(0))).toEqual({ total: 5, first: 0, last: 2, scrolls: true, back: false, forward: true });
    expect(say(g.view(at(0)))).toBe('Slides 1–3 of 5');
    expect(g.step(at(0), 1)).toBe(408);
    expect(say(g.view(at(408)))).toBe('Slides 2–4 of 5');
    expect(g.step(at(408), 1)).toBe(816);
    const end = g.view(at(816));
    expect(end).toMatchObject({ first: 2, last: 4, back: true, forward: false });
    expect(say(end)).toBe('Slides 3–5 of 5');
    // Next does nothing at the end, though slides 4 and 5 start further on: no step leaves the count where it was.
    expect(g.step(at(816), 1)).toBeNull();
    expect(g.step(at(816), -1)).toBe(408);
    expect(g.step(at(408), -1)).toBe(0);
    expect(g.step(at(0), -1)).toBeNull();
  });

  it('counts one slide on a phone that shows the edge of the next', () => {
    // 342px showing 85% slides (290.7px) with 24px between them.
    const at = (x: number) => laidOut(4, 290.7, 24, 342, x);
    expect(say(g.view(at(0)))).toBe('Slide 1 of 4');
    expect(g.step(at(0), 1)).toBeCloseTo(314.7);
    expect(say(g.view(at(314.7)))).toBe('Slide 2 of 4');
    expect(g.step(at(314.7), -1)).toBe(0);
    const last = at(at(0).max);
    expect(say(g.view(last))).toBe('Slide 4 of 4');
    expect(g.view(last).forward).toBe(false);
  });

  it('takes a pixel either way as rounding, not a slide', () => {
    const m = laidOut(5, 384, 24, 1200, 0.6);
    expect(g.view(m)).toMatchObject({ first: 0, last: 2, back: false, forward: true });
    expect(g.step(m, -1)).toBeNull();
    // Just short of a stop, the next step goes on to the one after it rather than nowhere.
    expect(g.step(laidOut(5, 384, 24, 1200, 407.5), 1)).toBe(816);
    expect(g.view(laidOut(5, 384, 24, 1200, 815.4))).toMatchObject({ forward: false, last: 4 });
    expect(g.view(laidOut(5, 384, 24, 1200, 0.95))).toMatchObject({ first: 0, last: 2 });
    // A slide cut off by a pixel and a half no longer shows whole.
    expect(g.view(laidOut(5, 384, 24, 1200, 1.5))).toMatchObject({ first: 1, last: 2 });
  });

  it('stops at each slide’s own start when the slides differ in width', () => {
    // 600px showing slides 300, 500, 200, 400 and 300 wide with 20px between them: they start at 0, 320, 840, 1060, 1480.
    const widths = [300, 500, 200, 400, 300];
    const slides = widths.map((size, i) => ({ start: widths.slice(0, i).reduce((a, w) => a + w + 20, 0), size }));
    const m = (at: number) => ({ rtl: false, at, size: 600, max: 1780 - 600, slides });
    expect(g.step(m(0), 1)).toBe(320);
    expect(g.step(m(320), 1)).toBe(840);
    expect(g.step(m(840), -1)).toBe(320);
    expect(say(g.view(m(320)))).toBe('Slide 2 of 5');
    // The fourth shows 380 of its 400px: only the third shows whole.
    expect(say(g.view(m(840)))).toBe('Slide 3 of 5');
  });

  it('leaves out a slide that only peeks in at the end of the row (#5490)', () => {
    // 1280px showing pictures at their own widths with 24px between them, as Broadsheet's carousel does: a landscape one
    // 996px wide, then a portrait one 450px wide that shows 260px, then a landscape one 900px wide.
    const widths = [996, 450, 900, 700, 450, 996, 600, 800];
    const slides = widths.map((size, i) => ({ start: widths.slice(0, i).reduce((a, w) => a + w + 24, 0), size }));
    const total = slides[slides.length - 1].start + slides[slides.length - 1].size;
    const m = (at: number) => ({ rtl: false, at, size: 1280, max: total - 1280, slides });
    expect(say(g.view(m(0)))).toBe('Slide 1 of 8');
    // After Next the third shows 806 of its 900px.
    expect(g.step(m(0), 1)).toBe(1020);
    expect(say(g.view(m(1020)))).toBe('Slide 2 of 8');
    // Slides that all show whole still count together.
    expect(say(g.view(m(1494)))).toBe('Slide 3 of 8');
    expect(say(g.view(m(2418)))).toBe('Slides 4–5 of 8');
  });

  it('jumps to the start and the end', () => {
    expect(g.step(laidOut(5, 384, 24, 1200, 0), -Infinity)).toBeNull();
    expect(g.step(laidOut(5, 384, 24, 1200, 408), -Infinity)).toBe(0);
    expect(g.step(laidOut(5, 384, 24, 1200, 408), Infinity)).toBe(816);
    expect(g.step(laidOut(5, 384, 24, 1200, 816), Infinity)).toBeNull();
  });

  it('brings a slide that keyboard focus reaches wholly into view, at its own stop, on a phone that shows the edge of the next (#1918)', () => {
    // 342px showing 85% slides (290.7px) with 24px between them: the second peeks in 27.3px.
    const at = (x: number) => laidOut(3, 290.7, 24, 342, x);
    const [one, two, three] = at(0).slides;
    expect(g.reveal(at(0), one, one)).toBeNull();
    expect(g.reveal(at(0), two, two)).toBeCloseTo(314.7);
    expect(g.reveal(at(314.7), two, two)).toBeNull();
    // The last one goes as far as the list scrolls, and back the first one goes to the start.
    expect(g.reveal(at(314.7), three, three)).toBeCloseTo(at(0).max);
    expect(g.reveal(at(314.7), one, one)).toBe(0);
    // Clipped by a pixel at either edge is rounding; more is not.
    expect(g.reveal(at(315.6), two, two)).toBeNull();
    expect(g.reveal(at(262.5), two, two)).toBeNull();
    expect(g.reveal(at(316), two, two)).toBeCloseTo(314.7);
    expect(g.reveal(at(262), two, two)).toBeCloseTo(314.7);
  });

  it('leaves slides that already show alone, three at a time beside the edge of a fourth', () => {
    const at = (x: number) => laidOut(5, 384, 24, 1300, x);
    const [, two, three, four] = at(0).slides;
    // The fourth peeks in 76px.
    expect(at(0).size - four.start).toBe(76);
    expect(g.reveal(at(0), two, two)).toBeNull();
    expect(g.reveal(at(0), three, three)).toBeNull();
    // The fourth's own stop is past where the list ends: the list goes to its end, where the fourth shows whole.
    expect(g.reveal(at(0), four, four)).toBe(at(0).max);
    expect(g.reveal(at(at(0).max), four, four)).toBeNull();
  });

  it('shows the control that has focus inside a slide wider than the list, rather than the slide’s start', () => {
    const m = {
      rtl: false,
      at: 0,
      size: 400,
      max: 1600,
      slides: [
        { start: 0, size: 1000 },
        { start: 1000, size: 1000 }
      ]
    };
    // A link near the far end of the first slide: its slide’s start would leave it out of view, and its own start is
    // past where the slide stops, which would snap on to the next slide. The list shows the slide's end.
    expect(g.reveal(m, m.slides[0], { start: 900, size: 80 })).toBe(600);
    // One in the middle shows from its own start.
    expect(g.reveal(m, m.slides[0], { start: 500, size: 80 })).toBe(500);
    // One near the start of the second slide shows at the slide’s own stop.
    expect(g.reveal(m, m.slides[1], { start: 1020, size: 80 })).toBe(1000);
    // A link wider than the list starts at its own start.
    expect(g.reveal({ ...m, at: 300 }, m.slides[1], { start: 1020, size: 800 })).toBe(1020);
  });

  it('says nothing, and goes nowhere, with no slides or when every slide fits', () => {
    expect(g.view(laidOut(0, 384, 24, 1200))).toEqual({ total: 0, first: 0, last: 0, scrolls: false, back: false, forward: false });
    expect(say(g.view(laidOut(0, 384, 24, 1200)))).toBe('');
    const fits = laidOut(2, 384, 24, 1200);
    expect(g.view(fits)).toMatchObject({ total: 2, first: 0, last: 1, scrolls: false, back: false, forward: false });
    expect(g.step(fits, 1)).toBeNull();
    expect(g.step(fits, -1)).toBeNull();
    const one = laidOut(1, 1200, 24, 1200);
    expect(say(g.view(one))).toBe('Slide 1 of 1');
  });

  it('says the count in the page’s language', () => {
    const several = g.view(laidOut(5, 384, 24, 1200, 408));
    expect(say(several, 'ar')).toBe('الشرائح 2–4 من 5');
    expect(say(several, 'he')).toBe('שקופיות 2–4 מתוך 5');
    expect(say(g.view(laidOut(4, 290.7, 24, 342)), 'ar')).toBe('الشريحة 1 من 4');
  });

  it('counts the slide that shows most when none shows whole, as one wider than the list', () => {
    const wide = (at: number) => ({
      rtl: false,
      at,
      size: 400,
      max: 1600,
      slides: [
        { start: 0, size: 1000 },
        { start: 1000, size: 1000 }
      ]
    });
    expect(g.view(wide(300))).toMatchObject({ first: 0, last: 0 });
    // 50px of the first and 350px of the second: neither fills the list, the second shows most.
    expect(g.view(wide(950))).toMatchObject({ first: 1, last: 1 });
  });

  /** A list measured on the page: its box and scroll, and its slides' boxes, as the browser reports them. */
  const fakeList = (direction: 'ltr' | 'rtl', scrollLeft: number) => {
    vi.stubGlobal('getComputedStyle', () => ({ direction }));
    // 600px wide at x 100, with a 2px border; three 200px slides with 20px between them, the last one 0 wide (hidden).
    const left = 102;
    const right = left + 600;
    const pos = (i: number) => i * 220;
    const box = (i: number, w = 200) =>
      direction === 'ltr'
        ? { left: left + pos(i) - scrollLeft, right: left + pos(i) - scrollLeft + w, width: w }
        : { left: right - pos(i) - scrollLeft - w, right: right - pos(i) - scrollLeft, width: w };
    return {
      clientLeft: 2,
      clientWidth: 600,
      scrollWidth: 640,
      scrollLeft,
      offsetWidth: 604,
      getBoundingClientRect: () => ({ left: 100, right: 704, width: 604 }),
      children: [
        { getBoundingClientRect: () => box(0) },
        { getBoundingClientRect: () => box(1) },
        { getBoundingClientRect: () => box(2) },
        { getBoundingClientRect: () => box(3, 0) }
      ]
    };
  };

  it('places an element inside a slide as it measures the slides, left to right or right to left', () => {
    for (const [direction, scrollLeft] of [
      ['ltr', 23],
      ['rtl', -23]
    ] as const) {
      const list = fakeList(direction, scrollLeft);
      expect(g.place(list, list.children[1]), direction).toEqual(g.measure(list).slides[1]);
      // A link 50px wide 30px into the second slide, from the side the list starts on.
      const slide = list.children[1].getBoundingClientRect();
      const link = {
        getBoundingClientRect: () =>
          direction === 'ltr'
            ? { left: slide.left + 30, right: slide.left + 80, width: 50 }
            : { left: slide.right - 80, right: slide.right - 30, width: 50 }
      };
      expect(g.place(list, link), direction).toEqual({ start: 250, size: 50 });
    }
  });

  it('measures a list drawn at half its size as it is laid out', () => {
    vi.stubGlobal('getComputedStyle', () => ({ direction: 'ltr' }));
    // Laid out 600px wide with three 200px slides 20px apart, scrolled 100px, and drawn at half that size at x 50.
    const half = (x: number, w: number) => ({ getBoundingClientRect: () => ({ left: x, right: x + w, width: w }) });
    const list = {
      clientLeft: 0,
      clientWidth: 600,
      scrollWidth: 640,
      scrollLeft: 100,
      offsetWidth: 600,
      getBoundingClientRect: () => ({ left: 50, right: 350, width: 300 }),
      children: [half(0, 100), half(110, 100), half(220, 100)]
    };
    expect(g.measure(list)).toEqual({
      rtl: false,
      at: 100,
      size: 600,
      max: 40,
      shows: { start: 100, size: 600 },
      slides: [
        { start: 0, size: 200 },
        { start: 220, size: 200 },
        { start: 440, size: 200 }
      ]
    });
  });

  it('counts the slides that show whole in a list drawn a little larger or smaller than it is laid out (#5490)', () => {
    // Laid out 1000px wide at x 0 with 330px slides, drawn at a scale too close to 1 to be taken as one (an ancestor's,
    // part way through an animation): the slides are measured as drawn, and so is where the list shows.
    const drawnList = (direction: 'ltr' | 'rtl', k: number, starts: number[]) => {
      vi.stubGlobal('getComputedStyle', () => ({ direction }));
      const slide = (start: number) => {
        const [from, w] = [start * k, 330 * k];
        const r = direction === 'ltr' ? { left: from, right: from + w } : { left: 1000 * k - from - w, right: 1000 * k - from };
        return { getBoundingClientRect: () => ({ ...r, width: w }) };
      };
      return {
        clientLeft: 0,
        clientWidth: 1000,
        scrollWidth: Math.max(1000, starts[starts.length - 1] + 330),
        scrollLeft: 0,
        offsetWidth: 1000,
        getBoundingClientRect: () => ({ left: 0, right: 1000 * k, width: 1000 * k }),
        children: starts.map(slide)
      };
    };
    for (const direction of ['ltr', 'rtl'] as const) {
      // Half a percent larger, three slides 5px apart fill the list: the last one's end (or, right to left, the first
      // one's start) is drawn 5px past where the list is laid out to end, yet all three show whole.
      expect(say(g.view(g.measure(drawnList(direction, 1.005, [0, 335, 670])))), direction).toBe('Slides 1–3 of 3');
      // Half a percent smaller, a third slide laid out 3px past the list's end is drawn inside where the list is laid
      // out to end, yet past where it is drawn to: it peeks in.
      expect(say(g.view(g.measure(drawnList(direction, 0.995, [0, 335, 673])))), direction).toBe('Slides 1–2 of 3');
    }
  });

  it('measures from the side a list starts on, left to right or right to left', () => {
    for (const [direction, scrollLeft] of [
      ['ltr', 23],
      ['rtl', -23]
    ] as const) {
      const m = g.measure(fakeList(direction, scrollLeft));
      expect(m.rtl, direction).toBe(direction === 'rtl');
      expect(m.at, direction).toBe(23);
      expect(m.max, direction).toBe(40);
      expect(m.size, direction).toBe(600);
      expect(m.shows, direction).toEqual({ start: 23, size: 600 });
      // A slide with no width is not counted.
      expect(m.slides, direction).toEqual([
        { start: 0, size: 200 },
        { start: 220, size: 200 },
        { start: 440, size: 200 }
      ]);
    }
  });
});

describe('the carousel helper', () => {
  it('compiles for the browser and the server without warnings', () => {
    for (const generate of ['client', 'server'] as const) {
      const out = compile(CAROUSEL_SVELTE, { filename: 'Carousel.svelte', generate, runes: true });
      expect(out.warnings.map((w) => w.code)).toEqual([]);
    }
  });

  it('carries no editor code, and imports only its own geometry and the site’s wording', () => {
    for (const source of [CAROUSEL_SVELTE, CAROUSEL_JS]) expect(source).not.toMatch(/data-so-|__siteorigin|siteorigin/i);
    expect([...CAROUSEL_SVELTE.matchAll(/import .* from '([^']+)'/g)].map((m) => m[1])).toEqual([
      'svelte',
      './carousel.js',
      './visitor-text.js'
    ]);
    expect(CAROUSEL_JS).not.toMatch(/^import /m);
  });

  it('says its buttons, its count and an unnamed list’s name in the page’s language', () => {
    expect(CAROUSEL_SVELTE).toContain('const text = visitorText();');
    expect(CAROUSEL_SVELTE).toContain('aria-label={label || text().carouselLabel}');
    expect(CAROUSEL_SVELTE).toContain('<span class="so-visually-hidden">{text().carouselPrevious}</span>');
    expect(CAROUSEL_SVELTE).toContain('<span class="so-visually-hidden">{text().carouselNext}</span>');
    expect(CAROUSEL_SVELTE).toContain('said = status(shown, text(), fill);');
    // No wording of its own.
    expect(CAROUSEL_SVELTE).not.toMatch(/>\s*(Previous|Next)\s*<|'Slides'/);
  });

  it('steps at once for a visitor who asks for reduced motion, asking at each step', () => {
    expect(CAROUSEL_SVELTE).toMatch(
      /function go\(dir\) \{[\s\S]*matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches[\s\S]*behavior: reduce \? 'instant' : 'smooth'/
    );
  });

  it('shows its buttons only once its script runs, and disables neither so focus stays on them at the ends', () => {
    expect(CAROUSEL_SVELTE).toMatch(/\{#if ready && shown\.scrolls && shown\.total\}/);
    expect(CAROUSEL_SVELTE).not.toMatch(/\sdisabled=/);
    expect(CAROUSEL_SVELTE).toMatch(/aria-disabled=\{!shown\.back\}/);
    expect(CAROUSEL_SVELTE).toMatch(/aria-disabled=\{!shown\.forward\}/);
  });

  it('prints every slide in a stack, without its buttons, unless the design hides the list', () => {
    const print = CAROUSEL_SVELTE.slice(CAROUSEL_SVELTE.indexOf('@media print'));
    // The row wraps, one slide to a line, without changing its display, which a design that hides the list sets.
    expect(print).toMatch(
      /:global\(:where\(\.so-carousel__list\)\) \{[^}]*flex-wrap: wrap !important;[^}]*overflow: visible !important;[^}]*scroll-snap-type: none;/
    );
    expect(print).not.toMatch(/:global\(:where\(\.so-carousel__list\)\) \{[^}]*display:/);
    expect(print).toMatch(/:global\(:where\(\.so-carousel__list\) > \*\) \{\s*width: 100% !important;/);
    expect(print).toMatch(/\.so-carousel__controls \{\s*display: none !important;/);
  });

  it('gives way to whatever the design sets on its list and slides', () => {
    const css = compile(CAROUSEL_SVELTE, { filename: 'Carousel.svelte', generate: 'client', runes: true }).css!.code;
    // Weightless rules: a single class of the design's (hiding the list, its overflow, a slide's width) wins.
    expect(css).toMatch(/:where\(\.so-carousel__list\) \{[^}]*display: flex;[^}]*overflow-x: auto;[^}]*scroll-snap-type: x mandatory;/);
    expect(css).toMatch(/:where\(\.so-carousel__list\) > \* \{[^}]*flex: none;[^}]*scroll-snap-align: start;/);
    expect(css).not.toMatch(/\.so-carousel__list\.svelte-[a-z0-9]+ \{/);
  });
});

describe('the Carousel section', () => {
  const fresh = () => createStarterState('business', 'Kloof', false);
  const contact = (s: ProjectState) => Object.values(s.pages).find((p) => p.route === '/contact/')!;
  const SLIDES = [
    { id: 's1', image: { assetId: null, alt: '' }, caption: 'Measuring the room', link: { type: 'none', target: '' } },
    {
      id: 's2',
      image: { assetId: null, alt: '' },
      caption: 'Choosing the finishes',
      link: { type: 'url', target: 'https://example.com/finishes' }
    },
    { id: 's3', image: { assetId: null, alt: '' }, caption: '', link: { type: 'none', target: '' } }
  ];

  function placed(props: Record<string, unknown> = {}) {
    const s0 = fresh();
    const page = contact(s0);
    const owner = { kind: 'page' as const, id: page.id };
    const r = applyOperations(s0, [
      { type: 'node.insert', owner, componentId: 'media.carousel', index: 1, ...(Object.keys(props).length ? { props } : {}) }
    ]);
    const nodeId = r.results[0].nodeId as string;
    return { s: r.state, owner, nodeId, node: r.state.pages[page.id].nodes[nodeId] as InstanceNode };
  }

  it('is found in Insert by the words authors search for, under Media, in both themes', () => {
    const entry = catalogueEntries('foundation').find((e) => e.componentId === 'media.carousel')!;
    expect(entry).toBeDefined();
    expect(CATEGORY_LABELS[entry.category]).toBe('Media');
    expect(entry.axes.layout).toEqual(['default', 'two-columns', 'one-column']);
    for (const q of ['carousel', 'slider', 'slideshow', 'product tour', 'case study'])
      expect(
        searchCatalogue('foundation', q).map((e) => e.componentId),
        q
      ).toContain('media.carousel');
    expect(catalogueEntries('foundation-alt').some((e) => e.componentId === 'media.carousel')).toBe(true);
  });

  it('starts empty, and takes several library images at once into its slides', () => {
    const { node } = placed();
    expect(node.props.slides).toEqual([]);
    const def = catalogueComponent('foundation', 'media.carousel')!;
    expect(pickImagesField(def, 'slides', def.properties.slides)).toBe('image');
    expect(pickImagesField(def, 'heading', def.properties.heading)).toBeNull();
  });

  it('keeps its slides, their links and how many show at once when edited and when the theme is switched', () => {
    const { s, owner, nodeId } = placed({ slides: SLIDES });
    const captioned = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner,
        nodeId,
        prop: 'slides',
        value: SLIDES.map((x, i) => (i === 2 ? { ...x, caption: 'Fitting day' } : x))
      }
    ]).state;
    const two = applyOperations(captioned, [{ type: 'instance.setVariant', owner, nodeId, axis: 'layout', variant: 'two-columns' }]).state;
    expect(() => applyOperations(two, [{ type: 'instance.setVariant', owner, nodeId, axis: 'layout', variant: 'four-columns' }])).toThrow();
    const alt = applyOperations(two, [{ type: 'theme.apply', themeId: 'foundation-alt' }]).state;
    const node = alt.pages[owner.id].nodes[nodeId] as InstanceNode;
    expect(alt.components[node.definitionId].provenance?.pack).toBe('foundation-alt');
    expect(node.variants?.layout).toBe('two-columns');
    expect(
      (node.props.slides as { id: string; caption: string; link: { type: string } }[]).map((x) => [x.id, x.caption, x.link.type])
    ).toEqual([
      ['s1', 'Measuring the room', 'none'],
      ['s2', 'Choosing the finishes', 'url'],
      ['s3', 'Fitting day', 'none']
    ]);
    expect(validateState(alt).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('renders its list through the carousel helper, which the site carries beside the other helpers', () => {
    const { s, node } = placed({ slides: SLIDES });
    const def = s.components[node.definitionId];
    const clean = generateProject(s);
    expect(clean.get(`${RUNTIME_DIR}/Carousel.svelte`)).toBe(CAROUSEL_SVELTE);
    expect(clean.get(`${RUNTIME_DIR}/carousel.js`)).toBe(CAROUSEL_JS);
    const source = clean.get(defFile(def))!;
    expect(source).toContain("import SoCarousel from '../runtime/Carousel.svelte';");
    // The list keeps its own classes and is named by the heading; its slides repeat inside it, each one a list item.
    expect(source).toMatch(
      /<SoCarousel\s+class="[^"]*__track[^"]*"\s+aria-label=\{has\(heading\) \? heading : undefined\}\s*>\s*\{#each[^}]*\}\s*<li\b/
    );
    // The theme's code as it ships; the page hands it nothing of the editor's, so its editor hooks render nothing.
    expect(source).toBe(def.source);
    const page = clean.get('src/routes/contact/+page.svelte')!;
    expect(page).toContain('Measuring the room');
    expect(page).not.toMatch(/data-so-|so_text/);
  });

  it('renders a list of the editor’s own design marked as a carousel through the helper, found in the editor by its list and slides', () => {
    const s = fresh();
    const def = projectDesign(s, CAROUSEL);
    const page = contact(s);
    const owner = { kind: 'page' as const, id: page.id };
    const r = applyOperations(s, [{ type: 'node.insert', owner, definitionId: def.id, index: 1, props: { slides: SLIDES } }]);
    const clean = generateProject(r.state);
    expect(clean.get(`${RUNTIME_DIR}/Carousel.svelte`)).toBe(CAROUSEL_SVELTE);
    const source = clean.get(defFile(def))!;
    expect(source).toContain('import SoCarousel from "../runtime/Carousel.svelte";');
    // The list keeps its own classes and is named by the heading; its slides repeat inside it, each one a list item.
    expect(source).toMatch(
      /<SoCarousel\s+class=\{[^}]*__track[^}]*\}\s+aria-label=\{has\(heading\) \? heading : undefined\}\s*>\s*\{#each[^}]*\}\s*<li\b/
    );
    expect(source).not.toContain('data-so-');
    // In the editor the list carries what finds it, and each slide its item.
    const dev = generateProject(r.state, { instrument: true }).get(defFile(def))!;
    expect(dev).toMatch(/<SoCarousel[^>]*data-so-node="track"/);
    expect(dev).toMatch(/<li[^>]*data-so-node="slide"[^>]*data-so-items=/);
  });

  it('has a worked example of slides with captions and a link, shown two at a time', () => {
    const example = getTheme('foundation').aiProfile!.examples!.find((e) => e.componentId === 'media.carousel')!;
    expect(example.keywords).toEqual(expect.arrayContaining(['carousel', 'slider', 'product tour']));
    expect(example.variants).toEqual({ layout: 'two-columns' });
    expect((example.props.slides as unknown[]).length).toBeGreaterThan(1);
  });
});

describe('what may be a carousel', () => {
  const track = (over: Partial<ElementNode> = {}): ElementNode => ({
    id: 't',
    kind: 'element',
    tag: 'ul',
    children: [],
    carousel: true,
    ...over
  });

  it('is a plain bulleted list that is not itself a link', () => {
    expect(isCarouselTrack(track())).toBe(true);
    expect(isCarouselTrack(track({ tag: 'div' }))).toBe(false);
    expect(isCarouselTrack(track({ tag: { $prop: 'tag' } }))).toBe(false);
    expect(isCarouselTrack(track({ link: { type: 'url', target: 'https://example.com' } }))).toBe(false);
    expect(isCarouselTrack(track({ link: { type: 'none', target: '' } }))).toBe(true);
    expect(isCarouselTrack(track({ link: { type: 'page', target: 'pg_about' } }))).toBe(false);
    expect(isCarouselTrack(track({ link: { $prop: 'link' } }))).toBe(false);
    expect(isCarouselTrack(track({ action: 'image' }))).toBe(false);
    // An action that makes no link leaves it a list.
    expect(isCarouselTrack(track({ action: 'none' }))).toBe(true);
    expect(isCarouselTrack(track({ carousel: undefined }))).toBe(false);
    expect(isCarouselTrack({ id: 'x', kind: 'text', tag: 'p', text: 'Hi', carousel: true } as never)).toBe(false);
  });

  /** A Carousel of the project's own design, with its list changed by `change`. */
  function ownCopy(change: (nodes: ComponentDefinition['tree'] & object) => void): ProjectState {
    const s = createStarterState('business', 'Kloof', false);
    change(projectDesign(s, CAROUSEL).tree!);
    return s;
  }
  const carouselErrors = (s: ProjectState) => validateState(s).filter((d) => d.code === 'CAROUSEL_INVALID');

  it('reports a copy whose list became something else, or a link', () => {
    expect(carouselErrors(ownCopy(() => {}))).toEqual([]);
    const div = carouselErrors(ownCopy((t) => ((t.nodes.track as ElementNode).tag = 'div')));
    expect(div).toHaveLength(1);
    expect(div[0]).toMatchObject({ severity: 'error', nodeId: 'track' });
    expect(div[0].message).toMatch(/“Slides” is marked as a carousel, which only a bulleted list \(ul\) that is not itself a link can be/);
    expect(
      carouselErrors(ownCopy((t) => ((t.nodes.track as ElementNode).link = { type: 'url', target: 'https://example.com' })))
    ).toHaveLength(1);
    expect(carouselErrors(ownCopy((t) => ((t.nodes.track as ElementNode).tag = { $prop: 'headingLevel' } as never)))).toHaveLength(1);
    expect(carouselErrors(ownCopy((t) => ((t.nodes.track as { carousel: unknown }).carousel = 'yes')))).toHaveLength(1);
    expect(carouselErrors(ownCopy((t) => ((t.nodes.track as { carousel: unknown }).carousel = false)))).toHaveLength(1);
    const text = carouselErrors(ownCopy((t) => ((t.nodes.caption as { carousel?: boolean }).carousel = true)));
    expect(text.map((d) => d.nodeId)).toEqual(['caption']);
  });

  it('counts as a control inside a card, so a card around it is reported', () => {
    const unnamed = ownCopy((t) => {
      (t.nodes.inner as ElementNode).link = { type: 'url', target: 'https://example.com' };
      delete t.nodes.track.name;
    });
    expect(
      validateState(unnamed)
        .filter((d) => d.code === 'CARD_LINK_INTERACTIVE' && d.nodeId === 'inner')
        .map((d) => d.message)
    ).toEqual([expect.stringMatching(/a carousel with Previous and Next buttons sits inside a card/)]);
    const s = ownCopy((t) => ((t.nodes.inner as ElementNode).link = { type: 'url', target: 'https://example.com' }));
    const cards = validateState(s).filter((d) => d.code === 'CARD_LINK_INTERACTIVE' && d.nodeId === 'inner');
    expect(cards.map((d) => d.message)).toEqual([expect.stringMatching(/the “Slides” element sits inside a card that links somewhere/)]);
  });
});

describe('turning a list into a carousel (node.setContent "carousel")', () => {
  const seed = () => {
    const s = createStarterState('business', 'Kloof', false);
    const def = projectDesign(s, CAROUSEL);
    return { s, id: def.id, owner: { kind: 'component' as const, id: def.id } };
  };
  /** The edit as it arrives from the editor or the assistant: through the operation's schema. */
  const set = (nodeId: string, value: unknown, owner: ReturnType<typeof seed>['owner']): EditOperation => {
    const parsed = validateOperation({ type: 'node.setContent', owner, nodeId, field: 'carousel', value });
    if (!parsed.ok) throw new Error(parsed.message);
    return parsed.op;
  };
  const trackOf = (s: ProjectState, id: string) => s.components[id].tree!.nodes.track as ElementNode;

  it('turns it off, leaving the list, its styles and its slides, and on again', () => {
    const { s, id, owner } = seed();
    const before = trackOf(s, id);
    const off = applyOperations(s, [set('track', false, owner)]).state;
    const { carousel: _, ...plain } = before;
    expect(off.components[id].tree!.nodes).toStrictEqual({ ...s.components[id].tree!.nodes, track: plain });
    expect(generateProject(off).get(defFile(off.components[id]))).not.toContain('SoCarousel');
    const on = applyOperations(off, [set('track', true, owner)]).state;
    expect(trackOf(on, id)).toStrictEqual(before);
    expect(generateProject(on).get(defFile(on.components[id]))).toContain('<SoCarousel');
  });

  it('turns it on only for a bulleted list that is not itself a link, and only by true or false', () => {
    const { s, owner } = seed();
    for (const nodeId of ['inner', 'slide-card', 'caption'])
      expect(() => applyOperations(s, [set(nodeId, true, owner)]), nodeId).toThrow(
        /Only a bulleted list \(ul\) that is not itself a link can be a carousel/
      );
    const linked = structuredClone(s);
    (linked.components[owner.id].tree!.nodes.track as ElementNode).link = { type: 'url', target: 'https://example.com' };
    delete (linked.components[owner.id].tree!.nodes.track as ElementNode).carousel;
    expect(() => applyOperations(linked, [set('track', true, owner)])).toThrow(/not itself a link/);
    const opens = structuredClone(linked);
    Object.assign(opens.components[owner.id].tree!.nodes.track, { link: undefined, action: 'image' });
    expect(() => applyOperations(opens, [set('track', true, owner)])).toThrow(/not itself a link/);
    for (const value of ['yes', null, 1])
      expect(() => applyOperations(s, [set('track', value, owner)])).toThrow(/carousel is true or false/);
  });

  it('takes the mark off a node that can no longer be one, so it can be repaired', () => {
    const { s, id, owner } = seed();
    (s.components[id].tree!.nodes.track as ElementNode).tag = 'div';
    (s.components[id].tree!.nodes.caption as { carousel?: boolean }).carousel = true;
    const fixed = applyOperations(s, [set('track', false, owner), set('caption', false, owner)]).state;
    expect(validateState(fixed).filter((d) => d.code === 'CAROUSEL_INVALID')).toEqual([]);
  });

  it('keeps a carousel’s list a bulleted list until it is turned off, in the same batch or before', () => {
    const { s, owner } = seed();
    const retag: EditOperation = { type: 'node.setContent', owner, nodeId: 'track', field: 'tag', value: 'ol' };
    // What the project's save refuses: a problem the edit brings in.
    const introduced = (ops: EditOperation[]) =>
      introducedDiagnostics(validateState(s), validateState(applyOperations(s, ops).state)).map((d) => d.code);
    expect(introduced([retag])).toContain('CAROUSEL_INVALID');
    expect(introduced([set('track', false, owner), retag])).not.toContain('CAROUSEL_INVALID');
    expect((applyOperations(s, [set('track', false, owner), retag]).state.components[owner.id].tree!.nodes.track as ElementNode).tag).toBe(
      'ol'
    );
  });

  it('counts a newly broken carousel even beside one that already reads the same', () => {
    const { s, owner } = seed();
    const nodes = s.components[owner.id].tree!.nodes;
    delete nodes.track.name;
    nodes.other = { id: 'other', kind: 'element', tag: 'div', children: [], carousel: true } as ElementNode;
    (nodes.inner as ElementNode).children.push('other');
    const after = applyOperations(s, [{ type: 'node.setContent', owner, nodeId: 'track', field: 'tag', value: 'ol' }]).state;
    expect(
      introducedDiagnostics(validateState(s), validateState(after))
        .filter((d) => d.code === 'CAROUSEL_INVALID')
        .map((d) => d.nodeId)
    ).toEqual(['track']);
  });

  it('is turned off before the list can be ungrouped, which the refusal says first', () => {
    const { s, owner } = seed();
    expect(() => applyOperations(s, [{ type: 'node.unwrap', owner, nodeIds: ['track'] }])).toThrow(
      /is a carousel, so it can’t be ungrouped\. Turn the carousel off first/
    );
  });

  it('is a content field the focused design tool offers on a list, or on a node left with the mark', () => {
    const { s, id } = seed();
    const nodes = s.components[id].tree!.nodes;
    expect(nodeFields(nodes.track).carousel).toMatchObject({ type: 'boolean' });
    expect(nodeFields({ ...(nodes.track as ElementNode), carousel: undefined }).carousel).toMatchObject({ type: 'boolean' });
    expect(nodeFields({ ...(nodes.track as ElementNode), tag: 'div' }).carousel).toMatchObject({ type: 'boolean' });
    const unmarked = { ...(nodes.track as ElementNode), carousel: undefined };
    expect(nodeFields({ ...unmarked, link: { type: 'url', target: 'https://example.com' } }).carousel).toBeUndefined();
    expect(nodeFields({ ...unmarked, action: 'image' }).carousel).toBeUndefined();
    expect(nodeFields(nodes.inner).carousel).toBeUndefined();
    expect(nodeFields(nodes.caption).carousel).toBeUndefined();
  });
});
