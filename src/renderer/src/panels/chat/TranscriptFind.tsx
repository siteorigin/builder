import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { isImeComposing } from '../../lib/ime';
import { Tooltip } from '../../components/Tooltip';
import { type FindMatch } from './layout';

/** The names the transcript's matches are painted under (Chat.css): every match, and the one Find is on. */
export const FIND_HIGHLIGHT = 'chat-find';
export const FIND_ACTIVE_HIGHLIGHT = 'chat-find-active';

/** What is never searched: what is read out but not shown, decoration, the composer's fields, and each turn's own controls. */
const UNSEARCHED =
  '.sr-only, [aria-hidden="true"], svg, input, textarea, select, .turn-foot, .result-foot, .steps-earlier, .report-toggle, .chat-empty';
/** Where a run of words ends: a match never spans two paragraphs, list items, cells or messages. */
const BLOCKS = 'p, li, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote, div, dt, dd, ul, ol, table, figcaption, .detail';

/**
 * A match in the transcript: its range, and what keeps Find on it as the log changes: its message, which match it is in
 * that message, and the words just before it in its run (which still say which one it is once another match arrives ahead
 * of it in the same message).
 */
export interface TranscriptHit {
  range: Range;
  message: string;
  nth: number;
  before: string;
}

/** How many characters before a match tell it from the others. */
const BEFORE = 24;
/** The words just before a match, without the marks a reply still streaming shows until they become formatting (`**`). */
const wordsBefore = (text: string, at: number) =>
  text
    // Only the stretch just before it is read, so a run with many matches is not read again for each.
    .slice(Math.max(0, at - BEFORE * 4), at)
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(-BEFORE);

/**
 * Every match of the search in the log's shown words, in reading order. Words split across formatting (a bold word, a
 * link, a mention) are searched as the reader sees them, one run of text per block.
 */
export function transcriptHits(log: HTMLElement, match: FindMatch): TranscriptHit[] {
  const hits: TranscriptHit[] = [];
  const counts = new Map<string, number>();
  // Text, and the line breaks that end a run inside a block; whatever is never searched is passed over whole.
  const walker = log.ownerDocument.createTreeWalker(log, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) =>
      n.nodeType === Node.ELEMENT_NODE
        ? (n as Element).matches(UNSEARCHED)
          ? NodeFilter.FILTER_REJECT
          : n.nodeName === 'BR'
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_SKIP
        : n.nodeValue && n.parentElement && !n.parentElement.closest(UNSEARCHED)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT
  });
  let run: Text[] = [];
  let block: Element | null = null;
  const flush = () => {
    if (!run.length) return;
    const nodes = run;
    run = [];
    const text = nodes.map((n) => n.data).join('');
    const message = nodes[0].parentElement?.closest('[data-message-id]')?.getAttribute('data-message-id') ?? '';
    // Each node's start in the run, to turn an offset into the node and the offset within it.
    const starts: number[] = [];
    let at = 0;
    for (const n of nodes) {
      starts.push(at);
      at += n.data.length;
    }
    const point = (offset: number, end: boolean): [Text, number] => {
      let i = nodes.length - 1;
      // An end falls in the node it closes, a start in the node it opens.
      while (i > 0 && (end ? starts[i] >= offset : starts[i] > offset)) i--;
      return [nodes[i], offset - starts[i]];
    };
    for (const [a, b] of match(text)) {
      if (b <= a) continue;
      const range = log.ownerDocument.createRange();
      range.setStart(...point(a, false));
      range.setEnd(...point(b, true));
      const nth = counts.get(message) ?? 0;
      counts.set(message, nth + 1);
      hits.push({ range, message, nth, before: wordsBefore(text, a) });
    }
  };
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    // A line break ends the run: the words either side of it are never one match.
    if (n.nodeType !== Node.TEXT_NODE) {
      flush();
      continue;
    }
    const b = n.parentElement!.closest(BLOCKS);
    if (b !== block) {
      flush();
      block = b;
    }
    run.push(n as Text);
  }
  flush();
  return hits;
}

type Highlights = { set: (name: string, h: unknown) => void; delete: (name: string) => void };
const registry = (): Highlights | null =>
  typeof CSS !== 'undefined' && 'highlights' in CSS ? (CSS.highlights as unknown as Highlights) : null;
const HighlightOf = (): (new (...ranges: Range[]) => unknown) | null =>
  typeof (globalThis as { Highlight?: unknown }).Highlight === 'function'
    ? (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight
    : null;

function paint(hits: TranscriptHit[], active: number) {
  const reg = registry();
  const H = HighlightOf();
  if (!reg || !H) return;
  reg.set(FIND_HIGHLIGHT, new H(...hits.filter((_, i) => i !== active).map((h) => h.range)));
  if (hits[active]) reg.set(FIND_ACTIVE_HIGHLIGHT, new H(hits[active].range));
  else reg.delete(FIND_ACTIVE_HIGHLIGHT);
}

function unpaint() {
  const reg = registry();
  reg?.delete(FIND_HIGHLIGHT);
  reg?.delete(FIND_ACTIVE_HIGHLIGHT);
}

/** Brings a match into view in the log, a third of the way down, when any of it is out of sight. */
function scrollToHit(log: HTMLElement, hit: TranscriptHit) {
  const r = hit.range.getBoundingClientRect();
  const box = log.getBoundingClientRect();
  if (!r.height && !r.width) return;
  const pad = 16;
  if (r.top >= box.top + pad && r.bottom <= box.bottom - pad) return;
  log.scrollTop += r.top - box.top - box.height / 3;
}

/**
 * The transcript's Find (#4541): every match painted as a highlight over the log's own words, which are never changed,
 * so a reply still arriving goes on rendering as it would. The matches are found again as the log changes (a turn
 * streaming, a disclosure opening), once a frame, and Find stays on the match it was on. `conversation` starts it over
 * in another thread.
 */
export function useTranscriptFind(
  log: RefObject<HTMLElement | null>,
  match: FindMatch | null,
  conversation: string | undefined,
  /** Called before Find scrolls the log to a match, so the log stops following its end and stays on it. */
  onReveal?: () => void
) {
  // The matches live outside React state: a reply streaming in searches the log again every frame, and the panel only
  // draws again when the count or the match Find is on changes.
  const hits = useRef<TranscriptHit[]>([]);
  const [shown, setShown] = useState({ count: 0, active: -1 });
  /** The match Find is on, kept as the log is searched again. */
  const on = useRef<Pick<TranscriptHit, 'message' | 'nth' | 'before'> | null>(null);
  /** The next search brings its match into view: set by a new search. */
  const reveal = useRef(false);
  const activeRef = useRef(0);
  /** A search waiting for the next frame, run at once when Find steps before it, so a step never reads old ranges. */
  const pending = useRef<(() => void) | null>(null);
  const revealed = useRef(onReveal);
  revealed.current = onReveal;

  const show = (i: number, scroll: boolean) => {
    const list = hits.current;
    activeRef.current = i;
    const hit = list[i];
    on.current = hit ? { message: hit.message, nth: hit.nth, before: hit.before } : null;
    paint(list, i);
    setShown((s) => (s.count === list.length && s.active === (hit ? i : -1) ? s : { count: list.length, active: hit ? i : -1 }));
    if (hit && scroll && log.current) {
      revealed.current?.();
      scrollToHit(log.current, hit);
    }
  };

  useLayoutEffect(() => {
    const el = log.current;
    on.current = null;
    activeRef.current = 0;
    reveal.current = true;
    hits.current = [];
    pending.current = null;
    if (!match || !el) {
      unpaint();
      setShown({ count: 0, active: -1 });
      return;
    }
    let frame = 0;
    const search = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      pending.current = null;
      const list = transcriptHits(el, match);
      hits.current = list;
      const want = on.current;
      // The same match: in its message with the same words before it (the nearest such to where it was), else the
      // one at its place in the message, else the one at its place in the log.
      let i = -1;
      if (want) {
        let best = Infinity;
        list.forEach((h, j) => {
          const d = Math.abs(h.nth - want.nth);
          if (h.message === want.message && h.before === want.before && d < best) [best, i] = [d, j];
        });
        if (i < 0) i = list.findIndex((h) => h.message === want.message && h.nth === want.nth);
      }
      if (i < 0) i = list.length ? Math.min(activeRef.current, list.length - 1) : 0;
      const scroll = reveal.current && !!list[i];
      if (scroll) reveal.current = false;
      show(i, scroll);
    };
    search();
    // What the log shows changes (a reply arriving, a disclosure opening for the search): searched again once a frame.
    const watch = new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(search);
      pending.current = search;
    });
    watch.observe(el, { subtree: true, childList: true, characterData: true });
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
      pending.current = null;
      unpaint();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log, match, conversation]);

  const step = (by: number) => {
    pending.current?.();
    const n = hits.current.length;
    if (n) show((activeRef.current + by + n) % n, true);
  };
  return { count: shown.count, active: shown.active, next: () => step(1), previous: () => step(-1) };
}

/** Whether a key press is plain Find: Cmd+F on a Mac, Ctrl+F elsewhere, with no other modifier. */
export function isFindKey(e: KeyboardEvent | globalThis.KeyboardEvent, mac: boolean): boolean {
  return e.key.toLowerCase() === 'f' && !e.shiftKey && !e.altKey && (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
}

/** The find bar at the top of the transcript: the words, how many matches and which one, the way between them, and Close. */
export function TranscriptFindBar({
  input,
  query,
  onQuery,
  count,
  active,
  onNext,
  onPrevious,
  onClose
}: {
  input: RefObject<HTMLInputElement | null>;
  query: string;
  onQuery: (q: string) => void;
  count: number;
  active: number;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
}) {
  const said = !query.trim() ? '' : count ? `${active + 1} of ${count}` : 'No matches';
  /** Enter and Shift+Enter in the field step between the matches. */
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e) || e.key !== 'Enter') return;
    e.preventDefault();
    if (e.shiftKey) onPrevious();
    else onNext();
  };
  /** Escape anywhere in the bar (its field or a button) closes Find and goes no further: the editor never sees it. */
  const onBarKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || isImeComposing(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.nativeEvent.stopPropagation();
    onClose();
  };
  return (
    <div className="chat-find" role="search" aria-label="Find in this conversation" onKeyDown={onBarKey}>
      <div className="search chat-find-field">
        <Search aria-hidden="true" />
        <input
          ref={input}
          className="input"
          type="text"
          placeholder="Find in conversation"
          aria-label="Find in this conversation"
          aria-describedby="chat-find-count"
          value={query}
          spellCheck={false}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={onKey}
        />
      </div>
      <span id="chat-find-count" className="chat-find-count" role="status">
        {said}
      </span>
      <Tooltip label="Previous match" shortcut="findPrevious">
        <button className="icon-btn sm" aria-label="Previous match" disabled={!count} onClick={onPrevious}>
          <ChevronUp />
        </button>
      </Tooltip>
      <Tooltip label="Next match" shortcut="findNext">
        <button className="icon-btn sm" aria-label="Next match" disabled={!count} onClick={onNext}>
          <ChevronDown />
        </button>
      </Tooltip>
      <Tooltip label="Close find" shortcut="clearSearch">
        <button className="icon-btn sm" aria-label="Close find" onClick={onClose}>
          <X />
        </button>
      </Tooltip>
    </div>
  );
}
