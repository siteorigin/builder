/**
 * The review of styles laid over the site (engine/style-preset.ts): what changes, what is added, the site-wide choices,
 * and what this site can't take and why. Saved styles (PersonalStyles.tsx, #5312) and imported design tokens
 * (TokenImport.tsx, #5371) both show it before they apply.
 */
import { useId, type ReactNode } from 'react';
import type { ElementDefault, TokenValue } from '@shared/types';
import type { PresetChange, PresetPlan, PresetSetting } from '@engine/style-preset';
import { FONT_DISPLAY_CHOICES } from '@shared/fonts';
import { ELEMENT_DEFAULT_LABELS } from '@shared/element-defaults';
import { describe as describeMotion } from './SiteMotion';
import './PersonalStyles.css';

const PALETTES: Record<string, string> = {
  single: 'One palette',
  system: 'A dark palette that follows the device',
  toggle: 'A dark palette with a Light/Dark switch'
};

/** A style's value as the review says it: a text style by its font and size, a link by the style it follows. */
function valueText(v: TokenValue | null): string | null {
  if (v === null) return null;
  if (typeof v === 'string') return v;
  if ('token' in v) return v.token;
  const family = String(v.family ?? '')
    .split(',')[0]
    .replace(/["']/g, '')
    .trim();
  return `${family || 'Inherited font'}, ${v.size}, weight ${v.weight}, line height ${v.lineHeight}, letter spacing ${v.tracking}`;
}

function Value({ v, color }: { v: TokenValue | null; color: boolean }) {
  const text = valueText(v);
  if (text === null) return <span className="ps-none">none</span>;
  return (
    <>
      {color && <span className="ps-swatch" style={{ background: text }} aria-hidden="true" />}
      <span className="mono">{text}</span>
    </>
  );
}

function ChangeRow({ change }: { change: PresetChange }) {
  return (
    <li className="ps-row" data-preset-change={`${change.scheme}:${change.id}`}>
      <span className="ps-name">
        {change.label}
        {change.scheme === 'dark' && <span className="badge">Dark</span>}
      </span>
      <span className="ps-values">
        <Value v={change.before} color={change.group === 'color'} />
        <span aria-label="becomes"> → </span>
        <Value v={change.after} color={change.group === 'color'} />
      </span>
    </li>
  );
}

/** An element's default as the review says it: what it sets, a link by the style it follows, as the rest of the review names links. */
function elementText(d: ElementDefault | undefined): string {
  const parts = [
    d?.textStyle && `text style ${d.textStyle.token}`,
    d?.color && `color ${d.color.token}`,
    d?.underline && (d.underline === 'hover' ? 'underlined on hover' : 'always underlined'),
    d?.focus && 'strong focus ring'
  ].filter((x): x is string => !!x);
  return parts.length ? parts.join(', ') : 'The theme’s';
}

function settingRow(s: PresetSetting) {
  if (s.kind === 'colorScheme')
    return {
      key: 'scheme',
      name: 'Palettes',
      before: PALETTES[s.before ?? 'single'],
      after: PALETTES[s.after ?? 'single']
    };
  if (s.kind === 'motion')
    return {
      key: 'motion',
      name: 'Motion',
      before: s.before ? describeMotion(s.before) : 'The theme’s',
      after: s.after ? describeMotion(s.after) : 'The theme’s'
    };
  if (s.kind === 'elementDefault')
    return { key: `element:${s.tag}`, name: ELEMENT_DEFAULT_LABELS[s.tag], before: elementText(s.before), after: elementText(s.after) };
  return {
    key: `font:${s.family}`,
    name: `${s.family} loading`,
    before: FONT_DISPLAY_CHOICES[s.before as keyof typeof FONT_DISPLAY_CHOICES]?.label ?? s.before,
    after: FONT_DISPLAY_CHOICES[s.after as keyof typeof FONT_DISPLAY_CHOICES]?.label ?? s.after
  };
}

/**
 * What laying styles over the site does (engine/style-preset.ts), as a review lists it: the styles that change, the
 * author's own added, the site-wide choices, and what this site can't take and why. Saved styles and imported design
 * tokens (TokenImport.tsx) both show it. `children` come first.
 */
export function PlanReview({
  plan,
  testId,
  pathOf,
  children
}: {
  plan: PresetPlan;
  testId: string;
  /** Where a style came from, said beside it when it is left out: a tokens file's path for it. */
  pathOf?: (id: string) => string | undefined;
  children?: ReactNode;
}) {
  const uid = useId();
  const changes = plan.changes;
  return (
    <div className="ps-review" data-testid={testId}>
      {children}
      {!plan.changed && (
        <p className="ps-note" role="status">
          {plan.skipped.length
            ? 'Nothing to apply: this site already has the styles it can take, and the rest are left out.'
            : 'Nothing to apply: this site already has these styles.'}
        </p>
      )}
      {changes.length > 0 && (
        <section aria-labelledby={`${uid}-changes`}>
          <h3 id={`${uid}-changes`}>Styles that change</h3>
          <ul className="ps-list">
            {changes.map((c) => (
              <ChangeRow key={`${c.scheme}:${c.id}`} change={c} />
            ))}
          </ul>
        </section>
      )}
      {plan.added.length > 0 && (
        <section aria-labelledby={`${uid}-added`}>
          <h3 id={`${uid}-added`}>Your styles added</h3>
          <ul className="ps-list">
            {plan.added.map((a) => (
              <li key={a.id} className="ps-row" data-preset-added={a.id}>
                <span className="ps-name">
                  {a.label}
                  {a.savedAs && <span className="ps-why">as a new style beside this site’s own</span>}
                </span>
                <span className="ps-values">
                  <Value v={a.value} color={a.group === 'color'} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {plan.settings.length > 0 && (
        <section aria-labelledby={`${uid}-settings`}>
          <h3 id={`${uid}-settings`}>Site-wide choices</h3>
          <ul className="ps-list">
            {plan.settings.map(settingRow).map((r) => (
              <li key={r.key} className="ps-row" data-preset-setting={r.key}>
                <span className="ps-name">{r.name}</span>
                <span className="ps-values">
                  {r.before}
                  <span aria-label="becomes"> → </span>
                  {r.after}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {plan.reused.length > 0 && <p className="ps-note">Already here: {plan.reused.map((r) => `“${r.label}”`).join(', ')}.</p>}
      {plan.skipped.length > 0 && (
        <section aria-labelledby={`${uid}-skipped`}>
          <h3 id={`${uid}-skipped`}>Left out</h3>
          <ul className="ps-list">
            {plan.skipped.map((s) => (
              <li key={`${s.scheme ?? 'light'}:${s.id}`} className="ps-row ps-skipped" data-preset-skipped={s.id}>
                <span className="ps-name">
                  {s.label}
                  {s.scheme === 'dark' && <span className="badge">Dark</span>}
                  {pathOf?.(s.id) && <span className="ps-why mono">{pathOf(s.id)}</span>}
                </span>
                <span className="ps-why">{s.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
