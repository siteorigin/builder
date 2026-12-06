import type { UnexportedChanges, UnexportedSharedPart } from '@shared/api';

/** How many things a list names before it counts the rest. */
const NAMED = 4;

const SHARED: Record<Exclude<UnexportedSharedPart['kind'], 'component' | 'collection' | 'endpoint'>, string> = {
  header: 'the header',
  footer: 'the footer',
  site: 'site settings',
  styles: 'site styles',
  media: 'the media library'
};

/** "A", "A and B", "A, B and C", or the first few and how many more. */
export function namedList(names: readonly string[], named = NAMED): string {
  if (names.length <= 1) return names[0] ?? '';
  const shown = names.length > named ? names.slice(0, named - 1) : names.slice(0, -1);
  const last = names.length > named ? `${names.length - shown.length} more` : names[names.length - 1];
  return `${shown.join(', ')} and ${last}`;
}

const quoted = (title: string) => `“${title.trim() || 'Untitled'}”`;

/**
 * What changed in the website since its last export (#2137), as the Export dialog says it: what changed or is new, and
 * what was removed from it, each as a sentence, or null when there is nothing of that kind.
 */
export function unexportedSentences(c: UnexportedChanges): { changed: string | null; removed: string | null } {
  const changed: string[] = [];
  const removed: string[] = [];
  for (const p of [...c.pages, ...c.entries]) (p.removed ? removed : changed).push(quoted(p.title));
  for (const part of c.shared) {
    if (part.kind === 'endpoint') (part.removed ? removed : changed).push(`the ${part.route} endpoint`);
    else
      changed.push(
        part.kind === 'component'
          ? `the ${quoted(part.name)} component`
          : part.kind === 'collection'
            ? `the ${quoted(part.name)} settings`
            : SHARED[part.kind]
      );
  }
  return {
    changed: changed.length ? `Changed since then: ${namedList(changed)}.` : null,
    removed: removed.length ? `Removed since then: ${namedList(removed)}.` : null
  };
}
