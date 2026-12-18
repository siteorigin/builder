import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bold,
  Code,
  Heading3,
  Heading4,
  Italic,
  Link,
  List,
  ListOrdered,
  Minus,
  Plus,
  Quote,
  Unlink
} from 'lucide-react';
import type { RichListType, RichPages } from '@shared/richtext';
import type { LinkCount, LinkRel, LinkValue } from '@shared/types';
import { countable, countProblem, sameCount } from '@shared/link-count';
import { OPEN_FILE_LABEL } from '../lib/article-links';
import { documentMode, linkFromTarget, linkToTarget, parseRichText, sameRichText } from '@shared/richtext';
import {
  addItem,
  applyTextEdit,
  blockState,
  linkAt,
  listState,
  moveItem,
  pasteEdit,
  removeItem,
  removeLink,
  setLink,
  toggleBlock,
  toggleList,
  typedLink,
  type LinkAt,
  type TextAt,
  type TextEdit,
  type BlockKind
} from '../lib/richtext-commands';
import { pastedRichText } from '../lib/post-dom';
import { linkTokens, type LinkToken, type RichSpan } from '@shared/richtext';
import { isImeComposing } from '../lib/ime';
import { commandHeld } from '../panels/canvas/shortcut-text';
import { appliesLanded, isSettling, reportRefused } from '../lib/pending';
import { Tooltip } from './Tooltip';
import { DraftInput, SwitchRow, useFieldHome, useLockedFields, type DraftHandle } from './ui';
import { LinkRelDisclosure } from './LinkRelControls';
import { RichPaint, RichReading, readingNodeOffset, readingOffset } from './RichTextPaint';
import { paintText, starSpans, wholeSelection, type StarSpan } from '../lib/rich-paint';
import { LinkCountControls } from './LinkCountControls';
import { getState, markDraft, useStore, type PendingEdit } from '../store';
import { collectionIndexRoutes, linkRoutes } from '@shared/archives';
import { isLinkedFileKind } from '@shared/document-files';
import { entryLinkHint, readsAsStored, richLinkEntries, richLinkTables, shownLinkTarget } from '../lib/rich-link-entries';
import { linkableLabel } from '../lib/linkable-entries';
import { suggestedIndexes } from '../lib/link-suggestions';
import './RichTextField.css';

type Command = 'bold' | 'italic' | 'link' | BlockKind | 'ul' | 'ol' | 'add' | 'remove' | 'up' | 'down';
interface Tool {
  cmd: Command;
  label: string;
  icon: React.ReactNode;
  keys?: string;
}
/** The toolbar's groups, in the post writer's order: marks, links, subheadings and quotes, then lists. */
const GROUPS: Tool[][] = [
  [
    { cmd: 'bold', label: 'Bold', icon: <Bold />, keys: '⌘B' },
    { cmd: 'italic', label: 'Italic', icon: <Italic />, keys: '⌘I' }
  ],
  [{ cmd: 'link', label: 'Link', icon: <Link />, keys: '⌘K' }],
  [
    { cmd: 'h3', label: 'Heading 3', icon: <Heading3 /> },
    { cmd: 'h4', label: 'Heading 4', icon: <Heading4 /> },
    { cmd: 'blockquote', label: 'Quote', icon: <Quote /> }
  ],
  [
    { cmd: 'ul', label: 'Bulleted list', icon: <List /> },
    { cmd: 'ol', label: 'Numbered list', icon: <ListOrdered /> }
  ]
];
/** The commands for the list item the caret is in, in a row of their own under the text, beside the item they change. */
const ITEM_TOOLS: Tool[] = [
  { cmd: 'add', label: 'Add item', icon: <Plus /> },
  { cmd: 'remove', label: 'Remove item', icon: <Minus /> },
  { cmd: 'up', label: 'Move item up', icon: <ArrowUp /> },
  { cmd: 'down', label: 'Move item down', icon: <ArrowDown /> }
];
/** Whether the author has asked to see the field's exact text form rather than its words drawn as they read. */
const MARKUP_KEY = 'rich-text:markup';
const KEYS: Partial<Record<string, Command>> = { b: 'bold', i: 'italic', k: 'link' };
/** The list commands a live session's copy editor's field offers (#2191). */
const COPY_LIST_COMMANDS: readonly Command[] = ['ul', 'ol', 'add', 'remove', 'up', 'down'];

type Mark = 'bold' | 'italic';
/** How many stars each mark takes: a run of three is both. */
const STARS: Record<Mark, number> = { bold: 2, italic: 1 };
const has = (run: number, mark: Mark) => (mark === 'bold' ? run >= 2 : run !== 2);
/** A marked span on a line: its run of stars at `open` and again at `close`. */
type Span = StarSpan;

/**
 * The marked spans on the line `from`..`to`, with every link's address left out: stars in a web address are part of
 * where it goes, never a mark, however they would pair up.
 */
function lineSpans(text: string, from: number, to: number, pages: RichPages): Span[] {
  const origin = blockStart(text, from);
  const block = text.slice(origin, to);
  const tokens = linkTokens(block.replace(/\\(?=\n)/g, '\u0000'), (t, n, r) => linkFromTarget(t, pages, n, r));
  let masked = block;
  for (const t of tokens) masked = masked.slice(0, t.labelEnd) + '\u0000'.repeat(t.end - t.labelEnd) + masked.slice(t.end);
  // An escaped star is a star the words hold, never a mark (`\*offer\*` reads as *offer* with its stars).
  masked = masked.replace(/\\[\\*[\]#>+\-.)`|]/g, '\u0000\u0000');
  return starSpans(masked.slice(from - origin), from);
}

const lineOf = (text: string, at: number) => {
  const from = text.lastIndexOf('\n', at - 1) + 1;
  const nl = text.indexOf('\n', at);
  return { from, to: nl < 0 ? text.length : nl };
};

/** The bold or italic span the selection sits in (or is exactly), on its line, innermost first. */
function markAt({ text, start, end }: TextAt, mark: Mark, pages: RichPages): Span | null {
  const { from, to } = lineOf(text, start);
  if (end > to) return null;
  const inside = lineSpans(text, from, to, pages).filter(
    (sp) => has(sp.run, mark) && ((start >= sp.open + sp.run && end <= sp.close) || (start === sp.open && end === sp.close + sp.run))
  );
  return inside.at(-1) ?? null;
}

/** The runs of the line the caret is in, read as the page reads them (its block read across line breaks). */
function caretRunsOf(at: TextAt, pages: RichPages) {
  return paintText(at.text, pages, at.plainAs).lines.find((l) => at.start >= l.from && at.start <= l.to)?.runs ?? [];
}

/**
 * Where a link's tokens count from: the start of the paragraph or item the caret is in, which runs on past a line
 * that ends with a backslash (a line break inside it), as linkAt reads it.
 */
function blockStart(text: string, at: number): number {
  let from = lineOf(text, at).from;
  while (from > 1 && text[from - 2] === '\\') from = lineOf(text, from - 1).from;
  return from;
}

/** Whether the selection is in a link's address rather than its words, where a mark would change where it goes. */
function inLinkAddress(at: TextAt, pages: RichPages): boolean {
  const f = linkAt(at, pages);
  if (f?.kind !== 'link') return false;
  const origin = blockStart(at.text, at.start);
  return !f.tokens.some((t) => at.start >= origin + t.labelStart && at.end <= origin + t.labelEnd);
}

const lead = (t: string) => t.length - t.trimStart().length;
const trail = (t: string) => t.length - t.trimEnd().length;
const stars = (n: number) => '*'.repeat(n);

/**
 * A span split at the selection: the words either side keep the span's own run of stars, the selected words take
 * `midRun`, and the spaces between stay outside every run, where the parser needs them.
 */
function splitSpan(at: TextAt, sp: Span, midRun: number): TextEdit | null {
  const lo = sp.open + sp.run;
  const hi = sp.close;
  const s = at.start === at.end ? lo : Math.max(at.start, lo);
  const e = at.start === at.end ? hi : Math.min(at.end, hi);
  const left = at.text.slice(lo, s);
  const mid = at.text.slice(s, e);
  const right = at.text.slice(e, hi);
  const words = mid.trim();
  if (!words) return null;
  const all = stars(sp.run);
  const L = left.trim() ? all + left.trimEnd() + all + left.slice(left.length - trail(left)) : left;
  const M = mid.slice(0, lead(mid)) + stars(midRun) + words + stars(midRun) + mid.slice(mid.length - trail(mid));
  const R = right.trim() ? right.slice(0, lead(right)) + all + right.trimStart() + all : right;
  const start = sp.open + L.length + lead(mid) + midRun;
  return { from: sp.open, to: sp.close + sp.run, insert: L + M + R, start, end: start + words.length };
}

/**
 * Bold or italic on the selected words, or off them (the rest of a span keeps it), as one replacement, the way typing
 * would make it. Words inside the other mark's span split it, so each piece reads as one run of stars. Null where it
 * can't be done cleanly: no words, more than one line, part of a run of stars, a link's address, or any result the
 * parser would not read back as the same words with the mark toggled.
 */
function toggleMark(at: TextAt, mark: Mark, pages: RichPages): TextEdit | null {
  const n = STARS[mark];
  if (inLinkAddress(at, pages)) return null;
  const on = markAt(at, mark, pages);
  let edit: TextEdit | null;
  if (on) edit = splitSpan(at, on, on.run - n);
  else {
    const picked = at.text.slice(at.start, at.end);
    if (!picked.trim() || picked.includes('\n')) return null;
    const { from, to } = lineOf(at.text, at.start);
    // The innermost span of the other mark the words sit in: it is split around them, never nested into a run of four.
    const around = lineSpans(at.text, from, to, pages)
      .filter((sp) => at.start >= sp.open + sp.run && at.end <= sp.close)
      .at(-1);
    if (around && around.run + n <= 3) edit = splitSpan(at, around, around.run + n);
    else {
      // Markers go round the words, never round the spaces either side of them, or the parser would not read them.
      const start = at.start + lead(picked);
      const end = at.end - trail(picked);
      const words = at.text.slice(start, end);
      // Stars inside the words are another span's: only a whole one can be wrapped, never part of its run.
      const whole = lineSpans(at.text, from, to, pages).some((sp) => sp.open === start && sp.close + sp.run === end);
      if (words.includes('*') && !whole) return null;
      edit = { from: start, to: end, insert: stars(n) + words + stars(n), start: start + n, end: end + n };
    }
  }
  if (!edit) return null;
  // Checked as the site will read it: the same words, no stray stars, and the mark now on (or off) where they are.
  const after = applyTextEdit(at.text, edit);
  const read = (t: string) => plainWords(t, pages, at.plainAs);
  if (read(after) !== read(at.text)) return null;
  if (!!markAt({ ...at, text: after, start: edit.start, end: edit.end }, mark, pages) === !!on) return null;
  return edit;
}

/** The words of a text as the parser reads them, and where each link goes, with their marks left out. */
function plainWords(text: string, pages: RichPages, plainAs?: RichListType): string {
  const blocks = parseRichText(text, { markdown: true, link: (to, nt, r) => linkFromTarget(to, pages, nt, r), plainAs });
  // One link reads as one, however many marked pieces its words are in: its destination is said once, after them.
  const line = (spans: RichSpan[]) => {
    let out = '';
    let open = '';
    for (const x of spans) {
      const to = x.link ? JSON.stringify(x.link) : '';
      if (to !== open && open) out += `\u0000${open}\u0000`;
      open = to;
      out += x.text;
    }
    return open ? `${out}\u0000${open}\u0000` : out;
  };
  return blocks.map((b) => ('items' in b ? b.items.map(line).join('\n') : 'spans' in b ? line(b.spans) : '')).join('\n');
}

/** A link's words as the row names them: each of its tokens' words with the spaces between, without their marks. */
function linkWords(text: string, start: number, tokens: LinkToken[]): string {
  const line = blockStart(text, start);
  // Runs of stars are marks and come off; an escaped character is the words' own and stays (`5\* reviews`).
  // `\|` only keeps two marked runs apart, and reads as nothing.
  const bare = (t: string) => t.replace(/\\\||\\(.)|\*+/g, (_, kept?: string) => kept ?? '');
  return tokens
    .map(
      (t, i) => (i ? text.slice(line + tokens[i - 1].end, line + t.start) : '') + bare(text.slice(line + t.labelStart, line + t.labelEnd))
    )
    .join('');
}

/** The selected words, as the link row names them: short enough for one line of the Inspector. */
const quoted = (t: string) => {
  const words = t.replace(/\s+/g, ' ').trim();
  return words.length > 28 ? `${words.slice(0, 27).trimEnd()}…` : words;
};

/** Which link (or which words) a link row is for: a row for the same one is reopened, never started again. */
const linkKey = (f: NonNullable<LinkAt>, at: TextAt) =>
  f.kind === 'link' ? `link:${blockStart(at.text, at.start) + f.tokens[0].start}` : `words:${f.from}-${f.to}`;

interface LinkDraft {
  /** The field's text and selection when the link field opened: Apply works on exactly those words. */
  at: TextAt;
  existing: boolean;
  /** Which link or words the row is for (see linkKey). */
  key: string;
  /** The words the link is on, as the row names them. */
  words: string;
  /** The destination when the field opened, and as typed since. */
  from: string;
  target: string;
  /**
   * The destination as the text holds it when the field opened. A link to an entry is shown by the entry's address
   * (from) but goes to the entry: until the destination is edited, it is the stored one that is read and applied (#6297).
   */
  stored: string;
  /** The destination has been typed in or chosen since the field opened: it is read as it now is. */
  edited?: boolean;
  /** What the link says about a web address when the field opened, and as ticked since. */
  fromRel: LinkRel[];
  rel: LinkRel[];
  /** Whether the link opens a new tab when the field opened, and as switched since. */
  fromNewTab: boolean;
  newTab: boolean;
  /** How the link's clicks are counted when the field opened, and as set since (none: they are not). */
  fromCount?: LinkCount;
  count?: LinkCount;
  /** The words the link is on, as they are: what a counted click is named while it has no name of its own. */
  label: string;
  /** What is wrong with the destination: the field is marked invalid. */
  error?: string;
  /** Something to know that is not wrong with the destination (not applied yet, the words moved): said plainly. */
  notice?: string;
}

/**
 * Whether a link can open a new tab: one that takes a visitor to a page, or a file opened in the browser (#6192). Mail
 * and phone links open their own apps, and a download opens nothing.
 */
/** The destination as Apply takes it: the stored one until the shown one is edited (LinkDraft.stored). */
const typedTarget = (l: LinkDraft): string => (l.stored && !l.edited ? l.stored : l.target);

const tabbed = (l: LinkValue | null): boolean =>
  !!l &&
  (l.type === 'page' ||
    l.type === 'url' ||
    l.type === 'collection' ||
    l.type === 'entry' ||
    l.type === 'feed' ||
    l.type === 'storefront' ||
    (l.type === 'document' && !!l.open));

/**
 * A rich text field: its text form in a textarea, with buttons for bold, italic, links, subheadings, quotes and lists, so none needs typed
 * syntax. Each button is one change: one step of the field's own Undo, and one project Undo step once applied.
 */
export function RichTextField({
  value,
  onCommit,
  pages,
  plainAs,
  id,
  describedBy,
  invalid,
  ariaLabel,
  placeholder,
  rows = 4,
  copyOnly,
  paragraphs
}: {
  value: string;
  onCommit: (v: string, edit?: PendingEdit) => unknown;
  pages: RichPages;
  plainAs?: RichListType;
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  rows?: number;
  /** A live session's copy editor's field (#1318): bold, italic and bulleted or numbered lists (#2191), never a link, heading or quote changed. */ copyOnly?: boolean;
  /** Code is handed this text as paragraphs (see asCodeTakes): no subheading or quote would show. */ paragraphs?: boolean;
}) {
  // Locked (editing paused): the text is read-only, and no command changes it either.
  const locked = useLockedFields();
  // Its place (see FieldHome): what is typed and not saved yet is kept by it for a crash (lib/draft-copies.ts).
  const home = useFieldHome();
  // A copy editor rewords, and adds, drops and orders the items of bulleted and numbered lists (#2191), but never a
  // checklist's, which the host keeps as it is.
  const shows = (cmd: Command) =>
    copyOnly
      ? cmd === 'bold' || cmd === 'italic' || (!plainAs && COPY_LIST_COMMANDS.includes(cmd))
      : !paragraphs || (cmd !== 'h3' && cmd !== 'h4' && cmd !== 'blockquote');
  const offered = (cmd: Command) => !locked && shows(cmd);
  const field = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const handle = useRef<DraftHandle | null>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const uid = useId();
  const [at, setAt] = useState<TextAt>({ text: value, start: 0, end: 0, plainAs });
  const atNow = useRef(at);
  atNow.current = at;
  const [link, setLinkDraft] = useState<LinkDraft | null>(null);
  /** The toolbar's one Tab stop (a command, or the markup toggle), and the item row's. */
  const [stop, setStop] = useState<string>('bold');
  const [itemStop, setItemStop] = useState<Command>('add');
  /** Focus is in the field (its text, its buttons, its link row): its text is edited, not read. */
  const [editing, setEditing] = useState(false);
  /** An input method is composing in the text: its own text shows, not the drawing over it. */
  const [composing, setComposing] = useState(false);
  /** Focus is in the link row: the text is read there, with the link's words marked. */
  const [linkFocus, setLinkFocus] = useState(false);
  const [markup, setMarkup] = useState(() => {
    try {
      return localStorage.getItem(MARKUP_KEY) === '1';
    } catch {
      return false;
    }
  });
  /** Why the last command did not run. */
  const [note, setNote] = useState('');
  const valueNow = useRef(value);
  valueNow.current = value;
  // A destination typed but not applied is an edit still to be made: Save and Close say so, rather than drop it.
  const draftKey = useId();
  const linkDirty =
    !!link &&
    (link.target.trim() !== link.from ||
      // The address it opened on, typed or chosen again, that now goes to something else (#6297).
      (!!link.edited && link.stored !== link.from && !readsAsStored(link.target, link.stored, getState().snapshot?.state, pages)) ||
      link.rel.join() !== link.fromRel.join() ||
      link.newTab !== link.fromNewTab ||
      !sameCount(link.count, link.fromCount));
  useEffect(() => void markDraft(draftKey, linkDirty), [draftKey, linkDirty]);
  useEffect(() => () => markDraft(draftKey, false), [draftKey]);

  const current = (): TextAt | null => {
    const el = field.current;
    return el ? { text: el.value, start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0, plainAs } : null;
  };
  // The buttons follow the selection in the field, which stays put while a button has focus.
  const read = () => {
    const now = current();
    if (!now) return;
    // A note stays until the text or the selection it was about changes, not on the release of a shortcut's keys.
    const was = atNow.current;
    if (now.text !== was.text || now.start !== was.start || now.end !== was.end) setNote('');
    setAt(now);
  };
  const readRef = useRef(read);
  readRef.current = read;
  // Typing is followed from the field's own change, never from its input event: the browser runs a listener there
  // before React has read the keystroke, and a state change made then draws the field again with the text from before
  // it, so the keystroke is lost (#1369). The caret moving without the text changing (the same words pasted over
  // themselves) is heard from selectionchange, which the browser sends once the input event is over.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    const read = () => readRef.current();
    const events = ['select', 'selectionchange', 'keyup', 'mouseup', 'focus'];
    for (const t of events) el.addEventListener(t, read);
    const now = current();
    if (now) setAt(now);
    return () => events.forEach((t) => el.removeEventListener(t, read));
  }, [plainAs]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const now = current();
      if (now) setAt(now);
    });
    return () => cancelAnimationFrame(frame);
  }, [value]);

  /** Which commands have nothing to work on where the selection is. */
  const offAt = (a: TextAt): Record<Command, boolean> => {
    const l = listState(a);
    // Locked (read-only): nothing is on, so no button looks like it would work.
    if (locked)
      return {
        bold: true,
        italic: true,
        link: true,
        h3: true,
        h4: true,
        blockquote: true,
        ul: true,
        ol: true,
        add: true,
        remove: true,
        up: true,
        down: true
      };
    return {
      bold: !toggleMark(a, 'bold', pages),
      italic: !toggleMark(a, 'italic', pages),
      link: !linkAt(a, pages) && !link,
      h3: false,
      h4: false,
      blockquote: false,
      ul: false,
      ol: false,
      add: !l.item,
      remove: !l.item,
      up: !l.up,
      down: !l.down
    };
  };
  const list = listState(at);
  const found = linkAt(at, pages);
  const block = blockState(at);
  const disabled = offAt(at);
  /** Why a command is off where the selection is: its tooltip, and what a press of it says. */
  const why = (cmd: Command, a: TextAt): string => {
    const l = listState(a);
    if (locked) return 'This text is read-only here.';
    if ((cmd === 'bold' || cmd === 'italic') && inLinkAddress(a, pages))
      return 'A link’s address can’t be formatted: select its words instead.';
    // On where the caret is, in a phrase that runs on past a line break: the buttons work within one line.
    if ((cmd === 'bold' || cmd === 'italic') && a.start === a.end && !markAt(a, cmd, pages)) {
      const r = caretRunsOf(a, pages).find((r) => r.kind === 'text' && a.start > r.from && a.start <= r.to);
      if (cmd === 'bold' ? r?.bold : r?.italic)
        return `${cmd === 'bold' ? 'Bold' : 'Italic'} runs on past a line break here. Show markup and remove its stars to take it off.`;
    }
    if ((cmd === 'bold' || cmd === 'italic') && markAt(a, cmd, pages))
      return `${cmd === 'bold' ? 'Bold' : 'Italic'} can’t be taken off just these words. Put the caret in them to take it off the whole phrase.`;
    if (cmd === 'bold' || cmd === 'italic')
      return a.start === a.end ? 'Select some words first.' : 'Select words on one line, outside the stars of other formatting.';
    if (cmd === 'link')
      return a.text.slice(a.start, a.end).includes('\n')
        ? 'Select words within one paragraph or list item.'
        : 'Select some words, or put the caret in a link, first.';
    if (!l.item) return 'Put the caret in a list item first.';
    return cmd === 'up' ? 'This item is already first.' : 'This item is already last.';
  };
  // Bold or italic where the caret is, as the page reads it: across a line break too, where the toolbar can't take it off.
  const caretRun =
    at.start === at.end ? caretRunsOf(at, pages).find((r) => r.kind === 'text' && at.start > r.from && at.start <= r.to) : undefined;
  const pressed: Partial<Record<Command, boolean>> = {
    bold: !!markAt(at, 'bold', pages) || !!caretRun?.bold,
    italic: !!markAt(at, 'italic', pages) || !!caretRun?.italic,
    // On for a link the caret is in; an open link row says so by Link's aria-expanded, not by pressing it.
    link: found?.kind === 'link',
    h3: block === 'h3',
    h4: block === 'h4',
    blockquote: block === 'blockquote',
    ul: list.kind === 'ul',
    ol: list.kind === 'ol'
  };

  /** Apply one edit as typing would (so the field's Undo takes it back), then save it as its own step. */
  const apply = (edit: TextEdit | null, focusAfter: HTMLElement | null) => {
    const el = field.current;
    if (!el || !edit) return;
    el.focus();
    el.setSelectionRange(edit.from, edit.to);
    const typed = edit.insert
      ? document.execCommand('insertText', false, edit.insert)
      : edit.from === edit.to || document.execCommand('delete');
    if (!typed) {
      el.setRangeText(edit.insert, edit.from, edit.to, 'end');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.setSelectionRange(edit.start, edit.end);
    handle.current?.commitNow(el.value);
    focusAfter?.focus();
    const now = current();
    if (now) setAt(now);
  };

  /** Whether two texts are the same rich text, however they are laid out. */
  const same = (a: string, b: string) => {
    const read = (t: string) => parseRichText(t, { markdown: true, link: (to, n, r) => linkFromTarget(to, pages, n, r), plainAs });
    return a === b || sameRichText(read(a), read(b));
  };
  /**
   * What was typed in the field first, saved as its own step, then the field as it is once that has landed: null
   * when the field still holds text the project did not take (held while the AI worked, refused, or changed
   * somewhere else meanwhile), which a command must not build on.
   */
  const settled = async (): Promise<TextAt | null> => {
    await appliesLanded();
    for (const end = Date.now() + 1500; ;) {
      const now = current();
      if (!now) return null;
      if (same(now.text, valueNow.current)) return now;
      if (Date.now() > end) return null;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const NOT_SAVED = 'Save or undo what you typed in this field first, then try again.';
  const root = useRef<HTMLDivElement>(null);
  /** A toolbar button is being pressed: the text has been left for it, but focus has not reached it yet. */
  const pressing = useRef(false);
  /**
   * While the author works in this field (its text, its toolbar, its link row), what was typed stays laid out as typed
   * once the project has saved it in its own layout, so the words a command is about to work on stay selected
   * (#2170). Left for somewhere else, the field shows the project's layout again.
   */
  const keepsLayout = (shown: string, saved: string) =>
    (pressing.current || !!root.current?.contains(document.activeElement)) && same(shown, saved);

  /**
   * Run a command on the selection. `owner` is what the author ran it from: a toolbar button, or the text itself (a
   * shortcut); `back` is where focus goes after it, or null for the text.
   */
  const run = async (cmd: Command, owner: HTMLElement, back: HTMLElement | null) => {
    setNote('');
    if (!offered(cmd)) return;
    const before = current();
    if (!before) return;
    if (cmd === 'link' && link) {
      const f = linkAt(before, pages);
      // The row is already open for this link or these words, or the caret is on nothing else to link: go back to it
      // rather than start again and lose what was typed.
      if (!f || linkKey(f, before) === link.key) return linkInput.current?.focus();
      // Another link while one is half typed: that one is finished or put away first, never dropped.
      if (linkDirty) {
        setLinkDraft({ ...link, error: undefined, notice: 'Apply or cancel this link before starting another.' });
        return linkInput.current?.focus();
      }
    } else if (offAt(before)[cmd]) return setNote(why(cmd, before));
    else if (link) {
      // A half-typed link is never left to go stale under another change to the text; an untouched one just closes.
      if (linkDirty) {
        setLinkDraft({ ...link, error: undefined, notice: 'Apply or cancel this link first.' });
        return linkInput.current?.focus();
      }
      setLinkDraft(null);
    }
    // Leaving the field saves what was typed in it, as its own Undo step, before the command makes another. The
    // button holds focus while that lands, so moving on meanwhile is seen; a shortcut saves the text where it is.
    if (owner === field.current) handle.current?.commitNow(before.text);
    else if (document.activeElement !== owner) owner.focus();
    const now = await settled();
    // The author moved on while the typing was being saved: the command is no longer what they are doing.
    if (document.activeElement !== owner) return;
    if (!now) return setNote(NOT_SAVED);
    // Put back to the saved text, or the selection moved, meanwhile: it is no longer on the words it was on.
    if (now.text !== before.text || now.start !== before.start || now.end !== before.end)
      return setNote('The selection changed. Select the words again.');
    if (cmd === 'link') {
      const f = linkAt(before, pages);
      if (!f) return;
      // A link to an entry is shown by the entry's address, which Apply reads back to the same entry (#6297).
      const stored = f.kind === 'link' ? f.tokens[0].target : '';
      const target = shownLinkTarget(stored, getState().snapshot?.state, pages);
      const rel = f.kind === 'link' ? f.tokens[0].rel : [];
      const newTab = f.kind === 'link' && f.tokens[0].newTab;
      const count = f.kind === 'link' ? f.tokens[0].count : undefined;
      const said = f.kind === 'link' ? linkWords(before.text, before.start, f.tokens) : before.text.slice(f.from, f.to);
      setLinkDraft({
        at: before,
        existing: f.kind === 'link',
        key: linkKey(f, before),
        words: quoted(said),
        label: said,
        from: target,
        target,
        stored,
        fromRel: rel,
        rel,
        fromNewTab: newTab,
        newTab,
        fromCount: count,
        count
      });
      return;
    }
    const edit =
      cmd === 'bold' || cmd === 'italic'
        ? toggleMark(before, cmd, pages)
        : cmd === 'h3' || cmd === 'h4' || cmd === 'blockquote'
          ? toggleBlock(before, cmd)
          : cmd === 'ul' || cmd === 'ol'
            ? toggleList(before, cmd)
            : cmd === 'add'
              ? addItem(before)
              : cmd === 'remove'
                ? removeItem(before)
                : moveItem(before, cmd === 'up' ? -1 : 1);
    apply(edit, back);
  };
  const press = (cmd: Command, e: React.MouseEvent<HTMLButtonElement>, item = false) => {
    if (item) setItemStop(cmd);
    else setStop(cmd);
    // From the keyboard, focus stays on the button, so its Undo is the project's; a press goes back to typing.
    void run(cmd, e.currentTarget, e.detail === 0 ? e.currentTarget : null);
  };
  // The post writer's shortcuts, in the text: ⌘B and ⌘I for the marks, ⌘K for a link.
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    const onKey = (ev: Event) => {
      const e = ev as globalThis.KeyboardEvent;
      if (e.isComposing || !commandHeld(e) || e.shiftKey || e.altKey) return;
      const cmd = KEYS[e.key.toLowerCase()];
      if (!cmd) return;
      // Ours while typing here, not the command menu's or the app's.
      e.preventDefault();
      e.stopPropagation();
      void runRef.current(cmd, el, null);
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!link || link.error) return;
    linkInput.current?.select();
    // A long address shows from its start, where it says where it goes, not from its tail.
    if (linkInput.current) linkInput.current.scrollLeft = 0;
  }, [link?.key]);

  const closeLink = (select: boolean) => {
    const was = link;
    setLinkDraft(null);
    const el = field.current;
    if (!el || !was) return;
    el.focus();
    if (select) el.setSelectionRange(was.at.start, was.at.end);
  };
  /** The field changed under the link field (the AI, or another window): the words it was for may have moved. */
  // The row keeps the words it opened on: the caret moving in the text since does not change which words it links.
  const stale = (l: LinkDraft) => {
    const el = field.current;
    if (el?.value === l.at.text && same(l.at.text, valueNow.current)) return false;
    setLinkDraft({ ...l, error: undefined, notice: 'The text changed. Cancel, select the words again and press Link.' });
    return true;
  };
  const unlink = () => {
    if (!link || stale(link)) return;
    const edit = removeLink(link.at, pages);
    if (!edit) return setLinkDraft({ ...link, error: undefined, notice: 'That link can’t be removed here. Edit its text instead.' });
    setLinkDraft(null);
    apply(edit, null);
  };
  /** A typed destination as Apply takes it: a page, web, email or phone address, or a collection's index by its address as the project has it now. */
  const destination = (target: string): LinkValue | null => {
    const live = getState().snapshot?.state;
    // An entry's page or a term's archive by its address too, as the page reads its links back (#2278).
    const to =
      typedLink(target, pages) ??
      (live ? linkFromTarget(target, pages, false, undefined, richLinkTables(live).indexes, richLinkTables(live).routes) : null);
    // A download only of a file the library has now (#3876): a token for another is no destination.
    return to?.type === 'document' &&
      !(live && Object.hasOwn(live.assets.assets, to.target) && isLinkedFileKind(live.assets.assets[to.target].kind))
      ? null
      : to;
  };
  const applyLink = () => {
    if (!link || stale(link)) return;
    // An emptied destination is not a way to remove a link: that is Remove link's job, so Enter never takes one off.
    if (!link.target.trim())
      return setLinkDraft({
        ...link,
        error: link.existing ? 'Type where the link goes, or press Remove link to take it off.' : 'Type where the link goes.'
      });
    // A collection's index is stored, and written, by the collection.
    const to = destination(typedTarget(link));
    // An event name that cannot be used is said beside it, and applies nothing until it is fixed: while the link is one
    // that can be counted, so the name is still shown.
    if (to && countable(to.type) && countProblem(link.count)) return;
    if (!to) {
      const t = link.target.trim();
      // A page address no page has: say so, and where the pages are, rather than ask for what was just typed.
      if (t.startsWith('/'))
        return setLinkDraft({
          ...link,
          notice: undefined,
          error: `No page has the address ${quoted(t)}.${listed ? ' Choose one from the list.' : ''}`
        });
      return setLinkDraft({ ...link, notice: undefined, error: 'Try /about/, a web address, an email address or a phone number.' });
    }
    // A link that can't open a new tab (an email or phone link) has none; a section on the page keeps what it had.
    const edit = setLink(
      link.at,
      pages,
      to,
      link.rel,
      tabbed(to) ? link.newTab : to.type === 'anchor' ? undefined : false,
      link.count ?? null
    );
    // Refused for the words, not the destination (it cuts through formatting): the address stays as typed, unmarked.
    // Refused for the words chosen (a recovery from the start: Cancel, choose again, Link), or for the link itself (as said).
    if (typeof edit === 'string')
      return setLinkDraft({
        ...link,
        error: undefined,
        notice: edit.startsWith('Select')
          ? 'Cancel, select words on one line that don’t cut through bold or italic, then press Link.'
          : edit
      });
    setLinkDraft(null);
    apply(edit, null);
  };

  /**
   * Formatted text pasted (from a document, a web page or the canvas) comes in as far as the field can hold it, as a
   * paste on the canvas does (#2158): paragraphs, subheadings and quotes where the field shows them, lists, bold,
   * italic and links, written in the field's text form; styles, classes and fonts keep only their words. A copy editor's
   * field, Paste and Match Style, and a copy with no words take the plain text as the browser pastes it.
   */
  const paste = (e: React.ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const el = field.current;
    const now = current();
    const html = e.clipboardData.getData('text/html');
    if (copyOnly || !el || !now || !html) return;
    const snapshot = getState();
    const live = snapshot.snapshot?.state;
    const preview = snapshot.runtime.state === 'ready' ? snapshot.runtime.url : null;
    const read = pastedRichText(html, pages, preview, live ? collectionIndexRoutes(live) : {}, live ? linkRoutes(live) : {});
    // Where the field shows no subheadings or quotes, they are paragraphs.
    const blocks = paragraphs
      ? read.blocks.map((b) => (b.type === 'h3' || b.type === 'h4' || b.type === 'blockquote' ? { type: 'p' as const, spans: b.spans } : b))
      : read.blocks;
    const made = pasteEdit(now, blocks, pages);
    if (!made) return;
    const { edit } = made;
    e.preventDefault();
    el.setSelectionRange(edit.from, edit.to);
    // As typing: one step of the field's own Undo, saved as the field saves what is typed.
    if (!document.execCommand('insertText', false, edit.insert)) {
      el.setRangeText(edit.insert, edit.from, edit.to, 'end');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.setSelectionRange(edit.start, edit.end);
    setNote(
      read.droppedLinks + made.droppedLinks ? 'A pasted link goes somewhere a link here can’t: its words were pasted without it.' : ''
    );
    const after = current();
    if (after) setAt(after);
  };

  // One Tab stop: the arrow keys, Home and End move between the buttons.
  const roamWith = (set: (cmd: Command) => void) => (e: React.KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
    const from = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to =
      e.key === 'ArrowRight'
        ? from + 1
        : e.key === 'ArrowLeft'
          ? from - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : null;
    if (to === null || from < 0) return;
    e.preventDefault();
    const next = buttons[(to + buttons.length) % buttons.length];
    set(next.dataset.cmd as Command);
    next.focus();
  };
  const roam = roamWith(setStop);
  const roamItems = roamWith(setItemStop);

  const live = getState().snapshot?.state;
  // The text drawn as it reads: over the textarea while it is edited, in its place while the author is elsewhere.
  const read_ = useMemo(() => paintText(at.text, pages, plainAs), [at.text, pages, plainAs]);
  const drawn = read_.lines;
  const painted = !markup && !!at.text;
  // Read while the author is elsewhere, and while they work in the link row, where the sentence is checked, not typed.
  const reading = painted && (!editing || linkFocus) && !!at.text.trim();
  /** The words the open link row is for: a link's own words, or the words selected for a new one. */
  const target = ((): [number, number] | null => {
    if (!link) return null;
    if (!link.existing) return [link.at.start, link.at.end];
    const g = read_.groups.find((g) => at.text[g.from] === '[' && link.at.start >= g.from && link.at.start <= g.to);
    return g ? [g.open, g.close] : null;
  })();
  /** The lines of the list item the caret is in. */
  const band = ((): [number, number] | null => {
    if (!editing || !list.item) return null;
    let i = drawn.findIndex((l) => at.start >= l.from && at.start <= l.to);
    if (i < 0) return null;
    while (i > 0 && drawn[i].rest) i--;
    let j = i;
    while (j < drawn.length - 1 && drawn[j].goesOn) j++;
    return [i, j];
  })();
  const itemNo = { index: list.index + 1, count: list.count };
  const itemRow = editing && list.item && !locked && ITEM_TOOLS.some((t) => shows(t.cmd));
  // Where the link the caret is in goes, as the author would say it: an email address or phone number without its scheme.
  const linkHere =
    editing && !link && found?.kind === 'link'
      ? {
          words: linkWords(at.text, at.start, found.tokens),
          to: shownLinkTarget(found.tokens[0].target, live, pages).replace(/^(?:mailto|tel):/i, '')
        }
      : null;
  /**
   * A press on the text being read selects in it as any text does (a click, a drag, a double click); on release the
   * same place, or the same words, are selected in the textarea, which then takes focus and is edited there.
   */
  const enterFromReading = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = field.current;
    const view = e.currentTarget.querySelector<HTMLElement>('.rich-reading');
    if (!reading || !el || !view || e.button !== 0) return;
    const up = (u: MouseEvent) => {
      const s = window.getSelection();
      const point = readingOffset(view, u.clientX, u.clientY);
      const anchor = (s && readingNodeOffset(view, s.anchorNode, s.anchorOffset)) ?? point;
      const head = (s && readingNodeOffset(view, s.focusNode, s.focusOffset)) ?? anchor;
      // The words pressed stay under the pointer as the text is shown for editing, as far as it can scroll.
      landAt.current = head === null ? null : { offset: head, y: u.clientY - view.getBoundingClientRect().top };
      el.focus();
      if (anchor !== null && head !== null) {
        // Never half a link's or a mark's writing: typing over the words then takes the link or mark with them.
        const [from, to] = wholeSelection(read_.groups, Math.min(anchor, head), Math.max(anchor, head));
        el.setSelectionRange(from, to, head < anchor ? 'backward' : 'forward');
      }
      read();
    };
    window.addEventListener('mouseup', up, { once: true, capture: true });
  };
  /** Where editing was entered from the reading view: the place pressed, and how far down the view it was. */
  const landAt = useRef<{ offset: number; y: number } | null>(null);
  /** How far through the text the textarea was scrolled when the author left it, for the reading view. */
  const leftAt = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = field.current;
    const view = box.current?.querySelector<HTMLElement>('.rich-reading');
    if (!el) return;
    if (reading) {
      if (!view) return;
      // In the prose's own language and direction, as the textarea has them (DraftInput's prose).
      view.lang = el.lang;
      view.dir = el.dir || getComputedStyle(el).direction;
      // Read again where the author left off.
      view.scrollTop = leftAt.current * (view.scrollHeight - view.clientHeight);
      return;
    }
    const land = landAt.current;
    landAt.current = null;
    const run =
      land &&
      [...(box.current?.querySelectorAll<HTMLElement>('.rich-paint [data-from]') ?? [])].findLast(
        (r) => Number(r.dataset.from) <= land.offset
      );
    const textNode = run?.firstChild;
    const moved = box.current?.querySelector<HTMLElement>('.rich-paint-text');
    if (!land || !textNode || !moved) return;
    const r = document.createRange();
    const at = Math.min(land.offset - Number(run.dataset.from), textNode.textContent?.length ?? 0);
    r.setStart(textNode, at);
    r.setEnd(textNode, at);
    const rect = r.getBoundingClientRect();
    const y = rect.top - moved.getBoundingClientRect().top + rect.height / 2;
    el.scrollTop = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, y - land.y));
  }, [reading]);
  // The words a link row is for, in view in the text being read, with a line of the words around them.
  useLayoutEffect(() => {
    const view = box.current?.querySelector<HTMLElement>('.rich-reading');
    const mark = view?.querySelector<HTMLElement>('.rr-target');
    if (!view || !mark) return;
    const v = view.getBoundingClientRect();
    const m = mark.getBoundingClientRect();
    const room = 20;
    if (m.top < v.top + room) view.scrollTop -= v.top + room - m.top;
    else if (m.bottom > v.bottom - room) view.scrollTop += m.bottom - (v.bottom - room);
  }, [reading, target?.[0], target?.[1]]);
  const stopAt = stop === 'markup' || GROUPS.some((g) => g.some((t) => t.cmd === stop && shows(t.cmd))) ? stop : 'bold';
  const tool = (t: Tool, item = false) => {
    const label = t.cmd === 'link' && found?.kind === 'link' ? 'Edit link' : t.label;
    return (
      // Above the toolbar, clear of the text it formats; the item row's below it, clear of the item.
      <Tooltip key={t.cmd} side={item ? 'bottom' : 'top'} label={label} keys={t.keys} state={disabled[t.cmd] ? why(t.cmd, at) : undefined}>
        <button
          type="button"
          className="icon-btn sm"
          data-cmd={t.cmd}
          aria-label={label}
          // One Tab stop each: it moves to the first button when the button that held it is no longer offered.
          tabIndex={item ? (t.cmd === itemStop ? 0 : -1) : t.cmd === stopAt ? 0 : -1}
          aria-disabled={disabled[t.cmd] || undefined}
          aria-pressed={t.cmd in pressed ? !!pressed[t.cmd] : undefined}
          aria-expanded={t.cmd === 'link' ? !!link : undefined}
          onClick={(e) => press(t.cmd, e, item)}
        >
          {t.icon}
        </button>
      </Tooltip>
    );
  };
  const pageChoices = live ? live.site.pageOrder.filter((p) => Object.hasOwn(live.pages, p)).map((p) => live.pages[p]) : [];
  // Entries with pages of their own, drafts too, offered by their addresses beside the pages (#6297).
  const entryChoices = live && link ? richLinkEntries(live) : [];
  // Collections' indexes, by their addresses too: a typed one is read back as that collection's index.
  const indexChoices = live && link ? suggestedIndexes(live) : [];
  const typed = link ? typedLink(link.target, pages) : null;
  const site = useStore((s) => s.snapshot?.state.site);
  // Pages and entries to choose from while the destination could be one.
  const listed = pageChoices.length + indexChoices.length + entryChoices.length > 0 && (!typed || typed.type === 'page');
  // Where the link would go if applied now, as Apply reads it: offered a new tab only when that is a page or an opened file.
  const goes = link ? destination(typedTarget(link)) : null;
  const opensTab = tabbed(goes);
  // A destination that goes to an entry says which one, and whether the website leaves it out.
  const entryHint = goes?.type === 'entry' ? entryLinkHint(goes.target, live) : undefined;

  return (
    <div
      className="rich-field"
      ref={root}
      onFocus={() => setEditing(true)}
      onBlur={(e) => {
        if (root.current?.contains(e.relatedTarget as Node | null)) return;
        const el = field.current;
        if (el && el.scrollHeight > el.clientHeight) leftAt.current = el.scrollTop / (el.scrollHeight - el.clientHeight);
        // An input method can drop what it was composing without saying it ended.
        setComposing(false);
        setEditing(false);
      }}
    >
      <div
        className="rich-tools"
        role="toolbar"
        aria-label="Text formatting"
        aria-controls={id}
        onKeyDown={roam}
        onMouseDownCapture={() => {
          // Until the press is over: by then the button has focus, or the press went nowhere.
          pressing.current = true;
          window.addEventListener('mouseup', () => (pressing.current = false), { once: true, capture: true });
        }}
      >
        {GROUPS.map((g) => g.filter((t) => shows(t.cmd)))
          .filter((g) => g.length)
          .map((g, i) => (
            <span key={i} className="rich-tools-group">
              {g.map((t) => tool(t))}
            </span>
          ))}
        {/* The exact text form, every star, bracket and destination at full ink, for as long as the author wants it. */}
        <span className="rich-tools-group rich-tools-end">
          <Tooltip side="top" label={markup ? 'Show formatted text' : 'Show markup'}>
            <button
              type="button"
              className="icon-btn sm"
              data-cmd="markup"
              aria-label="Show markup"
              tabIndex={stop === 'markup' ? 0 : -1}
              aria-pressed={markup}
              onClick={(e) => {
                setStop('markup');
                setMarkup(!markup);
                try {
                  localStorage.setItem(MARKUP_KEY, markup ? '0' : '1');
                } catch {
                  // Kept for this field only.
                }
                // From a press, back to the words, so the change is seen where the author is.
                if (e.detail !== 0) field.current?.focus();
              }}
            >
              <Code />
            </button>
          </Tooltip>
        </span>
      </div>
      <div
        className="rich-text-box"
        ref={box}
        data-paint={painted || undefined}
        data-reading={reading || undefined}
        data-invalid={invalid || undefined}
        onMouseDown={enterFromReading}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
      >
        <DraftInput
          id={id}
          recover={home ? `${home.key}|text` : undefined}
          autosave
          aria-describedby={describedBy}
          aria-invalid={invalid}
          multiline
          rows={rows}
          value={value}
          onCommit={onCommit}
          onLive={read}
          onPaste={paste}
          handle={handle}
          inputRef={field}
          sameText={keepsLayout}
          ariaLabel={ariaLabel}
          placeholder={placeholder}
          prose
        />
        {reading && <RichReading text={at.text} lines={drawn} placeholder={placeholder} target={target} />}
        {painted && !reading && <RichPaint input={field} text={at.text} lines={drawn} band={band} composing={composing} />}
      </div>
      {/* The list item the caret is in: its commands under the text, named by its place in the list. */}
      {itemRow && (
        <div className="rich-item" role="toolbar" aria-label={`List item ${itemNo.index} of ${itemNo.count}`} onKeyDown={roamItems}>
          <span className="rich-item-label" aria-hidden="true">
            Item {itemNo.index} of {itemNo.count}
          </span>
          <span className="rich-tools-group">{ITEM_TOOLS.filter((t) => shows(t.cmd)).map((t) => tool(t, true))}</span>
        </div>
      )}
      {/* Where the link the caret is in goes, said in words, so its destination need not be read in the text. */}
      {linkHere && (
        <div className="rich-link-at" role="status">
          <Link aria-hidden="true" />
          <span>
            <span className="rich-link-at-words">{quoted(linkHere.words)}</span> goes to{' '}
            <span className="rich-link-at-to">{linkHere.to}</span>
          </span>
        </div>
      )}
      {link && (
        <div
          className="rich-link"
          onFocus={() => setLinkFocus(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setLinkFocus(false);
          }}
          role="group"
          aria-label={link.existing ? 'Edit link' : 'Add link'}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            // Enter applies from a tick or the new tab switch as it does from the destination; Space still ticks.
            if (
              e.key === 'Enter' &&
              e.target instanceof HTMLElement &&
              ((e.target instanceof HTMLInputElement && e.target.type === 'checkbox') || e.target.getAttribute('role') === 'switch')
            ) {
              e.preventDefault();
              applyLink();
              return;
            }
            if (e.key !== 'Escape') return;
            // Closes this field only, from any of its controls: the Inspector's own Escape waits for the next one.
            e.preventDefault();
            e.stopPropagation();
            closeLink(true);
          }}
        >
          <label className="field-label rich-link-label" htmlFor={`${uid}-link`}>
            <span>Link destination</span>
            {link.words && <span className="rich-link-words">for “{link.words}”</span>}
          </label>
          <input
            ref={linkInput}
            id={`${uid}-link`}
            className="input sm"
            // Pages to choose from while it could be one; a web, email or phone address takes the whole width.
            list={listed ? `${uid}-pages` : undefined}
            placeholder="/about/ or https://…"
            spellCheck={false}
            autoFocus
            value={link.target}
            aria-invalid={!!link.error || undefined}
            aria-describedby={link.error ? `${uid}-link-message` : `${uid}-link-hint`}
            onChange={(e) => setLinkDraft({ ...link, target: e.target.value, edited: true, error: undefined, notice: undefined })}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                applyLink();
              }
            }}
            onBlur={(e) => {
              if (!isSettling() || !linkDirty) return;
              // Saving or leaving: the link is not part of the text until it is applied, and the field says so.
              reportRefused('The link you were typing has not been applied.', draftKey, e.currentTarget);
              setLinkDraft({ ...link, error: undefined, notice: 'This link is not applied yet: press Apply to add it, or Cancel.' });
            }}
          />
          {listed && (
            <datalist id={`${uid}-pages`}>
              {pageChoices.map((p) => (
                <option key={p.id} value={p.route}>
                  {p.title}
                </option>
              ))}
              {indexChoices.map((x) => (
                <option key={x.id} value={x.route}>
                  {`${x.name} (collection index)`}
                </option>
              ))}
              {entryChoices.map((e) => (
                <option key={e.id} value={e.route}>
                  {linkableLabel(e)}
                </option>
              ))}
            </datalist>
          )}
          {/* One place under the destination: what is wrong with it; else what to know (announced); else what it takes. */}
          {link.error ? (
            <div className="field-error rich-link-feedback" id={`${uid}-link-message`} role="alert">
              {link.error}
            </div>
          ) : (
            <div className={`field-hint rich-link-feedback${link.notice ? ' rich-link-notice' : ''}`} id={`${uid}-link-hint`} role="status">
              {link.notice ??
                entryHint ??
                (listed
                  ? `${entryChoices.length ? 'A page or entry' : 'A page'} from the list, a web address, an email address or a phone number.`
                  : 'A page address, web address, email address or phone number.')}
            </div>
          )}
          {/* Only a web address says anything about the site it goes to. */}
          {goes?.type === 'document' && (
            <SwitchRow
              checked={!!goes.open}
              onChange={(open) =>
                setLinkDraft({
                  ...link,
                  target: linkToTarget(documentMode(goes, open), pages),
                  edited: true,
                  error: undefined,
                  notice: undefined
                })
              }
              label={OPEN_FILE_LABEL}
            />
          )}
          {opensTab && (
            <SwitchRow
              checked={link.newTab}
              onChange={(newTab) => setLinkDraft({ ...link, newTab, error: undefined, notice: undefined })}
              label="Open in a new tab"
            />
          )}
          {/* What it tells search engines, folded under one line that says what is ticked, as the Inspector's link field has it. */}
          {typed?.type === 'url' && (
            <LinkRelDisclosure value={link.rel} onChange={(rel) => setLinkDraft({ ...link, rel, error: undefined, notice: undefined })} />
          )}
          {/* A web address's clicks can be counted in the site's analytics (text links to no document yet). */}
          {typed && countable(typed.type) && site && (
            <LinkCountControls
              value={link.count}
              live
              site={site}
              words={link.label}
              onChange={(count) => setLinkDraft({ ...link, count, error: undefined, notice: undefined })}
            />
          )}
          <div className="rich-link-actions">
            {link.existing && (
              <button type="button" className="btn btn-sm btn-ghost btn-danger rich-link-remove" onClick={unlink}>
                <Unlink aria-hidden="true" />
                Remove link
              </button>
            )}
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => closeLink(true)}>
              Cancel
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={applyLink}>
              Apply
            </button>
          </div>
        </div>
      )}
      {/* The live region stays mounted so a note is announced. A note says why a command did not run: guidance, not an error. */}
      <div className="field-hint rich-note" role="status">
        {note}
      </div>
    </div>
  );
}
