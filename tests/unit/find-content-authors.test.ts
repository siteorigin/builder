import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { entryByline } from '@shared/authors';
import { contentFields, findContent, literalResult, planReplace, type ContentMatch } from '@shared/find-content';

const ANA = 'au_ana1234';
const SAM = 'au_sam1234';

/**
 * A blog whose directory has Ana Ruiz (an editor, with a bio) and Sam Lee: one published post credits Ana alone, a
 * draft credits Ana, a guest also called Ana Ruiz written out, and Sam, in that order.
 */
function withAuthors(): ProjectState {
  const s = createStarterState('business', 'Quill Harbour', false);
  const ops: EditOperation[] = [
    { type: 'collection.create', collectionId: 'posts', name: 'Posts' },
    { type: 'author.create', authorId: ANA, name: 'Ana Ruiz', role: 'Editor', bio: 'Ana Ruiz edits the harbour news.' },
    { type: 'author.create', authorId: SAM, name: 'Sam Lee' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_launch',
      title: 'Launch',
      draft: false,
      publishedAt: '2026-01-02',
      authors: [{ authorId: ANA }]
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_plans',
      title: 'Plans',
      publishedAt: '2026-01-01',
      authors: [{ authorId: ANA }, { credit: 'Ana Ruiz' }, { authorId: SAM }]
    }
  ];
  return applyOperations(s, ops).state;
}

const replaced = (s: ProjectState, ms: ContentMatch[], replacement: string) => {
  const plan = planReplace(s, ms, replacement);
  expect(plan.error).toBeUndefined();
  return { plan, after: applyOperations(s, plan.operations).state };
};
const where = (ms: ContentMatch[]) => ms.map((m) => [m.field.where, m.field.section, m.field.label, m.match]);
const entry = (s: ProjectState, id: string) => s.collections.posts.entries[id];

describe('Find and replace in the site’s authors and bylines (#4332)', () => {
  it('finds an author of the directory once, in Authors, and the names a byline writes out post by post', () => {
    const s = withAuthors();
    const ms = findContent(s, 'Ana Ruiz');
    // Ana's name once, from the directory, however many posts credit her; the draft's guest written out; her bio.
    expect(where(ms)).toEqual([
      ['Plans', 'Posts', 'Author', 'Ana Ruiz'],
      ['Ana Ruiz', 'Authors', 'Name', 'Ana Ruiz'],
      ['Ana Ruiz', 'Authors', 'Bio', 'Ana Ruiz']
    ]);
    expect(ms.every((m) => !m.blocked)).toBe(true);
    expect(ms[1].field.setting).toEqual({ kind: 'author', authorId: ANA, field: 'name' });
    expect(ms[1].field.destination).toEqual({ kind: 'author', authorId: ANA, field: 'name' });
    // A role is found too, and a post that credits only authors of the directory has no byline of its own to find.
    expect(where(findContent(s, 'editor'))).toEqual([['Ana Ruiz', 'Authors', 'Role', 'Editor']]);
    expect(contentFields(s).some((f) => f.entry?.entryId === 'en_launch' && f.entry.field === 'author')).toBe(false);
  });

  it('renames an author in the directory, keeping every credit and their address, and changes a name written out in its place', () => {
    const s = withAuthors();
    const slug = s.authors!.authors[ANA].slug;
    const ms = findContent(s, 'Ana Ruiz', { matchCase: true }).filter((m) => m.field.label !== 'Bio');
    const { plan, after } = replaced(s, ms, 'Ana Ortiz');
    expect(plan.operations).toEqual([
      { type: 'author.update', authorId: ANA, name: 'Ana Ortiz' },
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_plans',
        authors: [{ authorId: ANA }, { credit: 'Ana Ortiz' }, { authorId: SAM }]
      }
    ]);
    expect(after.authors!.authors[ANA]).toMatchObject({ name: 'Ana Ortiz', slug });
    // Linked credits stay linked: the published post now reads the new name without an edit of its own.
    expect(entry(after, 'en_launch').authors).toEqual([{ authorId: ANA }]);
    expect(entryByline(after, entry(after, 'en_launch'))).toBe('Ana Ortiz');
    expect(entryByline(after, entry(after, 'en_plans'))).toBe('Ana Ortiz, Ana Ortiz, Sam Lee');
    // The review names the byline as it reads once the whole batch lands, the renamed author included.
    expect(plan.changes.map((c) => [c.field.label, c.before, c.after])).toEqual([
      ['Author', 'Ana Ruiz, Ana Ruiz, Sam Lee', 'Ana Ortiz, Ana Ortiz, Sam Lee'],
      ['Name', 'Ana Ruiz', 'Ana Ortiz']
    ]);
    expect(literalResult(ms[0], ms, 'Ana Ortiz')).toBe('Ana Ruiz, Ana Ortiz, Sam Lee');
    expect(findContent(after, 'Ana Ruiz', { matchCase: true })).toHaveLength(1);
  });

  it('changes an author’s role and bio in the directory', () => {
    const s = withAuthors();
    const ms = findContent(s, 'edit').filter((m) => m.field.setting?.kind === 'author');
    expect(ms.map((m) => m.field.label)).toEqual(['Role', 'Bio']);
    const { plan, after } = replaced(s, ms, 'writ');
    expect(plan.operations).toEqual([{ type: 'author.update', authorId: ANA, role: 'writor', bio: 'Ana Ruiz writs the harbour news.' }]);
    expect(after.authors!.authors[ANA]).toMatchObject({ role: 'writor', bio: 'Ana Ruiz writs the harbour news.' });
  });

  it('takes a name written out away when it is replaced with nothing, and refuses an author left without a name', () => {
    const s = withAuthors();
    const credit = findContent(s, 'Ana Ruiz').filter((m) => m.field.entry);
    const { plan, after } = replaced(s, credit, '');
    expect(plan.operations).toEqual([
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_plans', authors: [{ authorId: ANA }, { authorId: SAM }] }
    ]);
    expect(plan.changes.map((c) => c.after)).toEqual(['Ana Ruiz, Sam Lee']);
    expect(entry(after, 'en_plans').authors).toEqual([{ authorId: ANA }, { authorId: SAM }]);
    const name = findContent(s, 'Ana Ruiz').filter((m) => m.field.label === 'Name');
    expect(planReplace(s, name, ' ').error).toMatch(/without a name/);
  });

  it('credits no one once the only name a byline writes out is replaced with nothing', () => {
    const s = applyOperations(withAuthors(), [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_plans', authors: [{ credit: 'Jo Quill' }] }
    ]).state;
    const { plan, after } = replaced(s, findContent(s, 'Jo Quill'), '');
    expect(plan.operations).toEqual([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_plans', authors: null }]);
    expect(entry(after, 'en_plans').authors ?? []).toEqual([]);
  });

  it('refuses a replacement that would credit the same name twice', () => {
    const s = applyOperations(withAuthors(), [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_plans', authors: [{ credit: 'Jo Quill' }, { credit: 'Jo Reed' }] }
    ]).state;
    const plan = planReplace(s, findContent(s, 'Quill'), 'Reed');
    expect(plan.error).toMatch(/twice/);
    expect(plan.operations).toEqual([]);
  });
});
