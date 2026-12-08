/**
 * The shared footer's logo (#4082): with Show logo on and no Footer logo of its own, the footer shows the shared
 * header's, for the page's language, so changing the header's logo changes the footer's too. A logo of its own wins.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { footerFollowsHeaderLogo, headerLogo, headerLogoValue, liveShell } from '@engine/tree';
import { footerHiddenProps, footerLogoNote, headerLogoBesideName, logoUndescribed } from '@shared/header-logo';
import { contentHiddenProps } from '@shared/hidden-fields';

/** A library picture. */
const asset = (id: string): AssetRecord =>
  ({
    id,
    name: id,
    file: `static/assets/${id}.png`,
    mime: 'image/png',
    bytes: 10,
    width: 80,
    height: 40,
    hash: id,
    kind: 'image',
    createdAt: '2026-01-01T00:00:00.000Z'
  }) as AssetRecord;

/** The shared footer's placement. */
function footerOf(s: ProjectState): InstanceNode {
  const tree = s.site.shell.footer;
  const node = tree.rootIds
    .map((id) => tree.nodes[id])
    .find((n) => n?.kind === 'instance' && s.components[n.definitionId].componentId === 'shell.footer');
  return node as InstanceNode;
}

const setOp = (part: 'header' | 'footer', nodeId: string, prop: string, value: unknown): EditOperation => ({
  type: 'instance.setProp',
  owner: { kind: 'shell', id: part },
  nodeId,
  prop,
  value
});

/** A business site with library pictures `as_mark` and `as_light`, its header showing `as_mark`. */
function site(): ProjectState {
  const s = createStarterState('business', 'Test Studio', false);
  s.assets.assets.as_mark = asset('as_mark');
  s.assets.assets.as_light = asset('as_light');
  s.assets.assets.as_new = asset('as_new');
  return applyOperations(s, [setOp('header', headerLogo(s)!.id, 'logo', { assetId: 'as_mark', alt: '' })]).state;
}

const showLogo = (s: ProjectState, more: EditOperation[] = []) =>
  applyOperations(s, [setOp('footer', footerOf(s).id, 'showLogo', true), ...more]).state;

/** The footer as the website's layout places it: the markup after the page's main content. */
function footerMarkup(s: ProjectState): string {
  const layout = generateProject(s).get('src/routes/+layout.svelte')!;
  return layout.slice(layout.lastIndexOf('</main>'));
}

describe('the shared footer’s logo (#4082)', () => {
  it('shows no logo, as before, until Show logo is turned on', () => {
    const s = site();
    expect(footerFollowsHeaderLogo(s)).toBe(false);
    expect(footerMarkup(s)).not.toContain('as_mark');
    const def = s.components[footerOf(s).definitionId];
    expect(footerHiddenProps(def, footerOf(s).props)).toEqual(['logo', 'showSiteName']);
    expect(contentHiddenProps(s, def, footerOf(s).props, footerOf(s).variants)).toEqual(expect.arrayContaining(['logo', 'showSiteName']));
  });

  it('shows the header’s logo without it being chosen again, and follows it when the header’s changes', () => {
    const s = showLogo(site());
    const footer = footerOf(s);
    // Nothing is copied into the footer: its own logo stays empty.
    expect((footer.props.logo as { assetId?: unknown } | undefined)?.assetId ?? null).toBeNull();
    expect(footerFollowsHeaderLogo(s)).toBe(true);
    expect(footerMarkup(s)).toContain('as_mark');
    const def = s.components[footer.definitionId];
    expect(footerHiddenProps(def, footer.props)).toEqual([]);
    expect(footerLogoNote(s, def, footer.props, 'logo')).toMatch(/shared header’s logo/);

    const renamed = applyOperations(s, [setOp('header', headerLogo(s)!.id, 'logo', { assetId: 'as_new', alt: '' })]).state;
    expect(footerMarkup(renamed)).toContain('as_new');
    expect(footerMarkup(renamed)).not.toContain('as_mark');
  });

  it('keeps a logo of its own when the header’s changes, and follows again once it is removed', () => {
    const own = showLogo(site(), []);
    const s = applyOperations(own, [setOp('footer', footerOf(own).id, 'logo', { assetId: 'as_light', alt: '' })]).state;
    const def = s.components[footerOf(s).definitionId];
    expect(footerLogoNote(s, def, footerOf(s).props, 'logo')).toMatch(/footer’s own logo/);
    const changed = applyOperations(s, [setOp('header', headerLogo(s)!.id, 'logo', { assetId: 'as_new', alt: '' })]).state;
    expect(footerMarkup(changed)).toContain('as_light');
    expect(footerMarkup(changed)).not.toContain('as_new');
    // The same picture as the header's, chosen for the footer, is still the footer's own.
    const same = applyOperations(s, [setOp('footer', footerOf(s).id, 'logo', { assetId: 'as_mark', alt: '' })]).state;
    const after = applyOperations(same, [setOp('header', headerLogo(same)!.id, 'logo', { assetId: 'as_new', alt: '' })]).state;
    expect(footerMarkup(after)).toContain('as_mark');
    const cleared = applyOperations(after, [setOp('footer', footerOf(after).id, 'logo', { assetId: null, alt: '' })]).state;
    expect(footerMarkup(cleared)).toContain('as_new');
    expect(footerMarkup(cleared)).not.toContain('as_mark');
  });

  it('shows the name alone while the header has no logo, and says so under the Footer logo', () => {
    const base = createStarterState('business', 'Test Studio', false);
    const s = showLogo(base);
    expect(headerLogoValue(s)).toBeNull();
    const def = s.components[footerOf(s).definitionId];
    expect(footerLogoNote(s, def, footerOf(s).props, 'logo')).toMatch(/has no logo/);
    expect(footerMarkup(s)).toMatch(/logo=\{null\}/);
  });

  it('takes no logo from a header whose picture the library no longer has, or that is bound to data', () => {
    const s = showLogo(site());
    const gone = structuredClone(s);
    delete gone.assets.assets.as_mark;
    expect(headerLogoValue(gone)).toBeNull();
    const bound = structuredClone(s);
    headerLogo(bound)!.props.logo = { $prop: 'logo' };
    expect(headerLogoValue(bound)).toBeNull();
  });

  it('shows each language’s header logo on that language’s pages, even where a page hides the header', () => {
    let s = site();
    s = applyOperations(s, [
      { type: 'page.create', pageId: 'pg_fr', title: 'Équipe', language: 'fr' },
      { type: 'shell.localize', part: 'header', language: 'fr' }
    ]).state;
    s = applyOperations(s, [setOp('header', headerLogo(s, 'fr')!.id, 'logo', { assetId: 'as_new', alt: '' })]).state;
    s = showLogo(s);
    expect(headerLogoValue(s, 'fr')?.assetId).toBe('as_new');
    expect(headerLogoValue(s, 'en')?.assetId).toBe('as_mark');
    const footer = footerMarkup(s);
    expect(footer).toContain('as_new');
    expect(footer).toContain('as_mark');
    expect(footer).toContain('language.toLowerCase()');

    // The French page hides the header but shows the footer: the website keeps the French header's logo for it.
    s.pages.pg_fr.showHeader = false;
    const pages = Object.values(s.pages);
    const shell = liveShell(s, pages);
    const kept = shell ? { ...s, site: { ...s.site, shell } } : s;
    expect(headerLogoValue(kept, 'fr')?.assetId).toBe('as_new');
    // Without a footer that follows it, no page shows that header, and the website leaves it out.
    const own = applyOperations(s, [setOp('footer', footerOf(s).id, 'showLogo', false)]).state;
    const pruned = liveShell(own, Object.values(own.pages));
    expect(pruned && headerLogoValue({ ...own, site: { ...own.site, shell: pruned } }, 'fr')?.assetId).toBe('as_mark');
  });

  it('asks for no description of a footer logo beside the site name, shown or read alone', () => {
    const s = showLogo(site());
    const withOwn = applyOperations(s, [setOp('footer', footerOf(s).id, 'logo', { assetId: 'as_light', alt: '' })]).state;
    const footer = footerOf(withOwn);
    const def = withOwn.components[footer.definitionId];
    expect(headerLogoBesideName(withOwn, def, footer.props)).toBe(true);
    expect(logoUndescribed(def, footer.props, 'logo')).toMatch(/read the site name/);
    expect(logoUndescribed(def, { ...footer.props, showSiteName: false }, 'logo')).toMatch(/read the site name/);
    // With no name to read, the logo says what its own text says, and needs a description.
    expect(logoUndescribed(def, { ...footer.props, siteName: '  ' }, 'logo')).toBeUndefined();
  });
});
