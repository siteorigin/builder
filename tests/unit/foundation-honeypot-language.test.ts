/**
 * Foundation's Contact and Signup forms label their hidden spam trap with the page's visitor text, so the label is in
 * the page's language rather than English on every page (issue #3122).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VISITOR_TEXT_LANGUAGES, builtInVisitorText } from '@shared/visitor-text';

const RELEASES = ['resources/packs/foundation/pack.json', 'resources/packs-dev/foundation-alt/pack.json'];

describe.each(RELEASES)('%s', (file) => {
  const pack = JSON.parse(readFileSync(file, 'utf8')) as { components: Array<{ componentId: string; source?: string }> };

  it.each(['contact.form', 'block.signup'])('labels the spam trap in %s with the page’s wording', (id) => {
    const source = pack.components.find((c) => c.componentId === id)?.source ?? '';
    expect(source).toContain('<label>{text().formHoneypot} <input class="so-form__bait" type="text"');
    expect(source).not.toContain('Leave this field empty');
  });
});

describe('the spam trap’s label', () => {
  it('has its own wording in every built-in language', () => {
    const english = builtInVisitorText('en').formHoneypot;
    expect(english).toBe('Leave this field empty');
    for (const language of VISITOR_TEXT_LANGUAGES.filter((l) => l !== 'en'))
      expect(builtInVisitorText(language).formHoneypot, language).not.toBe(english);
  });
});
