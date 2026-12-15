/**
 * Site styles' Elements (#5386, #5943): the site's default look for its headings, paragraphs, text links and buttons
 * (shared/element-defaults.ts), drawn as a style book. Each element is a row whose head draws it as the site will, in the
 * site's own fonts on its own background, in the palette shown (H1 down to body text, then a link and a button in each
 * state they take), so the hierarchy the choices make is seen, not read; under the drawing, what it is made of, with the
 * theme's own told apart from the site's choices in words. A row opens to its fields. Each choice links to one of the
 * site's styles, or keeps the theme's own; each is one change, so one Undo takes it back, and a changed row or field has
 * the Site styles reset beside it. A colour too faint on the page is said under its drawing, as Project health says it.
 */
import { useId, useMemo, type CSSProperties, type ReactNode } from 'react';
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
  type ElementDefaultField,
  type ElementDefaultPatch
} from '@shared/element-defaults';
import { formatRatio, isFailing, type PairResult } from '@shared/contrast';
import { pageOutline } from '@shared/outline';
import { commitOps, useStore } from '../store';
import { Field } from '../components/ui';
import { DisclosureMark } from '../components/Disclosure';

const THEMES_OWN = 'The theme’s own';
const UNDERLINE_LABELS: Record<LinkUnderline, string> = { always: 'Always', hover: 'On hover and focus' };
/** Foundation's ring (and the width themes draw), and the stronger one generator/element-defaults.ts writes. */
const FOCUS_WIDTH = { theme: 2, strong: 3 } as const;

/** The short name each row's drawing is marked with; the full name is what it is called aloud. */
const TAGS: Record<ElementDefaultTag, string> = {
  h1: 'H1',
  h2: 'H2',
  h3: 'H3',
  h4: 'H4',
  h5: 'H5',
  h6: 'H6',
  p: 'Text',
  a: 'Links',
  button: 'Buttons'
};

/** What a row says it covers, once open. */
const ELEMENT_HINTS: Partial<Record<ElementDefaultTag, string>> = {
  p: 'Paragraphs and rich text, unless one has a text style or color of its own.',
  a: 'Links in paragraphs and rich text are always underlined, and links in rich text keep the color of the words around them.',
  button: 'Every button’s keyboard focus ring. Colors, corners and label text are under Buttons.'
};

/** A text style as the style book draws it: the face, weight, case and spacing it has, at a size scaled for the dock. */
export interface ElementLook {
  fontFamily?: string;
  fontWeight?: string | number;
  fontSize: number;
  /** Leading as a ratio of the size, drawn where text runs to more than one line. */
  lineHeight?: number;
  letterSpacing?: string;
  textTransform?: CSSProperties['textTransform'];
}

/** What Site styles draws the book with, in the palette shown. */
export interface ElementSampleKit {
  /** A text style's look, or null for one the site does not have. */
  look: (tokenId: string) => ElementLook | null;
  /** What a text style draws on the page (face, weight, size, leading, spacing, case), unscaled: two the same draw alike. */
  identity: (tokenId: string) => string;
  /** A colour of the palette shown, as CSS, or '' when the site has none. */
  ink: (tokenId: string) => string;
  /** The site's button as the Buttons section draws it (corners, label text, fill and label colour). */
  button: CSSProperties;
  /** The Site styles reset for a changed value: `label` is what it resets, `what` what it goes back to the theme's. */
  reset: (label: string, what: string, onReset: () => Promise<unknown>) => ReactNode;
}

/** One change to an element's default, as its own History step. Resolves to whether it saved. */
function change(tag: ElementDefaultTag, patch: ElementDefaultPatch, label: string): Promise<boolean> {
  return commitOps([{ type: 'token.setElementDefault', tag, patch }], label).then((r) => !!r?.ok);
}

/** The theme's own text style for an element: a heading's level, or the nearest level above it the theme has, or Body. */
function themeTextStyle(tag: ElementDefaultTag, tokens: readonly TokenDef[]): string | undefined {
  if (tag === 'p') return tokens.some((t) => t.id === 'text.body') ? 'text.body' : undefined;
  if (!/^h[1-6]$/.test(tag)) return undefined;
  for (let level = Number(tag[1]); level >= 1; level--) if (tokens.some((t) => t.id === `text.h${level}`)) return `text.h${level}`;
  return undefined;
}
/** The theme's own colour for an element: its text colour, or for a link its brand. */
const themeColor = (tag: ElementDefaultTag) => (tag === 'a' ? 'color.brand' : 'color.text');

function StyleSelect({
  tag,
  field,
  value,
  tokens,
  themeLabel,
  kit,
  describedBy
}: {
  tag: ElementDefaultTag;
  field: 'textStyle' | 'color';
  value: string | undefined;
  tokens: readonly TokenDef[];
  themeLabel: string | undefined;
  kit: ElementSampleKit;
  /** The contrast advice about this field's choice, when there is some. */
  describedBy?: string;
}) {
  const group = field === 'textStyle' ? 'text' : 'color';
  const options = tokens.filter((t) => t.group === group);
  const what = ELEMENT_FIELD_LABELS[field];
  const name = ELEMENT_DEFAULT_LABELS[tag];
  return (
    <Field
      label={field === 'textStyle' ? 'Text style' : 'Color'}
      action={
        value ? kit.reset(`the ${what} of ${name}`, what, () => change(tag, { [field]: null }, `Reset the ${what} of ${name}`)) : undefined
      }
    >
      <select
        className="select sm"
        data-element-field={`${tag}:${field}`}
        aria-describedby={describedBy}
        value={value ?? ''}
        onChange={(e) =>
          void change(
            tag,
            { [field]: e.target.value ? { token: e.target.value } : null },
            `${e.target.value ? 'Change' : 'Reset'} the ${what} of ${name}`
          )
        }
      >
        {/* The value it shows first, so a closed field cut short still says what the element is drawn in. */}
        <option value="">{themeLabel ? `${themeLabel} (the theme’s own)` : THEMES_OWN}</option>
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
  label,
  kit,
  themeLabel
}: {
  tag: ElementDefaultTag;
  field: 'underline' | 'focus';
  value: V | undefined;
  choices: ReadonlyArray<[V, string]>;
  label: string;
  kit: ElementSampleKit;
  /** What the theme's own is, when it is known. */
  themeLabel?: string;
}) {
  const what = ELEMENT_FIELD_LABELS[field];
  const name = ELEMENT_DEFAULT_LABELS[tag];
  return (
    <Field
      label={label}
      action={
        value ? kit.reset(`the ${what} of ${name}`, what, () => change(tag, { [field]: null }, `Reset the ${what} of ${name}`)) : undefined
      }
    >
      <select
        className="select sm"
        data-element-field={`${tag}:${field}`}
        value={value ?? ''}
        onChange={(e) =>
          void change(tag, { [field]: e.target.value || null }, `${e.target.value ? 'Change' : 'Reset'} the ${what} of ${name}`)
        }
      >
        <option value="">{themeLabel ? `${themeLabel} (the theme’s own)` : THEMES_OWN}</option>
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
function Faint({ results, id, ink }: { results: PairResult[]; id: string; ink: (tokenId: string) => string }) {
  const failing = results.filter(isFailing);
  if (!failing.length) return null;
  const worst = failing.reduce((a, b) => (b.ratio < a.ratio ? b : a));
  const more = failing.length - 1;
  // The drawing above is on the page's ground: where the worst ground is another one and the drawing still reads (3:1 or
  // better on the page), a sample on that ground shows what the advice says. Where the drawing has faded too, it says it.
  const page = failing.find((r) => r.pair.bg === 'color.background');
  const elsewhere = typeof worst.pair.bg === 'string' && worst.pair.bg !== 'color.background' && (!page || page.ratio >= 3);
  return (
    <ul className="ss-scale-warn ss-el-warn" id={id} data-element-contrast>
      <li>
        <TriangleAlert aria-hidden="true" />
        {elsewhere && (
          <span
            className="ss-el-chip"
            style={{ background: ink(worst.pair.bg as string) || undefined, color: ink(worst.pair.fg) || undefined }}
            aria-hidden="true"
          >
            Aa
          </span>
        )}
        <span>
          {worst.pair.use} has a contrast of {formatRatio(worst.ratio)}:1, below the {worst.min}:1 that keeps it readable
          {more ? `, and is low in ${more} more ${more === 1 ? 'place' : 'places'}` : ''}.
        </span>
      </li>
    </ul>
  );
}

/** A value in a row's description: the site's choice as it is, the theme's own said as the theme's. */
const Part = ({ chosen, children }: { chosen: boolean; children: ReactNode }) => (
  <span className={chosen ? 'ss-el-chosen' : 'ss-el-theme'}>{children}</span>
);

/**
 * A link's or a button's states side by side: each drawn on the site's ground, with what it is under it on the editor's
 * own, so the words stay readable whatever the site's colours and the editor's appearance.
 */
const States = ({ ground, states }: { ground: string | undefined; states: ReadonlyArray<[caption: string, drawn: ReactNode]> }) => (
  <span className="ss-el-states">
    {states.map(([caption, drawn]) => (
      <span className="ss-el-state" key={caption}>
        <span className="ss-el-state-ground" style={{ background: ground }}>
          {drawn}
        </span>
        <span className="ss-el-state-caption">{caption}</span>
      </span>
    ))}
  </span>
);

/**
 * The Elements panel: one row per element, its head the element drawn as the site will draw it, and its fields under it
 * once open. `results` are the contrast model's, in the palette shown, so a faint colour is said beside its element.
 * `open` is the row shown open, held by Site styles so Project health can open the one its finding is about.
 */
export function SiteElementsControls({
  state,
  tokens,
  results,
  kit,
  open,
  onOpen
}: {
  state: ProjectState;
  tokens: readonly TokenDef[];
  results: readonly PairResult[];
  kit: ElementSampleKit;
  open: ElementDefaultTag | null;
  onOpen: (tag: ElementDefaultTag | null) => void;
}) {
  const uid = `ss-el${useId().replace(/:/g, '')}`;
  const d = elementDefaults(state.tokens, tokens);
  const stored = (state.tokens.elementDefaults ?? {}) as Partial<Record<ElementDefaultTag, ElementDefault>>;
  const byId = (id: string | undefined) => (id ? tokens.find((t) => t.id === id) : undefined);
  // The style a field links to as the document holds it: an ID, never whatever a hand edit left there.
  const linked = (tag: ElementDefaultTag, field: 'textStyle' | 'color') => {
    const id = (stored[tag]?.[field] as { token?: unknown } | undefined)?.token;
    return typeof id === 'string' && id.length <= 200 ? id : d[tag]?.[field]?.token;
  };
  const failing = (tag: ElementDefaultTag) =>
    results.filter(
      (r) => isFailing(r) && (r.pair.id === `${ELEMENT_PAIR_PREFIX}${tag}` || r.pair.id.startsWith(`${ELEMENT_PAIR_PREFIX}${tag}-`))
    );

  // The page being edited, and how many headings of each level it shows, so a row can say whether its element is there.
  const pageId = useStore((s) => s.pageId);
  const page = pageId ? state.pages[pageId] : undefined;
  const onPage = useMemo(() => {
    if (!pageId || !page) return null;
    try {
      const counts = new Map<number, number>();
      for (const r of pageOutline(state, pageId).rows) counts.set(r.heading.level, (counts.get(r.heading.level) ?? 0) + 1);
      return counts;
    } catch {
      // An outline that cannot be worked out says nothing about the page.
      return null;
    }
  }, [state, pageId, page]);
  const pageName = page?.title?.trim() || 'This page';

  // What each heading and the paragraphs are drawn in: the site's choice where it has one the site still has, else the
  // theme's own. Two that come out the same are said to: the hierarchy has lost a step there.
  const resolved = ELEMENT_DEFAULT_TAGS.map((tag) => ({
    tag,
    style: d[tag]?.textStyle?.token ?? themeTextStyle(tag, tokens),
    color: d[tag]?.color?.token ?? themeColor(tag)
  }));
  // Two elements drawn alike are said to: the hierarchy has lost a step there. Compared as the page draws them (the
  // face, size, weight, case and spacing, and the colour in the palette shown), so two styles of different names that
  // come out alike count. Said only where a site choice made them alike: levels the theme itself draws the same
  // (Foundation's Heading 4 to 6) show it in the drawing alone, and a choice that repeats the theme's own changes nothing.
  const drawnAs = (style: string | undefined, color: string) => JSON.stringify([style ? kit.identity(style) : '', kit.ink(color)]);
  const drawn = new Map(resolved.map((r) => [r.tag, drawnAs(r.style, r.color)]));
  const moved = (tag: ElementDefaultTag) => drawn.get(tag) !== drawnAs(themeTextStyle(tag, tokens), themeColor(tag));
  const textual = ELEMENT_DEFAULT_TAGS.filter((t) => /^(h[1-6]|p)$/.test(t));
  const sameAs = (tag: ElementDefaultTag): ElementDefaultTag | undefined => {
    if (!textual.includes(tag)) return undefined;
    const peers = textual.filter((t) => t !== tag && drawn.get(t) === drawn.get(tag));
    // A row the site changed names the element it now looks like.
    if (moved(tag)) return peers[0];
    // An untouched row names a changed one it now matches, only the first untouched row of those that match it, so one
    // change is said once.
    const twin = peers.find(moved);
    if (!twin) return undefined;
    return textual.find((t) => !moved(t) && drawn.get(t) === drawn.get(twin)) === tag ? twin : undefined;
  };

  const ground = kit.ink('color.background') || undefined;
  const focusInk = kit.ink('color.focus') || kit.ink('color.brand') || 'currentColor';

  /** The element drawn as the site draws it. */
  const drawing = (tag: ElementDefaultTag): ReactNode => {
    const r = resolved.find((x) => x.tag === tag)!;
    const look = r.style ? kit.look(r.style) : null;
    const text: CSSProperties = {
      color: kit.ink(r.color) || undefined,
      ...(look ?? { fontSize: 13 })
    };
    const linkColor = kit.ink(d.a?.color?.token ?? themeColor('a')) || undefined;
    const underline = d.a?.underline ?? 'always';
    const ring = (width: number): CSSProperties => ({ outline: `${width}px solid ${focusInk}`, outlineOffset: 3, borderRadius: 4 });
    // A link standing alone is drawn in the theme's body text: the paragraph default reaches paragraphs, not links.
    const bodyLook = kit.look('text.body') ?? { fontSize: 13 };
    if (/^h[1-6]$/.test(tag))
      return (
        // One line: its leading would only change the box.
        <span className="ss-el-text" style={{ ...text, lineHeight: undefined }}>
          Our work
        </span>
      );
    if (tag === 'p')
      return (
        <span className="ss-el-text ss-el-para" style={text}>
          Clear plans and a fixed fee, agreed up front.{' '}
          <span className="ss-el-inline-link" style={{ color: linkColor }}>
            See how
          </span>
        </span>
      );
    if (tag === 'a') {
      const linkLook: CSSProperties = { ...bodyLook, lineHeight: undefined, color: linkColor };
      const focusWidth = d.a?.focus === 'strong' ? FOCUS_WIDTH.strong : FOCUS_WIDTH.theme;
      return (
        <States
          ground={ground}
          states={[
            [
              'At rest',
              <span className={`ss-el-link${underline === 'always' ? ' under' : ''}`} style={linkLook}>
                About
              </span>
            ],
            [
              'Hover',
              <span className="ss-el-link under hover" style={linkLook}>
                About
              </span>
            ],
            [
              'Focused',
              <span className="ss-el-link under hover" style={{ ...linkLook, ...ring(focusWidth) }}>
                About
              </span>
            ]
          ]}
        />
      );
    }
    const focusWidth = d.button?.focus === 'strong' ? FOCUS_WIDTH.strong : FOCUS_WIDTH.theme;
    return (
      <States
        ground={ground}
        states={[
          [
            'At rest',
            <span className="ss-el-btn" style={kit.button}>
              About
            </span>
          ],
          [
            'Focused',
            <span className="ss-el-btn" style={{ ...kit.button, outline: `${focusWidth}px solid ${focusInk}`, outlineOffset: 3 }}>
              About
            </span>
          ]
        ]}
      />
    );
  };

  /** What a row's drawing is made of, in words: the site's choices as they are, the theme's own said to be the theme's. */
  const description = (tag: ElementDefaultTag): ReactNode => {
    const fields = ELEMENT_DEFAULT_FIELDS[tag];
    const has = (f: ElementDefaultField) => fields.includes(f) && stored[tag]?.[f] !== undefined;
    if (tag === 'button') {
      return d.button?.focus === 'strong' ? (
        <Part chosen>Stronger focus ring, {FOCUS_WIDTH.strong}px</Part>
      ) : (
        <Part chosen={false}>Theme: {FOCUS_WIDTH.theme}px focus ring</Part>
      );
    }
    const r = resolved.find((x) => x.tag === tag)!;
    const colorName = byId(r.color)?.label ?? 'a color that is no longer available';
    const missing = (f: 'textStyle' | 'color') => !!linked(tag, f) && !byId(linked(tag, f));
    const chosenColor = has('color') && !missing('color');
    const lost = (missing('textStyle') || missing('color')) && <span className="ss-el-theme">, and a style it links to is missing</span>;
    if (tag === 'a') {
      const under = d.a?.underline;
      const strong = d.a?.focus === 'strong';
      // Nothing of the site's own: the theme's look, said once.
      if (!chosenColor && !under && !strong)
        return (
          <>
            <Part chosen={false}>
              Theme: {colorName}, always underlined, {FOCUS_WIDTH.theme}px focus ring
            </Part>
            {lost}
          </>
        );
      return (
        <>
          <Part chosen={chosenColor}>{chosenColor ? colorName : `The theme’s ${colorName}`}</Part>
          {', '}
          <Part chosen={!!under}>
            {under === 'hover'
              ? 'underlined on hover and focus'
              : under === 'always'
                ? 'always underlined'
                : 'always underlined (the theme’s)'}
          </Part>
          {', '}
          <Part chosen={strong}>
            {strong ? `stronger ${FOCUS_WIDTH.strong}px focus ring` : `the theme’s ${FOCUS_WIDTH.theme}px focus ring`}
          </Part>
          {lost}
        </>
      );
    }
    const styleName = byId(r.style)?.label ?? 'the text around it';
    const chosenStyle = has('textStyle') && !missing('textStyle');
    if (!chosenStyle && !chosenColor)
      return (
        <>
          <Part chosen={false}>
            Theme: {styleName} in {colorName}
          </Part>
          {lost}
        </>
      );
    return (
      <>
        <Part chosen={chosenStyle}>{chosenStyle ? styleName : `The theme’s ${styleName}`}</Part> in{' '}
        <Part chosen={chosenColor}>{chosenColor ? colorName : `the theme’s ${colorName}`}</Part>
        {lost}
      </>
    );
  };

  return (
    <div className="ss-elements" data-testid="site-elements">
      <p className="ss-elements-intro">How the site draws each element by default. Open one to change it.</p>
      <div className="ss-el-list">
        {ELEMENT_DEFAULT_TAGS.map((tag) => {
          const fields = ELEMENT_DEFAULT_FIELDS[tag];
          const name = ELEMENT_DEFAULT_LABELS[tag];
          const isOpen = open === tag;
          const bodyId = `${uid}-${tag}`;
          const changed = !!stored[tag] && Object.keys(stored[tag]!).length > 0;
          const faint = failing(tag);
          const warnId = `${bodyId}-warn`;
          const same = sameAs(tag);
          const level = /^h[1-6]$/.test(tag) ? Number(tag[1]) : 0;
          const count = level && onPage ? (onPage.get(level) ?? 0) : null;
          const shown = d[tag];
          return (
            <div
              className={`ss-el${isOpen ? ' open' : ''}${changed ? ' set' : ''}`}
              role="group"
              aria-label={name}
              data-element={tag}
              data-ss-row
              key={tag}
            >
              <div className="ss-el-head">
                <button
                  className="ss-el-toggle"
                  aria-expanded={isOpen}
                  aria-controls={bodyId}
                  aria-describedby={`${bodyId}-meta${faint.length ? ` ${warnId}` : ''}`}
                  onClick={() => onOpen(isOpen ? null : tag)}
                >
                  <DisclosureMark />
                  {/* Its name starts with the short one shown, so the words a person sees are the ones they can say. */}
                  <span className="ss-el-tag">{TAGS[tag]}</span>
                  {TAGS[tag] !== name && <span className="sr-only">, {name}</span>}
                  {tag === 'a' || tag === 'button' ? (
                    <span className="ss-el-drawn" aria-hidden="true">
                      {drawing(tag)}
                    </span>
                  ) : (
                    <span className="ss-el-ground" style={{ background: ground }} aria-hidden="true">
                      {drawing(tag)}
                    </span>
                  )}
                </button>
                <span className="ss-el-meta">
                  {/* The description alone describes the toggle: the reset beside it is its own button, named for itself. */}
                  <span id={`${bodyId}-meta`}>
                    {description(tag)}
                    {same && <span className="ss-el-same">. Looks the same as {TAGS[same]}</span>}
                  </span>
                  {changed &&
                    kit.reset(name, 'look', () =>
                      change(
                        tag,
                        Object.fromEntries(fields.map((f) => [f, null])) as ElementDefaultPatch,
                        `Reset ${name} to the theme’s own`
                      )
                    )}
                </span>
                {/* Always there, so advice that appears when a colour is chosen is announced, without moving focus. */}
                <div className="ss-el-warn-slot" aria-live="polite">
                  <Faint results={faint} id={warnId} ink={kit.ink} />
                </div>
              </div>
              <div className="ss-el-body" id={bodyId} hidden={!isOpen}>
                {isOpen && (
                  <>
                    {ELEMENT_HINTS[tag] && <p className="field-hint">{ELEMENT_HINTS[tag]}</p>}
                    <div className={`ss-element-fields${tag === 'a' ? ' links' : ''}`}>
                      {fields.includes('textStyle') && (
                        <StyleSelect
                          tag={tag}
                          field="textStyle"
                          value={linked(tag, 'textStyle')}
                          tokens={tokens}
                          themeLabel={byId(themeTextStyle(tag, tokens))?.label}
                          kit={kit}
                        />
                      )}
                      {fields.includes('color') && (
                        <StyleSelect
                          tag={tag}
                          field="color"
                          value={linked(tag, 'color')}
                          tokens={tokens}
                          themeLabel={byId(themeColor(tag))?.label}
                          kit={kit}
                          describedBy={faint.length ? warnId : undefined}
                        />
                      )}
                      {fields.includes('focus') && (
                        <ChoiceSelect
                          tag={tag}
                          field="focus"
                          label="Focus ring"
                          value={shown?.focus}
                          choices={[['strong', `Stronger, ${FOCUS_WIDTH.strong}px`]]}
                          themeLabel={`${FOCUS_WIDTH.theme}px`}
                          kit={kit}
                        />
                      )}
                      {fields.includes('underline') && (
                        <ChoiceSelect
                          tag={tag}
                          field="underline"
                          label="Underline on links standing alone"
                          value={shown?.underline}
                          themeLabel={UNDERLINE_LABELS.always}
                          choices={LINK_UNDERLINES.map((u) => [u, UNDERLINE_LABELS[u]] as [LinkUnderline, string])}
                          kit={kit}
                        />
                      )}
                    </div>
                    {count !== null && (
                      <p className="ss-el-onpage">
                        {count
                          ? `${pageName} has ${count === 1 ? 'one heading' : `${count} headings`} at this level. Any with a text style or color of its own keeps it.`
                          : `${pageName} has no headings at this level.`}
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
