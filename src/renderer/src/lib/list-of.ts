/** Names as a sentence lists them: "Home", "Home and About", "Home, About and Contact" (docs/ui-copy.md). */
const format = new Intl.ListFormat('en-GB', { type: 'conjunction' });
export const listOf = (items: readonly string[]): string => format.format(items);
