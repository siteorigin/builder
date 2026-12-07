/**
 * What counts as a WordPress site, in the words every surface that takes one uses (#4201): Import's dialog, Welcome's
 * Start from a WordPress site…, its chooser, its refusals and its drop cue. One place, so they never drift apart.
 */

/** The kinds of file, as a name. */
export const WORDPRESS_SOURCE_NAME = 'A WordPress export, database dump or backup';
/** The kinds of file, as few words as a row under its name has room for (Welcome's Import). */
export const WORDPRESS_SOURCE_SHORT = 'Export, database dump or backup';
/** The kinds of file, in a sentence's middle. */
export const WORDPRESS_SOURCE_KINDS =
  'a WordPress export, a database dump (.sql or .sql.gz), or a Duplicator (.zip or .daf) or All-in-One WP Migration (.wpress) backup';
/** Where to get one, up to what the pictures need. */
export const WORDPRESS_SOURCE_WHERE =
  'In WordPress: Tools → Export; or the site’s database dump (.sql or .sql.gz) from its host or a backup plugin.';
/** How its pictures come with it. */
export const WORDPRESS_SOURCE_PICTURES =
  'For its pictures, put the site’s uploads folder beside it, or an export and its uploads in one ZIP file; or choose a backup that holds them instead: Duplicator’s (.zip or .daf) or All-in-One WP Migration’s (.wpress).';
