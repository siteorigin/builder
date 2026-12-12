import { useEffect, useId, useRef, useState } from 'react';
import type { SiteDoc } from '@shared/types';
import { siteNoindex } from '@shared/seo';
import {
  HOLDING_DEFAULTS,
  HOLDING_MESSAGE_MAX,
  HOLDING_TITLE_MAX,
  hashSitePassword,
  maintenanceSignalNote,
  ownHoldingText,
  PASSWORD_MAX,
  PASSWORD_MIN,
  passwordHostNote,
  shownPageMode,
  SITE_VISIBILITY_LABELS,
  SITE_VISIBILITY_MODES,
  sitePassword,
  siteVisibility,
  visibilityNoindex,
  type SiteVisibilityMode
} from '@shared/site-visibility';
import { ChoiceField, DraftInput, Field, SwitchRow } from '../components/ui';
import { PasswordHostGuides } from '../components/PasswordHostGuides';

/** The section's closed heading: the site's state while it is anything but Public and open to search engines. */
export function siteVisibilityScope(site: SiteDoc): string | undefined {
  const mode = shownPageMode(site);
  if (mode) return SITE_VISIBILITY_LABELS[mode];
  return siteNoindex(site) ? 'Hidden from search engines' : undefined;
}

/** What the switch says under its label while it is on: what it does, and what it never does (keep visitors out). */
export const SITE_NOINDEX_HINT = 'Search engines are asked not to list any page of the site. Anyone with its address can still open it.';
/** What it says while it is off, so the line under it never reads as a request already made. */
export const SITE_NOINDEX_OFF_HINT = 'Turn on to ask search engines not to list any page. Anyone with its address can still open it.';
/** What it says while the site is held: the holding page is all there is to list. */
export const HOLDING_NOINDEX_HINT = 'Search engines are asked not to list the holding page. On by default while visitors see it.';
/** What it says while the site is Password protected: what visitors who give the password see. */
export const PASSWORD_NOINDEX_HINT =
  'Search engines are asked not to list any page of the site. On by default while it is password protected.';
/** What it says while the site is held or locked and the switch has been turned off. */
const HELD_NOINDEX_OFF_HINT = 'Search engines may list the holding page. On by default while visitors see it.';
const PASSWORD_NOINDEX_OFF_HINT = 'Search engines may list the lock page. On by default while the site is password protected.';

/** What each choice of Who can see the site does, said under the choice. */
export const SITE_VISIBILITY_HINTS: Record<SiteVisibilityMode, string> = {
  public: 'Once published, visitors see the whole website.',
  'coming-soon': 'Once published, visitors see one holding page at every address until the site launches. The project keeps every page.',
  maintenance:
    'Once published, visitors see one holding page at every address while the site is being worked on. The project keeps every page.',
  password: 'Once published, visitors see a lock page at every address until they enter the password, then the whole website.'
};

/**
 * Where the author sets the site's password (#2618). It is hashed here (shared/site-visibility.ts hashSitePassword) and
 * only the hash goes into the project; the field is emptied once it is set, and nothing keeps what was typed.
 */
function SitePasswordField({
  isSet,
  node,
  pages,
  onChange,
  opening,
  readOnly
}: {
  isSet: boolean;
  node: boolean;
  /** For password protected pages of a Public site (#5515), not the whole site. */
  pages?: boolean;
  onChange: Props['onChange'];
  opening?: string;
  readOnly?: boolean;
}) {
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
    <Field
      label="Password"
      controlId={`${id}-password`}
      hint={
        short
          ? `At least ${PASSWORD_MIN} characters.`
          : isSet
            ? 'A password is set. Enter a new one to change it.'
            : pages
              ? node
                ? 'No password is set yet: a Node.js server export stops until one is.'
                : 'No password is set yet: the site can’t be published to Cloudflare Pages, or exported for it, until one is.'
              : node
                ? 'No password is set yet: the site can’t be exported until one is.'
                : 'No password is set yet: the site can’t be published to Cloudflare, or exported for Cloudflare Pages, until one is.'
      }
      error={error ?? undefined}
    >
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
          aria-describedby={`${id}-password-note`}
          aria-invalid={error ? true : undefined}
          placeholder={isSet ? '••••••••' : ''}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void save())}
        />
        <button type="button" className="btn" disabled={busy || readOnly || value.length < PASSWORD_MIN} onClick={() => void save()}>
          {isSet ? 'Change' : 'Set password'}
        </button>
      </div>
    </Field>
  );
}

/** `onChange` answers null when the change was refused. `opening`: the project open now; `readOnly`: it can't be changed. */
type Props = {
  site: SiteDoc;
  onChange: (patch: Record<string, unknown>, label: string) => unknown;
  opening?: string;
  readOnly?: boolean;
  /** How many pages and collections ask for the password (#5515): while Public, the password is set here for them. */
  protectedCount?: number;
};

/**
 * Site settings' Site visibility section: who can see the site (shared/site-visibility.ts) and the holding page Coming
 * soon and Maintenance show, then the site-wide Hide from search engines (shared/seo.ts siteNoindex), for a staging
 * site or an intranet (Public's), or the holding modes' own while held (visibilityNoindex). Hiding from search engines asks; it never restricts who can open the site, and the section says
 * so. While the site is held, the switch is the holding modes' own, on by default; Public's is kept for its return.
 */
export function SiteVisibilityFields({ site, onChange, opening, readOnly, protectedCount = 0 }: Props) {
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
          info="Coming soon and Maintenance publish one holding page in place of the site; setting it back to Public brings every page back as it was."
        />
        {/* Public's Hide from search engines is kept apart while the site is held, and the switch below is the holding
            page's own: said here, where the way back to Public is, so the SEO view's warning has a place to land. */}
        {held && !locked && site.noindex === true && (
          <div className="field-hint" data-testid="site-public-noindex-kept">
            Back to Public, the site stays hidden from search engines, as it was set before {SITE_VISIBILITY_LABELS[held]}. Choose Public to
            change it.
          </div>
        )}
      </div>
      {/* Password protected pages of a Public site (#5515) ask for the same password, set here. */}
      {mode === 'public' && protectedCount > 0 && (
        <div className="ss-group" role="group" aria-labelledby="site-page-password" data-testid="site-page-password">
          <div className="ss-group-label" id="site-page-password">
            Password protected pages
          </div>
          <SitePasswordField
            isSet={sitePassword(site) !== null}
            node={site.deployTarget === 'node'}
            pages
            onChange={onChange}
            opening={opening}
            readOnly={readOnly}
          />
          <div className="field-hint" data-testid="site-page-password-note">
            {protectedCount === 1 ? 'One page or collection asks' : `${protectedCount} pages and collections ask`} for this password.{' '}
            {site.deployTarget === 'node'
              ? 'Exported as a Node.js server, the website asks for it before it sends them; the rest of the site stays open.'
              : 'Published to Cloudflare Pages, or exported for Cloudflare Pages and uploaded there, the website’s _worker.js asks for it at their addresses; the rest of the site stays open. Anywhere else a static website is plain files that can’t check a password, so they stay open to anyone with their address.'}
          </div>
        </div>
      )}
      {held && (
        <div className="ss-group" role="group" aria-labelledby="site-holding-page" data-testid="site-holding-page">
          <div className="ss-group-label" id="site-holding-page">
            {locked ? 'Lock page' : 'Holding page'}
          </div>
          {locked && (
            <SitePasswordField
              isSet={sitePassword(site) !== null}
              node={site.deployTarget === 'node'}
              onChange={onChange}
              opening={opening}
              readOnly={readOnly}
            />
          )}
          <Field label="Title" controlId="site-holding-title">
            <DraftInput
              id="site-holding-title"
              limit={HOLDING_TITLE_MAX}
              quietCount
              keep="site:holdingTitle"
              value={own.title}
              placeholder={defaults.title}
              onCommit={(v) => onChange({ holdingTitle: v }, locked ? 'Change the lock page title' : 'Change the holding page title')}
            />
          </Field>
          <Field label="Message" controlId="site-holding-message" hint="A blank line starts a new paragraph.">
            <DraftInput
              id="site-holding-message"
              multiline
              rows={3}
              limit={HOLDING_MESSAGE_MAX}
              keep="site:holdingMessage"
              value={own.message}
              placeholder={defaults.message}
              onCommit={(v) => onChange({ holdingMessage: v }, locked ? 'Change the lock page message' : 'Change the holding page message')}
            />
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
          {/* A site published to Vercel or Netlify is protected there (#2620). */}
          {locked && <PasswordHostGuides hosts={['vercel', 'netlify']} />}
        </div>
      )}
      {/* The row takes focus for a destination while the switch is held (a project open read-only), so a way here from
          the SEO view still lands on it (lib/site-settings SITE_SECTION_CONTROLS). */}
      <div id="site-noindex-row" tabIndex={-1}>
        <SwitchRow
          id="site-noindex"
          checked={on}
          onChange={(v) => onChange({ noindex: v }, v ? 'Hide the site from search engines' : 'Let search engines list the site')}
          label="Hide from search engines"
          hint={
            locked
              ? on
                ? PASSWORD_NOINDEX_HINT
                : PASSWORD_NOINDEX_OFF_HINT
              : held
                ? on
                  ? HOLDING_NOINDEX_HINT
                  : HELD_NOINDEX_OFF_HINT
                : on
                  ? SITE_NOINDEX_HINT
                  : SITE_NOINDEX_OFF_HINT
          }
          infoLabel="Hide from search engines"
          info="The sitemap, llms.txt and Markdown copies are left out too. Files such as PDFs are covered on hosts that read _headers or vercel.json; a Node.js server needs that header set at the server or proxy. It never keeps anyone out: choose Password protected, or limit who can reach it at your host or on your network."
        />
      </div>
    </>
  );
}
