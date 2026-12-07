/**
 * The site's variables the code component reference lists (#4121): every one the code check lets a project's own
 * component read, grouped, a text style as one per metric.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { codeTokenGroups } from '../../src/renderer/src/lib/code-reference';
import { projectTokenVars } from '../../src/main/codecheck';

describe('codeTokenGroups', () => {
  it('lists every variable the code check knows, each once, the starter’s among them', () => {
    const state = createStarterState('blank', 'Reference', false);
    const groups = codeTokenGroups(state);
    const listed = groups.flatMap((g) => g.vars);
    expect(new Set(listed).size).toBe(listed.length);
    expect(new Set(listed)).toEqual(projectTokenVars(state));
    const text = groups.find((g) => g.label === 'Text styles')!.vars;
    expect(text).toEqual(expect.arrayContaining(['--so-text-h2-family', '--so-text-h2-size']));
    expect(groups.find((g) => g.label === 'Spacing')!.vars).toContain('--so-space-section');
    expect(groups.every((g) => g.vars.length > 0)).toBe(true);
  });

  it('lists a token of the project’s own under its group', () => {
    const state = createStarterState('blank', 'Reference', false);
    state.tokens.custom.push({ id: 'color.brand-glow', label: 'Brand glow', group: 'color', value: '#ff00aa' });
    expect(codeTokenGroups(state).find((g) => g.label === 'Colors')!.vars).toContain('--so-color-brand-glow');
  });
});
