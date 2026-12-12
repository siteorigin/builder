/**
 * The most characters the project keeps for page details and image descriptions. The operation schemas, the
 * engine and the editor's fields all read this one table, so a field shows its limit while the author types,
 * and text over it is refused whole, with a message, wherever it comes from: never cut short.
 */
export const TEXT_LIMITS = {
  pageTitle: 80,
  navLabel: 40,
  seoTitle: 120,
  pageDescription: 320,
  siteDescription: 320,
  /** The site's name, as Site settings and site.update keep it. */
  siteName: 80,
  /** A placed image's description (its alt text). */
  imageAlt: 300,
  /** A library image's suggested description, which a newly placed copy starts from. */
  altSuggestion: 300,
  /** A library file's own notes. */
  assetDescription: 500,
  /** The project brief's description (#518): what the site is and who it is for, in a line or two. */
  projectDescription: 320,
  /** The project brief's working notes. */
  projectNotes: 20000,
  /** The client handover note (#2406): what the author leaves for whoever the project is handed to. */
  handoverNote: 4000,
  /** A project task's title (#1927): one line saying what is left to do. */
  taskTitle: 200,
  /** A project task's note. */
  taskNote: 2000,
  /** An author profile's name (#4325), as a byline shows it. */
  authorName: 80,
  /** An author profile's role: one line, such as "Editor". */
  authorRole: 80,
  /** An author profile's bio, as plain text. */
  authorBio: 2000,
  /** A credit an entry writes out for itself (#4327), such as a guest's name: one line, as a byline shows it. */
  entryCredit: 80,
  /** A collection list's empty-state message (#2870): one line shown in the list's place while its query finds nothing. */
  listEmpty: 300
} as const;

/** Why text over a limit was refused: its length and the limit, for the author and for a model to repair from. */
export function tooLongMessage(length: number, limit: number): string {
  return `${length} characters is longer than the ${limit} allowed.`;
}

/** What a collection entry's text holds: a whole article, so room for a long read of 20,000 words and more, with its pictures. */
export const ENTRY_TEXT_LIMITS = { chars: 150_000, blocks: 2000 } as const;
