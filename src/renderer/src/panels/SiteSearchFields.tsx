import { useState, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import type { ProjectState, SiteDoc } from '@shared/types';
import {
  checkSearchEndpoint,
  checkSearchPathPrefix,
  searchProvider,
  searchSocketSettings,
  SEARCH_ENDPOINT_MAX,
  SEARCH_ENDPOINT_REQUIRED,
  SEARCH_PATH_PREFIX_MAX,
  SEARCH_PROVIDERS,
  SEARCHSOCKET_SETUP_URL,
  UPSTASH_VECTOR_CONSOLE_URL,
  UPSTASH_VECTOR_ENV,
  type SearchSettingCheck
} from '@shared/site-search';
import { revealSiteSection } from '../lib/site-settings';
import { ChoiceField, DraftInput, Field, SwitchRow, type DraftProblem } from '../components/ui';

/** The section's closed heading: which search the website runs. */
export function siteSearchScope(site: SiteDoc): string {
  return searchProvider(site) === 'searchsocket' ? 'Upstash search' : 'Own index';
}

/** A link out to where Upstash search is set up, opened in the browser. */
function SetupLink({ url, children }: { url: string; children: ReactNode }) {
  return (
    <button type="button" className="link-btn site-search-link" data-url={url} onClick={() => void window.builder.app.openExternal(url)}>
      {children} <ExternalLink size={12} aria-hidden />
    </button>
  );
}

const refusal = (c: SearchSettingCheck): DraftProblem | null => (c.ok ? null : { message: c.message });
/** Saves a field's checked value, or refuses the text (false) without saving anything. */
const commitChecked = (c: SearchSettingCheck, save: (value: string) => unknown): unknown => (c.ok ? save(c.value) : false);
const stored = (site: SiteDoc, key: 'endpoint' | 'pathPrefix'): string => {
  const v = site.search && typeof site.search === 'object' ? site.search[key] : undefined;
  return typeof v === 'string' ? v : '';
};
const revealSearch = () => revealSiteSection('site-search');

/**
 * Site settings' Site search section (shared/site-search.ts): whether the Site search sections of the website search
 * the index written with it or ask Upstash search (a SearchSocket deployment the author hosts, keeping its index in
 * Upstash Vector), what it takes to set that up, and what they ask it.
 */
export function SiteSearchFields({ state, onChange }: { state: ProjectState; onChange: (patch: Record<string, unknown>) => unknown }) {
  const site = state.site;
  const provider = searchProvider(site);
  const settings = searchSocketSettings(site);
  const [endpointProblem, setEndpointProblem] = useState<DraftProblem | null>(null);
  const [prefixProblem, setPrefixProblem] = useState<DraftProblem | null>(null);
  const endpoint = stored(site, 'endpoint');
  const prefix = stored(site, 'pathPrefix');
  // What is wrong with a saved value (a hand edit) shows while the field shows it, as what a draft was refused for does.
  // What the author just typed and was refused is announced; what is wrong with the saved value is read with the field.
  const refused = (message: string) => <span role="alert">{message} Not saved.</span>;
  const endpointError = endpointProblem
    ? refused(endpointProblem.message)
    : endpoint && !settings.endpoint
      ? `${refusal(checkSearchEndpoint(endpoint))?.message ?? ''} Searches fail until it is corrected.`
      : undefined;
  const prefixError = prefixProblem ? refused(prefixProblem.message) : prefix ? refusal(checkSearchPathPrefix(prefix))?.message : undefined;
  const set = (patch: Record<string, unknown>) => onChange({ search: patch });
  // Upstash search chosen before it has a search address: its setup shows here, but the choice is saved only with the
  // address, so a curious click never leaves the website asking a server nobody has deployed.
  const [settingUp, setSettingUp] = useState(false);
  const pending = settingUp && provider !== 'searchsocket';
  const shown = pending ? 'searchsocket' : provider;
  const choose = (p: typeof provider) => {
    setSettingUp(p === 'searchsocket' && provider !== 'searchsocket' && !settings.endpoint);
    if (p !== provider && (p !== 'searchsocket' || settings.endpoint)) set({ provider: p });
  };
  // While Upstash search is on, its address can be changed but not cleared: the working one stays until the author
  // types another or chooses the site's own index, which keeps the address for a switch back.
  const checkEndpoint = (v: string): SearchSettingCheck => {
    const c = checkSearchEndpoint(v);
    return c.ok && !c.value && provider === 'searchsocket' ? { ok: false, message: SEARCH_ENDPOINT_REQUIRED } : c;
  };
  return (
    <>
      <ChoiceField
        label="Search with"
        full
        value={shown}
        options={SEARCH_PROVIDERS.map(([value, label]) => ({ value, label }))}
        hint="The site’s own index needs no setup. Upstash search also finds pages by what they mean, and needs a SearchSocket server you deploy."
        info="What the Site search sections of the website search. This site’s own index is written with the website and needs nothing else. Upstash search finds pages by what they mean as well as their words: SearchSocket, deployed by you, indexes the built website into an Upstash Vector index and answers the searches."
        onChange={choose}
      />
      {shown === 'searchsocket' && (
        <div className="agents-sub">
          <div className="site-search-setup" data-testid="site-search-setup">
            <p className="agents-intro">
              Upstash search needs an Upstash Vector index (Hybrid, embedding with openai/text-embedding-3-small and BM25) and a deployment
              running SearchSocket with {UPSTASH_VECTOR_ENV[0]} and {UPSTASH_VECTOR_ENV[1]} set on its server. Paste that deployment’s
              public search address below. The keys stay with the deployment, never in Site settings or the website.
            </p>
            <div className="site-search-links">
              <SetupLink url={UPSTASH_VECTOR_CONSOLE_URL}>Create an Upstash Vector index</SetupLink>
              <SetupLink url={SEARCHSOCKET_SETUP_URL}>Set up and deploy SearchSocket</SetupLink>
            </div>
          </div>
          <Field
            label="Search address"
            hint={
              endpointError
                ? undefined
                : pending
                  ? 'Upstash search starts once this is saved. Until then the site keeps its own index.'
                  : settings.endpoint
                    ? undefined
                    : 'Searches fail until it is set'
            }
            error={endpointError}
            info="The public search address of your SearchSocket deployment, usually ending in /api/search. It needs no key, and must let this website’s address ask it (its CORS origins)."
          >
            <DraftInput
              id="site-search-endpoint"
              keep="site:search.endpoint"
              // An address can carry a login (refused, but typed first): never kept outside the field for a crash.
              noCopy
              value={endpoint}
              placeholder="https://search.example.com/api/search"
              limit={SEARCH_ENDPOINT_MAX}
              check={(v) => refusal(checkEndpoint(v))}
              onProblem={setEndpointProblem}
              reveal={revealSearch}
              // Saved while Upstash search is being set up, the address turns it on with it, as one change.
              onCommit={(v) =>
                commitChecked(checkEndpoint(v), (value) => {
                  if (pending && value) setSettingUp(false);
                  return set(pending && value ? { provider: 'searchsocket', endpoint: value } : { endpoint: value });
                })
              }
            />
          </Field>
          <Field
            label="Only pages under"
            hint={prefixError ? undefined : 'Empty: the whole site'}
            error={prefixError}
            info="Results come only from pages whose address starts with this, such as /docs/."
          >
            <DraftInput
              id="site-search-path-prefix"
              keep="site:search.pathPrefix"
              value={prefix}
              placeholder="/"
              limit={SEARCH_PATH_PREFIX_MAX}
              check={(v) => refusal(checkSearchPathPrefix(v))}
              onProblem={setPrefixProblem}
              reveal={revealSearch}
              onCommit={(v) => commitChecked(checkSearchPathPrefix(v), (value) => set({ pathPrefix: value }))}
            />
          </Field>
          <SwitchRow
            id="site-search-scroll"
            checked={settings.scrollToText}
            onChange={(v) => set({ scrollToText: v })}
            label="Open results at the words found"
            info="A result opens its page scrolled to the part that matched, in browsers that can. Off: where the result’s address leads, usually the top of the page."
          />
          <div className="field-hint">
            The editor’s preview searches this site’s own index. The exported website asks Upstash search, and a Source export adds
            searchsocket.config.ts to index it.
          </div>
        </div>
      )}
    </>
  );
}
