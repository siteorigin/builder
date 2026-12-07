import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { EditorState } from '@codemirror/state';
import { enterEdit, matchRanges, parseCode, tokenRanges, type CodeRange, type FieldLanguage } from '../lib/code-field-language';
import type { CodeFieldSupport } from './ui';

/** A line of a field of code and the space above the first (.code-input in primitives.css). */
const LINE = 18;
const PAD = 8;
/** Lines drawn past each edge of what shows, so a scroll never reaches bare text before the next draw. */
const SPARE = 20;

/**
 * A line longer than this (minified code) is coloured only around where it is scrolled to: the rest stays plain text,
 * which takes the same room, so thousands of tokens are never thousands of elements.
 */
const LONG = 2000;
const STEP = LONG / 4;

/**
 * `text` between `from` and `to` as spans. `tokens` are in order and never overlap; `marks`, few and in order, add their
 * classes to what they cover.
 */
function spans(text: string, from: number, to: number, tokens: CodeRange[], marks: CodeRange[]) {
  const out: ReactNode[] = [];
  let token = 0;
  let mark = 0;
  for (let at = from; at < to;) {
    while (token < tokens.length && tokens[token].to <= at) token++;
    while (mark < marks.length && marks[mark].to <= at) mark++;
    let end = to;
    const classes: string[] = [];
    for (const range of [tokens[token], marks[mark]]) {
      if (!range) continue;
      if (range.from > at) end = Math.min(end, range.from);
      else {
        end = Math.min(end, range.to);
        classes.push(range.className);
      }
    }
    const part = text.slice(at, end);
    out.push(
      classes.length ? (
        <span key={at} className={classes.join(' ')}>
          {part}
        </span>
      ) : (
        part
      )
    );
    at = end;
  }
  return out;
}

/**
 * The coloured copy of a field's code, drawn over its textarea and moving with it: only the lines in view (and a few
 * around them), so a long stylesheet costs no more than a short one.
 */
function CodePaint({ language, input, text }: { language: FieldLanguage; input: RefObject<HTMLTextAreaElement | null>; text: string }) {
  const code = useMemo(() => text.replace(/\r\n?/g, '\n'), [text]);
  const parsed = useRef<EditorState>(undefined);
  const state = useMemo(() => (parsed.current = parseCode(language, code, parsed.current)), [language, code]);
  // How many characters the longest line has: what the textarea's scroll width is the width of.
  const longest = useMemo(() => code.split('\n').reduce((most, line) => Math.max(most, line.length), 1), [code]);
  const measured = useRef(longest);
  measured.current = longest;
  const clip = useRef<HTMLSpanElement>(null);
  const moved = useRef<HTMLSpanElement>(null);
  const [view, setView] = useState({ first: 0, count: 2 * SPARE, column: 0 });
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
    // The first character of a long line to colour, in steps, so scrolling along it draws only now and then.
    // Measured from the field, so tabs and wide characters count for the room they take.
    const column = Math.max(0, Math.floor(((el.scrollLeft / el.scrollWidth) * measured.current) / STEP) - 1) * STEP;
    setView((was) => (was.first === first && was.count === count && was.column === column ? was : { first, count, column }));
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
    // Drawn before the scroll is shown, so a jump never lands on lines not drawn yet.
    const scrolled = () => flushSync(follow);
    const left = () => {
      setCaret(null);
      // An input method can drop what it was composing without saying it ended.
      setComposing(false);
    };
    const events: Array<[EventTarget, string, () => void]> = [
      [el, 'scroll', scrolled],
      [el, 'focus', point],
      [el, 'blur', left],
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
  return (
    <span className="code-paint" ref={clip} aria-hidden="true" data-composing={composing || undefined}>
      <span className="code-paint-text" ref={moved}>
        {lines.map((line) => {
          const long = line.length > LONG;
          const from = long ? Math.min(line.to, line.from + view.column) : line.from;
          const to = long ? Math.min(line.to, from + LONG) : line.to;
          return (
            <span key={line.number} className="code-paint-line" style={{ top: PAD + (line.number - 1) * LINE }}>
              {code.slice(line.from, from)}
              {spans(code, from, to, tokenRanges(state, from, to), matches)}
              {code.slice(to, line.to)}
            </span>
          );
        })}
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
