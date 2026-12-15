import { useEffect, useRef, useState } from 'react';
import { getState, selectChatDraft, setChatDraft } from '../../store';
import {
  TOKEN_GROUP_NAMES,
  attachEdit,
  attachmentWords,
  chipOpens,
  componentDetails,
  draftOffset,
  insertMention,
  mentionAtCaret,
  mentionMenuShows,
  mentionOptions,
  mentionQuery,
  shownDraft,
  shownOffset,
  swapMentionEdit,
  tokenSiblings,
  type ChipEdit,
  type MentionOption,
  type MentionQuery,
  type ShownMention
} from '../../lib/chatMentions';
import { ChipList, ChipValue, CodePreview, type ChipAnchor, type ChipRow } from './ChipPopover';
import { sizeToFit } from './layout';
import { slashMatches, type SlashCommand } from '../../lib/slashCommands';
import type { OpenProject, ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { MessageBox } from './useMessageBox';
import type { ConversationTree } from './useConversationTree';
import type { MessageTarget } from './messageTarget';

/** What typing in the message box does: the `@` and `/` menus, and the popover of a chip in the text. */
export function useBoxMenus(chat: {
  snap: OpenProject;
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  box: MessageBox;
  tree: ConversationTree;
  target: MessageTarget;
}) {
  const { snap } = chat;
  const {
    conversation,
    draft,
    images,
    textFiles,
    shots,
    attachedCopy,
    pageId,
    taRef,
    caret,
    setCaret,
    boxFocused,
    mentionShut,
    setMentionShut,
    mentionActive,
    setMentionActive,
    mentionListId,
    slashShut,
    setSlashShut,
    slashActive,
    setSlashActive,
    slashListId
  } = chat.state;
  const { msgs } = chat.model;
  const { waiting, asking, askingKey, setAnswerBox, answeredAt } = chat.run;
  const {
    composerText,
    menuPrefix,
    setMenuPrefix,
    boxDraft,
    mentionBox,
    dictationWriting,
    learner,
    caretAfterPick,
    mentionMemo,
    mentionThreads,
    threadsWanted
  } = chat.box;
  const { branched, turnBlocked, latestReply } = chat.tree;
  const { st, scope } = chat.target;

  /** What the composer held after the author's last edit of it (typing, a cut, the field's own Undo), or null before any. */
  const typedValue = useRef<string | null>(null);
  /** The conversation that edit was in: another's box holds no draft of its own to undo until it is edited. */
  const typedIn = useRef<string | undefined>(undefined);
  /** What the composer does with each change to its text: the answer to a waiting question, or the draft. */
  const typed = (box: HTMLTextAreaElement, input?: string) => {
    let edited = true;
    // The `/` menu an edit leaves starts at its first row: Enter never runs a row picked out over earlier words.
    setSlashActive({ key: '', i: 0 });
    if (asking && askingKey) setAnswerBox({ key: askingKey, text: box.value });
    else {
      // Editing the message that came back makes its next Enter a deliberate send.
      answeredAt.current = 0;
      const typedAt = box.selectionStart === box.selectionEnd ? box.selectionStart : null;
      const was = selectChatDraft(getState()) || menuPrefix;
      if (menuPrefix) setMenuPrefix('');
      const next = mentionBox.read(box.value, typedAt, was, input);
      // An edit by hand (dictation's own are told where it makes them): a correction of dictated words, perhaps.
      if (!dictationWriting.current)
        learner.typed(
          conversation?.id ?? '',
          shownDraft(was).text,
          next.shown.text,
          next.caret,
          input === 'historyUndo' || input === 'historyRedo'
        );
      // An Undo or Redo of words this draft never held leaves it as it was, and is no edit of it.
      edited = !next.kept;
      setChatDraft(conversation?.id, next.draft);
      const at = next.caret;
      if (next.shown.text !== box.value && at !== null) caretAfterPick.current = { text: next.shown.text, caret: at };
      setCaret(at);
      // An `@` put away with Escape stays away only while it is being typed after.
      if (mentionShut !== null && mentionQuery(next.draft, at === null ? null : draftOffset(next.shown, at))?.start !== mentionShut)
        setMentionShut(null);
    }
    if (edited) {
      typedValue.current = box.value;
      typedIn.current = conversation?.id;
    }
    sizeToFit(box);
  };

  /** The `@` being typed and the rows its menu offers, while the message box has focus and no question waits. */
  const typedMention: MentionQuery | null =
    !asking && conversation && boxFocused ? mentionQuery(boxDraft, caret === null ? null : draftOffset(mentionBox.shown, caret)) : null;
  // One put away with Escape is not searched for at all.
  const mention = typedMention && mentionShut !== typedMention.start ? typedMention : null;
  const mentionPage = scope.page?.id ?? pageId ?? null;
  threadsWanted.current = mention && conversation ? `${snap.workspaceKey}:${conversation.id}:${mention.start}` : null;
  const threads = mentionThreads && mentionThreads.key === threadsWanted.current ? mentionThreads.list : undefined;
  const mentionRows: MentionOption[] = (() => {
    if (!mention) return [];
    const m = mentionMemo.current;
    if (m.state === st && m.query === mention.query && m.pageId === mentionPage && m.text === composerText && m.threads === threads)
      return m.rows;
    const rows = mentionOptions(st, mention.query, {
      pageId: mentionPage,
      text: composerText,
      conversations: threads,
      conversationId: conversation?.id
    });
    mentionMemo.current = { state: st, query: mention.query, pageId: mentionPage, text: composerText, threads, rows };
    return rows;
  })();
  const mentionOpen = !!mention && mentionMenuShows(mention.query, mentionRows.length);
  // The conversations arriving can move their group to the front, so the highlighted row starts over (#5409).
  const mentionKey = mention ? `${mention.start}:${mention.query}:${threads ? 'c' : ''}` : '';
  const mentionAt = mentionActive.key === mentionKey ? Math.min(mentionActive.i, Math.max(0, mentionRows.length - 1)) : 0;
  const mentionOption = (i: number) => `${mentionListId}-o${i}`;
  /** Write the chosen item in place of the `@` being typed, as its token, shown by its name, with the caret after it. As the
   *  box's own edit where it can be, so the box's Undo takes it out again. */
  const pickMention = (row: MentionOption | undefined) => {
    if (!row || !mention || !conversation) return;
    const next = insertMention(boxDraft, mention, row.mention);
    answeredAt.current = 0;
    const before = mentionBox.shown;
    const after = shownDraft(next.text);
    const start = shownOffset(before, mention.start);
    const end = shownOffset(before, mention.end);
    const caretAt = shownOffset(after, next.caret);
    const edit = {
      start,
      end,
      shown: after.text.slice(start, after.text.length - (before.text.length - end)),
      draft: next.text.slice(mention.start, next.text.length - (boxDraft.length - mention.end))
    };
    const ta = taRef.current;
    if (ta && mentionBox.write(ta, edit)) {
      ta.setSelectionRange(caretAt, caretAt);
      setCaret(caretAt);
      return;
    }
    caretAfterPick.current = { text: after.text, caret: caretAt };
    setChatDraft(conversation.id, next.text);
    setCaret(caretAt);
  };

  /** The commands the `/` menu offers (#4542). A waiting question takes `/` as the start of an answer, so none then. */
  const canLeaveChat = !!(msgs.length || conversation?.named || images.length || shots.length || textFiles.length || attachedCopy);
  const slashTyped =
    !asking && !waiting && conversation
      ? slashMatches(boxDraft, {
          hasMessages: !!msgs.length,
          canLeave: canLeaveChat,
          canBranch: !!latestReply && !turnBlocked,
          canCompare: branched
        })
      : [];
  // Put away, it stays away only while what it was put away over is being typed after.
  const slashAway = !!slashShut && slashShut.conversationId === conversation?.id;
  if (slashAway && !draft.startsWith(slashShut.draft)) setSlashShut(null);
  const slashOpen = boxFocused && slashTyped.length > 0 && !(slashAway && draft.startsWith(slashShut.draft));
  const slashKey = `${conversation?.id}:${draft}`;
  const slashAt = slashActive.key === slashKey ? Math.min(slashActive.i, Math.max(0, slashTyped.length - 1)) : 0;
  const slashOption = (i: number) => `${slashListId}-o${i}`;
  const openShortcut = (prefix: '@' | '/') => {
    if (selectChatDraft(getState()) || !taRef.current) return;
    taRef.current.focus();
    setMentionShut(null);
    setSlashShut(null);
    setMentionActive({ key: '', i: 0 });
    setSlashActive({ key: '', i: 0 });
    caretAfterPick.current = { text: prefix, caret: 1 };
    setCaret(1);
    setMenuPrefix(prefix);
  };
  /** Write the command's whole name in place of what was typed of it, as the box's own edit so its Undo takes it back. */
  const completeCommand = ({ text }: SlashCommand) => {
    if (!conversation || draft === text) return;
    answeredAt.current = 0;
    const ta = taRef.current;
    if (ta && mentionBox.write(ta, { start: 0, end: mentionBox.shown.text.length, shown: text, draft: text })) {
      ta.setSelectionRange(text.length, text.length);
      setCaret(text.length);
      return;
    }
    caretAfterPick.current = { text, caret: text.length };
    setChatDraft(conversation.id, text);
    setCaret(text.length);
  };

  /**
   * The chip of the message whose popover is open (#4544): a design token's, to swap it, or a component's, to attach its
   * props, variants and slots. Held with the draft it was opened over, and put away once the draft is another.
   */
  const [chip, setChip] = useState<{
    conversationId: string;
    draft: string;
    start: number;
    anchor: ChipAnchor;
    /** The component prop whose value is being typed. */
    prop?: { key: string; label: string };
    /** A file or code chip's preview shown while the pointer rests on it (#4545): it takes no focus. */
    peek?: boolean;
  } | null>(null);
  /** Whether the message holds a chip that opens a popover, so the box says how to open it from the keys. */
  const chipKeys = mentionBox.shown.mentions.some((m) => chipOpens(m.mention));
  const chipAt =
    chip && !asking && conversation && chip.conversationId === conversation.id && chip.draft === draft
      ? (mentionBox.shown.mentions.find((m) => m.start === chip.start && chipOpens(m.mention)) ?? null)
      : null;
  /**
   * Open the popover of the chip at `caret` of the box: the one under `point` when a click put the caret there, else
   * the one the caret is at (Alt+Down). True when one opened.
   */
  const openChip = (caret: number, point?: { x: number; y: number }): boolean => {
    const ta = taRef.current;
    if (!ta || !conversation || asking || ta.readOnly || ta.value !== mentionBox.shown.text) return false;
    const rectsOf = (m: ShownMention) => [
      ...(ta.parentElement?.querySelector(`.composer-marks mark[data-start="${m.start}"]`)?.getClientRects() ?? [])
    ];
    let found: { m: ShownMention; r: DOMRect } | null = null;
    if (point) {
      for (const m of mentionBox.shown.mentions) {
        if (caret < m.start || caret > m.end || !chipOpens(m.mention)) continue;
        // The line of the chip that was pressed, for one that wraps.
        const r = rectsOf(m).find(
          (b) => point.x >= b.left - 1 && point.x <= b.right + 1 && point.y >= b.top - 1 && point.y <= b.bottom + 1
        );
        if (r) {
          found = { m, r };
          break;
        }
      }
    } else {
      const m = mentionAtCaret(mentionBox.shown, caret);
      const r = m && chipOpens(m.mention) ? rectsOf(m).at(-1) : undefined;
      if (m && r) found = { m, r };
    }
    if (!found) return false;
    const named = found.m.mention;
    // A chip naming a token or component no longer in the site has nothing to list.
    if (
      named.kind === 'token' ? !tokenSiblings(st, named.tokenId) : named.kind === 'component' && !componentDetails(st, named.definitionId)
    )
      return false;
    const { left, top, width, height } = found.r;
    setChip({ conversationId: conversation.id, draft, start: found.m.start, anchor: { left, top, width, height } });
    // An `@` being typed beside the chip stays put away when the cursor comes back, so Enter never writes it in.
    if (typedMention) setMentionShut(typedMention.start);
    return true;
  };
  /**
   * The preview of the file or code chip under the pointer (#4545), shown as it rests there and put away once it leaves:
   * never over a popover opened on purpose, nor while the message is being written in an input method.
   */
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (peekTimer.current && clearTimeout(peekTimer.current)), []);
  const peekChip = (point: { x: number; y: number } | null) => {
    if (peekTimer.current) clearTimeout(peekTimer.current);
    peekTimer.current = null;
    const ta = taRef.current;
    if (chip && !chip.peek) return;
    const hit =
      point && ta && conversation && !asking && ta.value === mentionBox.shown.text
        ? mentionBox.shown.mentions
            .filter((m) => m.mention.kind === 'file' || m.mention.kind === 'code')
            .flatMap((m) =>
              [...(ta.parentElement?.querySelector(`.composer-marks mark[data-start="${m.start}"]`)?.getClientRects() ?? [])]
                .filter((b) => point.x >= b.left && point.x <= b.right && point.y >= b.top && point.y <= b.bottom)
                .map((r) => ({ m, r }))
            )[0]
        : undefined;
    if (!hit) {
      if (chip?.peek) setChip(null);
      return;
    }
    if (chip?.peek && chip.start === hit.m.start) return;
    const { left, top, width, height } = hit.r;
    const opened = { conversationId: conversation!.id, draft, start: hit.m.start, anchor: { left, top, width, height }, peek: true };
    // As a tooltip waits before it shows; straight away when moving from one chip's preview to another's.
    if (chip?.peek) setChip(opened);
    else peekTimer.current = setTimeout(() => setChip((c) => (c && !c.peek ? c : opened)), 300);
  };
  /** Put the chip's popover away: with the cursor back in the message (`back`), or wherever a press outside put focus. */
  const closeChip = (back: boolean) => {
    setChip(null);
    if (back) taRef.current?.focus({ preventScroll: true });
  };
  /** Make a chip's edit as the box's own, so one Undo takes it out, with the cursor back in the message after it. */
  const chipEdit = (at: ShownMention, make: (m: ShownMention) => ChipEdit) => {
    const opened = chip;
    setChip(null);
    // Only the draft the popover was opened over, in its own conversation: never one shown since, however it reads.
    const now = getState();
    if (!conversation || !opened || now.conversation?.id !== opened.conversationId || conversation.id !== opened.conversationId) return;
    if (selectChatDraft(now) !== opened.draft || taRef.current?.readOnly) return;
    const ce = make(at);
    answeredAt.current = 0;
    const ta = taRef.current;
    if (ta) {
      ta.focus({ preventScroll: true });
      if (mentionBox.write(ta, ce.edit)) {
        ta.setSelectionRange(ce.caret, ce.caret);
        setCaret(ce.caret);
        return;
      }
    }
    caretAfterPick.current = { text: shownDraft(ce.draft).text, caret: ce.caret };
    setChatDraft(conversation.id, ce.draft);
    setCaret(ce.caret);
  };
  const chipPopover = (() => {
    if (!chip || !chipAt) return null;
    const m = chipAt.mention;
    if (m.kind === 'file' || m.kind === 'code')
      return (
        <CodePreview
          key={`code:${chip.start}:${chip.peek ? 'peek' : 'open'}`}
          anchor={chip.anchor}
          box={taRef.current}
          mention={m}
          peek={!!chip.peek}
          onClose={closeChip}
        />
      );
    if (m.kind === 'token') {
      const siblings = tokenSiblings(st, m.tokenId);
      if (!siblings) return null;
      const kind = TOKEN_GROUP_NAMES[siblings.group] ?? 'Design';
      return (
        <ChipList
          key={`token:${chip.start}`}
          anchor={chip.anchor}
          box={taRef.current}
          label={`${kind} tokens`}
          rows={siblings.rows.map((r) => ({ ...r, current: r.mention.kind === 'token' && r.mention.tokenId === m.tokenId }))}
          empty="No tokens match"
          onClose={closeChip}
          onPick={(row) => {
            const next = siblings.rows.find((r) => r.key === row.key)?.mention;
            if (!next || row.current) return closeChip(true);
            chipEdit(chipAt, (at) => swapMentionEdit(draft, at, next));
          }}
        />
      );
    }
    if (m.kind !== 'component') return null;
    const details = componentDetails(st, m.definitionId);
    if (!details) return null;
    const attach = (words: string) => chipEdit(chipAt, (at) => attachEdit(draft, mentionBox.shown, at, words));
    // A prop the component no longer has is not offered: its list is, as it is now.
    const prop = chip.prop && details.props.find((p) => p.key === chip.prop?.key);
    if (prop) {
      return (
        <ChipValue
          key={`prop:${chip.start}:${prop.key}`}
          anchor={chip.anchor}
          label={`${prop.label} value`}
          onClose={closeChip}
          onBack={() => setChip({ ...chip, prop: undefined })}
          box={taRef.current}
          onAttach={(value) => attach(attachmentWords({ kind: 'prop', key: prop.key, value }))}
        />
      );
    }
    const rows: ChipRow[] = [
      ...details.props.map((p) => ({ key: `prop:${p.key}`, label: p.label, detail: p.type, group: 'Props' })),
      ...details.variants.map((v) => ({
        key: `variant:${v.axis}:${v.option}`,
        label: `${v.axisLabel}: ${v.label}`,
        ...(v.isDefault ? { detail: 'Default' } : {}),
        group: 'Variants'
      })),
      ...details.slots.map((sl) => ({ key: `slot:${sl.key}`, label: sl.label, group: 'Slots' }))
    ];
    return (
      <ChipList
        key={`component:${chip.start}`}
        anchor={chip.anchor}
        box={taRef.current}
        label={`${details.name}: attach a prop, variant or slot`}
        rows={rows}
        empty={rows.length ? 'Nothing matches' : `${details.name} has no props, variants or slots`}
        onClose={closeChip}
        onPick={(row) => {
          const prop = details.props.find((p) => row.key === `prop:${p.key}`);
          if (prop) return setChip({ ...chip, prop: { key: prop.key, label: prop.label } });
          const v = details.variants.find((x) => row.key === `variant:${x.axis}:${x.option}`);
          if (v) return attach(attachmentWords({ kind: 'variant', key: v.axis, value: v.option }));
          const sl = details.slots.find((x) => row.key === `slot:${x.key}`);
          if (sl) attach(attachmentWords({ kind: 'slot', key: sl.key }));
        }}
      />
    );
  })();
  // A popover with nothing to show (its chip, token or component gone) is put away for good, never shown again when it comes back.
  const chipShows = !!chipPopover;
  useEffect(() => {
    if (chip && !chipShows) setChip(null);
  }, [chip, chipShows]);

  return {
    typedValue,
    typedIn,
    typed,
    mention,
    mentionRows,
    mentionOpen,
    mentionKey,
    mentionAt,
    mentionOption,
    pickMention,
    canLeaveChat,
    slashTyped,
    slashOpen,
    slashKey,
    slashAt,
    slashOption,
    openShortcut,
    completeCommand,
    chipKeys,
    openChip,
    peekChip,
    chipPopover
  };
}

export type BoxMenus = ReturnType<typeof useBoxMenus>;
