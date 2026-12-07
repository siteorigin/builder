/**
 * The shared header's logo beside the site name (#4081): Foundation's header shows the logo decorative there, so the
 * name announces the brand once and the logo's description is never read. Only a logo shown alone names the home link.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { headerLogo } from '@engine/tree';
import { headerLogoBesideName } from '@shared/header-logo';

const header: OwnerRef = { kind: 'shell', id: 'header' };

/** A business site whose shared header shows a logo with no description, beside its name. */
function withLogo(): { s: ProjectState; nodeId: string } {
  const s = createStarterState('business', 'Test Studio', false);
  s.assets.assets.as_mark = {
    id: 'as_mark',
    name: 'Mark',
    file: 'static/assets/mark.png',
    mime: 'image/png',
    bytes: 10,
    width: 80,
    height: 40,
    hash: 'x',
    kind: 'image',
    createdAt: '2026-01-01T00:00:00.000Z'
  } as AssetRecord;
  const nodeId = headerLogo(s)!.id;
  return { s: set(s, nodeId, 'logo', { assetId: 'as_mark', alt: '' }), nodeId };
}

function set(s: ProjectState, nodeId: string, prop: string, value: unknown): ProjectState {
  const op: EditOperation = { type: 'instance.setProp', owner: header, nodeId, prop, value };
  return applyOperations(s, [op]).state;
}

const logoAltWarnings = (s: ProjectState, nodeId: string) =>
  validateState(s).filter((d) => d.code === 'ALT_MISSING' && d.owner?.kind === 'shell' && d.nodeId === nodeId);

describe('the shared header’s logo and its description (#4081)', () => {
  it('asks for no description while the site name shows beside the logo', () => {
    const { s, nodeId } = withLogo();
    expect(s.site.shell.header.nodes[nodeId]).toMatchObject({ props: { siteName: 'Test Studio' } });
    expect(logoAltWarnings(s, nodeId)).toEqual([]);
  });

  it('asks for one once the logo shows alone', () => {
    const { s, nodeId } = withLogo();
    const alone = set(s, nodeId, 'showSiteName', false);
    expect(logoAltWarnings(alone, nodeId)).toEqual([expect.objectContaining({ at: { prop: 'logo' } })]);
    // Described, it names the home link, and the warning goes.
    expect(logoAltWarnings(set(alone, nodeId, 'logo', { assetId: 'as_mark', alt: 'Test Studio' }), nodeId)).toEqual([]);
  });

  it('asks for one when the name it would show beside is empty', () => {
    const { s, nodeId } = withLogo();
    expect(logoAltWarnings(set(s, nodeId, 'siteName', '   '), nodeId)).toHaveLength(1);
  });

  it('reads a name left to its default as the name shown', () => {
    const { s, nodeId } = withLogo();
    delete (s.site.shell.header.nodes[nodeId] as { props: Record<string, unknown> }).props.siteName;
    expect(logoAltWarnings(s, nodeId)).toEqual([]);
  });

  it('asks for one in each language’s header that shows the logo alone, and no other', () => {
    const { s: base } = withLogo();
    const s = applyOperations(base, [
      { type: 'page.create', pageId: 'pg_fr', title: 'Équipe', language: 'fr' },
      { type: 'shell.localize', part: 'header', language: 'fr' }
    ]).state;
    const english = headerLogo(s)!.id;
    const french = headerLogo(s, 'fr')!.id;
    expect(french).not.toBe(english);
    const alone = set(s, french, 'showSiteName', false);
    expect(
      validateState(alone)
        .filter((d) => d.code === 'ALT_MISSING' && d.owner?.kind === 'shell')
        .map((d) => d.nodeId)
    ).toEqual([french]);
  });

  it('asks for one from a header whose code is not Foundation’s as it ships', () => {
    const { s, nodeId } = withLogo();
    const node = s.site.shell.header.nodes[nodeId] as { definitionId: string };
    const def = s.components[node.definitionId];
    // A copy made unique keeps the same code, but it is the project's own to change.
    s.components.cmp_mine = { ...structuredClone(def), id: 'cmp_mine', owner: 'project' };
    node.definitionId = 'cmp_mine';
    expect(logoAltWarnings(s, nodeId)).toHaveLength(1);
    // So is the theme's own whose code has been changed.
    node.definitionId = def.id;
    def.source = `${def.source}\n<!-- changed -->`;
    expect(logoAltWarnings(s, nodeId)).toHaveLength(1);
  });

  it('takes a logo, name or switch bound to data as not known to sit beside the name', () => {
    const { s, nodeId } = withLogo();
    const node = s.site.shell.header.nodes[nodeId] as { definitionId: string; props: Record<string, unknown> };
    const def = s.components[node.definitionId];
    expect(headerLogoBesideName(s, def, node.props)).toBe(true);
    expect(headerLogoBesideName(s, def, { ...node.props, logo: { $prop: 'brand' } })).toBe(false);
    expect(headerLogoBesideName(s, def, { ...node.props, siteName: { $prop: 'name' } })).toBe(false);
    expect(headerLogoBesideName(s, def, { ...node.props, showSiteName: { $prop: 'show' } })).toBe(false);
    expect(headerLogoBesideName(s, undefined, node.props)).toBe(false);
  });

  it('takes a logo with no picture as beside nothing, its description kept for the next one', () => {
    const { s, nodeId } = withLogo();
    const node = s.site.shell.header.nodes[nodeId] as { definitionId: string; props: Record<string, unknown> };
    const def = s.components[node.definitionId];
    // Removed, keeping the description it had: the Inspector shows that description, not why it needs none.
    expect(headerLogoBesideName(s, def, { ...node.props, logo: { assetId: null, alt: 'Test Studio' } })).toBe(false);
    // A picture the library no longer has is said to be missing, as anywhere else.
    const gone = set(s, nodeId, 'logo', { assetId: 'as_gone', alt: '' });
    expect(headerLogoBesideName(gone, def, (gone.site.shell.header.nodes[nodeId] as { props: Record<string, unknown> }).props)).toBe(false);
    expect(validateState(gone).some((d) => d.code === 'ASSET_MISSING' && d.nodeId === nodeId)).toBe(true);
  });
});
