/**
 * Each sort direction, said the way a field of that kind reads (#3116): a text is A to Z, a date earliest or latest
 * first, never "ascending". One vocabulary for a collection's Index settings and for a list's or loop's query, so the
 * same order is never named two ways. `order` is the collection's own order, as its entries list sets it.
 */
export const SORT_DIRECTION_WORDS = {
  text: { asc: 'A to Z', desc: 'Z to A' },
  number: { asc: 'Smallest first', desc: 'Largest first' },
  date: { asc: 'Earliest first', desc: 'Latest first' },
  yesno: { asc: 'No first', desc: 'Yes first' },
  order: { asc: 'As listed', desc: 'Reversed' }
} as const;

export type SortWordsKind = keyof typeof SORT_DIRECTION_WORDS;
