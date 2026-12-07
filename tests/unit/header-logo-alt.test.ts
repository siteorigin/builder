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
    expect(logoAltWarnings(alone, nodeId)).toHaveLength(1);
    // Described, it names the home link, and the warning goes.
    expect(logoAltWarnings(set(alone, nodeId, 'logo', { assetId: 'as_mark', alt: 'Test Studio' }), nodeId)).toEqual([]);
  });

  it('asks for one when the name it would show beside is empty', () => {
    const { s, nodeId } = withLogo();
    expect(logoAltWarnings(set(s, nodeId, 'siteName', '   '), nodeId)).toHaveLength(1);
  });
});
