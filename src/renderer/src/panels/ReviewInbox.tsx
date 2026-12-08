import './ReviewInbox.css';
import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Check, Inbox, MessageSquareText, X } from 'lucide-react';
import type { BlockDiff, BlockNote, ItemDiff, TextOp, ValueDiff } from '@shared/editorial/diff';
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
import { Facts, Field, Modal, Spinner } from '../components/ui';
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
  waiting: { label: 'Waiting for you', tone: 'accent' },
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
        <Inbox aria-hidden="true" /> {count} to review
      </button>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------
// Comparisons
// ---------------------------------------------------------------------------

function Words({ ops }: { ops: readonly TextOp[] }) {
  return (
    <>
      {ops.map((o, i) =>
        o.op === 'add' ? <ins key={i}>{o.text}</ins> : o.op === 'del' ? <del key={i}>{o.text}</del> : <Fragment key={i}>{o.text}</Fragment>
      )}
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
    case 'header':
      return n.now ? 'First row made a header' : 'Header row made an ordinary row';
    case 'language':
      return n.now ? `Code language now ${n.now}` : 'Code language removed';
  }
}

/** A table block's cells, as a grid. */
function Cells({ block, op }: { block: Extract<Block, { type: 'table' }>; op: 'add' | 'del' | 'same' }) {
  const Mark = op === 'add' ? 'ins' : op === 'del' ? 'del' : Fragment;
  return (
    <table className="review-cells">
      <tbody>
        {block.rows.map((row, r) => (
          <tr key={r}>
            {row.map((cell, c) => (
              <td key={c}>
                <Mark>{runText(cell)}</Mark>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Item({ item }: { item: ItemDiff }) {
  if (item.op === 'change')
    return (
      <li className="review-change">
        <Words ops={item.text} />
      </li>
    );
  const text = runText(item.run);
  return <li className={`review-${item.op}`}>{item.op === 'add' ? <ins>{text}</ins> : item.op === 'del' ? <del>{text}</del> : text}</li>;
}

function BlockRow({ diff }: { diff: BlockDiff }) {
  const kind = (b: Block) => BLOCK_NAMES[b.type];
  if (diff.op !== 'change') {
    const name = kind(diff.block);
    const text = blockText(diff.block);
    return (
      <div className={`review-block review-${diff.op}`}>
        {name && <span className="review-block-kind">{name}</span>}
        {diff.block.type === 'table' ? (
          <Cells block={diff.block} op={diff.op} />
        ) : diff.op === 'add' ? (
          <ins>{text}</ins>
        ) : diff.op === 'del' ? (
          <del>{text}</del>
        ) : (
          <span>{text}</span>
        )}
      </div>
    );
  }
  const notes = [
    diff.retyped ? `${kind(diff.before) ?? 'Paragraph'} made ${(kind(diff.after) ?? 'a paragraph').toLowerCase()}` : '',
    ...diff.notes.map(noteText),
    diff.formatting ? 'Formatting or links changed' : '',
    diff.picture ? 'Picture changed' : ''
  ].filter(Boolean);
  return (
    <div className="review-block review-change">
      {kind(diff.after) && <span className="review-block-kind">{kind(diff.after)}</span>}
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
        <span>{blockText(diff.after)}</span>
      )}
      {notes.length > 0 && <span className="review-note muted">{notes.join(', ')}</span>}
    </div>
  );
}

function Value({ value, changed = false }: { value: ValueDiff; changed?: boolean }) {
  if (value.kind === 'text')
    return value.ops.length ? (
      <span className="review-text">
        <Words ops={value.ops} />
      </span>
    ) : (
      <span className="muted">Empty</span>
    );
  if (value.kind === 'rich')
    return value.blocks.length ? (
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
  // Another picture with the same description reads the same: said so, where the row is a change.
  if (before === after && changed && value.after?.source)
    return (
      <span>
        <del>{before}</del> <ins>Another picture, described the same way</ins>
      </span>
    );
  return before === after ? (
    <span>{after}</span>
  ) : (
    <span>
      <del>{before}</del> <ins>{after}</ins>
    </span>
  );
}

function Rows({ rows }: { rows: readonly DiffRow[] }) {
  return (
    <dl className="review-rows">
      {rows.map((row, i) => (
        <div key={`${row.place ?? row.label}-${i}`} className={`review-row${row.changed ? ' changed' : ''}`}>
          <dt>
            {row.label}
            {row.changed && <span className="badge accent">Changed</span>}
          </dt>
          <dd>
            <Value value={row.value} changed={row.changed} />
          </dd>
        </div>
      ))}
    </dl>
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
  const [unchanged, setUnchanged] = useState(false);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const shown = useRef(true);
  const asked = useRef(0);
  const selected = useRef<ReviewRef | null>(null);
  selected.current = ref;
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
      shown.current = false;
    },
    []
  );
  const close = useCallback(() => setState({ modal: null }), []);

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
      if (!shown.current || n !== asked.current) return null;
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
  const settled = conflicts.every((p) => taken(p));
  // Only about the round shown, once it is read, in a project open for editing.
  const current = !!detail && sameRef(detail.ref, ref);
  const can = (a: OwnerAction) => current && !readOnly && !!detail?.actions.includes(a) && !busy && !loading;
  const sent = (d: ReviewDetail): PlaceChoice[] => {
    const out = new Map(Object.values(choices).map((c) => [c.place, c]));
    for (const p of d.places) if (p.state === 'gone') out.set(p.place, { place: p.place, take: 'mine', current: p.current });
    return [...out.values()];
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
      if (!ok || !shown.current) return;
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
    if (!shown.current) return;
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
      if (ok && shown.current && sameRef(selected.current, at)) return decide(action, true);
      return;
    }
    toast(r.message, r.status === 'done' ? 'success' : r.status === 'conflict' ? 'info' : 'error');
    if (r.status === 'done') setFeedback('');
    // Looked at again only while it is still the round shown.
    if (!sameRef(selected.current, at)) return refreshInbox(opening);
    if (r.status === 'conflict') reconcile.current = at;
    refreshInbox(opening);
    await load(at);
  };

  const threads = inbox?.threads ?? [];
  const title = 'Review inbox';
  const approveLabel = detail?.publishes ? 'Approve and publish' : 'Approve';

  return (
    <Modal
      title={title}
      icon={<Inbox />}
      onClose={close}
      wide
      busy={busy}
      subtitle={inbox ? (inbox.waiting.all ? `${inbox.waiting.all} waiting for you` : 'Nothing waiting for you') : undefined}
      footer={
        detail && current && !readOnly && detail.actions.length > 0 ? (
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
            <button type="button" className="btn" onClick={close}>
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
              const current = t === thread;
              return (
                <li key={t.key}>
                  <button
                    type="button"
                    className={`review-thread${current ? ' current' : ''}${t.waiting ? ' waiting' : ''}`}
                    aria-current={current ? 'true' : undefined}
                    disabled={busy}
                    onClick={() => choose(roundOf(t))}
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
                onRound={choose}
                busy={busy}
                readOnly={readOnly}
                feedback={feedback}
                onFeedback={setFeedback}
                unchanged={unchanged}
                onUnchanged={setUnchanged}
                opening={opening}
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
  onChoose
}: {
  place: ReviewPlace;
  take?: PlaceChoice['take'];
  onChoose: (take: PlaceChoice['take']) => void;
}) {
  const name = `review-place-${place.place}`;
  if (place.state !== 'conflict')
    return (
      <li className="review-place">
        <strong>{place.label}</strong>
        <span className="muted">
          {place.state === 'gone'
            ? `The writer changed it, but ${place.unavailable ? place.unavailable.replace(/^It is /, 'it is ') : 'it is no longer there'} Their change there is left out.`
            : 'You changed it since the writer started. Your change stays.'}
        </span>
      </li>
    );
  return (
    <li className="review-place conflict">
      <strong>{place.label}</strong>
      <span className="muted">You and the writer both changed it. Choose which stays.</span>
      <div className="review-place-sides" role="radiogroup" aria-label={`${place.label}: which stays`}>
        <label className={`review-side${take === 'mine' ? ' chosen' : ''}`}>
          <input type="radio" name={name} checked={take === 'mine'} onChange={() => onChoose('mine')} aria-label="Keep yours" />
          <span className="review-side-title">
            <span className="review-side-mark" aria-hidden="true" />
            Keep yours
          </span>
          {place.unavailable ? <span className="muted">{place.unavailable}</span> : <Rows rows={place.yours} />}
        </label>
        <label className={`review-side${take === 'writer' ? ' chosen' : ''}`}>
          <input type="radio" name={name} checked={take === 'writer'} onChange={() => onChoose('writer')} aria-label="Use the writer’s" />
          <span className="review-side-title">
            <span className="review-side-mark" aria-hidden="true" />
            Use the writer’s
          </span>
          <Rows rows={place.theirs} />
        </label>
      </div>
    </li>
  );
}

function Photo({ opening, at, photo }: { opening: string; at: ReviewRef; photo: ReviewDetail['photos'][number] }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let live = true;
    void api.project
      .editorialReviewMedia(opening, at, photo.attachmentId)
      .then((r) => {
        if (!live || !r.ok) return;
        made = URL.createObjectURL(new Blob([r.value.bytes as BlobPart], { type: r.value.mediaType }));
        setUrl(made);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [opening, at, photo.attachmentId]);
  return (
    <figure className="review-photo">
      {url ? <img src={url} alt={photo.name} width={photo.width} height={photo.height} /> : <div className="review-photo-wait" />}
      <figcaption className="ellipsis">{photo.name}</figcaption>
    </figure>
  );
}

function Detail({
  detail,
  thread,
  taken,
  onChoose,
  onRound,
  busy,
  readOnly,
  feedback,
  onFeedback,
  unchanged,
  onUnchanged,
  opening
}: {
  detail: ReviewDetail;
  thread: ReviewThread;
  taken: (place: ReviewPlace) => PlaceChoice['take'] | undefined;
  onChoose: (place: ReviewPlace, take: PlaceChoice['take']) => void;
  onRound: (ref: ReviewRef) => void;
  busy: boolean;
  readOnly: boolean;
  feedback: string;
  onFeedback: (text: string) => void;
  unchanged: boolean;
  onUnchanged: (show: boolean) => void;
  opening: string;
}): ReactNode {
  const { round } = detail;
  const state = STATE_WORDS[round.state];
  // A place where the owner keeps their own is compared as it stays: theirs, unchanged.
  const kept = new Map(detail.places.filter((p) => p.state === 'conflict' && taken(p) === 'mine').map((p) => [p.place, p]));
  const resolved = detail.sections.map((s) => ({
    ...s,
    rows: s.rows.flatMap((r, i): DiffRow[] => {
      const place = r.place !== undefined ? kept.get(r.place) : undefined;
      if (!place) return [r];
      // The place's rows once, where its first row was.
      if (s.rows.findIndex((x) => x.place === r.place) !== i) return [];
      return place.asIs.map((y) => ({ ...y, changed: false }));
    })
  }));
  const sections = resolved.map((s) => ({ ...s, rows: unchanged ? s.rows : s.rows.filter((r) => r.changed) })).filter((s) => s.rows.length);
  const hidden = resolved.reduce((n, s) => n + s.rows.filter((r) => !r.changed).length, 0);
  const deciding = detail.actions.length > 0 && !readOnly;
  return (
    <div className="review-round">
      <header className="review-round-head">
        <h3>{detail.thread.title}</h3>
        <Facts className="muted">
          {`${detail.thread.writer.name}, ${ROLE_LABELS[detail.thread.writer.role]}`}
          {detail.thread.mode === 'create' ? `New in ${detail.thread.where}` : `Changes to ${detail.thread.where}`}
          {`Sent ${when(round.sentAt)}`}
        </Facts>
        <span className={`badge ${state.tone}`}>{state.label}</span>
      </header>
      {thread.rounds.length > 1 && (
        <div className="review-rounds" role="group" aria-label="Versions">
          {[...thread.rounds].reverse().map((r) => (
            <button
              key={r.ref.submissionId}
              type="button"
              className={`btn btn-sm${r.round === round.round ? ' btn-primary' : ' btn-ghost'}`}
              aria-pressed={r.round === round.round}
              disabled={busy}
              onClick={() => onRound(r.ref)}
            >
              Version {r.round}
            </button>
          ))}
        </div>
      )}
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
      {round.unattended && round.unattended.result !== 'accepted' && (
        <p className="review-unattended">
          {round.unattended.result === 'interrupted'
            ? 'Auto-accept stopped part way through this.'
            : 'Auto-accept left this for you to review.'}{' '}
          {round.unattended.reasons.join(' ')}
        </p>
      )}
      {round.replySent === false && (
        <p className="muted">Your answer is waiting to reach the writer. Builder sends it while this project is open.</p>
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
      {detail.places.length > 0 && (
        <section className="review-places" aria-label="Changed since the writer started">
          <h4>Changed since the writer started</h4>
          <ul>
            {detail.places.map((p) => (
              <Place key={p.place} place={p} take={taken(p)} onChoose={(take) => onChoose(p, take)} />
            ))}
          </ul>
        </section>
      )}
      <section className="review-compare" aria-label="Comparison">
        <div className="review-compare-head">
          <h4>{detail.compare === 'current' ? 'Current compared with proposed' : 'What the writer sent'}</h4>
          {hidden > 0 && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => onUnchanged(!unchanged)}>
              {unchanged ? 'Show only changes' : `Show ${hidden} unchanged`}
            </button>
          )}
        </div>
        {sections.length ? (
          sections.map((s) => (
            <div key={s.title} className="review-section">
              <h5>{s.title}</h5>
              <Rows rows={s.rows} />
            </div>
          ))
        ) : (
          <p className="muted">Nothing would change.</p>
        )}
      </section>
      {detail.photos.length > 0 && (
        <section className="review-photos" aria-label="Photos sent">
          <h4>Photos sent</h4>
          <div className="review-photo-grid">
            {detail.photos.map((p) => (
              <Photo key={p.attachmentId} opening={opening} at={detail.ref} photo={p} />
            ))}
          </div>
        </section>
      )}
      {deciding && detail.actions.includes('request-changes') && (
        <Field label="Note to the writer" hint="Needed to ask for changes, and sent with a rejection too. Only the writer reads it.">
          <textarea
            className="input"
            rows={3}
            value={feedback}
            maxLength={TEXT_MAX}
            onChange={(e) => onFeedback(e.target.value)}
            placeholder="What should change?"
          />
        </Field>
      )}
    </div>
  );
}
