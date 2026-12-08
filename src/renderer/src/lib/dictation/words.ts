/**
 * Saving the author's dictation words (#4537): Settings › Dictation's lists and a correction offered from the composer
 * change the same two lists, so each change is made one after another, from the lists as they are when it runs, and
 * never undoes another made meanwhile.
 */
import { DEFAULT_DICTATION_SETTINGS, DICTATION_TERMS_MAX, dictationWordKey, spokenKey, type DictationSettings } from '@shared/dictation';
import { getState, saveSettings, toast } from '../../store';
import { addCorrection, applyVocabulary } from './vocabulary';
import type { Correction } from './learning';

type Words = Pick<DictationSettings, 'vocabulary' | 'snippets'>;

let queue: Promise<unknown> = Promise.resolve();

/** The dictation settings now. */
export const dictationNow = (): DictationSettings => getState().settings?.dictation ?? DEFAULT_DICTATION_SETTINGS;

/**
 * Change the vocabulary or snippets: `change` reads them as they are when its turn comes, and says what to save (or
 * null, or a reason it can't, for nothing). Settles once saved; fails with the save's error, or the reason given.
 */
export function changeDictationWords(change: (now: DictationSettings) => Partial<Words> | string | null): Promise<void> {
  const run = queue.then(async () => {
    const patch = change(dictationNow());
    if (typeof patch === 'string') throw new Error(patch);
    if (patch) await saveSettings({ dictation: patch });
  });
  queue = run.catch(() => {});
  return run;
}

/**
 * Whether nothing would be learned from `c`: dictation writes it so already, or the words were the author's own: a
 * vocabulary word, or words of a snippet's text that the corrected phrase was written with.
 */
export function correctionKnown(c: Correction, now: Words = dictationNow()): boolean {
  if (applyVocabulary(c.heard, now).text === c.word) return true;
  if (now.vocabulary.some((t) => t.word === c.heard)) return true;
  const heard = ` ${spokenKey(c.heard)} `;
  return now.snippets.some((s) => s.text.trim() && c.written.includes(s.text.trim()) && ` ${spokenKey(s.text)} `.includes(heard));
}

/** Save a correction offered from the composer, saying so. */
export function saveCorrection(c: Correction): Promise<void> {
  return changeDictationWords((now) => {
    const vocabulary = addCorrection(now.vocabulary, c.heard, c.word);
    // Kept only up to the most a vocabulary holds: a word past it would be left out without a word said.
    if (vocabulary.length > DICTATION_TERMS_MAX)
      return `Your dictation vocabulary is full (${DICTATION_TERMS_MAX} words). Remove one in Settings to add “${c.word}”.`;
    return { vocabulary };
  }).then(
    () => {
      // The word as the vocabulary spells it, which a correction spelled with other spaces or capitals is saved to.
      const word = dictationNow().vocabulary.find((t) => dictationWordKey(t.word) === dictationWordKey(c.word))?.word ?? c.word;
      toast(`Dictation will write “${word}” when it hears “${c.heard}”.`, 'success');
    },
    (e: unknown) => toast(`The correction couldn’t be saved: ${(e as Error)?.message ?? e}`, 'error')
  );
}
