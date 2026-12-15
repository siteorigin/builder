/** The menus a review's Import sends, as the main process reads them: src/main/posts-import/menu-choice.ts. */
import { describe, expect, it } from 'vitest';
import { menuChoiceOf } from '../../src/main/posts-import/menu-choice';

describe('the menus chosen in a post import', () => {
  it('keeps the shared menus, each language’s own (#6312) and the shop links of those chosen', () => {
    const chosen = {
      header: '40',
      languages: [
        { language: 'fr-FR', header: '41' },
        { language: 'ar', footer: '42' }
      ]
    };
    expect(menuChoiceOf(chosen)).toEqual(chosen);
    expect(menuChoiceOf({ ...chosen, store: ['42', '41', '99'] })).toEqual({ ...chosen, store: ['41', '42'] });
    expect(menuChoiceOf(undefined)).toBeUndefined();
    expect(menuChoiceOf({ header: 4, footer: 'x'.repeat(201) })).toEqual({});
  });

  it('never drops a language’s choice it can’t read: it names nothing offered, so the import is refused', () => {
    expect(menuChoiceOf({ languages: [{ language: 'ar', header: 4 }, { language: 'x'.repeat(201), footer: '1' }, null] })).toEqual({
      languages: [{ language: 'ar', header: '' }, { language: '', footer: '1' }, { language: '' }]
    });
  });
});
