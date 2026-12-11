/**
 * A collection's date field that includes a time of day (#4228): an event's start, a class's session. It holds
 * YYYY-MM-DDTHH:MM (or a day alone while the time isn't known), reads with its time in the collection's language,
 * states it in a `<time datetime>` on the website, carries it into an event's structured data, and keeps it through
 * imports, syncs, editorial briefs and the assistant's tools. A date field without a time works as it always has.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { defFile } from '@shared/component-paths';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { documentGraph } from '@generator/structured-data';
import { entryFieldValue } from '@shared/entry-fields';
import { recordFacts } from '@shared/entry-feed';
import { csvText } from '@shared/csv';
import { readCsvTable } from '@shared/record-table';
import { planRecordImport, suggestMapping } from '@pipeline/record-import';
import { calendarDateTime, fieldValue as syncedValue } from '../../src/main/sources/mapping';
import { fieldKinds } from '../../src/main/sources/sync';
import { runConverter } from '../../src/main/sources/converter';
import { converterTemplate } from '../../src/renderer/src/lib/sources';
import { entryBriefOf } from '@pipeline/editorial-entries';
import { fieldValueSchema } from '@shared/editorial/content';
import { executeTool, type ToolHost } from '@agent/tools';
import type { AuthorityGrants } from '@agent/scope';
import { collectionGrantRefusal } from '@shared/collection-grant';
import { queryProblem } from '@engine/collection-sources';
import { schemaDraftOf, schemaUpdateOp, settleDraft } from '@shared/content';
import { collectionsSummary } from '@agent/context';

const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;

/** The business starter with Events (entry pages and an index), whose Starts holds a time and Ends a day alone. */
function events(): ProjectState {
  return apply(createStarterState('business', 'Riverside Studio', false), [
    {
      type: 'collection.create',
      collectionId: 'events',
      kind: 'structured',
      singularName: 'Event',
      route: '/events/',
      pages: { detail: true, archive: true },
      fields: {
        starts: { type: 'date', label: 'Starts', time: true },
        ends: { type: 'date', label: 'Ends' },
        venue: { type: 'string', label: 'Venue' }
      },
      structuredData: { type: 'Event', fields: { Event: { startDate: 'starts', venue: 'venue' } } }
    } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'events',
      entryId: 'en_fair',
      title: 'Craft fair',
      draft: false,
      values: { starts: '2027-05-14T19:30', ends: '2027-05-14', venue: 'Mill Hall' }
    }
  ]);
}

function refusal(s: ProjectState, ops: EditOperation[]): string {
  try {
    applyOperations(s, ops);
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    return (e as Error).message;
  }
  throw new Error('Expected the change to be refused.');
}

const set = (values: Record<string, unknown>): EditOperation =>
  ({ type: 'entry.update', collectionId: 'events', entryId: 'en_fair', values }) as EditOperation;

describe('a date field that includes a time', () => {
  it('keeps the time setting only when on, and holds a time or a day alone, to the minute', () => {
    const s = events();
    expect(s.collections.events.settings.fields.starts).toEqual({ type: 'date', label: 'Starts', time: true, default: '' });
    expect(s.collections.events.settings.fields.ends).toEqual({ type: 'date', label: 'Ends', default: '' });
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    expect(apply(s, [set({ starts: '2027-05-14' })]).collections.events.entries.en_fair.values.starts).toBe('2027-05-14');
    expect(apply(s, [set({ starts: '2027-05-14T00:00' })]).collections.events.entries.en_fair.values.starts).toBe('2027-05-14T00:00');
    for (const bad of ['2027-05-14T24:00', '2027-05-14T19:30:00', '2027-05-14 19:30', '2027-05-14T19:30Z', '2027-02-30T10:00', '19:30'])
      expect(refusal(s, [set({ starts: bad })]), bad).toMatch(/is not a date written YYYY-MM-DD or a date and time/);
    // A field without the setting holds a day alone, and says how to give it a time.
    expect(refusal(s, [set({ ends: '2027-05-14T21:00' })])).toMatch(
      /has a time of day, and the field holds a date alone\. Turn on Include a time/
    );
    expect(
      refusal(s, [
        {
          type: 'collection.create',
          collectionId: 'talks',
          fields: { at: { type: 'date', label: 'At', time: 'yes' } }
        } as unknown as EditOperation
      ])
    ).toMatch(/"time" is true/);
  });

  it('turns a time on with every day kept, and off only once no entry holds a time', () => {
    const s = events();
    const fields = (time: boolean) => ({
      starts: { type: 'date', label: 'Starts', ...(time ? { time: true } : {}) },
      ends: { type: 'date', label: 'Ends', time: true },
      venue: { type: 'string', label: 'Venue' }
    });
    const on = apply(s, [{ type: 'collection.update', collectionId: 'events', fields: fields(true) } as EditOperation]);
    expect(on.collections.events.settings.fields.ends).toMatchObject({ time: true });
    expect(on.collections.events.entries.en_fair.values.ends).toBe('2027-05-14');
    // Off, a time an entry holds would be lost: refused, naming the entry, until it holds its day alone.
    expect(refusal(s, [{ type: 'collection.update', collectionId: 'events', fields: fields(false) } as EditOperation])).toBe(
      '“Craft fair” has a time in Starts, so the field still needs Include a time. Give that entry its date alone first.'
    );
    const dayOnly = apply(s, [set({ starts: '2027-05-14' })]);
    const off = apply(dayOnly, [{ type: 'collection.update', collectionId: 'events', fields: fields(false) } as EditOperation]);
    expect(off.collections.events.settings.fields.starts).toEqual({ type: 'date', label: 'Starts', default: '' });
  });

  it('keeps a default’s time while the setting is off and on again in the dialog, and its day once saved off', () => {
    const s = apply(events(), [
      {
        type: 'collection.update',
        collectionId: 'events',
        fields: {
          starts: { type: 'date', label: 'Starts', time: true, default: '2027-05-14T19:30' },
          ends: { type: 'date', label: 'Ends' },
          venue: { type: 'string', label: 'Venue' }
        }
      } as EditOperation,
      set({ starts: '2027-05-14' })
    ]);
    const c = s.collections.events;
    const toggled = (time: boolean) => {
      const draft = schemaDraftOf(c);
      const row = draft.fields.find((f) => f.name === 'starts')!;
      const { time: _t, ...rest } = row.schema as { time?: true };
      void _t;
      row.schema = (time ? { ...rest, time: true } : rest) as typeof row.schema;
      const settled = settleDraft(c, draft);
      if (typeof settled === 'string') throw new Error(settled);
      return schemaUpdateOp(c, settled);
    };
    // Off and on again before saving: nothing changed.
    const draft = schemaDraftOf(c);
    const row = draft.fields.find((f) => f.name === 'starts')!;
    row.schema = { ...(row.schema as object), time: undefined } as unknown as typeof row.schema;
    row.schema = { ...(row.schema as object), time: true } as unknown as typeof row.schema;
    expect(row.schema).toMatchObject({ default: '2027-05-14T19:30' });
    expect(toggled(true)?.fields?.starts ?? c.settings.fields.starts).toMatchObject({ time: true, default: '2027-05-14T19:30' });
    const off = toggled(false)!;
    expect(off.fields!.starts).toEqual({ type: 'date', label: 'Starts', default: '2027-05-14' });
    expect(apply(s, [off]).collections.events.settings.fields.starts).toEqual({ type: 'date', label: 'Starts', default: '2027-05-14' });
  });

  it('reads with its time in the collection’s language, raw as stored, never moved by the time zone', () => {
    const tz = process.env.TZ;
    try {
      for (const zone of ['America/Los_Angeles', 'Pacific/Kiritimati']) {
        process.env.TZ = zone;
        const s = events();
        const c = s.collections.events;
        const ctx = { state: s, collection: c, entry: c.entries.en_fair, neighbours: {} };
        expect(entryFieldValue(ctx, 'field.starts')).toBe('May 14, 2027 at 7:30 PM');
        expect(entryFieldValue(ctx, 'field.starts', 'raw')).toBe('2027-05-14T19:30');
        expect(entryFieldValue(ctx, 'field.ends')).toBe('May 14, 2027');
        const german = apply(s, [{ type: 'collection.update', collectionId: 'events', language: 'de' } as EditOperation]);
        const g = german.collections.events;
        expect(entryFieldValue({ state: german, collection: g, entry: g.entries.en_fair, neighbours: {} }, 'field.starts')).toBe(
          '14. Mai 2027 um 19:30'
        );
      }
    } finally {
      process.env.TZ = tz;
    }
  });

  it('states its date and time in a <time> on the entry’s page and its card, and in the event’s structured data', () => {
    const s = events();
    const files = generateProject(publishedState(s));
    const page = files.get('src/routes/events/craft-fair/+page.svelte')!;
    expect(page).toContain('<time datetime={"2027-05-14T19:30"}>{"May 14, 2027 at 7:30 PM"}</time>');
    expect(page).toContain('<time datetime={"2027-05-14"}>{"May 14, 2027"}</time>');
    const index = files.get('src/routes/events/+page.svelte')!;
    expect(index).toContain('<dd><time datetime="2027-05-14T19:30">{"May 14, 2027 at 7:30 PM"}</time></dd>');
    const c = s.collections.events;
    expect(recordFacts(s, c, c.entries.en_fair)).toEqual([
      { label: 'Starts', value: 'May 14, 2027 at 7:30 PM', datetime: '2027-05-14T19:30' },
      { label: 'Ends', value: 'May 14, 2027', datetime: '2027-05-14' },
      { label: 'Venue', value: 'Mill Hall' }
    ]);
    const withUrl = apply(s, [{ type: 'site.update', baseUrl: 'https://example.com' } as EditOperation]);
    const graph = documentGraph(publishedState(withUrl), { kind: 'entry', collectionId: 'events', entryId: 'en_fair' })!;
    expect(graph['@graph'].find((n) => n['@type'] === 'Event')).toMatchObject({
      startDate: '2027-05-14T19:30',
      location: { '@type': 'Place', name: 'Mill Hall' }
    });
  });

  it('takes a text’s own date and time as its <time>, and says when one is no date the clock has', () => {
    const s = structuredClone(events());
    const def: ComponentDefinition = {
      schemaVersion: 1,
      id: 'project.doors',
      componentId: 'project.doors',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Doors open',
      description: '',
      category: 'custom',
      tags: [],
      properties: {},
      parts: { root: { nodeId: 'root', label: 'Root' } },
      tree: { rootIds: ['root'], nodes: { root: { id: 'root', kind: 'text', tag: 'p', text: 'Doors open', datetime: '2027-05-14T19:30' } } }
    };
    s.components[def.id] = def;
    expect(validateState(s).filter((d) => d.code === 'DATETIME_INVALID')).toEqual([]);
    expect(generateProject(s).get(defFile(def))).toContain('<time datetime={"2027-05-14T19:30"}>{"Doors open"}</time>');
    (def.tree!.nodes.root as { datetime?: string }).datetime = '2027-05-14T25:00';
    expect(
      validateState(s)
        .filter((d) => d.code === 'DATETIME_INVALID')
        .map((d) => d.message)
    ).toEqual([expect.stringMatching(/states a date that is not written YYYY-MM-DD, or YYYY-MM-DDTHH:MM with a time/)]);
  });
});

describe('a date and time brought in from elsewhere', () => {
  it('keeps the time a record file writes, and the day alone where the field has no time', () => {
    const s = events();
    const rows = [
      ['Title', 'Starts', 'Ends'],
      ['Pottery night', '2027-06-01 18:45:00', '2027-06-01T21:00'],
      ['Open day', '2027-06-02', '2027-06-02'],
      ['Late show', '2027-06-03T22:15:30+02:00', '2027-06-03']
    ];
    const table = readCsvTable('events.csv', csvText(rows));
    const plan = planRecordImport(s, 'events', table, suggestMapping(s.collections.events, table.columns), 'skip');
    expect(plan.problems).toEqual([]);
    const after = apply(
      s,
      plan.records.map((r) => r.op)
    );
    const byTitle = Object.fromEntries(Object.values(after.collections.events.entries).map((e) => [e.title, e.values]));
    expect(byTitle['Pottery night']).toMatchObject({ starts: '2027-06-01T18:45', ends: '2027-06-01' });
    expect(byTitle['Open day']).toMatchObject({ starts: '2027-06-02', ends: '2027-06-02' });
    // The clock time it is written with, seconds and its zone left out.
    expect(byTitle['Late show']).toMatchObject({ starts: '2027-06-03T22:15' });
    const bad = readCsvTable(
      'events.csv',
      csvText([
        ['Title', 'Starts'],
        ['Late', '2027-06-01T25:00']
      ])
    );
    expect(planRecordImport(s, 'events', bad, suggestMapping(s.collections.events, bad.columns), 'skip').problems.join(' ')).toMatch(
      /or a date and time written YYYY-MM-DDTHH:MM/
    );
  });

  it('syncs a source’s date and time into a field that holds one, at the clock time it is written with', () => {
    const s = events();
    expect(fieldKinds(s, 'events')).toMatchObject({ starts: 'datetime', ends: 'date', venue: 'string' });
    expect(syncedValue('2027-05-14T19:30:00+02:00', 'datetime')).toBe('2027-05-14T19:30');
    expect(syncedValue('2027-05-14 09:05', 'datetime')).toBe('2027-05-14T09:05');
    expect(syncedValue('2027-05-14', 'datetime')).toBe('2027-05-14');
    expect(syncedValue('2027-05-14T19:30:00Z', 'date')).toBe('2027-05-14');
    expect(calendarDateTime(Date.UTC(2027, 4, 14, 19, 30))).toBe('2027-05-14T19:30');
    expect(syncedValue('2027-05-14T19:30:45.120-05:00', 'datetime')).toBe('2027-05-14T19:30');
    for (const bad of [
      '2027-05-14T24:00',
      '2027-02-30T10:00',
      'May 14',
      '2027-05-14T19:30 tomorrow',
      '2027-05-14T19:30:99+99:99',
      '2027-05-14T9:30'
    ])
      expect(calendarDateTime(bad), bad).toBeUndefined();
  });
});

describe('a date and time a source’s converter script reads', () => {
  it('offers helpers.dateTime for a field with a time, which keeps the clock time a record gives', async () => {
    const code = converterTemplate(events().collections.events.settings);
    expect(code).toContain('//   starts: helpers.dateTime(item.starts), // Starts (date and time)');
    expect(code).toContain('//   ends: helpers.date(item.ends), // Ends (date)');
    const out = await runConverter(
      "export function convert(items, helpers) { return items.map((i) => ({ externalId: '1', title: 'Fair', values: { starts: helpers.dateTime(i.at), ends: helpers.date(i.at), day: helpers.dateTime(i.day) } })); }",
      { richText: () => [] },
      async () => [{ at: '2027-05-14T19:30:00Z', day: '2027-05-15' }]
    );
    expect((out.records as Array<{ values: unknown }>)[0].values).toEqual({
      starts: '2027-05-14T19:30',
      ends: '2027-05-14',
      day: '2027-05-15'
    });
    // Given a time zone, a moment sent in UTC is the clock time there; a malformed time is no date at all.
    const zoned = await runConverter(
      "export function convert(items, helpers) { return items.map((i, n) => ({ externalId: String(n), title: 'Fair', values: { a: helpers.dateTime(i.v, 'Africa/Johannesburg'), b: helpers.dateTime(i.v), c: helpers.dateTime(i.bad) ?? 'none', d: helpers.dateTime(i.local, 'Africa/Johannesburg') } })); }",
      { richText: () => [] },
      async () => [{ v: '2027-05-14T22:30:45+0000', bad: '2027-05-14T9:30', local: '2027-05-14T19:30' }]
    );
    const impossible = await runConverter(
      "export function convert(items, helpers) { return items.map(() => ({ externalId: '1', title: 'Fair', values: { a: helpers.dateTime('2027-02-30T19:30:00Z', 'Africa/Johannesburg'), b: helpers.dateTime('2027-02-30T19:30'), c: helpers.dateTime('2027-02-30') } })); }",
      { richText: () => [] },
      async () => [{}]
    );
    // A day the calendar lacks is kept as written, for the collection's check to refuse, never rolled into March or dropped.
    expect((impossible.records as Array<{ values: unknown }>)[0].values).toEqual({
      a: '2027-02-30T19:30',
      b: '2027-02-30T19:30',
      c: '2027-02-30'
    });
    expect((zoned.records as Array<{ values: unknown }>)[0].values).toEqual({
      a: '2027-05-15T00:30',
      b: '2027-05-14T22:30',
      c: 'none',
      d: '2027-05-14T19:30'
    });
  });
});

describe('a date and time written by a writer or the assistant', () => {
  it('offers a writer’s brief the time, checks a value by it, and notices the setting changing', () => {
    const s = events();
    const brief = entryBriefOf(s, { assignmentId: 'as_1', title: 'Add the fair', instructions: '', collectionId: 'events' });
    const starts = brief.fields.find((f) => f.name === 'starts')!;
    const ends = brief.fields.find((f) => f.name === 'ends')!;
    expect(starts).toMatchObject({ kind: 'date', time: true });
    expect(ends).not.toHaveProperty('time');
    expect(fieldValueSchema(starts).safeParse('2027-05-14T19:30').success).toBe(true);
    expect(fieldValueSchema(starts).safeParse('2027-05-14').success).toBe(true);
    expect(fieldValueSchema(starts).safeParse('2027-05-14T25:00').success).toBe(false);
    expect(fieldValueSchema(ends).safeParse('2027-05-14T19:30').success).toBe(false);
  });

  it('lets the assistant schedule an entry, read its time back, and clear it (#5504)', async () => {
    const { h, now } = toolHost(createStarterState('business', 'Riverside Studio', false));
    const made = await executeTool(
      'define_collection',
      JSON.stringify({
        action: 'create',
        collectionId: 'classes',
        name: 'Classes',
        kind: 'structured',
        pages: { detail: true, archive: true },
        fields: [{ name: 'room', type: 'string' }]
      }),
      h,
      'call_1'
    );
    expect(made.ok, JSON.stringify(made.content)).toBe(true);
    const wrote = await executeTool(
      'upsert_collection_entry',
      JSON.stringify({ collectionId: 'classes', title: 'Life drawing', draft: false, publishAt: '2999-05-14T18:45:00+10:00' }),
      h,
      'call_2'
    );
    expect(wrote.ok, JSON.stringify(wrote.content)).toBe(true);
    const [entry] = Object.values(now().collections.classes.entries);
    expect(entry).toMatchObject({ draft: false, publishAt: '2999-05-14T08:45:00.000Z' });
    const read = await executeTool('read_collection_entry', JSON.stringify({ collectionId: 'classes', entryId: entry.id }), h, 'call_3');
    expect(read.content).toMatchObject({ draft: false, publishAt: '2999-05-14T08:45:00.000Z', scheduled: true });
    const listed = await executeTool('list_collection_entries', JSON.stringify({ collectionId: 'classes' }), h, 'call_4');
    expect(JSON.stringify(listed.content)).toContain('"scheduled":true');
    // A time without its offset names no one moment.
    const bad = await executeTool(
      'upsert_collection_entry',
      JSON.stringify({ collectionId: 'classes', entryId: entry.id, publishAt: '2999-05-14T18:45' }),
      h,
      'call_5'
    );
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad.content)).toMatch(/offset from UTC/);
    // "" clears it: on the website at once.
    const cleared = await executeTool(
      'upsert_collection_entry',
      JSON.stringify({ collectionId: 'classes', entryId: entry.id, publishAt: '' }),
      h,
      'call_6'
    );
    expect(cleared.ok, JSON.stringify(cleared.content)).toBe(true);
    expect(now().collections.classes.entries[entry.id].publishAt).toBeUndefined();
  });

  it('lets the assistant make a date field with a time, and fill it, but leaves turning it off to the author', async () => {
    const { h, now } = toolHost(createStarterState('business', 'Riverside Studio', false));
    const made = await executeTool(
      'define_collection',
      JSON.stringify({
        action: 'create',
        collectionId: 'classes',
        name: 'Classes',
        kind: 'structured',
        pages: { detail: true, archive: true },
        fields: [
          { name: 'starts', type: 'date', time: true },
          { name: 'title2', type: 'string', time: true }
        ]
      }),
      h,
      'call_1'
    );
    expect(made.ok).toBe(false);
    expect(JSON.stringify(made.content)).toMatch(/only a date field has a time of day/);
    const ok = await executeTool(
      'define_collection',
      JSON.stringify({
        action: 'create',
        collectionId: 'classes',
        name: 'Classes',
        kind: 'structured',
        pages: { detail: true, archive: true },
        fields: [{ name: 'starts', type: 'date', time: true }]
      }),
      h,
      'call_2'
    );
    expect(ok.ok, JSON.stringify(ok.content)).toBe(true);
    expect(now().collections.classes.settings.fields.starts).toMatchObject({ type: 'date', time: true });
    const wrote = await executeTool(
      'upsert_collection_entry',
      JSON.stringify({ collectionId: 'classes', title: 'Life drawing', values: [{ field: 'starts', value: '2027-05-14T18:45' }] }),
      h,
      'call_3'
    );
    expect(wrote.ok, JSON.stringify(wrote.content)).toBe(true);
    expect(Object.values(now().collections.classes.entries)[0].values.starts).toBe('2027-05-14T18:45');
    const off = await executeTool(
      'define_collection',
      JSON.stringify({ action: 'update', collectionId: 'classes', fields: [{ name: 'starts', type: 'date', time: false }] }),
      h,
      'call_4'
    );
    expect(off.ok).toBe(false);
    expect(JSON.stringify(off.content)).toMatch(/the author changes it in the collection's settings/);
    expect(now().collections.classes.settings.fields.starts).toMatchObject({ time: true });
  });
});

describe('a list filtering by a date field that includes a time', () => {
  it('takes a day, a day and time, or today, and refuses any other value or a time the field cannot hold', () => {
    const s = events();
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const problem = (field: string, op: string, value: unknown) =>
      queryProblem(s, owner, { collectionId: 'events', where: [{ field, op, value }] });
    expect(problem('field.starts', 'gte', 'today')).toBeNull();
    expect(problem('field.starts', 'gte', '2027-05-14')).toBeNull();
    expect(problem('field.starts', 'lt', '2027-05-14T19:30')).toBeNull();
    expect(problem('field.starts', 'in', ['2027-05-14', '2027-05-15T09:00'])).toBeNull();
    expect(problem('field.starts', 'lt', '2027-05-14T9:00')).toBe(
      'filters Starts by "2027-05-14T9:00", which is not a date written YYYY-MM-DD or a date and time written YYYY-MM-DDTHH:MM.'
    );
    expect(problem('field.starts', 'in', ['2027-05-14', 'today'])).toMatch(/filters Starts by "today"/);
    // A field without a time takes a day alone.
    expect(problem('field.ends', 'eq', '2027-05-14T19:30')).toBe(
      'filters Ends by "2027-05-14T19:30", which is not a date written YYYY-MM-DD.'
    );
    expect(problem('field.ends', 'exists', true)).toBeNull();
  });

  it('tells the assistant which date fields take a time', () => {
    const c = collectionsSummary(events()).find((x) => x.id === 'events')!;
    expect(JSON.stringify(c)).toContain('"name":"starts","type":"date","label":"Starts","time":true');
    expect(JSON.stringify(c)).toMatch(/"name":"ends","type":"date","label":"Ends"(?!,"time")/);
  });
});

/** A host over a project in memory that applies what a tool asks, within the collection grant it was given. */
function toolHost(start: ProjectState) {
  let state = start;
  let revision = 1;
  const h: ToolHost = {
    state: () => state,
    revision: () => revision,
    diagnostics: () => [],
    apply: async (ops, expected, _label, _key, grants?: AuthorityGrants) => {
      if (expected !== revision) return { ok: false, revision, error: { code: 'STALE_REVISION', message: 'stale', recoverable: true } };
      const grant = grants?.collectionWrite;
      const refused = grant ? collectionGrantRefusal(ops, grant, state.collections) : 'no grant';
      if (refused) return { ok: false, revision, error: { code: 'SCOPE_MISMATCH', message: refused, recoverable: true } };
      try {
        state = applyOperations(state, ops).state;
        revision++;
        return { ok: true, revision, results: [] };
      } catch (e) {
        return { ok: false, revision, error: { code: 'VALIDATION_FAILED', message: (e as Error).message, recoverable: true } };
      }
    },
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => '',
    layoutLimit: () => null
  };
  return { h, now: () => state };
}
