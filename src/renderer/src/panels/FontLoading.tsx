import './FontFallbacks.css';
import { useId } from 'react';
import type { FontDisplay, ProjectState } from '@shared/types';
import { FONT_DISPLAY_CHOICES, FONT_DISPLAYS, fontDisplayFor, fontDisplayKey, isFontDisplay, projectFontFamilies } from '@shared/fonts';
import { installedFonts } from '@catalogue/fonts';
import { DisclosureMark } from '../components/Disclosure';
import { usePreviewStack, useThemeFontAliases } from '../lib/editor-fonts';

/** A web font family the site has: its CSS family, the name a person knows it by, and where it comes from. */
interface WebFamily {
  family: string;
  name: string;
  from: 'theme' | 'imported';
}

/** The site's web font families, by name: the project's own first where one shares a theme font's family. */
function webFontFamilies(state: ProjectState): WebFamily[] {
  const out = new Map<string, WebFamily>();
  for (const f of projectFontFamilies(state)) out.set(fontDisplayKey(f.family), { family: f.family, name: f.family, from: 'imported' });
  for (const f of installedFonts(state)) {
    const key = fontDisplayKey(f.family);
    if (!out.has(key)) out.set(key, { family: f.family, name: f.name, from: 'theme' });
  }
  return [...out.values()].sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1));
}

/**
 * How each of the site's web fonts loads for visitors (CSS font-display, #4528), one choice per family, with what each
 * choice means for what visitors see. Kept folded: most sites never need it.
 */
export function FontLoading({
  state,
  onChoose
}: {
  state: ProjectState;
  onChoose: (family: string, name: string, display: FontDisplay) => unknown;
}) {
  const id = useId();
  const families = webFontFamilies(state);
  const shown = usePreviewStack();
  const themeAlias = useThemeFontAliases(families.filter((f) => f.from === 'theme').map((f) => f.family));
  if (!families.length) return null;
  const changed = families.filter((f) => fontDisplayFor(state.tokens, f.family) !== 'swap').length;
  return (
    <details className="font-loading">
      <summary>
        <DisclosureMark />
        <span className="font-fallbacks-title">Font loading</span>
        <span className="font-fallbacks-summary muted">
          {changed ? `${changed} of ${families.length} fonts load their own way` : 'Text shows at once, then switches'}
        </span>
      </summary>
      <p className="font-fallbacks-note muted">
        What visitors see while a font downloads. Each choice applies to every page that uses the font.
      </p>
      <ul className="font-loading-list">
        {families.map((f, i) => {
          const display = fontDisplayFor(state.tokens, f.family);
          const selectId = `${id}-${i}`;
          const face = f.from === 'imported' ? shown(`'${f.family}'`) : (themeAlias(f.family) ?? `'${f.family}'`);
          return (
            <li className="font-loading-row" key={f.family}>
              <label className="font-loading-name" htmlFor={selectId} style={{ fontFamily: face }}>
                {f.name}
              </label>
              <select
                id={selectId}
                className="select sm"
                value={display}
                aria-describedby={`${selectId}-says`}
                onChange={(e) => {
                  if (isFontDisplay(e.target.value)) onChoose(f.family, f.name, e.target.value);
                }}
              >
                {FONT_DISPLAYS.map((d) => (
                  <option key={d} value={d}>
                    {FONT_DISPLAY_CHOICES[d].label}
                    {d === 'swap' ? ' (default)' : ''}
                  </option>
                ))}
              </select>
              <p className="font-loading-says muted" id={`${selectId}-says`}>
                {FONT_DISPLAY_CHOICES[display].description}
              </p>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
