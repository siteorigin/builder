import './ReviewInbox.css';
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject
} from 'react';
import { flushSync } from 'react-dom';
import { Check, Inbox, Maximize2, MessageSquareText, Minimize2, X } from 'lucide-react';
import { linkText, type BlockDiff, type BlockNote, type ItemDiff, type TextOp, type ValueDiff } from '@shared/editorial/diff';
import { blockRuns, runText, type Block } from '@shared/editorial/runs';
import type { ContributorsResult, GrantRole } from '@shared/editorial/management';
import { TEXT_MAX } from '@shared/editorial/content';
import type {
  DiffRow,
  OwnerAction,
  PlaceChoice,
  ReviewDecisionResult,
  ReviewDetail,
  ReviewInbox,
  ReviewPlace,
  ReviewRef,
  ReviewThread,
  RoundState
} from '@shared/editorial/review';
import { api, confirmDialog, getState, setState, toast, useStore } from '../store';
import { Facts, Modal, Segmented, Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';

/**
 * The Review Inbox (#4345): what contributors sent through their links, thread by thread, each round compared with the
 * project as approving would leave it, for the owner to accept as a draft, approve, reject or send back with notes.
 * Where the owner and the writer both changed a place since the writer started, the owner chooses which stays; a
 * choice holds only while the place holds what it was made against, so a place changed again is asked about again.
 * Opened from the badges Content and Pages show while work waits.
 */

const ROLE_LABELS: Record<GrantRole, string> = { contributor: 'Contributor', author: 'Author', editor: 'Editor' };
const STATE_WORDS: Record<RoundState, { label: string; tone: string }> = {
  waiting: { label: 'Waiting for you', tone: '' },
  'accepted-draft': { label: 'Accepted, not yet approved', tone: 'amber' },
  approved: { label: 'Approved', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' },
  'changes-requested': { label: 'Sent back for changes', tone: '' },
  superseded: { label: 'Replaced by a later version', tone: '' }
};
const RECOMMEND_WORDS: Record<string, string> = {
  accept: 'recommends approving it',
  reject: 'recommends rejecting it',
  'request-changes': 'asked the writer for changes'
};
const when = (at: number) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** What a request answered, or null and a toast saying why it was refused. */
async function ask<T>(request: Promise<ContributorsResult<T>>): Promise<T | null> {
  let r: ContributorsResult<T>;
  try {
    r = await request;
  } catch (e) {
    r = { ok: false, message: (e as Error).message };
  }
  if (r.ok === true) return r.value;
  toast(r.message, 'error');
  return null;
}

// ---------------------------------------------------------------------------
// The inbox's list, shared by the badges and the dialog
// ---------------------------------------------------------------------------

let held: { opening: string; inbox: ReviewInbox } | null = null;
const readers = new Set<() => void>();
const users = new Map<string, number>();
let listening: (() => void) | null = null;
/** The request out for each opening's inbox, and whether it is to be asked again once it answers. */
const asking = new Map<string, { again: boolean }>();

/** Ask the main process for the inbox of the project open as `opening` again, once at a time for each opening. */
function refreshInbox(opening: string): void {
  const out = asking.get(opening);
  if (out) return void (out.again = true);
  const mine = { again: false };
  asking.set(opening, mine);
  void (async () => {
    let r: ContributorsResult<ReviewInbox> | null = null;
    try {
      r = await api.project.editorialReviewList(opening);
    } catch {
      r = null;
    }
    if (asking.get(opening) === mine) asking.delete(opening);
    if (r?.ok === true && getState().snapshot?.workspaceKey === opening) {
      held = { opening, inbox: r.value };
      for (const read of readers) read();
    }
    if (mine.again && users.has(opening)) refreshInbox(opening);
  })();
}

/** The Review Inbox's list for the project open as `opening`, kept up to date while it is shown; null until known. */
export function useReviewInbox(opening: string | undefined): ReviewInbox | null {
  useEffect(() => {
    if (!opening) return;
    users.set(opening, (users.get(opening) ?? 0) + 1);
    listening ??= api.on('editorial:review-changed', () => {
      const open = getState().snapshot?.workspaceKey;
      if (open && users.has(open)) refreshInbox(open);
    });
    refreshInbox(opening);
    return () => {
      const n = (users.get(opening) ?? 1) - 1;
      if (n > 0) users.set(opening, n);
      else users.delete(opening);
      if (!users.size && listening) {
        listening();
        listening = null;
      }
    };
  }, [opening]);
  const shown = useSyncExternalStore(
    (read) => (readers.add(read), () => void readers.delete(read)),
    () => held
  );
  return shown && shown.opening === opening ? shown.inbox : null;
}

/** Open the Review Inbox of the project open now, at the first waiting thread of `show` (or of a collection). */
export function openReviewInbox(show?: { pages?: true; collectionId?: string }): void {
  const opening = getState().snapshot?.workspaceKey;
  if (opening)
    setState({
      modal: {
        kind: 'review',
        opening,
        ...(show?.pages ? { pages: true } : {}),
        ...(show?.collectionId ? { collectionId: show.collectionId } : {})
      }
    });
}

/**
 * The badge a panel's head shows while contributors' work waits for the owner, opening the Review Inbox: Pages' for the
 * pages' work, a collection's for its entries', Content's for every entry's. It reads the inbox itself, so the panel's
 * own rows are worked out as they always are.
 */
export function ReviewBadge({ pages, collectionId, entries }: { pages?: true; collectionId?: string; entries?: true }) {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const inbox = useReviewInbox(opening);
  const waiting = inbox?.waiting;
  const count = !waiting
    ? 0
    : pages
      ? waiting.pages
      : collectionId
        ? (waiting.byCollection[collectionId] ?? 0)
        : entries
          ? waiting.entries
          : 0;
  if (count <= 0) return null;
  const what = pages ? 'pages' : 'entries';
  const label = `${count === 1 ? `1 contribution to ${what}` : `${count} contributions to ${what}`} waiting for your review`;
  return (
    <Tooltip state={label}>
      <button type="button" className="badge accent review-badge" onClick={() => openReviewInbox({ pages, collectionId })}>
        <Inbox aria-hidden="true" /> {count}
        <span className="review-badge-word"> to review</span>
      </button>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------
// Comparisons
// ---------------------------------------------------------------------------

/**
 * How a comparison is read: `edits` marks what was added and removed; `after` reads the words as they are once changed,
 * and `before` as they were, each without marks. The owner reads the words first and turns the edits on to audit them.
 */
type Reading = 'edits' | 'after' | 'before';
const ReadingAs = createContext<Reading>('edits');

/** Whether a stretch is part of the words as read: added words aren't there before, removed ones aren't there after. */
const shown = (op: 'add' | 'del' | 'same', as: Reading) => !((op === 'add' && as === 'before') || (op === 'del' && as === 'after'));

/** Added or removed words: marked, and said, so a reader hears which as well as sees it. */
function Mark({ op, className, children }: { op: 'add' | 'del'; className?: string; children: ReactNode }) {
  const Tag = op === 'add' ? 'ins' : 'del';
  return (
    <Tag className={className}>
      <span className="sr-only">{op === 'add' ? 'added: ' : 'removed: '}</span>
      {children}
    </Tag>
  );
}

function Words({ ops }: { ops: readonly TextOp[] }) {
  const as = useContext(ReadingAs);
  return (
    <>
      {ops.map((o, i) => {
        if (!shown(o.op, as)) return null;
        if (as !== 'edits' || o.op === 'same') return <Fragment key={i}>{o.text}</Fragment>;
        // A mark covers the words, not the spaces around them; a removal and the addition that replaces it with no
        // space between stand a hair apart, so the two never read as one word.
        // Spaces alone added or taken away are marked as they are, so the change is never invisible.
        const [, lead, core, trail] = /\S/.test(o.text)
          ? (/^(\s*)([\s\S]*?)(\s*)$/.exec(o.text) ?? ['', '', o.text, ''])
          : ['', '', o.text, ''];
        const before = ops[i - 1];
        const joined = !lead && !!before && before.op !== 'same' && before.op !== o.op && !/\s$/.test(before.text);
        return (
          <Fragment key={i}>
            {lead}
            {core && (
              <Mark op={o.op} className={joined ? 'joined' : undefined}>
                {core}
              </Mark>
            )}
            {trail}
          </Fragment>
        );
      })}
    </>
  );
}

const blockText = (b: Block): string =>
  b.type === 'image'
    ? `Picture${b.caption ? `: ${b.caption}` : b.image.alt ? `: ${b.image.alt}` : ''}`
    : blockRuns(b)
        .map(runText)
        .join(b.type === 'table' ? ', ' : '\n');

const BLOCK_NAMES: Partial<Record<Block['type'], string>> = {
  h2: 'Heading',
  h3: 'Subheading',
  h4: 'Minor heading',
  blockquote: 'Quote',
  pre: 'Code',
  ul: 'List',
  ol: 'Numbered list',
  check: 'Checklist',
  table: 'Table',
  image: 'Picture',
  hr: 'Divider'
};

/** What else about a changed block changed, in words. */
function noteText(n: BlockNote): string {
  switch (n.kind) {
    case 'type':
      return '';
    case 'depth':
      return n.now > n.was ? 'Indented further' : 'Indented less';
    case 'start':
      return n.now === null ? 'No longer begins at a number of its own' : `Numbers now begin at ${n.now}`;
    case 'header':
      return n.now ? 'First row made a header' : 'Header row made an ordinary row';
    case 'language':
      return n.now ? `Code language now ${n.now}` : 'Code language removed';
  }
}

/** A table block's cells, as a grid. */
function Cells({ block, op }: { block: Extract<Block, { type: 'table' }>; op: 'add' | 'del' | 'same' }) {
  return (
    <table className="review-cells">
      <tbody>
        {block.rows.map((row, r) => (
          <tr key={r}>
            {row.map((cell, c) => (
              <td key={c}>{op === 'same' ? runText(cell) : <Mark op={op}>{runText(cell)}</Mark>}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Item({ item }: { item: ItemDiff }) {
  const as = useContext(ReadingAs);
  if (item.op === 'change')
    return (
      <li className="review-change">
        <Words ops={item.text} />
      </li>
    );
  if (!shown(item.op, as)) return null;
  const mark = as === 'edits' ? item.op : 'same';
  const text = runText(item.run);
  return <li className={`review-${mark}`}>{mark === 'same' ? text : <Mark op={mark}>{text}</Mark>}</li>;
}

/** Each linked stretch of a block's words in order, by its words and where it goes; the same words twice are two links. */
const linksIn = (b: Block): Array<{ text: string; to: string }> =>
  blockRuns(b).flatMap((run) => run.filter((span) => span.link).map((span) => ({ text: span.text.trim(), to: linkText(span.link!) })));

/** What changed besides the words: each link that goes somewhere new, in order, or that only the formatting changed. */
function formattingNotes(before: Block, after: Block): string[] {
  const was = linksIn(before);
  const now = linksIn(after);
  // The nth link with the same words before and after is the same link.
  const nth = (list: typeof was, i: number) => list.slice(0, i).filter((l) => l.text === list[i].text).length;
  const match = (list: typeof was, from: typeof was, i: number) => list.filter((l) => l.text === from[i].text)[nth(from, i)];
  const notes = [
    ...now.flatMap((l, i) => (match(was, now, i)?.to === l.to ? [] : [`“${l.text}” links to ${l.to}`])),
    ...was.flatMap((l, i) => (match(now, was, i) ? [] : [`“${l.text}” no longer links anywhere`]))
  ];
  return notes.length ? notes : ['Formatting changed'];
}

/** What changed in an image block: its description when that is what changed, else the picture itself. */
function pictureNote(before: Block, after: Block): string {
  const alt = (b: Block) => (b.type === 'image' ? b.image.alt.trim() : '');
  if (alt(before) !== alt(after)) return alt(after) ? `Picture described as “${alt(after)}”` : 'Picture description removed';
  return 'Picture changed';
}

function BlockRow({ diff }: { diff: BlockDiff }) {
  const as = useContext(ReadingAs);
  const kind = (b: Block) => BLOCK_NAMES[b.type];
  if (diff.op !== 'change') {
    if (!shown(diff.op, as)) return null;
    const mark = as === 'edits' ? diff.op : 'same';
    const name = kind(diff.block);
    const text = blockText(diff.block);
    return (
      <div className={`review-block review-${as === 'edits' ? diff.op : 'read'}`}>
        {name && <span className="review-block-kind">{name}</span>}
        {diff.block.type === 'table' ? (
          <Cells block={diff.block} op={mark} />
        ) : mark === 'same' ? (
          <span>{text}</span>
        ) : (
          <Mark op={mark}>{text}</Mark>
        )}
        {/* A block added with links in it says where they go, as a changed one does. */}
        {mark === 'add' && linksIn(diff.block).length > 0 && (
          <span className="review-note muted">
            {linksIn(diff.block)
              .map((l) => `“${l.text}” links to ${l.to}`)
              .join(', ')}
          </span>
        )}
      </div>
    );
  }
  const block = as === 'before' ? diff.before : diff.after;
  const notes =
    as !== 'edits'
      ? []
      : [
          diff.retyped ? `${kind(diff.before) ?? 'Paragraph'} made ${(kind(diff.after) ?? 'a paragraph').toLowerCase()}` : '',
          ...diff.notes.map(noteText),
          ...(diff.formatting ? formattingNotes(diff.before, diff.after) : []),
          diff.picture ? pictureNote(diff.before, diff.after) : ''
        ].filter(Boolean);
  return (
    <div className={`review-block review-${as === 'edits' ? 'change' : 'read'}`}>
      {kind(block) && <span className="review-block-kind">{kind(block)}</span>}
      {diff.items ? (
        <ul className="review-items">
          {diff.items.map((item, i) => (
            <Item key={i} item={item} />
          ))}
        </ul>
      ) : diff.cells ? (
        <table className="review-cells">
          <tbody>
            {diff.cells.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c}>
                    <Words ops={cell.text} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : diff.text ? (
        <span>
          <Words ops={diff.text} />
        </span>
      ) : (
        <span>{blockText(block)}</span>
      )}
      {notes.length > 0 && <span className="review-note muted">{notes.join(', ')}</span>}
    </div>
  );
}

function Value({ value, changed = false }: { value: ValueDiff; changed?: boolean }) {
  const as = useContext(ReadingAs);
  if (value.kind === 'text')
    return value.ops.some((o) => shown(o.op, as) && o.text.trim()) ? (
      <span className="review-text">
        <Words ops={value.ops} />
      </span>
    ) : (
      <span className="muted">Empty</span>
    );
  if (value.kind === 'rich')
    return value.blocks.some((b) => b.op === 'change' || shown(b.op, as)) ? (
      <div className="review-rich">
        {value.blocks.map((b, i) => (
          <BlockRow key={i} diff={b} />
        ))}
      </div>
    ) : (
      <span className="muted">Empty</span>
    );
  const name = (image: typeof value.before) =>
    !image?.source
      ? 'No picture'
      : `${'attachmentId' in image.source ? 'An attached photo' : 'A library picture'}${image.alt ? `, described as “${image.alt}”` : ''}`;
  const before = name(value.before);
  const after = name(value.after);
  if (as === 'before') return <span>{before}</span>;
  if (as === 'after')
    return <span>{before === after && changed && value.after?.source ? 'Another picture, described the same way' : after}</span>;
  // Another picture with the same description reads the same: said so, where the row is a change.
  if (before === after && changed && value.after?.source)
    return (
      <span>
        <Mark op="del">{before}</Mark> <Mark op="add">Another picture, described the same way</Mark>
      </span>
    );
  return before === after ? (
    <span>{after}</span>
  ) : (
    <span>
      <Mark op="del">{before}</Mark> <Mark op="add">{after}</Mark>
    </span>
  );
}

/** Labelled rows of a comparison, each with what the `tag` says about it beside its label. */
function Rows({ rows, tag, value }: { rows: readonly DiffRow[]; tag?: (row: DiffRow) => ReactNode; value?: (row: DiffRow) => ReactNode }) {
  return (
    <dl className="review-rows">
      {rows.map((row, i) => (
        <div key={`${row.place ?? row.label}-${i}`} className={`review-row${row.changed ? ' changed' : ''}`}>
          <dt>
            {row.label}
            {tag && ' '}
            {tag?.(row)}
          </dt>
          <dd>{value?.(row) ?? <Value value={row.value} changed={row.changed} />}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One side of a place, or where both started: just its words when it is one field, labelled rows when it is more. */
function Side({ rows, id }: { rows: readonly DiffRow[]; id?: string }) {
  return (
    <div className="review-words" id={id}>
      {rows.length === 1 ? <Value value={rows[0].value} changed /> : <Rows rows={rows} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The dialog
// ---------------------------------------------------------------------------

const sameRef = (a: ReviewRef | null, b: ReviewRef | null) =>
  !!a && !!b && a.mailboxId === b.mailboxId && a.submissionId === b.submissionId;

/** The thread to show first: the first waiting one of what the badge counted, else the first waiting, else the first. */
function firstOf(inbox: ReviewInbox, pages?: boolean, collectionId?: string): ReviewThread | null {
  const of = (t: ReviewThread) => (collectionId ? t.collectionId === collectionId : pages ? !t.collectionId : true);
  return inbox.threads.find((t) => t.waiting && of(t)) ?? inbox.threads.find((t) => t.waiting) ?? inbox.threads[0] ?? null;
}

/** The round of a thread the owner decides: an accepted one still to be approved, else the latest waiting, else the latest. */
const roundOf = (t: ReviewThread) =>
  (t.rounds.find((r) => r.state === 'accepted-draft') ?? t.rounds.find((r) => r.state === 'waiting') ?? t.rounds[0]).ref;

const counted = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function ReviewInboxDialog({ opening, pages, collectionId }: { opening: string; pages?: boolean; collectionId?: string }) {
  const inbox = useReviewInbox(opening);
  const [ref, setRef] = useState<ReviewRef | null>(null);
  const [detail, setDetail] = useState<ReviewDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // The owner's choices and note are about the round shown: a choice holds only while its place holds what it was made
  // against (its `current`), and both go when another round is shown, so neither reaches another writer's work.
  const [choices, setChoices] = useState<Record<string, PlaceChoice>>({});
  const [feedback, setFeedback] = useState('');
  // The words first; the edits marked when the owner asks. A way of reading, so it stays as other work is shown.
  const [reading, setReading] = useState<'text' | 'edits'>('text');
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const shownNow = useRef(true);
  const asked = useRef(0);
  const selected = useRef<ReviewRef | null>(null);
  selected.current = ref;
  const body = useRef<HTMLDivElement>(null);
  // A conflict's answer: the choices are checked against the round once it is next read, whichever read that is.
  const reconcile = useRef<ReviewRef | null>(null);
  const choose = useCallback((at: ReviewRef) => {
    if (!sameRef(selected.current, at)) {
      setChoices({});
      setFeedback('');
      reconcile.current = null;
    }
    setRef(at);
  }, []);
  useEffect(
    () => () => {
      shownNow.current = false;
    },
    []
  );

  // The first thread, once the list is known.
  useEffect(() => {
    if (!inbox || ref) return;
    const first = firstOf(inbox, pages, collectionId);
    if (first) choose(roundOf(first));
  }, [inbox, ref, pages, collectionId, choose]);

  /** The round at `at` read again and shown: what was read, or null once another was asked for or it could not be. */
  const load = useCallback(
    async (at: ReviewRef): Promise<ReviewDetail | null> => {
      const n = ++asked.current;
      setLoading(true);
      setFailed(false);
      const d = await ask(api.project.editorialReviewDetail(opening, at));
      if (!shownNow.current || n !== asked.current) return null;
      setLoading(false);
      // A round that could not be read keeps whatever was shown of another away from the actions.
      setDetail(d);
      setFailed(!d);
      // Asked again: a choice the round, as it is now, no longer asks for as it was made has had its say.
      if (d && reconcile.current && sameRef(reconcile.current, at)) {
        reconcile.current = null;
        setChoices((c) =>
          Object.fromEntries(
            Object.entries(c).filter(([place, x]) =>
              d.places.some((p) => p.place === place && p.state === 'conflict' && p.current === x.current)
            )
          )
        );
      }
      return d;
    },
    [opening]
  );
  useEffect(() => {
    if (ref) void load(ref);
  }, [ref, load]);
  // What the list says changed (a round came in, or was decided elsewhere): the round shown is looked at again.
  const listed = inbox?.threads
    .flatMap((t) =>
      t.rounds.map((r) => `${r.ref.submissionId}:${r.state}:${r.replySent}:${r.recommendations.length}:${r.unattended?.result ?? ''}`)
    )
    .join(',');
  useEffect(() => {
    if (ref && listed !== undefined && !busy) void load(ref);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a change to the list itself looks again
  }, [listed]);

  const thread = inbox?.threads.find((t) => t.rounds.some((r) => sameRef(r.ref, ref))) ?? null;
  const conflicts = detail?.places.filter((p) => p.state === 'conflict') ?? [];
  // The owner's choice at each place, while the place holds what it was made against.
  const taken = (p: ReviewPlace): PlaceChoice['take'] | undefined =>
    choices[p.place]?.current === p.current ? choices[p.place].take : undefined;
  const open = conflicts.filter((p) => !taken(p));
  const settled = open.length === 0;
  const leftId = useId();
  // Only about the round shown, once it is read, in a project open for editing.
  const current = !!detail && sameRef(detail.ref, ref);
  const can = (a: OwnerAction) => current && !readOnly && !!detail?.actions.includes(a) && !busy && !loading;
  const deciding = !!detail && current && !readOnly && detail.actions.length > 0;
  const sent = (d: ReviewDetail): PlaceChoice[] => {
    const out = new Map(Object.values(choices).map((c) => [c.place, c]));
    for (const p of d.places) if (p.state === 'gone') out.set(p.place, { place: p.place, take: 'mine', current: p.current });
    return [...out.values()];
  };

  /** Whether what the owner chose and wrote about the round shown may go: asked, when there is any. */
  // The round last shown, so work on it is still asked about when reading it again has failed.
  const lastShown = useRef<ReviewDetail | null>(null);
  if (detail) lastShown.current = detail;
  const discard = async (closing: boolean): Promise<boolean> => {
    const made = Object.keys(choices).length;
    const note = !!feedback.trim();
    const about = detail ?? lastShown.current;
    if (!about || (!made && !note)) return true;
    const what = [made ? counted(made, 'choice') : '', note ? 'your note' : ''].filter(Boolean).join(' and ');
    const ok = await confirmDialog({
      title: `Discard ${what}?`,
      body: `They are about version ${about.round.round} of “${about.thread.title}”, and nothing of them is kept ${closing ? 'once the inbox closes' : 'when something else is shown'}.`,
      confirmLabel: 'Discard'
    });
    return !!ok && shownNow.current;
  };
  const close = async () => {
    if (await discard(true)) setState({ modal: null });
  };
  // A version chosen from the keyboard: its control has focus again once the version is read.
  const refocus = useRef(false);
  /** Show another round, once the owner agrees to lose what they chose and wrote about this one. */
  const leave = async (at: ReviewRef, fromVersions = false) => {
    if (!sameRef(selected.current, at) && !(await discard(false))) return;
    refocus.current = fromVersions;
    choose(at);
  };

  /** Bring a place still to choose into view, its choice focused (not made). */
  const goTo = (place: string) => {
    const at = body.current?.querySelector<HTMLElement>(`[data-place="${CSS.escape(place)}"]`);
    if (!at) return;
    at.scrollIntoView({ block: 'nearest' });
    at.querySelector<HTMLInputElement>('input[type="radio"]')?.focus();
  };
  // The final text as it would read, unmarked, with focus on its heading so a reader goes on from there.
  const toCopy = () => {
    flushSync(() => setReading('text'));
    const heading = body.current?.querySelector<HTMLElement>('.review-compare h4');
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  };

  const decide = async (action: OwnerAction, again = false): Promise<void> => {
    if (!detail || !current) return;
    const at = detail.ref;
    if (action === 'reject' && !again) {
      const ok = await confirmDialog({
        title: `Reject “${detail.thread.title}”?`,
        body: detail.tells
          ? `${detail.thread.writer.name} is told it was rejected${feedback.trim() ? ', with your note' : ''}. Nothing of it is applied.`
          : `${detail.thread.writer.name}’s link has ended, so they aren’t told. Nothing of it is applied.`,
        confirmLabel: 'Reject',
        danger: true
      });
      if (!ok || !shownNow.current) return;
    }
    setBusy(true);
    const r: ReviewDecisionResult | null = await ask(
      api.project.editorialReviewDecide(opening, {
        ref: at,
        action,
        // What lands: each place both changed as the owner chose, and each the writer changed that is gone from the page
        // kept as it is (the inbox said their change there is left out). A choice made before its place changed again,
        // even back to how the brief had it, goes as it was made, so the owner is asked again rather than it being dropped.
        choices: action === 'accept-draft' || action === 'approve' ? sent(detail) : [],
        ...(feedback.trim() && (action === 'reject' || action === 'request-changes') ? { feedback: feedback.trim() } : {}),
        ...(action === 'approve' ? { publishes: detail.publishes } : {}),
        ...(again ? { again: true } : {})
      })
    );
    if (!shownNow.current) return;
    setBusy(false);
    if (!r) return;
    if (r.status === 'interrupted') {
      const ok = await confirmDialog(
        action === 'reject' || action === 'request-changes'
          ? {
              title: action === 'reject' ? 'Reject it anyway?' : 'Send it back anyway?',
              body: r.message,
              confirmLabel: action === 'reject' ? 'Reject' : 'Send it back'
            }
          : { title: 'Land it anyway?', body: r.message, confirmLabel: 'Land it' }
      );
      if (ok && shownNow.current && sameRef(selected.current, at)) return decide(action, true);
      return;
    }
    toast(r.message, r.status === 'done' ? 'success' : r.status === 'conflict' ? 'info' : 'error');
    // Landed: what was chosen and written for it has had its say.
    if (r.status === 'done') {
      setFeedback('');
      setChoices({});
    }
    // Looked at again only while it is still the round shown.
    if (!sameRef(selected.current, at)) return refreshInbox(opening);
    if (r.status === 'conflict') reconcile.current = at;
    refreshInbox(opening);
    await load(at);
  };

  const threads = inbox?.threads ?? [];
  const approveLabel = detail?.publishes ? 'Approve and publish' : 'Approve';

  return (
    <Modal
      title="Review inbox"
      icon={<Inbox />}
      onClose={() => void close()}
      wide
      busy={busy}
      subtitle={inbox ? (inbox.waiting.all ? `${inbox.waiting.all} waiting for you` : 'Nothing waiting for you') : undefined}
      footer={
        detail && deciding ? (
          <>
            <button type="button" className="btn btn-ghost" disabled={!can('reject')} onClick={() => void decide('reject')}>
              <X aria-hidden="true" /> Reject
            </button>
            {detail.actions.includes('request-changes') && (
              <button
                type="button"
                className="btn"
                disabled={!can('request-changes') || !feedback.trim()}
                onClick={() => void decide('request-changes')}
              >
                <MessageSquareText aria-hidden="true" /> Ask for changes
              </button>
            )}
            <span className="grow" />
            {/* Why Approve waits, and the way to what it waits for. */}
            {(detail.actions.includes('approve') || detail.actions.includes('accept-draft')) &&
              (!settled ? (
                <>
                  <span className="review-left muted" id={`${leftId}-left`}>
                    {open.length === 1
                      ? `${open[0].label} still to choose before approving`
                      : `Choose ${open.length} more before approving`}
                  </span>
                  <button type="button" className="btn" aria-describedby={`${leftId}-left`} onClick={() => goTo(open[0].place)}>
                    {open.length === 1 ? 'Go to choice' : 'Next choice'}
                  </button>
                </>
              ) : (
                conflicts.length > 0 && (
                  <button type="button" className="btn" onClick={toCopy}>
                    Read the final text
                  </button>
                )
              ))}
            {detail.actions.includes('accept-draft') && (
              <button type="button" className="btn" disabled={!can('accept-draft') || !settled} onClick={() => void decide('accept-draft')}>
                Accept as draft
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              disabled={!can('approve') || !settled}
              onClick={() => void decide('approve')}
              data-autofocus
            >
              <Check aria-hidden="true" /> {approveLabel}
            </button>
          </>
        ) : (
          <>
            <span className="grow" />
            <button type="button" className="btn" onClick={() => void close()}>
              Close
            </button>
          </>
        )
      }
    >
      {!inbox ? (
        <div className="review-loading">
          <Spinner />
        </div>
      ) : !threads.length ? (
        <p className="review-empty">Nothing has come in from contributor links yet. What writers send waits here for you to review.</p>
      ) : (
        <div className="review-inbox">
          <ul className="review-threads" aria-label="Contributors’ work">
            {threads.map((t) => {
              const latest = t.rounds[0];
              const state = STATE_WORDS[t.rounds.find((r) => r.state === 'accepted-draft')?.state ?? latest.state];
              const isShown = t === thread;
              return (
                <li key={t.key}>
                  <button
                    type="button"
                    className={`review-thread${isShown ? ' current' : ''}${t.waiting ? ' waiting' : ''}`}
                    aria-current={isShown ? 'true' : undefined}
                    disabled={busy}
                    onClick={() => void leave(roundOf(t))}
                  >
                    <strong className="ellipsis">{t.title}</strong>
                    <Facts className="muted">
                      {t.writer.name}
                      {t.where}
                    </Facts>
                    <span className={`badge ${state.tone}`}>{state.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <section className="review-detail" aria-busy={loading || undefined}>
            {failed && ref ? (
              <div className="review-loading">
                <p className="muted">This version could not be read.</p>
                <button type="button" className="btn btn-sm" onClick={() => void load(ref)}>
                  Try again
                </button>
              </div>
            ) : !detail || !thread || !current ? (
              <div className="review-loading">
                <Spinner />
              </div>
            ) : (
              <Detail
                detail={detail}
                thread={thread}
                taken={taken}
                onChoose={(place, take) =>
                  setChoices((c) => ({ ...c, [place.place]: { place: place.place, take, current: place.current } }))
                }
                onRound={(at) => void leave(at, true)}
                refocus={refocus}
                onGoTo={goTo}
                busy={busy}
                deciding={deciding}
                readOnly={readOnly}
                feedback={feedback}
                onFeedback={setFeedback}
                reading={reading}
                onReading={(next) => {
                  // The owner keeps their place: what is at the top of the round stays there as the view changes.
                  const at = body.current;
                  const top = at?.getBoundingClientRect().top ?? 0;
                  const anchor = at
                    ? [...at.querySelectorAll<HTMLElement>('[data-place], .review-compare, .review-photos, .review-said')].find(
                        (el) => el.getBoundingClientRect().bottom > top
                      )
                    : undefined;
                  const was = anchor ? anchor.getBoundingClientRect().top : 0;
                  flushSync(() => setReading(next));
                  if (at && anchor?.isConnected) at.scrollTop += anchor.getBoundingClientRect().top - was;
                }}
                opening={opening}
                body={body}
              />
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}

function Place({
  place,
  take,
  onChoose,
  readOnly,
  frozen = false
}: {
  place: ReviewPlace;
  take?: PlaceChoice['take'];
  onChoose: (take: PlaceChoice['take']) => void;
  readOnly: boolean;
  /** A decision on its way: the choice stays as it was sent, and can't be changed. */
  frozen?: boolean;
}) {
  const id = useId();
  const as = useContext(ReadingAs);
  const name = `review-place-${place.place}`;
  if (place.state !== 'conflict')
    return (
      <li className="review-place">
        <strong>{place.label}</strong>
        <span className="muted">
          {place.state === 'gone'
            ? `The writer changed it, but ${place.unavailable ? place.unavailable.replace(/^It is /, 'it is ') : 'it is no longer there.'} Their change there is left out.`
            : 'You changed it since the writer started. Your change stays.'}
        </span>
      </li>
    );
  // Read only (an earlier version, or a project open read-only): the two sides, with nothing to choose.
  const Card = readOnly ? 'div' : 'label';
  const side = (which: PlaceChoice['take'], title: string, words: ReactNode) => (
    <Card className={`review-side${take === which ? ' chosen' : ''}`}>
      {!readOnly && (
        <input
          type="radio"
          name={name}
          checked={take === which}
          disabled={frozen}
          onChange={() => onChoose(which)}
          aria-label={title}
          aria-describedby={`${id}-${which}`}
        />
      )}
      <span className="review-side-title">
        {!readOnly && <span className="review-side-mark" aria-hidden="true" />}
        {title}
      </span>
      {words}
    </Card>
  );
  return (
    <li className={`review-place conflict${take ? ' chosen' : readOnly ? '' : ' open'}`} data-place={place.place}>
      <div className="review-place-head">
        <strong>{place.label}</strong>
        {take ? (
          <span className="review-place-taken">
            <Check aria-hidden="true" />
            {take === 'mine' ? 'Keeping yours' : 'Using the writer’s'}
          </span>
        ) : (
          !readOnly && <span className="badge amber">To choose</span>
        )}
      </div>
      {/* Where both started, once, so each side reads as its own words. With the edits marked, each side says it. */}
      {as !== 'edits' && (
        <div className="review-place-start">
          <span className="review-place-start-label">Before either change</span>
          <ReadingAs.Provider value="before">
            <Side rows={place.theirs} />
          </ReadingAs.Provider>
        </div>
      )}
      <div
        className="review-place-sides"
        role={readOnly ? undefined : 'radiogroup'}
        aria-label={readOnly ? undefined : `${place.label}: which stays`}
      >
        {side(
          'mine',
          readOnly ? 'Yours' : 'Keep yours',
          place.unavailable ? (
            <span className="muted" id={`${id}-mine`}>
              {place.unavailable}
            </span>
          ) : (
            <Side rows={place.yours} id={`${id}-mine`} />
          )
        )}
        {side('writer', readOnly ? 'The writer’s' : 'Use the writer’s', <Side rows={place.theirs} id={`${id}-writer`} />)}
      </div>
    </li>
  );
}

function Photo({ opening, at, photo }: { opening: string; at: ReviewRef; photo: ReviewDetail['photos'][number] }) {
  const [url, setUrl] = useState<string | null>(null);
  // Not there to show: the request failed or the file would not draw. Asking again counts up.
  const [lost, setLost] = useState(false);
  const [tries, setTries] = useState(0);
  const [large, setLarge] = useState(false);
  const figure = useRef<HTMLElement>(null);
  const toggled = useRef(false);
  // Opened or closed by the owner, the photo is brought whole into view.
  useEffect(() => {
    if (toggled.current) figure.current?.scrollIntoView({ block: 'nearest' });
  }, [large]);
  useEffect(() => {
    let made: string | null = null;
    let live = true;
    setLost(false);
    void api.project
      .editorialReviewMedia(opening, at, photo.attachmentId)
      .then((r) => {
        if (!live) return;
        if (!r.ok) return setLost(true);
        made = URL.createObjectURL(new Blob([r.value.bytes as BlobPart], { type: r.value.mediaType }));
        setUrl(made);
      })
      .catch(() => live && setLost(true));
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [opening, at, photo.attachmentId, tries]);
  if (lost)
    return (
      <figure className="review-photo">
        <div className="review-photo-lost">
          <span className="muted">Couldn’t load this photo</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setUrl(null);
              setTries((n) => n + 1);
            }}
          >
            Try again
          </button>
        </div>
        <figcaption>
          <span className="ellipsis">{photo.name}</span>
          <span className="muted">
            {photo.width} × {photo.height}
          </span>
        </figcaption>
      </figure>
    );
  return (
    <figure ref={figure} className={`review-photo${large ? ' large' : ''}`}>
      <button
        type="button"
        className="review-photo-open"
        aria-expanded={large}
        aria-label={large ? `Show ${photo.name} smaller` : `Show ${photo.name} larger`}
        disabled={!url}
        onClick={() => {
          toggled.current = true;
          setLarge(!large);
        }}
      >
        {url ? (
          <img src={url} alt={photo.name} width={photo.width} height={photo.height} onError={() => setLost(true)} />
        ) : (
          <span className="review-photo-wait" />
        )}
        <span className="review-photo-zoom" aria-hidden="true">
          {large ? <Minimize2 /> : <Maximize2 />}
        </span>
      </button>
      <figcaption>
        <span className="ellipsis">{photo.name}</span>
        <span className="muted">
          {photo.width} × {photo.height}
        </span>
      </figcaption>
    </figure>
  );
}

function Detail({
  detail,
  thread,
  taken,
  onChoose,
  onRound,
  onGoTo,
  busy,
  deciding,
  readOnly,
  feedback,
  onFeedback,
  reading,
  onReading,
  opening,
  body,
  refocus
}: {
  detail: ReviewDetail;
  thread: ReviewThread;
  taken: (place: ReviewPlace) => PlaceChoice['take'] | undefined;
  onChoose: (place: ReviewPlace, take: PlaceChoice['take']) => void;
  onRound: (ref: ReviewRef) => void;
  onGoTo: (place: string) => void;
  busy: boolean;
  deciding: boolean;
  readOnly: boolean;
  feedback: string;
  onFeedback: (text: string) => void;
  reading: 'text' | 'edits';
  onReading: (reading: 'text' | 'edits') => void;
  opening: string;
  body: RefObject<HTMLDivElement | null>;
  refocus: RefObject<boolean>;
}): ReactNode {
  const head = useRef<HTMLElement>(null);
  const replyId = useId();
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    head.current?.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Versions"] [aria-checked="true"]')?.focus();
  }, [refocus, detail.round.ref.submissionId]);
  const { round } = detail;
  const state = STATE_WORDS[round.state];
  const conflicts = new Map(detail.places.filter((p) => p.state === 'conflict').map((p) => [p.place, p]));
  const choosing = [...conflicts.values()];
  const left = choosing.filter((p) => !taken(p)).length;
  // A place where the owner keeps their own is compared as it stays: theirs, unchanged.
  const resolved = detail.sections.map((s) => ({
    ...s,
    rows: s.rows.flatMap((r, i): DiffRow[] => {
      const place = r.place !== undefined ? conflicts.get(r.place) : undefined;
      if (!place || taken(place) !== 'mine') return [r];
      // The place's rows once, where its first row was.
      if (s.rows.findIndex((x) => x.place === r.place) !== i) return [];
      return place.asIs.map((y) => ({ ...y, changed: false, place: r.place }));
    })
  }));
  const proposing = detail.compare === 'current';
  /** Whose words a row of the copy is, where the owner and the writer both had a say. */
  const whose = (row: DiffRow): ReactNode => {
    if (!proposing) return null;
    const place = row.place !== undefined ? conflicts.get(row.place) : undefined;
    const take = place && taken(place);
    if (place && !take && deciding) return <span className="badge amber">To choose</span>;
    if (take === 'mine') return <span className="badge">Yours</span>;
    return row.changed ? <span className="badge">The writer’s</span> : null;
  };
  /** A place still to choose has no words yet: the way to its choice instead. */
  const undecided = (row: DiffRow): ReactNode => {
    const place = deciding && row.place !== undefined ? conflicts.get(row.place) : undefined;
    if (!place || taken(place)) return null;
    return (
      <button
        type="button"
        className="btn btn-sm review-choose"
        aria-label={`Choose which ${place.label} stays`}
        onClick={() => onGoTo(place.place)}
      >
        Choose which stays
      </button>
    );
  };
  const latest = thread.rounds[0];
  const replying = deciding && detail.actions.includes('request-changes');
  const kind = detail.thread.target === 'entry' ? 'entry' : 'page';
  const compareTitle = !proposing
    ? 'What the writer sent'
    : round.ref.submissionId === latest.ref.submissionId
      ? `How the ${kind} would read`
      : `How the ${kind} would read with version ${round.round}`;
  return (
    <ReadingAs.Provider value={reading === 'edits' ? 'edits' : 'after'}>
      <div className="review-round" data-reading={reading}>
        <header className="review-round-head" ref={head}>
          <div className="review-round-title">
            <h3>{detail.thread.title}</h3>
            <span className={`badge ${state.tone}`}>{state.label}</span>
          </div>
          <Facts className="muted">
            {`${detail.thread.writer.name}, ${ROLE_LABELS[detail.thread.writer.role]}`}
            {detail.thread.mode === 'create' ? `New in ${detail.thread.where}` : `Changes to ${detail.thread.where}`}
            {`Sent ${when(round.sentAt)}`}
            {detail.photos.length > 0 && `With ${counted(detail.photos.length, 'photo')}`}
          </Facts>
          <div className="review-round-tools">
            {thread.rounds.length > 1 && (
              <Segmented
                label="Versions"
                value={round.ref.submissionId}
                options={[...thread.rounds].reverse().map((r) => ({
                  value: r.ref.submissionId,
                  label: `Version ${r.round}`,
                  tip: STATE_WORDS[r.state].label,
                  disabled: busy
                }))}
                onChange={(id) => {
                  const r = thread.rounds.find((x) => x.ref.submissionId === id);
                  if (r) onRound(r.ref);
                }}
              />
            )}
            <Segmented
              label="Show"
              value={reading}
              options={[
                { value: 'text', label: 'Text', tip: 'The words as they would read' },
                { value: 'edits', label: 'Changes', tip: 'What was added and removed, marked' }
              ]}
              onChange={onReading}
            />
          </div>
        </header>
        <div
          className="review-round-body"
          ref={body}
          onScroll={(e) => e.currentTarget.parentElement?.toggleAttribute('data-scrolled', e.currentTarget.scrollTop > 0)}
        >
          {round.round < latest.round && (
            <p className="review-earlier muted">An earlier version, to read. Version {latest.round} is the latest.</p>
          )}
          {(round.note || round.recommendations.length > 0) && (
            <div className="review-said">
              {round.note && (
                <blockquote className="review-writer-note">
                  <span className="muted">The writer’s note</span>
                  {round.note}
                </blockquote>
              )}
              {round.recommendations.map((r, i) => (
                <p key={i} className="review-recommendation">
                  <strong>{r.editor}</strong> {RECOMMEND_WORDS[r.decision] ?? 'reviewed it'}
                  {r.feedback ? `: “${r.feedback}”` : '.'}
                </p>
              ))}
            </div>
          )}
          {round.unattended && round.unattended.result !== 'accepted' && (
            <p className="review-unattended">
              {round.unattended.result === 'interrupted'
                ? 'Auto-accept stopped part way through this.'
                : 'Auto-accept left this for you to review.'}{' '}
              {round.unattended.reasons.join(' ')}
            </p>
          )}
          {round.replySent === false && (
            <p className="muted">Your answer is waiting to reach the writer. SiteOrigin Studio sends it while this project is open.</p>
          )}
          {deciding && (
            <p className="review-effect">
              {detail.effect}
              {detail.publishes ? ' It goes live on your website with your next publish.' : ''}
            </p>
          )}
          {detail.blocked && (
            <p className="review-blocked" role="alert">
              {detail.blocked}
            </p>
          )}
          {deciding && detail.interrupted && (
            <p className="review-blocked" role="alert">
              An earlier try to accept this stopped part way, and it may be in the project already. Check the project before you decide.
            </p>
          )}
          {readOnly && detail.actions.length > 0 && (
            <p className="muted">This project is open read-only, so decisions are made where it is open for editing.</p>
          )}
          {choosing.length > 0 && (
            <section className="review-places" aria-label="Choose what stays">
              <div className="review-section-head">
                <h4>{deciding ? 'Choose what stays' : 'Changed by you both'}</h4>
                {deciding && (
                  <span className="muted">{left ? `${left} of ${choosing.length} still to choose` : `All ${choosing.length} chosen`}</span>
                )}
              </div>
              <p className="muted">
                You and the writer both changed {choosing.length === 1 ? 'this' : 'these'} since the writer started.
                {reading === 'edits' ? ' Each side is marked against where you both started.' : ''}
              </p>
              <ul>
                {choosing.map((p) => (
                  <Place
                    key={p.place}
                    place={p}
                    take={taken(p)}
                    onChoose={(take) => onChoose(p, take)}
                    readOnly={!deciding}
                    frozen={busy}
                  />
                ))}
              </ul>
            </section>
          )}
          {detail.places.some((p) => p.state !== 'conflict') && (
            <section className="review-places" aria-label="Changed since the writer started">
              <h4>{choosing.length ? 'Also changed since the writer started' : 'Changed since the writer started'}</h4>
              <ul>
                {detail.places
                  .filter((p) => p.state !== 'conflict')
                  .map((p) => (
                    <Place key={p.place} place={p} onChoose={() => undefined} readOnly />
                  ))}
              </ul>
            </section>
          )}
          <section className="review-compare" aria-label={compareTitle}>
            <div className="review-section-head">
              <h4 tabIndex={-1}>{compareTitle}</h4>
              {proposing && reading === 'edits' && <span className="muted">Compared with the {kind} now</span>}
            </div>
            {resolved.some((s) => s.rows.length) ? (
              resolved
                .filter((s) => s.rows.length)
                .map((s) => (
                  <div key={s.title} className="review-section">
                    <h5>{s.title}</h5>
                    <Rows rows={s.rows} tag={whose} value={undecided} />
                  </div>
                ))
            ) : (
              <p className="muted">Nothing would change.</p>
            )}
          </section>
          {detail.photos.length > 0 && (
            <section className="review-photos" aria-label="Photos sent">
              <h4>{detail.photos.length === 1 ? 'Photo sent' : `${detail.photos.length} photos sent`}</h4>
              <div className="review-photo-grid">
                {detail.photos.map((p) => (
                  <Photo key={p.attachmentId} opening={opening} at={detail.ref} photo={p} />
                ))}
              </div>
            </section>
          )}
        </div>
        {replying && (
          <div className="review-reply">
            <div className="review-reply-label">
              <label htmlFor={`${replyId}-note`}>Note to the writer</label>
              <span id={`${replyId}-hint`} className="muted">
                Needed to ask for changes. Sent with a rejection too, never with an approval or a draft.
              </span>
            </div>
            <textarea
              id={`${replyId}-note`}
              className="textarea"
              rows={1}
              value={feedback}
              readOnly={busy}
              maxLength={TEXT_MAX}
              onChange={(e) => onFeedback(e.target.value)}
              placeholder="What should change?"
              aria-describedby={`${replyId}-hint`}
            />
          </div>
        )}
      </div>
    </ReadingAs.Provider>
  );
}
