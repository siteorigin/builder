import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { EditorState } from '@codemirror/state';
import { enterEdit, matchRanges, parseCode, tokenRanges, type CodeRange, type FieldLanguage } from '../lib/code-field-language';
import type { CodeFieldSupport } from './ui';

/** A line of a field of code and the space above the first (.code-input in primitives.css). */
const LINE = 18;
const PAD = 8;
/** Lines drawn past each edge of what shows, so a scroll never reaches bare text before the next draw. */
const SPARE = 20;

/** `text` between `from` and `to` as spans, each carrying the classes of every range over it. */
function spans(text: string, from: number, to: number, ranges: CodeRange[]) {
  const over = ranges.filter((r) => r.from < to && r.to > from);
  const cuts = [...new Set([from, to, ...over.flatMap((r) => [r.from, r.to])])].filter((c) => c >= from && c <= to).sort((a, b) => a - b);
  return cuts.slice(0, -1).map((start, i) => {
    const className = over
      .filter((r) => r.from <= start && r.to > start)
      .map((r) => r.className)
      .join(' ');
    const part = text.slice(start, cuts[i + 1]);
    return className ? (
      <span key={start} className={className}>
        {part}
      </span>
    ) : (
      part
    );
  });
}

/**
 * The coloured copy of a field's code, drawn over its textarea and moving with it: only the lines in view (and a few
 * around them), so a long stylesheet costs no more than a short one.
 */
function CodePaint({ language, input, text }: { language: FieldLanguage; input: RefObject<HTMLTextAreaElement | null>; text: string }) {
  const code = useMemo(() => text.replace(/\r\n?/g, '\n'), [text]);
  const parsed = useRef<EditorState>(undefined);
  const state = useMemo(() => (parsed.current = parseCode(language, code, parsed.current)), [language, code]);
  const clip = useRef<HTMLSpanElement>(null);
  const moved = useRef<HTMLSpanElement>(null);
  const [view, setView] = useState({ first: 0, count: 2 * SPARE });
  const [caret, setCaret] = useState<number | null>(null);
  const [composing, setComposing] = useState(false);

  const follow = () => {
    const el = input.current;
    const box = clip.current;
    if (!el || !box || !moved.current) return;
    box.style.left = `${el.offsetLeft}px`;
    box.style.width = `${el.clientWidth}px`;
    box.style.height = `${el.clientHeight}px`;
    moved.current.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`;
    const first = Math.max(0, Math.floor(el.scrollTop / LINE) - SPARE);
    const count = Math.ceil(el.clientHeight / LINE) + 2 * SPARE;
    setView((was) => (was.first === first && was.count === count ? was : { first, count }));
  };
  // After every draw too: typing scrolls the textarea, and a new line number can widen the gutter.
  useLayoutEffect(follow);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const point = () => setCaret(document.activeElement === el && el.selectionStart === el.selectionEnd ? el.selectionStart : null);
    const start = () => setComposing(true);
    const end = () => setComposing(false);
    // Never the textarea's `input`: a state set there is drawn before React has read what was typed, which loses it.
    // Typing moves the caret, so `selectionchange` hears of it.
    const events: Array<[EventTarget, string, () => void]> = [
      [el, 'scroll', follow],
      [el, 'focus', point],
      [el, 'blur', () => setCaret(null)],
      [el, 'compositionstart', start],
      [el, 'compositionend', end],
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

  const matches = useMemo(() => (caret === null ? [] : matchRanges(language, state, caret)), [language, state, caret]);
  const { doc } = state;
  const first = Math.min(view.first, doc.lines - 1);
  const last = Math.min(doc.lines, first + view.count);
  const lines = Array.from({ length: last - first }, (_, i) => doc.line(first + i + 1));
  const tokens = tokenRanges(state, lines[0].from, lines[lines.length - 1].to);
  return (
    <span className="code-paint" ref={clip} aria-hidden="true" data-composing={composing || undefined}>
      <span className="code-paint-text" ref={moved}>
        {lines.map((line) => (
          <span key={line.number} className="code-paint-line" style={{ top: PAD + (line.number - 1) * LINE }}>
            {spans(code, line.from, line.to, [...tokens, ...matches])}
          </span>
        ))}
      </span>
    </span>
  );
}

const support = (language: FieldLanguage): CodeFieldSupport => ({
  paint: (input, text) => <CodePaint language={language} input={input} text={text} />,
  enter: (text, from, to) => enterEdit(language, text, from, to)
});

export const htmlField = support('html');
export const cssField = support('css');
