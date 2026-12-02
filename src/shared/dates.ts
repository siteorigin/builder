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

/** Today's date on this computer, as YYYY-MM-DD: what a new post is dated unless another date is given. */
export function todayDate(now = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(now.getFullYear(), 4)}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * A calendar date as readers of a language write it ("14 November 2026", "November 14, 2026"). The date is a
 * calendar day, not an instant, so it is formatted in UTC and never moves a day with the computer's time zone.
 * A language tag the platform does not know falls back to English.
 */
export function formatCalendarDate(date: string, language: string | undefined): string {
  if (!isCalendarDate(date)) return date;
  const tag = language?.trim() || 'en';
  let f = formatters.get(tag);
  if (!f) {
    const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' };
    try {
      // A well-formed tag the platform has no data for falls back to English rather than to this computer's locale.
      f = new Intl.DateTimeFormat([tag, 'en'], opts);
    } catch {
      f = new Intl.DateTimeFormat('en', opts);
    }
    formatters.set(tag, f);
  }
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  return f.format(t);
}
