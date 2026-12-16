/**
 * A site's own pages before and after a newer release of its theme, worked out without changing the site (#6335): the
 * very update Project health offers, applied to a copy; the pages it reaches; and the files of each, which are those
 * the site has once the update is taken.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';
import { defFile } from '@shared/component-paths';
import { savedEntryTarget, savedVersionTargets } from '@shared/version-review';
import { themeReleaseOperation } from '@shared/theme-release';
import { themeUpdates } from '@engine/theme-updates';
import type { LoadedPack } from '../../src/main/packs/loader';
import {
  themeReleaseAsk,
  themeReleasePage,
  themeReleasePageFiles,
  themeReleasePages,
  themeReleaseSides
} from '../../src/main/theme-release-preview';
import { bodyFont, edited, installReleases, studioRelease, studioSite, uninstallReleases } from './fixtures/theme-releases';

const root = mkdtempSync(join(tmpdir(), 'so-release-preview-'));
/**
 * 1.0.0 in Lora; 1.1.0 in Inter, with every component as it was; 1.2.0 in Lora, with only the FAQ section changed;
 * 1.3.0, with nothing changed; and 1.4.0, with only the Centered hero changed.
 */
let lora: LoadedPack;
let inter: LoadedPack;
let faqOnly: LoadedPack;
let same: LoadedPack;
let hero: LoadedPack;
const described = (id: string) => (c: ComponentDefinition) =>
  c.componentId === id ? { ...c, source: c.source && `${c.source}\n<!-- changed -->\n` } : c;
beforeAll(async () => {
  lora = await studioRelease(root, '1.0.0');
  inter = await studioRelease(root, '1.1.0', undefined, bodyFont('Inter'));
  faqOnly = await studioRelease(root, '1.2.0', described('faq.list'));
  same = await studioRelease(root, '1.3.0');
  hero = await studioRelease(root, '1.4.0', described('hero.centered'));
});
afterEach(uninstallReleases);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A site made on 1.0.0, changed by `ops`, with `next` installed since. */
function siteOffered(next: LoadedPack, change: (s: ProjectState) => ProjectState = (s) => s): ProjectState {
  installReleases(lora);
  const state = change(studioSite());
  installReleases(next, [lora]);
  return state;
}
const offerOf = (s: ProjectState) => themeReleaseOperation(themeUpdates(s).release!);
const faqOn = (s: ProjectState, owner: { kind: 'page' | 'shell' | 'template'; id: string }, packId = 'studio') =>
  edited(s, { type: 'node.insert', owner, parentId: null, componentId: 'faq.list', packId } as EditOperation);
const page = (s: ProjectState, route: string) => Object.values(s.pages).find((p) => p.route === route)!.id;
const filesOf = (s: ProjectState, target: string) => {
  const made = themeReleasePageFiles(s, target);
  if ('error' in made) throw new Error(made.error);
  return Object.fromEntries(made.files);
};

describe('a site before and after the release it is offered (#6335)', () => {
  it('applies the update to a copy alone, holding what it holds, and shows what the site becomes once it is taken', () => {
    let held = '';
    const state = siteOffered(inter, (s) => {
      // One section edited by hand, and one mixed in from another theme: neither moves.
      const own = Object.values(s.components).find((d) => d.owner === 'theme' && d.provenance?.pack === 'studio')!;
      held = own.id;
      return faqOn(
        { ...s, components: { ...s.components, [own.id]: { ...own, description: 'Edited here.' } } },
        { kind: 'page', id: s.site.homePageId },
        'foundation'
      );
    });
    const mixed = Object.values(state.components).find((d) => d.provenance?.pack === 'foundation')!;
    const was = structuredClone(state);
    const { before, after } = themeReleaseSides(state, offerOf(state));
    const target = state.site.homePageId;
    const shown = filesOf(after, target);
    expect(before).toBe(state);
    expect(state).toEqual(was);
    expect(after.components[held]).toEqual(state.components[held]);
    expect(after.components[mixed.id]).toEqual(state.components[mixed.id]);
    expect(after.themeLock.theme).toMatchObject({ version: '1.1.0', digest: inter.pack.digest });
    // The site's words are its own on both sides, and only the release's font differs between them.
    const tokens = (files: Record<string, string>) => Object.entries(files).find(([p]) => p.endsWith('tokens.css'))![1];
    expect(tokens(filesOf(before, target))).toContain('Lora');
    expect(tokens(shown)).toContain('Inter');
    // The held section and the mixed-in one are both on the page, each in its own code.
    for (const id of [held, mixed.id]) {
      const path = defFile(state.components[id]);
      expect(shown[path], id).toBeDefined();
      expect(shown[path]).toBe(filesOf(before, target)[path]);
    }
    // Taken for real, the page is made of the same files.
    expect(filesOf(edited(state, offerOf(state)), target)).toEqual(shown);
  });

  it('reaches every page when the styling they share changes', () => {
    const state = siteOffered(inter);
    const pages = themeReleasePages(themeReleaseSides(state, offerOf(state)));
    expect(pages).toEqual(savedVersionTargets(state));
    expect(pages.length).toBeGreaterThan(1);
  });

  it('reaches only the pages that place a component that moves', () => {
    // The starter's Contact page has the section already. Every other component is stamped 1.2.0 and is as it was.
    const state = siteOffered(faqOnly, (s) => faqOn(s, { kind: 'page', id: page(s, '/about/') }));
    const pages = themeReleasePages(themeReleaseSides(state, offerOf(state)));
    expect(pages.map((p) => p.route)).toEqual(['/about/', '/contact/']);
    // The page asked for while the update reaches it, else the first it does.
    expect(themeReleasePage(pages, page(state, '/contact/'))).toBe(page(state, '/contact/'));
    expect(themeReleasePage(pages, state.site.homePageId)).toBe(page(state, '/about/'));
  });

  it('reaches the pages showing a header or footer that moves', () => {
    const state = siteOffered(faqOnly, (s) => {
      const placed = faqOn(s, { kind: 'shell', id: 'footer' });
      const about = page(placed, '/about/');
      return { ...placed, pages: { ...placed.pages, [about]: { ...placed.pages[about], showFooter: false } } };
    });
    const routes = themeReleasePages(themeReleaseSides(state, offerOf(state))).map((p) => p.route);
    expect(routes).toContain('/');
    expect(routes).not.toContain('/about/');
  });

  it('reaches a page whose hero was made unique and takes its tone from the release’s code', () => {
    const state = siteOffered(hero, (s) => {
      const about = { kind: 'page' as const, id: page(s, '/about/') };
      const placed = edited(s, {
        type: 'node.insert',
        owner: about,
        parentId: null,
        componentId: 'hero.centered',
        packId: 'studio'
      } as EditOperation);
      const own = Object.values(placed.components).find((d) => d.componentId === 'hero.centered')!;
      const copy = {
        ...own,
        id: 'c_hero',
        owner: 'project' as const,
        provenance: { ...own.provenance!, componentId: own.componentId, forkedFrom: own.id }
      };
      const nodes = placed.pages[about.id].nodes;
      const at = Object.values(nodes).find((n) => n.kind === 'instance' && n.definitionId === own.id)! as InstanceNode;
      return {
        ...placed,
        components: { ...placed.components, c_hero: copy },
        pages: {
          ...placed.pages,
          [about.id]: { ...placed.pages[about.id], nodes: { ...nodes, [at.id]: { ...at, definitionId: 'c_hero' } } }
        }
      };
    });
    expect(themeReleasePages(themeReleaseSides(state, offerOf(state))).map((p) => p.route)).toEqual(['/about/']);
  });

  it('reaches no page when it changes nothing the site shows', () => {
    const state = siteOffered(same);
    expect(themeReleasePages(themeReleaseSides(state, offerOf(state)))).toEqual([]);
    expect(themeReleasePage([], state.site.homePageId)).toBeNull();
  });

  it('is refused, as the update is, for another release than the one installed', () => {
    const state = siteOffered(inter);
    const op = offerOf(state);
    installReleases(faqOnly, [lora]);
    expect(() => themeReleaseSides(state, op)).toThrow(/is installed now/);
  });

  it('says a page the site no longer has can’t be shown', () => {
    const state = siteOffered(inter);
    expect(themeReleasePageFiles(state, 'p_gone')).toHaveProperty('error');
    expect(themeReleasePageFiles(state, savedEntryTarget('c_gone', 'e_gone'))).toHaveProperty('error');
  });

  it('keeps a request only when it is for an update to a release or a switch of theme', () => {
    const operation = offerOf(siteOffered(inter));
    const ask = { operation, revision: 3, pageId: null };
    expect(themeReleaseAsk(ask)).toEqual(ask);
    // A switch to another theme is compared the same way (#6763).
    const switching = { operation: { type: 'theme.apply', themeId: 'atelier' }, revision: 3, pageId: 'p_home' };
    expect(themeReleaseAsk(switching)).toEqual(switching);
    for (const bad of [
      null,
      [],
      { ...ask, revision: 1.5 },
      { ...ask, pageId: 4 },
      { ...ask, operation: { type: 'theme.refresh' } },
      { ...ask, operation: { type: 'theme.apply' } },
      { ...ask, operation: { type: 'site.update', name: 'Taken' } }
    ])
      expect(themeReleaseAsk(bad)).toBeNull();
  });
});
