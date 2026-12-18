/**
 * The Content workspace (#675): starter and custom collections made in one step, what their entries are called, and
 * the schema dialog's draft saved as one collection.update the engine takes.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ListFieldCellSchema, ListFieldSchema, ProjectState } from '@shared/types';
import { COLLECTION_FIELD_TYPES, MAX_LIST_FIELD_CELLS } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { hasArchivePages, hasDetailPages } from '@shared/collections';
import { checkPropName } from '@engine/schema';
import { validateOperation } from '@shared/ops';
import {
  STARTER_COLLECTIONS,
  contentRows,
  isArticleCollection,
  nothingOpenStep,
  pluralNoun,
  entriesInSentence,
  withArticle,
  customCollectionOps,
  draftEntryType,
  draftFactFields,
  draftFeedChoice,
  draftInFeed,
  draftMappedTypes,
  entryNoun,
  entryNounLower,
  previewShowingNote,
  fieldNameFor,
  inSentence,
  freeCollectionId,
  newFieldSchema,
  retypeField,
  FIELD_TYPE_LABELS,
  addCell,
  cellProblems,
  newCellSchema,
  newFieldRow,
  retypeCell,
  retypeRow,
  rowCells,
  rowTitleKey,
  rowWithCells,
  titleChoices,
  type FieldRow,
  type ListCellType,
  schemaDraftOf,
  type SchemaDraft,
  draftCardChoice,
  draftCardFields,
  draftChooseCards,
  draftFieldEdit,
  schemaLosses,
  schemaUpdateOp,
  settleDraft,
  starterCollectionOps
} from '@shared/content';
import { newPostOps } from '../../src/renderer/src/lib/posts';
import { emptyCollectionNote, emptyCollectionTitle, firstEntryLabel } from '../../src/renderer/src/lib/entry-list';

const run = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const errors = (s: ProjectState) => validateState(s).filter((d) => d.severity === 'error');

describe('starter collections', () => {
  for (const starter of ['blank', 'business'] as const) {
    it(`each one is made in one step on the ${starter} starter, and twice without clashing`, () => {
      let s = createStarterState(starter, 'Riverside Studio', false);
      for (const c of STARTER_COLLECTIONS) {
        const plan = starterCollectionOps(s, c.id)!;
        s = run(s, plan.ops);
        expect(s.collections[plan.collectionId].settings.name).toBe(c.name);
      }
      expect(Object.keys(s.collections).sort()).toEqual(['posts', 'projects', 'team', 'testimonials']);
      // The blog is the engine's own, once; the others are made again under numbered IDs and addresses.
      expect(starterCollectionOps(s, 'posts')).toBeNull();
      const again = starterCollectionOps(s, 'projects')!;
      s = run(s, again.ops);
      expect(again.collectionId).toBe('projects-2');
      expect(s.collections['projects-2'].settings.route).not.toBe(s.collections.projects.settings.route);
      expect(errors(s)).toEqual([]);
    });
  }

  it('makes a data-only team whose members are added from the sidebar with every custom field', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    s = run(s, starterCollectionOps(s, 'team')!.ops);
    const team = s.collections.team;
    expect(team.settings.kind).toBe('structured');
    expect(hasDetailPages(team.settings) || hasArchivePages(team.settings)).toBe(false);
    expect(Object.keys(team.settings.fields)).toEqual(['role', 'department', 'photo', 'featured']);
    // Given pages, each member's is about a person with their role (#1913).
    expect(team.settings.structuredData).toEqual({ type: 'Person', fields: { Person: { jobTitle: 'role' } } });
    expect(entryNoun(team)).toBe('Team member');
    expect(entryNounLower(team)).toBe('team member');
    // A published entry previews as visitors see it; a draft says it is not visible to them yet (#2761).
    expect(previewShowingNote(team, false)).toBe('Showing the team member as visitors see it.');
    expect(previewShowingNote(team, true)).toBe('Previewing a draft team member. Visitors can’t see it until it is published.');
    const { ops, ref } = newPostOps(s, 'team', 'Ana Ruiz');
    s = run(s, [
      ...ops,
      {
        type: 'entry.update',
        collectionId: 'team',
        entryId: ref.entryId,
        values: { role: 'Potter', department: 'Studio', featured: true }
      }
    ]);
    expect(s.collections.team.entries[ref.entryId].values).toEqual({
      role: 'Potter',
      department: 'Studio',
      featured: true
    });
    expect(contentRows(s).find((r) => r.id === 'team')).toEqual({
      id: 'team',
      name: 'Team',
      count: 1,
      noun: 'Team member',
      synced: false
    });
  });

  it('makes a projects collection whose entries are creative works', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    s = run(s, starterCollectionOps(s, 'projects')!.ops);
    s = run(s, starterCollectionOps(s, 'projects')!.ops);
    for (const id of ['projects', 'projects-2']) expect(s.collections[id].settings.structuredData).toEqual({ type: 'CreativeWork' });
    expect(errors(s)).toEqual([]);
  });

  it('gives the blog an address nothing else has when a page is at /blog/', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    s = run(s, [{ type: 'page.create', title: 'Blog', route: '/blog/' } as EditOperation]);
    s = run(s, starterCollectionOps(s, 'posts')!.ops);
    expect(s.collections.posts.settings.route).toBe('/blog-2/');
    expect(Object.keys(s.collections.posts.settings.taxonomies).sort()).toEqual(['categories', 'tags']);
  });

  it('keeps clear of a collection with pages but no entries yet', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    s = run(s, [{ type: 'collection.create', collectionId: 'work', name: 'Work', route: '/projects/' }]);
    expect(starterCollectionOps(s, 'projects')!.ops[0]).toMatchObject({ route: '/projects-2/' });
  });

  it('gives a project page an address nothing else has', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    s = run(s, [
      {
        type: 'page.create',
        title: 'Projects',
        route: '/projects/'
      } as EditOperation
    ]);
    const plan = starterCollectionOps(s, 'projects')!;
    s = run(s, plan.ops);
    expect(s.collections.projects.settings.route).toBe('/projects-2/');
  });
});

describe('custom collections', () => {
  it('takes an ID from the name and pages only when asked', () => {
    const s = createStarterState('blank', 'Riverside Studio', false);
    const data = customCollectionOps(s, {
      name: 'Case Studies',
      singularName: 'Case study',
      kind: 'structured',
      pages: false
    });
    expect(data.collectionId).toBe('case-studies');
    const made = run(s, data.ops);
    expect(hasDetailPages(made.collections['case-studies'].settings)).toBe(false);
    expect(entryNoun(made.collections['case-studies'])).toBe('Case study');
    const paged = customCollectionOps(made, {
      name: 'Case Studies',
      singularName: '',
      kind: 'editorial',
      pages: true
    });
    expect(paged.collectionId).toBe('case-studies-2');
    const both = run(made, paged.ops);
    expect(both.collections['case-studies-2'].settings.route).toBe('/case-studies-2/');
    expect(entryNoun(both.collections['case-studies-2'])).toBe('Post');
    expect(freeCollectionId(both, '日本語')).toBe('collection');
    // "posts" is the ready-made blog's: records called Posts take another ID, and leave the blog to be added.
    const named = customCollectionOps(s, { name: 'Posts', singularName: '', kind: 'structured', pages: false });
    expect(named.collectionId).toBe('posts-2');
    expect(starterCollectionOps(run(s, named.ops), 'posts')?.collectionId).toBe('posts');
  });
});

describe('the facts on index cards, in the schema dialog', () => {
  const studies = () =>
    run(createStarterState('business', 'Riverside Studio', false), [
      {
        type: 'collection.create',
        collectionId: 'studies',
        kind: 'structured',
        fields: {
          story: { type: 'string', label: 'Story', multiline: true },
          client: { type: 'string', label: 'Client' },
          credits: { type: 'string', label: 'Credits' },
          done: { type: 'string', label: 'Completed' },
          part: { type: 'string', label: 'Contribution' }
        }
      }
    ] as EditOperation[]);
  const saved = (s: ProjectState, draft: SchemaDraft) => {
    const settled = settleDraft(s.collections.studies, draft);
    if (typeof settled === 'string') throw new Error(settled);
    return schemaUpdateOp(s.collections.studies, settled);
  };

  it('starts from the first three facts, takes no fourth, and saves a field added in the dialog by the name it is given', () => {
    const s = studies();
    let draft = schemaDraftOf(s.collections.studies);
    expect(draftCardFields(draft)).toBeUndefined();
    draft = { ...draft, ...draftChooseCards(draft, true) };
    expect(draftCardFields(draft)).toEqual(['client', 'credits', 'done']);
    draft = {
      ...draft,
      fields: [...draft.fields, { name: '', schema: newFieldSchema('number', 'Year', 'studies'), added: true, key: 'new-1' }]
    };
    expect(draftCardFields({ ...draft, ...draftCardChoice(draft, 'new-1', true) })).toEqual(['client', 'credits', 'done']);
    draft = { ...draft, ...draftCardChoice(draft, 'credits', false) };
    draft = { ...draft, ...draftCardChoice(draft, 'new-1', true) };
    expect(saved(s, draft)!.cardFields).toEqual(['client', 'done', 'year']);
    const after = run(s, [saved(s, draft)!]);
    expect(after.collections.studies.settings.cardFields).toEqual(['client', 'done', 'year']);
    const again = schemaDraftOf(after.collections.studies);
    expect(saved(after, again)).toBeNull();
    // Turned off, the cards go back to choosing for themselves.
    expect(saved(after, { ...again, ...draftChooseCards(again, false) })).toEqual({
      type: 'collection.update',
      collectionId: 'studies',
      cardFields: null
    });
  });

  it('frees the place of a field that is removed or no longer a fact, and sends no choice for articles or an untouched one', () => {
    const start = studies();
    const s = run(start, [{ type: 'collection.update', collectionId: 'studies', cardFields: ['client', 'credits', 'done'] }]);
    const draft = schemaDraftOf(s.collections.studies);
    const lines = {
      ...draft,
      fields: draft.fields
        .map((f) => (f.name === 'client' ? { ...f, schema: { ...f.schema, multiline: true } as typeof f.schema } : f))
        .filter((f) => f.name !== 'credits')
    };
    expect(draftCardFields(lines)).toEqual(['done']);
    expect(saved(s, lines)!.cardFields).toEqual(['done']);
    const more = { ...lines, ...draftCardChoice(lines, 'part', true) };
    expect(draftCardFields(more)).toEqual(['done', 'part']);
    // The same edits in either order save the same: a row made several lines leaves the cards then, for good.
    const retype = (d: SchemaDraft, multiline: true | undefined) => ({
      ...d,
      ...draftFieldEdit(d, 1, { ...d.fields[1], schema: { ...d.fields[1].schema, multiline } as (typeof d.fields)[number]['schema'] })
    });
    expect(draft.fields[1].name).toBe('client');
    expect(draftCardFields(retype(retype(draft, true), undefined))).toEqual(['credits', 'done']);
    // Down to none and back up from none: an empty choice is saved as one.
    const none = { ...draft, ...draftCardChoice({ ...lines, cardFields: ['done'] }, 'done', false) };
    expect(saved(s, none)!.cardFields).toEqual([]);
    expect(draftCardFields({ ...none, ...draftCardChoice(none, 'part', true) })).toEqual(['part']);
    const last = { ...draft, cardFields: ['client'], fields: draft.fields.filter((f) => f.name !== 'client') };
    expect(saved(s, last)!.cardFields).toEqual([]);
    expect(saved(s, { ...draft, name: 'Work' })).toEqual({ type: 'collection.update', collectionId: 'studies', name: 'Work' });
    expect(saved(s, { ...draft, kind: 'editorial' })).toEqual({ type: 'collection.update', collectionId: 'studies', kind: 'editorial' });
    expect(Object.hasOwn(run(s, [saved(s, { ...draft, kind: 'editorial' })!]).collections.studies.settings, 'cardFields')).toBe(false);
  });
});

describe('the schema dialog', () => {
  const team = () => {
    const s = createStarterState('business', 'Riverside Studio', false);
    return run(s, [
      ...starterCollectionOps(s, 'team')!.ops,
      {
        type: 'entry.create',
        collectionId: 'team',
        entryId: 'en_ana1',
        title: 'Ana',
        values: { role: 'Potter' }
      }
    ]);
  };

  it('saves nothing when nothing changed', () => {
    const s = team();
    expect(schemaUpdateOp(s.collections.team, schemaDraftOf(s.collections.team))).toBeNull();
  });

  it('saves a language of its own, a link to its version in another language, and unlinking (#2126)', () => {
    const s = run(team(), [
      { type: 'collection.update', collectionId: 'team', pages: { detail: true, archive: true }, route: '/team/' } as EditOperation,
      { type: 'collection.create', collectionId: 'equipo', route: '/es/equipo/', language: 'es' } as EditOperation
    ]);
    const draft = schemaDraftOf(s.collections.team);
    expect(draft).toMatchObject({ language: '', linkTo: '', unlink: false });
    // A language alone is saved alone.
    expect(schemaUpdateOp(s.collections.team, { ...draft, language: 'fr' })).toEqual({
      type: 'collection.update',
      collectionId: 'team',
      language: 'fr'
    });
    const op = schemaUpdateOp(s.collections.team, { ...draft, language: ' en-AU ', linkTo: 'equipo' });
    expect(op).toEqual({ type: 'collection.update', collectionId: 'team', language: 'en-AU', linkTranslationTo: 'equipo' });
    const linked = run(s, [op!]);
    expect(linked.collections.team.settings.language).toBe('en-AU');
    expect(linked.collections.team.settings.translationGroup).toBe(linked.collections.equipo.settings.translationGroup);
    // Saved again unchanged, it sends nothing; unlinked, it leaves the set, and a language cleared follows its address.
    expect(schemaUpdateOp(linked.collections.team, schemaDraftOf(linked.collections.team))).toBeNull();
    const apart = schemaUpdateOp(linked.collections.team, { ...schemaDraftOf(linked.collections.team), language: '', unlink: true });
    expect(apart).toEqual({ type: 'collection.update', collectionId: 'team', language: '', linkTranslationTo: null });
    const after = run(linked, [apart!]);
    expect(after.collections.team.settings.language).toBeUndefined();
    expect(after.collections.equipo.settings.translationGroup).toBeUndefined();
  });

  it('puts records in the RSS feed only when chosen, keeps the choice through a change of kind, and can leave it to the kind', () => {
    // With a page for each entry, as the dialog shows the switch.
    const s = run(team(), [
      { type: 'collection.update', collectionId: 'team', pages: { detail: true, archive: false }, route: '/team/' } as EditOperation
    ]);
    const c = s.collections.team;
    const draft = schemaDraftOf(c);
    expect(draft.detail).toBe(true);
    expect(draftInFeed(draft)).toBe(false);
    const on = { ...draft, ...draftFeedChoice(true) };
    expect(draftInFeed(on)).toBe(true);
    expect(schemaUpdateOp(c, on)).toEqual({ type: 'collection.update', collectionId: 'team', rss: true });
    const opted = run(s, [schemaUpdateOp(c, on)!]);
    expect(opted.collections.team.settings.rss).toBe(true);
    // Turned off, then made articles, or the other way round: off either way, as the author chose.
    const was = schemaDraftOf(opted.collections.team);
    const offThenKind = { ...was, ...draftFeedChoice(false), kind: 'editorial' as const };
    const kindThenOff = { ...{ ...was, kind: 'editorial' as const }, ...draftFeedChoice(false) };
    for (const d of [offThenKind, kindThenOff]) {
      expect(draftInFeed(d)).toBe(false);
      expect(schemaUpdateOp(opted.collections.team, d)).toEqual({
        type: 'collection.update',
        collectionId: 'team',
        kind: 'editorial',
        rss: false
      });
    }
    // Switched off and on again, the choice it opened with is saved as it was: nothing changes.
    expect(schemaUpdateOp(opted.collections.team, { ...was, ...draftFeedChoice(false), ...draftFeedChoice(true) })).toBeNull();
    // Left to the kind: null, and the records leave the feed again.
    const left = { ...was, rss: undefined };
    expect(draftInFeed(left)).toBe(false);
    expect(schemaUpdateOp(opted.collections.team, left)).toEqual({ type: 'collection.update', collectionId: 'team', rss: null });
    expect(Object.hasOwn(run(opted, [schemaUpdateOp(opted.collections.team, left)!]).collections.team.settings, 'rss')).toBe(false);
    // Made articles in the same draft, with no choice of its own, it follows its new kind into the feed.
    const articles = { ...draft, kind: 'editorial' as const };
    expect(draftInFeed(articles)).toBe(true);
    expect(schemaUpdateOp(c, articles)).not.toHaveProperty('rss');
  });

  it('adds a field of every kind, and a grouping, in one change', () => {
    let s = team();
    const c = s.collections.team;
    const draft = schemaDraftOf(c);
    for (const type of COLLECTION_FIELD_TYPES) {
      const label = `My ${type}`;
      draft.fields.push({
        name: fieldNameFor(
          label,
          draft.fields.map((f) => f.name)
        ),
        schema: newFieldSchema(type, label, 'team'),
        added: true
      });
    }
    draft.taxonomies.push({
      id: 'departments',
      label: 'Departments',
      added: true
    });
    const op = schemaUpdateOp(c, draft)!;
    expect(Object.keys(op).sort()).toEqual(['collectionId', 'fields', 'taxonomies', 'type']);
    s = run(s, [op]);
    expect(Object.keys(s.collections.team.settings.fields)).toHaveLength(4 + COLLECTION_FIELD_TYPES.length);
    expect(s.collections.team.settings.fields.myReference).toMatchObject({
      type: 'reference',
      collection: 'team'
    });
    expect(s.collections.team.settings.taxonomies.departments).toEqual({
      label: 'Departments',
      terms: {}
    });
    expect(errors(s)).toEqual([]);
    // Saved, the draft is the collection again.
    expect(schemaUpdateOp(s.collections.team, schemaDraftOf(s.collections.team))).toBeNull();
  });

  it('renames a field by its label, keeping every value, and says what a removal takes', () => {
    let s = team();
    const draft = schemaDraftOf(s.collections.team);
    draft.fields = draft.fields.map((f) => (f.name === 'role' ? { ...f, schema: { ...f.schema, label: 'Job title' } } : f));
    s = run(s, [schemaUpdateOp(s.collections.team, draft)!]);
    expect(s.collections.team.settings.fields.role.label).toBe('Job title');
    expect(s.collections.team.entries.en_ana1.values.role).toBe('Potter');
    const gone = schemaDraftOf(s.collections.team);
    gone.fields = gone.fields.filter((f) => f.name !== 'role');
    expect(schemaLosses(s.collections.team, gone)).toEqual(['Job title: the value one entry has']);
    s = run(s, [schemaUpdateOp(s.collections.team, gone)!]);
    expect(s.collections.team.entries.en_ana1.values).toEqual({});
  });

  it('turns pages on at an address, and an archive off with entry pages', () => {
    let s = team();
    const draft = schemaDraftOf(s.collections.team);
    expect(draft.route).toBe('/team/');
    draft.detail = true;
    draft.archive = true;
    draft.route = 'our-team';
    s = run(s, [schemaUpdateOp(s.collections.team, draft)!]);
    expect(s.collections.team.settings.route).toBe('/our-team/');
    expect(hasArchivePages(s.collections.team.settings)).toBe(true);
    const off = schemaDraftOf(s.collections.team);
    off.detail = false;
    expect(schemaUpdateOp(s.collections.team, off)).toMatchObject({
      pages: { detail: false, archive: false }
    });
  });

  it('names fields and groupings added in the dialog after their labels when saved', () => {
    const s = team();
    const c = s.collections.team;
    const draft = schemaDraftOf(c);
    draft.fields.push(
      {
        name: '',
        schema: newFieldSchema('string', ' Role ', 'team'),
        added: true,
        key: 'new-1'
      },
      {
        name: '',
        schema: newFieldSchema('date', 'Start date', 'team'),
        added: true,
        key: 'new-2'
      }
    );
    draft.taxonomies.push({
      id: '',
      label: 'Offices',
      added: true,
      key: 'new-3'
    });
    const settled = settleDraft(c, draft);
    if (typeof settled === 'string') throw new Error(settled);
    expect(settled.fields.slice(-2).map((f) => [f.name, f.schema.label])).toEqual([
      ['role2', 'Role'],
      ['startDate', 'Start date']
    ]);
    expect(settled.taxonomies.at(-1)).toEqual({
      id: 'offices',
      label: 'Offices'
    });
    expect(Object.keys(run(s, [schemaUpdateOp(c, settled)!]).collections.team.settings.fields)).toContain('startDate');
    draft.fields[0] = {
      ...draft.fields[0],
      schema: { ...draft.fields[0].schema, label: '  ' }
    };
    expect(settleDraft(c, draft)).toBe('Every field needs a label.');
  });

  it('starts a field changed to another kind afresh, keeping its label', () => {
    const f = retypeField(
      {
        type: 'string',
        label: 'Rating',
        default: 'x',
        description: 'Out of five'
      },
      'number',
      'team'
    );
    expect(f).toEqual({
      type: 'number',
      label: 'Rating',
      default: 0,
      description: 'Out of five'
    });
  });

  it('gives a new choice the values of its options’ names, and a new number a default within its range', () => {
    const s = team();
    const c = s.collections.team;
    const draft = schemaDraftOf(c);
    const size = newFieldSchema('enum', 'Size', 'team');
    if (size.type !== 'enum') throw new Error('enum');
    size.options = [
      { value: 'first', label: 'Small' },
      { value: 'second', label: 'Large' }
    ];
    size.default = 'second';
    const rating = newFieldSchema('number', 'Rating', 'team');
    if (rating.type !== 'number') throw new Error('number');
    Object.assign(rating, { min: 1, max: 5 });
    draft.fields.push({ name: '', schema: size, added: true, key: 'a' }, { name: '', schema: rating, added: true, key: 'b' });
    const settled = settleDraft(c, draft);
    if (typeof settled === 'string') throw new Error(settled);
    const saved = run(s, [schemaUpdateOp(c, settled)!]).collections.team.settings.fields;
    expect(saved.size).toMatchObject({
      type: 'enum',
      default: 'large',
      options: [
        { value: 'small', label: 'Small' },
        { value: 'large', label: 'Large' }
      ]
    });
    expect(saved.rating).toMatchObject({ type: 'number', default: 1, min: 1, max: 5 });
  });

  it('keeps the values of a choice’s saved options, gives a new option its name’s, and keeps a default under a lowered maximum', () => {
    let s = team();
    s = run(s, [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          ...structuredClone(s.collections.team.settings.fields),
          level: { type: 'enum', label: 'Level', default: 'junior', options: [{ value: 'junior', label: 'Junior' }] },
          years: { type: 'number', label: 'Years', default: 8 }
        }
      } as EditOperation
    ]);
    const c = s.collections.team;
    const draft = schemaDraftOf(c);
    draft.fields = draft.fields.map((f) => {
      if (f.schema.type === 'enum')
        return {
          ...f,
          schema: {
            ...f.schema,
            options: [
              { value: 'junior', label: 'Apprentice' },
              { value: 'option-2', label: 'Senior lead' }
            ]
          }
        };
      if (f.schema.type === 'number') return { ...f, schema: { ...f.schema, max: 5 } };
      return f;
    });
    const settled = settleDraft(c, draft);
    if (typeof settled === 'string') throw new Error(settled);
    const saved = run(s, [schemaUpdateOp(c, settled)!]).collections.team.settings.fields;
    expect(saved.level).toMatchObject({
      default: 'junior',
      options: [
        { value: 'junior', label: 'Apprentice' },
        { value: 'senior-lead', label: 'Senior lead' }
      ]
    });
    expect(saved.years).toMatchObject({ default: 5, max: 5 });
  });

  it('never gives a new option the value of one removed in the same save, so no entry changes its choice', () => {
    let s = team();
    s = run(s, [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          ...structuredClone(s.collections.team.settings.fields),
          terms: {
            type: 'enum',
            label: 'Terms',
            default: 'contract',
            options: [
              { value: 'contract', label: 'Fixed term' },
              { value: 'staff', label: 'Staff' }
            ]
          }
        }
      } as EditOperation
    ]);
    s = run(s, [{ type: 'entry.update', collectionId: 'team', entryId: 'en_ana1', values: { terms: 'contract' } }]);
    const c = s.collections.team;
    const draft = schemaDraftOf(c);
    draft.fields = draft.fields.map((f) =>
      f.schema.type === 'enum'
        ? {
            ...f,
            schema: {
              ...f.schema,
              default: 'staff',
              options: [
                { value: 'staff', label: 'Staff' },
                { value: 'option-3', label: 'Contract' }
              ]
            }
          }
        : f
    );
    const settled = settleDraft(c, draft);
    if (typeof settled === 'string') throw new Error(settled);
    const terms = settled.fields.find((f) => f.name === 'terms')!.schema;
    expect(terms.type === 'enum' && terms.options.map((o) => o.value)).toEqual(['staff', 'contract-2']);
    // The entry that chose the removed option keeps it, so the engine refuses the removal instead of re-filing it.
    expect(() => run(s, [schemaUpdateOp(c, settled)!])).toThrow();
  });

  it('names fields in camelCase, free of reserved and taken names', () => {
    expect(fieldNameFor('Job title', [])).toBe('jobTitle');
    expect(fieldNameFor('Job title', ['jobTitle'])).toBe('jobTitle2');
    expect(fieldNameFor('2nd phone', [])).toBe('field2ndPhone');
    expect(fieldNameFor('Default', [])).toBe('defaultField');
    expect(fieldNameFor('', [])).toBe('field');
    // Every name it gives is one the engine takes.
    for (const label of ['Return', 'To string', 'Public', 'Prototype', 'Constructor', 'Item', `Item ${'9'.repeat(40)}`, 'x'.repeat(80)]) {
      const name = fieldNameFor(label, []);
      expect(() => checkPropName(name, 'Field'), `${label} → ${name}`).not.toThrow();
      expect(
        validateOperation({ type: 'collection.update', collectionId: 'team', fields: { [name]: { type: 'string', label, default: '' } } })
          .ok,
        `${label} → ${name}`
      ).toBe(true);
      expect(name in Object.prototype).toBe(false);
    }
  });
});

describe('what the schema dialog says entries are for search engines (#1913)', () => {
  const shop = () => {
    const s = createStarterState('business', 'Riverside Studio', false);
    return run(s, [
      {
        type: 'collection.create',
        collectionId: 'shop',
        kind: 'structured',
        route: '/shop/',
        fields: { cost: { type: 'number', label: 'Cost' }, starts: { type: 'date', label: 'Starts' } }
      } as EditOperation,
      { type: 'entry.create', collectionId: 'shop', entryId: 'en_bowl1', title: 'Bowl', values: { cost: 12 } } as EditOperation
    ]);
  };

  it('saves the type, its currency and a fact read from a field added in the same save, under the name it is given', () => {
    const s = shop();
    const c = s.collections.shop;
    const draft = schemaDraftOf(c);
    expect(draft.entryType).toBe('');
    expect(draftEntryType(c, draft)).toBe('WebPage');
    expect(draftMappedTypes(c, draft)).toEqual([]);
    const typed = {
      ...draft,
      entryType: 'Product' as const,
      currency: 'eur',
      fields: [...draft.fields, { name: '', schema: newFieldSchema('enum', 'Stock', 'shop'), added: true, key: 'new-1' }]
    };
    expect(draftMappedTypes(c, typed)).toEqual(['Product']);
    expect(draftFactFields(typed, 'price')).toEqual([{ key: 'cost', label: 'Cost' }]);
    expect(draftFactFields(typed, 'availability')).toEqual([{ key: 'new-1', label: 'Stock' }]);
    const mapped = { ...typed, factFields: { Product: { price: 'cost', availability: 'new-1' } } };
    const settled = settleDraft(c, mapped);
    if (typeof settled === 'string') throw new Error(settled);
    const op = schemaUpdateOp(c, settled)!;
    expect(op.structuredData).toEqual({ type: 'Product', currency: 'EUR', fields: { Product: { price: 'cost', availability: 'stock' } } });
    const saved = run(s, [op]);
    expect(saved.collections.shop.settings.structuredData).toEqual({
      type: 'Product',
      currency: 'EUR',
      fields: { Product: { price: 'cost', availability: 'stock' } }
    });
    // Opened again and saved untouched, nothing changes.
    expect(schemaUpdateOp(saved.collections.shop, schemaDraftOf(saved.collections.shop))).toBeNull();
  });

  it('saves no currency the dialog no longer shows, and leaves one that is not three letters A to Z for the engine to refuse', () => {
    const c = shop().collections.shop;
    const draft = schemaDraftOf(c);
    expect(schemaUpdateOp(c, { ...draft, entryType: 'Person', currency: 'XYZ' })!.structuredData).toEqual({ type: 'Person' });
    expect(schemaUpdateOp(c, { ...draft, entryType: 'Product', currency: 'uſd' })!.structuredData).toEqual({
      type: 'Product',
      currency: 'uſd'
    });
    expect(() => run(shop(), [schemaUpdateOp(c, { ...draft, entryType: 'Product', currency: 'uſd' })!])).toThrow(/not a currency code/);
  });

  it('saves that the publisher offers the entries while a type the dialog shows names it in a role', () => {
    const c = shop().collections.shop;
    const draft = schemaDraftOf(c);
    expect(draft.byPublisher).toBe(false);
    const op = schemaUpdateOp(c, { ...draft, entryType: 'Service', byPublisher: true })!;
    expect(op.structuredData).toEqual({ type: 'Service', byPublisher: true });
    const saved = run(shop(), [op]);
    expect(schemaDraftOf(saved.collections.shop).byPublisher).toBe(true);
    expect(schemaUpdateOp(saved.collections.shop, schemaDraftOf(saved.collections.shop))).toBeNull();
    // Turned off again, it is no setting at all.
    expect(
      schemaUpdateOp(saved.collections.shop, { ...schemaDraftOf(saved.collections.shop), byPublisher: false })!.structuredData
    ).toEqual({ type: 'Service' });
    // A choice saved while no type had a role (it shows no switch) isn't carried on to one that does.
    const person = run(shop(), [
      { type: 'collection.update', collectionId: 'shop', structuredData: { type: 'Person', byPublisher: true } } as EditOperation
    ]).collections.shop;
    expect(schemaDraftOf(person).byPublisher).toBe(false);
    expect(schemaUpdateOp(person, { ...schemaDraftOf(person), entryType: 'Event' })!.structuredData).toEqual({ type: 'Event' });
    // A person has no such role, so the dialog doesn't show the choice and nothing is saved of it.
    expect(schemaUpdateOp(c, { ...draft, entryType: 'Person', byPublisher: true })!.structuredData).toEqual({ type: 'Person' });
  });

  it('maps the fields of a type an entry is set to, and drops a fact whose field is removed', () => {
    let s = run(shop(), [
      {
        type: 'collection.update',
        collectionId: 'shop',
        structuredData: { type: 'Product', fields: { Product: { price: 'cost' }, Event: { startDate: 'starts' } } }
      } as EditOperation,
      { type: 'entry.update', collectionId: 'shop', entryId: 'en_bowl1', structuredType: 'Event' } as EditOperation
    ]);
    const c = s.collections.shop;
    const draft = schemaDraftOf(c);
    expect(draftMappedTypes(c, draft)).toEqual(['Product', 'Event']);
    const removed = { ...draft, fields: draft.fields.filter((f) => f.name !== 'starts') };
    const settled = settleDraft(c, removed);
    if (typeof settled === 'string') throw new Error(settled);
    const op = schemaUpdateOp(c, settled)!;
    expect(op.structuredData).toEqual({ type: 'Product', fields: { Product: { price: 'cost' } } });
    s = run(s, [op]);
    expect(s.collections.shop.settings.structuredData).toEqual({ type: 'Product', fields: { Product: { price: 'cost' } } });
    // Back to its kind: the setting goes.
    const cleared = schemaDraftOf(s.collections.shop);
    expect(schemaUpdateOp(s.collections.shop, { ...cleared, entryType: '', factFields: {} })!.structuredData).toBeNull();
  });
});

describe('what a collection’s entries are called in a sentence', () => {
  it('gives a noun the article it is said with', () => {
    expect(withArticle('essay')).toBe('an essay');
    expect(withArticle('advisor')).toBe('an advisor');
    expect(withArticle('team member')).toBe('a team member');
    expect(withArticle('user story')).toBe('a user story');
    expect(withArticle('unit')).toBe('a unit');
    expect(withArticle('update')).toBe('an update');
    expect(withArticle('hour')).toBe('an hour');
    expect(withArticle('one-pager')).toBe('a one-pager');
    expect(withArticle('FAQ')).toBe('an FAQ');
    expect(withArticle('URL')).toBe('a URL');
    expect(withArticle('unofficial update')).toBe('an unofficial update');
    expect(withArticle('uninstall note')).toBe('an uninstall note');
    expect(withArticle('utility')).toBe('a utility');
    expect(withArticle('R&D project')).toBe('an R&D project');
    // A name or initialism keeps its capitals inside a sentence.
    const named = (singularName: string) =>
      ({ settings: { id: 'c', name: 'C', singularName } }) as unknown as Parameters<typeof entryNounLower>[0];
    expect(entryNounLower(named('R&D project'))).toBe('R&D project');
    expect(entryNounLower(named('FAQ'))).toBe('FAQ');
    expect(entryNounLower(named('Essay'))).toBe('essay');
  });

  it('lowers every Title-Case word of a name inside a sentence, keeping acronyms and names (#1795)', () => {
    const named = (singularName: string, name = 'C') =>
      ({ settings: { id: 'c', name, singularName }, entries: {} }) as unknown as Parameters<typeof emptyCollectionNote>[0];
    expect(entryNounLower(named('Case Study'))).toBe('case study');
    expect(entryNounLower(named('Team Member'))).toBe('team member');
    expect(entryNounLower(named('Follow-Up Note'))).toBe('follow-up note');
    expect(entryNounLower(named('FAQ Item'))).toBe('FAQ item');
    expect(entryNounLower(named('R&D Project'))).toBe('R&D project');
    expect(entryNounLower(named('McKinsey Report'))).toBe('McKinsey report');
    expect(entryNounLower(named('iPhone Review'))).toBe('iPhone review');
    expect(entryNounLower(named('Plan B Option'))).toBe('plan B option');
    expect(inSentence('Bench Notes')).toBe('bench notes');
    expect(inSentence('Case Studies')).toBe('case studies');
    expect(inSentence('FAQs')).toBe('FAQs');
    expect(inSentence('Posts')).toBe('posts');
    expect(inSentence('Études Récentes')).toBe('études récentes');
    expect(inSentence('Case–Study / “Team Notes”')).toBe('case–study / “team notes”');
    expect(inSentence('Q&A Version2 Notes')).toBe('Q&A version2 notes');
    expect(inSentence('')).toBe('');
    expect(pluralNoun(entryNounLower(named('Case Study')))).toBe('case studies');
    expect(pluralNoun(entryNounLower(named('FAQ')))).toBe('FAQs');
    // A collection named in the singular still lists its entries in the plural.
    expect(entriesInSentence({ settings: { id: 'blog', name: 'Blog', singularName: 'Post' } } as never)).toBe('posts');
    expect(entriesInSentence(named('Case Study'))).toBe('case studies');
    expect(entriesInSentence(named('FAQ'))).toBe('FAQs');
    expect(entriesInSentence(named('Quiz'))).toBe('quizzes');
    expect(emptyCollectionTitle(named('Case Study', 'Case Studies'))).toBe('No case studies yet');
    expect(firstEntryLabel(named('Case Study', 'Case Studies'))).toBe('Add the first case study');
    // Its button says it all: no line under the heading repeats it.
    expect(emptyCollectionNote(named('Case Study', 'Case Studies'))).toBeNull();
  });

  it('says a count with the noun’s own plural', () => {
    expect(pluralNoun('essay')).toBe('essays');
    expect(pluralNoun('story')).toBe('stories');
    expect(pluralNoun('property')).toBe('properties');
    expect(pluralNoun('entry')).toBe('entries');
    expect(pluralNoun('day')).toBe('days');
    expect(pluralNoun('box')).toBe('boxes');
    expect(pluralNoun('case study')).toBe('case studies');
    expect(pluralNoun('Case Study')).toBe('Case Studies');
    expect(pluralNoun('FAQ')).toBe('FAQs');
    expect(pluralNoun('field note')).toBe('field notes');
    expect(pluralNoun('person')).toBe('people');
    expect(pluralNoun('Key person')).toBe('Key people');
    expect(pluralNoun('news')).toBe('news');
    expect(pluralNoun('business analysis')).toBe('business analyses');
    expect(pluralNoun('criterion')).toBe('criteria');
  });

  it('says what to do with nothing open: the first entry of an empty collection, else one to open', () => {
    const bare = createStarterState('business', 'Riverside Studio', false);
    const journal = applyOperations(bare, [
      { type: 'collection.create', collectionId: 'posts', name: 'Journal', singularName: 'Essay' }
    ]).state;
    // An empty collection's list says how to start, with the sidebar's verb, and the blog what its entries are.
    expect(emptyCollectionTitle(journal.collections.posts)).toBe('No essays yet');
    expect(firstEntryLabel(journal.collections.posts)).toBe('Write the first essay');
    expect(emptyCollectionNote(journal.collections.posts)).toBe(
      'Write articles, news and updates. Each essay gets a page of its own on the site.'
    );
    // Someone who can't add one (a viewer, a project open read-only) is told where they come from.
    expect(emptyCollectionNote(journal.collections.posts, false)).toBe('Essays show here once they are added.');
    const advisors = applyOperations(journal, [
      { type: 'collection.create', collectionId: 'advisors', name: 'Advisors', singularName: 'Advisor', kind: 'structured' },
      { type: 'entry.create', collectionId: 'advisors', entryId: 'en_rosa', title: 'Rosa Finch' }
    ]).state;
    // What to do first to ask the AI for a change: the first entry, or one to open.
    expect(nothingOpenStep(journal.collections.posts)).toBe('write one in Journal');
    expect(nothingOpenStep(advisors.collections.advisors)).toBe('open one from Advisors');
    const synced = { ...advisors.collections.advisors, settings: { ...advisors.collections.advisors.settings, sourceId: 'src_1' } };
    expect(emptyCollectionNote({ ...synced, entries: {} })).toBe(
      'These advisors come from an outside source, and show here once it syncs.'
    );
    expect(nothingOpenStep(synced)).toBe('Advisors is changed at its source');
    expect(isArticleCollection(journal.collections.posts)).toBe(true);
    expect(isArticleCollection(advisors.collections.advisors)).toBe(false);
  });
});

describe('a list field in the schema dialog (#2939)', () => {
  const base = () => {
    const s = createStarterState('business', 'Riverside Studio', false);
    return run(s, [
      ...starterCollectionOps(s, 'team')!.ops,
      { type: 'entry.create', collectionId: 'team', entryId: 'en_ana1', title: 'Ana', values: { role: 'Potter' } }
    ]);
  };
  const saved = (s: ProjectState, draft: ReturnType<typeof schemaDraftOf>) => {
    const settled = settleDraft(s.collections.team, draft);
    if (typeof settled === 'string') throw new Error(settled);
    return schemaUpdateOp(s.collections.team, settled);
  };
  const relabelCell = (row: FieldRow, key: string | undefined, label: string) =>
    rowWithCells(
      row,
      rowCells(row).map((c) => (c.key === key || c.name === key ? { ...c, schema: { ...c.schema, label } as ListFieldCellSchema } : c))
    );
  /** A new list field of the dialog with its cells labelled and made the kinds given. */
  const newList = (label: string, cells: Array<[string, ListCellType]>, key = 'new-1'): FieldRow => {
    let row = newFieldRow('list', label, 'team', key);
    row = rowWithCells(row, [{ ...rowCells(row)[0], schema: newCellSchema(cells[0][1], cells[0][0]) }]);
    for (const [cellLabel, type] of cells.slice(1)) {
      row = addCell(row, type);
      row = relabelCell(row, rowCells(row).at(-1)!.key, cellLabel);
    }
    return row;
  };
  const withList = (s: ProjectState, row: FieldRow) => {
    const draft = schemaDraftOf(s.collections.team);
    return run(s, [saved(s, { ...draft, fields: [...draft.fields, row] })!]);
  };

  it('offers a list among the fields to add, starting with one text field for its rows', () => {
    const row = newFieldRow('list', 'Steps', 'team', 'new-1');
    expect(row).toMatchObject({ name: '', added: true, schema: { type: 'list', itemLabel: 'Item' } });
    expect(rowCells(row).map((c) => [c.name, c.added, c.schema.label, c.schema.type])).toEqual([['', true, 'Text', 'string']]);
    expect(FIELD_TYPE_LABELS.list).toBe('List');
  });

  it('saves a list with an item label, a title and typed fields as one collection.update, and reads them back exactly', () => {
    const s = base();
    let row = newList('Questions', [
      ['Question', 'string'],
      ['Answer', 'richtext'],
      ['Popular', 'boolean'],
      ['Level', 'enum']
    ]);
    const [question, , , level] = rowCells(row);
    row = { ...row, schema: { ...row.schema, itemLabel: ' Question ', titleField: question.key } as FieldRow['schema'] };
    row = rowWithCells(
      row,
      rowCells(row).map((c) =>
        c.key === level.key
          ? {
              ...c,
              schema: {
                ...c.schema,
                options: [
                  { value: 'first', label: 'Easy' },
                  { value: 'second', label: 'Hard to say' }
                ],
                default: 'second'
              } as ListFieldCellSchema
            }
          : c.key === question.key
            ? { ...c, schema: { ...c.schema, multiline: true } as ListFieldCellSchema }
            : c
      )
    );
    const draft = schemaDraftOf(s.collections.team);
    const op = saved(s, { ...draft, fields: [...draft.fields, row] })!;
    expect(Object.keys(op).sort()).toEqual(['collectionId', 'fields', 'type']);
    const after = run(s, [op]);
    const field = after.collections.team.settings.fields.questions as ListFieldSchema;
    expect(field).toMatchObject({ type: 'list', label: 'Questions', itemLabel: 'Question', titleField: 'question', default: [] });
    expect(Object.keys(field.fields)).toEqual(['question', 'answer', 'popular', 'level']);
    expect(field.fields.question).toMatchObject({ type: 'string', multiline: true });
    expect(field.fields.level).toMatchObject({
      type: 'enum',
      default: 'hard-to-say',
      options: [
        { value: 'easy', label: 'Easy' },
        { value: 'hard-to-say', label: 'Hard to say' }
      ]
    });
    // Reopened, the dialog shows what was saved, in its order, and changing nothing saves nothing.
    const again = schemaDraftOf(after.collections.team);
    expect(rowCells(again.fields.find((f) => f.name === 'questions')!).map((c) => [c.name, c.added, c.schema.label])).toEqual([
      ['question', undefined, 'Question'],
      ['answer', undefined, 'Answer'],
      ['popular', undefined, 'Popular'],
      ['level', undefined, 'Level']
    ]);
    expect(saved(after, again)).toBeNull();
    expect(errors(after)).toEqual([]);
  });

  it('names fields after their labels, free of each other, and refuses an empty or repeated label before saving', () => {
    const s = base();
    const draft = schemaDraftOf(s.collections.team);
    const row = newList('Facts', [
      ['Label', 'string'],
      ['Value', 'string']
    ]);
    const [, b] = rowCells(row);
    expect(cellProblems(row).size).toBe(0);
    expect(cellProblems(relabelCell(row, b.key, '  label '))).toEqual(new Map([[b.key!, 'Another field is already called “label”.']]));
    expect(cellProblems(relabelCell(row, b.key, '  '))).toEqual(new Map([[b.key!, 'Give it a label.']]));
    // A refused Save says it in the footer, away from the list, so it is a sentence naming the list whose rows' fields
    // are the trouble, not the field's own words with the list's label stuck on.
    expect(settleDraft(s.collections.team, { ...draft, fields: [...draft.fields, relabelCell(row, b.key, 'LABEL')] })).toBe(
      'Two fields of Facts are called “LABEL”.'
    );
    expect(settleDraft(s.collections.team, { ...draft, fields: [...draft.fields, relabelCell(row, b.key, '  ')] })).toBe(
      'Every field of Facts needs a label.'
    );
    const empty = rowWithCells(row, []);
    expect(cellProblems(empty)).toEqual(new Map([['', 'A list needs at least one field for its rows to fill in.']]));
    expect(settleDraft(s.collections.team, { ...draft, fields: [...draft.fields, empty] })).toBe(
      'Facts needs at least one field for its rows to fill in.'
    );
    // Labels that make the same name are told apart, and one that is no name at all still gets one.
    let odd = relabelCell(relabelCell(row, rowCells(row)[0].key, 'Year 2'), b.key, 'Year-2!');
    odd = addCell(odd);
    odd = relabelCell(odd, rowCells(odd).at(-1)!.key, '???');
    const op = saved(s, { ...draft, fields: [...draft.fields, odd] })!;
    const fields = (run(s, [op]).collections.team.settings.fields.facts as ListFieldSchema).fields;
    expect(Object.keys(fields)).toEqual(['year2', 'year22', 'field']);
  });

  it('keeps a saved field’s name and kind when it is relabelled, moved, or has a field added', () => {
    const s = withList(
      base(),
      newList('Steps', [
        ['Heading', 'string'],
        ['Detail', 'string']
      ])
    );
    const draft = schemaDraftOf(s.collections.team);
    const i = draft.fields.findIndex((f) => f.name === 'steps');
    const row = draft.fields[i];
    const [heading, detail] = rowCells(row);
    // Relabelled and swapped: the names stay, so entries' rows keep their values.
    const moved = rowWithCells(relabelCell(row, 'detail', 'Body'), [
      { ...detail, schema: { ...detail.schema, label: 'Body' } as ListFieldCellSchema },
      heading
    ]);
    const op = saved(s, { ...draft, fields: draft.fields.map((f, j) => (j === i ? moved : f)) })!;
    const fields = (op.fields as unknown as Record<string, ListFieldSchema>).steps.fields;
    expect(Object.keys(fields)).toEqual(['detail', 'heading']);
    expect(fields.detail.label).toBe('Body');
    // One more, named after its label, at the end.
    let added = addCell(row, 'number');
    added = relabelCell(added, rowCells(added).at(-1)!.key, 'Minutes');
    const after = run(s, [saved(s, { ...draft, fields: draft.fields.map((f, j) => (j === i ? added : f)) })!]);
    const steps = after.collections.team.settings.fields.steps as ListFieldSchema;
    expect(Object.keys(steps.fields)).toEqual(['heading', 'detail', 'minutes']);
    expect(steps.fields.minutes.type).toBe('number');
  });

  it('retypes a field that is not saved freely, and a title follows its field to the name it is saved under', () => {
    const row = newList('Steps', [
      ['Heading', 'string'],
      ['Detail', 'string']
    ]);
    const [heading, detail] = rowCells(row);
    expect(retypeCell(detail.schema, 'enum')).toMatchObject({ type: 'enum', label: 'Detail', options: expect.any(Array) });
    expect(retypeCell(detail.schema, 'string')).toBe(detail.schema);
    const titled = { ...row, schema: { ...row.schema, titleField: detail.key } as FieldRow['schema'] };
    const s = base();
    const draft = schemaDraftOf(s.collections.team);
    const op = saved(s, { ...draft, fields: [...draft.fields, titled] })!;
    expect((op.fields as unknown as Record<string, ListFieldSchema>).steps.titleField).toBe('detail');
    // Removing the field that titles a row leaves it with no title, and a new field never takes it over.
    const without = rowWithCells(titled, [heading]);
    expect((without.schema as ListFieldSchema).titleField).toBeUndefined();
    expect((addCell(without).schema as ListFieldSchema).titleField).toBeUndefined();
    // A new row of the dialog changed to a list starts a list; changed away from one, loses its cells.
    const text = newFieldRow('string', 'Notes', 'team', 'new-2');
    expect(rowCells(text)).toEqual([]);
    const list = retypeRow(text, 'list', 'team');
    expect(rowCells(list)).toHaveLength(1);
    expect(rowCells(list)[0]).toMatchObject({ name: '', added: true, key: 'cell-1' });
    expect(list).toMatchObject({ added: true, key: 'new-2', schema: { type: 'list', label: 'Notes' } });
    expect(retypeRow(list, 'number', 'team').cells).toBeUndefined();
  });

  it('says what removing a saved field takes from the entries’ rows, and nothing for one that was never saved', () => {
    let s = withList(
      base(),
      newList('Steps', [
        ['Heading', 'string'],
        ['Detail', 'string']
      ])
    );
    s = run(s, [
      {
        type: 'entry.create',
        collectionId: 'team',
        entryId: 'en_bo001',
        title: 'Bo',
        values: {
          steps: [
            { id: 'i_row1aaaa', heading: 'One', detail: 'First' },
            { id: 'i_row2aaaa', heading: 'Two', detail: 'Second' }
          ]
        }
      },
      {
        type: 'entry.create',
        collectionId: 'team',
        entryId: 'en_cy001',
        title: 'Cy',
        values: { steps: [{ id: 'i_row3aaaa', heading: 'Three' }] }
      },
      { type: 'entry.create', collectionId: 'team', entryId: 'en_di001', title: 'Di', values: {} }
    ] as EditOperation[]);
    const draft = schemaDraftOf(s.collections.team);
    const i = draft.fields.findIndex((f) => f.name === 'steps');
    const edit = (cells: ReturnType<typeof rowCells>) => ({
      ...draft,
      fields: draft.fields.map((f, j) => (j === i ? rowWithCells(f, cells) : f))
    });
    const [heading, detail] = rowCells(draft.fields[i]);
    const fresh = rowCells(addCell(draft.fields[i])).at(-1)!;
    expect(schemaLosses(s.collections.team, draft)).toEqual([]);
    expect(schemaLosses(s.collections.team, edit([heading]))).toEqual(['Steps › Detail: the value its rows hold in 2 entries']);
    expect(schemaLosses(s.collections.team, edit([detail]))).toEqual(['Steps › Heading: the value its rows hold in 2 entries']);
    // A field moved, one added, and one added then removed again lose nothing.
    expect(schemaLosses(s.collections.team, edit([detail, heading]))).toEqual([]);
    expect(schemaLosses(s.collections.team, edit([heading, detail, fresh]))).toEqual([]);
    expect(schemaLosses(s.collections.team, edit([heading, detail]))).toEqual([]);
    // Removing the whole list says what it always said of a field.
    expect(schemaLosses(s.collections.team, { ...draft, fields: draft.fields.filter((f) => f.name !== 'steps') })).toEqual([
      'Steps: the value 2 entries have'
    ]);
    // Saved, the rows lose only that field.
    const after = run(s, [saved(s, edit([heading]))!]);
    expect(after.collections.team.entries.en_bo001.values.steps).toEqual([
      { id: 'i_row1aaaa', heading: 'One' },
      { id: 'i_row2aaaa', heading: 'Two' }
    ]);
    expect(errors(after)).toEqual([]);
  });

  it('keeps a list out of the facts an index card shows, and out of the facts a page tells search engines', () => {
    const s = withList(base(), newList('Steps', [['Heading', 'string']]));
    const draft = schemaDraftOf(s.collections.team);
    expect(draftCardFields({ ...draft, cardFields: ['role', 'steps'] })).toEqual(['role']);
    expect(draftCardFields({ ...draft, ...draftChooseCards(draft, true) })).not.toContain('steps');
    expect(draftFactFields(draft, 'jobTitle').map((f) => f.key)).not.toContain('steps');
  });

  it('leaves a repeated label the project already has alone, and says one the author just gave', () => {
    const s = run(base(), [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          dates: {
            type: 'list',
            label: 'Dates',
            fields: {
              start: { type: 'string', label: 'Date' },
              finish: { type: 'string', label: 'Date' },
              note: { type: 'string', label: 'Note' }
            }
          }
        }
      } as EditOperation
    ]);
    const draft = schemaDraftOf(s.collections.team);
    const i = draft.fields.findIndex((f) => f.name === 'dates');
    const row = draft.fields[i];
    expect(cellProblems(row).size).toBe(0);
    expect(saved(s, { ...draft, name: 'Crew' })).toEqual({ type: 'collection.update', collectionId: 'team', name: 'Crew' });
    // Either of the others given a label that is already there is said, wherever it stands.
    expect([...cellProblems(relabelCell(row, 'note', 'date')).keys()]).toEqual(['note']);
    expect([...cellProblems(relabelCell(row, 'start', 'Note')).keys()]).toEqual(['start']);
  });

  it('only lets a field that shows as words or a number title a row', () => {
    const row = newList('Steps', [
      ['Heading', 'string'],
      ['Done', 'boolean']
    ]);
    const [heading, done] = rowCells(row);
    expect(titleChoices(row).map((c) => c.key)).toEqual([heading.key]);
    const titled = { ...row, schema: { ...row.schema, titleField: heading.key } as FieldRow['schema'] };
    expect(rowTitleKey(titled)).toBe(heading.key);
    // Made a yes or no, the field stops titling the row, and stays clear when it is made words again.
    const yesNo = rowWithCells(titled, [{ ...heading, schema: newCellSchema('boolean', 'Heading') }, done]);
    expect((yesNo.schema as ListFieldSchema).titleField).toBeUndefined();
    expect(rowTitleKey(rowWithCells(yesNo, [heading, done]))).toBe('');
    // A title the project already has on a saved yes or no is left as it is, and still shown among the choices.
    const kept = {
      ...row,
      schema: { ...row.schema, titleField: 'done' } as FieldRow['schema'],
      cells: [
        { name: 'heading', schema: heading.schema },
        { name: 'done', schema: done.schema }
      ]
    };
    expect(rowTitleKey(rowWithCells(kept, rowCells(kept)))).toBe('done');
    expect(titleChoices(kept).map((c) => c.name)).toEqual(['heading', 'done']);
    // Another title chosen meanwhile, the saved one stays among the choices to go back to.
    const other = { ...kept, savedTitle: 'done', schema: { ...kept.schema, titleField: 'heading' } as FieldRow['schema'] };
    expect(titleChoices(other).map((c) => c.name)).toEqual(['heading', 'done']);
    expect(titleChoices({ ...other, savedTitle: undefined }).map((c) => c.name)).toEqual(['heading']);
  });

  it('does not count a field moved and moved back as a change, and refuses more fields than a row holds', () => {
    const s = withList(
      base(),
      newList('Steps', [
        ['Heading', 'string'],
        ['Detail', 'string']
      ])
    );
    const withTitle = run(s, [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: { ...s.collections.team.settings.fields, steps: { ...s.collections.team.settings.fields.steps, titleField: 'detail' } }
      } as EditOperation
    ]);
    const draft = schemaDraftOf(withTitle.collections.team);
    const i = draft.fields.findIndex((f) => f.name === 'steps');
    const [heading, detail] = rowCells(draft.fields[i]);
    const there = rowWithCells(draft.fields[i], [detail, heading]);
    const back = rowWithCells(there, [heading, detail]);
    expect(saved(withTitle, { ...draft, fields: draft.fields.map((f, j) => (j === i ? back : f)) })).toBeNull();
    expect(saved(withTitle, { ...draft, fields: draft.fields.map((f, j) => (j === i ? there : f)) })).not.toBeNull();
    const many = Array.from({ length: MAX_LIST_FIELD_CELLS + 1 }, (_, n) => ({
      name: '',
      added: true,
      key: `cell-${n}`,
      schema: newCellSchema('string', `Field ${n}`)
    }));
    expect(cellProblems(rowWithCells(newFieldRow('list', 'Big', 'team', 'new-1'), many)).get('')).toBe(
      `A row can have at most ${MAX_LIST_FIELD_CELLS} fields.`
    );
  });

  it('saves a choice’s new option under a value of its own, never one a removed option had', () => {
    const s = run(base(), [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          steps: {
            type: 'list',
            label: 'Steps',
            fields: {
              level: {
                type: 'enum',
                label: 'Level',
                options: [
                  { value: 'a', label: 'A' },
                  { value: 'b', label: 'B' }
                ],
                default: 'a'
              }
            }
          }
        }
      } as EditOperation
    ]);
    const draft = schemaDraftOf(s.collections.team);
    const i = draft.fields.findIndex((f) => f.name === 'steps');
    const [level] = rowCells(draft.fields[i]);
    const swapped = rowWithCells(draft.fields[i], [
      {
        ...level,
        schema: {
          ...level.schema,
          options: [
            { value: 'a', label: 'A' },
            { value: '~2', label: 'B' }
          ]
        } as ListFieldCellSchema
      }
    ]);
    const op = saved(s, { ...draft, fields: draft.fields.map((f, j) => (j === i ? swapped : f)) })!;
    const options = ((op.fields as unknown as Record<string, ListFieldSchema>).steps.fields.level as { options: unknown }).options;
    expect(options).toEqual([
      { value: 'a', label: 'A' },
      { value: 'b-2', label: 'B' }
    ]);
  });

  it('adds a list in one collection.update', () => {
    const s = base();
    const draft = schemaDraftOf(s.collections.team);
    const op = saved(s, { ...draft, fields: [...draft.fields, newList('Steps', [['Heading', 'string']])] })!;
    expect(Object.keys(op).sort()).toEqual(['collectionId', 'fields', 'type']);
    expect(errors(run(s, [op]))).toEqual([]);
  });
});
