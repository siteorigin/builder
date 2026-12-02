/**
 * Publishing a future-dated post (#1115): nothing holds it back until its day, so Publish asks first, naming the date,
 * and offers keeping it as a draft. A post dated today or earlier publishes without a question.
 */
import { describe, expect, it } from 'vitest';
import { todayDate } from '@shared/dates';
import { futureDateWarning, futureDraftNote, futurePublishChoice, futurePublishQuestion, websiteUpdate } from '../../src/renderer/src/lib/posts';

const today = '2026-11-27';
const ask = (date: unknown) => futurePublishQuestion(date, 'post', 'en-GB', today);

describe('publishing a future-dated post', () => {
  it('asks nothing for a post dated yesterday', () => {
    expect(ask('2026-11-26')).toBeNull();
  });

  it('asks nothing for a post dated today', () => {
    expect(ask(today)).toBeNull();
  });

  it('asks before publishing a post dated tomorrow, naming the date and both choices', () => {
    const q = ask('2026-11-28');
    expect(q).not.toBeNull();
    expect(q!.title).toBe('Publish this post dated 28 November 2026?');
    expect(q!.subject).toBe('28 November 2026');
    expect(q!.body).toContain('published now, it is included in the next export');
    expect(q!.details.map((d) => d.text)).toEqual(['It is included in the next export, dated 28 November 2026.', 'Kept as a draft, it stays off the website until you publish it.']);
    expect(q!.confirmLabel).toBe('Publish now');
    expect(q!.cancelLabel).toBe('Keep as draft');
  });

  it('asks for a date years ahead, across a year and a month boundary', () => {
    expect(ask('2099-01-01')?.subject).toBe('1 January 2099');
    expect(futurePublishQuestion('2027-01-01', 'post', 'en-GB', '2026-12-31')?.subject).toBe('1 January 2027');
    expect(futurePublishQuestion('2026-12-01', 'post', 'en-GB', '2026-11-30')).not.toBeNull();
    expect(futurePublishQuestion('2026-11-30', 'post', 'en-GB', '2026-12-01')).toBeNull();
    // Tomorrow within the same month, and a day ahead in a later year.
    expect(futurePublishQuestion('2026-11-15', 'post', 'en-GB', '2026-11-14')).not.toBeNull();
    expect(futurePublishQuestion('2027-11-14', 'post', 'en-GB', '2026-11-15')).not.toBeNull();
  });

  it('names the collection’s own noun and writes the date in the site’s language', () => {
    const q = futurePublishQuestion('2026-11-28', 'event', 'en-US', today);
    expect(q!.title).toBe('Publish this event dated November 28, 2026?');
    expect(q!.body).toContain('This event');
  });

  it('asks nothing for a post without a valid date', () => {
    expect(ask(undefined)).toBeNull();
    expect(ask('')).toBeNull();
    expect(ask('2026-02-30')).toBeNull();
    expect(ask('2099-02-30')).toBeNull();
    expect(ask('2099-1-1')).toBeNull();
  });

  it('compares calendar days on this computer: today is the local day, not the UTC one', () => {
    // 23:30 local time on the 27th is still the 27th, whatever UTC says.
    const late = new Date(2026, 10, 27, 23, 30);
    expect(todayDate(late)).toBe('2026-11-27');
    expect(futurePublishQuestion('2026-11-27', 'post', 'en', todayDate(late))).toBeNull();
    expect(futurePublishQuestion('2026-11-28', 'post', 'en', todayDate(late))).not.toBeNull();
  });

  it('publishes on Publish now, keeps the draft on Keep as draft, and does nothing when the question is dismissed', () => {
    expect(futurePublishChoice(true)).toBe('publish');
    expect(futurePublishChoice(false)).toBe('keep-draft');
    expect(futurePublishChoice(null)).toBe('stay');
  });
});

describe('a published entry dated ahead (#1317)', () => {
  const warn = (publishedAt: string, draft?: boolean) => futureDateWarning({ publishedAt, draft: draft as boolean }, 'event', 'en-GB', today);

  it('says it is still in the next export, naming the date and the collection’s noun', () => {
    expect(warn('2026-11-28', false)).toBe('This event is published, so it is still in the next export, dated 28 November 2026.');
    // The collection's own noun and the site's own language, whatever they are.
    expect(futureDateWarning({ publishedAt: '2026-12-03', draft: false }, 'case study', 'en-US', today)).toBe('This case study is published, so it is still in the next export, dated December 3, 2026.');
  });

  it('says nothing for a date today or earlier, an invalid one, or a draft', () => {
    expect(warn(today, false)).toBeNull();
    expect(warn('2026-11-26', false)).toBeNull();
    expect(warn('2099-02-30', false)).toBeNull();
    expect(warn('2099-01-01', true)).toBeNull();
    // An entry that says nothing about being a draft is one.
    expect(warn('2099-01-01', undefined)).toBeNull();
  });
});

describe('a draft dated ahead (#2808)', () => {
  const note = (publishedAt: string, draft?: boolean) => futureDraftNote({ publishedAt, draft: draft as boolean }, 'event', today);

  it('says the date does not publish it and that it stays a draft until published, naming the collection’s noun', () => {
    expect(note('2026-11-28', true)).toBe('This event stays a draft until it is published. A future date doesn’t schedule publishing.');
    // An entry that says nothing about being a draft is one.
    expect(note('2035-01-15', undefined)).toBe('This event stays a draft until it is published. A future date doesn’t schedule publishing.');
    expect(futureDraftNote({ publishedAt: '2035-01-15', draft: true }, 'case study', today)).toBe('This case study stays a draft until it is published. A future date doesn’t schedule publishing.');
  });

  it('says nothing for a date today or earlier, an invalid one, or an entry already published', () => {
    expect(note(today, true)).toBeNull();
    expect(note('2026-11-26', true)).toBeNull();
    expect(note('2099-02-30', true)).toBeNull();
    expect(note('2099-01-01', false)).toBeNull();
  });

  it('never overlaps the published entry’s warning', () => {
    for (const draft of [true, false, undefined]) {
      const entry = { publishedAt: '2099-01-01', draft: draft as boolean };
      expect([futureDraftNote(entry, 'post', today), futureDateWarning(entry, 'post', 'en-GB', today)].filter(Boolean)).toHaveLength(1);
    }
  });
});

describe('what Content says a change reaches, with a host bound or not (#3068)', () => {
  it('says the next export without a host, and the bound site once it is updated with one', () => {
    expect(websiteUpdate(null)).toEqual({ from: 'from the next export', at: 'at the next export', inNext: 'in the next export', schedule: 'Static exports don’t schedule publishing.' });
    expect(websiteUpdate('')).toEqual(websiteUpdate(undefined));
    expect(websiteUpdate('bookshop.netlify.app')).toEqual({
      from: 'once bookshop.netlify.app is updated',
      at: 'once bookshop.netlify.app is updated',
      inNext: 'in the next update of bookshop.netlify.app',
      schedule: 'A future date doesn’t schedule publishing.'
    });
  });

  it('names the bound site in the future-date question and warning, and the next export without one', () => {
    const bound = futurePublishQuestion('2026-11-28', 'post', 'en-GB', today, 'bookshop.netlify.app')!;
    expect(bound.body).toContain('published now, it is included in the next update of bookshop.netlify.app.');
    expect(bound.details[0].text).toBe('It is included in the next update of bookshop.netlify.app, dated 28 November 2026.');
    expect(JSON.stringify(bound)).not.toContain('export');
    expect(futurePublishQuestion('2026-11-28', 'post', 'en-GB', today, null)).toEqual(ask('2026-11-28'));
    const entry = { publishedAt: '2099-01-01', draft: false };
    expect(futureDateWarning(entry, 'post', 'en-GB', today, 'bookshop.netlify.app')).toBe('This post is published, so it is still in the next update of bookshop.netlify.app, dated 1 January 2099.');
    expect(futureDateWarning(entry, 'post', 'en-GB', today)).toBe('This post is published, so it is still in the next export, dated 1 January 2099.');
  });
});
