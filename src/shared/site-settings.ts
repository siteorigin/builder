/**
 * The Site settings workspace's groups and the site fields each holds (#2894), as the editor, the AI's result cards and
 * the live session's guests all read them.
 */
import type { SiteDetailsField, SiteSettingsGroup, SiteSettingsSection } from './api';

/** The site settings in the Site details group. */
export const SITE_DETAILS_FIELDS: readonly SiteDetailsField[] = [
  'name',
  'description',
  'siteText',
  'baseUrl',
  'language',
  'direction',
  'languageSwitcher',
  'languageSelector',
  'favicon',
  'socialImage',
  'identity',
  'publisherUrl',
  'logo',
  'sameAs'
];

const DETAILS: ReadonlySet<string> = new Set(SITE_DETAILS_FIELDS);
/** Whether a site field is one of Site details'. */
export const isSiteDetailsField = (field: string): field is SiteDetailsField => DETAILS.has(field);

/**
 * The kinds of group, in the order the list shows them (#3630): what visitors meet on the website, the project's own
 * private settings, the services and code added to the site, and what Developer mode adds.
 */
export type SiteSettingsKind = 'website' | 'project' | 'services' | 'developer';

/** The heading each kind takes in the list, once more than one kind is offered. */
export const SITE_SETTINGS_KIND_NAMES: Record<SiteSettingsKind, string> = {
  website: 'Website',
  project: 'Project only',
  services: 'Services and code',
  developer: 'Developer'
};

/**
 * The groups of the Site settings workspace in the order its list shows them (#2896), each with its kind (#3630), what it
 * holds in a few words (the row's tooltip), and the collapsible sections it holds, in order. Site details' fields and
 * Project's (#2897) are not sections: they are always shown. The groups that come and go (Shopify for a guest,
 * Deployment with Developer mode) are last, so the rest keep their places.
 */
export const SITE_SETTINGS_GROUP_LIST: ReadonlyArray<{
  id: SiteSettingsGroup;
  kind: SiteSettingsKind;
  label: string;
  description: string;
  sections: readonly SiteSettingsSection[];
}> = [
  { id: 'details', kind: 'website', label: 'Site details', description: 'Name, address, language, favicon and publisher', sections: [] },
  {
    id: 'visibility',
    kind: 'website',
    label: 'Visibility',
    description: 'Who can see the site, holding and password pages, search engines and AI agents',
    sections: ['site-visibility', 'site-crawlers', 'site-agents', 'site-verification']
  },
  {
    id: 'search',
    kind: 'website',
    label: 'Site search',
    description: 'The search box visitors use on the website',
    sections: ['site-search']
  },
  {
    id: 'redirects',
    kind: 'website',
    label: 'Redirects',
    description: 'Old addresses, and where they send visitors now',
    sections: ['site-redirects']
  },
  {
    id: 'text',
    kind: 'website',
    label: 'Visitor text and not-found page',
    description: 'The words the website says for itself, and its not-found page',
    sections: ['site-visitor-text', 'site-not-found']
  },
  {
    id: 'project',
    kind: 'project',
    label: 'Project',
    description: 'The brief, client handover and design lock, never part of the website',
    sections: []
  },
  {
    id: 'code',
    kind: 'services',
    label: 'Integrations and code',
    description: 'Analytics, cookie consent and custom code',
    sections: ['site-integrations', 'site-code']
  },
  {
    id: 'commerce',
    kind: 'services',
    label: 'Shopify store',
    description: 'The store the website sells from, and its checkout',
    sections: ['site-shopify']
  },
  {
    id: 'deployment',
    kind: 'developer',
    label: 'Deployment and API endpoints',
    description: 'How the website is built, and the endpoints it answers to',
    sections: ['site-deployment', 'site-endpoints']
  }
];

/** Deployment and API endpoints while its endpoints wait for Developer mode (a Node.js or Shopify site): Deployment alone. */
export const SITE_DEPLOYMENT_ALONE = { label: 'Deployment', description: 'How the website is built to be published' } as const;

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

const SECTION_GROUP = new Map<SiteSettingsSection, SiteSettingsGroup>(
  SITE_SETTINGS_GROUP_LIST.flatMap((g) => g.sections.map((s) => [s, g.id] as const))
);
/** The group a section is in. */
export const siteSettingsGroupOf = (section: SiteSettingsSection): SiteSettingsGroup => SECTION_GROUP.get(section) ?? 'details';
