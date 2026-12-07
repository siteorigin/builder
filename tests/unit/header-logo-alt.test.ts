/**
 * The shared header's logo beside the site name (#4081): Foundation's header shows the logo decorative there, so the
 * name announces the brand once and the logo's description is never read. Only a logo shown alone names the home link.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AltReview, AssetRecord, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { headerLogo } from '@engine/tree';
import { altStillToCheck } from '@engine/alt-review';
import { unmarkedSource } from '@engine/shipped-copy';
import { headerLogoBesideName, logoUndescribed } from '@shared/header-logo';

const header: OwnerRef = { kind: 'shell', id: 'header' };

/** A library record of this kind. */
const asset = (id: string, kind: 'image' | 'document' = 'image'): AssetRecord =>
  ({
    id,
    name: id,
    file: `static/assets/${id}.${kind === 'image' ? 'png' : 'pdf'}`,
    mime: kind === 'image' ? 'image/png' : 'application/pdf',
    bytes: 10,
    ...(kind === 'image' ? { width: 80, height: 40 } : {}),
    hash: id,
    kind,
    createdAt: '2026-01-01T00:00:00.000Z'
  }) as AssetRecord;

/** A business site whose shared header shows a logo with no description, beside its name. */
function withLogo(): { s: ProjectState; nodeId: string } {
  const s = createStarterState('business', 'Test Studio', false);
  s.assets.assets.as_mark = asset('as_mark');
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

  it('reads a name and a switch left to their defaults as the name shown', () => {
    const { s, nodeId } = withLogo();
    const props = (s.site.shell.header.nodes[nodeId] as { props: Record<string, unknown> }).props;
    delete props.siteName;
    delete props.showSiteName;
    expect(logoAltWarnings(s, nodeId)).toEqual([]);
  });

  it('reads Foundation’s header as a publication carries it, its editor markers taken out', () => {
    const { s, nodeId } = withLogo();
    const def = s.components[(s.site.shell.header.nodes[nodeId] as { definitionId: string }).definitionId];
    expect(unmarkedSource(def.source!)).not.toBe(def.source);
    def.source = unmarkedSource(def.source!);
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
    const shellAlt = (st: ProjectState) =>
      validateState(st)
        .filter((d) => d.code === 'ALT_MISSING' && d.owner?.kind === 'shell')
        .map((d) => d.nodeId);
    expect(shellAlt(s)).toEqual([]);
    expect(shellAlt(set(s, french, 'showSiteName', false))).toEqual([french]);
    expect(shellAlt(set(s, english, 'showSiteName', false))).toEqual([english]);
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
    // A document where the logo goes shows no picture either.
    s.assets.assets.as_menu = asset('as_menu', 'document');
    expect(headerLogoBesideName(s, def, { ...node.props, logo: { assetId: 'as_menu', alt: '' } })).toBe(false);
    // A picture the library no longer has (deleted outside Builder) is said to be missing, as anywhere else.
    delete s.assets.assets.as_mark;
    expect(headerLogoBesideName(s, def, node.props)).toBe(false);
    expect(validateState(s).some((d) => d.code === 'ASSET_MISSING' && d.nodeId === nodeId)).toBe(true);
  });

  it('gives the Inspector’s logo card why a picture in it needs no description, while the name shows beside it', () => {
    const { s, nodeId } = withLogo();
    const node = s.site.shell.header.nodes[nodeId] as { definitionId: string; props: Record<string, unknown> };
    const def = s.components[node.definitionId];
    expect(logoUndescribed(def, node.props, 'logo')).toMatch(/needs no description/);
    // Said of any picture chosen there, the one still being imported too: the card shows it only with a picture.
    expect(logoUndescribed(def, { ...node.props, logo: { assetId: null, alt: '' } }, 'logo')).toMatch(/needs no description/);
    expect(logoUndescribed(def, { ...node.props, showSiteName: false }, 'logo')).toBeUndefined();
    expect(logoUndescribed(def, { ...node.props, siteName: ' ' }, 'logo')).toBeUndefined();
    expect(logoUndescribed(def, node.props, 'siteName')).toBeUndefined();
  });

  it('leaves the logo beside the name out of what a replacement in Assets asks to check, and lists it shown alone', () => {
    const { s, nodeId } = withLogo();
    s.assets.assets.as_new = asset('as_new');
    const replace: EditOperation = { type: 'asset.replace', assetId: 'as_mark', withAssetId: 'as_new' };
    const logoRows = (review: unknown) => ((review ?? []) as AltReview[]).filter((r) => 'nodeId' in r && r.nodeId === nodeId);
    const beside = applyOperations(s, [replace]);
    expect(logoRows(beside.results[0].altReview)).toEqual([]);
    const alone = applyOperations(set(s, nodeId, 'showSiteName', false), [replace]);
    const rows = logoRows(alone.results[0].altReview);
    expect(rows).toEqual([{ owner: header, nodeId, path: ['props', 'logo'], reason: 'missing', alt: '' }]);
    expect(altStillToCheck(alone.state, 'as_new', rows)).toEqual(rows);
    // Listed while it showed alone, it drops out once the name shows beside it, as a decorative one does.
    expect(altStillToCheck(set(alone.state, nodeId, 'showSiteName', true), 'as_new', rows)).toEqual([]);
  });
});
