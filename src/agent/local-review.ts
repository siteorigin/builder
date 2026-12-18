/** A fresh read identifies a field. Show the author what a small
 * model would remove, even when it rewrites a list or page instead of calling
 * edit_section. Also check unexpected link destinations, moves, number-only
 * replacements and quoted paragraphs that would be split into a heading and body. */
import { applyOperations } from '@pipeline/apply';
import { maskCode } from '@shared/chat-mentions';
import { describeLink } from '@shared/find-content';
import { named } from './completeness';
import { mentionedItems } from './local-items';
import { quotedLabels, quotedPassages, similarHeadingElsewhere } from './local-buttons';
import { paragraphHint } from './section-edit';
import { richTextToPlain, toRichText } from '@shared/richtext';
import { isLocalStudent } from '@shared/ai-students';
import { placementItems } from '@shared/item-styles';
import { treeFor } from '@shared/model';
import type { EditOperation } from '@shared/ops';
import { ownerLabel } from '@shared/owner-label';
import type { PageDoc, ProjectState } from '@shared/types';
import type { RunAttempt } from './orchestrator-attempt';
import { refused } from './orchestrator-project';
import { askUser } from './orchestrator-questions';

const clean = (s: string) =>
  s
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
    .trim()
    .slice(0, 96)
    .replace(/[\uD800-\uDBFF]$/u, '');

function excerpt(fields: Record<string, unknown>) {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'id' || /^(icon|color|variant|style)$/.test(key) || typeof value !== 'string') continue;
    const part = clean(value);
    if (part) parts.push(part);
    if (parts.length === 2) break;
  }
  return parts.length ? ' “' + parts.join(', ') + '”' : '';
}

function pageTarget(state: ProjectState, value: unknown) {
  if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'page' || !('target' in value)) return;
  const id = value.target;
  if (typeof id === 'string' && Object.hasOwn(state.pages, id)) return state.pages[id];
}

function mentioned(text: string, page: PageDoc) {
  return text.includes(page.id) || (page.route !== '/' && text.includes(page.route)) || named(text, page);
}

type Change = Extract<
  EditOperation,
  {
    type:
      | 'node.move'
      | 'node.remove'
      | 'node.removeKeepContent'
      | 'instance.listRemove'
      | 'instance.listMove'
      | 'instance.setProp'
      | 'instance.resetProp';
  }
>;
function needsReview(before: ProjectState, op: EditOperation): op is Change {
  if (
    op.type === 'node.move' ||
    op.type === 'node.remove' ||
    op.type === 'node.removeKeepContent' ||
    op.type === 'instance.listRemove' ||
    op.type === 'instance.listMove'
  )
    return true;
  if (op.type !== 'instance.setProp' && op.type !== 'instance.resetProp') return false;
  // A page link can arrive as a route, a page ID or a URL object. Inspect the
  // destination the engine actually resolves, including in a single menu cell.
  const node = treeFor(before, op.owner)?.nodes[op.nodeId];
  if (node?.kind !== 'instance') return false;
  const field = before.components[node.definitionId]?.properties[op.prop];
  if (field?.type === 'link') return true;
  if (field?.type === 'string' && op.type === 'instance.setProp') return numberText(op.value);
  if (field?.type !== 'list' || op.type !== 'instance.setProp') return false;
  return !op.field || field.fields[op.field]?.type === 'link' || (field.fields[op.field]?.type === 'string' && numberText(op.value));
}

// A generated count or position can end up as a literal heading. A number
// supplied by the author is a normal edit, even in a multilingual request.
function numberText(value: unknown): value is string {
  return typeof value === 'string' && /\p{Nd}/u.test(value) && /^[\p{Nd}\s.,:%+()/-]+$/u.test(value);
}

function suppliedNumber(request: string, text: string) {
  const query = request.normalize('NFKC');
  const value = text.normalize('NFKC').trim();
  // Avoid taking the 100 in 1000 or 100.5 as confirmation for a new heading.
  for (let i = query.indexOf(value); i >= 0; i = query.indexOf(value, i + 1)) {
    if (/\p{Nd}[.,]?$/u.test(query.slice(Math.max(0, i - 3), i))) continue;
    if (!/^[.,]?\p{Nd}/u.test(query.slice(i + value.length, i + value.length + 3))) return true;
  }
  return false;
}

interface Review {
  removals: string[];
  links: string[];
  moves?: string[];
  orders?: string[];
  replacements?: string[];
  splits?: string[];
  destinations?: string[];
  headings?: string[];
}

function* insertedItems(operations: EditOperation[]): Generator<unknown> {
  for (const op of operations) {
    if (op.type === 'instance.listInsert') yield op.item;
    if (op.type !== 'node.insert' || !op.props) continue;
    yield op.props;
    for (const value of Object.values(op.props)) if (Array.isArray(value)) yield* value;
  }
}

// A paragraph intended for the page can end up inside an FAQ. Look for
// a single copy repeated in both fields or one quoted sentence cut in two.
function misplacedQuestion(operations: EditOperation[], request: string) {
  const words = (s: string) => s.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
  const sentence = (s: string) =>
    words(s)
      .replace(/ ?[,،、] ?/gu, ' ')
      .replace(/[.!。]+$/u, '')
      .trim();
  let source: string | undefined;
  let quotes: Set<string> | undefined;
  for (const item of insertedItems(operations)) {
    if (!item || typeof item !== 'object' || !('question' in item) || !('answer' in item) || typeof item.question !== 'string') continue;
    const question = words(item.question);
    const answer = words(richTextToPlain(toRichText(item.answer)));
    if (!question || !answer) continue;
    if (question === answer) {
      source ??= words(request);
      const start = source.indexOf(question);
      // Two explicit copies can be intentional.
      if (start < 0 || source.lastIndexOf(question) !== start) continue;
      return 'That would repeat the same text as both the question and the answer.';
    }

    // Do not remove a question mark the author actually supplied between the
    // two parts. A model can invent one at a comma or word boundary.
    quotes ??= new Set(quotedPassages(request).map(sentence));
    const first = question.replace(/[?,؟،、]$/u, '').trimEnd();
    if (!first || !quotes.has(sentence(first + ' ' + answer))) continue;
    return 'That would split one quoted sentence into a question and answer inside the FAQ. Keep the sentence together.';
  }
}

// A new row of cards can have the right titles and descriptions but lose
// the prices. Only compare when the author quoted a label and one price for
// each row, in order. Ignore amounts elsewhere in the request.
function incompletePrices(operations: EditOperation[], request: string) {
  if (!/\p{Sc}/u.test(request) || !operations.some((op) => op.type === 'node.insert')) return false;
  const quoted = [...quotedLabels(request)];
  if (quoted.length < 4) return false;
  function amounts(text: string) {
    const value = text.normalize('NFKC').replace(/(\p{Nd}) +(?=\p{Nd})/gu, '$1');
    const matches = value.match(/\p{Sc}\s*\p{Nd}+(?:[.,]\p{Nd}+)*|(?<![\p{Nd}.,])\p{Nd}+(?:[.,]\p{Nd}+)*\s*\p{Sc}/gu) ?? [];
    return matches.map((m) => m.replace(/\s+/gu, '').replace(/^(\p{Sc})(.+)$/u, '$2$1'));
  }
  function incomplete(rows: unknown) {
    if (!Array.isArray(rows) || rows.length < 2 || rows.length * 2 > quoted.length) return false;
    const labels: number[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') return false;
      const label = row.title ?? row.name ?? row.label;
      if (typeof label !== 'string') return false;
      const at = quoted.indexOf(label.trim());
      if (at < 0 || at <= (labels.at(-1) ?? -1)) return false;
      labels.push(at);
    }
    const prices = labels.map((start, i) => quoted.slice(start + 1, labels[i + 1]).flatMap(amounts));
    if (prices.some((group) => group.length !== 1)) return false;
    return rows.some((row, i) => !Object.values(row).some((value) => typeof value === 'string' && amounts(value).includes(prices[i][0])));
  }
  return operations.some((op) => op.type === 'node.insert' && op.props && Object.values(op.props).some(incomplete));
}

function paragraphRecovery(attempt: RunAttempt, operations: EditOperation[]) {
  if (!attempt.toolCaps.sectionInserts || attempt.rebuild) return '';
  const [op] = operations;
  const single = operations.length === 1 && op.type === 'instance.listInsert' && op.owner.kind === 'page';
  return paragraphHint(attempt.session.state, single ? op.nodeId : undefined);
}

// A section can use its heading and paragraph as separate display fields.
// If both are pieces of a single quotation, let the author see that split.
function splitParagraph(ops: EditOperation[], request: string) {
  const words = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
      .trim();
  const splits: string[] = [];
  let quotes: Set<string> | undefined;
  for (const op of ops) {
    if (op.type !== 'node.insert' || !op.props || typeof op.props.heading !== 'string' || !op.props.body) continue;
    const heading = op.props.heading.trim();
    if (!heading || heading.length > 160) continue;
    const body = richTextToPlain(toRichText(op.props.body)).trim();
    if (!body || !words(heading) || !words(body)) continue;
    quotes ??= new Set([...quotedLabels(request)].map(words));
    if (quotes.has(words(heading + ' ' + body)))
      splits.push('The heading would be “' + clean(heading) + '” and the paragraph would start with “' + clean(body) + '”.');
  }
  return splits;
}

export function localReviewDetails(before: ProjectState, operations: EditOperation[], request: string): Review {
  const changes = operations.filter((op): op is Change => needsReview(before, op));
  const removals: string[] = [],
    links: string[] = [];
  const review: Review = { removals, links };
  const splits = splitParagraph(operations, request);
  if (splits.length) review.splits = splits;
  if (!changes.length) return review;
  const { state: after } = applyOperations(before, operations);
  const seen = new Set<string>();
  function checkNumber(label: string, previous: unknown, proposed: unknown) {
    if (typeof previous !== 'string' || !previous.trim() || previous === proposed || !numberText(proposed)) return;
    const value = clean(proposed);
    if (suppliedNumber(request, proposed)) return;
    (review.replacements ??= []).push(label + ' would change from “' + clean(previous) + '” to “' + value + '”.');
  }
  function checkLink(label: string, previous: unknown, proposed: unknown) {
    const from = pageTarget(before, previous);
    const to = pageTarget(after, proposed);
    if (!from || from.id === to?.id) return;
    // A buried link edit can be unrelated to any page in the request. Check
    // a new page against the author's words even if the old one wasn't named.
    if (to ? mentioned(request, to) : !mentioned(request, from)) return;
    const target = (page: PageDoc) => clean(page.title) + ' (' + clean(page.route) + ')';
    const destination = to ? target(to) : clean(describeLink(after, proposed));
    links.push(label + ' would change from ' + target(from) + ' to ' + destination + '.');
  }
  for (const op of changes) {
    const { owner, nodeId } = op;
    const tree = treeFor(before, owner);
    const node = tree?.nodes[nodeId];
    if (!node || !tree) continue;
    const next = treeFor(after, owner)?.nodes[nodeId];
    const def = node.kind === 'instance' ? before.components[node.definitionId] : undefined;
    const where = clean(ownerLabel(before, owner)) + (owner.kind === 'page' ? ' (' + clean(before.pages[owner.id].route) + ')' : '');
    const index = tree.rootIds.indexOf(nodeId);
    const label = where + ', ' + (index < 0 ? '' : 'section ' + (index + 1) + ', ') + clean(node.name || def?.name || node.kind);
    const key = JSON.stringify([
      owner.kind,
      owner.id,
      nodeId,
      'prop' in op ? ['prop', op.prop] : op.type === 'node.move' ? 'move' : 'remove'
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (op.type === 'node.move') {
      const to = treeFor(after, owner)?.rootIds.indexOf(nodeId) ?? -1;
      if (!def || node.kind !== 'instance' || index < 0 || to < 0 || to === index) continue;
      for (const [key, list] of Object.entries(def.properties)) {
        if (list.type !== 'list' || list.feed || Object.hasOwn(node.listSources ?? {}, key)) continue;
        const rows = placementItems(def, node, key);
        const matches = mentionedItems(request, list, rows);
        if (!matches.length) continue;
        const namedRows = matches.map((m) => 'item ' + m.item + ' (“' + clean(m.label) + '”)').join(' and ');
        (review.moves ??= []).push(
          label +
            ' would move to position ' +
            (to + 1) +
            '. Your request mentions ' +
            namedRows +
            '. All ' +
            rows.length +
            ' items would move together.'
        );
        break;
      }
      continue;
    }
    if (!('prop' in op)) {
      if (!next) removals.push(label + (node.kind === 'instance' ? excerpt(node.props) : ''));
      continue;
    }
    if (!def || node.kind !== 'instance' || next?.kind !== 'instance') continue;
    const field = def.properties[op.prop];
    if (field?.type === 'string') {
      checkNumber(label + ', ' + clean(field.label || op.prop), node.props[op.prop] ?? field.default, next.props[op.prop] ?? field.default);
      continue;
    }
    if (field?.type === 'link') {
      checkLink(label + ', ' + clean(field.label || op.prop), node.props[op.prop] ?? field.default, next.props[op.prop] ?? field.default);
      continue;
    }
    if (field?.type !== 'list') continue;
    const rows = placementItems(def, node, op.prop);
    const ordered = placementItems(def, next, op.prop);
    const kept = new Map(ordered.map((row) => [row.id, row]));
    // Moving a neighbouring row can produce exactly the requested order. Compare
    // the other rows by ID in the final list, independent of the operation chosen.
    if (
      rows.length === ordered.length &&
      rows.some((row, i) => row.id !== ordered[i].id) &&
      rows.every((row) => kept.has(row.id)) &&
      !Object.hasOwn(node.listSources ?? {}, op.prop)
    ) {
      const [match, other] = mentionedItems(request, field, rows);
      if (match && other) {
        // Two named rows may be a move relative to a neighbour. Show the
        // proposed positions if they would still be apart, or if unrelated
        // rows would change order. Never infer a direction from the wording.
        const first = rows[match.item - 1].id;
        const second = rows[other.item - 1].id;
        const a = ordered.findIndex((row) => row.id === first) + 1;
        const b = ordered.findIndex((row) => row.id === second) + 1;
        const unrelated = (row: { id: string }) => row.id !== first && row.id !== second;
        const rest = ordered.filter(unrelated);
        if (Math.abs(a - b) !== 1 || rows.filter(unrelated).some((row, i) => row.id !== rest[i].id)) {
          (review.orders ??= []).push(
            label +
              ', ' +
              clean(field.label || op.prop) +
              '. “' +
              clean(match.label) +
              '” would be in position ' +
              a +
              ' and “' +
              clean(other.label) +
              '” in position ' +
              b +
              '.'
          );
        }
      } else if (match) {
        const namedId = rows[match.item - 1].id;
        const others = ordered.filter((row) => row.id !== namedId);
        if (rows.filter((row) => row.id !== namedId).some((row, i) => row.id !== others[i].id)) {
          const position = ordered.findIndex((row) => row.id === namedId) + 1;
          (review.orders ??= []).push(
            label +
              ', ' +
              clean(field.label || op.prop) +
              '. You mentioned item ' +
              match.item +
              ' (“' +
              clean(match.label) +
              '”). It would ' +
              (position === match.item ? 'stay in' : 'move to') +
              ' position ' +
              position +
              '. The order of other items would also change.'
          );
        }
      }
    }
    const cells = Object.entries(field.fields).filter(([, cell]) => cell.type === 'link' || cell.type === 'string');
    rows.forEach((row, i) => {
      const proposed = kept.get(row.id);
      if (proposed && !cells.length) return;
      const item = label + ', ' + clean(field.label || op.prop) + ', item ' + (i + 1) + excerpt(row);
      if (!proposed) {
        removals.push(item);
        return;
      }
      for (const [name, cell] of cells) {
        const check = cell.type === 'link' ? checkLink : checkNumber;
        check(item + ', ' + clean(cell.label || name), row[name] ?? cell.default, proposed[name] ?? cell.default);
      }
    });
  }
  return review;
}

// In a whole-site request a model can read a valid page and then insert
// supplied copy there even though the referenced section is on another page.
// Do not infer a different destination or silently move the author's edit.
function checkInsertionPage(state: ProjectState, operations: EditOperation[], request: string): string | undefined {
  const inserts = operations.filter((op) => op.type === 'node.insert');
  if (inserts.length !== 1) return;
  const op = inserts[0];
  if (op.owner.kind !== 'page' || op.parentId || !op.props) return;
  const target = state.pages[op.owner.id];
  if (!target) return;
  const body = op.props.body ? richTextToPlain(toRichText(op.props.body)).trim() : '';
  const heading = typeof op.props.heading === 'string' ? op.props.heading.trim() : '';
  const copy = body || heading;
  if (!copy || !request.includes(copy)) return;
  const instruction = request.replaceAll(copy, ' ');
  if (mentioned(instruction, target)) return;

  // Quoted section headings and standalone acronyms can be identified
  // without interpreting the rest of the sentence in a particular language.
  const labels = quotedLabels(instruction);
  for (const token of instruction.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []) {
    if (/^\p{Lu}{2,10}$/u.test(token)) labels.add(token);
  }
  if (!labels.size) return;
  let other: { page: PageDoc; label: string } | undefined;
  for (const page of Object.values(state.pages)) {
    for (const id of page.rootIds) {
      const n = page.nodes[id];
      if (n?.kind !== 'instance') continue;
      const label = [n.name, state.components[n.definitionId]?.name, n.props.heading].find(
        (text): text is string => typeof text === 'string' && labels.has(text.trim())
      );
      if (!label) continue;
      if (page.id === target.id || (other && other.page.id !== page.id)) return;
      other = { page, label };
    }
  }
  if (!other) return;
  const pageName = (p: PageDoc) => clean(p.title) + ' (' + clean(p.route) + ')';
  return (
    '“' +
    clean(other.label) +
    '” is on ' +
    pageName(other.page) +
    '. This would add a ' +
    (body ? 'paragraph' : 'heading') +
    ' to ' +
    pageName(target) +
    ' beginning “' +
    clean(copy) +
    '”.'
  );
}

function reviewQuestion({
  moves = [],
  orders = [],
  replacements = [],
  splits = [],
  destinations = [],
  headings = [],
  removals,
  links
}: Review) {
  const extra = [moves, orders, replacements, splits, destinations, headings].filter((list) => list.length);
  if (extra.length) {
    if (links.length || removals.length || extra.length > 1)
      return ['Apply these changes to the site?', 'Keep the site as it is', 'Apply changes'] as const;
    if (headings.length) return ['Replace this heading?', 'Keep the heading', 'Replace heading'] as const;
    if (destinations.length) return ['Add this section on the proposed page?', 'Cancel', 'Add section'] as const;
    if (splits.length) return ['Use part of your quoted text as a heading?', 'Cancel', 'Use heading'] as const;
    if (orders.length) return ['Change the order of these items?', 'Keep the order', 'Reorder items'] as const;
    if (moves.length)
      return [
        moves.length === 1 ? 'Move the whole section?' : 'Move these whole sections?',
        'Keep the order',
        moves.length === 1 ? 'Move section' : 'Move sections'
      ] as const;
    return [
      replacements.length === 1 ? 'Replace this text with a number?' : 'Use numbers in these text fields?',
      'Keep the text',
      'Replace text'
    ] as const;
  }
  if (!links.length) return ['Remove this content from the site?', 'Keep the content', 'Remove content'] as const;
  if (removals.length)
    return ['Change links and remove this content?', 'Keep the site as it is', 'Change links and remove content'] as const;
  if (links.length === 1) return ['Change where this link goes?', 'Keep the link', 'Change the link'] as const;
  return ['Change where these links go?', 'Keep the links', 'Change the links'] as const;
}

export async function approveLocalChanges(attempt: RunAttempt, operations: EditOperation[], revision: number) {
  if (!attempt.ad.onDevice && !isLocalStudent(attempt.teacher)) return null;
  const { session, run } = attempt;
  const stale = () => refused(attempt, 'STALE_REVISION', 'The site changed. Read it again. Nothing was changed.', true);
  if (session.revision !== revision) return stale();
  let review;
  try {
    const request = maskCode(attempt.userMsg.text);
    if (incompletePrices(operations, request))
      return refused(
        attempt,
        'INVALID_ARGUMENT',
        'The list does not include the quoted prices in the matching rows. Nothing was saved. Check the fields with read_component. Keep each price with its label and description.',
        true
      );
    const problem = misplacedQuestion(operations, request);
    if (problem)
      return refused(
        attempt,
        'INVALID_ARGUMENT',
        problem +
          ' Nothing was saved.' +
          paragraphRecovery(attempt, operations) +
          ' For a new question use a separate answer supplied by the author.',
        true
      );
    review = localReviewDetails(session.state, operations, request);
    if (
      attempt.toolCaps.sectionEdits &&
      !attempt.selected &&
      !attempt.delegation &&
      (attempt.authority.kind === 'site' || attempt.authority.kind === 'page')
    ) {
      const match = similarHeadingElsewhere(session.state, request, operations);
      if (match) {
        if (!attempt.checkedSimilarHeading) {
          attempt.checkedSimilarHeading = true;
          return refused(
            attempt,
            'INVALID_ARGUMENT',
            'Nothing changed. The proposed heading differs by one word from another section. Read nodeId ' +
              match.other.id +
              ' with read_page. Compare both sections against the request before editing.',
            true
          );
        }
        review.headings = [
          clean(match.page) +
            ', section ' +
            match.section +
            ' would change from “' +
            clean(match.previous) +
            '” to “' +
            clean(match.proposed) +
            '”. Another section on this page already says “' +
            clean(match.other.value) +
            '”.'
        ];
      }
    }
    if (attempt.authority.kind === 'site' && !attempt.delegation) {
      const warning = checkInsertionPage(session.state, operations, request);
      if (warning) review.destinations = [warning];
    }
  } catch (err) {
    return refused(attempt, 'VALIDATION_FAILED', err instanceof Error ? err.message : 'Check the proposed changes.', true);
  }
  const { removals, links, moves = [], orders = [], replacements = [], splits = [], destinations = [], headings = [] } = review;
  const lines = [
    ...moves,
    ...orders,
    ...replacements,
    ...splits,
    ...destinations,
    ...headings,
    ...links,
    ...removals.map((text) =>
      moves.length || orders.length || replacements.length || splits.length || destinations.length || headings.length
        ? 'Remove ' + text
        : text
    )
  ];
  if (!lines.length) return null;
  if (attempt.delegation) return refused(attempt, 'SCOPE_MISMATCH', 'These changes need the project owner.', false);
  if (lines.length > 12)
    return refused(attempt, 'INVALID_ARGUMENT', 'Propose at most 12 items at a time so the author can review each one.', true);
  const [question, keep, allow] = reviewQuestion(review);
  if (operations.length > 1) lines.push('This is part of a batch of ' + operations.length + ' changes.');
  const answer = await askUser(
    attempt,
    question,
    [keep, allow],
    false,
    undefined,
    run.status === 'awaiting-input' ? 'running' : run.status,
    undefined,
    { detail: lines.join('\n') }
  );
  if (attempt.work.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
  if (answer !== allow) {
    attempt.declinedLocalChange = true;
    return refused(
      attempt,
      'SCOPE_MISMATCH',
      'The author did not confirm the change. Make no more changes in this request.',
      false,
      'You chose to keep the original.'
    );
  }
  return session.revision === revision ? null : stale();
}
