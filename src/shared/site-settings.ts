/**
 * The Site settings workspace's groups and the site fields each holds (#2894), as the editor, the AI's result cards and
 * the live session's guests all read them.
 */
import type { SiteDetailsField } from './api';

/** The site settings in the Site details group. */
export const SITE_DETAILS_FIELDS: readonly SiteDetailsField[] = ['name', 'description', 'baseUrl', 'language', 'direction', 'languageSwitcher', 'languageSelector', 'favicon', 'socialImage', 'identity', 'publisherUrl', 'logo', 'sameAs'];

const DETAILS: ReadonlySet<string> = new Set(SITE_DETAILS_FIELDS);
/** Whether a site field is one of Site details'. */
export const isSiteDetailsField = (field: string): field is SiteDetailsField => DETAILS.has(field);
