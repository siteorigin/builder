/**
 * The author's own words in dictation (#4537): a stretch's final words with the vocabulary's spellings put right (its
 * mishearings, the word with other spacing or capitals, and a conservative near miss) and its snippets written out, in
 * one pass, and the lists as Settings keeps them.
 */
import { describe, expect, it } from 'vitest';
import { dictationSnippets, dictationTerms, type DictationSnippet, type DictationTerm } from '@shared/dictation';
import { addCorrection, applyVocabulary } from '../../src/renderer/src/lib/dictation/vocabulary';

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

  it('leaves a word a letter or two from one alone: it is as often another real word or name', () => {
    const v = [
      { word: 'Kristin', heardAs: [] },
      { word: 'Elementor', heardAs: [] },
      { word: 'Stripe', heardAs: [] }
    ];
    expect(apply('Add Kristen to the team page.', v)).toBe('Add Kristen to the team page.');
    expect(apply('Build it with Elementer, then strive for more.', v)).toBe('Build it with Elementer, then strive for more.');
    expect(apply('Add the element of surprise', v)).toBe('Add the element of surprise');
  });

  it('runs words together only from words of two letters or more, and never inside an address', () => {
    const v = [
      { word: 'Apart', heardAs: [] },
      { word: 'SiteOrigin', heardAs: [] }
    ];
    expect(apply('Keep a part of it', v)).toBe('Keep a part of it');
    expect(apply('Mail info@siteorigin.com or visit siteorigin.com', v)).toBe('Mail info@siteorigin.com or visit siteorigin.com');
  });

  it('finds a word with symbols in it only by its mishearings, keeping two such words apart', () => {
    const v = [
      { word: 'C#', heardAs: ['c sharp'] },
      { word: 'C++', heardAs: ['c plus plus'] }
    ];
    expect(apply('Write it in C sharp, or c plus plus.', v)).toBe('Write it in C#, or C++.');
    expect(apply('Plan C is fine', v)).toBe('Plan C is fine');
  });
});

describe('dictation’s vocabulary, at its edges', () => {
  it('keeps apostrophes, symbols and marks: “She’ll” is not “Shell”, “C++” is never part of “C#”', () => {
    expect(apply("She'll build it in the shell.", [{ word: 'Shell', heardAs: [] }])).toBe("She'll build it in the Shell.");
    expect(apply('Use C++. Try C#.', [{ word: 'C#', heardAs: ['c'] }])).toBe('Use C++. Try C#.');
    expect(apply('Add किरण now.', [{ word: 'Kiran', heardAs: ['किरण'] }])).toBe('Add Kiran now.');
    expect(apply('Visit the cafe\u0301 page', [{ word: 'Café', heardAs: [] }])).toBe('Visit the Café page');
  });

  it('runs a word together from as many words as it was split into, and a trigger as long as it is', () => {
    expect(apply('Open visual studio code', [{ word: 'VisualStudioCode', heardAs: [] }])).toBe('Open VisualStudioCode');
    const trigger = 'please add the latest version of the terms of service to this page now';
    expect(apply(`${trigger}.`, [], [{ trigger, text: 'TOS' }])).toBe('TOS');
    expect(apply('two xboxes', [{ word: 'Xbox', heardAs: [] }])).toBe('two Xboxes');
    expect(apply('Open visual studio code', [{ word: 'Visual-Studio Code', heardAs: [] }])).toBe('Open Visual-Studio Code');
  });

  it('finds a dotted word said without its dots, and a mishearing with symbols only as written', () => {
    expect(
      apply('Use next js and Node JS.', [
        { word: 'Next.js', heardAs: [] },
        { word: 'Node.js', heardAs: [] }
      ])
    ).toBe('Use Next.js and Node.js.');
    const v = [{ word: 'Next.js', heardAs: ['next_jes'] }];
    expect(apply('Use NEXT_JES now', v)).toBe('Use Next.js now');
    // Dots between digits are kept apart: a version is not another number.
    expect(apply('Deploy v12.', [{ word: 'v1.2', heardAs: [] }])).toBe('Deploy v12.');
    // A word's own dots at its edges are found without them, and never doubled beside the text's own.
    const dotted = [
      { word: 'A.I.', heardAs: [] },
      { word: '.NET', heardAs: [] }
    ];
    expect(apply('Ask the ai about net', dotted)).toBe('Ask the A.I. about .NET');
    expect(apply('Ask the A.I.', dotted)).toBe('Ask the A.I.');
    expect(apply('Use .net.', dotted)).toBe('Use .NET.');
    // A plural ending comes after letters: an address is never a plural.
    expect(apply('Visit stripe.es.', [{ word: 'Stripe', heardAs: [] }])).toBe('Visit stripe.es.');
    // "A I" is found as "A.I." only by being one of its mishearings, which is kept.
    expect(apply('A I will help.', dictationTerms([{ word: 'A.I.', heardAs: ['A I'] }])!)).toBe('A.I. will help.');
    // A dotted or hyphenated entry is found said as separate words, alone among its kind.
    expect(apply('Write it in C sharp.', [{ word: 'C#', heardAs: ['c-sharp'] }])).toBe('Write it in C#.');
    expect(apply('Paste next js', [], [{ trigger: 'Next.js', text: 'NEXT' }])).toBe('NEXT');
    // A mishearing with symbols is found in as many words as dictation splits it into.
    expect(apply('Use cpp#-lang now', [{ word: 'CppLang', heardAs: ['cpp#-lang'] }])).toBe('Use CppLang now');
    // A mishearing written with punctuation around it is found as said.
    expect(apply('Yahoo! is down', [{ word: 'Yahu', heardAs: ['Yahoo!'] }])).toBe('Yahu! is down');
    expect(apply('Use next_jest now', v)).toBe('Use next_jest now');
  });

  it('keeps a curly possessive, joins words a hyphen or an en dash comes between, and never across a comma', () => {
    const v = [{ word: 'SiteOrigin', heardAs: ['sight origin'] }];
    expect(apply('Sight Origin’s page', v)).toBe('SiteOrigin’s page');
    expect(apply('The site, origin and all', v)).toBe('The site, origin and all');
    expect(apply('site–origin', v)).toBe('SiteOrigin');
  });
});

describe('dictation’s snippets', () => {
  const snippets = [
    { trigger: 'my email', text: 'hello@example.com' },
    { trigger: 'sign off', text: 'Thanks,\nThe team' }
  ];

  it('writes a snippet’s text for its trigger said as a whole clause, taking the clause’s full stop with it', () => {
    expect(apply('My email.', [], snippets)).toBe('hello@example.com');
    expect(apply('Make it blue. My email.', [], snippets)).toBe('Make it blue. hello@example.com');
    expect(apply('Make it blue, sign off', [], snippets)).toBe('Make it blue, Thanks,\nThe team');
    expect(apply('My email?', [], snippets)).toBe('hello@example.com');
    expect(apply('My email!', [], snippets)).toBe('hello@example.com');
  });

  it('writes one after “insert” or “paste” anywhere, and leaves a trigger inside a sentence as words', () => {
    expect(apply('Insert my email.', [], snippets)).toBe('hello@example.com');
    expect(apply('Then paste sign off', [], snippets)).toBe('Then Thanks,\nThe team');
    expect(apply('Reply to paste my email now.', [], snippets)).toBe('Reply to hello@example.com now.');
    // In the middle of a sentence, the sentence's full stop stays.
    expect(apply('Reply to paste my email.', [], snippets)).toBe('Reply to hello@example.com.');
    expect(apply('Reply to my email.', [], snippets)).toBe('Reply to my email.');
    expect(apply('Insert the header', [], snippets)).toBe('Insert the header');
  });

  it('says the text begins with what the author wrote, so its capitals are kept', () => {
    expect(applyVocabulary('Insert my email.', words([], snippets))).toEqual({ text: 'hello@example.com', exactStart: true });
    expect(applyVocabulary('iphone app', words([{ word: 'iPhone', heardAs: [] }]))).toEqual({ text: 'iPhone app', exactStart: true });
    expect(applyVocabulary('An iphone', words([{ word: 'iPhone', heardAs: [] }]))).toEqual({ text: 'An iPhone', exactStart: false });
    expect(applyVocabulary(' iphone app', words([{ word: 'iPhone', heardAs: [] }]))).toEqual({ text: ' iPhone app', exactStart: true });
  });

  it('applies snippets and the vocabulary in one pass: what one writes is never changed by another', () => {
    const chain = [
      { trigger: 'sign off', text: 'Cheers, my email' },
      { trigger: 'my email', text: 'x@y.z' }
    ];
    expect(apply('Sign off.', [{ word: 'Cheerz', heardAs: ['cheers'] }], chain)).toBe('Cheers, my email');
    // The longest run wins: the snippet's trigger over a word in it.
    expect(apply('My email.', [{ word: 'Emaill', heardAs: ['email'] }], snippets)).toBe('hello@example.com');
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
    // Mishearings are one when dictation would find them as one: "C#" and "C++" are two, "'jason'" and "Jason" one.
    expect(dictationTerms([{ word: 'Csharp', heardAs: ['C#', 'C++', 'Jason', "'jason'"] }])).toEqual([
      { word: 'Csharp', heardAs: ['C#', 'C++', 'Jason'] }
    ]);
    // A mishearing written like the word is kept only when dictation wouldn't find it without being told.
    expect(
      dictationTerms([
        { word: 'A.I.', heardAs: ['A I', 'ai'] },
        { word: 'C++', heardAs: ['c++'] },
        { word: 'Yahoo!', heardAs: ['Yahoo'] },
        { word: 'VitaminD', heardAs: ['vitamin d'] }
      ])
    ).toEqual([
      { word: 'A.I.', heardAs: ['A I'] },
      { word: 'C++', heardAs: ['c++'] },
      { word: 'Yahoo!', heardAs: ['Yahoo'] },
      { word: 'VitaminD', heardAs: ['vitamin d'] }
    ]);
    expect(apply('Open Yahoo settings', dictationTerms([{ word: 'Yahoo!', heardAs: ['Yahoo'] }])!)).toBe('Open Yahoo! settings');
    // Triggers are one as dictation finds them, and one it could never find is not kept.
    expect(
      dictationSnippets([
        { trigger: 'C#', text: 'a' },
        { trigger: 'C++', text: 'b' },
        { trigger: '"c#"', text: 'c' },
        { trigger: 'Review:now', text: 'd' }
      ])
    ).toEqual([
      { trigger: 'C#', text: 'a' },
      { trigger: 'C++', text: 'b' }
    ]);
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

describe('a correction saved to the vocabulary', () => {
  it('adds the mishearing to the word when it is there, else adds the word, and takes it from any other word', () => {
    const v = [
      { word: 'SiteOrigin', heardAs: ['sight origin'] },
      { word: 'Elementor', heardAs: ['site oregon'] }
    ];
    expect(addCorrection(v, 'site oregon', 'Site Origin')).toEqual([
      { word: 'SiteOrigin', heardAs: ['sight origin', 'site oregon'] },
      { word: 'Elementor', heardAs: [] }
    ]);
    expect(addCorrection(v, 'elementer', 'Elementor')[1]).toEqual({ word: 'Elementor', heardAs: ['site oregon', 'elementer'] });
    expect(addCorrection([], 'jason', 'JSON')).toEqual([{ word: 'JSON', heardAs: ['jason'] }]);
    // A correction takes only its own mishearing from another word: "C" is neither "C#" nor "C++".
    expect(addCorrection([{ word: 'Csharp', heardAs: ['C#', 'C++', 'c'] }], 'C', 'C2')).toEqual([
      { word: 'Csharp', heardAs: ['C#', 'C++'] },
      { word: 'C2', heardAs: ['C'] }
    ]);
  });

  it('keeps the newest mishearings when a word is heard as the most it can be', () => {
    const many = Array.from({ length: 20 }, (_, i) => `heard ${i}`);
    const [term] = addCorrection([{ word: 'SiteOrigin', heardAs: many }], 'sight origin', 'SiteOrigin');
    expect(term!.heardAs).toHaveLength(20);
    expect(term!.heardAs.at(-1)).toBe('sight origin');
    expect(term!.heardAs[0]).toBe('heard 1');
  });
});
