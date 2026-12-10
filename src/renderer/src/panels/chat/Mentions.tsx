import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CompositionEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject
} from 'react';
import {
  draftBetween,
  editedDraft,
  shownDraft,
  shownOffset,
  wholeMentionAt,
  type KnownEdit,
  type MentionOption,
  type ShownDraft
} from '../../lib/chatMentions';
import { isImeComposing } from '../../lib/ime';
import { api, setChatDraft } from '../../store';
import { mentionSpans } from '@shared/chat-mentions';
import { openMenus } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import { sizeToFit } from './layout';
import { CodePreview, codeChipSaid, TokenSwatch, type ChipAnchor, type CodeChipMention } from './ChipPopover';

/** How long the pointer rests on a code chip before its preview shows, as a tooltip waits. */
const PEEK_DELAY = 300;

/**
 * A file or code chip of a sent message (#4545): a button by its name, whose preview shows the file's path and the
 * code as it was sent, while the pointer rests on it, and to scroll through and read when it is pressed.
 */
function CodeChip({ mention }: { mention: CodeChipMention }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<{ anchor: ChipAnchor; peek: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Whether the preview was open, read when a press on the chip begins: the press outside it puts it away first. */
  const wasOpen = useRef(false);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  const anchor = (): ChipAnchor | null => {
    const r = ref.current?.getClientRects()[0];
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
  };
  const said = codeChipSaid(mention);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`mention-chip ${mention.kind}`}
        aria-haspopup="dialog"
        aria-expanded={!!open && !open.peek}
        aria-label={`${mention.kind === 'code' ? 'Code' : 'File'}: ${said}`}
        onPointerDown={() => (wasOpen.current = !!open && !open.peek)}
        onClick={() => {
          stop();
          // A press on the chip of an open preview puts it away, as a press outside it does: never open again.
          if (wasOpen.current) return void (wasOpen.current = false);
          const a = anchor();
          setOpen(a ? { anchor: a, peek: false } : null);
        }}
        onMouseEnter={() => {
          stop();
          if (open) return;
          timer.current = setTimeout(() => {
            const a = anchor();
            if (a) setOpen({ anchor: a, peek: true });
          }, PEEK_DELAY);
        }}
        onMouseLeave={() => {
          stop();
          setOpen((o) => (o?.peek ? null : o));
        }}
      >
        @{mention.label}
      </button>
      {open && (
        <CodePreview
          anchor={open.anchor}
          box={null}
          mention={mention}
          peek={open.peek}
          onClose={(back) => {
            setOpen(null);
            if (back) ref.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

/** What each kind of item an `@` names is called, for a chip's tooltip and a screen reader. */
const MENTION_KIND_NAMES: Record<MentionOption['mention']['kind'], string> = {
  page: 'Page',
  section: 'Section',
  component: 'Component',
  collection: 'Collection',
  entry: 'Entry',
  asset: 'Image or document',
  token: 'Design token',
  file: 'File',
  code: 'Code',
  conversation: 'Conversation'
};

/**
 * What a conversation chip of a sent message does when pressed (#5174): opens that conversation, or brings the author
 * back to the message box when it is the one open. Absent outside the chat, where the chip is only its name.
 */
export const OpenConversationContext = createContext<((id: string) => void) | null>(null);

/** A conversation chip of a sent message (#5174): a button that opens that conversation, a branch the message named. */
function ConversationChip({ mention }: { mention: Extract<MentionOption['mention'], { kind: 'conversation' }> }) {
  const open = useContext(OpenConversationContext);
  if (!open)
    return (
      <span className="mention-chip conversation">
        @{mention.label}
        <span className="sr-only"> (conversation)</span>
      </span>
    );
  return (
    <Tooltip label="Open this conversation">
      <button
        type="button"
        className="mention-chip conversation"
        aria-label={`Conversation: ${mention.label}. Open it`}
        onClick={() => open(mention.conversationId)}
      >
        @{mention.label}
      </button>
    </Tooltip>
  );
}

/** A sent message's words, with each item it names with `@` (#1999) shown as a chip of its name rather than its token. */
export function MentionedText({ text }: { text: string }) {
  const spans = mentionSpans(text);
  if (!spans.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  spans.forEach((s, i) => {
    if (s.start > at) out.push(text.slice(at, s.start));
    const kind = MENTION_KIND_NAMES[s.mention.kind];
    if (s.mention.kind === 'file' || s.mention.kind === 'code') {
      out.push(<CodeChip key={i} mention={s.mention} />);
      at = s.end;
      return;
    }
    if (s.mention.kind === 'conversation') {
      out.push(<ConversationChip key={i} mention={s.mention} />);
      at = s.end;
      return;
    }
    out.push(
      <Tooltip key={i} label={kind}>
        <span className="mention-chip">
          @{s.mention.label}
          <span className="sr-only"> ({kind.toLowerCase()})</span>
        </span>
      </Tooltip>
    );
    at = s.end;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/**
 * The `@` menu over the composer (#1999): the project's items that match what is typed after the `@`, under a heading
 * for each kind. The cursor stays in the message: its arrows highlight a row, and Enter, Tab or a click writes it in.
 * While it is open the editor's shortcuts stay out of the way, as for any menu.
 */
export function MentionMenu({
  id,
  query,
  rows,
  active,
  optionId,
  onHover,
  onPick
}: {
  id: string;
  query: string;
  rows: MentionOption[];
  active: number;
  optionId: (i: number) => string;
  onHover: (i: number) => void;
  onPick: (row: MentionOption) => void;
}) {
  useEffect(() => {
    openMenus.count++;
    return () => {
      openMenus.count--;
    };
  }, []);
  useEffect(() => {
    document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  }, [active, optionId, rows.length]);
  const groups: Array<{ name: string; from: number; rows: MentionOption[] }> = [];
  rows.forEach((r, i) => {
    const last = groups.at(-1);
    if (last && last.name === r.group) last.rows.push(r);
    else groups.push({ name: r.group, from: i, rows: [r] });
  });
  return (
    // Pressing in it never takes the cursor out of the message.
    <div className="menu mention-menu" onMouseDown={(e) => e.preventDefault()}>
      {rows.length === 0 ? (
        <div className="mention-empty" role="status">
          No pages, sections, components, entries, assets, design tokens or conversations match “{query}”
        </div>
      ) : (
        <div role="listbox" id={id} aria-label="Mention a page, section, component, entry, asset, design token or conversation">
          {groups.map((g) => (
            <div key={g.name} role="group" aria-labelledby={`${id}-${g.from}-h`}>
              <div id={`${id}-${g.from}-h`} role="presentation" className="menu-label">
                {g.name}
              </div>
              {g.rows.map((r, j) => {
                const i = g.from + j;
                return (
                  <div
                    key={r.key}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    className={`menu-item mention-row${r.mention.kind === 'conversation' ? ' described' : ''}${i === active ? ' focused' : ''}`}
                    onMouseMove={() => i !== active && onHover(i)}
                    onClick={() => onPick(r)}
                  >
                    {r.swatch !== undefined && <TokenSwatch color={r.swatch} />}
                    {r.mention.kind === 'conversation' ? (
                      // A conversation's name is what the author matches: it keeps its line, and how it is related and
                      // what its design changed go under it rather than cutting it short (#5180).
                      <span className="menu-text">
                        <span>{r.label}</span>
                        {r.detail && <span className="menu-desc">{r.detail}</span>}
                      </span>
                    ) : (
                      <>
                        <span className="grow">{r.label}</span>
                        {r.detail && <span className="hint">{r.detail}</span>}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The clipboard type a copy from the composer carries its mentions in, beside the plain words, for a paste back into it. */
const DRAFT_TYPE = 'application/x-siteorigin-chat-draft';

/** The draft words a copy from the composer carried, when it was copied in this project; null otherwise. */
function copiedDraft(data: string, project: string | null | undefined): string | null {
  try {
    const v = JSON.parse(data) as unknown;
    if (!v || typeof v !== 'object') return null;
    const r = v as { project?: unknown; draft?: unknown };
    return typeof r.draft === 'string' && r.project === (project ?? null) ? r.draft : null;
  } catch {
    return null;
  }
}
/** The most drafts the box keeps for its Undo and Redo to bring back, and the most text they hold between them: typing
 *  the box undoes as one step is a draft a letter, so it keeps far more than the box's own steps. */
// More than the browser's own Undo keeps (1,000 steps), so its oldest Undo still lands on a step of the box's.
const STEPS = 2000;
const STEP_TEXT = 2_000_000;
const KEPT = 100;

/** A fingerprint of the words a box shows: what a step past the text budget keeps of its draft. */
function fingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}:${h >>> 0}`;
}

/** A step of the box's: the draft it left, or once that is past the text budget, only a fingerprint of its words. */
type Step = { draft: string } | { draft: null; words: string };

/**
 * The composer's box with each mention of the draft shown by its name (#4187): what the box shows, and the handlers
 * that read each edit of it back onto the draft. A mention chosen from the menu goes in as an edit of the box's own,
 * so its Undo takes the mention out and Redo puts it back; Backspace or Delete into a mention takes it out whole; a copy
 * keeps the mentions it holds for a paste back into the box; and the box's Undo and Redo bring back the draft that
 * showed as the text they bring back, mentions and all.
 */
export function useMentionBox(draft: string, conversationId: string | null | undefined, project: string | null | undefined) {
  const shown = useMemo(() => shownDraft(draft), [draft]);
  /** An edit the box is about to make whose words are known: a mention chosen, or one pasted. */
  const known = useRef<KnownEdit | null>(null);
  /**
   * The drafts the box has held, in order, since its text was last set from elsewhere (a message sent, recalled or
   * put back, which the box's own Undo never goes back past), and which of them it holds now. Undo looks back from there
   * for the nearest draft that showed as the text it brings back, and Redo forward: by place, so two drafts that read
   * the same (one mention put over another of its name) stay apart, and by text, so letters the box undoes as one step
   * are passed over together.
   */
  /** The steps the box's own edits took, in order, and the one it holds now: a native Undo or Redo of the box's own
   *  words lands on one of them by position, and any other is not this draft's. */
  const steps = useRef<{ conversationId: string | null | undefined; list: Step[]; at: number }>({
    conversationId: undefined,
    list: [],
    at: -1
  });
  /**
   * Words being composed with an input method: the draft and the box's text when it began, and the stretch it replaces.
   * Each step of it is read as that stretch rewritten, never by where its letters happen to match a name beside it.
   */
  const composing = useRef<{
    conversationId: string | null | undefined;
    /** The draft the last step of it left: an edit of any other is not the composition's. */
    last: string;
    /** Whether it has taken its step yet: the box undoes a composition whole, so every later read replaces that one. */
    took: boolean;
    draft: string;
    shown: string;
    start: number;
    end: number;
  } | null>(null);

  /** The box's history from `prev`, the draft it holds now. */
  const history = (prev: string) => {
    const h = steps.current;
    if (h.conversationId !== conversationId || h.list[h.at]?.draft !== prev) {
      h.conversationId = conversationId;
      h.list = [{ draft: prev }];
      h.at = 0;
    }
    return h;
  };
  /** Keep the history within its budget: the KEPT steps nearest the one held now keep their drafts whatever their
   *  length, and past the budget the others keep only their words' fingerprint. */
  const trim = (h: typeof steps.current) => {
    if (h.list.length > STEPS) {
      const cut = Math.min(h.list.length - STEPS, h.at);
      h.list = h.list.slice(cut);
      h.at -= cut;
    }
    // Outward from the step held now, as Undo and Redo reach them: the nearest KEPT keep their drafts.
    let text = 0;
    for (let r = 0, n = 0; r < h.list.length; r++)
      for (const i of r ? [h.at + r, h.at - r] : [h.at]) {
        const d = h.list[i]?.draft;
        if (d === undefined) continue;
        n += 1;
        if (d === null) continue;
        if (n > KEPT && text + d.length > STEP_TEXT) h.list[i] = { draft: null, words: fingerprint(shownDraft(d).text) };
        else text += d.length;
      }
  };
  /** A step of the box's after the one held now (one that left the draft as it was too, as the box keeps it), which
   *  ends any Redo past it. */
  const took = (h: typeof steps.current, next: string) => {
    h.list = [...h.list.slice(0, h.at + 1), { draft: next }];
    h.at = h.list.length - 1;
    trim(h);
  };

  /**
   * The draft once the box reads `value` after an edit (`input` being the edit's kind, as its input event names it, and
   * the draft being `prev` before it), what the box shows for it, and where its caret goes. The box shows `value` unless
   * the edit wrote a token out in full (typed or pasted), which then shows by its name too.
   */
  const read = (
    value: string,
    caret: number | null,
    prev: string,
    input?: string
  ): { draft: string; shown: ShownDraft; caret: number | null; kept?: true } => {
    const k = known.current;
    known.current = null;
    const h = history(prev);
    const step = input === 'historyUndo' ? -1 : input === 'historyRedo' ? 1 : 0;
    if (step) {
      let words: string | undefined;
      for (let i = h.at + step; i >= 0 && i < h.list.length; i += step) {
        const d = h.list[i];
        if (d.draft !== null) {
          const s = shownDraft(d.draft);
          if (s.text !== value) continue;
          h.at = i;
          return { draft: d.draft, shown: s, caret };
        }
        if (d.words !== (words ??= fingerprint(value))) continue;
        // A step kept only by its words: they are read onto the draft held now, and that draft is the step's again.
        const back = editedDraft(prev, value, { caret });
        h.list[i] = { draft: back.draft };
        h.at = i;
        trim(h);
        const s = shownDraft(back.draft);
        return { draft: back.draft, shown: s, caret: s.text === value ? caret : shownOffset(s, back.caret) };
      }
      // Words this box never held for this draft: another conversation's, or from before it was set from elsewhere. The
      // draft stays as it is, and the box goes back to showing it.
      return { draft: prev, shown: shownDraft(prev), caret: null, kept: true };
    }
    // Only the composition's own input is read against the stretch it began over.
    const anchor = composing.current;
    const c =
      anchor && input === 'insertCompositionText' && anchor.conversationId === conversationId && anchor.last === prev ? anchor : null;
    const tail = c ? c.shown.length - c.end : 0;
    const composed =
      !k && c && value.length >= c.start + tail && value.startsWith(c.shown.slice(0, c.start)) && value.endsWith(c.shown.slice(c.end))
        ? value.slice(c.start, value.length - tail)
        : null;
    const next =
      c && composed !== null
        ? editedDraft(c.draft, value, { known: { start: c.start, end: c.end, shown: composed, draft: composed } })
        : editedDraft(prev, value, { caret, known: k });
    if (c && composed !== null) {
      // The box undoes a composition as one step, so it is one here too: each read replaces the step the first one took.
      if (c.took && h.at > 0 && h.list[h.at - 1].draft !== null) {
        h.list.length = h.at;
        h.at -= 1;
      }
      c.took = true;
      c.last = next.draft;
    } else {
      // Any other edit is the box's own, and after it the stretch the composition began over says nothing.
      composing.current = null;
    }
    took(h, next.draft);
    const s = shownDraft(next.draft);
    return { draft: next.draft, shown: s, caret: s.text === value ? caret : shownOffset(s, next.caret) };
  };

  /**
   * Make an edit in the box as the box's own (so Undo and Redo take it out and put it back), its words known. False when
   * the box cannot take it so, and the draft is to be set instead.
   */
  const write = (box: HTMLTextAreaElement, edit: KnownEdit): boolean => {
    if (document.activeElement !== box || box.readOnly || box.value !== shown.text) return false;
    const want = box.value.slice(0, edit.start) + edit.shown + box.value.slice(edit.end);
    known.current = edit;
    box.setSelectionRange(edit.start, edit.end);
    let done = false;
    try {
      done = document.execCommand(edit.shown ? 'insertText' : 'delete', false, edit.shown);
    } catch {
      done = false;
    }
    known.current = null;
    return done && box.value === want;
  };

  return {
    shown,
    read,
    write,
    /**
     * Backspace or Delete into a mention selects it first, so the key takes it out whole: plain, or a word at a time
     * (Option on a Mac, Ctrl elsewhere). Never Shift+Delete, which cuts on Windows and Linux, or Alt+Backspace there,
     * which undoes.
     */
    keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
      known.current = null;
      if (isImeComposing(e)) return;
      composing.current = null;
      const box = e.currentTarget;
      const back = e.key === 'Backspace';
      if ((!back && e.key !== 'Delete') || e.metaKey || (!back && e.shiftKey) || (e.altKey && api.platform !== 'darwin')) return;
      if (box.selectionStart !== box.selectionEnd || box.value !== shown.text) return;
      const whole = wholeMentionAt(shown, box.selectionStart, back);
      if (whole) box.setSelectionRange(whole.start, whole.end);
    },
    /** Input method words begin over what is selected (or at the caret). */
    compositionStart(e: CompositionEvent<HTMLTextAreaElement>) {
      const box = e.currentTarget;
      composing.current =
        box.value === shown.text
          ? { conversationId, last: draft, took: false, draft, shown: shown.text, start: box.selectionStart, end: box.selectionEnd }
          : null;
    },
    /** The composition ends with its last words read, and the edits after it are the box's own again. */
    compositionEnd() {
      composing.current = null;
    },
    /** A copy or cut of words holding a mention carries its token beside them, for a paste back into the box: with the
     *  project it names items in, so a paste into another project's composer never points at an item of its own. */
    copy(e: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) {
      const box = e.currentTarget;
      const { selectionStart: start, selectionEnd: end } = box;
      if (box.value !== shown.text || !shown.mentions.some((m) => m.start >= start && m.end <= end)) return;
      e.preventDefault();
      e.clipboardData.setData('text/plain', shown.text.slice(start, end));
      e.clipboardData.setData(DRAFT_TYPE, JSON.stringify({ project: project ?? null, draft: draftBetween(draft, shown, start, end) }));
      if (!cut || box.readOnly) return;
      const edit = { start, end, shown: '', draft: '' };
      if (!write(box, edit))
        setChatDraft(conversationId, editedDraft(draft, shown.text.slice(0, start) + shown.text.slice(end), { known: edit }).draft);
    },
    /**
     * A paste replaces what is selected with exactly its words: words copied from the box with their mentions go back in
     * with them, and any other words go in as plain words, a mention they are pasted over going with what they replace.
     */
    paste(e: ClipboardEvent<HTMLTextAreaElement>) {
      const box = e.currentTarget;
      // As the box takes them: its line breaks are always a single newline.
      const plain = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
      if (!plain || box.readOnly || box.value !== shown.text) return;
      const words = copiedDraft(e.clipboardData.getData(DRAFT_TYPE), project);
      known.current = {
        start: box.selectionStart,
        end: box.selectionEnd,
        shown: plain,
        draft: words !== null && shownDraft(words).text === plain ? words : plain
      };
    },
    /**
     * An edit that leaves the box's words as they were (a mention pasted over another of its name, plain words pasted
     * over a mention that read the same, or the Undo and Redo of those), which React never reports as a change.
     */
    input(e: FormEvent<HTMLTextAreaElement>) {
      const box = e.currentTarget;
      if (box.value !== shown.text) return;
      const at = box.selectionStart === box.selectionEnd ? box.selectionStart : null;
      const next = read(box.value, at, draft, (e.nativeEvent as Partial<InputEvent>).inputType);
      if (next.draft !== draft) setChatDraft(conversationId, next.draft);
    }
  };
}

/**
 * The chips under the composer's words (#4187): a layer laid out as the box is, behind its text, that marks each
 * mention the draft holds, so one an edit has broken shows as the plain words it now is. The box's own text is what is
 * read and selected; this layer is only paint, and a screen reader never meets it.
 *
 * While dictation shows what is being said (#4536), `interim` at its place in the box's text, the layer paints the
 * box's words too, with the interim words between them in a dim italic, and the box (its text made clear by Chat)
 * keeps only its caret and selection. The interim words are never in the box: not in its text, its Undo or a message.
 */
export function MentionMarks({
  shown,
  box,
  interim = null
}: {
  shown: ShownDraft;
  box: RefObject<HTMLTextAreaElement | null>;
  interim?: { at: number; text: string } | null;
}) {
  const layer = useRef<HTMLDivElement>(null);
  /** The box's width without its scroll bar, and where it is scrolled to. */
  const follow = () => {
    const ta = box.current;
    const el = layer.current;
    if (!ta || !el) return;
    // Fractional, as the box lays its words out; less any scroll bar beside them.
    el.style.width = `${ta.getBoundingClientRect().width - (ta.offsetWidth - ta.clientWidth)}px`;
    el.style.transform = `translateY(${-ta.scrollTop}px)`;
  };
  // After each change of the words, and as the box scrolls or changes size.
  useLayoutEffect(follow);
  useLayoutEffect(() => {
    const ta = box.current;
    if (!ta) return;
    const on = () => follow();
    ta.addEventListener('scroll', on, { passive: true });
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(on);
    watch?.observe(ta);
    return () => {
      ta.removeEventListener('scroll', on);
      watch?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `follow` reads only refs
  }, [box]);
  // The interim words can need more lines than the box's own: it grows for them (to its cap), and back once they go,
  // the layer going with them too.
  const interimText = interim?.text ?? '';
  const grown = useRef(false);
  useLayoutEffect(() => {
    const ta = box.current;
    const el = layer.current;
    if (!ta || !el) return;
    if (grown.current) sizeToFit(ta);
    grown.current = false;
    if (!interimText) return;
    const cap = parseFloat(getComputedStyle(ta).maxHeight) || 240;
    const need = el.offsetHeight + (ta.offsetHeight - ta.clientHeight);
    if (need > ta.offsetHeight) {
      ta.style.height = `${Math.min(cap, need)}px`;
      grown.current = true;
      follow();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `follow` reads only refs
  }, [box, interimText, interim?.at]);
  useLayoutEffect(
    () => () => {
      if (grown.current && box.current) sizeToFit(box.current);
    },
    [box]
  );
  // Where the interim words go: never inside a mention, which shows as one name.
  const place = interim ? (shown.mentions.find((m) => interim.at > m.start && interim.at < m.end)?.end ?? interim.at) : -1;
  const text = shown.text;
  const segments: Array<{ start: number; end: number; mark: boolean }> = [];
  let at = 0;
  for (const m of shown.mentions) {
    if (m.start > at) segments.push({ start: at, end: m.start, mark: false });
    segments.push({ start: m.start, end: m.end, mark: true });
    at = m.end;
  }
  segments.push({ start: at, end: text.length, mark: false });
  const out: ReactNode[] = [];
  let placed = !interim;
  const em = () => (
    <em key="interim" className="composer-interim">
      {interimText}
    </em>
  );
  for (const seg of segments) {
    if (!placed && place <= seg.start) {
      out.push(em());
      placed = true;
    }
    if (seg.mark)
      out.push(
        <mark key={seg.start} data-start={seg.start}>
          {text.slice(seg.start, seg.end)}
        </mark>
      );
    else if (!placed && place < seg.end) {
      out.push(text.slice(seg.start, place), em(), text.slice(place, seg.end));
      placed = true;
    } else out.push(text.slice(seg.start, seg.end));
  }
  if (!placed) out.push(em());
  return (
    <div className={`composer-marks${interim ? ' painted' : ''}`} aria-hidden="true">
      <div ref={layer}>{out}</div>
    </div>
  );
}
