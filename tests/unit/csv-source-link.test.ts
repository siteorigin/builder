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

  it('keeps a tab named in the query, as newer links write it', () => {
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/edit?gid=42#gid=42`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=42`
    );
  });

  it('reads the first tab when the link names none', () => {
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/edit?usp=sharing`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv`
    );
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}`)).toBe(`https://docs.google.com/spreadsheets/d/${ID}/export?format=csv`);
  });

  it('reads view, htmlview and an account’s own link as the same sheet', () => {
    for (const path of [`d/${ID}/view`, `d/${ID}/htmlview`, `u/1/d/${ID}/edit`])
      expect(url(`https://docs.google.com/spreadsheets/${path}#gid=7`)).toBe(
        `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=7`
      );
  });

  it('keeps an export already asked for, as CSV or TSV', () => {
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/export?format=tsv&gid=3`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=tsv&gid=3`
    );
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=3`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=3`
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
  });

  it('reads a chart query as written, without its # part', () => {
    expect(url(`https://docs.google.com/spreadsheets/d/${ID}/gviz/tq?tqx=out:csv&sheet=Menu#x`)).toBe(
      `https://docs.google.com/spreadsheets/d/${ID}/gviz/tq?tqx=out:csv&sheet=Menu`
    );
  });

  it('reads any other https address as given, without its # part', () => {
    const r = csvLink(' https://data.example.org/stores.csv?year=2026#top ');
    expect(r).toEqual({ ok: true, url: 'https://data.example.org/stores.csv?year=2026', google: false });
  });

  it('refuses what is no https link, or a Google link that is to no sheet', () => {
    for (const bad of [
      '',
      'not a link',
      'http://data.example.org/stores.csv',
      'ftp://data.example.org/stores.csv',
      'https://user:pass@data.example.org/stores.csv',
      'https://docs.google.com/spreadsheets/u/0/',
      'https://docs.google.com/spreadsheets/d/short/edit',
      'https://docs.google.com/spreadsheets/d/e/'
    ])
      expect(csvLink(bad).ok, bad).toBe(false);
  });

  it('tells Google’s sheet addresses from others', () => {
    expect(isGoogleSheetUrl(url(`https://docs.google.com/spreadsheets/d/${ID}/edit`))).toBe(true);
    expect(isGoogleSheetUrl('https://data.example.org/stores.csv')).toBe(false);
    expect(isGoogleSheetUrl('not a link')).toBe(false);
  });
});
