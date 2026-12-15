import { useEffect, useId, useMemo, useState } from 'react';
import { ELEMENT_PAIR_PREFIX } from '@shared/element-defaults';
import { CircleCheck, CircleHelp, TriangleAlert } from 'lucide-react';
import { readableShade } from '@shared/palette';
import {
  evaluatePairs,
  formatRatio,
  isFailing,
  pairsOf,
  relativeLuminance,
  suggestForeground,
  READABLE_TEXT_COLORS,
  type ContrastPair,
  type FailingPair,
  type ForegroundSuggestion,
  type PairResult
} from '@shared/contrast';
import type { TokenDef } from '@shared/types';
import { resolveCssColor } from '../lib/color';
import { Disclosure } from '../components/Disclosure';
import { sayContrast, useTransitionAnnouncement } from '../lib/announce';

/** The colour pairs a theme declares, read against the project's current colours, with what to offer for each that fails. */
export interface ContrastModel {
  tokens: TokenDef[];
  pairs: ContrastPair[];
  results: PairResult[];
  offers: Map<string, ForegroundSuggestion | null>;
}

export function buildContrastModel(tokens: TokenDef[], pairs: readonly ContrastPair[] = []): ContrastModel {
  const results = evaluatePairs(tokens, pairs, resolveCssColor);
  const offers = new Map(results.filter(isFailing).map((r) => [r.pair.id, suggestForeground(tokens, pairs, r, resolveCssColor)] as const));
  return { tokens, pairs: [...pairs], results, offers };
}

/** Takes a suggested colour; the button it came from is passed so focus can be put back when it goes. */
export type UseSuggestionHandler = (s: ForegroundSuggestion, trigger: HTMLElement) => void;

/** Pairs the Basics preview shows, when the theme declares them: the button at rest and on hover, and brand-coloured text on the page. */
export const BASICS_PAIR_IDS = ['button', 'button-hover', 'brand-text-background'];

const CHOICE_NAMES: Record<string, string> = {
  [READABLE_TEXT_COLORS[0]]: 'white',
  [READABLE_TEXT_COLORS[1]]: 'dark',
  [READABLE_TEXT_COLORS[2]]: 'black'
};

const refOf = (v: unknown) => (v && typeof v === 'object' && 'token' in (v as object) ? String((v as { token: string }).token) : null);
const labelOf = (model: ContrastModel, id: string) => model.tokens.find((t) => t.id === id)?.label ?? id;
const bgTokens = (p: ContrastPair) => (typeof p.bg === 'string' ? [p.bg] : [p.bg.mix[0], p.bg.mix[2]]);
const lowerFirst = (s: string) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;
const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** Results that fail, for a token as either colour of a pair, or because a colour that follows it does. */
/**
 * The pairs a colour's row speaks for. A pair one of the site's element defaults makes (#5386) is said, and fixed, in
 * Elements: a colour's row neither lists it, counts it as unmeasured, nor promises its shade fixes it.
 */
const rowPairIds = (model: ContrastModel, tokenId: string) =>
  new Set(
    pairsOf(model.pairs, tokenId, model.tokens, { owned: true })
      .map((p) => p.id)
      .filter((pid) => !pid.startsWith(ELEMENT_PAIR_PREFIX))
  );

export function failingFor(model: ContrastModel, tokenId: string): FailingPair[] {
  const ids = rowPairIds(model, tokenId);
  return model.results.filter(isFailing).filter((r) => ids.has(r.pair.id));
}

/** The unreadable pairs by name, then whether any pair could not be checked: what the status region follows. */
export const contrastKey = (model: ContrastModel) =>
  `${model.results
    .filter(isFailing)
    .map((r) => r.pair.use)
    .join('|')}\n${model.results.some((r) => r.status === 'unknown') ? 'unknown' : ''}`;

/** The status text, announced once the colours have stopped changing, so a picker drag across a threshold does not chatter. */
export function useContrastStatus(model: ContrastModel): string {
  const key = contrastKey(model);
  const [settled, setSettled] = useState(key);
  useEffect(() => {
    const t = setTimeout(() => setSettled(key), 700);
    return () => clearTimeout(t);
  }, [key]);
  return useTransitionAnnouncement(settled, sayContrast);
}

/**
 * The ratio and verdict in words and an icon, so it never rests on colour alone. Only a failing icon takes a hue:
 * the words stay in the panel's own text colours, so a pass is quiet and a fail is found by its icon.
 */
function Verdict({ r }: { r: PairResult }) {
  if (r.status === 'unknown')
    return (
      <span className="ss-verdict unknown">
        <CircleHelp aria-hidden="true" />
        Can’t be checked
      </span>
    );
  const pass = r.status === 'pass';
  return (
    <span className={`ss-verdict ${r.status}`}>
      {pass ? <CircleCheck aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
      <span className="ss-ratio">{formatRatio(r.ratio)}:1</span>
      <span>{pass ? (isOutlinePair(r.pair) ? 'Visible' : 'Readable') : `Needs ${r.min}:1`}</span>
    </span>
  );
}

/** "is" or "are" for a pair's use, by its subject: "Button text on hover is", "Brand-colored links on cards are". */
const verbFor = (use: string) =>
  /s$/i.test(
    use
      .split(/\s(?:on|in|over)\s/)[0]
      .trim()
      .split(/\s+/)
      .pop() ?? ''
  )
    ? 'are'
    : 'is';

/** A line drawn round something (a focus outline, a border) rather than words: measured at 3:1, and shown as a ring. */
const isOutlinePair = (p: ContrastPair) => (p.min ?? 4.5) < 4.5 && /outline|focus|border|ring|edge/i.test(p.use);
/** An outline is seen, not read: all outlines say "see", none say "read", and a mix says both. */
export const summaryLead = (failing: Array<{ pair: ContrastPair }>) => {
  const outlines = failing.filter((r) => isOutlinePair(r.pair)).length;
  return outlines === 0 ? 'Hard to read' : outlines === failing.length ? 'Hard to see' : 'Hard to read or see';
};
const hardTo = (p: ContrastPair) => (isOutlinePair(p) ? 'hard to see' : 'hard to read');
const isLinkPair = (p: ContrastPair) => p.fg === 'color.brand' || /link/i.test(p.use);
const sampleLabel = (p: ContrastPair) =>
  isLinkPair(p) ? 'Link' : /button/i.test(p.use) ? (p.state === 'hover' ? 'Hover' : 'Button') : 'Text';

/** The two colours of a pair as the site shows them, the word in the shape it takes there. Hatched when one of them cannot be known. */
function Sample({ r }: { r: PairResult }) {
  if (r.status === 'unknown') return <span className="ss-sample none" aria-hidden="true" />;
  // An outline is drawn as one, on the ground it sits on: a 3:1 check is about a line being seen, not words read.
  if (isOutlinePair(r.pair))
    return (
      <span
        className="ss-sample ring"
        style={{ background: r.bg, boxShadow: `inset 0 0 0 4px ${r.bg}, inset 0 0 0 6px ${r.fg}, 0 0 0 1px var(--border-control)` }}
        aria-hidden="true"
      />
    );
  return (
    <span className={`ss-sample${isLinkPair(r.pair) ? ' link' : ''}`} style={{ background: r.bg, color: r.fg }} aria-hidden="true">
      {sampleLabel(r.pair)}
    </span>
  );
}

/** One pair as a row: a sample in its colours, what it colours, and how readable it is. */
function PairRow({ r, use }: { r: PairResult; /** Shorter words for where it is, when the row already names the colour. */ use?: string }) {
  return (
    <li className={`ss-pair ${r.status}`}>
      <Sample r={r} />
      <span className="ss-pair-use">{use ?? r.pair.use}</span>
      <Verdict r={r} />
    </li>
  );
}

/** Opens a colour's row in Colors, so a note that names a colour to change is also the way to it. */
export type JumpToColor = (tokenId: string) => void;

/** Colours named in a note, each a jump to its row when a jump is given; the text reads the same either way. */
function Names({ model, ids, onJump, or }: { model: ContrastModel; ids: string[]; onJump?: JumpToColor; or?: boolean }) {
  return (
    <>
      {ids.map((id, i) => (
        <span key={id}>
          {i > 0 && (i === ids.length - 1 ? (or ? ' or ' : ' and ') : ', ')}
          {onJump ? (
            <button type="button" className="link-btn ss-jump" onClick={() => onJump(id)}>
              {labelOf(model, id)}
            </button>
          ) : (
            labelOf(model, id)
          )}
        </span>
      ))}
    </>
  );
}

/** What taking the offer makes readable that is not today, by what it colours. */
function fixedUses(model: ContrastModel, s: ForegroundSuggestion): string[] {
  const was = new Map(model.results.map((r) => [r.pair.id, r.status]));
  return s.after.filter((r) => r.status === 'pass' && was.get(r.pair.id) === 'fail').map((r) => r.pair.use);
}

/** Uses in a sentence: "text on all 3 backgrounds" when they are one thing on several grounds, else each by name. */
function usesPhrase(uses: string[]): string {
  const parts = uses.map((u) => /^(.*?)\s(on|in)\s(.*)$/.exec(u));
  if (uses.length > 2 && parts.every((m) => m && m[1] === parts[0]![1]))
    return `${lowerFirst(parts[0]![1])} on all ${uses.length} backgrounds`;
  return list(uses.map(lowerFirst));
}

/** What a group's pairs colour, without the ground: "Brand-colored links", "Keyboard focus outline". */
const subjectOf = (use: string) => use.replace(/\s(?:on|in|over)\s.*$/, '');

/** What the offer is called in a sentence: "Dark text", or the value itself. */
const choiceSubject = (s: ForegroundSuggestion) =>
  CHOICE_NAMES[s.value] ? `${CHOICE_NAMES[s.value].charAt(0).toUpperCase()}${CHOICE_NAMES[s.value].slice(1)} text` : s.value;

/**
 * The trade in one line, read before the button, with the offer as its subject so it is not read as the advice above
 * it: "Dark text fixes button text, but makes button text on hover and 2 others hard to read." The break named is one
 * in the same group as the fix where there is one (shown beside it), the rest counted.
 */
function tradeOf(model: ContrastModel, s: ForegroundSuggestion): string {
  const fixes = fixedUses(model, s);
  const subject = choiceSubject(s);
  const head = fixes.length ? `${subject} fixes ${usesPhrase(fixes)}` : '';
  if (!s.breaks.length) return head && `${head}.`;
  // Each thing named once, its states folded in: "light button text (at rest and on hover)". The fix's own group first.
  const groups = [
    ...new Set(
      [...s.breaks]
        .sort((a, b) => Number(!s.after.some((x) => x.pair.id === a.pair.id)) - Number(!s.after.some((x) => x.pair.id === b.pair.id)))
        .map((r) => r.pair.group)
    )
  ];
  const names = groups.map((g) => {
    const inGroup = s.breaks.filter((r) => r.pair.group === g);
    const states = new Set(inGroup.map((r) => r.pair.state));
    if (inGroup.length > 1 && states.size > 1)
      return `${lowerFirst(subjectOf(inGroup.find((r) => r.pair.state === 'rest')!.pair.use))} (at rest and on hover)`;
    return list(inGroup.map((r) => lowerFirst(r.pair.use)));
  });
  const breaks = `${list(names)} hard to read`;
  return head ? `${head}, but makes ${breaks}.` : `${subject} makes ${breaks}.`;
}

/** After the button: what stays hard to read with the suggestion, and which colour to change for what it leaves. */
function Consequence({
  model,
  s,
  onJump,
  named
}: {
  model: ContrastModel;
  s: ForegroundSuggestion;
  onJump?: JumpToColor;
  named?: boolean;
}) {
  const left = [...s.breaks, ...s.after.filter(isFailing)].filter((r, i, all) => all.findIndex((o) => o.pair.id === r.pair.id) === i);
  if (!left.length) return null;
  const broken = new Set(s.breaks.map((r) => r.pair.id));
  const still = left.filter((r) => !broken.has(r.pair.id));
  const ids = [...new Set(left.flatMap((r) => (r.pair.fixable === false ? [r.pair.fg] : bgTokens(r.pair))).filter((id) => id !== s.token))];
  return (
    <>
      {still.length > 0 && `${list(still.map((r) => r.pair.use).map((u, i) => (i ? lowerFirst(u) : u)))} would still be hard to read. `}
      {ids.length > 0 && (
        <>
          {/* After a sentence that ends on something else ("Links stay hard to read."), "those" would point at the wrong thing. */}
          Change <Names model={model} ids={ids} onJump={onJump} /> to fix{' '}
          {named
            ? `what ${choiceSubject(s).toLowerCase()} breaks`
            : `${left.length > 1 ? 'those' : 'that'}${s.breaks.length ? ' too' : ''}`}
          .
        </>
      )}
    </>
  );
}

/** The offer's label: short on the row of the colour it sets, and naming that colour anywhere else. */
function offerLabel(s: ForegroundSuggestion, target: string, own: boolean, fixes: string[]): { shown: string; hidden: string } {
  const choice = CHOICE_NAMES[s.value];
  if (own)
    return choice ? { shown: `Use ${choice} text`, hidden: ` for ${target}` } : { shown: `Use ${s.value}`, hidden: ` for ${target}` };
  // Away from its own row the offer takes the name of what it fixes, as the rows above call it: "Use dark button text".
  if (choice && fixes.length === 1 && /\btext$/i.test(fixes[0]))
    return { shown: `Use ${choice} ${lowerFirst(fixes[0])}`, hidden: ` (sets ${target})` };
  if (choice && /\btext\b/i.test(target)) return { shown: `Use ${choice} ${lowerFirst(target)}`, hidden: '' };
  return { shown: `Set ${target} to ${choice ?? s.value}`, hidden: '' };
}

/** The offer to use a readable text colour: what it fixes and costs, then the button, then what it leaves. */
function UseSuggestion({
  model,
  s,
  onUse,
  onJump,
  own,
  instead,
  stays
}: {
  model: ContrastModel;
  s: ForegroundSuggestion;
  onUse: UseSuggestionHandler;
  onJump?: JumpToColor;
  own: boolean;
  instead?: string;
  stays?: string;
}) {
  const id = useId();
  const target = model.tokens.find((t) => t.id === s.token);
  const name = target?.label ?? s.token;
  const follows = target ? refOf(target.value) : null;
  const note = hasConsequence(s);
  // After advice to change another colour, the offer is introduced as the other route, not the next step.
  const plain = tradeOf(model, s);
  const trade = plain && instead ? `${instead} ${lowerFirst(plain)}${stays ? ` ${stays}` : ''}` : plain;
  const label = offerLabel(s, name, own, fixedUses(model, s));
  // The button previews its own result: the suggested text colour on the ground it was failing on.
  const fixed = s.after.find((r) => r.pair.fg === s.token && r.status === 'pass');
  const described = [trade && `${id}-trade`, (follows || note) && `${id}-note`].filter(Boolean).join(' ');
  return (
    <div className="ss-contrast-fix">
      {/* The trade comes before the button, so its cost is read before it is pressed. */}
      {trade && (
        <p className="ss-contrast-trade" id={`${id}-trade`}>
          {trade}
        </p>
      )}
      <button type="button" className="btn btn-sm" aria-describedby={described || undefined} onClick={(e) => onUse(s, e.currentTarget)}>
        {fixed && fixed.status === 'pass' ? (
          <span className="ss-ink" style={{ background: fixed.bg, color: fixed.fg }} aria-hidden="true">
            Aa
          </span>
        ) : (
          <span className="ss-chip" style={{ background: s.value }} aria-hidden="true" />
        )}
        <span>
          {label.shown}
          {label.hidden && <span className="sr-only">{label.hidden}</span>}
        </span>
        <span className="ss-offer-value">{s.value}</span>
      </button>
      {(follows || note) && (
        <p className="ss-contrast-note" id={`${id}-note`}>
          {follows && `${name} gets its own color; it stops following ${labelOf(model, follows)}. `}
          {note && <Consequence model={model} s={s} onJump={onJump} named={!!stays} />}
        </p>
      )}
    </div>
  );
}

const shades = new WeakMap<ContrastModel, Map<string, ReturnType<typeof readableShade>>>();

/** The nearest shade of a colour that reads everywhere it is used, as one undoable change; null when there is none. */
export function shadeFor(model: ContrastModel, tokenId: string) {
  let known = shades.get(model);
  if (!known) shades.set(model, (known = new Map()));
  if (!known.has(tokenId)) known.set(tokenId, readableShade(model.tokens, model.pairs, tokenId, resolveCssColor));
  return known.get(tokenId) ?? null;
}

const useShade = (model: ContrastModel, tokenId: string) => useMemo(() => shadeFor(model, tokenId), [model, tokenId]);

/** The colour a token's value comes from, following the colours it is set to follow. */
function rootOf(model: ContrastModel, id: string): string {
  const seen = new Set<string>();
  for (let cur = id; ;) {
    const ref = refOf(model.tokens.find((t) => t.id === cur)?.value);
    if (!ref || seen.has(ref)) return cur;
    seen.add(cur);
    cur = ref;
  }
}

/**
 * The colour whose nearest readable shade fixes a failing pair, when one does: of the pair's colours (followed to the
 * ones they come from), the one that is part of the most failing pairs, so the brand is named over the text on it.
 */
export function shadeOwner(model: ContrastModel, r: PairResult): string | null {
  const ids = [...new Set([r.pair.fg, ...bgTokens(r.pair)].map((id) => rootOf(model, id)))].filter((id) => shadeFor(model, id));
  return ids.sort((a, b) => failingFor(model, b).length - failingFor(model, a).length)[0] ?? null;
}

/**
 * The one-step fix for a colour that is hard to read: the nearest shade of it, in its own hue, that keeps every pair it
 * is part of readable and spoils none that reads today. The button shows the shade and says which way it moves.
 */
function ShadeFix({
  model,
  tokenId,
  shade,
  onUse,
  what,
  called,
  seen,
  describedBy
}: {
  model: ContrastModel;
  tokenId: string;
  shade: { value: string; darker: boolean };
  onUse: UseSuggestionHandler;
  what?: string;
  called?: string;
  seen?: boolean;
  /** The sentence that already says what is wrong: then the button alone follows it, described by it. */
  describedBy?: string;
}) {
  const id = useId();
  const label = labelOf(model, tokenId);
  const s: ForegroundSuggestion = { token: tokenId, value: shade.value, after: [], everyState: true, breaks: [] };
  return (
    <div className="ss-contrast-fix">
      {!describedBy && (
        <p className="ss-contrast-note ss-contrast-lead" id={`${id}-why`}>
          {called ? `A ${shade.darker ? 'darker' : 'lighter'} ${called}` : `A ${shade.darker ? 'darker' : 'lighter'} shade of ${label}`}{' '}
          makes {what} {seen ? 'easy to see' : 'readable'}.
        </p>
      )}
      <button type="button" className="btn btn-sm" aria-describedby={describedBy ?? `${id}-why`} onClick={(e) => onUse(s, e.currentTarget)}>
        <span className="ss-chip" style={{ background: shade.value }} aria-hidden="true" />
        <span>
          {shade.darker ? 'Darken' : 'Lighten'} {called ?? label}
        </span>
        <span className="ss-offer-value">{shade.value}</span>
      </button>
    </div>
  );
}

const hasConsequence = (s: ForegroundSuggestion) => s.breaks.length > 0 || s.after.some(isFailing);

/** Whether a token comes to a colour that can be measured, following the colours it links to. */
function measurable(model: ContrastModel, id: string, seen = new Set<string>()): boolean {
  const t = model.tokens.find((x) => x.id === id);
  if (!t || seen.has(id)) return false;
  seen.add(id);
  const ref = refOf(t.value);
  if (ref) return measurable(model, ref, seen);
  return typeof t.value === 'string' && !!resolveCssColor(t.value);
}

/**
 * For pairs no offered text colour fixes: which colour to change instead, said once for the row. A group with a
 * pair that cannot be measured gets no verdict on which colour would read; it names the colour to check instead.
 */
function ChangeInstead({
  model,
  results,
  onJump,
  self
}: {
  model: ContrastModel;
  results: FailingPair[];
  onJump?: JumpToColor;
  self?: string;
}) {
  const rs = results.filter((r) => r.pair.fixable !== false && !model.offers.get(r.pair.id));
  if (!rs.length) return null;
  const groups = new Set(rs.map((r) => r.pair.group));
  const unchecked = model.results.filter((r) => r.status === 'unknown' && groups.has(r.pair.group));
  const blind = [...new Set(unchecked.flatMap((r) => [r.pair.fg, ...bgTokens(r.pair)]).filter((id) => !measurable(model, id)))];
  const name = (ids: string[]) => {
    const others = ids.filter((id) => id !== self);
    if (!others.length) return 'this color';
    return ids.includes(self ?? '') ? (
      <>
        this color or <Names model={model} ids={others} onJump={onJump} or />
      </>
    ) : (
      <Names model={model} ids={others} onJump={onJump} or />
    );
  };
  if (unchecked.length)
    return (
      <p className="ss-contrast-note">
        No readable text color can be worked out while {blind.length ? name(blind) : 'one of its backgrounds'} can’t be checked. Give{' '}
        {blind.length > 1 ? 'them plain colors' : 'it a plain color'} first.
      </p>
    );
  const sentences: Array<{ key: string; lead: string; ids: string[]; it: string }> = [];
  const hover = rs.filter((r) => r.pair.state === 'hover');
  const rest = rs.filter((r) => r.pair.state !== 'hover');
  const ids = (list: FailingPair[]) => [...new Set(list.flatMap((r) => bgTokens(r.pair).filter((id) => id !== r.pair.fg)))];
  if (rest.length)
    sentences.push({ key: 'rest', lead: 'No suggested text color reads on all of these backgrounds.', ids: ids(rest), it: 'this' });
  if (hover.length)
    sentences.push({ key: 'hover', lead: 'Text that reads on the button does not read on its hover color.', ids: ids(hover), it: 'it' });
  return (
    <>
      {sentences.map((s) => (
        <p key={s.key} className="ss-contrast-note">
          {s.lead} Change {name(s.ids)} to fix {s.it}.
        </p>
      ))}
    </>
  );
}

/**
 * Which way a colour that is unreadable as text must move, and the ground that decides it. Darker text has to reach
 * the target against the darkest ground it sits on, lighter text against the lightest; a direction is offered only
 * when some colour can reach it there, and the nearer one when both can. When neither can, no single colour reads
 * on every ground, and the grounds that pull apart are named instead.
 */
type Way =
  { direction: 'darker' | 'lighter'; ground: string; now: number; target: number; partial: boolean } | { apart: [string, string] } | null;
function directionFor(model: ContrastModel, group: string): Way {
  const inGroup = model.results.filter((r) => r.pair.group === group);
  const measured = inGroup.filter((r): r is Exclude<PairResult, { status: 'unknown' }> => r.status !== 'unknown');
  const lum = (css: string) => {
    const c = resolveCssColor(css);
    return c ? relativeLuminance(c) : null;
  };
  const grounds = measured.flatMap((r) => {
    const l = lum(r.bg);
    return l === null ? [] : [{ r, l, use: r.pair.use.replace(/^.*?\s(?:on|in)\s/, '') }];
  });
  if (!grounds.length) return null;
  const min = Math.max(...grounds.map((g) => g.r.min));
  const darkest = grounds.reduce((a, b) => (b.l < a.l ? b : a));
  const lightest = grounds.reduce((a, b) => (b.l > a.l ? b : a));
  // Darkest text colour allowed against the darkest ground, lightest allowed against the lightest.
  const darkerCeiling = (darkest.l + 0.05) / min - 0.05;
  const lighterFloor = min * (lightest.l + 0.05) - 0.05;
  const canDarker = darkerCeiling >= 0;
  const canLighter = lighterFloor <= 1;
  if (!canDarker && !canLighter) return { apart: [lightest.use, darkest.use] };
  const now = lum(measured[0]?.fg ?? '') ?? 0.5;
  const darker = canDarker && (!canLighter || Math.max(0, now - darkerCeiling) <= Math.max(0, lighterFloor - now));
  const decides = darker ? darkest : lightest;
  return {
    direction: darker ? 'darker' : 'lighter',
    ground: decides.use,
    now: decides.r.ratio,
    target: darker ? darkerCeiling : lighterFloor,
    partial: measured.length < inGroup.length
  };
}

/**
 * The fix for text that only its own colour can fix, as an edit with its stopping point: "Darken Brand until
 * brand-colored links reach 4.5:1 on alternate sections, the hardest background (now 1.27:1)." When no colour
 * darker or lighter than every ground reads on all of them, only a mid-tone can, so that is what it says.
 */
function wayText(way: Way, color: string, things: string, min: number, short = false): string {
  const reach = verbFor(things) === 'are' ? 'reach' : 'reaches';
  if (!way) return `A ${color} further from its backgrounds keeps ${lowerFirst(things)} readable.`;
  if ('apart' in way)
    return `No ${color} darker or lighter than both ${way.apart[0]} and ${way.apart[1]} reads on both. Try a mid-tone, or make those backgrounds more alike.`;
  const verb = way.direction === 'darker' ? 'Darken' : 'Lighten';
  // Under a flag that already names the hardest background and its ratio, the edit and its target are enough.
  if (short) return `${verb} ${color} until ${lowerFirst(things)} ${reach} ${min}:1.`;
  return `${verb} ${color} until ${lowerFirst(things)} ${reach} ${min}:1 on ${way.ground}, the hardest background${way.partial ? ' that can be checked' : ''} (now ${formatRatio(way.now)}:1).`;
}

/**
 * Failing pairs drawn on the colour that is being moved (a button on the brand colour) that the move fixes too, read
 * at its stopping point: the lightness the advice asks for, against their text colour as it is.
 */
function alsoFixed(way: Way, color: string, failing: FailingPair[]): string[] {
  if (!way || !('direction' in way)) return [];
  return failing
    .filter((r) => r.pair.bg === color)
    .filter((r) => {
      const c = resolveCssColor(r.fg);
      if (!c) return false;
      const fg = relativeLuminance(c);
      const t = Math.min(1, Math.max(0, way.target));
      return (Math.max(fg, t) + 0.05) / (Math.min(fg, t) + 0.05) >= r.min;
    })
    .map((r) => lowerFirst(r.pair.use));
}

/** One offer per distinct suggestion among these results. */
function offersFor(model: ContrastModel, results: PairResult[]): ForegroundSuggestion[] {
  const out = new Map<string, ForegroundSuggestion>();
  for (const r of results) {
    const s = model.offers.get(r.pair.id);
    if (s && !out.has(`${s.token}:${s.value}`)) out.set(`${s.token}:${s.value}`, s);
  }
  return [...out.values()];
}

/**
 * Unreadable pairs a token belongs to, under its row in Colors: one line per thing that is hard to read, then what to
 * do. The fix this colour owns comes first; a fix that lives on another colour's row is a one-line pointer there.
 */
export function ContrastFlags({
  model,
  tokenId,
  onUse,
  onJump,
  onShowAll,
  expanded,
  controls
}: {
  model: ContrastModel;
  tokenId: string;
  onUse: UseSuggestionHandler;
  onJump?: JumpToColor;
  onShowAll?: () => void;
  expanded?: boolean;
  controls?: string;
}) {
  const failing = failingFor(model, tokenId);
  const shade = useShade(model, tokenId);
  // While the details are closed it opens them (a disclosure, so it says so); once open it only takes focus there.
  const showAll = onShowAll && (
    <>
      {' '}
      {expanded ? (
        <button type="button" className="link-btn ss-jump" onClick={onShowAll}>
          See the list below
        </button>
      ) : (
        <button type="button" className="link-btn ss-jump" aria-expanded={false} aria-controls={controls} onClick={onShowAll}>
          Show all
          <span className="sr-only"> contrast for this color</span>
        </button>
      )}
    </>
  );
  if (!failing.length) {
    // Nothing fails, but a pair could not be measured: one quiet line, so the row is not read as all clear.
    const ids = rowPairIds(model, tokenId);
    const unknown = model.results.filter((r) => r.status === 'unknown' && ids.has(r.pair.id));
    if (!unknown.length) return null;
    const blind = [...new Set(unknown.flatMap((r) => [r.pair.fg, ...bgTokens(r.pair)]).filter((id) => !measurable(model, id)))];
    return (
      <div className="ss-contrast-flags">
        <p className="ss-flag unknown">
          <CircleHelp aria-hidden="true" />
          <span>
            {unknown[0].pair.use}
            {unknown.length > 1 ? ` and ${unknown.length - 1} more` : ''} can’t be checked
            {blind.length ? (
              <>
                {' '}
                until{' '}
                {blind.includes(tokenId) ? (
                  'this color has'
                ) : (
                  <>
                    <Names model={model} ids={blind} onJump={onJump} /> {blind.length > 1 ? 'have' : 'has'}
                  </>
                )}{' '}
                a plain color.
              </>
            ) : (
              '.'
            )}
            {unknown.length > 1 && showAll}
          </span>
        </p>
      </div>
    );
  }
  // One line per thing that is unreadable (a button, text on three grounds): its worst case, and how many others are low too.
  const worst = new Map<string, { r: FailingPair; others: number }>();
  for (const r of failing) {
    const seen = worst.get(r.pair.group);
    worst.set(r.pair.group, { r: !seen || r.ratio < seen.r.ratio ? r : seen.r, others: seen ? seen.others + 1 : 0 });
  }
  // Another colour's nearest shade fixes these (Brand, for the text on it): that row has the whole answer, so this
  // one points there and offers nothing that would compete with it.
  const owners = shade ? [] : failing.map((r) => shadeOwner(model, r));
  const owned = !shade && owners.every((id) => id && id !== tokenId) ? [...new Set(owners as string[])] : [];
  const settled = !!shade || owned.length > 0;
  const worstAll = [...failing].sort((a, b) => a.ratio - b.ratio)[0];
  const offers = offersFor(model, failing);
  const own = offers.filter((s) => s.token === tokenId || !onJump);
  const elsewhere = offers.filter((s) => !own.includes(s));
  // Text no other colour can fix (brand-coloured links): which way to move it, or which colour to change.
  const fixedOnlyByFg = [...new Set(failing.filter((r) => r.pair.fixable === false).map((r) => r.pair.group))];
  return (
    <div className="ss-contrast-flags">
      {owned.length > 0 ? (
        // Fixed on another row (Brand, for the text on it): one line, and the way there. The ratios are in the details.
        <p className="ss-flag elsewhere">
          <TriangleAlert aria-hidden="true" />
          <span>
            {worstAll.pair.use} {verbFor(worstAll.pair.use)} {hardTo(worstAll.pair)}. The fix is on{' '}
            <Names model={model} ids={owned} onJump={onJump} />.
          </span>
        </p>
      ) : shade ? (
        // This colour's own shade fixes all of it: one line for the problem, then the fix, then every pair on request.
        <>
          <p className="ss-flag">
            <TriangleAlert aria-hidden="true" />
            <span>
              {failing.length === 1 ? (
                <>
                  {worstAll.pair.use} {verbFor(worstAll.pair.use)} {hardTo(worstAll.pair)}:{' '}
                  <span className="ss-ratio">{formatRatio(worstAll.ratio)}:1</span>, needs {worstAll.min}:1.
                </>
              ) : (
                <>
                  {summaryLead(failing)} in {failing.length} places. Worst: {lowerFirst(worstAll.pair.use)},{' '}
                  <span className="ss-ratio">{formatRatio(worstAll.ratio)}:1</span>.
                </>
              )}
            </span>
          </p>
          <ShadeFix
            model={model}
            tokenId={tokenId}
            shade={shade}
            onUse={onUse}
            what={failing.length > 1 ? 'all of them' : 'it'}
            seen={[...worst.values()].every(({ r }) => isOutlinePair(r.pair))}
          />
          {failing.length > 1 && onShowAll && <p className="ss-contrast-note ss-flag-all">{showAll}</p>}
        </>
      ) : (
        <>
          <ul className="ss-pairs">
            {[...worst.values()].map(({ r, others }) => (
              <li key={r.pair.group} className="ss-flag">
                <TriangleAlert aria-hidden="true" />
                <span>
                  {r.pair.use} {verbFor(r.pair.use)} {hardTo(r.pair)}: <span className="ss-ratio">{formatRatio(r.ratio)}:1</span>, needs{' '}
                  {r.min}:1.
                  {others > 0 && (
                    <span className="ss-flag-more">
                      {' '}
                      Also low in {others} other {others === 1 ? 'place' : 'places'}.
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {/* Every pair, with its sample and ratio, is one link away: said once for the row, not on each line. */}
          {failing.length > worst.size && onShowAll && <p className="ss-contrast-note ss-flag-all">{showAll}</p>}
        </>
      )}
      {!settled &&
        fixedOnlyByFg.map((group) => {
          const r = failing.find((x) => x.pair.group === group)!;
          const way = directionFor(model, group);
          if (r.pair.fg === tokenId) {
            const flagged = worst.get(group)?.r;
            const short = !!way && 'direction' in way && !!flagged && flagged.pair.use.endsWith(way.ground) && !way.partial;
            const too = alsoFixed(way, tokenId, failing);
            return (
              <p key={`dir-${group}`} className="ss-contrast-note ss-contrast-lead">
                {wayText(way, labelOf(model, tokenId), subjectOf(r.pair.use), r.min, short)}
                {too.length > 0 && ` That fixes ${list(too)} too.`}
              </p>
            );
          }
          return (
            <p key={`dir-${group}`} className="ss-contrast-note">
              {way && 'apart' in way ? (
                wayText(way, labelOf(model, r.pair.fg), subjectOf(r.pair.use), r.min)
              ) : (
                <>
                  Change <Names model={model} ids={[r.pair.fg]} onJump={onJump} /> to fix {worst.size > 1 ? lowerFirst(r.pair.use) : 'this'}
                  .
                </>
              )}
            </p>
          );
        })}
      {!settled &&
        own.map((s) => (
          <UseSuggestion key={`${s.token}:${s.value}`} model={model} s={s} onUse={onUse} onJump={onJump} own={s.token === tokenId} />
        ))}
      {/* An offer lives on the row of the colour it sets; another colour's row points there rather than repeating it. */}
      {!settled &&
        elsewhere.map((s) => {
          const fixesAll = [...worst.values()].every(({ r }) => s.after.some((a) => a.pair.group === r.pair.group));
          return (
            <p key={`${s.token}:${s.value}`} className="ss-contrast-note">
              {fixesAll ? 'A fix is offered on ' : `A fix for ${usesPhrase(fixedUses(model, s))} is offered on `}
              <Names model={model} ids={[s.token]} onJump={onJump} />.
            </p>
          );
        })}
      {!settled && <ChangeInstead model={model} results={failing} onJump={onJump} self={tokenId} />}
    </div>
  );
}

/** Each colour's pairs, as its row speaks for them (a secondary button that takes the text around it counts for the text). */
const rowsOf = new WeakMap<ContrastModel, Map<string, Set<string>>>();
const pairsOfRows = (model: ContrastModel) => {
  let out = rowsOf.get(model);
  if (!out) {
    out = new Map(model.tokens.filter((t) => t.group === 'color').map((t) => [t.id, rowPairIds(model, t.id)] as const));
    rowsOf.set(model, out);
  }
  return out;
};

/**
 * The colours that move a pair's ground: the ground, or a mix's main colour. A 6% tint of Brand over Cards is moved by
 * Cards: Brand barely shows in it.
 */
const groundLevers = (model: ContrastModel, p: ContrastPair) => {
  if (typeof p.bg === 'string') return [p.bg];
  const [a, share, b] = p.bg.mix;
  const [main, minor] = share >= 50 ? [a, b] : [b, a];
  // The main colour first. When it is the text's own colour it moves with the text, so the other one is what parts them.
  return main === p.fg ? [minor] : rootOf(model, main) === rootOf(model, p.fg) ? [main, minor] : [main];
};

/** A colour Colors lists as a row of its own. */
const isRow = (model: ContrastModel, id: string) => model.tokens.some((t) => t.id === id && t.group === 'color');
const linked = (model: ContrastModel, id: string) => !!refOf(model.tokens.find((t) => t.id === id)?.value);

/**
 * For a pair whose text and ground come to one colour through a link (Errors set to follow Background), the colour whose
 * link makes it so: the text when it follows, else the ground that does (a background set to follow the text on it).
 * Only giving that colour its own parts them: a link to break, not a shade to take. Null for any other pair.
 */
function tiedOwner(model: ContrastModel, r: PairResult): string | null {
  const ground = tiedGround(model, r);
  if (!ground) return null;
  return linked(model, r.pair.fg) || !linked(model, ground) ? r.pair.fg : ground;
}
const tiedGround = (model: ContrastModel, r: PairResult) =>
  groundLevers(model, r.pair).find((id) => id !== r.pair.fg && rootOf(model, id) === rootOf(model, r.pair.fg));
/** The other colour of a tied pair: the one `owner` comes to through its link. */
const tiedPartner = (model: ContrastModel, r: PairResult, owner: string) =>
  r.pair.fg === owner ? (tiedGround(model, r) ?? owner) : r.pair.fg;
const tiedFor = (model: ContrastModel, id: string) =>
  model.results.find((r) => isFailing(r) && !r.pair.id.startsWith(ELEMENT_PAIR_PREFIX) && tiedOwner(model, r) === id);

/**
 * The colour whose nearest readable shade fixes a failing pair, for Colors: as shadeOwner, and also a colour the pair
 * takes through the text around it (Primary text, for a secondary button that follows it), so its shade is offered once.
 */
function pickShadeOwner(model: ContrastModel, r: PairResult): string | null {
  const explicit = [r.pair.fg, ...bgTokens(r.pair)].map((id) => rootOf(model, id));
  const through = [...pairsOfRows(model)].filter(([, ids]) => ids.has(r.pair.id)).map(([id]) => id);
  // Only a colour Colors lists can offer its shade there.
  const ids = [...new Set([...explicit, ...through])].filter((id) => isRow(model, id) && shadeFor(model, id));
  return ids.sort((a, b) => failingFor(model, b).length - failingFor(model, a).length)[0] ?? null;
}

/**
 * The colour to change for a failing pair, so the problem is said, and fixed, in one place: the colour whose nearest
 * shade fixes it (Brand, over the text on it), else the text colour a readable offer sets, else the colour only it can
 * move (the text, for brand-coloured links), else the background the advice names. Always one of Colors' rows.
 */
export function fixOwner(model: ContrastModel, r: FailingPair): string {
  const row = (id: string) => isRow(model, id);
  // Text and ground that are one colour through a link: the colour that follows. Text linked to a ground it is drawn on
  // (Errors to Background) owns every pair it fails too, whatever a shade of the colour it follows would do for the rest.
  const tie = tiedOwner(model, r);
  if (tie && row(tie)) return tie;
  if (row(r.pair.fg) && linked(model, r.pair.fg) && tiedFor(model, r.pair.fg)) return r.pair.fg;
  const shade = pickShadeOwner(model, r);
  if (shade) return shade;
  const offer = model.offers.get(r.pair.id);
  if (offer && row(offer.token)) return offer.token;
  const grounds = groundLevers(model, r.pair).filter((id) => id !== r.pair.fg);
  const fg = rootOf(model, r.pair.fg);
  // Text only its own colour can fix: that colour, as the advice moves it. Else the ground as the advice names it
  // (ChangeInstead), not the colour it follows.
  const named = r.pair.fixable === false || !grounds.length ? [fg] : grounds;
  // Failing that, any listed colour the pair is drawn with, so its warning is never on a row Colors doesn't have.
  const reach = [r.pair.fg, ...grounds].flatMap((id) => [id, rootOf(model, id)]);
  return named.find(row) ?? reach.find(row) ?? r.pair.fg;
}

const owners = new WeakMap<ContrastModel, Map<string, FailingPair[]>>();

/**
 * Each failing pair Colors speaks for, under the one colour that fixes it (fixOwner), in the order the pairs fail. A
 * pair an element default makes (#5386) is said, and fixed, in Elements, so it has no owner here.
 */
export function contrastOwners(model: ContrastModel): Map<string, FailingPair[]> {
  let out = owners.get(model);
  if (out) return out;
  out = new Map();
  for (const r of model.results.filter(isFailing)) {
    if (r.pair.id.startsWith(ELEMENT_PAIR_PREFIX)) continue;
    const id = fixOwner(model, r);
    // A pair drawn with no colour Colors lists (a theme's own border tokens): nowhere here to say it.
    if (!isRow(model, id)) continue;
    out.set(id, [...(out.get(id) ?? []), r]);
  }
  owners.set(model, out);
  return out;
}

/** What is wrong, in one plain sentence with no ratios: "Button text and brand-colored links are hard to read." */
export function problemSentence(failing: FailingPair[]): string {
  if (!failing.length) return '';
  const hard = summaryLead(failing).toLowerCase();
  if (failing.length === 1) return `${failing[0].pair.use} ${verbFor(failing[0].pair.use)} ${hard}.`;
  const subjects = [...new Set(failing.map((r) => subjectOf(r.pair.use)))];
  if (subjects.length === 1) return `${subjects[0]} ${verbFor(subjects[0])} ${hard} in ${failing.length} places.`;
  if (subjects.length === 2) return `${subjects[0]} and ${lowerFirst(subjects[1])} are ${hard}.`;
  return `${summaryLead(failing)} in ${failing.length} places, including ${lowerFirst(subjects[0])} and ${lowerFirst(subjects[1])}.`;
}

/**
 * In a colour's picker in Colors, when it is the colour to change: what is wrong in one sentence, then its fix. The
 * ratios and samples are in the picker's fold (ContrastDetail); nothing is said in a colour that does not own the fix.
 */
export function ContrastFix({
  model,
  tokenId,
  onUse,
  onJump
}: {
  model: ContrastModel;
  tokenId: string;
  onUse: UseSuggestionHandler;
  onJump?: JumpToColor;
}) {
  const id = useId();
  const shade = useShade(model, tokenId);
  const failing = contrastOwners(model).get(tokenId) ?? [];
  if (!failing.length) return null;
  const byShade = !!shade && failing.some((r) => pickShadeOwner(model, r) === tokenId);
  const offers = byShade ? [] : offersFor(model, failing).filter((s) => s.token === tokenId);
  // What the offers leave (a pair no readable text fixes beside one it does) still gets its own advice.
  const offered = (r: FailingPair) =>
    offers.some((s) => {
      const o = model.offers.get(r.pair.id);
      return (o && o.token === s.token && o.value === s.value) || s.after.some((a) => a.pair.id === r.pair.id && a.status === 'pass');
    });
  // Text and ground that are one colour through this colour's link: only giving it its own parts them, and once it has
  // its own, the rest is said of that colour.
  const tied = byShade ? undefined : tiedFor(model, tokenId);
  const rest = byShade || tied ? [] : failing.filter((r) => !offered(r));
  // Text only its own colour can fix (brand-coloured links): which way to move it, and how far.
  const ownFix = (r: FailingPair) => r.pair.fixable === false && rootOf(model, r.pair.fg) === tokenId;
  const own = [...new Set(rest.filter(ownFix).map((r) => r.pair.group))];
  // What neither says (a pair whose readable text is a colour Colors doesn't list): which way, in a word.
  const left = rest.find((r) => !ownFix(r) && (r.pair.fixable === false || !!model.offers.get(r.pair.id)));
  return (
    <div className="ss-contrast-flags ss-pick-contrast" tabIndex={-1}>
      <p className="ss-flag" id={`${id}-what`}>
        <TriangleAlert aria-hidden="true" />
        <span>{problemSentence(failing)}</span>
      </p>
      {byShade ? (
        <ShadeFix model={model} tokenId={tokenId} shade={shade!} onUse={onUse} describedBy={`${id}-what`} />
      ) : (
        <>
          {offers.map((s) => (
            <UseSuggestion key={`${s.token}:${s.value}`} model={model} s={s} onUse={onUse} onJump={onJump} own />
          ))}
          {tied && (
            <p className="ss-contrast-note ss-contrast-lead">
              It and {labelOf(model, tiedPartner(model, tied, tokenId))} come to the same color through a link. Choose its own color in Link
              to.
            </p>
          )}
          {own.map((group) => {
            const r = rest.find((x) => x.pair.group === group)!;
            return (
              <p key={group} className="ss-contrast-note ss-contrast-lead">
                {wayText(directionFor(model, group), labelOf(model, tokenId), subjectOf(r.pair.use), r.min, true)}
              </p>
            );
          })}
          <ChangeInstead model={model} results={rest} onJump={onJump} self={tokenId} />
          {left && (
            <p className="ss-contrast-note ss-contrast-lead">
              Move {labelOf(model, tokenId)} further from{' '}
              {labelOf(model, left.pair.fg === tokenId ? (groundLevers(model, left.pair)[0] ?? tokenId) : left.pair.fg)}, lighter or darker,
              until {lowerFirst(subjectOf(left.pair.use))} can be {isOutlinePair(left.pair) ? 'seen' : 'read'}.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Whether a colour has any pair to show in its details (ContrastDetail renders nothing without one). */
export const hasContrastDetail = (model: ContrastModel, tokenId: string) => {
  const ids = rowPairIds(model, tokenId);
  return model.results.some((r) => ids.has(r.pair.id));
};

/** Every pair a token belongs to, with its sample and ratio, for the row's details. Focus lands here from "Show all". */
export function ContrastDetail({ model, tokenId }: { model: ContrastModel; tokenId: string }) {
  const id = useId();
  const ids = rowPairIds(model, tokenId);
  const rows = model.results.filter((r) => ids.has(r.pair.id));
  if (!rows.length) return null;
  // Under a colour's own row, "Keyboard focus outline on cards and panels" says the colour every time: when every pair
  // starts with its name, each line keeps only where it is ("On cards and panels").
  const name = labelOf(model, tokenId);
  const own = rows.every((r) => r.pair.use.toLowerCase().startsWith(`${name.toLowerCase()} `));
  const where = (r: PairResult) => (own ? r.pair.use.slice(name.length + 1).replace(/^./, (c) => c.toUpperCase()) : undefined);
  return (
    <div className="ss-contrast-block" tabIndex={-1} role="group" aria-labelledby={`${id}-label`}>
      <div className="ss-detail-label" id={`${id}-label`}>
        Contrast where it is used
      </div>
      <ul className="ss-pairs">
        {rows.map((r) => (
          <PairRow key={r.pair.id} r={r} use={where(r)} />
        ))}
      </ul>
    </div>
  );
}

/**
 * What stays hard to read in the brand colour itself once a suggestion is taken, in one sentence: "Brand-colored links,
 * icons and eyebrows stay hard to read." Undefined when everything in the brand colour reads with it.
 */
function brandLeft(model: ContrastModel, s: ForegroundSuggestion): string | undefined {
  const after = evaluatePairs(model.tokens, model.pairs, resolveCssColor, { [s.token]: s.value });
  const uses = [
    ...new Set(
      after
        .filter(isFailing)
        .filter((r) => rootOf(model, r.pair.fg) === 'color.brand')
        .map((r) => r.pair.use)
    )
  ];
  if (!uses.length) return undefined;
  // "Brand-colored links on the page", "Brand-colored icons and eyebrows in callout boxes": what, without where.
  const things = uses.map((u) => /^Brand-colou?red (.+?) (?:on|in) /i.exec(u)?.[1]);
  if (things.every(Boolean)) {
    const words = [...new Set(things.flatMap((t) => t!.split(/,\s*(?:and\s+)?|\s+and\s+/)))];
    return `Brand-colored ${list(words)} stay hard to read.`;
  }
  return `${list(uses.map((u, i) => (i ? lowerFirst(u) : u)))} stay hard to read.`;
}

/**
 * Under the Brand shortcut in Basics: the button in its colours at rest and on hover, and brand-coloured text on the
 * page, each with its ratio, so an unreadable choice shows where it is made. Below them, what to do: the brand colour's
 * own fix first (only it fixes links), then the offer of a readable button text colour and what that costs. When the
 * brand has a readable shade, the button text offer follows it, for a brand that has to keep its exact value.
 */
export function BrandContrast({ model, onUse, onJump }: { model: ContrastModel; onUse: UseSuggestionHandler; onJump?: JumpToColor }) {
  const rows = BASICS_PAIR_IDS.map((id) => model.results.find((r) => r.pair.id === id)).filter((r): r is PairResult => !!r);
  // The nearest shade of the brand that reads everywhere it is used: when there is one, it is the whole advice.
  const shade = useShade(model, 'color.brand');
  if (!rows.length) return null;
  // When the three shown here read but the brand still fails somewhere else, that place is shown too, so a fix is
  // never offered under three passing rows with nothing named.
  const extra =
    shade && rows.every((r) => r.status !== 'fail')
      ? failingFor(model, 'color.brand')
          .filter((r) => !BASICS_PAIR_IDS.includes(r.pair.id))
          .sort((a, b) => a.ratio - b.ratio)[0]
      : undefined;
  const brandText = rows.find((r) => r.pair.fg === 'color.brand');
  // Brand-coloured text on the theme's other grounds (cards, alternate sections) is only in Colors; its worst cases are named here too.
  // Which way to move, and against which ground: meeting the target on the hardest ground keeps every other one readable.
  const way = brandText ? directionFor(model, brandText.pair.group) : null;
  const elsewhere = brandText
    ? model.results
        .filter(isFailing)
        .filter((r) => r.pair.group === brandText.pair.group && r.pair.id !== brandText.pair.id)
        .sort((a, b) => a.ratio - b.ratio)
    : [];
  const where = [
    ...(brandText?.status === 'fail' ? ['the page'] : []),
    ...elsewhere.map((r) => `${r.pair.use.replace(/^.*?\son\s/, '')} (${formatRatio(r.ratio)}:1)`)
  ];
  const offers = offersFor(model, rows);
  const advice = rows.filter(isFailing);
  // Beside the darker brand: the text colour that makes the failing button readable while the brand keeps its value.
  // Only an offer that leaves the brand alone and fixes the button at rest, the one thing this route promises.
  const keep =
    shade && advice.some((r) => r.pair.id === 'button')
      ? offers.filter((s) => rootOf(model, s.token) !== 'color.brand' && s.after.some((r) => r.pair.id === 'button' && r.status === 'pass'))
      : [];
  const brandAlso = brandText ? alsoFixed(way, brandText.pair.fg, advice) : [];
  // Brand-coloured text on a ground that cannot be measured: said here too, so three passing previews are not read as all clear.
  const unchecked = brandText ? model.results.filter((r) => r.status === 'unknown' && r.pair.group === brandText.pair.group) : [];
  const blind = [...new Set(unchecked.flatMap((r) => [r.pair.fg, ...bgTokens(r.pair)]).filter((id) => !measurable(model, id)))];
  const min = brandText && brandText.status !== 'unknown' ? brandText.min : 4.5;
  const notes =
    where.length > 0 ||
    unchecked.length > 0 ||
    offers.length > 0 ||
    advice.some((r) => r.pair.fixable !== false && !model.offers.get(r.pair.id));
  // All clear: the three samples on one line and one quiet verdict, the ratios a click away; a failure opens it all.
  if (!shade && !notes && rows.every((r) => r.status === 'pass'))
    return (
      <div className="ss-contrast compact" role="group" aria-label="Brand color contrast">
        <div className="ss-contrast-sum">
          <span className="ss-contrast-samples">
            {rows.map((r) => (
              <Sample key={r.pair.id} r={r} />
            ))}
          </span>
          <span className="ss-verdict pass">
            <CircleCheck aria-hidden="true" />
            <span>Buttons and links are readable</span>
          </span>
        </div>
        <Disclosure className="ss-contrast-more" summary="Contrast ratios">
          <ul className="ss-pairs">
            {rows.map((r) => (
              <PairRow key={r.pair.id} r={r} />
            ))}
          </ul>
        </Disclosure>
      </div>
    );
  return (
    <div className="ss-contrast" role="group" aria-label="Brand color contrast">
      <ul className="ss-pairs">
        {rows.map((r) => (
          <PairRow key={r.pair.id} r={r} />
        ))}
        {extra && <PairRow r={extra} />}
      </ul>
      {shade && (
        <div className="ss-contrast-advice">
          <ShadeFix model={model} tokenId="color.brand" shade={shade} onUse={onUse} called="brand color" what="buttons and links" />
          {keep.map((s) => (
            <UseSuggestion
              key={`${s.token}:${s.value}`}
              model={model}
              s={s}
              onUse={onUse}
              onJump={onJump}
              own={false}
              instead="To keep the brand color as it is:"
              stays={brandLeft(model, s)}
            />
          ))}
        </div>
      )}
      {!shade && notes && (
        <div className="ss-contrast-advice">
          {where.length > 0 && (
            <p className="ss-contrast-note ss-contrast-lead">
              {way && 'direction' in way
                ? `${wayText(way, 'the brand color', 'Links and text buttons', min)}${brandAlso.length ? ` That fixes ${list(brandAlso)} too.` : ''}`
                : `Links and text buttons in the brand color are hard to read on ${list(where)}. ${wayText(way, 'brand color', 'them', min)}`}
            </p>
          )}
          {offers.map((s) => (
            <UseSuggestion
              key={`${s.token}:${s.value}`}
              model={model}
              s={s}
              onUse={onUse}
              onJump={onJump}
              own={false}
              instead={where.length > 0 && way && 'direction' in way ? 'To keep the brand color as it is:' : undefined}
              stays={where.length > 0 ? 'Links stay hard to read.' : undefined}
            />
          ))}
          <ChangeInstead model={model} results={advice} onJump={onJump} />
          {unchecked.length > 0 && (
            <p className="ss-flag unknown">
              <CircleHelp aria-hidden="true" />
              <span>
                Links on {list(unchecked.map((r) => r.pair.use.replace(/^.*?\son\s/, '')))} can’t be checked
                {blind.length ? (
                  <>
                    {' '}
                    until <Names model={model} ids={blind} onJump={onJump} /> {blind.length > 1 ? 'have plain colors' : 'has a plain color'}
                    .
                  </>
                ) : (
                  '.'
                )}
              </span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
