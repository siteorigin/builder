/**
 * Fonts the site names that it has no font for (#2204): a component imported from a project whose own font stayed
 * there keeps naming it, and Project health says so for as long as it does, not only in the import's toast.
 */
import { describe, expect, it } from 'vitest';
import type { ElementNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';

const warnings = (s: ProjectState) => validateState(s).filter((d) => d.code === 'FONT_FAMILY_MISSING');
const KESTREL = "'Kestrel Folio', Georgia, serif";

const kestrelFile = (id: string) => ({
  type: 'asset.add' as const,
  asset: {
    id,
    name: 'Kestrel Folio',
    file: `static/assets/kestrel-${id.replace(/_/g, '-')}-1a2b3c4d.woff2`,
    mime: 'font/woff2',
    bytes: 1000,
    hash: `hash-${id}`,
    kind: 'font' as const,
    createdAt: '2026-01-01T00:00:00.000Z',
    font: { family: 'kestrel folio', weight: '400', style: 'normal' as const }
  }
});

/** A site with a "Suite card" whose heading is set in Kestrel Folio, as one imported from a studio's project lands. */
function suiteSite(placements: number) {
  const base = createStarterState('blank', 'Client', false);
  const owner = { kind: 'page' as const, id: base.site.homePageId };
  const made = applyOperations(base, [
    {
      type: 'component.upsert',
      name: 'Suite card',
      properties: {},
      nodes: [
        { kind: 'element', id: 'root', children: ['t'] },
        { kind: 'text', id: 't', tag: 'h3', text: 'Suite', styles: { base: { fontFamily: 'Georgia, serif' } } }
      ]
    } as never,
    { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }
  ]);
  const defId = made.results[0].definitionId as string;
  const section = made.results[1].nodeId as string;
  const state = placements
    ? applyOperations(
        made.state,
        Array.from({ length: placements }, () => ({
          type: 'node.insert' as const,
          owner,
          parentId: section,
          slot: 'content',
          definitionId: defId
        }))
      ).state
    : made.state;
  // Landed as an import lands it: the studio's font, which this project has no file for.
  const def = state.components[defId];
  const heading = Object.values(def.tree!.nodes).find((n) => n.kind === 'text') as unknown as ElementNode & {
    styles: { base: Record<string, unknown> };
  };
  heading.styles.base.fontFamily = KESTREL;
  return { state, defId, owner };
}

describe('fonts the site has no font for in Project health (#2204)', () => {
  it('names a placed component that uses one, once however often it is placed', () => {
    const { state, defId } = suiteSite(3);
    expect(warnings(state)).toEqual([
      expect.objectContaining({
        severity: 'warning',
        owner: { kind: 'component', id: defId },
        message:
          'Suite card uses the font “Kestrel Folio”, which this project doesn’t have, so visitors see a fallback font instead. Add the font file in Assets → Fonts, or choose another font.'
      })
    ]);
  });

  it('says nothing of a component placed nowhere, nor of a font the site has', () => {
    expect(warnings(suiteSite(0).state)).toEqual([]);
    const { state } = suiteSite(1);
    // Added in Assets → Fonts, in any case: the warning goes.
    expect(warnings(applyOperations(state, [kestrelFile('f_kestrel')]).state)).toEqual([]);
    // Changed to a system font: the warning goes too.
    const def = Object.values(state.components).find((d) => d.name === 'Suite card')!;
    const heading = Object.values(def.tree!.nodes).find((n) => n.kind === 'text') as unknown as {
      styles: { base: Record<string, unknown> };
    };
    heading.styles.base.fontFamily = 'Georgia, serif';
    expect(warnings(state)).toEqual([]);
  });

  it('names a site style whose font the site has no font for', () => {
    const { state } = suiteSite(0);
    state.tokens.custom.push({ id: 'font.custom-kestrel', label: 'Kestrel', group: 'font', value: KESTREL });
    state.tokens.custom.push({
      id: 'text.custom-lead',
      label: 'Lead',
      group: 'text',
      value: { family: KESTREL, size: '1.25rem' }
    } as never);
    expect(warnings(state).map((d) => d.message)).toEqual([
      'The site style “Kestrel” uses the font “Kestrel Folio”, which this project doesn’t have, so visitors see a fallback font instead. Add the font file in Assets → Fonts, or choose another font.',
      'The site style “Lead” uses the font “Kestrel Folio”, which this project doesn’t have, so visitors see a fallback font instead. Add the font file in Assets → Fonts, or choose another font.'
    ]);
  });

  it('says nothing of a text style that takes the font of the text around it', () => {
    const { state } = suiteSite(0);
    // Foundation's Heading 4 does, as the theme has it and as a site sets it.
    expect(state.tokens.overrides['text.h4']).toBeUndefined();
    const set = applyOperations(state, [{ type: 'token.set', tokenId: 'text.h4', value: { family: 'inherit', size: '1.25rem' } }]).state;
    for (const s of [state, set]) expect(warnings(s).filter((d) => d.site?.startsWith('token:text.h4'))).toEqual([]);
  });

  it('names an element on a page set in one', () => {
    const { state, owner } = suiteSite(0);
    const page = state.pages[owner.id];
    const section = Object.values(page.nodes).find((n) => n.kind === 'instance')!;
    (section as unknown as { styles?: Record<string, Record<string, unknown>> }).styles = { base: { fontFamily: '"Kestrel Folio"' } };
    expect(warnings(state)).toEqual([
      expect.objectContaining({ owner, message: expect.stringMatching(/^Home uses the font “Kestrel Folio”/) })
    ]);
  });
});
