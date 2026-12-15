/**
 * What a WordPress import committed here found and kept (#5770, shared/wordpress-migration). An import records its
 * batch last in its own transaction, so each post and page it names is checked against what the batch has made so far;
 * the record is no document at all once cleared, as for a project no import went into.
 */
import type { ProjectState } from '@shared/types';
import type { Op } from '@shared/ops';
import {
  latestMigrationItems,
  MIGRATION_CLEANUPS,
  migrationItemId,
  withMigrationBatch,
  type MigrationItemTarget
} from '@shared/wordpress-migration';
import type { OpResult } from './apply-types';
import { own } from './apply-helpers';
import { fail } from './tree';

export function wordpressMigrationOp(
  state: ProjectState,
  op: Op<'wordpressMigration.record' | 'wordpressMigration.manage' | 'wordpressMigration.resolve'>
): OpResult {
  if (op.type === 'wordpressMigration.record') {
    const { batch } = op;
    if (state.wordpressMigration?.batches.some((b) => b.id === batch.id))
      fail(`The WordPress migration record already has the import ${batch.id}.`);
    for (const item of batch.items)
      if (!targetExists(state, item.target))
        fail(`The WordPress import's ${item.key} names ${describe(item.target)}, which the project does not have.`);
    if (batch.items.some((i) => i.resolved)) fail('A WordPress import records nothing as resolved: its author does.');
    withMigrationBatch(state, structuredClone(batch));
    return {};
  }
  if (op.type === 'wordpressMigration.resolve') return resolveItem(state, op);
  const doc = state.wordpressMigration;
  // Nothing recorded is nothing to put away: never an empty file.
  if (!doc) return {};
  switch (op.action) {
    case 'dismiss':
      state.wordpressMigration = { ...doc, dismissed: true };
      break;
    case 'restore': {
      const { dismissed: _dismissed, ...rest } = doc;
      state.wordpressMigration = rest;
      break;
    }
    case 'clear':
      delete state.wordpressMigration;
      break;
  }
  return {};
}

/** Mark what one imported item lost as put right, or as still to do. */
function resolveItem(state: ProjectState, op: Op<'wordpressMigration.resolve'>): OpResult {
  const doc = state.wordpressMigration;
  const batch = doc?.batches.find((b) => b.id === op.batchId);
  if (!doc || !batch) fail(`The WordPress migration record has no import ${op.batchId}.`);
  const item = batch.items.find((i) => i.key === op.key);
  if (!item?.[op.what]) fail(`The WordPress import ${op.batchId} lists nothing to resolve for ${op.key}.`);
  if (latestMigrationItems(doc).get(migrationItemId(batch.site, item))?.item !== item)
    fail('That page or entry has been imported again since: look at what it lacks now.');
  const resolved = MIGRATION_CLEANUPS.filter((w) => (w === op.what ? op.resolved : item.resolved?.includes(w)));
  const { resolved: _was, ...rest } = item;
  const now = resolved.length ? { ...rest, resolved } : rest;
  state.wordpressMigration = {
    ...doc,
    batches: doc.batches.map((b) => (b === batch ? { ...b, items: b.items.map((i) => (i === item ? now : i)) } : b))
  };
  return {};
}

function targetExists(state: ProjectState, t: MigrationItemTarget): boolean {
  if (t.kind === 'page') return !!own(state.pages, t.pageId);
  const c = own(state.collections, t.collectionId);
  return !!c && !!own(c.entries, t.entryId);
}

const describe = (t: MigrationItemTarget) => (t.kind === 'page' ? `the page ${t.pageId}` : `the entry ${t.entryId} of ${t.collectionId}`);
