/**
 * Settings › Dictation's speech models (#4535): each tier with its exact size, a Downloaded badge once its model is on
 * this computer, and what can be done with it in each state: Download, Cancel with the bytes received so far, Resume or
 * Delete a paused download, Remove a downloaded one, and a failed download's reason in words.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { tierBytes, type DictationModelStatus, type DictationTier } from '@shared/dictation';

vi.mock('../../src/renderer/src/lib/dictation/capture-worklet.ts?worker&url', () => ({ default: 'capture-worklet.js' }));
vi.stubGlobal('document', { body: {}, addEventListener: () => {}, removeEventListener: () => {} });
vi.stubGlobal('window', { builder: { platform: 'darwin' }, addEventListener: () => {}, removeEventListener: () => {} });

// @ts-expect-error TS6142: the Node type-check project sets no --jsx; Vitest compiles the component itself.
const { TierRow } = await import('../../src/renderer/src/panels/DictationSettings');

const row = (tier: DictationTier, status: DictationModelStatus | undefined, failed?: string) =>
  renderToStaticMarkup(
    createElement(TierRow, { tier, selected: tier === 'balanced', status, failed, onSelect: () => {}, onRemove: () => {} })
  );
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => text(m[1]!));

describe('a speech model’s row in Settings › Dictation', () => {
  it('names each tier with its exact size, the chosen one checked', () => {
    expect(tierBytes('fast')).toBe(12_937_772 + 89_855_401 + 816_730 + 2_313_101);
    expect(text(row('fast', { state: 'none' }))).toMatch(/^Fast 101\.0 MB Download Quickest on any computer\./);
    expect(text(row('balanced', { state: 'none' }))).toMatch(/^Balanced 155\.4 MB Download More accurate/);
    expect(text(row('best', { state: 'none' }))).toMatch(/^Best 360\.3 MB Download The most accurate/);
    expect(row('balanced', { state: 'none' })).toMatch(/<input type="radio"[^>]*checked=""/);
    expect(row('fast', { state: 'none' })).not.toMatch(/checked/);
  });

  it('names its Whisper model once, with no raw byte count under the size (#5247)', () => {
    expect(text(row('fast', { state: 'none' }))).toContain('Uses Whisper tiny.');
    expect(text(row('balanced', { state: 'none' }))).toContain('Uses Whisper base.');
    expect(text(row('best', { state: 'none' }))).toContain('Uses Whisper small.');
    for (const tier of ['fast', 'balanced', 'best'] as const) {
      const shown = text(row(tier, { state: 'none' }));
      expect(shown).not.toContain('Whisper Whisper');
      expect(shown).not.toMatch(/\d{1,3}(,\d{3}){2,} bytes/);
    }
  });

  it('offers Download before anything is on this computer, naming the size to the screen reader', () => {
    const html = row('best', { state: 'none' });
    expect(buttons(html)).toEqual(['Download']);
    expect(html).toContain('aria-label="Download the Best model, 360.3 MB"');
    expect(html).not.toContain('Downloaded');
    expect(html).not.toContain('progressbar');
  });

  it('shows a download’s progress in bytes, with Cancel', () => {
    const html = row('best', { state: 'downloading', received: 50 * 1024 * 1024, total: tierBytes('best') });
    expect(buttons(html)).toEqual(['Cancel']);
    expect(html).toMatch(
      /role="progressbar"[^>]*aria-valuemax="377798428"[^>]*aria-valuenow="52428800"[^>]*aria-valuetext="Downloading… 50\.0 MB of 360\.3 MB"/
    );
    expect(html).toContain('style="width:13%"');
  });

  it('keeps a cancelled download’s place, with Resume and Delete', () => {
    const html = row('fast', { state: 'paused', received: 1024 * 1024, total: tierBytes('fast') });
    expect(buttons(html)).toEqual(['Resume', 'Delete']);
    expect(text(html)).toContain('Paused at 1.0 MB of 101.0 MB');
  });

  it('badges a downloaded model, with Remove', () => {
    const html = row('balanced', { state: 'ready' });
    expect(buttons(html)).toEqual(['Remove']);
    expect(html).toMatch(/class="badge green"[^>]*>.*Downloaded<\/span>/);
  });

  it('says why a download stopped, in place of its progress', () => {
    const html = row('best', { state: 'paused', received: 10, total: tierBytes('best') }, 'This computer is out of disk space.');
    expect(html).toMatch(/class="field-error"[^>]*>The download stopped: This computer is out of disk space\.</);
    expect(buttons(html)).toEqual(['Resume', 'Delete']);
  });
});

// @ts-expect-error TS6142: the Node type-check project sets no --jsx; Vitest compiles the component itself.
const panel = await import('../../src/renderer/src/panels/DictationWords');
const { DictationWordLists, heardAsList, mergedHeardAs, snippetProblem, termProblem } = panel;

describe('Settings › Dictation’s vocabulary and snippets (#4537)', () => {
  const lists = (dictation: object) => renderToStaticMarkup(createElement(DictationWordLists, dictation));

  it('lists each word with what it is heard as, and each snippet with its text, each with Edit and Delete, then Add', () => {
    const html = lists({
      vocabulary: [
        { word: 'SiteOrigin', heardAs: ['sight origin', 'site oregon'] },
        { word: 'Figma', heardAs: [] }
      ],
      snippets: [{ trigger: 'my email', text: 'hello@example.com' }]
    });
    expect(text(html)).toContain('SiteOrigin Heard as “sight origin”, “site oregon” Edit Delete Figma Edit Delete Add word');
    expect(text(html)).toContain('my email hello@example.com Edit Delete Add snippet');
    expect(html).toContain('aria-label="Delete SiteOrigin"');
    expect(html).toContain('aria-label="Edit my email"');
    expect(html).not.toContain('·');
  });

  it('says when a list is empty', () => {
    const html = lists({ vocabulary: [], snippets: [] });
    expect(buttons(html)).toEqual(['Add word', 'Add snippet']);
    expect(text(html)).toContain('No words yet.');
    expect(text(html)).toContain('No snippets yet.');
  });

  it('says why a word or snippet can’t be saved: blank, or already there, whatever its capitals or spaces', () => {
    const vocabulary = [{ word: 'SiteOrigin', heardAs: [] }];
    expect(termProblem(vocabulary, '  ', null)).toMatch(/Type the word/);
    expect(termProblem(vocabulary, 'Site Origin', null)).toBe('“SiteOrigin” is already in your vocabulary.');
    expect(termProblem(vocabulary, 'Site Origin', 0)).toBeNull();
    expect(termProblem(vocabulary, 'C#', null)).toBeNull();
    const snippets = [{ trigger: 'My email', text: 'a@b.c' }];
    expect(snippetProblem(snippets, 'MY  email', 'x', null)).toBe('“My email” is already a snippet’s trigger.');
    expect(snippetProblem(snippets, 'sign off', '  ', null)).toMatch(/Type the text/);
    expect(snippetProblem(snippets, 'sign off', 'Thanks', null)).toBeNull();
    expect(heardAsList(' sight origin,, site  oregon ,')).toEqual(['sight origin', 'site oregon']);
  });
});

describe('a vocabulary or snippet form saved after the lists changed (#4537)', () => {
  it('keeps mishearings added to the word since the form opened, and drops only those the form took out', () => {
    expect(mergedHeardAs(['site oregon'], [], ['sight origin'])).toEqual(['site oregon', 'sight origin']);
    expect(mergedHeardAs(['b'], ['a', 'b'], ['a', 'b', 'c'])).toEqual(['b', 'c']);
    // At the most a word keeps, the form's own come first, then the newest added meanwhile as room allows.
    const full = Array.from({ length: 20 }, (_, i) => `h${i}`);
    const edited = ['new', ...full.slice(1)];
    expect(mergedHeardAs(edited, full, [...full.slice(1), 'learned'])).toEqual(edited);
    expect(mergedHeardAs(full.slice(2), full, [...full, 'learned', 'later'])).toEqual([...full.slice(2), 'learned', 'later']);
    // A case variant the form repeats is one mishearing, and leaves room for the newest learned.
    const nineteen = full.slice(0, 19);
    expect(mergedHeardAs([...nineteen, 'H0'], nineteen, [...nineteen, 'learned'])).toEqual([...nineteen, 'learned']);
    expect(mergedHeardAs(['a'], ['a'], ['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
    expect(mergedHeardAs(full.slice(0, 18), full.slice(0, 18), [...full.slice(0, 18), 'old', 'mid', 'new'])).toEqual([
      ...full.slice(0, 18),
      'mid',
      'new'
    ]);
  });

  it('refuses a spoken command as a trigger, and more mishearings than a word keeps', () => {
    expect(snippetProblem([], 'New line', '<br>', null)).toBe('“New line” is a spoken command in the chat. Choose other words.');
    expect(snippetProblem([], 'send', 'x', null)).toMatch(/spoken command/);
    expect(snippetProblem([], "'Send'", 'x', null)).toMatch(/spoken command/);
    expect(snippetProblem([], 'scratch that', 'x', null)).toMatch(/spoken command/);
    expect(snippetProblem([], 'Summary. Send', 'x', null)).toMatch(/heard as written/);
    expect(snippetProblem([], 'Send\u0323', 'x', null)).toMatch(/spoken command/);
    expect(snippetProblem([], 'Node.js', 'x', null)).toBeNull();
    // Words dictation never hears together, which it could never find.
    expect(snippetProblem([], 'Review:now', 'x', null)).toMatch(/heard as written/);
    expect(snippetProblem([], 'Review/now', 'x', null)).toMatch(/heard as written/);
    expect(snippetProblem([], '“My email.”', 'x', null)).toBeNull();
    // Symbols tell triggers apart as dictation does: "C++" is not "C#".
    expect(snippetProblem([{ trigger: 'C#', text: 'x' }], 'C++', 'y', null)).toBeNull();
    const many = Array.from({ length: 21 }, (_, i) => `h${i}`);
    expect(termProblem([], 'SiteOrigin', null, many)).toMatch(/at most 20/);
  });
});

describe('a mishearing Settings refuses, and a correction already known (#4537)', () => {
  it('refuses a mishearing that is another word, or another word’s mishearing', () => {
    const vocabulary = [
      { word: 'Kristen', heardAs: [] },
      { word: 'SiteOrigin', heardAs: ['sight origin'] }
    ];
    expect(termProblem(vocabulary, 'Kristin', null, ['kristen'])).toBe(
      '“kristen” is a word in your vocabulary, so it can’t be a mishearing too.'
    );
    expect(termProblem(vocabulary, 'Site', null, ['Sight Origin'])).toBe('“Sight Origin” is already a mishearing of “SiteOrigin”.');
    expect(termProblem(vocabulary, 'SiteOrigin', 1, ['sight origin', 'site oregon'])).toBeNull();
    // Told apart as dictation tells them: "o neil" is how O'Neil is heard.
    expect(termProblem([{ word: "O'Neil", heardAs: [] }], "O'Neal", null, ['o neil'])).toMatch(/is a word in your vocabulary/);
    // A spoken command is acted on before any word: never a mishearing.
    expect(termProblem([], 'Zend', null, ['send'])).toBe('“send” is a spoken command in the chat, so it can’t be a mishearing.');
    expect(termProblem([], 'Zend', null, ["'send'"])).toMatch(/spoken command/);
    expect(termProblem([], 'Next.js', null, ['next, jes'])).toMatch(/heard as written/);
    expect(termProblem([], 'Next.js', null, ['next:jes'])).toMatch(/heard as written/);
    expect(termProblem([], 'JSON', null, ['@jason'])).toMatch(/heard as written/);
    // "Yahoo!" is found as dictation finds it, without the "!": "Yahoo" heard as another word would change it.
    expect(termProblem([{ word: 'Yahoo!', heardAs: [] }], 'Yahu', null, ['Yahoo'])).toMatch(/is a word in your vocabulary/);
    // Symbols tell words apart as the matcher does: "C++" is not "C#".
    expect(termProblem([{ word: 'C#', heardAs: [] }], 'Cpp', null, ['C++'])).toBeNull();
    // A word that is already another's mishearing.
    expect(termProblem(vocabulary, 'Sight Origin', null)).toBe('“Sight Origin” is a mishearing of “SiteOrigin”. Take it from there first.');
  });

  it('knows a correction dictation already makes, of a vocabulary word, or of a snippet’s words it was written with', async () => {
    const { correctionKnown } = await import('../../src/renderer/src/lib/dictation/vocabulary');
    const now = {
      vocabulary: [{ word: 'JSON', heardAs: ['jason'] }],
      snippets: [{ trigger: 'office', text: 'Jasonville office' }]
    };
    expect(correctionKnown({ heard: 'jason', word: 'JSON', written: 'Add jason.' }, now)).toBe(true);
    expect(correctionKnown({ heard: 'send', word: 'Zend', written: 'Use send.' }, { vocabulary: [], snippets: [] })).toBe(true);
    const none = { vocabulary: [], snippets: now.snippets };
    // An unrelated snippet holding the same letters says nothing about this phrase.
    expect(correctionKnown({ heard: 'jason', word: 'JSON', written: 'Add jason.' }, none)).toBe(false);
    expect(correctionKnown({ heard: 'Jasonville', word: 'Jacksonville', written: ' Jasonville office' }, none)).toBe(true);
  });
});
