import { ICONS } from './icons';

/** Icons offered when nothing in a name points anywhere. */
const EXAMPLES = ['sparkles', 'star', 'check', 'heart', 'phone', 'mail'];

/**
 * Up to `max` icon names close to one that isn't available: those whose name holds a word of it, or a word that starts
 * with one of its words ("phone-ringing" finds phone and phone-call, "blue-sky" finds bluesky). Misspellings find nothing.
 */
export function closeIcons(name: string, max = 6): string[] {
  const words = name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (!words.length) return [];
  const scored: [string, number][] = [];
  for (const k of Object.keys(ICONS)) {
    const parts = k.split('-');
    // A whole word counts double; a short word ("tv", "x") counts only whole, so it never matches by prefix.
    const score = words.reduce(
      (n, w) =>
        n + (parts.includes(w) ? 2 : w.length >= 3 && parts.some((p) => p.startsWith(w) || (p.length >= 4 && w.startsWith(p))) ? 1 : 0),
      0
    );
    if (score) scored.push([k, score]);
  }
  return scored
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([k]) => k);
}

/**
 * Why a value is refused as an icon: the catalogue is too long to list in every refusal, so it names a few close
 * icons, or a few common ones, and where the whole list is.
 */
export function unknownIconMessage(value: unknown): string {
  if (typeof value !== 'string')
    return `expected an icon name, such as ${EXAMPLES.slice(0, 3).join(', ')}. read_project with sections ["icons"] lists every icon.`;
  const close = closeIcons(value);
  return `"${value.slice(0, 40)}" is not an available icon. ${close.length ? `Close names: ${close.join(', ')}` : `Icons include ${EXAMPLES.join(', ')}`}; read_project with sections ["icons"] lists all ${Object.keys(ICONS).length}.`;
}
