/**
 * The site grid (#4899): Foundation's column count and the gutter between its columns are core tokens a site writes on
 * its root; Site styles sets the count to a whole number of columns and the gutter to a size of its own or a spacing
 * size it follows; the count is never a size anywhere a size is chosen, while the gutter is a spacing size everywhere.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState, TokenDef } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { CORE_TOKEN_IDS } from '@catalogue/pack';
import { getTheme } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { STYLES_DIR, generateProject } from '@generator/index';
import { effectiveTokens } from '@engine/effective-tokens';
import { menuTokens, validateStyleValue } from '@shared/styles';
import { GRID_COLUMNS, GRID_GUTTER, gridColumnsError, gridColumnsValue, isGroupValue, namedInGroup } from '@shared/site-grid';
import { packTokenProblems } from '../../src/main/packs/build';
import { groupTokens, hintNames, spacingUnchanged } from '../../src/renderer/src/lib/spacing-drag';
import { normalizeTokenRef } from '@engine/values';

const site = () => createStarterState('blank', 'Grid Studio', false);
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const section = (s: ProjectState) => {
  const placed = apply(s, [{ type: 'node.insert', owner: owner(s), componentId: 'layout.section' }]);
  return { state: placed, id: placed.pages[placed.site.homePageId].rootIds.at(-1)! };
};

/** The declarations a site's tokens.css writes on its root, by custom property. */
function rootVars(state: ProjectState): Map<string, string> {
  const css = generateProject(state).get(`${STYLES_DIR}/tokens.css`) ?? '';
  const block = /:root \{([^}]*)\}/.exec(css)?.[1] ?? '';
  return new Map([...block.matchAll(/^\s*(--[\w-]+):\s*(.*);$/gm)].map((m) => [m[1], m[2]]));
}

describe('the site grid’s tokens', () => {
  it('are core tokens Foundation defines, written on the site root', () => {
    expect(CORE_TOKEN_IDS).toEqual(expect.arrayContaining([GRID_COLUMNS, GRID_GUTTER]));
    const tokens = getTheme('foundation').tokens;
    expect(tokens.find((t) => t.id === GRID_COLUMNS)).toMatchObject({ group: 'container', value: '12' });
    expect(tokens.find((t) => t.id === GRID_GUTTER)).toMatchObject({ group: 'space', value: { token: 'space.lg' } });
    const vars = rootVars(site());
    expect(vars.get('--so-grid-columns')).toBe('12');
    expect(vars.get('--so-grid-gutter')).toBe('var(--so-space-lg)');
    expect(vars.get('--so-space-lg')).toBe('24px');
    // The page margin is its own space, as it was.
    expect(vars.get('--so-container-gutter')).toBe('clamp(1.25rem, 0.8rem + 2.4vw, 2.5rem)');
  });

  it('are required of every bundled theme', () => {
    const foundation = getTheme('foundation');
    const without = foundation.tokens.filter((t) => t.id !== GRID_COLUMNS && t.id !== GRID_GUTTER);
    expect(packTokenProblems({ ...foundation, tokens: without })).toEqual([
      'The theme defines no grid.columns token, which every theme must (CORE_TOKEN_IDS).',
      'The theme defines no grid.gutter token, which every theme must (CORE_TOKEN_IDS).'
    ]);
    expect(packTokenProblems(foundation)).toEqual([]);
  });
});

describe('a column count', () => {
  it('is a whole number from 1 to 24, kept in one spelling', () => {
    expect(['1', '8', ' 12 ', '024', 24].map(gridColumnsValue)).toEqual(['1', '8', '12', '24', '24']);
    for (const bad of ['0', '25', '8.5', '12px', '-3', '', 'twelve', '1e1', null, { token: 'space.lg' }, 7.5])
      expect(gridColumnsValue(bad), String(bad)).toBeNull();
    expect(gridColumnsError('25')).toBe('"25" is not a column count for Grid columns. Use a whole number from 1 to 24, such as 12.');
    expect(gridColumnsError('')).toBe('Grid columns needs a column count. Use a whole number from 1 to 24, such as 12.');
    expect(gridColumnsError('6')).toBeNull();
  });
});

describe('Site styles’ grid', () => {
  it('sets the count to a whole number, written on the root, and back to the theme’s', () => {
    let s = apply(site(), [{ type: 'token.set', tokenId: GRID_COLUMNS, value: '8' }]);
    expect(s.tokens.overrides[GRID_COLUMNS]).toBe('8');
    expect(rootVars(s).get('--so-grid-columns')).toBe('8');
    s = apply(s, [{ type: 'token.set', tokenId: GRID_COLUMNS, value: 16 }]);
    expect(s.tokens.overrides[GRID_COLUMNS]).toBe('16');
    s = apply(s, [{ type: 'token.set', tokenId: GRID_COLUMNS, value: null }]);
    expect(Object.hasOwn(s.tokens.overrides, GRID_COLUMNS)).toBe(false);
    expect(rootVars(s).get('--so-grid-columns')).toBe('12');
  });

  it.each([['0'], ['25'], ['8.5'], ['8px'], ['clamp(4, 2vw, 12)']])('refuses %s columns, saying what it takes', (value) => {
    expect(() => apply(site(), [{ type: 'token.set', tokenId: GRID_COLUMNS, value }])).toThrow(/Use a whole number from 1 to 24/);
  });

  it('never links the count to a size, or a size to the count', () => {
    expect(() => apply(site(), [{ type: 'token.set', tokenId: GRID_COLUMNS, value: { token: 'container.content' } }])).toThrow(
      /takes a count of its own/
    );
    const made = apply(site(), [{ type: 'token.create', group: 'container', label: 'Narrow', value: '640px' }]);
    const own = made.tokens.custom[0].id;
    expect(() => apply(made, [{ type: 'token.set', tokenId: own, value: { token: GRID_COLUMNS } }])).toThrow(/the site's column count/);
    expect(() => apply(made, [{ type: 'token.replace', tokenId: own, withTokenId: GRID_COLUMNS }])).toThrow(/the site's column count/);
    expect(() => apply(made, [{ type: 'token.replace', tokenId: GRID_COLUMNS, withTokenId: own }])).toThrow(/the site's column count/);
  });

  it('sets the gutter to a size of its own, or back to following a spacing size, the page margin unchanged', () => {
    let s = apply(site(), [{ type: 'token.set', tokenId: GRID_GUTTER, value: '32px' }]);
    expect(rootVars(s).get('--so-grid-gutter')).toBe('32px');
    expect(rootVars(s).get('--so-container-gutter')).toBe('clamp(1.25rem, 0.8rem + 2.4vw, 2.5rem)');
    s = apply(s, [{ type: 'token.set', tokenId: GRID_GUTTER, value: { token: 'space.xl' } }]);
    expect(rootVars(s).get('--so-grid-gutter')).toBe('var(--so-space-xl)');
    // Following Large spacing, it moves with it.
    s = apply(site(), [{ type: 'token.set', tokenId: 'space.lg', value: '28px' }]);
    expect(effectiveTokens(s).find((t) => t.id === GRID_GUTTER)!.value).toEqual({ token: 'space.lg' });
    expect(rootVars(s).get('--so-grid-gutter')).toBe('var(--so-space-lg)');
  });
});

describe('a size that follows the count', () => {
  it('is reported when a hand edit makes one, and no style can follow it on through that size', () => {
    const s = site();
    s.tokens.overrides['container.content'] = { token: GRID_COLUMNS };
    expect(validateState(s).map((d) => d.message)).toContain(
      'The site style "container.content" refers to "grid.columns", the site\'s column count, which is a number of columns, not a size.'
    );
    const made = apply(site(), [{ type: 'token.create', group: 'container', label: 'Narrow', value: '640px' }]);
    made.tokens.overrides['container.content'] = { token: GRID_COLUMNS };
    const own = made.tokens.custom[0].id;
    expect(() => apply(made, [{ type: 'token.set', tokenId: own, value: { token: 'container.content' } }])).toThrow(
      /follows "Grid columns", the site's column count/
    );
  });

  it('is reported when tokens.json gives the count no whole number of columns', () => {
    for (const bad of ['30', '12px', { token: 'container.content' }, { token: 'color.brand', family: 'sans-serif' }]) {
      const s = site();
      s.tokens.overrides[GRID_COLUMNS] = bad;
      expect(validateState(s).find((d) => d.code === 'TOKEN_GROUP')?.message, JSON.stringify(bad)).toMatch(
        /column count.*Set it in Site styles, Layout, Grid\./
      );
    }
    const s = site();
    s.tokens.overrides[GRID_COLUMNS] = '8';
    expect(validateState(s).filter((d) => d.code === 'TOKEN_GROUP')).toEqual([]);
  });

  it('is never a component property’s width, even one kept from before', () => {
    const s = site();
    expect(() => normalizeTokenRef('container', { token: GRID_COLUMNS }, s, 'Width', { token: GRID_COLUMNS })).toThrow(
      /the site's column count, not a container size/
    );
    expect(normalizeTokenRef('container', { token: 'container.reading' }, s, 'Width')).toEqual({ token: 'container.reading' });
  });
});

describe('where sizes are chosen', () => {
  const tokens = () => effectiveTokens(site());

  it('offers the gutter as a spacing size and takes it as one', () => {
    expect(menuTokens(tokens(), 'space').map((t) => t.id)).toContain(GRID_GUTTER);
    expect(validateStyleValue('gap', { token: GRID_GUTTER })).toBeNull();
    expect(validateStyleValue('paddingBlock', { token: GRID_GUTTER })).toBeNull();
    expect(namedInGroup(GRID_GUTTER, 'space')).toBe(true);
    const { state, id } = section(site());
    const s = apply(state, [
      {
        type: 'node.setStyle',
        owner: owner(state),
        nodeId: id,
        partId: 'root',
        scope: 'base',
        property: 'gap',
        value: { token: GRID_GUTTER }
      }
    ]);
    expect(validateState(s).filter((d) => d.code === 'TOKEN_GROUP')).toEqual([]);
  });

  it('never offers or takes the count as a size', () => {
    const all = tokens();
    expect(menuTokens(all, ['container', 'space']).map((t) => t.id)).not.toContain(GRID_COLUMNS);
    expect(menuTokens(all, 'container').map((t) => t.id)).not.toContain(GRID_COLUMNS);
    expect(validateStyleValue('maxWidth', { token: GRID_COLUMNS })).toMatch(/needs a container or space token/);
    expect(namedInGroup(GRID_COLUMNS, 'container')).toBe(false);
    const count = all.find((t) => t.id === GRID_COLUMNS) as TokenDef;
    expect(isGroupValue(count, 'container')).toBe(false);
    expect(groupTokens(site(), 'container').map((t) => t.token)).not.toContain(GRID_COLUMNS);
    // Nor is the gutter a step a drag snaps to: it would stand beside Large spacing, which it follows. A gap that
    // follows it keeps it through a drag let go where it began, and the hint names it.
    expect(spacingUnchanged({ token: GRID_GUTTER }, { token: 'space.lg' }, 24, 24)).toBe(true);
    expect(spacingUnchanged({ token: GRID_GUTTER }, { token: 'space.xl' }, 32, 24)).toBe(false);
    expect(spacingUnchanged({ token: GRID_GUTTER }, '24px', 24, 24)).toBe(false);
    // Any other style a drag moves off, even to one the same size here, is saved: they can differ at other widths.
    expect(spacingUnchanged({ token: 'space.md' }, { token: 'space.lg' }, 24, 24)).toBe(false);
    expect(hintNames(site()).find((n) => n.token === GRID_GUTTER)?.label).toBe('Grid gutter');
    expect(hintNames(site()).some((n) => n.token === GRID_COLUMNS)).toBe(false);
    expect(groupTokens(site(), 'space').map((t) => t.token)).not.toContain(GRID_GUTTER);
    const { state, id } = section(site());
    const setMaxWidth = {
      type: 'node.setStyle',
      owner: owner(state),
      nodeId: id,
      partId: 'root',
      scope: 'base',
      property: 'maxWidth'
    } as const;
    expect(() => apply(state, [{ ...setMaxWidth, value: { token: GRID_COLUMNS } }])).toThrow(/needs a container or space token/);
    // A style that names it all the same (a hand edit) is reported.
    const s = apply(state, [{ ...setMaxWidth, value: { token: 'container.reading' } }]);
    const node = s.pages[s.site.homePageId].nodes[id] as InstanceNode;
    node.overrides!.root.base!.maxWidth = { token: GRID_COLUMNS };
    expect(validateState(s).find((d) => d.code === 'TOKEN_GROUP')?.message).toMatch(/the site's column count "grid\.columns"/);
  });
});
