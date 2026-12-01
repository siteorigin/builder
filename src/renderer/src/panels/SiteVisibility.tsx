import { useEffect, useId, useRef, useState } from 'react';
import type { SiteDoc } from '@shared/types';
import { siteNoindex } from '@shared/seo';
import { HOLDING_DEFAULTS, HOLDING_MESSAGE_MAX, HOLDING_TITLE_MAX, hashSitePassword, maintenanceSignalNote, ownHoldingText, PASSWORD_MAX, PASSWORD_MIN, passwordHostNote, passwordLeftToHost, shownPageMode, SITE_VISIBILITY_LABELS, SITE_VISIBILITY_MODES, sitePassword, siteVisibility, visibilityNoindex, type SiteVisibilityMode } from '@shared/site-visibility';
import { ChoiceField, DraftInput, Field, SwitchRow } from '../components/ui';
import { PasswordHostGuides } from '../components/PasswordHostGuides';

/** The section's closed heading: the site's state while it is anything but Public and open to search engines. */
export function siteVisibilityScope(site: SiteDoc): string | undefined {
  const mode = shownPageMode(site);
  if (mode) return SITE_VISIBILITY_LABELS[mode];
  return siteNoindex(site) ? 'Hidden from search engines' : undefined;
}

/** What the switch says under its label: what it does, and what it never does (keep visitors out). */
export const SITE_NOINDEX_HINT = 'Search engines are asked not to list any page of the site. Anyone with its address can still open it.';
/** What it says while the site is held: the holding page is all there is to list. */
export const HOLDING_NOINDEX_HINT = 'Search engines are asked not to list the holding page. On by default while visitors see it.';
/** What it says while the site is Password protected: what visitors who give the password see. */
export const PASSWORD_NOINDEX_HINT = 'Search engines are asked not to list any page of the site. On by default while it is password protected.';

/** What each choice of Who can see the site does, said under the choice. */
export const SITE_VISIBILITY_HINTS: Record<SiteVisibilityMode, string> = {
  public: 'Visitors see the whole website.',
  'coming-soon': 'Visitors see one holding page at every address until the site launches. The project keeps every page.',
  maintenance: 'Visitors see one holding page at every address while the site is being worked on. The project keeps every page.',
  password: 'Visitors see a lock page at every address until they enter the password, then the whole website.'
};

/** What Password protected does for a static website whose host checks the password (#2620). */
export const HOST_PASSWORD_HINT = 'Your host asks visitors for its password before it shows the website. The website’s own files check none.';

/**
 * Where the author sets the site's password (#2618). It is hashed here (shared/site-visibility.ts hashSitePassword) and
 * only the hash goes into the project; the field is emptied once it is set, and nothing keeps what was typed.
 */
function SitePasswordField({ isSet, onChange, opening, readOnly }: { isSet: boolean; onChange: Props['onChange']; opening?: string; readOnly?: boolean }) {
  const id = useId();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The project open now: a password typed in one is never set on the next, however long hashing takes.
  const openNow = useRef(opening);
  useEffect(() => {
    openNow.current = opening;
    setValue('');
    setError(null);
  }, [opening]);
  // Nor once the field has gone: another project may be open by the time hashing ends.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const short = value.length > 0 && value.length < PASSWORD_MIN;
  const save = async () => {
    if (busy || readOnly || value.length < PASSWORD_MIN || value.length > PASSWORD_MAX) return;
    const started = openNow.current;
    setBusy(true);
    setError(null);
    try {
      const record = await hashSitePassword(value);
      if (gone.current || openNow.current !== started) return;
      // Emptied only once the project has it; a refused change keeps what was typed, saying so.
      const done = await onChange({ password: record }, isSet ? 'Change the site password' : 'Set the site password');
      if (gone.current || openNow.current !== started) return;
      if (done === null) setError('The password couldn’t be set. Try again.');
      else setValue('');
    } catch {
      setError('The password couldn’t be set. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Field label="Password" controlId={`${id}-password`} hint={short ? `At least ${PASSWORD_MIN} characters.` : isSet ? 'A password is set. Enter a new one to change it.' : 'No password is set yet: the site can’t be exported until one is.'} error={error ?? undefined}>
      <div className="ss-password-row" data-testid="site-password">
        <input
          id={`${id}-password`}
          className="input"
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          maxLength={PASSWORD_MAX}
          value={value}
          disabled={readOnly}
          placeholder={isSet ? '••••••••' : ''}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void save())}
        />
        <button type="button" className="btn btn-sm" disabled={busy || readOnly || value.length < PASSWORD_MIN} onClick={() => void save()}>
          {isSet ? 'Change' : 'Set password'}
        </button>
      </div>
    </Field>
  );
}

/** `onChange` answers null when the change was refused. `opening`: the project open now; `readOnly`: it can't be changed. */
type Props = { site: SiteDoc; onChange: (patch: Record<string, unknown>, label: string) => unknown; opening?: string; readOnly?: boolean };

/**
 * Site settings' Site visibility section: who can see the site (shared/site-visibility.ts) and the holding page Coming
 * soon and Maintenance show, then the site-wide Hide from search engines (shared/seo.ts siteNoindex), for a staging
 * site or an intranet (Public's), or the holding modes' own while held (visibilityNoindex). Hiding from search engines asks; it never restricts who can open the site, and the section says
 * so. While the site is held, the switch is the holding modes' own, on by default; Public's is kept for its return.
 */
export function SiteVisibilityFields({ site, onChange, opening, readOnly }: Props) {
  const mode = siteVisibility(site);
  // The mode whose page the title and message write: the holding page, or the lock page while Password protected.
  const held = shownPageMode(site);
  const locked = held === 'password';
  const on = visibilityNoindex(site);
  const own = ownHoldingText(site);
  // The placeholders show the defaults of the mode shown, or Coming soon's while the site is Public.
  const defaults = HOLDING_DEFAULTS[held ?? 'coming-soon'];
  // In Maintenance, whether search engines are told the site is coming back (HTTP 503, #2617) where it is delivered.
  const signal = maintenanceSignalNote(site);
  // Password protected (#2618): where the password is checked, by how the site is built.
  const passwordNote = passwordHostNote(site);
  // A static website written for another host than Cloudflare (#2620): the host's steps, with no password or lock page
  // of the site's own.
  const atHost = passwordLeftToHost(site);
  return (
    <>
      <div id="site-visibility-mode">
        <ChoiceField
          label="Who can see the site"
          full
          value={mode}
          options={SITE_VISIBILITY_MODES.map((m) => ({ value: m, label: SITE_VISIBILITY_LABELS[m] }))}
          onChange={(v) => onChange({ visibility: v }, v === 'public' ? 'Make the site public' : `Turn on ${SITE_VISIBILITY_LABELS[v]}`)}
          hint={atHost ? HOST_PASSWORD_HINT : SITE_VISIBILITY_HINTS[mode]}
          info="Coming soon and Maintenance both show the holding page below, drawn in the site’s own styles with its logo. The exported or published website holds only that page: every other page, post, archive, feed, search index and Markdown copy is left out, so no other address answers. Password protected keeps the whole website, and asks every visitor for the password before it sends any page or file, on a Node.js server or on Cloudflare Pages and Workers. A static website written for another host, or one published to Vercel or Netlify, relies on the host’s own password protection instead. Search engines are asked not to list the site in these modes unless you turn that off. Set it back to Public and the next export or publish brings the whole website back, with each page’s own search settings as they were."
        />
      </div>
      {atHost && (
        <div className="ss-group" role="group" aria-labelledby="site-host-password" data-testid="site-host-password">
          <div className="ss-group-label" id="site-host-password">
            Password protection at your host
          </div>
          <div className="field-hint" data-testid="site-password-note">
            {passwordNote}
          </div>
          <PasswordHostGuides hosts={['vercel', 'netlify']} />
        </div>
      )}
      {held && !atHost && (
        <div className="ss-group" role="group" aria-labelledby="site-holding-page" data-testid="site-holding-page">
          <div className="ss-group-label" id="site-holding-page">
            {locked ? 'Lock page' : 'Holding page'}
          </div>
          {locked && <SitePasswordField isSet={sitePassword(site) !== null} onChange={onChange} opening={opening} readOnly={readOnly} />}
          <Field label="Title" controlId="site-holding-title">
            <DraftInput id="site-holding-title" limit={HOLDING_TITLE_MAX} quietCount keep="site:holdingTitle" value={own.title} placeholder={defaults.title} onCommit={(v) => onChange({ holdingTitle: v }, locked ? 'Change the lock page title' : 'Change the holding page title')} />
          </Field>
          <Field label="Message" controlId="site-holding-message" hint="A blank line starts a new paragraph.">
            <DraftInput id="site-holding-message" multiline rows={3} limit={HOLDING_MESSAGE_MAX} keep="site:holdingMessage" value={own.message} placeholder={defaults.message} onCommit={(v) => onChange({ holdingMessage: v }, locked ? 'Change the lock page message' : 'Change the holding page message')} />
          </Field>
          {signal && (
            <div className="field-hint" data-testid="site-maintenance-signal">
              {signal}
            </div>
          )}
          {passwordNote && (
            <div className="field-hint" data-testid="site-password-note">
              {passwordNote}
            </div>
          )}
          {/* A full site published to Vercel or Netlify is protected there (#2620). */}
          {locked && site.deployTarget === 'node' && <PasswordHostGuides hosts={['vercel', 'netlify']} />}
        </div>
      )}
      <SwitchRow
        id="site-noindex"
        checked={on}
        onChange={(v) => onChange({ noindex: v }, v ? 'Hide the site from search engines' : 'Let search engines list the site')}
        label="Hide from search engines"
        hint={locked ? PASSWORD_NOINDEX_HINT : held ? HOLDING_NOINDEX_HINT : SITE_NOINDEX_HINT}
        infoLabel="Hide from search engines"
        info="Every page, entry and archive asks search engines not to list it, and the sitemap, llms.txt, llms-full.txt and Markdown copies are left out. On a static host that reads _headers or vercel.json, files such as PDFs are covered too; a Node.js server needs that header set at the server or proxy. Crawlers keeps its rules: crawlers it lets in read this, and any it keeps out can’t. Each page’s own Hide from search engines setting is kept for when this is turned off. Public and the holding modes each keep their own setting. This doesn’t keep anyone out: for a private site, such as an intranet, limit who can reach it at your host or on your network."
      />
    </>
  );
}
