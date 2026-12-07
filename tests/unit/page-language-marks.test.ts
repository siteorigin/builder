/** Each page's language as Pages marks and finds it (#4165). */
import { describe, expect, it } from 'vitest';
import type { PageDoc, ProjectState } from '@shared/types';
import { languageFound, pageLanguageMarks } from '../../src/renderer/src/panels/page-language-marks';

/** A site in `language` with these pages, in this order. */
function site(language: string, ...pages: Array<Partial<PageDoc> & { id: string }>) {
  return {
    site: { language, pageOrder: pages.map((p) => p.id) },
    pages: Object.fromEntries(pages.map((p) => [p.id, p]))
  } as unknown as Pick<ProjectState, 'site' | 'pages'>;
}

describe('page language marks', () => {
  it('marks nothing while every page is in one language, however it is written', () => {
    expect(pageLanguageMarks(site('en', { id: 'a' }, { id: 'b', language: 'EN' }, { id: 'c', language: 'not a code' }))).toBeNull();
    expect(pageLanguageMarks(site('he', { id: 'a' }, { id: 'b', language: 'iw' }))).toBeNull();
  });

  it('marks every page, the site’s language for a page without its own, and regions apart', () => {
    const marks = pageLanguageMarks(site('en', { id: 'a' }, { id: 'b', language: 'en-GB', draft: true }))!;
    expect([...marks].map(([id, m]) => [id, m.code, m.name])).toEqual([
      ['a', 'EN', 'English'],
      ['b', 'EN-GB', 'English (United Kingdom)']
    ]);
  });

  it('names a page’s linked versions in page order, and none for a group it is alone in', () => {
    const marks = pageLanguageMarks(
      site(
        'en',
        { id: 'a', translationGroup: 'one' },
        { id: 'b', language: 'es', translationGroup: 'one' },
        { id: 'c', language: 'fr', translationGroup: 'one' },
        { id: 'd', translationGroup: 'alone' }
      )
    )!;
    expect(marks.get('a')!.translations).toEqual(['Spanish', 'French']);
    expect(marks.get('c')!.translations).toEqual(['English', 'Spanish']);
    expect(marks.get('d')!.translations).toEqual([]);
  });

  it('names a replaced tag by the code that replaced it, and finds a name with punctuation as written', () => {
    const marks = pageLanguageMarks(
      site('en', { id: 'nan', language: 'zh-min-nan' }, { id: 'ci', language: 'fr-CI' }, { id: 'gw', language: 'pt-GW' })
    )!;
    const found = (query: string) =>
      [...marks].filter(([, m]) => query.split(' ').every((word) => languageFound(m, word))).map(([id]) => id);
    expect(marks.get('nan')!.name).not.toBe('zh-min-nan');
    expect(found(marks.get('nan')!.name)).toEqual(['nan']);
    expect(found('French (Côte d’Ivoire)')).toEqual(['ci']);
    expect(found('Guinea-Bissau')).toEqual(['gw']);
    expect(found('nan')).toContain('nan');
  });

  it('finds a language by its own name, as the language fields and the website’s selector write it', () => {
    const marks = pageLanguageMarks(site('en', { id: 'ch', language: 'de-CH' }, { id: 'zh', language: 'zh-Hant' }))!;
    const found = (query: string) =>
      [...marks].filter(([, m]) => query.split(' ').every((word) => languageFound(m, word))).map(([id]) => id);
    expect(found('Deutsch (Schweiz)')).toEqual(['ch']);
    expect(found(new Intl.DisplayNames(['de-CH'], { type: 'language', languageDisplay: 'standard' }).of('de-CH')!)).toEqual(['ch']);
    expect(found('中文')).toEqual(['zh']);
    expect(found(new Intl.DisplayNames(['zh-Hant'], { type: 'language', languageDisplay: 'standard' }).of('zh-Hant')!)).toEqual(['zh']);
  });

  it('finds a language by its code or name, without taking one language for another', () => {
    const marks = pageLanguageMarks(
      site(
        'en',
        { id: 'es', language: 'es' },
        { id: 'et', language: 'et' },
        { id: 'pt', language: 'pt' },
        { id: 'zh', language: 'zh-Hant-TW' }
      )
    )!;
    const found = (word: string) => [...marks].filter(([, m]) => languageFound(m, word)).map(([id]) => id);
    expect(found('es')).toEqual(['es']);
    expect(found('ES')).toEqual(['es']);
    expect(found('span')).toEqual(['es']);
    expect(found('espanol')).toEqual(['es']);
    expect(found('portugues')).toEqual(['pt']);
    expect(found('zh')).toEqual(['zh']);
    expect(found('zh-hant')).toEqual(['zh']);
    expect(found('(taiwan)')).toEqual(['zh']);
    expect(found('german')).toEqual([]);
    expect(found('-')).toEqual([]);
  });
});
