/**
 * The site's CSS variables as the code component reference lists them (#4121): the theme's and the project's own
 * tokens, a text style as one variable per metric, grouped as Site styles groups them, then the variables the theme's
 * stylesheet sets beside them. Exactly the names the code check lets a project's own component read without a
 * fallback (projectTokenVars in main/codecheck.ts).
 */
import type { ProjectState, TokenGroup } from '@shared/types';
import { tokenVarNames } from '@shared/styles';
import { effectiveTokens } from '@engine/effective-tokens';
import { getTheme } from '@catalogue/index';
import { themeTokenVars } from '@catalogue/token-reads';

const GROUPS: ReadonlyArray<[TokenGroup, string]> = [
  ['color', 'Colors'],
  ['font', 'Fonts'],
  ['text', 'Text styles'],
  ['space', 'Spacing'],
  ['container', 'Containers'],
  ['radius', 'Corner radius'],
  ['shadow', 'Shadows'],
  ['border', 'Borders']
];

export interface TokenVarGroup {
  label: string;
  vars: string[];
  /** Set by the theme's stylesheet, which may set a variable only inside its own elements rather than on the page. */
  scoped?: boolean;
}

/** The site's variables by group, each group in its tokens' order; groups with none are left out. */
export function codeTokenGroups(state: ProjectState): TokenVarGroup[] {
  const tokens = effectiveTokens(state);
  const out: TokenVarGroup[] = [];
  const listed = new Set<string>();
  for (const [group, label] of GROUPS) {
    const vars = [...tokenVarNames(tokens.filter((t) => t.group === group))];
    vars.forEach((v) => listed.add(v));
    if (vars.length) out.push({ label, vars });
  }
  const theme = getTheme(state.site.themeId);
  const rest = [...themeTokenVars(tokens, theme.baseCss)].filter((v) => !listed.has(v));
  if (rest.length) out.push({ label: 'Theme stylesheet', vars: rest, scoped: true });
  return out;
}
