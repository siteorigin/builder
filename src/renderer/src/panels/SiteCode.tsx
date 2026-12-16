import { Braces, Check, CodeXml, ExternalLink, Plus, Search } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { SiteDoc } from '@shared/types';
import {
  GLOBAL_CSS_MAX,
  globalCssProblem,
  hasCode,
  HEAD_CODE_MAX,
  headCodeByConsent,
  headCodeProblem,
  siteHeadCode,
  type CodeProblem
} from '@shared/site-code';
import {
  addedIntegrations,
  asksConsent,
  INTEGRATION_CATEGORIES,
  INTEGRATIONS,
  integrationFacts,
  integrationFieldProblem,
  integrationMatches,
  integrationProblem,
  integrationSettings,
  integrationsPlacement,
  PURPOSE_NAMES,
  integrationPurpose,
  purposeIntegrations,
  runsAdvertising,
  setsCookies,
  usableIntegrations,
  type ConsentPurpose,
  type Integration,
  type IntegrationCategory,
  type IntegrationField,
  type IntegrationId
} from '@shared/integrations';
import {
  readVerification,
  VERIFICATION_INPUT_MAX,
  VERIFICATION_SERVICES,
  verificationCode,
  verificationProblem,
  verificationSet,
  type VerificationService
} from '@shared/site-verification';
import { customCssField, htmlField } from '../components/CodePaint';
import {
  ChoiceField,
  DraftInput,
  Facts,
  Field,
  goToCode,
  Segmented,
  SwitchRow,
  useLockedFields,
  type DraftProblem
} from '../components/ui';
import { DisclosureMark } from '../components/Disclosure';
import type { SiteSettingsSection } from '@shared/api';
import { revealSiteSection } from '../lib/site-settings';
import { api, setState } from '../store';

/**
 * What the Integrations section's closed heading says: how many are added, and whether visitors are asked first.
 * `turnstile`: a form on the website shows Cloudflare Turnstile's check, which waits for consent too; `widgets`: the
 * sites its embedded widgets load scripts from (#5511), `bookings` the sites its booking calendars load from (#5769),
 * and `comments` the providers its entries' comments come from (#5779), which wait as well.
 */
export function integrationsScope(
  site: SiteDoc,
  turnstile = false,
  widgets: readonly string[] = [],
  bookings: readonly string[] = [],
  comments: readonly string[] = []
): string | undefined {
  // Named while one or two are added, so the closed heading says which; counted past that.
  const names = addedIntegrations(site).map((id) => INTEGRATIONS.find((i) => i.id === id)?.name ?? id);
  const added = names.length > 2 ? `${names.length} added` : names.join(' and ');
  // Consent is said as what visitors meet: a banner only once something waits for it.
  const consent = asksConsent(site)
    ? Object.values(waitingFor(site, turnstile, widgets, bookings, comments)).flat().length
      ? 'asks for consent'
      : 'consent on, nothing waiting'
    : '';
  return [added, consent].filter(Boolean).join(', ') || undefined;
}

/**
 * What waits for a visitor's yes to each purpose on a site that asks (generator/privacy-consent.ts): for Analytics, the
 * integrations that run but the advertising ones, the forms' Turnstile check, the embedded widgets, booking calendars
 * and comments, then what the head code holds back; for Marketing, the advertising integrations.
 */
function waitingFor(
  site: SiteDoc,
  turnstile: boolean,
  widgets: readonly string[] = [],
  bookings: readonly string[] = [],
  comments: readonly string[] = []
): Record<ConsentPurpose, string[]> {
  const services = (purpose: ConsentPurpose) =>
    usableIntegrations(purposeIntegrations(site, purpose)).map(({ integration }) => integration.name);
  const analytics = [
    ...services('analytics'),
    ...(turnstile ? ['Cloudflare Turnstile in your forms'] : []),
    ...(widgets.length ? [`embedded widgets from ${listed([...widgets])}`] : []),
    ...(bookings.length ? [`booking calendars from ${listed([...bookings])}`] : []),
    ...(comments.length ? [`comments from ${listed([...comments])}`] : [])
  ];
  if (headCodeByConsent(siteHeadCode(site)).waits) analytics.push('your head code’s scripts and outside resources');
  return { analytics, marketing: services('marketing') };
}

/** What the consent switch says waits (waitingFor): by the purpose visitors accept, once they answer Marketing apart. */
function waitsHint({ analytics, marketing }: Record<ConsentPurpose, string[]>): string {
  if (!marketing.length)
    return analytics.length
      ? `Waits until a visitor accepts: ${listed(analytics)}.`
      : 'Nothing here waits for consent yet, so visitors are not asked.';
  return [
    ...(analytics.length ? [`Waits until a visitor accepts ${PURPOSE_NAMES.analytics}: ${listed(analytics)}.`] : []),
    `Waits until a visitor accepts ${PURPOSE_NAMES.marketing}: ${listed(marketing)}.`
  ].join(' ');
}

const NO_WIDGETS: readonly string[] = [];
const listed = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** What the Search engine verification section's closed heading says: which services have a code, or nothing. */
export function verificationScope(site: SiteDoc): string | undefined {
  const set = verificationSet(site).map((id) => VERIFICATION_SERVICES.find((s) => s.id === id)!.short);
  return set.length ? set.join(' and ') : undefined;
}

/** What the Custom code section's closed heading says: which of the two the site has, or nothing while neither. */
export function siteCodeScope(site: SiteDoc): string | undefined {
  const head = hasCode(site.headCode);
  const css = hasCode(site.globalCss);
  return head && css ? 'Head code and CSS' : head ? 'Head code' : css ? 'CSS' : undefined;
}

/** A problem a code check found, as a field shows it: where first (a jump to it), then what. */
type CodeDraftProblem = DraftProblem & { at?: { line: number; column: number }; reason?: string };
const asDraftProblem = (p: CodeProblem | null): CodeDraftProblem | null =>
  p ? { message: `Line ${p.line}, column ${p.column}: ${p.message}`, at: { line: p.line, column: p.column }, reason: p.message } : null;

const revealSection = (id: SiteSettingsSection) => () => revealSiteSection(id);

/**
 * A field of code, checked as it is left and again as a refused draft is corrected. Code it refuses stays in the field
 * as an unsaved draft with the reason, the saved code still in use, until it is corrected or put back (Escape). Saved
 * code a hand edit left unusable is pointed out the same way, as what the website is built without. The reason starts
 * with where the problem is, a jump to that line and column, and the line is marked in the field's gutter. `language`
 * is named beside the label (and describes the field) and highlighted as typed; `example`, what such code looks like, sits under the field
 * while it can be changed.
 */
function CodeField({
  id,
  label,
  language,
  info,
  example,
  value: saved,
  check,
  limit,
  rows,
  keep,
  section,
  readOnly,
  describedBy,
  onCommit
}: {
  id: string;
  label: string;
  language: 'HTML' | 'CSS';
  info: ReactNode;
  example: ReactNode;
  value: unknown;
  check: (v: string) => CodeProblem | null;
  limit: number;
  rows: number;
  keep: string;
  section: SiteSettingsSection;
  readOnly?: boolean;
  describedBy?: string;
  onCommit: (v: string) => unknown;
}) {
  const value = typeof saved === 'string' ? saved : '';
  const [problem, setProblem] = useState<CodeDraftProblem | null>(null);
  const [dirty, setDirty] = useState(false);
  const input = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  // What is wrong with the saved code describes the field only while it shows that code.
  const savedProblem: CodeDraftProblem | null =
    !dirty && typeof saved === 'string'
      ? hasCode(saved)
        ? asDraftProblem(check(saved))
        : null
      : !dirty && saved !== undefined
        ? { message: 'What is saved here is not text.', reason: 'What is saved here is not text.' }
        : null;
  const shown = problem ?? savedProblem;
  const at = shown?.at;
  // Whether the website still has code of its own here while a draft is refused: saved code it can use.
  const savedUsable = useMemo(() => hasCode(value) && !check(value), [value, check]);
  // A refusal is said once as it comes, and again only when it moves to another line, never as each correction changes
  // its wording: the reason under the field (its description) keeps up with the draft.
  const [said, setSaid] = useState('');
  useEffect(
    () =>
      setSaid((was) => {
        if (!problem) return '';
        const line = problem.at ? `Line ${problem.at.line},` : '';
        return was && line && was.startsWith(line) ? was : `${problem.message} Not saved.`;
      }),
    [problem]
  );
  const error = shown && (
    <span>
      {at && (
        <>
          <button
            type="button"
            className="code-jump"
            onClick={() => goToCode(input.current as HTMLTextAreaElement | null, at.line, at.column)}
          >
            Line {at.line}, column {at.column}
          </button>
          {': '}
        </>
      )}
      {shown.reason ?? shown.message}
      <span className="field-saved site-code-saved">
        {problem
          ? savedUsable
            ? 'Not saved: the website keeps the code saved before.'
            : hasCode(value)
              ? 'Not saved, and the code saved before has a problem too: the website is built without it.'
              : 'Not saved.'
          : 'The website is built without it until it is corrected.'}
        {problem && !readOnly && ' Esc in the field discards this draft.'}
      </span>
    </span>
  );
  return (
    <>
      <Field
        label={label}
        info={info}
        extra={
          <span className="code-lang" id={`${id}-lang`}>
            {language === 'CSS' ? <Braces aria-hidden="true" /> : <CodeXml aria-hidden="true" />}
            {language}
          </span>
        }
        error={error}
        hint={readOnly ? undefined : <span className="code-example">{example}</span>}
      >
        <DraftInput
          id={id}
          code={{ line: at?.line, support: language === 'CSS' ? customCssField : htmlField }}
          multiline
          rows={rows}
          limit={limit}
          keep={keep}
          value={value}
          readOnly={readOnly}
          aria-describedby={[describedBy, `${id}-lang`].filter(Boolean).join(' ')}
          inputRef={input}
          check={(v) => asDraftProblem(check(v))}
          onProblem={(p) => setProblem(p as CodeDraftProblem | null)}
          onDirty={setDirty}
          reveal={revealSection(section)}
          onCommit={onCommit}
        />
      </Field>
      <span className="sr-only" role="alert">
        {said}
      </span>
    </>
  );
}

/**
 * Site settings' Custom code section: the site's own markup for every page's <head>, and its own stylesheet
 * (shared/site-code.ts). Both are code the author writes by hand, so they change in Developer mode alone; without
 * it, what the site has is shown to read.
 */
export function SiteCodeFields({
  site,
  developer,
  onChange
}: {
  site: SiteDoc;
  developer: boolean;
  onChange: (patch: Record<string, unknown>) => unknown;
}) {
  const has = hasCode(site.headCode) || hasCode(site.globalCss);
  if (!developer && !has)
    return (
      <p className="site-code-note">
        Turn on Developer mode to add head code or CSS of your own.{' '}
        <button type="button" className="link-btn" onClick={openDeveloperMode}>
          Open App settings
        </button>
      </p>
    );
  return (
    <>
      {!developer && (
        <p className="site-code-note" id="site-code-locked">
          Turn on Developer mode to edit this code.{' '}
          <button type="button" className="link-btn" onClick={openDeveloperMode}>
            Open App settings
          </button>
        </p>
      )}
      <CodeField
        id="site-head-code"
        label="Head code"
        language="HTML"
        info="Added to the <head> of every published page, never in the editor, so your own visits are never counted. A <noscript> fallback with an image or frame goes at the start of each page’s body instead. While the site asks for consent, its scripts and outside resources wait until visitors accept, and its <noscript> fallbacks with more than <meta> in them are left out. Verification codes go in Search engine verification."
        example={
          <>
            For example, <code>{'<link rel="preconnect" href="https://…">'}</code>
          </>
        }
        value={site.headCode}
        check={headCodeProblem}
        limit={HEAD_CODE_MAX}
        rows={4}
        keep="site:headCode"
        section="site-code"
        readOnly={!developer}
        describedBy={developer ? undefined : 'site-code-locked'}
        onCommit={(v) => onChange({ headCode: v })}
      />
      <CodeField
        id="site-global-css"
        label="Custom CSS"
        language="CSS"
        info="Loaded after every other stylesheet on every page, in the editor too, so it wins over the site’s own styles. An address in url() needs https:// or a path from the site’s root (/…). For a stylesheet from elsewhere, add a <link> to the head code."
        example={
          <>
            For example, <code>{'.so-btn { border-radius: 0; }'}</code>
          </>
        }
        value={site.globalCss}
        check={globalCssProblem}
        limit={GLOBAL_CSS_MAX}
        rows={6}
        keep="site:globalCss"
        section="site-code"
        readOnly={!developer}
        describedBy={developer ? undefined : 'site-code-locked'}
        onCommit={(v) => onChange({ globalCss: v })}
      />
    </>
  );
}

/** App settings at Developer mode, where the site's own head code and CSS are turned on. */
const openDeveloperMode = () => setState({ modal: { kind: 'settings', tab: 'general', focus: 'developer-mode' } });

/** A setting's name inside a sentence: "site ID", "custom domain". */
const settingName = (field: IntegrationField) => field.label.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());

/** A setting's label, which says when the integration works without it (a choice always has one of its values). */
const fieldLabel = (field: IntegrationField) => (field.optional && !field.options ? `${field.label} (optional)` : field.label);

/** What an integration's setting suggests: the site's own domain, for the domain a service knows the site by. */
function placeholderFor(field: IntegrationField, site: SiteDoc): string {
  if (!field.siteDomain || typeof site.baseUrl !== 'string') return field.placeholder;
  try {
    return new URL(site.baseUrl).hostname || field.placeholder;
  } catch {
    return field.placeholder;
  }
}

/** The other settings a value pasted into one names, where they differ from what `current` gives for them. */
const filledBy = (field: IntegrationField, value: string, current: (key: string) => string): Array<[string, string]> =>
  Object.entries(field.fills?.(value) ?? {}).filter(([key, v]) => current(key) !== v);

/**
 * Why what is typed for a setting cannot be used: its own problem, or that of a setting it names. One that names its
 * own setting too (a Google Ads send_to, split into the ID and the label) is checked as what it is split into.
 */
function typedProblem({ fields }: Integration, field: IntegrationField, value: string): string | null {
  const filled = field.fills?.(value) ?? {};
  const own = Object.hasOwn(filled, field.key) ? null : integrationFieldProblem(field, value);
  if (own) return own;
  for (const [key, v] of Object.entries(filled)) {
    const problem = integrationFieldProblem(
      fields.find((f) => f.key === key)!,
      v
    );
    if (problem) return problem;
  }
  return null;
}

/**
 * An integration's setup help (#3616), shown only while it is added or being added, next to its settings: anything the
 * service needs set on its side to count properly, and the docs page that says where its setting is found. Its own site
 * is its name's link, in every row.
 */
function IntegrationLinks({ integration: { id, name, fields, links, setup } }: { integration: Integration }) {
  return (
    <div className="site-integration-links">
      {setup && (
        <p className="site-integration-setup" id={`integration-${id}-setup`}>
          {setup}
        </p>
      )}
      <div className="site-integration-link-row">
        <button
          data-external-link
          type="button"
          className="link-btn site-integration-link"
          onClick={() => void api.app.openExternal(links.setting)}
        >
          {fields.length ? `Where to find the ${settingName(fields[0])}` : 'Installation guide'}
          <span className="sr-only"> on the {name} website</span>
          <ExternalLink size={12} aria-hidden />
        </button>
      </div>
    </div>
  );
}

/**
 * Each service's mark: two capitals (never a lowercase l beside a capital I), told apart from every other service's, so
 * a list reads as its services before their names are read. No brand art ships with the app, so the mark is type, in
 * the row's own colours.
 */
const MARKS: Readonly<Record<IntegrationId, string>> = {
  fathom: 'FA',
  plausible: 'PL',
  simpleAnalytics: 'SA',
  pirsch: 'PI',
  umami: 'UM',
  rybbit: 'RY',
  goatcounter: 'GC',
  cloudflare: 'CF',
  clarity: 'CL',
  googleAnalytics: 'GA',
  googleAds: 'AD',
  posthog: 'PH',
  matomo: 'MA',
  ahrefs: 'AH',
  datafast: 'DF',
  cabin: 'CB',
  openpanel: 'OP',
  swetrix: 'SW',
  vemetric: 'VM',
  seline: 'SE',
  clicky: 'CK',
  betterloop: 'BL',
  pinterestTag: 'PT',
  tiktokPixel: 'TT',
  linkedinInsight: 'LI',
  metaPixel: 'ME'
};

/**
 * Whether a setting waits under its service's More settings: an address most sites leave empty (`advanced`), in a
 * service that asks for something else first. One whose service asks for nothing else is shown with the rest.
 */
const foldable = ({ fields }: Integration, field: IntegrationField) => !!field.advanced && fields.some((f) => !f.advanced);

/**
 * A service's More settings: the addresses most sites leave empty, folded under one quiet toggle that names them, so the
 * setting the service needs leads its form. Mounted while closed, so what is typed or refused in them is kept.
 */
function MoreSettings({
  id,
  name,
  fields,
  open,
  held,
  onToggle,
  children
}: {
  id: string;
  name: string;
  fields: readonly IntegrationField[];
  open: boolean;
  /** Held open by refused text in one of them: a heading over them, with nothing to fold until it is corrected. */
  held?: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const label = (
    <span>
      More settings <span className="site-integration-more-names">({listed(fields.map(settingName))})</span>
      <span className="sr-only"> for {name}</span>
    </span>
  );
  return (
    <div className="site-integration-more">
      {held ? (
        <p className="site-integration-more-held">{label}</p>
      ) : (
        <button type="button" className="disclosure-trigger" aria-expanded={open} aria-controls={`${id}-more`} onClick={onToggle}>
          <DisclosureMark />
          {label}
        </button>
      )}
      <div className="site-integration-more-body" id={`${id}-more`} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

/** The settings typed in an integration's Add form, as the operation takes them: what is typed, kept as its setting keeps it. */
const typedSettings = ({ fields }: Integration, typed: Record<string, string>) =>
  Object.fromEntries(fields.map((f) => [f.key, f.text(typed[f.key] ?? '')]));

/** The services as they are listed: group by group, the most used first in each. */
const LISTED: readonly Integration[] = INTEGRATION_CATEGORIES.flatMap((c) =>
  INTEGRATIONS.filter((i) => i.category === c.id).sort((a, b) => a.rank - b.rank)
);

type CategoryFilter = 'all' | IntegrationCategory;

/** The filters offered: All, then each group that has a service. */
const FILTERS: Array<{ value: CategoryFilter; label: string }> = [
  { value: 'all', label: 'All' },
  ...INTEGRATION_CATEGORIES.filter((c) => LISTED.some((i) => i.category === c.id)).map((c) => ({ value: c.id, label: c.label }))
];

const NOTHING_TYPED: Record<string, string> = {};

/**
 * Site settings' Integrations section: services the website works with, each added from what it needs (its site ID,
 * domain or token, and any address of the author's own) and removed with one button (shared/integrations.ts). A new
 * one's settings stay in its form until Add saves them, so putting it back (Cancel, or Escape) adds nothing; an added
 * one's settings save one by one as they are changed, as other settings do. `turnstile`: a form on the website shows
 * Turnstile's check, `widgets` the sites its embedded widgets load scripts from, `bookings` the sites its booking
 * calendars load from, and `comments` the providers its entries' comments come from. `onChange` gives null when the change
 * is refused.
 *
 * The card is composed in four parts, in the order a returning visit asks about them: the site-wide consent switch; the
 * search and category filter; the services Added, each a summary row (its mark, its name as the way to its site, its
 * status first, the values it was set up with and whether it sets cookies) whose settings open one service at a time
 * under a Settings fold, Remove closing them; then the services Available to add, by what they are for. Addresses most
 * sites leave empty wait under each service's More settings.
 *
 * A row filtered out is hidden, never unmounted, and every row and heading is a keyed sibling, so what is typed in a
 * row stays with it as the list is narrowed or the row moves; a closed service's settings stay mounted the same way. A
 * service being added, one with a setting typed or refused and not saved, and those worked in since the search or
 * filter changed stay in view whatever it says. What is typed in a service's Add form is kept, service by service, when
 * another's is opened, until it is added or cancelled.
 */
export function IntegrationFields({
  site,
  turnstile = false,
  widgets = NO_WIDGETS,
  bookings = NO_WIDGETS,
  comments = NO_WIDGETS,
  onChange
}: {
  site: SiteDoc;
  turnstile?: boolean;
  widgets?: readonly string[];
  bookings?: readonly string[];
  comments?: readonly string[];
  onChange: (patch: Record<string, unknown>) => unknown;
}) {
  const added = addedIntegrations(site);
  // Read-only (a project open to read only): services are searched and their settings read, never added or removed.
  const locked = useLockedFields();
  // The integration being added, and what is typed in each service's Add form, by service and setting.
  const [adding, setAdding] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({});
  const typed = (adding && drafts[adding]) || NOTHING_TYPED;
  const setTyped = (next: (t: Record<string, string>) => Record<string, string>) => {
    const id = adding;
    if (id) setDrafts((all) => ({ ...all, [id]: next(all[id] ?? {}) }));
  };
  const [addProblem, setAddProblem] = useState<{ key: string; message: string } | null>(null);
  // While an Add is saving, its form holds still: what it shows is what is being saved.
  const [saving, setSaving] = useState(false);
  // Refused text in an added integration's field, by `${id}.${key}`.
  const [problems, setProblems] = useState<Record<string, DraftProblem | null>>({});
  // The added service whose settings show: one at a time, so the list stays a list of services.
  const [open, setOpen] = useState<string | null>(null);
  // More settings opened or closed by the author, by `${id}` (an added service) or `new-${id}` (its Add form).
  const [more, setMore] = useState<Record<string, boolean>>({});
  const toggleMore = (key: string, shown: boolean) => setMore((all) => ({ ...all, [key]: !shown }));
  const stopAdding = () => {
    const id = adding;
    if (id) {
      setDrafts(({ [id]: _gone, ...rest }) => rest);
      setMore(({ [`new-${id}`]: _shown, ...rest }) => rest);
    }
    setAdding(null);
    setAddProblem(null);
  };
  // Opened from its Settings button, a service's settings are scrolled into view, only as far as they need.
  const reveal = useRef<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CategoryFilter>('all');
  // Typed in an added integration's field and not saved yet, by `${id}.${key}`.
  const [unsaved, setUnsaved] = useState<Record<string, boolean>>({});
  // The services worked in (focused, added or removed) since the search or filter last changed, kept in view until it
  // changes again: a row never hides as focus leaves it, which would move the others from under a click.
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set<string>());
  const keep = (id: string) => setKept((all) => (all.has(id) ? all : new Set(all).add(id)));
  const search = (q: string) => (setQuery(q), setKept(new Set()));
  const narrow = (f: CategoryFilter) => (setFilter(f), setKept(new Set()));
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Added or removed from its button or form, a row moves in the list: focus goes with it.
  const follow = useRef<{ id: string; added: boolean } | null>(null);
  // Added or removed some other way (Undo, the assistant) with focus in its row: focus goes with it all the same.
  const lastFocused = useRef<string | null>(null);
  const wasAdded = useRef(added);
  useLayoutEffect(() => {
    const before = wasAdded.current;
    wasAdded.current = added;
    const id = lastFocused.current as IntegrationId | null;
    if (!id || follow.current || before.includes(id) === added.includes(id)) return;
    follow.current = { id, added: added.includes(id) };
  }, [added.join()]);
  useLayoutEffect(() => {
    const to = follow.current;
    if (!to || added.includes(to.id as Integration['id']) !== to.added) return;
    follow.current = null;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-integration="${to.id}"]`);
    const active = document.activeElement;
    // Only focus the move took, or left behind in the row: never from where the author has gone since.
    if (!row || (active && active !== document.body && !row.contains(active))) return;
    const target =
      row.querySelector<HTMLElement>(to.added ? 'button[data-integration-open]' : 'button.site-integration-toggle:not(:disabled)') ??
      row.querySelector<HTMLElement>('button.site-integration-service');
    // The whole row in view, not only its button: its name and summary say where focus landed.
    target?.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
  });
  useLayoutEffect(() => {
    const id = reveal.current;
    if (!id || (open !== id && adding !== id)) return;
    reveal.current = null;
    // Nearest: a row already in view stays still, one below the fold rises just enough, and one taller than the view
    // keeps its summary at the top.
    const row = listRef.current?.querySelector<HTMLElement>(`[data-integration="${id}"]`);
    row?.scrollIntoView({ block: 'nearest' });
    // An Add form starts in its first field, focused without a scroll of its own, which would centre the field instead.
    // A service with no setting has no box to type in: its Add button takes focus.
    if (adding === id)
      row
        ?.querySelector<HTMLElement>('.site-integration-add input.input, .site-integration-add button[type="submit"]')
        ?.focus({ preventScroll: true });
  }, [open, adding]);
  /** Focus the first setting of a service, or of its Add form, that says what is wrong with it. */
  const focusProblem = (within: string) =>
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`#${within} [aria-invalid="true"]`)?.focus());
  /** Focus the first of a service's settings whose typed text was refused, in their order: what Review error is for. */
  const focusRefused = ({ id, fields }: Integration) => {
    const field = fields.find((f) => problems[`${id}.${f.key}`]);
    requestAnimationFrame(() => document.getElementById(`integration-${id}-${field?.key}`)?.focus());
  };
  // Cancel and Escape take the form away with the focus in it: it goes to the service's Add button.
  const cancelAdding = (id: Integration['id']) => ((follow.current = { id, added: false }), stopAdding());
  const matches = (i: Integration) => (filter === 'all' || i.category === filter) && integrationMatches(i, query);
  const refused = (id: string) => Object.entries(problems).some(([k, v]) => v && k.startsWith(`${id}.`));
  const busy = (id: string) =>
    adding === id ||
    kept.has(id) ||
    (added.includes(id as Integration['id']) && (Object.entries(unsaved).some(([k, v]) => v && k.startsWith(`${id}.`)) || refused(id)));
  const shows = (i: Integration) => matches(i) || busy(i.id);
  const found = LISTED.filter(matches).length;
  const narrowed = !!query.trim() || filter !== 'all';
  // A service removed any way (its button, Undo, the assistant) takes its fields, and what was wrong in them, with it.
  const addedKey = added.join();
  useEffect(() => {
    const gone = <T,>(all: Record<string, T>) => {
      const rest = Object.entries(all).filter(([k]) => added.some((id) => k.startsWith(`${id}.`)));
      return rest.length === Object.keys(all).length ? all : Object.fromEntries(rest);
    };
    setProblems(gone);
    setUnsaved(gone);
    setMore((all) => {
      const rest = Object.entries(all).filter(([k]) => k.startsWith('new-') || added.includes(k as IntegrationId));
      return rest.length === Object.keys(all).length ? all : Object.fromEntries(rest);
    });
    setOpen((id) => (id && added.includes(id as IntegrationId) ? id : null));
    // Added some other way (Undo, the assistant) while its Add form was open: the form has nothing left to add.
    if (adding && added.includes(adding as IntegrationId)) stopAdding();
  }, [addedKey]);
  const mine = LISTED.filter((i) => added.includes(i.id));
  const rest = LISTED.filter((i) => !added.includes(i.id));
  /** How many of a list show: all of them, or how many of them while the list is narrowed. */
  const counted = (items: readonly Integration[]) => {
    // What matches, as the search's own announcement counts it: a service kept in view while it is worked in is not.
    const shown = items.filter(matches).length;
    return narrowed && shown !== items.length ? `${shown} of ${items.length}` : `${items.length}`;
  };
  // The headings and rows in order, as one list of siblings: Added, then Available to add, by group.
  const groups = [
    // Where their code goes, said once, and only while one of them is set up: one left out is built without.
    {
      key: 'added',
      heading: 'Added',
      note: (added.some((id) => integrationSettings(site, id)) ? integrationsPlacement(site) : null) as string | null,
      items: mine
    },
    ...INTEGRATION_CATEGORIES.map((c) => ({
      key: c.id as string,
      heading: c.heading as string,
      note: (asksConsent(site) ? c.asked : c.note) as string | null,
      items: rest.filter((i) => i.category === c.id)
    }))
  ].filter((g) => g.items.length);
  const firstAvailable = groups.find((g) => g.key !== 'added')?.key;
  // The first group of services on offer that shows sits close under Available to add, whichever it is.
  const firstShown = groups.find((g) => g.key !== 'added' && g.items.some(shows))?.key;
  const asks = asksConsent(site);
  return (
    <>
      <SwitchRow
        id="site-privacy-consent"
        checked={asks}
        onChange={(v) => onChange({ privacyConsent: v })}
        label="Ask visitors for consent"
        hint={
          asks
            ? waitsHint(waitingFor(site, turnstile, widgets, bookings, comments))
            : 'Turn on to ask each visitor before analytics, advertising, embedded widgets, booking calendars and comments load.'
        }
        info="Integrations, the forms’ Cloudflare Turnstile checks, the comments under entries, and the head code’s scripts and outside resources wait until a visitor accepts; with Reject, none loads. With an advertising service set up, visitors accept Analytics and Marketing separately: advertising waits for Marketing, comments that can carry ads for both, and everything else for Analytics, an advertising script in your head code included. A Privacy settings button after the footer changes the choice, and Visitor text changes the banner’s words."
      />
      {/* The services, one row each: a list under the switch that governs them all. */}
      <div className="site-integration-tools">
        <label className="site-integration-search">
          <Search aria-hidden="true" />
          <input
            ref={searchRef}
            id="site-integration-search"
            className="input"
            type="search"
            aria-label="Search integrations"
            placeholder="Search integrations"
            autoComplete="off"
            spellCheck={false}
            value={query}
            // Emptied, its Escape leaves Site settings, as from any other field there (Editor's key handler).
            data-escape-exits
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              // Escape clears what is typed; with nothing typed it goes on, as from any other field.
              if (e.key !== 'Escape' || !query || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              search('');
            }}
          />
        </label>
        <Segmented ringed label="Filter integrations by category" value={filter} options={FILTERS} onChange={narrow} />
      </div>
      <p className="sr-only" role="status">
        {narrowed ? `${found || 'No'} ${found === 1 ? 'service matches' : 'services match'}.` : ''}
      </p>
      {!found && (
        <div className="site-integration-none">
          <p>
            {query.trim()
              ? `No services match “${query.trim()}”${filter === 'all' ? '' : ' in this category'}.`
              : 'No services in this category.'}
          </p>
          <button type="button" className="btn btn-sm" onClick={() => (search(''), narrow('all'), searchRef.current?.focus())}>
            Show all services
          </button>
        </div>
      )}
      <div className="site-integrations" ref={listRef}>
        {groups.flatMap((group) => [
          // Where the services not added start: a heading of its own, so the last added service and the first one on
          // offer never read as neighbours in one list.
          ...(group.key === firstAvailable
            ? [
                <div className="site-integration-region" key="region-available" hidden={!rest.some(shows)}>
                  <h4>
                    Available to add <span className="site-integration-count">{counted(rest)}</span>
                  </h4>
                </div>
              ]
            : []),
          group.key === 'added' ? (
            <div className="site-integration-region" key="group-added" hidden={!group.items.some(shows)}>
              <h4>
                Added <span className="site-integration-count">{counted(mine)}</span>
              </h4>
              {group.note && <p>{group.note}</p>}
            </div>
          ) : (
            <div
              className={`site-integration-group${group.key === firstShown ? ' first' : ''}`}
              key={`group-${group.key}`}
              hidden={!group.items.some(shows)}
            >
              <h5>{group.heading}</h5>
              {group.note && <p>{group.note}</p>}
            </div>
          ),
          ...group.items.map((integration) => {
            const { id, name, summary, fields } = integration;
            const on = added.includes(id);
            const own = on
              ? ((site.integrations as Record<string, unknown> | undefined)?.[id] as Record<string, unknown> | undefined)
              : undefined;
            const raw = (field: IntegrationField): unknown => (own && typeof own === 'object' ? own[field.key] : undefined);
            const saved = (field: IntegrationField) => field.text(raw(field));
            // Added, but with a setting a hand edit left unusable: the website is built without it until it is corrected.
            const usable = on ? integrationSettings(site, id) : null;
            const working = !!usable;
            const broken =
              on && !working
                ? fields.find((f) => (raw(f) !== undefined && typeof raw(f) !== 'string') || integrationFieldProblem(f, raw(f)))
                : undefined;
            // A hand edit's problem no field shows: a setting it does not have, or settings that are not a set of them.
            const otherProblem = on && !working && !broken ? integrationProblem(site, id) : null;
            // Its settings show while it is the one opened, and while one of them holds refused text.
            const expanded = on && (open === id || refused(id));
            // Whether it sets cookies is said only from settings the website uses.
            const cookies = usable ? setsCookies(integration, usable) : false;
            const add = async (e: FormEvent) => {
              e.preventDefault();
              // An address typed rather than pasted names another setting too: it is shown there before anything is saved.
              const named = fields.flatMap((f) =>
                filledBy(f, typed[f.key] ?? '', (key) => fields.find((other) => other.key === key)!.text(typed[key] ?? '')).length
                  ? [f]
                  : []
              );
              if (named.length) {
                setAddProblem(null);
                if (
                  named.some((f) =>
                    Object.keys(f.fills!(typed[f.key])!).some((k) =>
                      foldable(
                        integration,
                        fields.find((o) => o.key === k)!
                      )
                    )
                  )
                )
                  setMore((all) => ({ ...all, [`new-${id}`]: true }));
                return setTyped((t) =>
                  Object.fromEntries([
                    ...Object.entries(t),
                    ...named.flatMap((f) => [[f.key, f.text(t[f.key])], ...Object.entries(f.fills!(t[f.key])!)])
                  ])
                );
              }
              for (const field of fields) {
                const p = integrationFieldProblem(field, typed[field.key] ?? '');
                if (p) {
                  if (foldable(integration, field)) setMore((all) => ({ ...all, [`new-${id}`]: true }));
                  setAddProblem({ key: field.key, message: p });
                  return focusProblem(`integration-${id}-add`);
                }
              }
              // The form keeps what was typed until the change is taken: refused (the AI is changing the site), it is still there.
              setSaving(true);
              const settings = Object.fromEntries(Object.entries(typedSettings(integration, typed)).filter(([, v]) => v !== ''));
              // Both before the change is sent: the project can show the service added before the call returns.
              const to = { id, added: true };
              follow.current = to;
              keep(id);
              const done = await onChange({ integrations: { [id]: settings } });
              setSaving(false);
              // Added, it lands as its summary, with focus on its Settings: what it was set up with is said there.
              if (done !== null) stopAdding();
              else if (follow.current === to) follow.current = null;
            };
            /** An added service's text setting, saved as it is left. */
            const addedField = (field: IntegrationField) => {
              const stored = raw(field);
              if (field.options) {
                // A choice saves as soon as it is made. One a hand edit left unusable shows none chosen, with why.
                const value = stored === undefined || typeof stored === 'string' ? field.text(stored) : null;
                const chosen = value !== null && field.options.some((o) => o.value === value) ? value : null;
                const shown = chosen
                  ? null
                  : typeof stored === 'string'
                    ? integrationFieldProblem(field, stored)
                    : 'What is saved here is not text.';
                // Choosing what is already in effect (the default, while none is saved) changes nothing.
                return (
                  <ChoiceField
                    key={field.key}
                    full
                    ringed
                    label={fieldLabel(field)}
                    info={field.info}
                    error={shown}
                    value={chosen}
                    options={[...field.options]}
                    onChange={(v) => (v === chosen ? undefined : onChange({ integrations: { [id]: { [field.key]: v } } }))}
                  />
                );
              }
              // What a hand edit left that is not text shows as it is stored, so clearing it saves.
              const value = stored === undefined || typeof stored === 'string' ? saved(field) : JSON.stringify(stored);
              const problem = problems[`${id}.${field.key}`];
              const savedProblem = problem
                ? null
                : stored !== undefined && typeof stored !== 'string'
                  ? 'What is saved here is not text.'
                  : value || !field.optional
                    ? integrationFieldProblem(field, value)
                    : null;
              const shown = problem?.message ?? savedProblem;
              return (
                <Field
                  key={field.key}
                  label={fieldLabel(field)}
                  info={field.info}
                  hint={field.hint}
                  error={
                    shown && (
                      <span role={problem ? 'alert' : undefined}>
                        {shown}
                        {problem && <span className="field-saved"> Not saved.</span>}
                      </span>
                    )
                  }
                >
                  <DraftInput
                    id={`integration-${id}-${field.key}`}
                    code={{}}
                    // An address is cut down to what is kept before its length counts (its check).
                    limit={field.takesAddress ? undefined : field.max}
                    quietCount
                    value={value}
                    placeholder={placeholderFor(field, site)}
                    // Refused text put back opens the service, and its More settings, to show it.
                    reveal={() => (
                      setOpen(id),
                      folded.includes(field) && setMore((all) => ({ ...all, [id]: true })),
                      revealSiteSection('site-integrations')
                    )}
                    check={(v) => {
                      const p = typedProblem(integration, field, v);
                      return p ? { message: p } : null;
                    }}
                    onProblem={(p) => setProblems((all) => ({ ...all, [`${id}.${field.key}`]: p }))}
                    onDirty={(dirty) => (
                      dirty && keep(id),
                      setUnsaved((all) => (!!all[`${id}.${field.key}`] === dirty ? all : { ...all, [`${id}.${field.key}`]: dirty }))
                    )}
                    onCommit={(v) => {
                      const same = typeof stored === 'string' ? field.text(v) === value : stored === undefined && field.text(v) === '';
                      // What a pasted address names is saved with it in one change, even where it matches what was there:
                      // the two go together, so one changed meanwhile (by the AI) is noticed.
                      if (same && !filledBy(field, v, (key) => String(own?.[key] ?? '')).length) return undefined;
                      const others = Object.entries(field.fills?.(v) ?? {});
                      return onChange({ integrations: { [id]: Object.fromEntries([[field.key, field.text(v)], ...others]) } });
                    }}
                  />
                </Field>
              );
            };
            /** A setting in the service's Add form. */
            const newField = (field: IntegrationField, i: number) =>
              field.options ? (
                // While Add saves, what it shows is what is being saved: the choices hold still.
                <ChoiceField
                  key={field.key}
                  full
                  ringed
                  label={fieldLabel(field)}
                  info={field.info}
                  value={field.text(typed[field.key] ?? '')}
                  options={field.options.map((o) => ({ ...o, disabled: saving || locked }))}
                  onChange={(v) => (setTyped((t) => ({ ...t, [field.key]: v })), setAddProblem(null))}
                />
              ) : (
                <Field
                  key={field.key}
                  label={fieldLabel(field)}
                  info={field.info}
                  hint={field.hint}
                  error={addProblem?.key === field.key && <span role="alert">{addProblem.message}</span>}
                >
                  <input
                    id={`integration-${id}-new-${field.key}`}
                    className="input code"
                    dir="ltr"
                    value={typed[field.key] ?? ''}
                    readOnly={saving || locked}
                    placeholder={placeholderFor(field, site)}
                    spellCheck={false}
                    autoCorrect="off"
                    autoCapitalize="off"
                    autoComplete="off"
                    aria-describedby={i === 0 && integration.setup ? `integration-${id}-setup` : undefined}
                    onChange={(e) => {
                      const v = e.target.value;
                      // Pasted or dropped, an address that names other settings fills them in at once.
                      const fills = (e.nativeEvent as InputEvent).inputType?.startsWith('insertFrom') ? field.fills?.(v) : null;
                      if (
                        fills &&
                        Object.keys(fills).some((k) =>
                          foldable(
                            integration,
                            fields.find((o) => o.key === k)!
                          )
                        )
                      )
                        setMore((all) => ({ ...all, [`new-${id}`]: true }));
                      setTyped((t) => ({ ...t, [field.key]: fills ? field.text(v) : v, ...fills }));
                      setAddProblem(null);
                    }}
                  />
                </Field>
              );
            // An added service's settings fold the addresses it was set up without; its Add form folds every one.
            const lead = fields.filter(
              (f) => !foldable(integration, f) || (on && (saved(f) !== '' || (raw(f) !== undefined && typeof raw(f) !== 'string')))
            );
            const folded = fields.filter((f) => !lead.includes(f));
            const moreKey = on ? id : `new-${id}`;
            // Refused text in one of them keeps them showing.
            const moreRefused = on && folded.some((f) => problems[`${id}.${f.key}`]);
            const moreShown = (more[moreKey] ?? false) || moreRefused;
            // What it was set up with and what that makes it do, as its summary says them (integrationFacts).
            const facts = usable
              ? integrationFacts(integration, usable).map((f, i) => (
                  <span key={i}>
                    {f.text}
                    {f.text && f.value && ' '}
                    {f.value && !f.text && f.name && <span className="sr-only">{f.name} </span>}
                    {f.value && <code className="site-integration-value">{f.value}</code>}
                  </span>
                ))
              : [];
            // Shown only because it is being worked in: the search or filter would hide it.
            const outside = narrowed && !matches(integration);
            return (
              <div
                className={`site-integration${on ? ' on' : ''}${expanded ? ' open' : ''}${adding === id ? ' adding' : ''}`}
                key={id}
                data-integration={id}
                hidden={!shows(integration)}
                onFocus={() => ((lastFocused.current = id), keep(id))}
                role="group"
                aria-labelledby={`integration-${id}`}
              >
                <div className="site-integration-head">
                  <span className="site-integration-mark" aria-hidden="true">
                    {MARKS[id]}
                  </span>
                  <div className="site-integration-name">
                    {/* The name is the way to the service's site, to sign up or open its dashboard: one quiet link a row
                        in the row's own ink, so the list reads as its services and their actions rather than as links. */}
                    <button
                      data-external-link
                      type="button"
                      className="link-btn site-integration-service"
                      onClick={() => void api.app.openExternal(integration.links.service)}
                    >
                      <span className="sr-only">Open </span>
                      <span id={`integration-${id}`}>{name}</span>
                      <span className="sr-only"> website</span>
                      <ExternalLink size={12} aria-hidden />
                    </button>
                    {on ? (
                      // Status first, then what it was set up with and whether it sets cookies: enough to check a service
                      // without opening it.
                      <Facts className="site-integration-summary" id={`integration-${id}-summary`}>
                        {refused(id) ? (
                          <span className="badge amber">Not saved</span>
                        ) : working ? (
                          <span className="badge green">
                            <Check aria-hidden="true" />
                            Set up
                          </span>
                        ) : (
                          <span className="badge amber">Left out</span>
                        )}
                        {working ? facts : `Until its ${broken ? settingName(broken) : 'settings'} ${broken ? 'is' : 'are'} corrected`}
                        {working &&
                          (cookies && !asks ? (
                            <span className="badge amber site-integration-warning">Cookies without consent</span>
                          ) : cookies ? (
                            integration.advertising ? (
                              'Advertising cookies'
                            ) : (
                              'Sets cookies'
                            )
                          ) : (
                            'No cookies'
                          ))}
                        {working && asks && runsAdvertising(site) && `Waits for ${PURPOSE_NAMES[integrationPurpose(integration)]}`}
                        {outside && 'Kept in view while you work on it'}
                      </Facts>
                    ) : (
                      <span className="site-integration-summary" id={`integration-${id}-summary`}>
                        {summary}
                        {outside && (
                          <span className="site-integration-outside">
                            {adding === id ? ' Kept in view while you add it.' : ' Kept in view while you work on it.'}
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                  {on && refused(id) ? (
                    // Refused text holds its settings open, so for now there is nothing to fold: the action is the
                    // way back to what was refused, and it says so. The fold returns once the text is corrected.
                    <button
                      type="button"
                      className="btn btn-sm site-integration-open"
                      data-integration-open
                      aria-describedby={`integration-${id}-summary`}
                      onClick={() => (setOpen(id), focusRefused(integration))}
                    >
                      Review error<span className="sr-only"> in {name}</span>
                    </button>
                  ) : on ? (
                    <button
                      type="button"
                      className="disclosure-trigger site-integration-open"
                      data-integration-open
                      aria-expanded={expanded}
                      aria-controls={`integration-${id}-settings`}
                      aria-describedby={`integration-${id}-summary`}
                      onClick={() => {
                        if (!expanded) {
                          reveal.current = id;
                          // One open setup at a time: an Add form with nothing typed in it closes.
                          if (adding && !Object.values(drafts[adding] ?? {}).some((v) => v.trim())) stopAdding();
                        }
                        setOpen((was) => (was === id ? null : id));
                      }}
                    >
                      <DisclosureMark />
                      Settings<span className="sr-only"> for {name}</span>
                    </button>
                  ) : (
                    adding !== id && (
                      <button
                        type="button"
                        className="btn btn-sm site-integration-toggle"
                        aria-describedby={`integration-${id}-summary`}
                        disabled={saving || locked}
                        onClick={() => ((reveal.current = id), setOpen(null), setAdding(id), setAddProblem(null))}
                      >
                        <Plus aria-hidden="true" />
                        Add<span className="sr-only"> {name}</span>
                      </button>
                    )
                  )}
                </div>
                {on && (
                  <div
                    className="site-integration-settings"
                    id={`integration-${id}-settings`}
                    hidden={!expanded}
                    // Worked in (correcting refused text, say), it is the service open, so it stays open once corrected.
                    onFocus={() => open !== id && setOpen(id)}
                  >
                    {(() => {
                      // What its summary cannot say: why it is left out, and that it sets cookies with nobody asked.
                      const status = usable
                        ? ''
                        : `Added, but left out of the website until its ${broken ? settingName(broken) : 'settings'} ${broken ? 'is' : 'are'} corrected.${otherProblem ? ` ${otherProblem}` : ''}`;
                      const warning =
                        cookies && !asks
                          ? `It sets cookies: where visitors must agree first, turn on Ask visitors for consent${integration.advertising ? `, so it waits until they accept ${PURPOSE_NAMES.marketing}` : ''}.`
                          : '';
                      const text = [status, warning].filter(Boolean).join(' ');
                      return text ? <p className="site-integration-status">{text}</p> : null;
                    })()}
                    {lead.map(addedField)}
                    {folded.length > 0 && (
                      <MoreSettings
                        id={`integration-${id}`}
                        name={name}
                        fields={folded}
                        open={moreShown}
                        held={moreRefused}
                        onToggle={() => toggleMore(moreKey, moreShown)}
                      >
                        {folded.map(addedField)}
                      </MoreSettings>
                    )}
                    <IntegrationLinks integration={integration} />
                    <div className="site-integration-actions end">
                      <button
                        type="button"
                        className="btn btn-sm site-integration-remove"
                        aria-describedby={`integration-${id}-summary`}
                        disabled={locked}
                        onClick={() =>
                          void (async () => {
                            const to = { id, added: false };
                            follow.current = to;
                            keep(id);
                            // Refused, the row stays added, with what is typed in it.
                            if ((await onChange({ integrations: { [id]: null } })) === null && follow.current === to) follow.current = null;
                          })()
                        }
                      >
                        Remove<span className="sr-only"> {name}</span>
                      </button>
                    </div>
                  </div>
                )}
                {!on && adding === id && (
                  <form
                    className="site-integration-add"
                    id={`integration-${id}-add`}
                    onSubmit={(e) => void add(e)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Escape' || saving || e.nativeEvent.isComposing) return;
                      e.preventDefault();
                      e.stopPropagation();
                      cancelAdding(id);
                    }}
                  >
                    <IntegrationLinks integration={integration} />
                    {lead.map((f) => newField(f, fields.indexOf(f)))}
                    {folded.length > 0 && (
                      <MoreSettings
                        id={`integration-${id}-new`}
                        name={name}
                        fields={folded}
                        open={moreShown}
                        onToggle={() => toggleMore(moreKey, moreShown)}
                      >
                        {folded.map((f) => newField(f, fields.indexOf(f)))}
                      </MoreSettings>
                    )}
                    <div className="site-integration-actions">
                      <button type="button" className="btn btn-sm" disabled={saving} onClick={() => cancelAdding(id)}>
                        Cancel<span className="sr-only"> adding {name}</span>
                      </button>
                      <button type="submit" className="btn btn-sm btn-primary" disabled={saving || locked}>
                        Add<span className="sr-only"> {name}</span>
                      </button>
                    </div>
                  </form>
                )}
              </div>
            );
          })
        ])}
      </div>
    </>
  );
}

/**
 * Site settings' Search engine verification section: the code each search engine gives to prove the site is the
 * author's (shared/site-verification.ts). A setting, not code, so it needs no Developer mode. The code or the whole
 * <meta> tag can be pasted; only the code is kept, and the published website writes the tag. "" removes it. Each
 * service's change is labelled with its name, so an edit held while the AI works says which one it is.
 */
export function VerificationFields({
  site,
  onChange
}: {
  site: SiteDoc;
  onChange: (patch: Record<string, unknown>, label: string) => unknown;
}) {
  return (
    <>
      <p className="site-code-note">
        Proves to a search engine that the website is yours. Paste the code, or the whole &lt;meta&gt; tag, it gives. The published website
        adds the tag to every page.
      </p>
      {VERIFICATION_SERVICES.map((service) => (
        <VerificationField key={service.id} service={service} site={site} onChange={onChange} />
      ))}
    </>
  );
}

function VerificationField({
  service,
  site,
  onChange
}: {
  service: VerificationService;
  site: SiteDoc;
  onChange: (patch: Record<string, unknown>, label: string) => unknown;
}) {
  const { id, name, meta } = service;
  // As stored: a hand edit can leave something other than a code, which is shown as text to be corrected.
  const own: unknown =
    site.verification && typeof site.verification === 'object' && !Array.isArray(site.verification)
      ? (site.verification as Record<string, unknown>)[id]
      : undefined;
  const saved = typeof own === 'string' ? own : own == null ? '' : JSON.stringify(own);
  // The code the website writes, if any.
  const usable = verificationCode(site, id);
  const [problem, setProblem] = useState<DraftProblem | null>(null);
  const [dirty, setDirty] = useState(false);
  // Set, but to something the website cannot use: it is built without it until it is corrected.
  const savedProblem =
    !dirty && own !== undefined && !usable
      ? ((typeof own === 'string' ? verificationProblem(id, own) : null) ?? 'What is saved here is not a code.')
      : null;
  const shown = problem?.message ?? savedProblem;
  const error = shown && (
    <span role={problem ? 'alert' : undefined}>
      {shown}{' '}
      <span className="field-saved">
        {problem
          ? usable
            ? 'Not saved: the website keeps the code saved before.'
            : 'Not saved.'
          : 'The website is built without it until it is corrected.'}
      </span>
    </span>
  );
  return (
    <Field
      label={name}
      info={`The code from the ${meta} <meta> tag ${name} gives when you choose to verify with an HTML tag. Paste the code or the whole tag.`}
      error={error}
    >
      <DraftInput
        id={`site-verification-${id}`}
        code={{}}
        limit={VERIFICATION_INPUT_MAX}
        quietCount
        value={saved}
        check={(v) => {
          const p = verificationProblem(id, v);
          return p ? { message: p } : null;
        }}
        onProblem={setProblem}
        onDirty={setDirty}
        reveal={revealSection('site-verification')}
        onCommit={(v) => {
          const read = readVerification(id, v);
          if ('problem' in read) return undefined;
          // Nothing changes only when the stored value is already this code (or nothing, for a removal): a hand-edited
          // value shown as the same text is still replaced, so the website can use it.
          if (read.code ? own === read.code : own === undefined) return undefined;
          return onChange({ verification: { [id]: read.code } }, `${read.code ? 'Set' : 'Remove'} the ${name} verification code`);
        }}
      />
    </Field>
  );
}
