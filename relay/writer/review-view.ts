import type { Brief, InvitationPayload } from '../../src/shared/editorial/briefs';
import { creditKey, type EditorialRun, type ImageRef } from '../../src/shared/editorial/content';
import type { ReviewDecision } from '../../src/shared/editorial/limits';
import type { MailboxClient } from './api';
import { all, get, type GrantRecord, type ReviewRecord } from './db';
import { confirmDialog } from './dialogs';
import { announce, h, replace, uid } from './dom';
import {
  compareRevision,
  changeCount,
  type BlockDiff,
  type DiffSection,
  type ItemDiff,
  type Revision,
  type TextOp,
  type ValueDiff
} from './diff';
import { describeLink } from './editable';
import { decide, decisionProblem, reviewKey, sendDecision, superseded, threadKey } from './review';
import type { Block } from './runs';
import { formatTime, type Tone } from './status';
import type { WriterView } from './editor';

/**
 * An Editor's screens: the review queue (every thread of revisions this browser opened, newest first, with where
 * each stands) and one revision under review, compared with what it is reviewed against, with the decision to make
 * about it. Everything shown was opened in this browser and checked first (review.ts); nothing here is sent but the
 * Editor's own sealed decision.
 */

const listFormat = new Intl.ListFormat(undefined, { style: 'long', type: 'conjunction' });

/** What a brief asks for, in a few words. */
export function briefKind(brief: Brief): string {
  switch (brief.target) {
    case 'entry':
      return brief.mode === 'create' ? `New entry in ${brief.collection.name}` : `Revising an entry in ${brief.collection.name}`;
    case 'document-page':
      return brief.mode === 'create' ? 'New page' : 'Revising a page';
    case 'page-copy':
      return `Copy for the ${brief.pageTitle} page`;
  }
}

/** Who sent a revision: the name the site owner gave the Editor for the writer, or a short name for the link. */
export function writerName(invitation: InvitationPayload, writerGrantId: string): string {
  return invitation.writers?.find((w) => w.grantId === writerGrantId)?.name ?? `Writer ${writerGrantId.slice(0, 5)}`;
}

const briefOf = (grant: GrantRecord, review: ReviewRecord): Brief | undefined =>
  grant.invitation.reviewing.find((b) => b.assignmentId === review.assignmentId && b.baseDigest === review.envelope.context.baseDigest);

/** What a revision is called: its title if it has one, else its brief's. */
function revisionTitle(review: ReviewRecord, brief: Brief | undefined): string {
  const title = review.body.target === 'document-page' || review.body.target === 'entry' ? review.body.draft.title.trim() : '';
  return title || brief?.title || 'Untitled';
}

/** Who an entry is credited to, in words, or null when it names no one. */
function byline(review: ReviewRecord, brief: Brief | undefined): string | null {
  if (review.body.target !== 'entry' || brief?.target !== 'entry' || !review.body.draft.credits.length) return null;
  const names = review.body.draft.credits.map((c) => {
    const offer = brief.credits.find((o) => creditKey(o) === creditKey(c));
    return offer ? ('name' in offer ? offer.name : offer.credit) : 'credit' in c ? c.credit : c.authorId;
  });
  return `Credited to ${listFormat.format(names)}`;
}

/** Where a revision stands with this Editor, in a word and a tone. */
export function reviewState(review: ReviewRecord): { label: string; tone: Tone } {
  const d = review.decision;
  if (!d) return { label: 'Waiting for your review', tone: 'progress' };
  if (d.refused) return { label: 'Decision not sent', tone: 'danger' };
  if (!d.receipt) return { label: 'Sending your decision', tone: 'neutral' };
  if (d.decision === 'request-changes') return { label: 'Changes requested', tone: 'warning' };
  if (d.decision === 'accept') return { label: 'Approved', tone: 'good' };
  return { label: 'Rejected', tone: 'danger' };
}

const DECIDED: Record<ReviewDecision, string> = {
  'request-changes': 'You asked for changes',
  accept: 'You approved this revision',
  reject: 'You rejected this revision'
};

/** Revisions grouped into threads, each oldest first, the threads with the latest revision first. */
function threads(held: readonly ReviewRecord[]): ReviewRecord[][] {
  const byThread = new Map<string, ReviewRecord[]>();
  for (const r of [...held].sort((a, b) => a.receipt.seq - b.receipt.seq)) {
    const key = threadKey(r);
    byThread.set(key, [...(byThread.get(key) ?? []), r]);
  }
  return [...byThread.values()].sort((a, b) => b[b.length - 1].receipt.seq - a[a.length - 1].receipt.seq);
}

const badge = (state: { label: string; tone: Tone }) =>
  h('span', { class: `badge tone-${state.tone}`, 'data-status': state.label }, state.label);

// ---- The queue ----

export interface QueueOptions {
  open(submissionId: string): void;
  openAssignment(assignmentId: string): void;
}

export async function reviewQueue(grant: GrantRecord, options: QueueOptions): Promise<WriterView> {
  const list = h('div', { class: 'review-queue' });
  let disposed = false;

  async function refresh(): Promise<void> {
    if (disposed) return;
    const held = await all('reviews', { name: 'grantKey', value: grant.key });
    if (disposed) return;
    const groups = threads(held);
    list.replaceChildren(
      groups.length
        ? h(
            'ul',
            { class: 'review-list' },
            ...groups.map((thread) => {
              const latest = thread[thread.length - 1];
              const brief = briefOf(grant, latest);
              return h(
                'li',
                {},
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'review-item',
                    'data-submission': latest.submissionId,
                    on: { click: () => options.open(latest.submissionId) }
                  },
                  h(
                    'span',
                    { class: 'review-item-head' },
                    h('span', { class: 'review-item-title' }, revisionTitle(latest, brief)),
                    badge(reviewState(latest))
                  ),
                  h(
                    'span',
                    { class: 'muted small' },
                    `${brief ? briefKind(brief) : 'A submission'}, from ${writerName(grant.invitation, latest.writer.grantId)}`
                  ),
                  h('span', { class: 'muted small' }, `Revision ${thread.length}, sent ${formatTime(latest.envelope.context.createdAt)}`)
                )
              );
            })
          )
        : h(
            'p',
            { class: 'muted' },
            'Nothing is waiting for review. Submissions the site owner asked you to review appear here once their writers send them.'
          )
    );
  }

  const assignments = grant.invitation.assignments;
  const element = h(
    'div',
    {},
    h(
      'section',
      { class: 'card', 'aria-labelledby': 'queue-title' },
      h('h1', { id: 'queue-title', class: 'card-title' }, 'Review queue'),
      h(
        'p',
        { class: 'muted' },
        'What writers sent for the site owner, sealed for you to review as well. It opens only in this browser, and your decision is signed and sealed for the site owner and the writer.'
      ),
      list
    ),
    assignments.length
      ? h(
          'section',
          { class: 'card', 'aria-labelledby': 'assignments-title' },
          h('h2', { id: 'assignments-title', class: 'card-title' }, 'Your assignments'),
          h(
            'ul',
            { class: 'choice-list' },
            ...assignments.map((a) =>
              h(
                'li',
                {},
                h(
                  'button',
                  { type: 'button', class: 'button', on: { click: () => options.openAssignment(a.brief.assignmentId) } },
                  a.brief.title
                )
              )
            )
          )
        )
      : null
  );
  await refresh();
  return {
    element,
    refresh,
    flush: async () => true,
    dispose() {
      disposed = true;
    }
  };
}

// ---- Drawing compared content ----

/** Finds an attached photo's address on the page, by its attachment ID, for one side of a comparison. */
type Pictures = (attachmentId: string) => string | null;

function drawText(ops: readonly TextOp[]): Node[] {
  if (!ops.length) return [h('span', { class: 'muted' }, 'Empty')];
  return ops.map((o) =>
    o.op === 'same' ? document.createTextNode(o.text) : h(o.op === 'add' ? 'ins' : 'del', { class: `diff-${o.op}` }, o.text)
  );
}

function drawRun(run: EditorialRun): Node[] {
  return run.map((span) => {
    let node: Node = document.createTextNode(span.text);
    if (span.code) node = h('code', {}, node);
    if (span.em) node = h('em', {}, node);
    if (span.strong) node = h('strong', {}, node);
    // A link is shown, never followed from here: its address is said beside it.
    if (span.link) node = h('span', { class: 'diff-link', title: describeLink(span.link) }, node);
    return node;
  });
}

/** Links a run holds, said in words, for a change only its links show. */
function linksOf(run: EditorialRun): string[] {
  return run.flatMap((s) => (s.link ? [`“${s.text}” links to ${describeLink(s.link)}`] : []));
}

function picture(ref: ImageRef | null, pictures: Pictures, label?: string): HTMLElement {
  const source = ref?.source ?? null;
  const url = source && 'attachmentId' in source ? pictures(source.attachmentId) : null;
  const shown = !source
    ? h('div', { class: 'diff-picture-missing' }, 'No picture')
    : url
      ? h('img', { class: 'diff-picture-img', src: url, alt: ref?.alt ?? '' })
      : h(
          'div',
          { class: 'diff-picture-missing' },
          'attachmentId' in source ? 'Photo not held in this browser' : 'A picture from the site’s library'
        );
  const description = !source ? null : ref?.decorative ? 'Decorative' : ref?.alt ? `Description: ${ref.alt}` : 'No description';
  return h(
    'figure',
    { class: 'diff-picture' },
    label ? h('span', { class: 'diff-side' }, label) : null,
    shown,
    description ? h('figcaption', { class: 'muted small' }, description) : null
  );
}

const BLOCK_TAG: Record<string, 'p' | 'h2' | 'h3' | 'h4' | 'blockquote' | 'pre'> = {
  p: 'p',
  h2: 'h2',
  h3: 'h3',
  h4: 'h4',
  blockquote: 'blockquote',
  pre: 'pre'
};
const BLOCK_NAME: Record<string, string> = {
  p: 'a paragraph',
  h2: 'a heading',
  h3: 'a subheading',
  h4: 'a minor heading',
  blockquote: 'a quote',
  pre: 'code',
  ul: 'a bulleted list',
  ol: 'a numbered list',
  check: 'a checklist',
  table: 'a table',
  image: 'a picture',
  hr: 'a divider'
};

function listTag(type: string): 'ul' | 'ol' {
  return type === 'ol' ? 'ol' : 'ul';
}

/** One block as it reads, its pictures found by `pictures`. */
function drawBlock(block: Block, pictures: Pictures): HTMLElement {
  switch (block.type) {
    case 'p':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'blockquote':
    case 'pre':
      return h(BLOCK_TAG[block.type], { class: 'diff-text' }, ...drawRun(block.spans));
    case 'ul':
    case 'ol':
    case 'check':
      return h(listTag(block.type), { class: `diff-list list-${block.type}` }, ...block.items.map((item) => h('li', {}, ...drawRun(item))));
    case 'table':
      return h(
        'div',
        { class: 'rt-table-scroll' },
        h(
          'table',
          { class: 'rt-table' },
          h(
            'tbody',
            {},
            ...block.rows.map((row, r) => h('tr', {}, ...row.map((cell) => h(block.head && r === 0 ? 'th' : 'td', {}, ...drawRun(cell)))))
          )
        )
      );
    case 'image':
      return h('div', {}, picture(block.image, pictures), block.caption ? h('p', { class: 'muted small' }, block.caption) : null);
    case 'hr':
      return h('hr', { class: 'diff-rule' });
  }
}

function drawItems(type: string, items: readonly ItemDiff[]): HTMLElement {
  return h(
    listTag(type),
    { class: `diff-list list-${type}` },
    ...items.map((item) => {
      if (item.op === 'change')
        return h('li', { class: 'diff-changed' }, ...drawText(item.text), item.formatting ? note('Formatting or links changed') : null);
      const content = drawRun(item.run);
      return h(
        'li',
        { class: item.op === 'same' ? '' : `diff-${item.op}-block` },
        ...(item.op === 'same' ? content : [h(item.op === 'add' ? 'ins' : 'del', { class: `diff-${item.op}` }, ...content)])
      );
    })
  );
}

const note = (text: string) => h('span', { class: 'diff-note' }, text);

/** A block that was added or removed, marked as such for sight and for screen readers. */
function marked(op: 'add' | 'del', content: HTMLElement): HTMLElement {
  return h(
    'div',
    { class: `diff-block diff-${op}-block` },
    h('span', { class: 'visually-hidden' }, op === 'add' ? 'Added: ' : 'Removed: '),
    content
  );
}

function drawChange(d: Extract<BlockDiff, { op: 'change' }>, before: Pictures, after: Pictures): HTMLElement {
  const notes: (HTMLElement | null)[] = [d.retyped ? note(`Was ${BLOCK_NAME[d.before.type] ?? 'another kind of block'}`) : null];
  let body: HTMLElement;
  if (d.text && 'spans' in d.after) {
    body = h(BLOCK_TAG[d.after.type], { class: 'diff-text' }, ...drawText(d.text));
    if (d.formatting && 'spans' in d.before) {
      const links = [...new Set([...linksOf(d.before.spans), ...linksOf(d.after.spans)])];
      notes.push(note('Formatting or links changed. It read:'), h('div', { class: 'diff-was' }, drawBlock(d.before, before)));
      if (links.length) notes.push(h('p', { class: 'muted small' }, `Now: ${linksOf(d.after.spans).join('; ') || 'no links'}.`));
    }
  } else if (d.items && 'items' in d.after) body = drawItems(d.after.type, d.items);
  else if (d.cells && d.after.type === 'table') {
    const head = d.after.head;
    body = h(
      'div',
      { class: 'rt-table-scroll' },
      h(
        'table',
        { class: 'rt-table' },
        h(
          'tbody',
          {},
          ...d.cells.map((row, r) => h('tr', {}, ...row.map((cell) => h(head && r === 0 ? 'th' : 'td', {}, ...drawText(cell)))))
        )
      )
    );
    if (d.formatting) notes.push(note('Formatting or links changed in a cell'));
  } else if (d.before.type === 'image' && d.after.type === 'image') {
    body = h(
      'div',
      {},
      d.picture
        ? h('div', { class: 'diff-pictures' }, picture(d.before.image, before, 'Before'), picture(d.after.image, after, 'After'))
        : picture(d.after.image, after),
      d.text?.some((o) => o.op !== 'same')
        ? h('p', { class: 'small' }, 'Caption: ', ...drawText(d.text))
        : d.after.caption
          ? h('p', { class: 'muted small' }, d.after.caption)
          : null
    );
  } else body = h('div', {}, marked('del', drawBlock(d.before, before)), marked('add', drawBlock(d.after, after)));
  return h('div', { class: 'diff-block diff-changed' }, h('span', { class: 'visually-hidden' }, 'Changed: '), body, ...notes);
}

/** Unchanged blocks this many or more in a row are folded, but for the first and last. */
const FOLD = 4;

function drawBlocks(blocks: readonly BlockDiff[], before: Pictures, after: Pictures): HTMLElement {
  const either: Pictures = (id) => after(id) ?? before(id);
  const out: Node[] = [];
  for (let i = 0; i < blocks.length;) {
    const d = blocks[i];
    if (d.op === 'same') {
      let j = i;
      while (j < blocks.length && blocks[j].op === 'same') j++;
      const run = blocks.slice(i, j) as Extract<BlockDiff, { op: 'same' }>[];
      const draw = (x: Extract<BlockDiff, { op: 'same' }>) => h('div', { class: 'diff-block diff-same' }, drawBlock(x.block, either));
      if (run.length >= FOLD) {
        out.push(
          draw(run[0]),
          h(
            'details',
            { class: 'diff-fold' },
            h('summary', { class: 'muted small' }, `${run.length - 2} unchanged blocks`),
            ...run.slice(1, -1).map(draw)
          ),
          draw(run[run.length - 1])
        );
      } else out.push(...run.map(draw));
      i = j;
      continue;
    }
    if (d.op === 'add') out.push(marked('add', drawBlock(d.block, after)));
    else if (d.op === 'del') out.push(marked('del', drawBlock(d.block, before)));
    else out.push(drawChange(d, before, after));
    i++;
  }
  if (!out.length) out.push(h('p', { class: 'muted' }, 'Empty'));
  return h('div', { class: 'diff-rich' }, ...out);
}

function drawValue(value: ValueDiff, changed: boolean, before: Pictures, after: Pictures): HTMLElement {
  switch (value.kind) {
    case 'text':
      return h('p', { class: 'diff-value' }, ...drawText(value.ops));
    case 'rich':
      return drawBlocks(value.blocks, before, after);
    case 'image':
      if (!changed) return picture(value.after, (id) => after(id) ?? before(id));
      return h(
        'div',
        { class: 'diff-pictures' },
        value.before ? picture(value.before, before, 'Before') : picture(null, before, 'Before'),
        value.after ? picture(value.after, after, 'After') : picture(null, after, 'After')
      );
  }
}

function drawSections(sections: readonly DiffSection[], before: Pictures, after: Pictures): HTMLElement {
  return h(
    'div',
    { class: 'diff' },
    ...sections.map((s) =>
      h(
        'section',
        { class: 'diff-section' },
        h('h2', { class: 'section-title' }, s.title),
        ...s.rows.map((row) =>
          h(
            'div',
            { class: row.changed ? 'diff-row changed' : 'diff-row', 'data-changed': row.changed ? 'true' : 'false' },
            h('div', { class: 'diff-label' }, row.label, row.changed ? h('span', { class: 'badge tone-warning' }, 'Changed') : null),
            drawValue(row.value, row.changed, before, after)
          )
        )
      )
    )
  );
}

// ---- One revision ----

export interface DetailOptions {
  open(submissionId: string): void;
  back(): void;
}

/** The base a revision is compared with: its brief's starting content, or an earlier revision by its key. */
type Base = 'brief' | string;

export async function reviewDetail(
  client: MailboxClient,
  grant: GrantRecord,
  submissionId: string,
  options: DetailOptions
): Promise<WriterView | null> {
  const key = reviewKey(grant, submissionId);
  const first = await get('reviews', key);
  if (!first) return null;
  const brief = briefOf(grant, first);
  let review: ReviewRecord = first;
  let held: ReviewRecord[] = await all('reviews', { name: 'grantKey', value: grant.key });
  let disposed = false;
  /** The photo addresses the comparison on screen uses, let go when another replaces it or the view goes. */
  let shownUrls: string[] = [];
  let drawing = 0;
  const revoke = (list: readonly string[]) => list.forEach((url) => URL.revokeObjectURL(url));

  const thread = () => held.filter((r) => threadKey(r) === threadKey(review)).sort((a, b) => a.receipt.seq - b.receipt.seq);
  const earlierDecided = () => thread().filter((r) => r.receipt.seq < review.receipt.seq && r.decision);
  // The latest earlier revision this Editor decided on, when there is one: what the writer was answering.
  let base: Base = earlierDecided().at(-1)?.key ?? 'brief';

  /** Object addresses for one revision's photos, each also put in `made` to be let go later. */
  async function picturesOf(r: ReviewRecord | null, made: string[]): Promise<Pictures> {
    const found = new Map<string, string>();
    for (const p of r?.photos ?? []) {
      const file = await get('reviewPhotos', `${r!.key}/${p.attachmentId}`);
      if (!file) continue;
      const url = URL.createObjectURL(file.blob);
      made.push(url);
      found.set(p.attachmentId, url);
    }
    return (id) => found.get(id) ?? null;
  }
  const revisionOf = (r: ReviewRecord): Revision => ({ body: r.body, photos: r.photos });

  const comparison = h('div', { class: 'review-comparison' });
  const compareId = uid('compare');
  const compare = h('select', {
    id: compareId,
    class: 'input compact',
    on: { change: () => void drawComparison(compare.value) }
  }) as HTMLSelectElement;
  const summary = h('p', { class: 'muted small', role: 'status' });

  async function drawComparison(chosen: Base): Promise<void> {
    base = chosen;
    const at = ++drawing;
    const baseReview = chosen === 'brief' ? null : (held.find((r) => r.key === chosen) ?? null);
    const made: string[] = [];
    const before = await picturesOf(baseReview, made);
    const after = await picturesOf(review, made);
    // Another comparison was asked for meanwhile, or the view went: this one is not shown.
    if (disposed || at !== drawing || !brief) return revoke(made);
    revoke(shownUrls);
    shownUrls = made;
    const sections = compareRevision(brief, baseReview ? revisionOf(baseReview) : null, revisionOf(review));
    const changes = changeCount(sections);
    summary.textContent = changes === 0 ? 'Nothing changed.' : changes === 1 ? 'One part changed.' : `${changes} parts changed.`;
    comparison.replaceChildren(drawSections(sections, before, after));
  }

  function drawCompare(): void {
    const options = [
      h('option', { value: 'brief', selected: base === 'brief' }, 'What the site owner sent the writer'),
      ...earlierDecided().map((r) =>
        h('option', { value: r.key, selected: base === r.key }, `Revision ${thread().indexOf(r) + 1}, which you reviewed`)
      )
    ];
    compare.replaceChildren(...options);
  }

  const history = h('div', {});
  function drawHistory(): void {
    const revisions = thread();
    history.replaceChildren(
      h(
        'section',
        { class: 'history', 'aria-labelledby': 'revisions-title' },
        h('h2', { id: 'revisions-title', class: 'section-title' }, 'Revisions'),
        h(
          'ol',
          { class: 'history-list' },
          ...revisions.map((r, i) => {
            const state = reviewState(r);
            const current = r.key === review.key;
            return h(
              'li',
              { class: 'history-item', 'data-submission': r.submissionId, 'aria-current': current ? 'true' : false },
              h(
                'div',
                { class: 'history-head' },
                current
                  ? h('span', { class: 'history-title' }, `Revision ${i + 1}, shown here`)
                  : h(
                      'button',
                      { type: 'button', class: 'link-button history-title', on: { click: () => options.open(r.submissionId) } },
                      `Revision ${i + 1}`
                    ),
                badge(state)
              ),
              h('p', { class: 'muted small' }, `Sent ${formatTime(r.envelope.context.createdAt)}`),
              r.decision?.feedback ? h('blockquote', { class: 'feedback' }, r.decision.feedback) : null
            );
          })
        )
      )
    );
  }

  const banner = h('div', {});
  const decisionArea = h('section', { class: 'decision', 'aria-labelledby': 'decision-title' });
  const feedback = h('textarea', { id: uid('feedback'), class: 'input', rows: 4, maxLength: 20_000 }) as HTMLTextAreaElement;
  const decisionError = h('p', { class: 'field-error', role: 'alert', hidden: true });
  let deciding = false;
  let drawnState = '';

  function drawDecision(): void {
    const problem = decisionProblem(grant, review, held);
    const d = review.decision;
    const state = JSON.stringify([d?.decision, !!d?.receipt, d?.refused, d?.problem, problem, deciding]);
    // Redrawn only when where it stands changes, so feedback being typed is never lost to a refresh.
    if (state === drawnState) return;
    drawnState = state;
    const title = h('h2', { id: 'decision-title', class: 'section-title' }, 'Your decision');
    if (d) {
      const sent = d.receipt
        ? 'Signed for this exact revision and sent to the site owner and the writer.'
        : d.refused
          ? (d.problem ?? 'The mailbox refused it.')
          : (d.problem ?? 'Signed for this exact revision and on its way to the site owner and the writer.');
      replace(
        decisionArea,
        title,
        h(
          'div',
          { class: 'history-head' },
          h('span', {}, `${DECIDED[d.decision]} on ${formatTime(d.decidedAt)}.`),
          badge(reviewState(review))
        ),
        h('p', { class: 'muted' }, sent),
        d.feedback ? h('blockquote', { class: 'feedback' }, d.feedback) : null,
        !d.receipt && !d.refused && grant.claim.expiresAt > Date.now()
          ? h(
              'button',
              {
                type: 'button',
                class: 'button small',
                on: {
                  click: async (e) => {
                    (e.currentTarget as HTMLButtonElement).disabled = true;
                    review = await sendDecision(client, grant, review);
                    await refresh();
                  }
                }
              },
              'Try again now'
            )
          : null
      );
      return;
    }
    if (problem) {
      replace(decisionArea, title, h('p', { class: 'muted' }, problem));
      return;
    }
    const button = (label: string, decision: ReviewDecision, cls: string) =>
      h('button', { type: 'button', class: cls, disabled: deciding, on: { click: () => void decideNow(decision) } }, label);
    replace(
      decisionArea,
      title,
      h(
        'div',
        { class: 'field' },
        h('label', { class: 'label', for: feedback.id }, 'Feedback for the writer'),
        h(
          'p',
          { class: 'help' },
          'Sealed for the writer and the site owner with your decision. Say what to change when you ask for changes.'
        ),
        feedback,
        decisionError
      ),
      h(
        'div',
        { class: 'row decision-actions' },
        button('Request changes', 'request-changes', 'button'),
        button('Reject', 'reject', 'button danger'),
        h('span', { class: 'spacer' }),
        button('Approve this revision', 'accept', 'button primary')
      )
    );
  }

  async function decideNow(decision: ReviewDecision): Promise<void> {
    if (deciding) return;
    decisionError.hidden = true;
    if (decision === 'request-changes' && !feedback.value.trim()) {
      decisionError.textContent = 'Say what the writer should change.';
      decisionError.hidden = false;
      feedback.focus();
      return;
    }
    const number = thread().findIndex((r) => r.key === review.key) + 1;
    if (decision === 'accept') {
      const ok = await confirmDialog(
        `Approve revision ${number}?`,
        'Your approval is signed for exactly this revision. If the writer changes it later, the change needs a review of its own.',
        'Approve'
      );
      if (!ok) return;
    }
    if (decision === 'reject') {
      const ok = await confirmDialog(
        `Reject revision ${number}?`,
        'The writer and the site owner see that you rejected it, with your feedback if you wrote any.',
        'Reject',
        true
      );
      if (!ok) return;
    }
    if (disposed) return;
    deciding = true;
    drawDecision();
    let outcome: ReviewRecord | string;
    try {
      outcome = await decide(client, grant, review, decision, feedback.value);
    } catch (error) {
      outcome = error instanceof Error ? error.message : 'The decision could not be sealed.';
    } finally {
      deciding = false;
    }
    if (typeof outcome === 'string') {
      drawnState = '';
      drawDecision();
      decisionError.textContent = outcome;
      decisionError.hidden = false;
      announce(outcome);
      return;
    }
    review = outcome;
    announce(outcome.decision?.receipt ? 'Your decision was sent.' : 'Your decision is saved and waits to be sent.');
    await refresh();
  }

  async function refresh(): Promise<void> {
    if (disposed) return;
    held = await all('reviews', { name: 'grantKey', value: grant.key });
    const now = held.find((r) => r.key === key);
    if (disposed || !now) return;
    review = now;
    const newer = superseded(review, held) ? thread().at(-1) : undefined;
    banner.replaceChildren(
      newer
        ? h(
            'div',
            { class: 'banner warning', role: 'status' },
            'The writer sent a newer revision since this one. ',
            h(
              'button',
              { type: 'button', class: 'link-button', on: { click: () => options.open(newer.submissionId) } },
              'Open the latest revision'
            )
          )
        : ''
    );
    drawHistory();
    drawCompare();
    drawDecision();
  }

  const instructions = brief?.instructions.trim();
  const credited = byline(review, brief);
  const writerNote = review.body.note?.trim();
  const element = h(
    'article',
    { class: 'review' },
    h('button', { type: 'button', class: 'button small', on: { click: () => options.back() } }, 'Review queue'),
    h(
      'header',
      { class: 'brief' },
      h('p', { class: 'eyebrow' }, brief ? briefKind(brief) : 'A submission'),
      h('h1', { class: 'brief-title' }, brief?.title ?? 'A submission'),
      h('p', { class: 'review-from' }, `From ${writerName(grant.invitation, review.writer.grantId)}`, credited ? `. ${credited}.` : '.'),
      instructions ? h('details', { class: 'instructions' }, h('summary', {}, 'What the site owner asked for'), instructions) : null
    ),
    banner,
    writerNote
      ? h(
          'section',
          { class: 'form-section' },
          h('h2', { class: 'section-title' }, 'Note from the writer'),
          h('blockquote', { class: 'feedback' }, writerNote)
        )
      : null,
    h('div', { class: 'compare-bar' }, h('label', { class: 'label', for: compareId }, 'Compared with'), compare, summary),
    brief
      ? comparison
      : h('p', { class: 'banner warning' }, 'The brief this revision answers is no longer on this link, so it cannot be compared.'),
    decisionArea,
    history
  );

  await refresh();
  await drawComparison(base);
  return {
    element,
    refresh,
    flush: async () => true,
    dispose() {
      disposed = true;
      revoke(shownUrls);
      shownUrls = [];
    }
  };
}
