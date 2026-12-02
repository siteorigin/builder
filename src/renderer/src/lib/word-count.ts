import { minutesForWords } from '@shared/entry-fields';

/**
 * The writer's length readout: `420 words · 3 min read`, counted and rounded as the site's reading time is. Text with
 * no words reads `0 words`, with no reading time.
 */
export function wordCountLabel(words: number): string {
  if (!(words > 0)) return '0 words';
  return `${words.toLocaleString('en')} ${words === 1 ? 'word' : 'words'} · ${minutesForWords(words)} min read`;
}
