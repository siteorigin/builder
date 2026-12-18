/**
 * A person's initials, one or two, as the editor marks someone with no picture: the first letter of their first word
 * and of their last ("Maria-Christina Vandenberghe-Okonkwo" is MO, "Jo" is J), in capitals. Words are split at spaces
 * and hyphens; '' for a name with no letter to take.
 */
export function initialsOf(name: string): string {
  const words = name
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean);
  const letters = words.length > 1 ? [words[0], words.at(-1)!] : words;
  return letters
    .map((w) => [...w][0] ?? '')
    .join('')
    .toUpperCase();
}
