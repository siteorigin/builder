/**
 * Calendar days as documents store them (shared/dates.ts): a post's publication date, a revision date, a date field.
 * A stored day never moves with this computer's time zone, and a new post is dated by its local day.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, ListProp } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { headerMenu } from '@engine/tree';
import { generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { UTIL_JS } from '@generator/runtime-files';
import {
  calendarDayOf,
  formatCalendarDate,
  formatDateFieldValue,
  isCalendarDate,
  isCalendarDateTime,
  isDateFieldValue,
  todayDate
} from '@shared/dates';
import { addEntryList } from './fixtures/entry-list-design';

describe('calendar dates', () => {
  it('reads only a real calendar day written YYYY-MM-DD', () => {
    expect(['2026-11-14', '2024-02-29', '2000-02-29', '0004-02-29', '0099-03-02'].map(isCalendarDate)).toEqual([
      true,
      true,
      true,
      true,
      true
    ]);
    expect(
      ['2026-02-30', '2026-04-31', '1900-02-29', '2026-13-01', '2026-1-01', '14 November', '', null, 20261114, '0000-01-01'].map(
        isCalendarDate
      )
    ).toEqual([false, false, false, false, false, false, false, false, false, false]);
  });

  it('never moves a stored day with this computer’s time zone, and dates a new post by its local day', () => {
    const tz = process.env.TZ;
    try {
      for (const zone of ['America/Los_Angeles', 'Pacific/Kiritimati']) {
        process.env.TZ = zone;
        expect(formatCalendarDate('2026-11-14', 'en-GB')).toBe('14 November 2026');
        expect(todayDate(new Date(2026, 10, 14, 23, 59))).toBe('2026-11-14');
        expect(todayDate(new Date(2026, 10, 14, 0, 1))).toBe('2026-11-14');
        expect(todayDate(zone === 'America/Los_Angeles' ? new Date(2026, 11, 31, 23, 30) : new Date(2027, 0, 1, 0, 30))).toBe(
          zone === 'America/Los_Angeles' ? '2026-12-31' : '2027-01-01'
        );
      }
    } finally {
      process.env.TZ = tz;
    }
    expect(formatCalendarDate('0099-03-02', 'en-GB')).toBe('2 March 99');
    expect(todayDate(new Date(new Date(2026, 0, 2).setFullYear(999)))).toBe('0999-01-02');
    expect(todayDate(new Date(2027, 0, 2, 0, 1))).toBe('2027-01-02');
  });

  it('writes the date as the language does, on the calendar day stored', () => {
    expect(formatCalendarDate('2026-11-14', 'en-GB')).toBe('14 November 2026');
    expect(formatCalendarDate('2026-11-14', 'en')).toBe('November 14, 2026');
    expect(formatCalendarDate('2026-11-14', 'de')).toBe('14. November 2026');
    // A tag that cannot be read, or one with no locale data, falls back to English rather than this computer's language.
    expect(formatCalendarDate('2026-11-14', 'not a tag!')).toBe('November 14, 2026');
    expect(formatCalendarDate('2026-11-14', 'zz-ZZ')).toBe('November 14, 2026');
    expect(formatCalendarDate('2026-01-01', undefined)).toBe('January 1, 2026');
    // Anything that is no calendar day is shown as written.
    expect(formatCalendarDate('soon', 'en')).toBe('soon');
  });
});

describe('dates with a time of day (#4228)', () => {
  it('reads only a real day and a 24-hour time to the minute, written YYYY-MM-DDTHH:MM', () => {
    expect(['2027-05-14T19:30', '2024-02-29T00:00', '2027-05-14T23:59'].map(isCalendarDateTime)).toEqual([true, true, true]);
    expect(
      [
        '2027-05-14',
        '2027-05-14T24:00',
        '2027-05-14T10:60',
        '2027-05-14T9:30',
        '2027-05-14 19:30',
        '2027-05-14T19:30:00',
        '2027-05-14T19:30Z',
        '2026-02-29T10:00',
        null
      ].map(isCalendarDateTime)
    ).toEqual([false, false, false, false, false, false, false, false, false]);
    // A field with a time holds a day alone too; one without holds only a day.
    expect([isDateFieldValue('2027-05-14', true), isDateFieldValue('2027-05-14T19:30', true), isDateFieldValue('', true)]).toEqual([
      true,
      true,
      false
    ]);
    expect([isDateFieldValue('2027-05-14', undefined), isDateFieldValue('2027-05-14T19:30', false)]).toEqual([true, false]);
    expect([
      calendarDayOf('2027-05-14T19:30'),
      calendarDayOf('2027-05-14'),
      calendarDayOf('soon'),
      calendarDayOf('2027-05-14T24:00')
    ]).toEqual(['2027-05-14', '2027-05-14', 'soon', '2027-05-14T24:00']);
  });

  it('writes the date and time as the language does, at the time stored whatever the computer’s time zone', () => {
    const tz = process.env.TZ;
    try {
      for (const zone of ['America/Los_Angeles', 'Pacific/Kiritimati', 'Europe/London']) {
        process.env.TZ = zone;
        expect(formatDateFieldValue('2027-05-14T19:30', 'en-GB')).toBe('14 May 2027 at 19:30');
        // A wall-clock time the computer's zone skips (London's clocks go forward at 01:00 on 28 March) is still written.
        expect(formatDateFieldValue('2027-03-28T01:30', 'en-GB')).toBe('28 March 2027 at 01:30');
      }
    } finally {
      process.env.TZ = tz;
    }
    expect(formatDateFieldValue('2027-05-14T19:30', 'en')).toBe('May 14, 2027 at 7:30 PM');
    expect(formatDateFieldValue('2027-05-14T09:05', 'en')).toBe('May 14, 2027 at 9:05 AM');
    expect(formatDateFieldValue('2027-12-31T23:59', 'en-GB')).toBe('31 December 2027 at 23:59');
    expect(formatDateFieldValue('2027-05-14T19:30', 'de')).toBe('14. Mai 2027 um 19:30');
    expect(formatDateFieldValue('2027-05-14T19:30', 'zz-ZZ')).toBe('May 14, 2027 at 7:30 PM');
    // A day alone is written as a date is; anything else as written.
    expect(formatDateFieldValue('2027-05-14', 'en-GB')).toBe(formatCalendarDate('2027-05-14', 'en-GB'));
    expect(formatDateFieldValue('soon', 'en')).toBe('soon');
  });
});

describe('dates in the exported site', () => {
  it('states a date only when it is one: a bound value that is not a calendar day leaves the words plain', () => {
    const body = /export function isDate\(value\) \{([\s\S]*?)\n\}/.exec(UTIL_JS)![1];
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const isDate = new Function('value', body) as (v: unknown) => boolean;
    expect(['2026-11-14', '2024-02-29', '0004-02-29'].map(isDate)).toEqual([true, true, true]);
    expect(['2026-02-30', '1900-02-29', '2026-13-01', '14 November', '', null, '0000-01-01'].map(isDate)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false
    ]);
    // A date with a time of day is one too (#4228), when the clock has it.
    expect(['2027-05-14T19:30', '2027-05-14T00:00'].map(isDate)).toEqual([true, true]);
    expect(['2027-05-14T24:00', '2027-05-14T10:60', '2027-05-14T19:30:00', '2027-02-30T10:00', '2027-05-14 19:30'].map(isDate)).toEqual([
      false,
      false,
      false,
      false,
      false
    ]);
    const s = createStarterState('blank', 'Studio', false);
    const list = addEntryList(s);
    const component = generateProject(s).get(defFile(s.components[list]))!;
    expect(component).toContain('{#if isDate(item.date)}<time datetime={item.date}>{item.dateLabel}</time>{:else}{item.dateLabel}{/if}');
  });

  it('keeps a bound date as the text’s own date when it is unbound, and never offers a computed list as a menu', () => {
    const s = createStarterState('business', 'Riverside Market', false);
    const def: ComponentDefinition = {
      schemaVersion: 1,
      id: 'project.dated',
      componentId: 'project.dated',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Dated note',
      description: '',
      category: 'custom',
      tags: [],
      properties: {
        when: { type: 'string', label: 'When', default: '2026-11-14' },
        label: { type: 'string', label: 'Label', default: '14 November' }
      },
      parts: { root: { nodeId: 'root', label: 'Root' } },
      tree: {
        rootIds: ['root'],
        nodes: { root: { id: 'root', kind: 'text', tag: 'p', text: { $prop: 'label' }, datetime: { $prop: 'when' } } }
      }
    };
    s.components[def.id] = def;
    const r = applyOperations(s, [
      { type: 'node.setBinding', owner: { kind: 'component', id: def.id }, nodeId: 'root', field: 'datetime', binding: null }
    ]).state;
    expect((r.components[def.id].tree!.nodes.root as { datetime?: unknown }).datetime).toBe('2026-11-14');
    // A shared header whose links fill themselves is no menu to add a page to.
    const headerNode = Object.values(s.site.shell.header.nodes).find((n) => n.kind === 'instance') as InstanceNode;
    expect(headerMenu(s)).not.toBeNull();
    s.components[headerNode.definitionId] = structuredClone(s.components[headerNode.definitionId]);
    (s.components[headerNode.definitionId].properties.links as ListProp).feed = 'entries';
    expect(headerMenu(s)).toBeNull();
  });
});
