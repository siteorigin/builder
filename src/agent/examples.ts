/** Keyword retrieval over the theme's worked examples (ai-profile), checked against the real catalogue. */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { catalogueComponent, siteTheme } from '@catalogue/index';
import type { AiExample } from '@catalogue/pack';
import { declaredTokens } from '@engine/tokens';
import { checkProps, chooseVariants, focusedListing, shopComponentOffered, slotHome, type FieldIssue } from './macros';
import type { ManagedComponentArgs } from './managed-component';
import { hasCollections, listsEntries } from '@shared/entry-feed';

type PageExample = AiExample & { within?: { componentId: string; slot: string } };

/**
 * Problems an example has against the component contract a section would be checked against: the project's installed
 * copy when it has one (it may predate the theme's current version), otherwise the theme's.
 */
export function checkExample(state: ProjectState, ex: PageExample, focused = false): FieldIssue[] {
  const themed: ComponentDefinition | undefined = catalogueComponent(state, ex.componentId);
  const installed = themed && Object.hasOwn(state.components, themed.id) ? state.components[themed.id] : themed;
  // A small model's page tool may leave the section, or the option the example picks, out (focusedListing).
  const def = installed && focused ? focusedListing(state, installed) : installed;
  if (!def || def.category === 'shell') return [{ field: 'componentId', message: `unknown component "${ex.componentId}"` }];
  // An example is a ready-to-send page section; a block goes inside one.
  if (themed?.insertAs === 'element' && !ex.within)
    return [{ field: 'componentId', message: `"${ex.componentId}" is a block, not a section` }];
  const issues: FieldIssue[] = [];
  chooseVariants(def, ex.variant, ex.variants, '', issues);
  checkProps(def, ex.props, state, 'props', issues);
  return issues;
}

// Locale-independent, so retrieval is the same on every machine; ICU still splits unspaced scripts ("请添加公司简介").
const segmenter = new Intl.Segmenter('en', { granularity: 'word' });
/** What ends a clause: sentence terminators in any script ("।", "。"), clause punctuation, and a blank line. */
const CLAUSE = /[\p{Sentence_Terminal},;:()\u2029\u3001\uFF0C\uFF1A\uFF1B]|\n\s*\n/u;
const BOUNDARY = '|';

/**
 * A request's or keyword's words, in order: compatibility-normalised and case-folded ("STRASSE" is "straße"), split
 * into any language's words (and at apostrophes and underscores, which ICU keeps inside one: "d’étude"), with a
 * boundary between clauses so a phrase never spans two ("Floor. Plan the rooms").
 */
function wordSeq(text: string): string[] {
  const out: string[] = [];
  let gap = '';
  for (const s of segmenter.segment(text.normalize('NFKC').toLowerCase().toUpperCase().toLowerCase())) {
    if (!s.isWordLike) gap += s.segment;
    else {
      if (out.length && CLAUSE.test(gap)) out.push(BOUNDARY);
      out.push(...(s.segment.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []));
      gap = '';
    }
  }
  return out;
}

/**
 * A word with a plain plural's ending folded ("plans", "floorplans", "studies" as "study"), so either form of a keyword
 * matches either form in a request. Short words and rare plural endings keep theirs ("news", "business", "focus"),
 * and both sides fold the same way, so what it joins is a word and its plural.
 */
const fold = (w: string) =>
  w.length <= 3 || !w.endsWith('s') || /(?:ss|us|is|ws)$/.test(w) ? w : w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.slice(0, -1);

const keywordWords = new Map<string, string[]>();
function keywordSeq(keyword: string): string[] {
  let seq = keywordWords.get(keyword);
  if (!seq) keywordWords.set(keyword, (seq = wordSeq(keyword).filter((w) => w !== BOUNDARY)));
  return seq;
}

type Words = { seq: string[]; has: Set<string> };
type RequestWords = { exact: Words; folded: Words };
const requestWords = (request: string): RequestWords => {
  const exact = wordSeq(request);
  const folded = exact.map(fold);
  return { exact: { seq: exact, has: new Set(exact) }, folded: { seq: folded, has: new Set(folded) } };
};

/** A keyword's words are in the request: adjacent and in order within a clause, or, for a phrase, joined into one word. */
const uses = ({ seq, has }: Words, want: string[]) =>
  has.has(want.join('')) || (want.length > 1 && want.every((w) => has.has(w)) && hasPhrase(seq, want));

/**
 * How well a request matches an example's keywords: each distinct keyword it uses counts its number of words (`score`),
 * so a supplied phrase ("floor plan", "étude de cas") outranks one of its words alone and never scores for part of
 * itself; `exact` counts those matched as written rather than through a plural, to break ties. A phrase also matches
 * its words joined into one ("floorplans"). Keywords that are one in another form ("floor plan", "floorplan") count once.
 */
export function keywordMatch(keywords: readonly string[], request: string | RequestWords) {
  const { exact, folded } = typeof request === 'string' ? requestWords(request) : request;
  const best = new Map<string, { score: number; exact: number }>();
  for (const keyword of keywords) {
    const want = keywordSeq(keyword);
    if (!want.length) continue;
    const key = want.map(fold).join('');
    const n = want.length;
    const hit = uses(exact, want) ? { score: n, exact: n } : uses(folded, want.map(fold)) ? { score: n, exact: 0 } : undefined;
    const had = best.get(key);
    if (hit && (!had || hit.score > had.score || (hit.score === had.score && hit.exact > had.exact))) best.set(key, hit);
  }
  const total = { score: 0, exact: 0 };
  for (const m of best.values()) {
    total.score += m.score;
    total.exact += m.exact;
  }
  return total;
}

export const keywordScore = (keywords: readonly string[], request: string) => keywordMatch(keywords, request).score;

/** A theme can illustrate a block too. Use it only with a real host section offered by this run, and
 * show the complete section call (the model must never copy the block as a top-level section). */
function placeExample(state: ProjectState, ex: AiExample, focused: boolean, offerShop: boolean, blocks: boolean): PageExample[] {
  const offered = (d: ComponentDefinition) =>
    shopComponentOffered(state, d, offerShop) && (hasCollections(state) || !listsEntries(d)) && (!focused || !!focusedListing(state, d));
  const themeDef = catalogueComponent(state, ex.componentId);
  if (!themeDef) return [];
  const def = Object.hasOwn(state.components, themeDef.id) ? state.components[themeDef.id] : themeDef;
  if (!offered(def)) return [];
  const block = themeDef.insertAs === 'element';
  const within = block && blocks ? slotHome(state, def, offered) : undefined;
  if (block && !within) return [];
  const placed = within ? { ...ex, within } : ex;
  return checkExample(state, placed, focused).length ? [] : [placed];
}

/** The most relevant valid examples for a request, at most one per component; `focused` keeps those a small model's page tool can send. */
export function retrieveExamples(
  state: ProjectState,
  request: string,
  limit = 3,
  focused = false,
  offerShop = true,
  blocks = false
): PageExample[] {
  const asked = requestWords(request);
  return (siteTheme(state).aiProfile.examples ?? [])
    .map((ex, order) => ({ ex, order, ...keywordMatch(ex.keywords, asked) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.exact - a.exact || a.order - b.order)
    .flatMap((x) => placeExample(state, x.ex, focused, offerShop, blocks))
    .filter((x, i, all) => all.findIndex((y) => y.componentId === x.componentId) === i)
    .slice(0, limit);
}

/** The examples of one component, for its read_component result. */
export function examplesFor(state: ProjectState, componentId: string | undefined): PageExample[] {
  if (!componentId) return [];
  return (siteTheme(state).aiProfile.examples ?? []).flatMap((ex) =>
    ex.componentId === componentId ? placeExample(state, ex, false, true, true) : []
  );
}

/** The compact form shown to the model: a ready-to-send section. */
export function exampleSection(ex: PageExample) {
  // One choice is a variant, which every component's tool schema takes; variants is offered where there are several axes.
  // "default" is on most axes and means the first, so it keeps its axis.
  const picks = Object.entries(ex.variants ?? {});
  const one = picks.length === 1 && picks[0][1] !== 'default' && ex.variant === undefined;
  const variant = ex.variant ?? (one ? picks[0][1] : undefined);
  const placement = {
    componentId: ex.componentId,
    ...(variant ? { variant } : {}),
    ...(picks.length && !one ? { variants: ex.variants } : {}),
    props: ex.props
  };
  return {
    for: ex.description,
    section: ex.within ? { componentId: ex.within.componentId, slots: { [ex.within.slot]: [placement] } } : placement
  };
}

// ---------------------------------------------------------------------------
// Component blueprints (#359)
// ---------------------------------------------------------------------------

/**
 * A worked upsert_managed_component call: arguments that build a good managed component as they are, showing the
 * conventions a small model gets wrong on its own (a section shell and a content-width container, site tokens, a list
 * property shown by a repeat with `$item` bindings, parts, phone/tablet/desktop rules and a variant that restyles
 * nodes).
 */
export interface ComponentBlueprint {
  id: string;
  /** Words in a request that make this blueprint relevant. */
  keywords: string[];
  /**
   * Words, or phrases of adjacent words, that ask for this blueprint's shape outright: a request using one gets it
   * ahead of every blueprint it only shares keywords with ("a comparison table like the Features section").
   */
  intent?: string[];
  description: string;
  args: Omit<ManagedComponentArgs, 'definitionId' | 'placeOnPage' | 'repair'>;
}

const t = (token: string) => ({ token });
/** A variant option's style rule for one node. */
type OptionStyle = { nodeId: string; property: string; value: string | number | boolean | { token: string } };
/** The section shell every theme section has: page padding, its background, and a centred content-width container. */
const shellRoot = [
  { property: 'paddingBlock', value: t('space.section') },
  { property: 'paddingInline', value: t('container.gutter') },
  { property: 'background', value: t('color.background') },
  { property: 'color', value: t('color.text') }
];
const shellInner = [
  { property: 'layout', value: 'stack' },
  { property: 'gap', value: t('space.2xl') },
  { property: 'width', value: 'fill' },
  { property: 'maxWidth', value: t('container.content') },
  { property: 'marginInline', value: 'auto' }
];
/** A tone axis whose options restyle the root: an option without rules would change nothing. */
const toneAxis = (dark: OptionStyle[]) => ({
  name: 'tone',
  label: 'Tone',
  options: [
    { id: 'default', label: 'Default' },
    { id: 'muted', label: 'Soft background', styles: [{ nodeId: 'root', property: 'background', value: t('color.surface-alt') }] },
    {
      id: 'inverse',
      label: 'Dark',
      styles: [
        { nodeId: 'root', property: 'background', value: t('color.inverse') },
        { nodeId: 'root', property: 'color', value: t('color.on-inverse') },
        ...dark
      ]
    }
  ]
});

export const COMPONENT_BLUEPRINTS: ComponentBlueprint[] = [
  {
    id: 'card-grid',
    keywords: [
      'card',
      'cards',
      'grid',
      'list',
      'items',
      'services',
      'features',
      'benefits',
      'team',
      'steps',
      'repeated',
      'tiles',
      'plans',
      'pricing'
    ],
    description:
      'A heading over a responsive grid of repeated cards (a list property shown by a repeat), with a card part and a tone variant',
    args: {
      name: 'Feature cards',
      description: 'A heading over a grid of cards, each with an icon, a title and a short text.',
      category: 'content',
      properties: [
        { type: 'string', name: 'heading', label: 'Heading', default: 'What we offer' },
        // The heading's place in the page outline, chosen per placement, as the theme's sections do.
        {
          type: 'enum',
          name: 'headingLevel',
          label: 'Heading level',
          options: [
            { value: 'h2', label: 'Heading 2' },
            { value: 'h3', label: 'Heading 3' }
          ],
          default: 'h2'
        },
        {
          type: 'list',
          name: 'cards',
          label: 'Cards',
          itemLabel: 'Card',
          titleField: 'title',
          fields: [
            { type: 'icon', name: 'icon', label: 'Icon', default: 'sparkles' },
            { type: 'string', name: 'title', label: 'Title', default: 'Card title' },
            { type: 'string', name: 'text', label: 'Text', default: '', multiline: true }
          ],
          default: [
            {
              values: [
                { field: 'icon', value: 'leaf' },
                { field: 'title', value: 'Garden care' },
                { field: 'text', value: 'Weekly visits for beds, lawns and hedges.' }
              ]
            },
            {
              values: [
                { field: 'icon', value: 'compass' },
                { field: 'title', value: 'Design' },
                { field: 'text', value: 'A planting plan drawn for your site.' }
              ]
            }
          ]
        }
      ],
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['inner'], styles: shellRoot },
        { kind: 'element', id: 'inner', children: ['heading', 'grid'], styles: shellInner },
        {
          kind: 'text',
          id: 'heading',
          tag: { $prop: 'headingLevel' },
          text: { $prop: 'heading' },
          when: { $prop: 'heading' },
          styles: [{ property: 'textStyle', value: t('text.h2') }]
        },
        {
          kind: 'element',
          id: 'grid',
          tag: 'ul',
          children: ['cards'],
          styles: [
            { property: 'layout', value: 'grid' },
            { property: 'columns', value: 1 },
            { property: 'gap', value: t('space.lg') },
            { property: 'columns', value: 2, scope: 'tablet' },
            { property: 'columns', value: 3, scope: 'desktop' }
          ]
        },
        { kind: 'repeat', id: 'cards', list: 'cards', children: ['card'] },
        {
          kind: 'element',
          id: 'card',
          tag: 'li',
          children: ['icon', 'title', 'text'],
          styles: [
            { property: 'layout', value: 'stack' },
            { property: 'gap', value: t('space.sm') },
            { property: 'paddingBlock', value: t('space.xl') },
            { property: 'paddingInline', value: t('space.xl') },
            { property: 'background', value: t('color.surface') },
            { property: 'color', value: t('color.text') },
            { property: 'border', value: t('border.default') },
            { property: 'radius', value: t('radius.lg') }
          ]
        },
        { kind: 'icon', id: 'icon', icon: { $item: 'icon' }, styles: [{ property: 'color', value: t('color.brand') }] },
        { kind: 'text', id: 'title', tag: 'h3', text: { $item: 'title' }, styles: [{ property: 'textStyle', value: t('text.h3') }] },
        {
          kind: 'text',
          id: 'text',
          tag: 'p',
          text: { $item: 'text' },
          when: { $item: 'text' },
          styles: [{ property: 'color', value: t('color.muted') }]
        }
      ],
      parts: [
        { id: 'heading', nodeId: 'heading', label: 'Heading', styleControls: ['textStyle', 'color'] },
        { id: 'card', nodeId: 'card', label: 'Card', styleControls: ['background', 'border', 'radius', 'shadow'] }
      ],
      variantAxes: [toneAxis([])]
    }
  },
  {
    id: 'callout',
    keywords: [
      'callout',
      'banner',
      'cta',
      'call',
      'action',
      'notice',
      'announcement',
      'promo',
      'promotion',
      'offer',
      'signup',
      'newsletter',
      'booking',
      'contact'
    ],
    description:
      'A call to action: a heading, rich text and a button shown only when it has both a label and a link, side by side from tablet up, with a dark tone',
    args: {
      name: 'Call to action',
      description: 'A short message with one button.',
      category: 'conversion',
      properties: [
        { type: 'string', name: 'heading', label: 'Heading', default: 'Talk to us about your project' },
        { type: 'richtext', name: 'text', label: 'Text', default: 'Tell us what you need and how best to reach you.' },
        { type: 'string', name: 'buttonLabel', label: 'Button text', default: 'Get in touch' },
        {
          type: 'link',
          name: 'buttonLink',
          label: 'Button link',
          description: 'The button shows once it has both a link and a label.',
          default: ''
        }
      ],
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['inner'], styles: shellRoot },
        {
          kind: 'element',
          id: 'inner',
          children: ['copy', 'button'],
          styles: [
            ...shellInner.filter((s) => s.property !== 'layout' && s.property !== 'gap'),
            { property: 'layout', value: 'stack' },
            { property: 'gap', value: t('space.lg') },
            { property: 'layout', value: 'row', scope: 'tablet' },
            { property: 'justify', value: 'space-between', scope: 'tablet' },
            { property: 'align', value: 'center', scope: 'tablet' }
          ]
        },
        {
          kind: 'element',
          id: 'copy',
          children: ['heading', 'text'],
          styles: [
            { property: 'layout', value: 'stack' },
            { property: 'gap', value: t('space.sm') }
          ]
        },
        { kind: 'text', id: 'heading', tag: 'h2', text: { $prop: 'heading' }, styles: [{ property: 'textStyle', value: t('text.h2') }] },
        { kind: 'text', id: 'text', rich: true, text: { $prop: 'text' }, when: { $prop: 'text' } },
        // Shown only with both a link and a label: an unlinked button would be hidden from visitors anyway.
        {
          kind: 'link',
          id: 'button',
          link: { $prop: 'buttonLink' },
          label: { $prop: 'buttonLabel' },
          appearance: 'primary',
          when: { $prop: 'buttonLink' },
          unless: { ref: { $prop: 'buttonLabel' }, eq: '' }
        }
      ],
      parts: [
        { id: 'heading', nodeId: 'heading', label: 'Heading', styleControls: ['textStyle', 'color'] },
        { id: 'button', nodeId: 'button', label: 'Button' }
      ],
      variantAxes: [toneAxis([{ nodeId: 'heading', property: 'color', value: t('color.on-inverse') }])]
    }
  },
  {
    id: 'table',
    keywords: ['schedule', 'schedules', 'timetable', 'hours', 'specs', 'specifications', 'rates', 'fees'],
    intent: ['table', 'tables', 'compare', 'comparison', 'comparisons', 'versus', 'price list', 'price lists'],
    description:
      "A heading and introduction above a table (a comparison, schedule, opening hours, specifications or a price list): a table property shown by the theme's Table block (block.table, placed by componentId) bound to it, never cells built from divs",
    args: {
      name: 'Comparison table',
      description: 'A heading and a short introduction above a table authors edit cell by cell.',
      category: 'content',
      properties: [
        { type: 'string', name: 'heading', label: 'Heading', default: 'Compare plans' },
        { type: 'string', name: 'intro', label: 'Introduction', default: 'See what each plan includes.', multiline: true },
        {
          type: 'table',
          name: 'comparison',
          label: 'Table',
          // Placeholder rows for the author to replace, marked as sample content until they do.
          sampleDefault: true,
          default: {
            columns: ['Feature', 'Basic', 'Plus'],
            rows: [
              ['Projects', '3', 'Unlimited'],
              ['Storage', '10 GB', '100 GB'],
              ['Support', 'Email', 'Priority email and phone']
            ]
          }
        }
      ],
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['inner'], styles: shellRoot },
        {
          kind: 'element',
          id: 'inner',
          children: ['heading', 'intro', 'table'],
          styles: [
            ...shellInner.filter((s) => s.property !== 'gap'),
            { property: 'gap', value: t('space.lg') },
            { property: 'gap', value: t('space.xl'), scope: 'desktop' }
          ]
        },
        {
          kind: 'text',
          id: 'heading',
          tag: 'h2',
          text: { $prop: 'heading' },
          when: { $prop: 'heading' },
          styles: [{ property: 'textStyle', value: t('text.h2') }]
        },
        {
          kind: 'text',
          id: 'intro',
          tag: 'p',
          text: { $prop: 'intro' },
          when: { $prop: 'intro' },
          styles: [{ property: 'color', value: t('color.muted') }]
        },
        // The theme's Table block shows the whole table: its cells, column headings, scrolling on a phone and search. The
        // first column names each row, and stays in view while a narrow screen scrolls the plans past it.
        {
          kind: 'instance',
          id: 'table',
          componentId: 'block.table',
          props: [
            { name: 'table', value: { $prop: 'comparison' } },
            { name: 'rowHeaders', value: true }
          ]
        }
      ],
      parts: [
        { id: 'heading', nodeId: 'heading', label: 'Heading', styleControls: ['textStyle', 'color'] },
        { id: 'intro', nodeId: 'intro', label: 'Introduction', styleControls: ['textStyle', 'color'] }
      ],
      variantAxes: [toneAxis([{ nodeId: 'intro', property: 'color', value: t('color.on-inverse') }])]
    }
  }
];

/** Every token a blueprint styles with. */
const blueprintTokens = (b: ComponentBlueprint): string[] =>
  [...JSON.stringify(b.args).matchAll(/\{"token":"([^"]+)"\}/g)].map((m) => m[1]);

/**
 * Whether the site can place every theme block a blueprint places by componentId, with each property it sets, and each
 * of the blueprint's properties it binds of the same type: the installed copy when the site has one (the copy the
 * engine places), otherwise the theme's.
 */
function blocksPlaceable(state: ProjectState, b: ComponentBlueprint): boolean {
  const own = new Map((b.args.properties ?? []).map((p) => [p.name, p.type]));
  return (b.args.nodes ?? []).every((n) => {
    if (n.kind !== 'instance' || n.componentId === undefined) return true;
    const themed = catalogueComponent(state, n.componentId);
    const def = themed && Object.hasOwn(state.components, themed.id) ? state.components[themed.id] : themed;
    return (
      !!def &&
      (n.props ?? []).every((p) => {
        if (!Object.hasOwn(def.properties, p.name)) return false;
        const bound = p.value && typeof p.value === 'object' && '$prop' in p.value ? own.get(String(p.value.$prop)) : undefined;
        return bound === undefined || def.properties[p.name].type === bound;
      })
    );
  });
}

/** Whether `phrase` (a word, or words separated by spaces) is in `seq`, its words adjacent and in order within a clause. */
function hasPhrase(seq: string[], phrase: string | string[]): boolean {
  const want = typeof phrase === 'string' ? phrase.split(' ') : phrase;
  return seq.some((_, i) => want.every((w, j) => seq[i + j] === w));
}

/**
 * The blueprints worth showing for a component request: the one or two whose keywords it uses, best first, or the first
 * one when it uses none, so a model always has one worked call to follow. One the request asks for outright (by its
 * intent) comes before those it only shares keywords with, so "pricing" alone keeps the plan cards and "compare plans"
 * gets the table. Only blueprints whose every token the site has, and whose theme blocks it can place, are offered.
 */
export function retrieveBlueprints(state: ProjectState, request: string, limit = 2): ComponentBlueprint[] {
  // Words, with the punctuation between clauses kept so a phrase never spans two ("Price. List the plans").
  const seq = request.toLowerCase().match(/[a-z0-9]+|[.;:!?,()]/g) ?? [];
  const asked = new Set(seq);
  const tokens = new Set(declaredTokens(state).map((tk) => tk.id));
  const usable = COMPONENT_BLUEPRINTS.filter((b) => blueprintTokens(b).every((id) => tokens.has(id)) && blocksPlaceable(state, b));
  const scored = usable
    .map((b, order) => ({
      b,
      order,
      intent: (b.intent ?? []).some((p) => hasPhrase(seq, p)),
      score: b.keywords.reduce((n, k) => n + (asked.has(k) ? 1 : 0), 0)
    }))
    .filter((x) => x.intent || x.score > 0)
    .sort((a, b) => Number(b.intent) - Number(a.intent) || b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map((x) => x.b);
  return scored.length ? scored : usable.slice(0, 1);
}

/** The compact form shown to the model: what it builds, and the call that builds it. */
export const blueprintSection = (b: ComponentBlueprint) => ({ for: b.description, upsert_managed_component: b.args });
