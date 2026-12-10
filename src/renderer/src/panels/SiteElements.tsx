/**
 * Site styles' Elements (#5386): the site's default look for its headings, paragraphs, text links and buttons
 * (shared/element-defaults.ts). Each choice links to one of the site's styles, or keeps the theme's own; each is one
 * change, so one Undo takes it back. A colour too faint on the page is said beside it, as Project health says it.
 */
import { TriangleAlert } from 'lucide-react';
import {
  ELEMENT_DEFAULT_TAGS,
  LINK_UNDERLINES,
  type ElementDefault,
  type ElementDefaultTag,
  type LinkUnderline,
  type ProjectState,
  type TokenDef
} from '@shared/types';
import {
  ELEMENT_DEFAULT_FIELDS,
  ELEMENT_DEFAULT_LABELS,
  ELEMENT_FIELD_LABELS,
  ELEMENT_PAIR_PREFIX,
  elementDefaults,
  type ElementDefaultPatch
} from '@shared/element-defaults';
import { formatRatio, isFailing, type PairResult } from '@shared/contrast';
import { commitOps } from '../store';
import { Field } from '../components/ui';

const THEMES_OWN = 'The theme’s own';
const UNDERLINE_LABELS: Record<LinkUnderline, string> = { always: 'Always', hover: 'On hover and focus, outside text' };

/** What each element's row says it covers. */
const ELEMENT_HINTS: Partial<Record<ElementDefaultTag, string>> = {
  p: 'Paragraphs and rich text, unless one has a text style or color of its own.',
  a: 'Text links. Links in paragraphs and rich text keep their underline, and links in rich text keep the color of the words around them.',
  button: 'Every button’s keyboard focus ring. Colors, corners and label text are under Buttons.'
};

/** One change to an element's default, as its own History step. */
function change(tag: ElementDefaultTag, patch: ElementDefaultPatch, label: string) {
  void commitOps([{ type: 'token.setElementDefault', tag, patch }], label);
}

function StyleSelect({
  tag,
  field,
  value,
  tokens
}: {
  tag: ElementDefaultTag;
  field: 'textStyle' | 'color';
  value: string | undefined;
  tokens: readonly TokenDef[];
}) {
  const group = field === 'textStyle' ? 'text' : 'color';
  const options = tokens.filter((t) => t.group === group);
  const what = ELEMENT_FIELD_LABELS[field];
  return (
    <Field label={field === 'textStyle' ? 'Text style' : 'Color'}>
      <select
        className="select sm"
        data-element-field={`${tag}:${field}`}
        value={value ?? ''}
        onChange={(e) =>
          change(
            tag,
            { [field]: e.target.value ? { token: e.target.value } : null },
            `${e.target.value ? 'Change' : 'Reset'} the ${what} of ${ELEMENT_DEFAULT_LABELS[tag]}`
          )
        }
      >
        <option value="">{THEMES_OWN}</option>
        {/* A link to a style the site no longer has (after a theme switch) shows as missing, so choosing again replaces it. */}
        {value && !options.some((t) => t.id === value) && (
          <option value={value}>{`A missing style (${value}), the theme’s own shows`}</option>
        )}
        {options.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

function ChoiceSelect<V extends string>({
  tag,
  field,
  value,
  choices,
  label
}: {
  tag: ElementDefaultTag;
  field: 'underline' | 'focus';
  value: V | undefined;
  choices: ReadonlyArray<[V, string]>;
  label: string;
}) {
  return (
    <Field label={label}>
      <select
        className="select sm"
        data-element-field={`${tag}:${field}`}
        value={value ?? ''}
        onChange={(e) =>
          change(
            tag,
            { [field]: e.target.value || null },
            `${e.target.value ? 'Change' : 'Reset'} the ${ELEMENT_FIELD_LABELS[field]} of ${ELEMENT_DEFAULT_LABELS[tag]}`
          )
        }
      >
        <option value="">{THEMES_OWN}</option>
        {choices.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </Field>
  );
}

/**
 * The contrast a colour of an element's default fails at, as Site styles' contrast list says it: its worst ground,
 * and how many others it is low on too (each is listed in Project health).
 */
function Faint({ results }: { results: PairResult[] }) {
  const failing = results.filter(isFailing);
  if (!failing.length) return null;
  const worst = failing.reduce((a, b) => (b.ratio < a.ratio ? b : a));
  const more = failing.length - 1;
  return (
    <ul className="ss-scale-warn" data-element-contrast>
      <li>
        <TriangleAlert aria-hidden="true" />
        <span>
          {worst.pair.use} has a contrast of {formatRatio(worst.ratio)}:1, below the {worst.min}:1 that keeps it readable
          {more ? `, and is low in ${more} more ${more === 1 ? 'place' : 'places'}` : ''}.
        </span>
      </li>
    </ul>
  );
}

/**
 * The Elements panel: one group per element, each with the fields it takes, set to the site's choice or the theme's
 * own. `results` are the contrast model's, in the palette shown, so a faint colour is said beside its element.
 */
export function SiteElementsControls({
  state,
  tokens,
  results
}: {
  state: ProjectState;
  tokens: readonly TokenDef[];
  results: readonly PairResult[];
}) {
  const d = elementDefaults(state.tokens, tokens);
  const stored = (state.tokens.elementDefaults ?? {}) as Partial<Record<ElementDefaultTag, ElementDefault>>;
  // The style a field links to as the document holds it: an ID, never whatever a hand edit left there.
  const linked = (tag: ElementDefaultTag, field: 'textStyle' | 'color') => {
    const id = (stored[tag]?.[field] as { token?: unknown } | undefined)?.token;
    return typeof id === 'string' && id.length <= 200 ? id : d[tag]?.[field]?.token;
  };
  const failing = (tag: ElementDefaultTag) =>
    results.filter(
      (r) => isFailing(r) && (r.pair.id === `${ELEMENT_PAIR_PREFIX}${tag}` || r.pair.id.startsWith(`${ELEMENT_PAIR_PREFIX}${tag}-`))
    );
  return (
    <div className="ss-elements" data-testid="site-elements">
      <p className="ss-elements-intro">
        How the site’s headings, paragraphs, links and buttons look wherever an element has no style of its own for it.
      </p>
      {ELEMENT_DEFAULT_TAGS.map((tag) => {
        const fields = ELEMENT_DEFAULT_FIELDS[tag];
        // Its links are read as the document holds them (`linked`), so one to a style the site lost is shown, not
        // hidden as the theme's own.
        const shown = d[tag];
        return (
          <div
            className="ss-group ss-element"
            role="group"
            aria-label={ELEMENT_DEFAULT_LABELS[tag]}
            data-element={tag}
            data-ss-row
            key={tag}
          >
            <div className="ss-group-label">{ELEMENT_DEFAULT_LABELS[tag]}</div>
            {ELEMENT_HINTS[tag] && <p className="field-hint">{ELEMENT_HINTS[tag]}</p>}
            <div className="ss-element-fields">
              {fields.includes('textStyle') && <StyleSelect tag={tag} field="textStyle" value={linked(tag, 'textStyle')} tokens={tokens} />}
              {fields.includes('color') && <StyleSelect tag={tag} field="color" value={linked(tag, 'color')} tokens={tokens} />}
              {fields.includes('underline') && (
                <ChoiceSelect
                  tag={tag}
                  field="underline"
                  label="Underline"
                  value={shown?.underline}
                  choices={LINK_UNDERLINES.map((u) => [u, UNDERLINE_LABELS[u]] as [LinkUnderline, string])}
                />
              )}
              {fields.includes('focus') && (
                <ChoiceSelect tag={tag} field="focus" label="Focus ring" value={shown?.focus} choices={[['strong', 'Stronger']]} />
              )}
            </div>
            <Faint results={failing(tag)} />
          </div>
        );
      })}
    </div>
  );
}
