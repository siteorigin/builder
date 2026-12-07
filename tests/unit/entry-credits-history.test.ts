/**
 * Entries' credits through History (#4327): neither an Undo nor an AI turn undone on its own leaves a post, or a
 * collection's default for new posts, naming an author the site's directory no longer has.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';

const A = 'au_aaaa1111';
const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A session on a business site with a blog holding one draft, "Kiln notes", credited to no one. */
async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-credits-history-'));
  dirs.push(dir);
  const state = applyOperations(createStarterState('business', 'Harbour Pottery', false), [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln01', title: 'Kiln notes', draft: true }
  ]).state;
  const s = await ProjectSession.create(dir, state);
  open.push(s);
  return { dir, s };
}
async function ok(p: Promise<{ ok: boolean; error?: { message: string } }>) {
  const r = await p;
  expect(r.error?.message).toBeUndefined();
  expect(r.ok).toBe(true);
}
const run = (s: ProjectSession, operations: EditOperation[], label: string) => ok(s.apply({ operations }, { label }));

describe('entries’ credits through History (#4327)', () => {
  it('refuses an Undo that takes away an author a post written outside the app since credits', async () => {
    const { dir, s } = await make();
    await run(s, [{ type: 'author.create', authorId: A, name: 'Ana Ruiz' }], 'Add author');
    await s.close();
    open.splice(open.indexOf(s), 1);
    // Credited to Ana in its file, by hand, while the project was closed.
    const file = join(dir, 'siteorigin/collections/posts/entries/en_kiln01.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), authors: [{ authorId: A }] }));
    const again = await ProjectSession.open(dir, 'test');
    open.push(again);
    expect(again.state.collections.posts.entries.en_kiln01.authors).toEqual([{ authorId: A }]);
    const r = await again.undo();
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/^Cannot undo .*Ana Ruiz is still credited by “Kiln notes”/);
    expect(again.state.authors?.authors[A]?.name).toBe('Ana Ruiz');
  });

  it('refuses undoing an AI turn on its own that would put back a post crediting an author removed since', async () => {
    const { s } = await make();
    await run(
      s,
      [
        { type: 'author.create', authorId: A, name: 'Ana Ruiz' },
        { type: 'entry.create', collectionId: 'posts', entryId: 'en_open01', title: 'Open day', draft: true, authors: [{ authorId: A }] }
      ],
      'Add a post by Ana'
    );
    // The AI deletes the post, and then the author, credited by nothing now, is removed.
    expect(await s.beginRun('run_tidy')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_open01' }] },
        {
          label: 'AI',
          source: 'ai',
          runId: 'run_tidy',
          history: false,
          collectionWrite: { kind: 'entry', collectionId: 'posts', entryId: 'en_open01', remove: true }
        }
      )
    );
    expect(await s.completeRun('AI: Delete the open day post')).toBe(true);
    const turn = s.historyInfo().entries.find((e) => e.runId === 'run_tidy')!.id;
    await run(s, [{ type: 'author.remove', authorId: A }], 'Remove author');

    const { review } = await s.reviewAiEntry(turn);
    expect(review?.revert).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/no author au_aaaa1111, who would be credited by “Open day”/)
    });
    const r = await s.revertAiEntry(turn, { revision: review!.revision, history: review!.history });
    expect(r.ok).toBe(false);
    expect(s.state.collections.posts.entries.en_open01).toBeUndefined();
    // Undone step by step instead, the author comes back first.
    await ok(s.undo());
    await ok(s.undo());
    expect(s.state.collections.posts.entries.en_open01?.authors).toEqual([{ authorId: A }]);
    expect(s.state.authors?.authors[A]?.name).toBe('Ana Ruiz');
  });
});
