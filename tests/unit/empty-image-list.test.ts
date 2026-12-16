/**
 * An empty Gallery or Carousel in the editor (issue #577): while it has no images, the editor's preview shows a
 * placeholder where they will go, rendered only while editing, so Preview has none of it, and no exported file has any.
 *
 * The generator writes the placeholder into a managed design's list, so most of these run on the managed designs of
 * the Gallery's and Carousel's contracts (fixtures/component-contract-designs), registered as Foundation's; the first
 * run on the sections as Foundation ships them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { restorePacks } from './fixtures/packs';
import { registerManaged } from './fixtures/component-contract-designs';

/** The Home page's file. */
const HOME = 'src/routes/+page.svelte';

/** Anything of the editor's placeholders. */
const EDITOR_ONLY = /so_editing|so-list-empty|data-so-list-empty|data-so-editor-only/;

/** A blank site with the component at the top of Home, its list set to `rows` when given, and the file it is written to. */
function withSection(componentId: string, prop: string, rows?: Array<Record<string, unknown>>): { s: ProjectState; file: string } {
  const start = createStarterState('blank', 'Lists', false);
  const owner = { kind: 'page' as const, id: start.site.homePageId };
  const r = applyOperations(start, [
    { type: 'node.insert', owner, parentId: null, index: 0, componentId, ...(rows ? { props: { [prop]: rows } } : {}) }
  ]);
  const node = r.state.pages[owner.id].nodes[r.results[0].nodeId as string] as InstanceNode;
  return { s: r.state, file: defFile(r.state.components[node.definitionId]) };
}

/** What the editor's preview of an empty list says, for each section: in place of the list, only while editing. */
function showsPlaceholder(componentId: string, prop: string, label: string, kind: string) {
  const { s, file } = withSection(componentId, prop);
  const src = generateProject(s, { instrument: true }).get(file)!;
  expect(src).toMatch(
    new RegExp(
      `\\{:else if so_editing\\}\\s*<div class="so-list-empty" data-so-editor-only="" data-so-list-empty=\\{"${prop}"\\} data-so-media-cue="${kind}">.*<strong data-so-media-label>\\{"${label}"\\}</strong>`
    )
  );
  // Its button opens the list's own Choose images in the Inspector (#6771).
  expect(src).toContain(`<button type="button" data-so-media-action="${prop}">{"Choose images"}</button>`);
  expect(src).toContain('Visitors won’t see this box.');
  expect(src.match(/let so_editing = \$state\(false\);/g)).toHaveLength(1);
  expect(() => compile(src, { filename: file, generate: 'client', runes: true })).not.toThrow();
  expect(() => compile(src, { filename: file, generate: 'server', runes: true })).not.toThrow();
  // Exported, the list still hides while empty, and nothing of the placeholder is anywhere.
  for (const [p, out] of generateProject(s)) expect(out, p).not.toMatch(EDITOR_ONLY);
}

const LISTS = [
  ['media.gallery', 'images', 'Images', 'images'],
  ['media.carousel', 'slides', 'Slides', 'slides']
] as const;

describe('an empty list of images in Foundation as it ships', () => {
  for (const [componentId, prop, label, kind] of LISTS) {
    it(`leaves a ${componentId} with no ${prop} a page that compiles while editing, and exports nothing of the editor’s`, () => {
      const { s, file } = withSection(componentId, prop);
      const src = generateProject(s, { instrument: true }).get(file)!;
      expect(() => compile(src, { filename: file, generate: 'client', runes: true })).not.toThrow();
      expect(() => compile(src, { filename: file, generate: 'server', runes: true })).not.toThrow();
      for (const [p, out] of generateProject(s)) expect(out, p).not.toMatch(EDITOR_ONLY);
    });

    // The release's code has no tree to write the placeholder into, so the editor's copy of its file gains the same
    // branch on the list's own condition, in the section where the list goes (#2334).
    it(`marks where a ${componentId}'s ${prop} will go in the editor’s preview, only while editing`, () =>
      showsPlaceholder(componentId, prop, label, kind));

    it(`puts a ${componentId}'s placeholder in place of its list, inside the section, and nowhere else`, () => {
      const { s, file } = withSection(componentId, prop);
      const def = Object.values(s.components).find((d) => defFile(d) === file)!;
      const src = generateProject(s, { instrument: true }).get(file)!;
      // The list's own block: shown while it has items, the placeholder otherwise, then the section's inner wrapper closes.
      const block = src.slice(src.indexOf(`{#if has(${prop})}`));
      expect(block).toMatch(
        new RegExp(
          `^\\{#if has\\(${prop}\\)\\}[\\s\\S]*\\{/each\\}[\\s\\S]*?\\{:else if so_editing\\}\\s*<div class="so-list-empty"[^\\n]*\\n\\s*\\{/if\\}\\s*</div>\\s*</section>`
        )
      );
      // Nothing else of the code changes, and the page places it with nothing of its own.
      expect(
        src
          .replace(/\{:else if so_editing\}\s*<div class="so-list-empty"[^\n]*\n\s*/, '')
          .replace(/\t\/\/ The editor's preview only:[\s\S]*?\t\}\);\n/, '')
      ).toBe(def.source);
      expect(generateProject(s, { instrument: true }).get(HOME)).not.toContain('so-list-empty');
    });
  }

  it('leaves out the placeholder for a release Carousel whose code was changed, which decides for itself what it shows', () => {
    const { s, file } = withSection('media.carousel', 'slides');
    const def = Object.values(s.components).find((d) => defFile(d) === file)!;
    def.source = def.source!.replace('<figure class="carousel__figure">', '<figure class="carousel__figure carousel__figure--own">');
    const src = generateProject(s, { instrument: true }).get(file)!;
    expect(src).toBe(def.source);
    expect(src).not.toContain('so-list-empty');
  });
});

describe('an empty list of images in the editor preview', () => {
  beforeAll(() => registerManaged('media.gallery', 'media.carousel'));
  afterAll(() => restorePacks());

  for (const [componentId, prop, label, kind] of LISTS) {
    it(`shows where a managed ${componentId}'s ${prop} will go, only while editing`, () =>
      showsPlaceholder(componentId, prop, label, kind));
  }

  it('is left out of a list that is not filled from Assets, though its items hold an image', () => {
    // A Page list's cards each have an image, but it is filled with pages.
    const { s, file } = withSection('content.pages', 'items');
    const src = generateProject(s, { instrument: true }).get(file)!;
    expect(src).toMatch(/\{#if has\(/);
    expect(src).not.toContain('so-list-empty');
  });

  it('stays with a Gallery made unique, which keeps its list of images', () => {
    const start = createStarterState('blank', 'Lists', false);
    const owner = { kind: 'page' as const, id: start.site.homePageId };
    let r = applyOperations(start, [{ type: 'node.insert', owner, parentId: null, index: 0, componentId: 'media.gallery' }]);
    const nodeId = r.results[0].nodeId as string;
    r = applyOperations(r.state, [{ type: 'component.makeUnique', owner, nodeId, name: 'Our work' }]);
    const node = r.state.pages[owner.id].nodes[nodeId] as InstanceNode;
    const def = r.state.components[node.definitionId];
    expect(def.componentId).not.toBe('media.gallery');
    const src = generateProject(r.state, { instrument: true }).get(defFile(def))!;
    expect(src).toContain('data-so-list-empty={"images"} data-so-media-cue="images">');
    expect(src).toContain('<strong data-so-media-label>{"Images"}</strong>');
  });

  it('is left out of a list a feed fills, which has no images to choose', () => {
    const { s, file } = withSection('media.carousel', 'slides');
    const def = Object.values(s.components).find((d) => defFile(d) === file)!;
    const slides = def.properties.slides;
    if (slides.type !== 'list') throw new Error('slides is a list');
    slides.feed = 'entries';
    expect(generateProject(s, { instrument: true }).get(file)).not.toContain('so-list-empty');
  });

  it('still names a list whose saved definition lost its label', () => {
    const { s, file } = withSection('media.carousel', 'slides');
    const def = Object.values(s.components).find((d) => defFile(d) === file)!;
    delete (def.properties.slides as { label?: string }).label;
    const src = generateProject(s, { instrument: true }).get(file)!;
    expect(src).toContain('<strong data-so-media-label>{"Images"}</strong>');
  });
});
