import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { PaintLine, PaintRun } from '../lib/rich-paint';

/**
 * A rich text field drawn as its words read: over its textarea while it is edited (RichPaint), and in place of it while
 * the author is somewhere else (RichReading). The textarea stays the editing engine either way: every command, Undo
 * step and draft is still its text.
 */

const runClass = (r: PaintRun, extra = '') =>
  [
    `rp-${r.kind}`,
    r.bold ? 'rp-b' : '',
    r.italic ? 'rp-i' : '',
    r.link !== undefined && r.kind === 'text' ? 'rp-link' : '',
    extra
  ]
    .filter(Boolean)
    .join(' ');

/** A run's characters, the selected ones apart, so the faint writing of formatting reads at full ink where it is selected. */
function pieces(text: string, r: PaintRun, sel: { start: number; end: number } | null): ReactNode[] {
  const cuts = [r.from, r.to];
  if (sel && sel.end > sel.start && r.kind !== 'text') {
    if (sel.start > r.from && sel.start < r.to) cuts.push(sel.start);
    if (sel.end > r.from && sel.end < r.to) cuts.push(sel.end);
  }
  cuts.sort((a, b) => a - b);
  const out: ReactNode[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    const selected = !!sel && r.kind !== 'text' && a >= sel.start && b <= sel.end;
    out.push(
      <span key={a} className={runClass(r, selected ? 'rp-sel' : '')} data-from={a}>
        {text.slice(a, b)}
      </span>
    );
  }
  return out;
}

/**
 * The field's text drawn over its textarea, character for character where the textarea has it, so the caret, the
 * selection and every wrap stay the textarea's: words in their marks (bold drawn heavier without widening, italic
 * slanted, links underlined), the writing of formatting faint. While an input method composes, the textarea's own
 * text shows instead (CodePaint does the same).
 */
export function RichPaint({
  input,
  text,
  lines,
  band,
  composing
}: {
  input: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  text: string;
  lines: PaintLine[];
  /** The lines of the list item the caret is in, first and last, drawn on a quiet band. */
  band: [number, number] | null;
  /** An input method is composing in the textarea (heard by the field, which is there before any text is). */
  composing: boolean;
}) {
  const clip = useRef<HTMLSpanElement>(null);
  const moved = useRef<HTMLSpanElement>(null);
  const [sel, setSel] = useState<{ start: number; end: number } | null>(null);

  const follow = () => {
    const el = input.current;
    const box = clip.current;
    if (!el || !box || !moved.current) return;
    box.style.left = `${el.offsetLeft + el.clientLeft}px`;
    box.style.top = `${el.offsetTop + el.clientTop}px`;
    box.style.width = `${el.clientWidth}px`;
    box.style.height = `${el.clientHeight}px`;
    const cs = getComputedStyle(el);
    const m = moved.current;
    m.style.font = cs.font;
    m.style.letterSpacing = cs.letterSpacing;
    m.style.padding = cs.padding;
    m.style.direction = cs.direction;
    m.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`;
  };
  useLayoutEffect(follow);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const point = () => setSel(document.activeElement === el ? { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 } : null);
    const scrolled = () => flushSync(follow);
    const left = () => setSel(null);
    const events: Array<[EventTarget, string, () => void]> = [
      [el, 'scroll', scrolled],
      [el, 'focus', point],
      [el, 'blur', left],
      [document, 'selectionchange', point]
    ];
    events.forEach(([on, name, run]) => on.addEventListener(name, run));
    const watch = new ResizeObserver(follow);
    watch.observe(el);
    point();
    return () => {
      events.forEach(([on, name, run]) => on.removeEventListener(name, run));
      watch.disconnect();
    };
  }, [input]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <span className="rich-paint" ref={clip} aria-hidden="true" data-composing={composing || undefined}>
      <span className="rich-paint-text" ref={moved}>
        {lines.map((l, i) => (
          <span
            key={l.from}
            className={`rp-line${band && i >= band[0] && i <= band[1] ? ' rp-active' : ''}`}
            data-block={l.block}
          >
            {l.runs.length ? l.runs.map((r) => <Fragment key={r.from}>{pieces(text, r, sel)}</Fragment>) : '​'}
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * One line's words as the page shows them: only the words, each run knowing where it starts in the text, and the words
 * a link is being made or edited on (`target`) marked.
 */
const words = (text: string, l: PaintLine, target: [number, number] | null) =>
  l.runs
    .filter((r) => r.kind === 'text')
    .flatMap((r) => {
      const cuts = [r.from, r.to];
      if (target)
        for (const c of target) if (c > r.from && c < r.to) cuts.push(c);
      cuts.sort((a, b) => a - b);
      return cuts.slice(0, -1).map((a, i) => {
        const b = cuts[i + 1];
        const marked = !!target && a >= target[0] && b <= target[1];
        return (
          <span key={a} className={runClass(r, marked ? 'rr-target' : '')} data-from={a}>
            {text.slice(a, b)}
          </span>
        );
      });
    });

/** A block's lines, those after a line break joined to it. */
interface Block {
  first: PaintLine;
  lines: PaintLine[];
}

/**
 * The field's text as the page reads it, for the author to read while they are somewhere else: paragraphs, subheadings,
 * quotes and lists, bold and italic in their own type, links underlined, and none of the writing of formatting. It
 * is drawn, not read out: the textarea under it keeps the text, and a press on a word puts the caret there.
 */
export function RichReading({
  text,
  lines,
  placeholder,
  target = null
}: {
  text: string;
  lines: PaintLine[];
  placeholder?: string;
  /** The words a link is being made or edited on, while its row is in use. */
  target?: [number, number] | null;
}) {
  const blocks: Block[] = [];
  // Whole blocks first, a line that goes on after a break with its block, then only those with words to show.
  const all: Block[] = [];
  for (const l of lines) {
    if (l.rest && all.length) all[all.length - 1].lines.push(l);
    else all.push({ first: l, lines: [l] });
  }
  const shown = (l: PaintLine) => l.runs.some((r) => r.kind === 'text' && text.slice(r.from, r.to).trim());
  for (const b of all) {
    if (!b.lines.some(shown)) continue;
    // A block that begins with a break keeps it; empty lines inside it are its breaks.
    blocks.push(b);
  }
  const body = (b: Block) => b.lines.map((l, i) => <Fragment key={l.from}>{i > 0 && <br />}{words(text, l, target)}</Fragment>);
  const out: ReactNode[] = [];
  for (let i = 0; i < blocks.length; ) {
    const b = blocks[i];
    const kind = b.first.block;
    if (kind === 'ul' || kind === 'ol' || kind === 'check') {
      const items: Block[] = [];
      // A numbered list goes on while its numbers keep the same mark after them ("1." then "2."); "1)" begins another.
      const mark = (l: PaintLine) => l.number?.slice(-1);
      while (i < blocks.length && blocks[i].first.block === kind && (kind !== 'ol' || mark(blocks[i].first) === mark(b.first)))
        items.push(blocks[i++]);
      // A list that begins at a number of its own, 0 included, says so.
      const start = kind === 'ol' ? parseInt(items[0].first.number ?? '1', 10) : NaN;
      const List = kind === 'ol' ? 'ol' : 'ul';
      out.push(
        <List key={b.first.from} className={`rr-list rr-${kind}`} start={Number.isFinite(start) && start !== 1 ? start : undefined}>
          {items.map((it) => (
            <li key={it.first.from} data-checked={kind === 'check' ? !!it.first.checked : undefined}>
              {body(it)}
            </li>
          ))}
        </List>
      );
      continue;
    }
    const Tag = kind === 'h3' ? 'h3' : kind === 'h4' ? 'h4' : kind === 'blockquote' ? 'blockquote' : 'p';
    out.push(
      <Tag key={b.first.from} className={`rr-${kind}`}>
        {body(b)}
      </Tag>
    );
    i++;
  }
  return (
    <div className="rich-reading" aria-hidden="true">
      {out.length ? out : <p className="rr-placeholder">{placeholder}</p>}
    </div>
  );
}

/** Where in the text a place in the reading view's DOM is (a selection's end), or null outside its words. */
export function readingNodeOffset(root: HTMLElement, node: Node | null, offset: number): number | null {
  if (!node || !root.contains(node)) return null;
  if (node.nodeType === Node.TEXT_NODE) {
    const run = node.parentElement?.closest<HTMLElement>('[data-from]');
    return run ? Number(run.dataset.from) + offset : null;
  }
  // Between an element's children: the end of the run before the place, or the start of the one after it.
  const el = node as Element;
  const runs = [...root.querySelectorAll<HTMLElement>('[data-from]')];
  const before = runs.filter((r) => {
    const child = el.childNodes[offset];
    return child ? !!(child.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_PRECEDING) : el.contains(r) || !!(el.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_PRECEDING);
  });
  const last = before.at(-1);
  if (last) return Number(last.dataset.from) + (last.textContent?.length ?? 0);
  return runs.length ? Number(runs[0].dataset.from) : null;
}

/** Where in the text a point over the reading view is: the place of the character under it, or the nearest word's end. */
export function readingOffset(root: HTMLElement, x: number, y: number): number | null {
  const range = document.caretRangeFromPoint?.(x, y);
  const node = range?.startContainer;
  const run = node && (node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element))?.closest<HTMLElement>('[data-from]');
  if (range && run && root.contains(run)) return Number(run.dataset.from) + (node!.nodeType === Node.TEXT_NODE ? range.startOffset : 0);
  // Between blocks or past the last: the end of the nearest run above the point, or the start of the first.
  const runs = [...root.querySelectorAll<HTMLElement>('[data-from]')];
  let best: HTMLElement | null = null;
  for (const r of runs) if (r.getBoundingClientRect().top <= y) best = r;
  if (best) return Number(best.dataset.from) + (best.textContent?.length ?? 0);
  return runs.length ? Number(runs[0].dataset.from) : null;
}
