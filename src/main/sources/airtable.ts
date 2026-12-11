/**
 * An Airtable table as a source (#5365): its records read through Airtable's Web API, page after page by the `offset`
 * each reply gives, signed in with a personal access token, and each record's fields put under `fields` by their names.
 * Airtable leaves out a field that is empty and a checkbox that is not ticked, so a field a record leaves out is read
 * as nothing, and a true-or-false field mapped to one as false (omitsFalse). An attachment's
 * address is signed for a couple of hours and changes on every read: a picture is known by its attachment's ID, and the
 * sync that reads it fetches it at once.
 */
import type { SourceConfig } from '@shared/types';
import { columnPath } from '@shared/csv-source';
import { AdapterError, type AdapterEnv, type SourceAdapter } from './registry';
import { MAX_RECORDS } from './protocol';
import { AIRTABLE_ATTACHMENTS } from './mapping';
import { pause } from './notion';

const AIRTABLE = 'https://api.airtable.com';
/** The most records one reply brings, which is the most Airtable sends. */
const PAGE_SIZE = 100;
/**
 * Airtable answers five requests a second for each base before it asks a reader to wait thirty seconds (429), which
 * would end the read: each request after the first starts at least this long after the one before it, four a second,
 * so a read started as another ends (a Test, then the one Save makes) stays within it.
 */
const PACE_MS = 250;

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The name a field is read by in a path, as a sheet's column is (#4556): its own, with a dot, square bracket, percent
 * sign or control character written as an address writes it, and a name of only digits with its first digit written so
 * too. So "Release date" is `fields.Release date` and "Price.USD" is `fields.Price%2EUSD`.
 */
export function airtableFieldKey(name: string): string {
  return /^\d+$/.test(name) ? `%3${name}` : columnPath(name);
}

const base = (env: AdapterEnv) => (env.endpoints?.airtable ?? AIRTABLE).replace(/\/+$/, '');

/** The header every request carries: the personal access token it signs in with. */
function airtableHeaders(config: SourceConfig, secrets: Readonly<Record<string, string>>): Record<string, string> {
  const name = config.credentials?.token?.$secret;
  if (name === undefined) throw new AdapterError('auth', 'it needs an Airtable personal access token to sign in with');
  if (!Object.hasOwn(secrets, name)) throw new AdapterError('auth', `no secret called ${name} is saved on this computer`);
  if (!secrets[name]) throw new AdapterError('auth', `the secret called ${name} is empty`);
  return { authorization: `Bearer ${secrets[name]}` };
}

/** A record's ID as Airtable gives it. */
const RECORD_ID = /^rec[A-Za-z0-9]{14}$/;

/** The type of Airtable's own error in a reply (`{ error: { type } }` or `{ error: "NOT_FOUND" }`), or ''. Never its message. */
function errorType(body: unknown): string {
  if (!isPlain(body)) return '';
  const e = body.error;
  const type = typeof e === 'string' ? e : isPlain(e) && typeof e.type === 'string' ? e.type : '';
  return /^[A-Z_]{1,80}$/.test(type) ? type : '';
}

/**
 * Why a request Airtable refused failed, in the author's words, by its status (a 400 is read for Airtable's own type of
 * error; the transport says the rest): for the read's first page, and for a later one, which found the table already.
 */
function refused(status: number, body: unknown, later: boolean): AdapterError {
  const type = errorType(body);
  if (status === 401) return new AdapterError('auth', 'Airtable did not accept the personal access token: check the secret it is saved as');
  if (status === 403 && later)
    return new AdapterError(
      'auth',
      'Airtable stopped letting the token read the table part way through the read: check the token’s access to the base'
    );
  if (status === 403 || status === 404)
    return later
      ? new AdapterError('failed', 'Airtable stopped finding the table part way through the read: check it is still there, then sync again')
      : new AdapterError(
          status === 403 ? 'auth' : 'failed',
          'Airtable has no table by that ID or name in that base that the token can read: check both, and give the token the data.records:read scope and access to the base'
        );
  // Past the first page, an offset that ran out (LIST_RECORDS_ITERATOR_NOT_AVAILABLE, sent as 422) means asking again.
  if (type === 'LIST_RECORDS_ITERATOR_NOT_AVAILABLE' || (later && status === 422))
    return new AdapterError('failed', 'Airtable stopped giving the table’s records part way through the read. Sync again');
  return new AdapterError(later ? 'failed' : 'invalid', `Airtable could not read the request${type ? ` (${type})` : ''}`);
}

/**
 * A record as a mapping reads it: its ID, when it was made, and its fields under `fields` by name, as Airtable gives
 * them: a field it leaves out (empty, or a checkbox not ticked) is read as nothing.
 */
export function airtableView(r: Record<string, unknown>): Record<string, unknown> {
  // Own keys whatever they are named: a "__proto__" field stays one of the record's.
  const fields = Object.fromEntries(
    Object.entries(r.fields as Record<string, unknown>).map(([name, v]) => {
      // An attachment field's list, marked so a mapping reads it as one picture (mapping.ts): every item an attachment.
      if (Array.isArray(v) && v.length && v.every(isAttachment)) AIRTABLE_ATTACHMENTS.add(v);
      return [airtableFieldKey(name), v];
    })
  );
  return { id: r.id, createdTime: r.createdTime, fields };
}

/** An attachment as Airtable gives one: its ID, and the address it is fetched from. */
const isAttachment = (x: unknown): boolean =>
  isPlain(x) && typeof x.id === 'string' && /^att[A-Za-z0-9]{14}$/.test(x.id) && typeof x.url === 'string';

/** When a record was made, as Airtable writes it: an ISO date and time. */
const CREATED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
/** Whether a timestamp names a real moment: 31 February is none, though a date read would roll it into March. */
const realDay = (t: string) => {
  const d = new Date(t);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 19) === t.slice(0, 19);
};

/** What a record is ordered by: when it was made, then its ID, so records made together keep one order from sync to sync. */
const byCreation = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  String(a.createdTime ?? '').localeCompare(String(b.createdTime ?? '')) || String(a.id).localeCompare(String(b.id));

export const airtable: SourceAdapter = {
  origin: (_config, env) => {
    try {
      return new URL(base(env)).origin;
    } catch {
      throw new AdapterError('invalid', 'its address cannot be read');
    }
  },
  headers: (config, secrets) => airtableHeaders(config, secrets),
  omitsFalse: true,
  async items({ config, secrets, transport, env, signal }) {
    const baseId = config.baseId ?? '';
    const table = config.table ?? '';
    if (!baseId || !table) throw new AdapterError('invalid', 'it needs the base and the table its records are read from');
    const headers = airtableHeaders(config, secrets);
    const records: Record<string, unknown>[] = [];
    const ids = new Set<string>();
    const offsets = new Set<string>();
    let last = 0;
    for (let offset: string | null = null; ;) {
      const later = offset !== null;
      if (later) await pause(Math.max(0, PACE_MS - (Date.now() - last)), signal);
      last = Date.now();
      const u = new URL(`${base(env)}/v0/${encodeURIComponent(baseId)}/${encodeURIComponent(table)}`);
      u.searchParams.set('pageSize', String(PAGE_SIZE));
      if (offset !== null) u.searchParams.set('offset', offset);
      let body: unknown;
      try {
        const r = await transport.json(u.href, { headers, errorBody: true });
        if (r.status) throw refused(r.status, r.body, later);
        body = r.body;
      } catch (e) {
        const status = e instanceof AdapterError ? (e as { status?: unknown }).status : undefined;
        if (typeof status === 'number' && status !== 400) throw refused(status, undefined, later);
        throw e;
      }
      if (!isPlain(body) || !Array.isArray(body.records))
        throw new AdapterError('invalid', 'Airtable’s reply has no list of records', later ? undefined : body);
      for (const x of body.records) {
        if (
          !isPlain(x) ||
          typeof x.id !== 'string' ||
          !RECORD_ID.test(x.id) ||
          !isPlain(x.fields) ||
          typeof x.createdTime !== 'string' ||
          !CREATED.test(x.createdTime) ||
          !realDay(x.createdTime)
        )
          throw new AdapterError('invalid', 'Airtable sent a record that cannot be read');
        // A record read twice means records came or went between pages.
        if (ids.has(x.id)) throw new AdapterError('failed', 'Airtable’s records changed while they were read. Sync again');
        ids.add(x.id);
        records.push(x);
      }
      if (records.length > MAX_RECORDS) throw new AdapterError('too-large', `it has more than ${MAX_RECORDS} records`);
      // Only a reply that gives no offset at all is the last page.
      const next = body.offset;
      if (next === undefined) break;
      if (typeof next !== 'string' || !next) throw new AdapterError('invalid', 'Airtable gave no place to read the next page from');
      if (offsets.has(next)) throw new AdapterError('invalid', 'its pages go round in a circle');
      offsets.add(next);
      offset = next;
    }
    // A record with no field at all is a row nobody has filled in (the grid's own new row), none of the table's content.
    return records
      .filter((r) => Object.keys(r.fields as object).length)
      .map(airtableView)
      .sort(byCreation);
  }
};
