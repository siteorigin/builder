import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ClipboardEvent,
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
import { setChatDraft } from '../../store';
import { mentionSpans } from '@shared/chat-mentions';
import { openMenus } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';

/** What each kind of item an `@` names is called, for a chip's tooltip and a screen reader. */
const MENTION_KIND_NAMES: Record<MentionOption['mention']['kind'], string> = {
  page: 'Page',
  section: 'Section',
  component: 'Component',
  collection: 'Collection',
  entry: 'Entry',
  asset: 'Image or document'
};

/** A sent message's words, with each item it names with `@` (#1999) shown as a chip of its name rather than its token. */
export function MentionedText({ text }: { text: string }) {
  const spans = mentionSpans(text);
  if (!spans.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  spans.forEach((s, i) => {
    if (s.start > at) out.push(text.slice(at, s.start));
    const kind = MENTION_KIND_NAMES[s.mention.kind];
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
          No pages, sections, components, entries or assets match “{query}”
        </div>
      ) : (
        <div role="listbox" id={id} aria-label="Mention a page, section, component, entry or asset">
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
                    className={`menu-item mention-row${i === active ? ' focused' : ''}`}
                    onMouseMove={() => i !== active && onHover(i)}
                    onClick={() => onPick(r)}
                  >
                    <span className="grow">{r.label}</span>
                    {r.detail && <span className="hint">{r.detail}</span>}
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
/** The most drafts the box keeps for its Undo and Redo to bring back. */
const STEPS = 100;

/**
 * The composer's box with each mention of the draft shown by its name (#4187): what the box shows, and the handlers
 * that read each edit of it back onto the draft. A mention chosen from the menu goes in as an edit of the box's own,
 * so its Undo takes the mention out and Redo puts it back; Backspace or Delete into a mention takes it out whole; a copy
 * keeps the mentions it holds for a paste back into the box; and the box's Undo and Redo bring back the draft that
 * showed as the text they bring back, mentions and all.
 */
export function useMentionBox(draft: string, conversationId: string | null | undefined) {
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
  const steps = useRef<{ conversationId: string | null | undefined; drafts: string[]; at: number }>({
    conversationId: undefined,
    drafts: [],
    at: -1
  });

  /** The box's history from `prev`, the draft it holds now. */
  const history = (prev: string) => {
    const h = steps.current;
    if (h.conversationId !== conversationId || h.drafts[h.at] !== prev) {
      h.conversationId = conversationId;
      h.drafts = [prev];
      h.at = 0;
    }
    return h;
  };
  /** A new draft after the one held now, which ends any Redo past it. */
  const took = (prev: string, next: string) => {
    const h = history(prev);
    if (next === prev) return;
    h.drafts = [...h.drafts.slice(Math.max(0, h.at + 2 - STEPS), h.at + 1), next];
    h.at = h.drafts.length - 1;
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
  ): { draft: string; shown: ShownDraft; caret: number | null } => {
    const k = known.current;
    known.current = null;
    const h = history(prev);
    const step = input === 'historyUndo' ? -1 : input === 'historyRedo' ? 1 : 0;
    for (let i = h.at + step; step && i >= 0 && i < h.drafts.length; i += step) {
      const s = shownDraft(h.drafts[i]);
      if (s.text !== value) continue;
      h.at = i;
      return { draft: h.drafts[i], shown: s, caret };
    }
    const next = editedDraft(prev, value, { caret, known: k });
    took(prev, next.draft);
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
    /** Backspace or Delete into a mention selects it first, so the key takes it out whole. */
    keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
      known.current = null;
      const box = e.currentTarget;
      if ((e.key !== 'Backspace' && e.key !== 'Delete') || e.metaKey || isImeComposing(e)) return;
      if (box.selectionStart !== box.selectionEnd || box.value !== shown.text) return;
      const whole = wholeMentionAt(shown, box.selectionStart, e.key === 'Backspace');
      if (whole) box.setSelectionRange(whole.start, whole.end);
    },
    /** A copy or cut of words holding a mention carries its token beside them, for a paste back into the box. */
    copy(e: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) {
      const box = e.currentTarget;
      const { selectionStart: start, selectionEnd: end } = box;
      if (box.value !== shown.text || !shown.mentions.some((m) => m.start >= start && m.end <= end)) return;
      e.preventDefault();
      e.clipboardData.setData('text/plain', shown.text.slice(start, end));
      e.clipboardData.setData(DRAFT_TYPE, draftBetween(draft, shown, start, end));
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
      const words = e.clipboardData.getData(DRAFT_TYPE);
      known.current = {
        start: box.selectionStart,
        end: box.selectionEnd,
        shown: plain,
        draft: words && shownDraft(words).text === plain ? words : plain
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
 */
export function MentionMarks({ shown, box }: { shown: ShownDraft; box: RefObject<HTMLTextAreaElement | null> }) {
  const layer = useRef<HTMLDivElement>(null);
  /** The box's width without its scroll bar, and where it is scrolled to. */
  const follow = () => {
    const ta = box.current;
    const el = layer.current;
    if (!ta || !el) return;
    el.style.width = `${ta.clientWidth}px`;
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
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of shown.mentions) {
    if (m.start > at) out.push(shown.text.slice(at, m.start));
    out.push(<mark key={m.start}>{shown.text.slice(m.start, m.end)}</mark>);
    at = m.end;
  }
  out.push(shown.text.slice(at));
  return (
    <div className="composer-marks" aria-hidden="true">
      <div ref={layer}>{out}</div>
    </div>
  );
}
