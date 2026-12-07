import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from 'react';

/** Pins a question card's question at its top while the card scrolls, as long as it is short enough to leave the answers
 * most of the card (a long one scrolls away with them), and keeps `--question-head` at its height, so a focused answer
 * comes into view below it. A ref for the question's element. */
export function measureQuestion(el: HTMLElement | null) {
  const card = el?.parentElement;
  if (!el || !card) return;
  const ro = new ResizeObserver(() => {
    card.style.setProperty('--question-head', `${el.offsetHeight}px`);
    card.toggleAttribute('data-pinned', el.offsetHeight <= card.clientHeight * 0.4);
  });
  ro.observe(el);
  ro.observe(card);
  return () => ro.disconnect();
}

/** Marks a question card scrolled, so its pinned question shows the edge of what passes under it. */
export const markScrolled = (e: { currentTarget: HTMLElement }) =>
  e.currentTarget.toggleAttribute('data-scrolled', e.currentTarget.scrollTop > 0);

/** How close to the end of the log counts as being at the end. */
export const FOLLOW_PX = 48;

/** Brings into view in the log what a turn's disclosure revealed, given the toggle and what it revealed (#4188). */
export type Reveal = (trigger: HTMLElement, revealed: Element) => void;
/** The log's reveal, which the AI panel provides around its turns; anywhere else a disclosure opens where it is. */
export const RevealContext = createContext<Reveal | null>(null);

/** Where a search finds its words in a run of text, as [start, end) offsets. */
export type FindMatch = (text: string) => Iterable<[number, number]>;
/** The transcript's Find while it has words to look for (#4541): a disclosure holding a match opens for it. */
export const FindContext = createContext<FindMatch | null>(null);

/** Whether any of the texts holds a match for the search. */
export function anyMatch(match: FindMatch | null, texts: ReadonlyArray<string | undefined>): boolean {
  if (!match) return false;
  for (const t of texts) {
    if (!t) continue;
    for (const _ of match(t)) return true;
  }
  return false;
}

/** Whether a closed disclosure holding these texts opens while the transcript's Find looks for words in it. The reader's
 * own open or closed stays as it was, and is back once Find stops. Texts are a function, read only while Find is on. */
export function useFindOpens(texts: () => ReadonlyArray<string | undefined>): boolean {
  const match = useContext(FindContext);
  return !!match && anyMatch(match, texts());
}

/** Details the reader opens are brought into view when they opened out of sight, the toggle kept in view (#4188). Only
 * an opening counts, never the first render. What was revealed is the element the toggle's `aria-controls` names, unless
 * `revealed` finds it from the toggle. */
export function useRevealOnOpen(
  open: boolean,
  trigger: RefObject<HTMLElement | null>,
  revealed: (trigger: HTMLElement) => Element | null = (t) => document.getElementById(t.getAttribute('aria-controls') ?? '')
) {
  const reveal = useContext(RevealContext);
  const was = useRef(open);
  useLayoutEffect(() => {
    const opened = open && !was.current;
    was.current = open;
    const t = trigger.current;
    if (!opened || !reveal || !t) return;
    const shown = revealed(t);
    if (shown) reveal(t, shown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function sizeToFit(ta: HTMLTextAreaElement | null) {
  // A hidden panel measures nothing; it is sized again when it is shown.
  if (!ta || !ta.offsetParent) return;
  // The stylesheet's max-height is the cap, so the box and the text agree on where scrolling starts.
  const style = getComputedStyle(ta);
  const cap = parseFloat(style.maxHeight) || 240;
  // A box at its least height can only need to grow, which its text overflowing shows, so it is not reset to measure:
  // that lays out the whole panel twice, its log included, at every key.
  if (ta.style.height && parseFloat(ta.style.height) <= (parseFloat(style.minHeight) || 0)) {
    if (ta.scrollHeight > ta.clientHeight) ta.style.height = `${Math.min(cap, ta.scrollHeight)}px`;
    return;
  }
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(cap, ta.scrollHeight)}px`;
}
