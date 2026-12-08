/**
 * Saving the author's dictation words (#4537): Settings › Dictation's lists and a correction offered from the composer
 * change the same two lists, so each change is made one after another, from the lists as they are when it runs, and
 * never undoes another made meanwhile.
 */
import { DEFAULT_DICTATION_SETTINGS, spokenKey, type DictationSettings } from '@shared/dictation';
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

/** Whether nothing would be learned from `c`: dictation writes it so already, or the words were the author's own. */
export function correctionKnown(c: Correction, now: Words = dictationNow()): boolean {
  if (applyVocabulary(c.heard, now).text === c.word) return true;
  if (now.vocabulary.some((t) => t.word === c.heard)) return true;
  const heard = spokenKey(c.heard);
  return now.snippets.some((s) => spokenKey(s.text).includes(heard));
}

/** Save a correction offered from the composer, saying so. */
export function saveCorrection(c: Correction): Promise<void> {
  return changeDictationWords((now) => ({ vocabulary: addCorrection(now.vocabulary, c.heard, c.word) })).then(
    () => toast(`Dictation will write “${c.word}” when it hears “${c.heard}”.`, 'success'),
    (e: unknown) => toast(`The correction couldn’t be saved: ${(e as Error)?.message ?? e}`, 'error')
  );
}
