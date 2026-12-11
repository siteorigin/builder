/**
 * Calendar days as documents store them (YYYY-MM-DD): a post's publication date, a page's or entry's revision date, a
 * date field's value. A calendar day is not an instant, so nothing here moves a stored day with the computer's time zone.
 */

/** Whether `s` is a real calendar date written as YYYY-MM-DD. */
export function isCalendarDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  // Set field by field: Date.UTC would read years below 100 as 1900 + year.
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  return y > 0 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/**
 * Whether `s` is a calendar day with a time of day, written YYYY-MM-DDTHH:MM (24-hour): what a date field that
 * includes a time holds (#4228). The time is the wall-clock time where the thing happens, with no time zone, as an
 * event's start is written in its structured data; it never moves with the computer's or a visitor's time zone.
 */
export function isCalendarDateTime(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) || !isCalendarDate(s.slice(0, 10))) return false;
  const [h, m] = s.slice(11).split(':').map(Number);
  return h <= 23 && m <= 59;
}

/**
 * Whether `s` is a value a collection's date field holds (other than '' for none): a calendar day, or, for a field
 * that includes a time, a calendar day with or without a time of day (a time not known yet leaves the day alone).
 */
export function isDateFieldValue(s: unknown, time: boolean | undefined): s is string {
  return isCalendarDate(s) || (time === true && isCalendarDateTime(s));
}

/** The calendar day a date field's value falls on (its first ten characters), or the value itself when it is no date. */
export function calendarDayOf(s: string): string {
  return isCalendarDateTime(s) ? s.slice(0, 10) : s;
}

/**
 * The moment an ISO 8601 time names, in milliseconds, or undefined when it names none: a real calendar day and time of
 * day (YYYY-MM-DDTHH:MM, with seconds and their fractions if given) and its offset from UTC (`Z` or ±HH:MM), as a
 * scheduled entry stores when it goes on the website (#5504). A time without an offset names no one moment, so it is
 * none; `Date.parse` alone would read it in this computer's time zone, and move an impossible day on to a real one.
 */
export function instantMs(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-](\d{2}):(\d{2}))$/.exec(s);
  if (!m || !isCalendarDate(m[1])) return undefined;
  if (Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4] ?? 0) > 59) return undefined;
  if (m[5] !== 'Z' && (Number(m[6]) > 23 || Number(m[7]) > 59)) return undefined;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : undefined;
}

/** A moment as an entry stores it: ISO 8601 in UTC (`2027-03-01T09:00:00.000Z`). */
export function instantText(ms: number): string {
  return new Date(ms).toISOString();
}

/** Today's date on this computer, as YYYY-MM-DD: what a new post is dated unless another date is given. */
export function todayDate(now = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(now.getFullYear(), 4)}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** A formatter for `language` with `opts` in UTC, kept per language and form; a tag the platform can't read is English. */
function formatter(key: string, language: string | undefined, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const tag = language?.trim() || 'en';
  let f = formatters.get(`${key}|${tag}`);
  if (!f) {
    const o = { ...opts, timeZone: 'UTC' };
    try {
      // A well-formed tag the platform has no data for falls back to English rather than to this computer's locale.
      f = new Intl.DateTimeFormat([tag, 'en'], o);
    } catch {
      f = new Intl.DateTimeFormat('en', o);
    }
    formatters.set(`${key}|${tag}`, f);
  }
  return f;
}

/** A calendar day (and time of day) as a moment in UTC, so formatting it in UTC writes exactly what is stored. */
function utcMoment(value: string): Date {
  const [y, m, d] = value.slice(0, 10).split('-').map(Number);
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  if (value.length > 10) t.setUTCHours(Number(value.slice(11, 13)), Number(value.slice(14, 16)));
  return t;
}

/**
 * A calendar date as readers of a language write it ("14 November 2026", "November 14, 2026"). The date is a
 * calendar day, not an instant, so it is formatted in UTC and never moves a day with the computer's time zone.
 * A language tag the platform does not know falls back to English.
 */
export function formatCalendarDate(date: string, language: string | undefined): string {
  if (!isCalendarDate(date)) return date;
  return formatter('day', language, { day: 'numeric', month: 'long', year: 'numeric' }).format(utcMoment(date));
}

/**
 * A date field's value as readers of a language write it: a day as formatCalendarDate writes it, and a day with a
 * time with the time as the language writes one ("14 May 2027 at 19:30", "May 14, 2027 at 7:30 PM"). The time is the
 * one stored, formatted in UTC so it never moves with the computer's time zone. Anything else is shown as written.
 */
export function formatDateFieldValue(value: string, language: string | undefined): string {
  if (!isCalendarDateTime(value)) return formatCalendarDate(value, language);
  return formatter('time', language, { dateStyle: 'long', timeStyle: 'short' }).format(utcMoment(value));
}
