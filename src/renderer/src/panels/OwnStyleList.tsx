import { useId, useMemo } from 'react';
import { RESPONSIVE_SCOPES } from '@shared/responsive-scopes';
import { refLabel } from '@shared/model';
import type { OwnerRef, ProjectState, ResponsiveScope } from '@shared/types';
import { parseStyleScopeKey } from '@shared/types';
import { STYLE_PROP_MAP } from '@shared/styles';
import { declaredTokens } from '@engine/tokens';
import { packsGeneration } from '@catalogue/index';
import { ownStyleChanges, ownStylesWords, type OwnStyleEntry, type OwnStyleRule } from '@engine/own-styles';
import { openEditorDestination } from '../lib/open-destination';
import { getState } from '../store';
import { styleDesignAt } from './inspector/definition-parts';
import { changeLabel } from '../lib/style-copy';
import { Facts } from '../components/ui';

const RESPONSIVE: readonly string[] = RESPONSIVE_SCOPES;

/** What the entry is: the element, or a part of a placement, or one item's part. "Card (item 2) in Pricing". */
export const entryTitle = (e: OwnStyleEntry) =>
  e.partLabel
    ? `${e.partLabel}${e.itemNumber ? ` (item ${e.itemNumber})` : ''} in ${e.label}`
    : e.look
      ? `${e.label} (${e.look.label} look)`
      : e.label;

/** Where a rule applies, in words: "All sizes", "Phone (hover)". */
const whereWords = (r: OwnStyleRule) => {
  const at = parseStyleScopeKey(r.key);
  return at ? changeLabel(at) : r.key;
};

/** The size the Inspector opens at: the one every rule is set for, when they share a screen size. */
function sizeOf(e: OwnStyleEntry): ResponsiveScope | undefined {
  const sizes = new Set(e.rules.map((r) => parseStyleScopeKey(r.key)?.scope));
  const [only] = sizes;
  return sizes.size === 1 && typeof only === 'string' && RESPONSIVE.includes(only) ? (only as ResponsiveScope) : undefined;
}

/** Open the entry where it is, with its part (or its one item) chosen in the Inspector, where it can be reset. */
export function openOwnStyles(e: OwnStyleEntry) {
  const scope = sizeOf(e);
  if (e.look) {
    // A look's rules: the design in Component Studio, in that look, at its first rule's size and state.
    const def = e.owner.kind === 'component' ? getState().snapshot?.state.components[e.owner.id] : undefined;
    const first = parseStyleScopeKey(e.rules[0].key);
    if (def)
      styleDesignAt(
        def,
        e.nodeId,
        { axis: e.look.axis, variant: e.look.variant },
        { scope: first?.scope ?? 'base', ...(first?.state ? { state: first.state } : {}), prop: e.rules[0].prop }
      );
    return;
  }
  openEditorDestination({
    kind: 'style',
    owner: e.owner,
    nodeId: e.nodeId,
    ...(e.partId && e.partId !== 'root' ? { partId: e.partId } : {}),
    ...(e.itemId !== undefined ? { itemId: e.itemId } : {}),
    ...(scope ? { scope } : {})
  });
}

const ownerKey = (o: OwnerRef) => `${o.kind}:${o.id}`;

/**
 * Elements with their own styles (#4083): every element across the site's pages, its shared header and footer, its
 * collection layouts and its own component designs that keeps style values of its own, with which, each told apart
 * as a site style or a custom value, which a change to Site styles passes by. Each opens its element where it is,
 * with the part chosen in the Inspector. Worked out only while `active` (its tab is shown).
 */
export function OwnStyleList({ state, active }: { state: ProjectState; active: boolean }) {
  const titleId = useId();
  // Packs replaced (a development theme reloaded) change what a design is compared with and which site styles there are.
  const packs = packsGeneration();
  const entries = useMemo(() => (active ? ownStyleChanges(state, refLabel) : []), [state, active, packs]);
  const tokenLabels = useMemo(() => new Map(declaredTokens(state).map((t) => [t.id, t.label])), [state, packs]);
  const groups = useMemo(() => {
    const out = new Map<string, { label: string; entries: OwnStyleEntry[] }>();
    for (const e of entries) {
      const k = ownerKey(e.owner);
      const g = out.get(k) ?? { label: e.ownerLabel, entries: [] };
      g.entries.push(e);
      out.set(k, g);
    }
    return [...out.entries()];
  }, [entries]);
  if (!active) return null;
  const source = (r: OwnStyleRule) =>
    r.source === 'token'
      ? `Follows ${tokenLabels.get(r.token!) ?? r.token}`
      : r.source === 'prop'
        ? 'Follows the component’s site style'
        : r.source === 'removed'
          ? 'Taken away'
          : 'Custom value';
  return (
    <section className="ss-own" aria-labelledby={titleId}>
      <div className="ss-group-label" id={titleId}>
        Elements with their own styles
      </div>
      <p className="ss-custom-intro">
        {entries.length
          ? 'These keep their values when site styles change. A custom value never follows them; open an element to reset it.'
          : 'No element sets style values of its own: every element follows the site styles it started with.'}
      </p>
      {groups.map(([k, g]) => (
        <div className="ss-own-group" key={k} role="group" aria-label={g.label}>
          <div className="ss-own-place">{g.label}</div>
          <ul className="ss-own-list">
            {g.entries.map((e) => (
              <li
                className="ss-own-row"
                key={`${e.nodeId}:${e.partId ?? ''}:${e.itemId ?? ''}:${e.look ? `${e.look.axis}=${e.look.variant}` : ''}`}
                data-own-node={e.nodeId}
                data-own-part={e.partId}
                data-own-item={e.itemId}
              >
                <button type="button" className="ss-own-open" onClick={() => openOwnStyles(e)}>
                  <span className="ss-own-name">{entryTitle(e)}</span>
                  <span className="ss-own-sum">{ownStylesWords(e.rules)}</span>
                </button>
                <ul className="ss-own-rules">
                  {e.rules.map((r) => (
                    <li key={`${r.key}:${r.prop}`} className={`ss-own-rule ${r.source}`}>
                      <Facts>{[STYLE_PROP_MAP[r.prop]?.label ?? r.prop, whereWords(r)]}</Facts>
                      <span className={r.source === 'custom' ? 'badge ss-own-source' : 'ss-own-source'}>{source(r)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
