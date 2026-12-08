/**
 * The author's own words in dictation (#4537): a stretch's final words with the vocabulary's spellings put right (its
 * mishearings, the word with other spacing or capitals, and a conservative near miss) and its snippets written out, in
 * one pass, and the lists as Settings keeps them.
 */
import { describe, expect, it } from 'vitest';
import { dictationSnippets, dictationTerms, type DictationSnippet, type DictationTerm } from '@shared/dictation';
import { applyVocabulary, editDistance } from '../../src/renderer/src/lib/dictation/vocabulary';

const words = (vocabulary: DictationTerm[], snippets: DictationSnippet[] = []) => ({ vocabulary, snippets });
const apply = (text: string, vocabulary: DictationTerm[], snippets: DictationSnippet[] = []) =>
  applyVocabulary(text, words(vocabulary, snippets)).text;

describe('dictation’s vocabulary', () => {
  it('writes a word heard as one of its mishearings as it is spelled, keeping the punctuation around it', () => {
    const v = [{ word: 'SiteOrigin', heardAs: ['sight origin', 'site oregon'] }];
    expect(apply('Open the Sight Origin settings.', v)).toBe('Open the SiteOrigin settings.');
    expect(apply('Thanks, site Oregon!', v)).toBe('Thanks, SiteOrigin!');
  });

  it('writes the word heard with other capitals, spaces or hyphens as it is spelled', () => {
    const v = [
      { word: 'SiteOrigin', heardAs: [] },
      { word: 'iPhone', heardAs: [] },
      { word: 'HeroBanner', heardAs: [] }
    ];
    expect(apply('Add a site origin logo to the hero banner for iphone.', v)).toBe('Add a SiteOrigin logo to the HeroBanner for iPhone.');
    expect(apply('Site-Origin rocks', v)).toBe('SiteOrigin rocks');
  });

  it('keeps a plural or possessive ending on the word it puts right', () => {
    const v = [
      { word: 'SiteOrigin', heardAs: ['sight origin'] },
      { word: 'Stripe', heardAs: [] }
    ];
    expect(apply("Sight Origin's pricing page", v)).toBe("SiteOrigin's pricing page");
    expect(apply('two stripes', v)).toBe('two Stripes');
  });

  it('never joins words across a pause’s punctuation', () => {
    const v = [{ word: 'SiteOrigin', heardAs: [] }];
    expect(apply('Go to the site. Origin is next.', v)).toBe('Go to the site. Origin is next.');
  });

  it('puts right a near miss of a long word, one letter changed or two swapped', () => {
    const v = [
      { word: 'Elementor', heardAs: [] },
      { word: 'Kubernetes', heardAs: [] }
    ];
    expect(apply('Build it with elementer.', v)).toBe('Build it with Elementor.');
    expect(apply('Elemnetor', v)).toBe('Elementor');
    expect(apply('Deploy to kubernetis', v)).toBe('Deploy to Kubernetes');
    expect(apply('Deploy to kubernets', v)).toBe('Deploy to Kubernetes');
  });

  it('leaves ordinary words and phrases that are only near a word alone', () => {
    const v = [
      { word: 'Elementor', heardAs: [] },
      { word: 'Stripe', heardAs: [] },
      { word: 'Figma', heardAs: [] }
    ];
    // Several words, a short word, another first letter, a letter more on a word under ten letters.
    expect(apply('Add the element of surprise', v)).toBe('Add the element of surprise');
    expect(apply('Strip the strike from the header', v)).toBe('Strip the strike from the header');
    expect(apply('A sigma symbol', v)).toBe('A sigma symbol');
    expect(apply('Move the elements', v)).toBe('Move the elements');
    expect(apply('An alementor', v)).toBe('An alementor');
  });

  it('puts nothing right when two words are as near', () => {
    const v = [
      { word: 'Brandale', heardAs: [] },
      { word: 'Brandele', heardAs: [] }
    ];
    expect(apply('Brandile', v)).toBe('Brandile');
  });

  it('counts edits as Damerau does, giving up past the most it was asked for', () => {
    expect(editDistance('elementor', 'elementer', 2)).toBe(1);
    expect(editDistance('elementor', 'elemnetor', 2)).toBe(1);
    expect(editDistance('kubernets', 'kubernetes', 2)).toBe(1);
    expect(editDistance('abc', 'xyz', 1)).toBe(2);
    expect(editDistance('a', 'abcd', 1)).toBe(2);
  });
});

describe('dictation’s snippets', () => {
  const snippets = [
    { trigger: 'my email', text: 'hello@example.com' },
    { trigger: 'sign off', text: 'Thanks,\nThe team' }
  ];

  it('writes a snippet’s text for its trigger, on its own or after “insert” or “paste”', () => {
    expect(apply('Reply to my email.', [], snippets)).toBe('Reply to hello@example.com.');
    expect(apply('Insert my email.', [], snippets)).toBe('hello@example.com.');
    expect(apply('Then paste sign off', [], snippets)).toBe('Then Thanks,\nThe team');
    expect(apply('Insert the header', [], snippets)).toBe('Insert the header');
  });

  it('says the text begins with what the author wrote, so its capitals are kept', () => {
    expect(applyVocabulary('Insert my email', words([], snippets))).toEqual({ text: 'hello@example.com', exactStart: true });
    expect(applyVocabulary('iphone app', words([{ word: 'iPhone', heardAs: [] }]))).toEqual({ text: 'iPhone app', exactStart: true });
    expect(applyVocabulary('An iphone', words([{ word: 'iPhone', heardAs: [] }]))).toEqual({ text: 'An iPhone', exactStart: false });
  });

  it('applies snippets and the vocabulary in one pass: what one writes is never changed by another', () => {
    const v = [{ word: 'Example', heardAs: ['the team'] }];
    expect(apply('sign off', v, snippets)).toBe('Thanks,\nThe team');
    // The longest run wins: the snippet's trigger over a word in it.
    expect(apply('my email', [{ word: 'Emaill', heardAs: ['email'] }], snippets)).toBe('hello@example.com');
  });

  it('changes nothing without any words or snippets', () => {
    expect(applyVocabulary('Make it blue.', words([]))).toEqual({ text: 'Make it blue.', exactStart: false });
  });
});

describe('the vocabulary and snippets as kept', () => {
  it('keeps each word once, its mishearings each once and never the word itself, and leaves out what is malformed', () => {
    expect(
      dictationTerms([
        { word: '  Site  Origin ', heardAs: ['sight origin', 'Sight Origin', 'site origin', 'siteorigin', '', 7] },
        { word: 'siteorigin', heardAs: ['site oregon'] },
        { word: '', heardAs: [] },
        { word: '!!!' },
        'SiteOrigin',
        { word: 'x'.repeat(81) },
        { word: 'Figma' }
      ])
    ).toEqual([
      { word: 'Site Origin', heardAs: ['sight origin', 'site oregon'] },
      { word: 'Figma', heardAs: [] }
    ]);
    expect(dictationTerms('SiteOrigin')).toBeNull();
  });

  it('keeps each trigger once, with text that is not blank', () => {
    expect(
      dictationSnippets([
        { trigger: 'My Email', text: 'a@b.c' },
        { trigger: 'my email!', text: 'other' },
        { trigger: 'blank', text: '   ' },
        { trigger: '', text: 'x' },
        { trigger: 'sign off', text: 'Thanks,\nThe team' }
      ])
    ).toEqual([
      { trigger: 'My Email', text: 'a@b.c' },
      { trigger: 'sign off', text: 'Thanks,\nThe team' }
    ]);
    expect(dictationSnippets({})).toBeNull();
  });
});
