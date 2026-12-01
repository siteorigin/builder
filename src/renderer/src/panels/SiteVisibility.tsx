import type { SiteDoc } from '@shared/types';
import { siteNoindex } from '@shared/seo';
import { HOLDING_DEFAULTS, HOLDING_MESSAGE_MAX, HOLDING_TITLE_MAX, holdingMode, maintenanceSignalNote, ownHoldingText, SITE_VISIBILITY_LABELS, SITE_VISIBILITY_MODES, siteVisibility, visibilityNoindex, type SiteVisibilityMode } from '@shared/site-visibility';
import { ChoiceField, DraftInput, Field, SwitchRow } from '../components/ui';

/** The section's closed heading: the site's state while it is anything but Public and open to search engines. */
export function siteVisibilityScope(site: SiteDoc): string | undefined {
  const mode = holdingMode(site);
  if (mode) return SITE_VISIBILITY_LABELS[mode];
  return siteNoindex(site) ? 'Hidden from search engines' : undefined;
}

/** What the switch says under its label: what it does, and what it never does (keep visitors out). */
export const SITE_NOINDEX_HINT = 'Search engines are asked not to list any page of the site. Anyone with its address can still open it.';
/** What it says while the site is held: the holding page is all there is to list. */
export const HOLDING_NOINDEX_HINT = 'Search engines are asked not to list the holding page. On by default while visitors see it.';

/** What each choice of Who can see the site does, said under the choice. */
export const SITE_VISIBILITY_HINTS: Record<SiteVisibilityMode, string> = {
  public: 'Visitors see the whole website.',
  'coming-soon': 'Visitors see one holding page at every address until the site launches. The project keeps every page.',
  maintenance: 'Visitors see one holding page at every address while the site is being worked on. The project keeps every page.'
};

/**
 * Site styles' Site visibility section: who can see the site (shared/site-visibility.ts) and the holding page Coming
 * soon and Maintenance show, then the site-wide Hide from search engines (shared/seo.ts siteNoindex), for a staging
 * site or an intranet (Public's), or the holding modes' own while held (visibilityNoindex). Hiding from search engines asks; it never restricts who can open the site, and the section says
 * so. While the site is held, the switch is the holding modes' own, on by default; Public's is kept for its return.
 */
export function SiteVisibilityFields({ site, onChange }: { site: SiteDoc; onChange: (patch: Record<string, unknown>, label: string) => unknown }) {
  const mode = siteVisibility(site);
  const held = holdingMode(site);
  const on = visibilityNoindex(site);
  const own = ownHoldingText(site);
  // The placeholders show the defaults of the mode shown, or Coming soon's while the site is Public.
  const defaults = HOLDING_DEFAULTS[held ?? 'coming-soon'];
  // In Maintenance, whether search engines are told the site is coming back (HTTP 503, #2617) where it is delivered.
  const signal = maintenanceSignalNote(site);
  return (
    <>
      <div id="site-visibility-mode">
        <ChoiceField
          label="Who can see the site"
          full
          value={mode}
          options={SITE_VISIBILITY_MODES.map((m) => ({ value: m, label: SITE_VISIBILITY_LABELS[m] }))}
          onChange={(v) => onChange({ visibility: v }, v === 'public' ? 'Make the site public' : `Turn on ${SITE_VISIBILITY_LABELS[v]}`)}
          hint={SITE_VISIBILITY_HINTS[mode]}
          info="Coming soon and Maintenance both show the holding page below, drawn in the site’s own styles with its logo. The exported or published website holds only that page: every other page, post, archive, feed, search index and Markdown copy is left out, so no other address answers. Search engines are asked not to list it unless you turn that off. Set it back to Public and the next export or publish brings the whole website back, with each page’s own search settings as they were."
        />
      </div>
      {held && (
        <div className="ss-group" role="group" aria-labelledby="site-holding-page" data-testid="site-holding-page">
          <div className="ss-group-label" id="site-holding-page">
            Holding page
          </div>
          <Field label="Title" controlId="site-holding-title">
            <DraftInput id="site-holding-title" limit={HOLDING_TITLE_MAX} quietCount keep="site:holdingTitle" value={own.title} placeholder={defaults.title} onCommit={(v) => onChange({ holdingTitle: v }, 'Change the holding page title')} />
          </Field>
          <Field label="Message" controlId="site-holding-message" hint="A blank line starts a new paragraph.">
            <DraftInput id="site-holding-message" multiline rows={3} limit={HOLDING_MESSAGE_MAX} keep="site:holdingMessage" value={own.message} placeholder={defaults.message} onCommit={(v) => onChange({ holdingMessage: v }, 'Change the holding page message')} />
          </Field>
          {signal && (
            <div className="field-hint" data-testid="site-maintenance-signal">
              {signal}
            </div>
          )}
        </div>
      )}
      <SwitchRow
        id="site-noindex"
        checked={on}
        onChange={(v) => onChange({ noindex: v }, v ? 'Hide the site from search engines' : 'Let search engines list the site')}
        label="Hide from search engines"
        hint={held ? HOLDING_NOINDEX_HINT : SITE_NOINDEX_HINT}
        infoLabel="Hide from search engines"
        info="Every page, entry and archive asks search engines not to list it, and the sitemap, llms.txt, llms-full.txt and Markdown copies are left out. On a static host that reads _headers or vercel.json, files such as PDFs are covered too; a Node.js server needs that header set at the server or proxy. Crawlers keeps its rules: crawlers it lets in read this, and any it keeps out can’t. Each page’s own Hide from search engines setting is kept for when this is turned off. Public and the holding modes each keep their own setting. This doesn’t keep anyone out: for a private site, such as an intranet, limit who can reach it at your host or on your network."
      />
    </>
  );
}
