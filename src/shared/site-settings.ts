/**
 * The Site settings workspace's groups and the site fields each holds (#2894), as the editor, the AI's result cards and
 * the live session's guests all read them.
 */
import type { SiteDetailsField, SiteSettingsGroup, SiteSettingsSection } from './api';

/** The site settings in the Site details group. */
export const SITE_DETAILS_FIELDS: readonly SiteDetailsField[] = ['name', 'description', 'siteText', 'baseUrl', 'language', 'direction', 'languageSwitcher', 'languageSelector', 'favicon', 'socialImage', 'identity', 'publisherUrl', 'logo', 'sameAs'];

const DETAILS: ReadonlySet<string> = new Set(SITE_DETAILS_FIELDS);
/** Whether a site field is one of Site details'. */
export const isSiteDetailsField = (field: string): field is SiteDetailsField => DETAILS.has(field);

/**
 * The groups of the Site settings workspace in the order its list shows them (#2896), each with the collapsible sections it
 * holds, in order. Site details' fields and Project's (#2897) are not sections: they are always shown.
 */
export const SITE_SETTINGS_GROUP_LIST: ReadonlyArray<{ id: SiteSettingsGroup; label: string; description: string; sections: readonly SiteSettingsSection[] }> = [
  { id: 'details', label: 'Site details', description: 'Name, address, language, images and publisher', sections: [] },
  { id: 'project', label: 'Project', description: 'Private brief, client handover and design lock', sections: [] },
  { id: 'visibility', label: 'Search visibility', description: 'Who can see the site, search engines and AI agents', sections: ['site-visibility', 'site-crawlers', 'site-agents', 'site-verification'] },
  { id: 'search', label: 'Site search', description: 'The search box on the website', sections: ['site-search'] },
  { id: 'redirects', label: 'Redirects', description: 'Old addresses that lead to new ones', sections: ['site-redirects'] },
  { id: 'code', label: 'Integrations and code', description: 'Analytics, consent banner and custom code', sections: ['site-integrations', 'site-code'] },
  { id: 'commerce', label: 'Shopify store', description: 'The store the site sells from, and its checkout', sections: ['site-shopify'] },
  { id: 'deployment', label: 'Deployment and API endpoints', description: 'How the website is built, and its server endpoints', sections: ['site-deployment', 'site-endpoints'] },
  { id: 'text', label: 'Visitor text and not-found page', description: 'Wording visitors read, and the not‑found page', sections: ['site-visitor-text', 'site-not-found'] }
];

/** What each section is called, as its heading and the command menu say it. */
export const SITE_SETTINGS_SECTION_NAMES: Record<SiteSettingsSection, string> = {
  'site-visibility': 'Site visibility',
  'site-crawlers': 'Crawlers',
  'site-agents': 'AI agents',
  'site-verification': 'Search engine verification',
  'site-search': 'Site search',
  'site-redirects': 'Redirects',
  'site-integrations': 'Integrations',
  'site-code': 'Custom code',
  'site-shopify': 'Shopify',
  'site-deployment': 'Deployment',
  'site-endpoints': 'API endpoints',
  'site-visitor-text': 'Visitor text',
  'site-not-found': 'Not-found page'
};

const SECTION_GROUP = new Map<SiteSettingsSection, SiteSettingsGroup>(SITE_SETTINGS_GROUP_LIST.flatMap((g) => g.sections.map((s) => [s, g.id] as const)));
/** The group a section is in. */
export const siteSettingsGroupOf = (section: SiteSettingsSection): SiteSettingsGroup => SECTION_GROUP.get(section) ?? 'details';
