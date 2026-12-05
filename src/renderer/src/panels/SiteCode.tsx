import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import type { SiteDoc } from '@shared/types';
import { GLOBAL_CSS_MAX, globalCssProblem, hasCode, HEAD_CODE_MAX, headCodeByConsent, headCodeProblem, siteHeadCode, type CodeProblem } from '@shared/site-code';
import { addedIntegrations, asksConsent, INTEGRATION_CATEGORIES, INTEGRATIONS, integrationFieldProblem, integrationMatches, integrationProblem, integrationSettings, usableIntegrations, type Integration, type IntegrationCategory, type IntegrationField } from '@shared/integrations';
import { readVerification, VERIFICATION_INPUT_MAX, VERIFICATION_SERVICES, verificationCode, verificationProblem, verificationSet, type VerificationService } from '@shared/site-verification';
import { DraftInput, Field, Segmented, SwitchRow, type DraftProblem } from '../components/ui';
import type { SiteSettingsSection } from '@shared/api';
import { revealSiteSection } from '../lib/site-settings';
import { setState } from '../store';

/**
 * What the Integrations section's closed heading says: how many are added, and whether visitors are asked first.
 * `turnstile`: a form on the website shows Cloudflare Turnstile's check, which waits for consent too.
 */
export function integrationsScope(site: SiteDoc, turnstile = false): string | undefined {
  // Named while one or two are added, so the closed heading says which; counted past that.
  const names = addedIntegrations(site).map((id) => INTEGRATIONS.find((i) => i.id === id)?.name ?? id);
  const added = names.length > 2 ? `${names.length} added` : names.join(' and ');
  // Consent is said as what visitors meet: a banner only once something waits for it.
  const consent = asksConsent(site) ? (waitingFor(site, turnstile).length ? 'asks for consent' : 'consent on, nothing waiting') : '';
  return [added, consent].filter(Boolean).join(', ') || undefined;
}

/** What waits for a visitor's consent on a site that asks: the integrations that run, the forms' Turnstile check, then what the head code holds back. */
function waitingFor(site: SiteDoc, turnstile: boolean): string[] {
  const names = [...usableIntegrations(site).map(({ integration }) => integration.name), ...(turnstile ? ['Cloudflare Turnstile in your forms'] : [])];
  return headCodeByConsent(siteHeadCode(site)).waits ? [...names, 'your head code’s scripts and outside resources'] : names;
}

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

/** A problem a code check found, as a field shows it: where first, then what. */
const asDraftProblem = (p: CodeProblem | null): DraftProblem | null => (p ? { message: `Line ${p.line}, column ${p.column}: ${p.message}` } : null);

const revealSection = (id: SiteSettingsSection) => () => revealSiteSection(id);

/**
 * A field of code, checked as it is typed. Code it refuses stays in the field as an unsaved draft with the reason,
 * the saved code still in use, until it is corrected or put back (Escape). Saved code a hand edit left unusable is
 * pointed out the same way, as what the website is built without.
 */
function CodeField({ id, label, info, value: saved, check, limit, rows, placeholder, keep, section, readOnly, onCommit }: { id: string; label: string; info: ReactNode; value: unknown; check: (v: string) => CodeProblem | null; limit: number; rows: number; placeholder: string; keep: string; section: SiteSettingsSection; readOnly?: boolean; onCommit: (v: string) => unknown }) {
  const value = typeof saved === 'string' ? saved : '';
  const [problem, setProblem] = useState<DraftProblem | null>(null);
  const [dirty, setDirty] = useState(false);
  // What is wrong with the saved code describes the field only while it shows that code.
  const savedProblem = !dirty && (typeof saved === 'string' ? (hasCode(saved) ? asDraftProblem(check(saved)) : null) : saved !== undefined ? { message: 'What is saved here is not text.' } : null);
  const shown = problem ?? savedProblem;
  const error = shown && (
    <span role={problem ? 'alert' : undefined}>
      {shown.message} <span className="field-saved">{problem ? (hasCode(value) ? 'Not saved: the website keeps the code saved before.' : 'Not saved.') : 'The website is built without it until it is corrected.'}</span>
    </span>
  );
  return (
    <Field label={label} info={info} error={error}>
      <DraftInput
        id={id}
        className="input site-code-input"
        multiline
        rows={rows}
        limit={limit}
        keep={keep}
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        readOnly={readOnly}
        check={(v) => asDraftProblem(check(v))}
        onProblem={setProblem}
        onDirty={setDirty}
        reveal={revealSection(section)}
        onCommit={onCommit}
      />
    </Field>
  );
}

/**
 * Site settings' Custom code section: the site's own markup for every page's <head>, and its own stylesheet
 * (shared/site-code.ts). Both are code the author writes by hand, so they change in Developer mode alone; without
 * it, what the site has is shown to read.
 */
export function SiteCodeFields({ site, developer, onChange }: { site: SiteDoc; developer: boolean; onChange: (patch: Record<string, unknown>) => unknown }) {
  const has = hasCode(site.headCode) || hasCode(site.globalCss);
  if (!developer && !has)
    return (
      <p className="site-code-note">
        Head code and CSS of your own are added with Developer mode on.{' '}
        <button type="button" className="link-btn" onClick={openDeveloperMode}>
          Open App settings
        </button>
      </p>
    );
  return (
    <>
      {!developer && (
        <p className="site-code-note">
          This code changes with Developer mode on.{' '}
          <button type="button" className="link-btn" onClick={openDeveloperMode}>
            Open App settings
          </button>
        </p>
      )}
      <CodeField
        id="site-head-code"
        label="Head code"
        info="Added to the <head> of every published page, never in the editor, so your own visits are never counted. While the site asks for consent, its scripts and outside resources wait until visitors accept. Verification codes go in Search engine verification."
        value={site.headCode}
        check={headCodeProblem}
        limit={HEAD_CODE_MAX}
        rows={7}
        placeholder={'<link rel="preconnect" href="https://…">'}
        keep="site:headCode"
        section="site-code"
        readOnly={!developer}
        onCommit={(v) => onChange({ headCode: v })}
      />
      <CodeField
        id="site-global-css"
        label="Custom CSS"
        info="Loaded after every other stylesheet on every page, in the editor too, so it wins over the site’s own styles. An address in url() needs https:// or a path from the site’s root (/…). For a stylesheet from elsewhere, add a <link> to the head code."
        value={site.globalCss}
        check={globalCssProblem}
        limit={GLOBAL_CSS_MAX}
        rows={9}
        placeholder={'.so-btn {\n  border-radius: 0;\n}'}
        keep="site:globalCss"
        section="site-code"
        readOnly={!developer}
        onCommit={(v) => onChange({ globalCss: v })}
      />
    </>
  );
}

/** App settings at Developer mode, where the site's own head code and CSS are turned on. */
const openDeveloperMode = () => setState({ modal: { kind: 'settings', tab: 'general', focus: 'developer-mode' } });

/** A setting's name inside a sentence: "site ID", "custom domain". */
const settingName = (field: IntegrationField) => field.label.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());

/** A setting's label, which says when the integration works without it. */
const fieldLabel = (field: IntegrationField) => (field.optional ? `${field.label} (optional)` : field.label);

/** What an integration's setting suggests: the site's own domain, for the domain a service knows the site by. */
function placeholderFor(field: IntegrationField, site: SiteDoc): string {
  if (!field.siteDomain || typeof site.baseUrl !== 'string') return field.placeholder;
  try {
    return new URL(site.baseUrl).hostname || field.placeholder;
  } catch {
    return field.placeholder;
  }
}

/** The settings typed in an integration's Add form, as the operation takes them: what is typed, kept as its setting keeps it. */
const typedSettings = ({ fields }: Integration, typed: Record<string, string>) => Object.fromEntries(fields.map((f) => [f.key, f.text(typed[f.key] ?? '')]));

/** The services as they are listed: group by group, the most used first in each. */
const LISTED: readonly Integration[] = INTEGRATION_CATEGORIES.flatMap((c) => INTEGRATIONS.filter((i) => i.category === c.id).sort((a, b) => a.rank - b.rank));

type CategoryFilter = 'all' | IntegrationCategory;

/** The filters offered: All, then each group that has a service. */
const FILTERS: Array<{ value: CategoryFilter; label: string }> = [{ value: 'all', label: 'All' }, ...INTEGRATION_CATEGORIES.filter((c) => LISTED.some((i) => i.category === c.id)).map((c) => ({ value: c.id, label: c.label }))];

/**
 * Site settings' Integrations section: services the website works with, each added from what it needs (its site ID,
 * domain or token, and any address of the author's own) and removed with one button (shared/integrations.ts). A new
 * one's settings stay in its form until Add saves them, so putting it back (Cancel, or Escape) adds nothing; an added
 * one's settings save one by one as they are changed, as other settings do. `turnstile`: a form on the website shows
 * Turnstile's check. `onChange` gives null when the change is refused.
 *
 * The added ones are listed first, then the rest by what they are for, both narrowed by a search and a category filter.
 * A row filtered out is hidden, never unmounted, and every row and heading is a keyed sibling, so what is typed in a
 * row stays with it as the list is narrowed or the row moves. A service being added, one with a setting typed or
 * refused and not saved, and the one just added or removed stay in view whatever the filter says.
 */
export function IntegrationFields({ site, turnstile = false, onChange }: { site: SiteDoc; turnstile?: boolean; onChange: (patch: Record<string, unknown>) => unknown }) {
  const added = addedIntegrations(site);
  // The integration being added, and what is typed for it, by setting.
  const [adding, setAdding] = useState<string | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [addProblem, setAddProblem] = useState<{ key: string; message: string } | null>(null);
  // While an Add is saving, its form holds still: what it shows is what is being saved.
  const [saving, setSaving] = useState(false);
  // Refused text in an added integration's field, by `${id}.${key}`.
  const [problems, setProblems] = useState<Record<string, DraftProblem | null>>({});
  const stopAdding = () => (setAdding(null), setTyped({}), setAddProblem(null));
  const [query, setQuery] = useState('');
  // The row with focus: it never hides from under the author, as when a refused value is typed back to the saved one.
  const [focused, setFocused] = useState<string | null>(null);
  const [filter, setFilter] = useState<CategoryFilter>('all');
  // Typed in an added integration's field and not saved yet, by `${id}.${key}`.
  const [unsaved, setUnsaved] = useState<Record<string, boolean>>({});
  // The service just added or removed, kept in view until the search or filter next changes.
  const [kept, setKept] = useState<string | null>(null);
  const search = (q: string) => (setQuery(q), setKept(null), setFocused(null));
  const narrow = (f: CategoryFilter) => (setFilter(f), setKept(null), setFocused(null));
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Added or removed from its button or form, a row moves in the list: focus goes with it.
  const follow = useRef<{ id: string; added: boolean } | null>(null);
  useLayoutEffect(() => {
    const to = follow.current;
    if (!to || added.includes(to.id as Integration['id']) !== to.added) return;
    follow.current = null;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-integration="${to.id}"]`);
    const active = document.activeElement;
    // Only focus the move took, or left behind in the row: never from where the author has gone since.
    if (!row || (active && active !== document.body && !row.contains(active))) return;
    if (row.hidden) searchRef.current?.focus();
    else row.querySelector<HTMLElement>(to.added ? 'input' : 'button.site-integration-toggle')?.focus();
  });
  // Cancel and Escape take the form away with the focus in it: it goes to the service's Add button, or to the search.
  const cancelAdding = (id: Integration['id']) => ((follow.current = { id, added: false }), setFocused(null), stopAdding());
  const matches = (i: Integration) => (filter === 'all' || i.category === filter) && integrationMatches(i, query);
  const busy = (id: string) => adding === id || kept === id || focused === id || (added.includes(id as Integration['id']) && (Object.entries(unsaved).some(([k, v]) => v && k.startsWith(`${id}.`)) || Object.entries(problems).some(([k, v]) => v && k.startsWith(`${id}.`))));
  const shows = (i: Integration) => matches(i) || busy(i.id);
  const found = LISTED.filter(matches).length;
  // A service removed any way (its button, Undo, the assistant) takes its fields, and what was wrong in them, with it.
  const addedKey = added.join();
  useEffect(() => {
    const gone = <T,>(all: Record<string, T>) => {
      const rest = Object.entries(all).filter(([k]) => added.some((id) => k.startsWith(`${id}.`)));
      return rest.length === Object.keys(all).length ? all : Object.fromEntries(rest);
    };
    setProblems(gone);
    setUnsaved(gone);
  }, [addedKey]);
  const mine = LISTED.filter((i) => added.includes(i.id));
  // The headings and rows in order, as one list of siblings.
  const groups = [
    { key: 'added', heading: 'Added', note: null as string | null, items: mine },
    ...INTEGRATION_CATEGORIES.map((c) => ({ key: c.id as string, heading: c.heading as string, note: c.note as string | null, items: LISTED.filter((i) => i.category === c.id && !added.includes(i.id)) }))
  ].filter((g) => g.items.length);
  const asks = asksConsent(site);
  const waiting = waitingFor(site, turnstile);
  return (
    <>
      <SwitchRow
        id="site-privacy-consent"
        checked={asks}
        onChange={(v) => onChange({ privacyConsent: v })}
        label="Ask visitors for consent"
        hint={asks ? (waiting.length ? `Waits until a visitor accepts: ${listed(waiting)}.` : 'Nothing here waits for consent yet, so visitors are not asked.') : 'Turn on to ask each visitor before analytics load.'}
        info="Integrations, the forms’ Cloudflare Turnstile checks, and the head code’s scripts and outside resources wait until a visitor accepts; with Reject, none loads. A Privacy settings button after the footer changes the choice, and Visitor text changes the banner’s words."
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
        <Segmented label="Filter integrations by category" value={filter} options={FILTERS} onChange={narrow} />
      </div>
      <p className="sr-only" role="status">
        {query.trim() || filter !== 'all' ? `${found || 'No'} ${found === 1 ? 'service matches' : 'services match'}.` : ''}
      </p>
      {!found && (
        <div className="site-integration-none">
          <p>{query.trim() ? `No services match “${query.trim()}”${filter === 'all' ? '' : ' in this category'}.` : 'No services in this category.'}</p>
          <button type="button" className="btn btn-sm" onClick={() => (search(''), narrow('all'), searchRef.current?.focus())}>
            Show all services
          </button>
        </div>
      )}
      <div className="site-integrations" ref={listRef}>
      {groups.flatMap((group) => [
        <div className="site-integration-group" key={`group-${group.key}`} hidden={!group.items.some(shows)}>
          <h4>{group.heading}</h4>
          {group.note && <p>{group.note}</p>}
        </div>,
        ...group.items.map((integration) => {
        const { id, name, summary, working: workingText, fields } = integration;
        const on = added.includes(id);
        const own = on ? ((site.integrations as Record<string, unknown> | undefined)?.[id] as Record<string, unknown> | undefined) : undefined;
        const raw = (field: IntegrationField): unknown => (own && typeof own === 'object' ? own[field.key] : undefined);
        const saved = (field: IntegrationField) => field.text(raw(field));
        // Added, but with a setting a hand edit left unusable: the website is built without it until it is corrected.
        const working = on && !!integrationSettings(site, id);
        const broken = on && !working ? fields.find((f) => (raw(f) !== undefined && typeof raw(f) !== 'string') || integrationFieldProblem(f, raw(f))) : undefined;
        // A hand edit's problem no field shows: a setting it does not have, or settings that are not a set of them.
        const otherProblem = on && !working && !broken ? integrationProblem(site, id) : null;
        const add = async (e: FormEvent) => {
          e.preventDefault();
          for (const field of fields) {
            const p = integrationFieldProblem(field, typed[field.key] ?? '');
            if (p) return setAddProblem({ key: field.key, message: p });
          }
          // The form keeps what was typed until the change is taken: refused (the AI is changing the site), it is still there.
          setSaving(true);
          const settings = Object.fromEntries(Object.entries(typedSettings(integration, typed)).filter(([, v]) => v !== ''));
          // Both before the change is sent: the project can show the service added before the call returns.
          const to = { id, added: true };
          follow.current = to;
          setKept(id);
          const done = await onChange({ integrations: { [id]: settings } });
          setSaving(false);
          if (done !== null) stopAdding();
          else if (follow.current === to) follow.current = null;
        };
        return (
          <div className={`site-integration${on ? ' on' : ''}`} key={id} data-integration={id} hidden={!shows(integration)} onFocus={() => setFocused(id)} onBlur={(e) => e.currentTarget.contains(e.relatedTarget) || setFocused(null)} role="group" aria-labelledby={`integration-${id}`}>
            <div className="site-integration-head">
              <div className="site-integration-name">
                <span id={`integration-${id}`}>{name}</span>
                <span className="site-integration-summary" id={`integration-${id}-summary`}>
                  {working ? workingText : on ? `Added, but not counting visits until its ${broken ? settingName(broken) : 'settings'} ${broken ? 'is' : 'are'} corrected.${otherProblem ? ` ${otherProblem}` : ''}` : summary}
                  {on && integration.cookies && !asks && ' It sets cookies: where visitors must agree first, turn on Ask visitors for consent.'}
                </span>
              </div>
              {on ? (
                <button
                  type="button"
                  className="btn btn-sm site-integration-toggle"
                  aria-describedby={`integration-${id}-summary`}
                  onClick={async () => {
                    const to = { id, added: false };
                    follow.current = to;
                    setKept(id);
                    // Refused, the row stays added, with what is typed in it.
                    if ((await onChange({ integrations: { [id]: null } })) === null && follow.current === to) follow.current = null;
                  }}
                >
                  Remove<span className="sr-only"> {name}</span>
                </button>
              ) : (
                adding !== id && (
                  <button type="button" className="btn btn-sm site-integration-toggle" aria-describedby={`integration-${id}-summary`} disabled={saving} onClick={() => (setAdding(id), setTyped({}), setAddProblem(null))}>
                    Add<span className="sr-only"> {name}</span>
                  </button>
                )
              )}
            </div>
            {on &&
              fields.map((field) => {
                const stored = raw(field);
                // What a hand edit left that is not text shows as it is stored, so clearing it saves.
                const value = stored === undefined || typeof stored === 'string' ? saved(field) : JSON.stringify(stored);
                const problem = problems[`${id}.${field.key}`];
                const savedProblem = problem ? null : stored !== undefined && typeof stored !== 'string' ? 'What is saved here is not text.' : value || !field.optional ? integrationFieldProblem(field, value) : null;
                const shown = problem?.message ?? savedProblem;
                return (
                  <Field key={field.key} label={fieldLabel(field)} info={field.info} error={shown && <span role={problem ? 'alert' : undefined}>{shown}{problem && <span className="field-saved"> Not saved.</span>}</span>}>
                    <DraftInput
                      id={`integration-${id}-${field.key}`}
                      className="input site-code-id"
                      limit={field.max}
                      quietCount
                      spellCheck={false}
                      value={value}
                      placeholder={placeholderFor(field, site)}
                      reveal={revealSection('site-integrations')}
                      check={(v) => {
                        const p = integrationFieldProblem(field, v);
                        return p ? { message: p } : null;
                      }}
                      onProblem={(p) => setProblems((all) => ({ ...all, [`${id}.${field.key}`]: p }))}
                      onDirty={(dirty) => setUnsaved((all) => (!!all[`${id}.${field.key}`] === dirty ? all : { ...all, [`${id}.${field.key}`]: dirty }))}
                      onCommit={(v) => ((typeof stored === 'string' ? field.text(v) === value : stored === undefined && field.text(v) === '') ? undefined : onChange({ integrations: { [id]: { [field.key]: field.text(v) } } }))}
                    />
                  </Field>
                );
              })}
            {!on && adding === id && (
              <form className="site-integration-add" onSubmit={add} onKeyDown={(e) => e.key === 'Escape' && !saving && (e.preventDefault(), cancelAdding(id))}>
                {fields.map((field, i) => (
                  <Field key={field.key} label={fieldLabel(field)} info={field.info} error={addProblem?.key === field.key && <span role="alert">{addProblem.message}</span>}>
                    <input
                      id={`integration-${id}-new-${field.key}`}
                      className="input site-code-id"
                      value={typed[field.key] ?? ''}
                      readOnly={saving}
                      maxLength={field.max}
                      placeholder={placeholderFor(field, site)}
                      spellCheck={false}
                      autoComplete="off"
                      autoFocus={i === 0}
                      onChange={(e) => {
                        const v = e.target.value;
                        setTyped((t) => ({ ...t, [field.key]: v }));
                        setAddProblem(null);
                      }}
                    />
                  </Field>
                ))}
                <div className="site-integration-actions">
                  <button type="button" className="btn btn-sm" disabled={saving} onClick={() => cancelAdding(id)}>
                    Cancel<span className="sr-only"> adding {name}</span>
                  </button>
                  <button type="submit" className="btn btn-sm btn-primary" disabled={saving}>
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
export function VerificationFields({ site, onChange }: { site: SiteDoc; onChange: (patch: Record<string, unknown>, label: string) => unknown }) {
  return (
    <>
      <p className="site-code-note">Proves to a search engine that the website is yours. Paste the code, or the whole &lt;meta&gt; tag, it gives. The published website adds the tag to every page.</p>
      {VERIFICATION_SERVICES.map((service) => (
        <VerificationField key={service.id} service={service} site={site} onChange={onChange} />
      ))}
    </>
  );
}

function VerificationField({ service, site, onChange }: { service: VerificationService; site: SiteDoc; onChange: (patch: Record<string, unknown>, label: string) => unknown }) {
  const { id, name, meta } = service;
  // As stored: a hand edit can leave something other than a code, which is shown as text to be corrected.
  const own: unknown = site.verification && typeof site.verification === 'object' && !Array.isArray(site.verification) ? (site.verification as Record<string, unknown>)[id] : undefined;
  const saved = typeof own === 'string' ? own : own == null ? '' : JSON.stringify(own);
  // The code the website writes, if any.
  const usable = verificationCode(site, id);
  const [problem, setProblem] = useState<DraftProblem | null>(null);
  const [dirty, setDirty] = useState(false);
  // Set, but to something the website cannot use: it is built without it until it is corrected.
  const savedProblem = !dirty && own !== undefined && !usable ? ((typeof own === 'string' ? verificationProblem(id, own) : null) ?? 'What is saved here is not a code.') : null;
  const shown = problem?.message ?? savedProblem;
  const error = shown && (
    <span role={problem ? 'alert' : undefined}>
      {shown} <span className="field-saved">{problem ? (usable ? 'Not saved: the website keeps the code saved before.' : 'Not saved.') : 'The website is built without it until it is corrected.'}</span>
    </span>
  );
  return (
    <Field label={name} info={`The code from the ${meta} <meta> tag ${name} gives when you choose to verify with an HTML tag. Paste the code or the whole tag.`} error={error}>
      <DraftInput
        id={`site-verification-${id}`}
        className="input site-code-id"
        limit={VERIFICATION_INPUT_MAX}
        quietCount
        spellCheck={false}
        value={saved}
        placeholder={`<meta name="${meta}" content="…">`}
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
