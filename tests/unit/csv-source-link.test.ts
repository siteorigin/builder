import { describe, expect, it } from 'vitest';
import { csvLink, isGoogleSheetUrl } from '@shared/csv-source';

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
const PUB = '2PACX-1vQabcdefghijklmnopqrstuvwxyz0123456789';
const url = (input: string) => {
  const r = csvLink(input);
  if (!r.ok) throw new Error(r.problem);
  return r.url;
};

describe('csvLink (#4556)', () => {
  it('turns the editor’s link into the CSV export, keeping the tab after the #', () => {
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=123456`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=123456`
    );
  });

  it('keeps a tab named in the query, as newer links write it, or among other things after the #', () => {
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/edit?gid=42#gid=42`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=42`
    );
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/edit?gid=42`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=42`
    );
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/edit#range=A1&gid=8`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=8`
    );
  });

  it('refuses a link that names two different tabs', () => {
    expect(csvLink(`https://docs.google.com/spreadsheets/d/${ID}/edit?gid=1#gid=2`)).toEqual({
      ok: false,
      problem: expect.stringContaining('two different tabs')
    });
  });

  it('reads the first tab when the link names none', () => {
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/edit?usp=sharing`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv`
    );
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}`)).toBe(`https://docs.google.com/spreadsheets/d/${ID}/export?format=csv`);
  });

  it('reads view, htmlview and an account’s own link as the same sheet', () => {
    for (const path of [`d/${ID}/view`, `d/${ID}/htmlview`, `u/0/d/${ID}/edit`, `u/2/d/${ID}/edit`])
      expect(url(`https://docs.google.com/spreadsheets/${path}#gid=7`)).toBe(
        `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=7`
      );
  });

  it('keeps an export already asked for, as CSV or TSV', () => {
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/export?format=tsv&gid=3`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=tsv&gid=3`
    );
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/export?format=csv#gid=3`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=3`
    );
    // An export of another format is read as CSV.
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/export?format=xlsx`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv`
    );
  });

  it('turns a published sheet’s page into its published CSV, one tab when it names one', () => {
    expect(url(`https://docs.google.com/spreadsheets/d/e/${PUB}/pubhtml`)).toBe(
      `https://docs.google.com/spreadsheets/d/e/${PUB}/pub?output=csv`
    );
    expect(url(`https://docs.google.com/spreadsheets/d/e/${PUB}/pubhtml?gid=9&single=true`)).toBe(
      `https://docs.google.com/spreadsheets/d/e/${PUB}/pub?gid=9&single=true&output=csv`
    );
    expect(url(`https://docs.google.com/spreadsheets/d/e/${PUB}/pub?output=tsv`)).toBe(
      `https://docs.google.com/spreadsheets/d/e/${PUB}/pub?output=tsv`
    );
    // An older sheet's published page, under its own ID.
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/pubhtml?gid=2`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/pub?gid=2&single=true&output=csv`
    );
  });

  it('reads a chart query as written, without its # part, with a tab named there put in its query', () => {
    expect(csvLink(`https://docs.google.com/spreadsheets/d/${ID}/gviz/tq?tqx=out:csv&sheet=Menu#x`)).toEqual({
      ok: true,
      url: `https://docs.google.com/spreadsheets/d/${ID}/gviz/tq?tqx=out:csv&sheet=Menu`,
      google: true
    });
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/gviz/tq?tqx=out:csv#gid=7`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/gviz/tq?tqx=out:csv&gid=7`
    );
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/gviz/tq?tqx=out:csv&gid=#gid=7`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/gviz/tq?tqx=out:csv&gid=7`
    );
  });

  it('reads any other https address as given, without its # part', () => {
    const r = csvLink(' https://data.example.org/stores.csv?year=2026#top ');
    expect(r).toEqual({ ok: true, url: 'https://data.example.org/stores.csv?year=2026', google: false });
    // No extension is needed, nor the usual port.
    expect(url('https://data.example.org:8443/export?table=stores')).toBe('https://data.example.org:8443/export?table=stores');
  });

  it('refuses what is no https link, or a Google link that is to no sheet, saying why', () => {
    for (const [bad, why] of [
      ['', 'Paste the link'],
      ['not a link', 'can’t be read'],
      ['http://data.example.org/stores.csv', 'https://'],
      ['ftp://data.example.org/stores.csv', 'isn’t a web address'],
      ['https://user:pass@data.example.org/stores.csv', 'user name or password'],
      ['https://localhost/stores.csv', 'private network'],
      ['https://nas.local/stores.csv', 'private network'],
      ['https://intranet/stores.csv', 'private network'],
      ['https://10.1.2.3/stores.csv', 'private network'],
      ['https://172.20.0.1/stores.csv', 'private network'],
      ['https://[fd00::1]/stores.csv', 'private network'],
      ['https://docs.google.com/spreadsheets/u/0/', 'isn’t to a Google Sheet'],
      ['https://docs.google.com/spreadsheets/d/short/edit', 'isn’t to a Google Sheet'],
      ['https://docs.google.com/spreadsheets/d/e/', 'isn’t to a Google Sheet']
    ]) {
      const r = csvLink(bad);
      expect(r.ok ? null : r.problem, bad).toContain(why);
    }
    // A public address written as one is read.
    expect(csvLink('https://93.184.216.34/stores.csv').ok).toBe(true);
  });

  it('tells Google’s sheet addresses from others', () => {
    expect(isGoogleSheetUrl(url(`https://docs.google.com/spreadsheets/d/${ID}/edit`))).toBe(true);
    expect(isGoogleSheetUrl('https://data.example.org/stores.csv')).toBe(false);
    expect(isGoogleSheetUrl('https://docs.google.com/document/d/abc/edit')).toBe(false);
    expect(isGoogleSheetUrl('not a link')).toBe(false);
  });
});
