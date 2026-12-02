import { minutesForWords } from '@shared/entry-fields';

/** How long the writer waits after the last change to its text before counting the words again. */
export const WORD_COUNT_DELAY = 400;

/**
 * The writer's length readout: `420 words · 3 min read`, counted and rounded as the site's reading time is. Text with
 * no words reads `0 words`, with no reading time.
 */
export function wordCountLabel(words: number): string {
  if (!(words > 0)) return '0 words';
  return `${words.toLocaleString('en')} ${words === 1 ? 'word' : 'words'} · ${minutesForWords(words)} min read`;
}

/**
 * Counts the words in `el` (with `count`) now, and again once its text has rested for `delay` ms after a change: typing,
 * a paste, a picture or table added, or the whole text drawn again (an undo, the saved text). Never on every keystroke.
 * Words still being composed (an IME's candidates) are counted once the composition ends. Returns a function that
 * stops watching.
 */
export function watchWordCount(el: HTMLElement, count: () => number, onCount: (words: number) => void, delay = WORD_COUNT_DELAY): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let composing = false;
  const schedule = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (!composing) onCount(count());
    }, delay);
  };
  const observer = new MutationObserver(schedule);
  const onStart = () => (composing = true);
  // A composition can end with nothing left to change (its last candidate already shown): it is counted now too.
  const onEnd = () => {
    composing = false;
    schedule();
  };
  observer.observe(el, { subtree: true, childList: true, characterData: true });
  el.addEventListener('compositionstart', onStart);
  el.addEventListener('compositionend', onEnd);
  onCount(count());
  return () => {
    observer.disconnect();
    el.removeEventListener('compositionstart', onStart);
    el.removeEventListener('compositionend', onEnd);
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
}
