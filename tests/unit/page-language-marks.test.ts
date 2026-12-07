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
        { id: 'b', language: 'fr', translationGroup: 'one' },
        { id: 'c', language: 'es', translationGroup: 'one' },
        { id: 'd', translationGroup: 'alone' }
      )
    )!;
    expect(marks.get('a')!.translations).toEqual(['French', 'Spanish']);
    expect(marks.get('c')!.translations).toEqual(['English', 'French']);
    expect(marks.get('d')!.translations).toEqual([]);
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
