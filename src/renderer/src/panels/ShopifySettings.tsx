/**
 * Site settings > Shopify (#3218): the store the site sells from. Three ways in (one of Shopify's demo stores, the
 * author's own store, or a new one made at Shopify and then connected), each tested in the main process before it is
 * saved, and what the test found said as one of the connection's states with what to do about it. Once connected:
 * test it again, read its catalogue again, replace its token, open its admin, switch a demo store for a live one, or
 * disconnect. A site with a server (in Developer mode) installs its /api/shopify endpoints here, with the store's
 * private token, which is typed in once, kept in the project's .env and never shown again. A demo store's website is
 * delivered only once the author allows a demo of it, labelled so on every page; and what components chose from
 * another store waits here to be chosen again from this one.
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { ExternalLink, Store, TriangleAlert } from 'lucide-react';
import { unresolvedShopifyBindings, type ShopifyBindingUse } from '@engine/shopify-bindings';
import { runsOnNode } from '@shared/deploy-target';
import { MOCK_SHOP_STORES, isShopifyConnection, type ShopifyConnection, type ShopifyMode } from '@shared/shopify/connection';
import { formatMoney } from '@shared/shopify/money';
import { REMEDIES, SHOPIFY_CREATE_STORE_URL, SHOPIFY_ENDPOINTS, SHOPIFY_PRIVATE_TOKEN_ENV, shopifyAdminUrl, type ShopifyCheck, type ShopifyChoice, type ShopifyConnectionState, type ShopifyDraft, type ShopifyEndpointsChange, type ShopifyFailure, type ShopifyStatus } from '@shared/shopify-setup';
import type { ProjectState } from '@shared/types';
import { api, confirmDialog, toast, useStore } from '../store';
import { Field, Segmented, SwitchRow } from '../components/ui';
import './ShopifySettings.css';

/** What each state is called beside the store. */
const STATE_LABELS: Record<ShopifyConnectionState, string> = {
  disconnected: 'Not connected',
  validating: 'Testing…',
  'connected-demo': 'Connected to a demo store',
  'connected-live': 'Connected',
  degraded: 'Connected, with a problem',
  'invalid-credentials': 'Credentials refused',
  'empty-catalog': 'No products on the storefront',
  offline: 'Can’t reach Shopify'
};

/** The tone a state is shown in. */
const tone = (state: ShopifyConnectionState): 'ok' | 'warn' | 'bad' | 'quiet' => (state === 'connected-live' || state === 'connected-demo' ? 'ok' : state === 'disconnected' || state === 'validating' ? 'quiet' : state === 'invalid-credentials' ? 'bad' : 'warn');

/** The three ways in. */
type Path = 'demo' | 'connect' | 'create';

const errorOf = (e: unknown): ShopifyFailure => ({ ok: false, message: e instanceof Error ? e.message : String(e) });

/** A connection as it is saved: a report of a test is shown only beside the connection it tested, token and all. */
const connectionKey = (c: ShopifyConnection) => JSON.stringify(c);

/** Whether a test found the store usable. */
const passes = (check: ShopifyCheck) => check.state === 'connected-demo' || check.state === 'connected-live' || check.state === 'empty-catalog';

/** The scope Site settings shows beside the section's title. */
export function shopifyScope(site: ProjectState['site']): string {
  const c = site.shopify;
  if (!c) return 'Not connected';
  if (!isShopifyConnection(c)) return 'Needs attention';
  return c.mode === 'mock' ? `Demo store (${c.shopDomain})` : c.shopDomain;
}

/** What a test found: the state, what it means, what to do, and the products and collections it read. */
function CheckReport({ check, mode }: { check: ShopifyCheck; mode: ShopifyMode }): ReactNode {
  const shop = check.shop;
  return (
    <div className="shopify-check" role="status">
      <p className={`shopify-state shopify-state-${tone(check.state)}`}>
        <strong>{STATE_LABELS[check.state]}</strong>
        {shop ? ` · ${shop.name}${shop.currency ? ` · ${shop.currency}` : ''}` : ''}
      </p>
      <p className="field-hint">{check.message}</p>
      {check.remedies.length > 0 && (
        <ul className="shopify-remedies">
          {check.remedies.map((r) => (
            <li key={r}>{REMEDIES[r]}</li>
          ))}
        </ul>
      )}
      {shop && shop.products.length > 0 && (
        <>
          <p className="ss-group-label">Products</p>
          <ul className="shopify-sample">
            {shop.products.map((p) => (
              <li key={p.id}>
                {p.imageUrl ? <img src={p.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="shopify-sample-blank" aria-hidden />}
                <span className="shopify-sample-title">{p.title}</span>
                {p.price && <span className="shopify-sample-price">{formatMoney(p.price, 'en')}</span>}
              </li>
            ))}
          </ul>
          {shop.moreProducts && <p className="field-hint">And more.</p>}
        </>
      )}
      {shop && shop.collections.length > 0 && (
        <p className="field-hint">
          Collections: {shop.collections.map((c) => c.title).join(', ')}
          {shop.moreCollections ? ', and more' : ''}
        </p>
      )}
      {mode === 'mock' && check.state === 'connected-demo' && <p className="field-hint">A demo store’s products are Shopify’s samples, and its checkout is not real.</p>}
    </div>
  );
}

/** What is under way, said to readers of the page as it starts and ends: always mounted, so each change is announced. */
function Progress({ text }: { text: string }): ReactNode {
  return (
    <p className={text ? 'shopify-state shopify-state-quiet' : 'sr-only'} role="status">
      {text}
    </p>
  );
}

/** A message beside a report, unless the report says it already. */
function Problem({ message, check }: { message?: string | null; check?: ShopifyCheck | null }): ReactNode {
  if (!message || message === check?.message) return null;
  return (
    <p className="field-hint shopify-error" role="alert">
      {message}
    </p>
  );
}

/** Choosing a store: a demo store, your own store, or a new one. Tests it, then saves it. */
function ConnectForm({ opening, current, startAt, onDone, onCancel }: { opening: string; current: ShopifyConnection | null; startAt: Path; onDone: (check: ShopifyCheck, connection: ShopifyConnection) => void; onCancel?: () => void }): ReactNode {
  const id = useId();
  const [path, setPath] = useState<Path>(startAt);
  const [demo, setDemo] = useState(current?.mode === 'mock' ? current.shopDomain : MOCK_SHOP_STORES[0].domain);
  const [domain, setDomain] = useState(current?.mode === 'live' ? current.shopDomain : '');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [found, setFound] = useState<{ key: string; check?: ShopifyCheck; message?: string } | null>(null);

  // The saved store with its token: an empty field keeps that token (the main process does the same).
  const keepsToken = current?.mode === 'live' && !!current.publicToken && domain.trim().toLowerCase() === current.shopDomain;
  const draft: ShopifyDraft | null = path === 'demo' ? { mode: 'mock', shopDomain: demo } : path === 'connect' ? { mode: 'live', shopDomain: domain.trim(), publicToken: token.trim() } : null;
  const key = JSON.stringify(draft);
  const shown = found && found.key === key ? found : null;
  const passed = !!shown?.check && passes(shown.check);

  const test = async () => {
    if (!draft || busy) return;
    setBusy('test');
    const r = await api.project.shopifyTest({ draft }, opening).catch(errorOf);
    setBusy(null);
    if (!r.ok && r.canceled) return;
    setFound(r.ok ? { key, check: r.check } : { key, message: r.message });
  };
  const save = async () => {
    if (!draft || busy) return;
    setBusy('save');
    const r = await api.project.shopifySave({ draft }, opening).catch(errorOf);
    setBusy(null);
    // Not saved: what the test found, and why it was not saved, both shown; a passing report alone would say it was.
    if (!r.ok) return setFound({ key, message: r.message, ...(r.check ? { check: r.check } : {}) });
    if (r.message) toast(r.message, 'info');
    onDone(r.check, r.connection);
  };

  return (
    <div className="shopify-connect">
      <Segmented<Path>
        label="Store"
        full
        value={path}
        onChange={(p) => !busy && setPath(p)}
        options={[
          { value: 'demo', label: 'Demo store', disabled: !!busy },
          { value: 'connect', label: 'My store', disabled: !!busy },
          { value: 'create', label: 'New store', disabled: !!busy }
        ]}
      />
      {path === 'demo' && (
        <Field label="Demo store" hint="Shopify’s own sample catalogs, with no account and no token. Its products are samples, and nothing can be bought." controlId={`${id}-demo`}>
          <select id={`${id}-demo`} className="input" value={demo} disabled={!!busy} onChange={(e) => setDemo(e.target.value)}>
            {MOCK_SHOP_STORES.map((s) => (
              <option key={s.domain} value={s.domain}>
                {s.name} ({s.domain})
              </option>
            ))}
          </select>
        </Field>
      )}
      {path === 'connect' && (
        <>
          <Field label="Store address" hint="Its permanent address, your-store.myshopify.com: Shopify admin > Settings > Domains." controlId={`${id}-domain`}>
            <input id={`${id}-domain`} className="input" value={domain} placeholder="your-store.myshopify.com" spellCheck={false} autoComplete="off" readOnly={!!busy} onChange={(e) => setDomain(e.target.value)} />
          </Field>
          <Field label="Public access token" hint={keepsToken ? 'Paste a new public access token to replace the saved one, or leave it empty to keep it.' : 'From Shopify admin > Sales channels > Headless > your storefront > Storefront API. It is public, and saved with the site. Leave it empty to read only what Shopify shows anyone.'} controlId={`${id}-token`}>
            <input id={`${id}-token`} className="input" value={token} placeholder={keepsToken ? 'Unchanged unless you paste a new one' : '32 letters and digits'} spellCheck={false} autoComplete="off" readOnly={!!busy} onChange={(e) => setToken(e.target.value)} />
          </Field>
          <p className="field-hint">A site with a server can also sign in with the storefront’s private access token: once the store is connected, install its endpoints here with the token (Developer mode). It is kept in the project’s .env, never with the site.</p>
        </>
      )}
      {path === 'create' && (
        <div className="shopify-create">
          <p className="field-hint">Make a store at Shopify, add the Headless channel to it, then come back and connect it as My store.</p>
          <div className="shopify-actions">
            <button type="button" className="btn btn-sm" onClick={() => void api.app.openExternal(SHOPIFY_CREATE_STORE_URL)}>
              <ExternalLink size={14} aria-hidden /> Create a store at Shopify
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setPath('connect')}>
              I have a store: connect it
            </button>
          </div>
        </div>
      )}
      <Progress text={busy === 'test' ? STATE_LABELS.validating : busy === 'save' ? 'Saving…' : ''} />
      {shown?.check && draft && <CheckReport check={shown.check} mode={draft.mode} />}
      <Problem message={shown?.message} check={shown?.check} />
      <div className="shopify-actions">
        {busy === 'test' && (
          <button type="button" className="btn btn-sm" onClick={() => void api.project.shopifyCancel()}>
            Stop
          </button>
        )}
        {onCancel && (
          <button type="button" className="btn btn-sm" disabled={!!busy} onClick={onCancel}>
            Cancel
          </button>
        )}
        {path !== 'create' && (
          <>
            <button type="button" className={`btn btn-sm${passed ? '' : ' btn-primary'}`} disabled={!draft || !!busy || (path === 'connect' && !domain.trim())} onClick={() => void test()}>
              Test connection
            </button>
            <button type="button" className={`btn btn-sm${passed ? ' btn-primary' : ''}`} disabled={!passed || !!busy} onClick={() => void save()}>
              {current ? (current.mode === 'mock' && draft?.mode === 'live' ? 'Switch to this store' : 'Save') : 'Connect'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The site's endpoints, in a site with a server: installed or not, and the private token they sign in with. Installing
 * again finishes an install that stopped partway, and points endpoints that name another store at this one.
 */
function EndpointsPart({ opening, connection, status, refresh, held, onChecked }: { opening: string; connection: ShopifyConnection; status: ShopifyStatus; refresh: () => void; held: boolean; onChecked: (check: ShopifyCheck) => void }): ReactNode {
  const id = useId();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<ShopifyFailure | null>(null);
  const e = status.endpoints!;
  const live = connection.mode === 'live';
  const hasToken = !!e.local[SHOPIFY_PRIVATE_TOKEN_ENV];
  const none = e.installed.length === 0 && e.changed.length === 0;
  // Installed, but for another store, with a private token and no store named, or a variable they read not declared.
  // With neither a store nor a token in .env, they ask the site's store as a browser would (#3222).
  const named = e.domain?.trim().toLowerCase() || null;
  const elsewhere = e.installed.length > 0 && ((named ? named !== connection.shopDomain : hasToken) || !e.declared);
  const repair = !none && e.changed.length === 0 && (e.missing.length > 0 || elsewhere);
  const off = busy || held;
  const run = async (task: () => Promise<ShopifyEndpointsChange>, done: string) => {
    if (off) return;
    setBusy(true);
    setFailed(null);
    const r = await task().catch(errorOf);
    setBusy(false);
    if (!r.ok) return r.canceled ? undefined : setFailed(r);
    setToken('');
    if (r.check) onChecked(r.check);
    toast(done, 'info');
    refresh();
  };
  const install = (label: string, done: string, primary = false) => (
    <button type="button" className={`btn btn-sm${primary ? ' btn-primary' : ''}`} disabled={off} onClick={() => void run(() => api.project.shopifyInstallEndpoints({ connectionId: connection.connectionId, ...(token.trim() ? { privateToken: token.trim() } : {}) }, opening), done)}>
      {label}
    </button>
  );
  const tokenField = live && (
    <Field label="Private access token" hint={`Optional. Signs the endpoints in as a server (Shopify admin > Sales channels > Headless > Private access token), kept in the project’s .env as ${SHOPIFY_PRIVATE_TOKEN_ENV} and never shown again.`} controlId={`${id}-private`}>
      <input id={`${id}-private`} className="input" type="password" value={token} autoComplete="off" spellCheck={false} readOnly={off} placeholder={hasToken ? 'Saved: paste a new one to replace it' : 'shpss_…'} onChange={(ev) => setToken(ev.target.value)} />
    </Field>
  );
  return (
    <div className="ss-group shopify-endpoints">
      <p className="ss-group-label">Server endpoints</p>
      {none ? (
        <>
          <p className="field-hint">Installs {SHOPIFY_ENDPOINTS.map((x) => x.route).join(', ')} in the site’s own code, so its pages can read the catalog and keep a visitor’s cart through the site’s server.</p>
          {tokenField}
          <div className="shopify-actions">{install('Install endpoints', 'Installed the Shopify endpoints.', true)}</div>
        </>
      ) : (
        <>
          <ul className="shopify-files">
            {SHOPIFY_ENDPOINTS.map((x) => (
              <li key={x.route}>
                <code>
                  {x.method} {x.route}
                </code>
                {e.changed.some((f) => f.includes(`${x.route}/`)) ? ' · changed by you' : e.missing.some((f) => f.includes(`${x.route}/`)) ? ' · not there' : ''}
              </li>
            ))}
          </ul>
          {elsewhere && <p className="field-hint shopify-error">{!e.declared ? 'An install stopped partway: a variable the endpoints read is not declared.' : e.domain ? `The endpoints name ${e.domain} in .env, not this store, so they answer nothing.` : 'The private token in .env names no store, so the endpoints answer nothing.'}</p>}
          {!elsewhere && live && <p className="field-hint">{hasToken ? 'Signs in with the private token saved in .env.' : 'Signs in with the public token: give it a private token to sign in as a server.'}</p>}
          {tokenField}
          <div className="shopify-actions">
            {repair && install(e.missing.length > 0 ? 'Install the missing endpoints' : !e.declared ? 'Finish installing' : 'Point them at this store', 'The Shopify endpoints are set up for this store.', true)}
            {live && !repair && (
              <button type="button" className="btn btn-sm" disabled={off || !token.trim()} onClick={() => void run(() => api.project.shopifySetPrivateToken({ connectionId: connection.connectionId, privateToken: token.trim() }, opening), 'Replaced the private token.')}>
                {hasToken ? 'Replace token' : 'Save token'}
              </button>
            )}
            {live && hasToken && !repair && (
              <button type="button" className="btn btn-sm" disabled={off} onClick={() => void run(() => api.project.shopifySetPrivateToken({ connectionId: connection.connectionId, privateToken: null }, opening), 'Removed the private token from .env.')}>
                Remove token
              </button>
            )}
          </div>
        </>
      )}
      <Progress text={busy ? 'Working…' : ''} />
      {failed?.check && <CheckReport check={failed.check} mode={connection.mode} />}
      <Problem message={failed?.message} check={failed?.check} />
    </div>
  );
}

/** One product or collection a component chose from another store: choose it again from this one. */
function Remap({ opening, use, connectionId, held, readOnly }: { opening: string; use: ShopifyBindingUse; connectionId: string; held: boolean; readOnly: boolean }): ReactNode {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(use.binding.handle.replace(/-/g, ' '));
  const [found, setFound] = useState<{ query: string; choices: ShopifyChoice[]; after: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kind = use.binding.kind;
  const off = busy || held;
  // A search's results, while the words searched are still the ones in the box.
  const shown = found && found.query === query ? found : null;
  const search = async (more: boolean) => {
    if (off) return;
    const q = more && shown ? shown.query : query;
    setBusy(true);
    setError(null);
    const r = await api.project.shopifyCatalogue({ kind, search: q, ...(more && shown?.after ? { after: shown.after } : {}) }, opening).catch(errorOf);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    if (r.connectionId !== connectionId) return setError('The site’s store changed meanwhile. Search again.');
    setFound({ query: q, choices: more && shown ? [...shown.choices, ...r.items] : r.items, after: r.cursor });
  };
  const choose = async (c: ShopifyChoice) => {
    if (off) return;
    setBusy(true);
    const r = await api.project.shopifyRemap({ connectionId, place: use.place, from: use.binding, id: c.id }, opening).catch(errorOf);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    toast(`${use.label} shows “${c.title}” now.`, 'info');
  };
  return (
    <li className="shopify-unresolved">
      <span>
        {use.label}: {kind} <code>{use.binding.handle}</code>
      </span>
      {readOnly ? null : !open ? (
        <button type="button" className="btn btn-sm" disabled={held} onClick={() => setOpen(true)}>
          Choose again
        </button>
      ) : (
        <div className="shopify-remap">
          <div className="shopify-actions">
            <input aria-label={`Search the store’s ${kind}s`} id={`${id}-q`} className="input" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void search(false)} />
            <button type="button" className="btn btn-sm" disabled={off} onClick={() => void search(false)}>
              Search
            </button>
          </div>
          {shown && shown.choices.length === 0 && <p className="field-hint">Nothing in the store matches.</p>}
          {shown && shown.choices.length > 0 && (
            <ul className="shopify-choices">
              {shown.choices.map((c) => (
                <li key={c.id}>
                  <button type="button" className="link-btn" disabled={off} onClick={() => void choose(c)}>
                    {c.title}
                  </button>{' '}
                  <code>{c.handle}</code>
                </li>
              ))}
            </ul>
          )}
          {shown?.after && (
            <button type="button" className="btn btn-sm" disabled={off} onClick={() => void search(true)}>
              More
            </button>
          )}
          {error && (
            <p className="field-hint shopify-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/** How many of the products and collections chosen from another store are listed at a time. */
const UNRESOLVED_PAGE = 50;

/** The Shopify section's body. */
export function ShopifySettings(): ReactNode {
  const snap = useStore((s) => s.snapshot);
  const developer = useStore((s) => !!s.settings?.developerMode);
  const [editing, setEditing] = useState<Path | null>(null);
  const [check, setCheck] = useState<{ key: string; check: ShopifyCheck } | null>(null);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ key: string; status: ShopifyStatus } | null>(null);
  const [asked, setAsked] = useState(0);
  const [listed, setListed] = useState(UNRESOLVED_PAGE);
  const opening = snap?.workspaceKey ?? '';
  const state = snap?.state;
  const raw = state?.site.shopify;
  const connection = isShopifyConnection(raw) ? raw : null;
  const connectionId = connection?.connectionId ?? null;
  const key = connection ? connectionKey(connection) : '';
  const server = !!state && runsOnNode(state.site);

  useEffect(() => {
    if (!opening) return;
    let live = true;
    void api.project
      .shopifyStatus(opening)
      .then((r) => live && setStatus(r.ok ? { key, status: r.status } : null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [opening, key, developer, server, asked]);

  if (!snap || !state) return null;
  const refresh = () => setAsked((n) => n + 1);
  // What the main process said of the connection as it is now, never of one before it.
  const shownStatus = status && status.key === key ? status.status : null;
  const shownCheck = check && check.key === key ? check.check : null;
  const unresolved = unresolvedShopifyBindings(state);
  const readOnly = !!snap.readOnly;

  const testNow = async () => {
    if (testing) return;
    const tested = key;
    setTesting(true);
    const r = await api.project.shopifyTest({}, opening).catch(errorOf);
    setTesting(false);
    if (r.ok) setCheck({ key: tested, check: r.check });
    else if (!r.canceled) toast(r.message, 'error');
  };
  const disconnect = async (c: ShopifyConnection) => {
    // What goes with the store, as it is on disk now: never what the panel was told before.
    const fresh = await api.project.shopifyStatus(opening).catch(errorOf);
    if (!fresh.ok) return toast(fresh.message, 'error');
    setStatus({ key, status: fresh.status });
    const e = fresh.status.endpoints;
    if (e?.changed.length) return toast(`${e.changed.join(', ')} changed since it was installed and imports what the site makes only while it sells from a store. Remove it in API endpoints, or put it back as it was, then disconnect.`, 'error');
    const yes = await confirmDialog({
      title: 'Disconnect the Shopify store?',
      body: 'The site stops selling from it. Products and collections components chose from it show nothing until a store is connected again and they are chosen again.',
      confirmLabel: 'Disconnect',
      tone: 'caution',
      details: e?.installed.length
        ? [
            { kind: 'lose', text: 'The site’s /api/shopify endpoints are removed, with the store’s address and private token in .env.' },
            { kind: 'undo', text: 'Undo connects the store again, with what components chose from it, but not the endpoints or private token removed with it: install those here again.' }
          ]
        : [{ kind: 'undo', text: 'Undo connects the store again, with what components chose from it.' }]
    });
    if (!yes) return;
    const r = await api.project.shopifyDisconnect({ connectionId: c.connectionId, endpoints: !!e?.installed.length }, opening).catch(errorOf);
    if (!r.ok) {
      refresh();
      return toast(r.message, 'error');
    }
    setCheck(null);
    if (r.message) toast(r.message, 'info');
    refresh();
  };
  const allowDemo = async (allow: boolean) => {
    const r = await api.project.shopifyAllowDemo(allow, opening).catch(errorOf);
    if (!r.ok) return toast(r.message, 'error');
    refresh();
  };
  const saved = (c: ShopifyCheck, to: ShopifyConnection) => {
    setEditing(null);
    // Shown once the editor shows the connection as saved.
    setCheck({ key: connectionKey(to), check: c });
  };

  if (raw && !connection)
    return (
      <div className="shopify-settings">
        <p className="field-hint shopify-error">
          <TriangleAlert size={14} aria-hidden /> The site’s Shopify connection in siteorigin/site.json was changed by hand and can’t be used. Connect a store again to replace it.
        </p>
        {readOnly ? <p className="field-hint">{snap.readOnly?.reason}</p> : <ConnectForm opening={opening} current={null} startAt="demo" onDone={saved} />}
      </div>
    );

  if (!connection || editing)
    return (
      <div className="shopify-settings">
        {!connection && (
          <p className="field-hint">
            <Store size={14} aria-hidden /> Sell from a Shopify store: its products, prices and checkout, in the site’s own pages. Start with a demo store, and switch to your own whenever it is ready: layouts and styles stay as they are.
          </p>
        )}
        {readOnly ? (
          <p className="field-hint">{snap.readOnly?.reason}</p>
        ) : (
          <ConnectForm key={`${connectionId}-${editing}`} opening={opening} current={connection} startAt={editing ?? 'demo'} onDone={saved} onCancel={connection ? () => setEditing(null) : undefined} />
        )}
      </div>
    );

  const admin = shopifyAdminUrl(connection);
  return (
    <div className="shopify-settings">
      <p className="shopify-summary">
        <strong>{connection.mode === 'mock' ? `${MOCK_SHOP_STORES.find((m) => m.domain === connection.shopDomain)?.name ?? 'Mock.shop'} demo store` : connection.shopDomain}</strong>
        <span className="field-hint"> · {connection.mode === 'mock' ? connection.shopDomain : connection.publicToken ? 'public token saved' : 'no token'}</span>
      </p>
      <Progress text={testing ? STATE_LABELS.validating : ''} />
      {shownCheck && !testing && <CheckReport check={shownCheck} mode={connection.mode} />}
      {!readOnly && (
        <div className="shopify-actions">
          <button type="button" className="btn btn-sm" disabled={testing} onClick={() => void testNow()}>
            {shownCheck ? 'Refresh catalog' : 'Test connection'}
          </button>
          {testing && (
            <button type="button" className="btn btn-sm" onClick={() => void api.project.shopifyCancel()}>
              Stop
            </button>
          )}
          {connection.mode === 'mock' ? (
            <button type="button" className="btn btn-sm btn-primary" disabled={testing} onClick={() => setEditing('connect')}>
              Switch to my store
            </button>
          ) : (
            <button type="button" className="btn btn-sm" disabled={testing} onClick={() => setEditing('connect')}>
              Replace token
            </button>
          )}
          {admin && (
            <button type="button" className="btn btn-sm" onClick={() => void api.app.openExternal(admin)}>
              <ExternalLink size={14} aria-hidden /> Open Shopify admin
            </button>
          )}
          <button type="button" className="btn btn-sm" disabled={testing} onClick={() => void disconnect(connection)}>
            Disconnect
          </button>
        </div>
      )}

      {connection.mode === 'mock' && !readOnly && (
        <div className="ss-group">
          <SwitchRow
            checked={!!shownStatus?.demoAllowed}
            disabled={testing}
            onChange={(v) => void allowDemo(v)}
            label="Allow a demo website"
            hint="A demo store’s website is not exported, published or pushed as a shop. Allow it to deliver one labeled “Demo store” on every page, until the project is closed."
          />
        </div>
      )}

      {unresolved.length > 0 && (
        <div className="ss-group">
          <p className="ss-group-label">
            <TriangleAlert size={14} aria-hidden /> Chosen from another store ({unresolved.length})
          </p>
          <p className="field-hint">These were chosen from a store the site is no longer connected to, so they show nothing. Choose each again from this store.</p>
          <ul className="shopify-unresolved-list">
            {unresolved.slice(0, listed).map((u) => (
              <Remap key={`${connection.connectionId}:${JSON.stringify(u.place)}`} opening={opening} use={u} connectionId={connection.connectionId} held={testing} readOnly={readOnly} />
            ))}
          </ul>
          {unresolved.length > listed && (
            <button type="button" className="btn btn-sm" onClick={() => setListed((n) => n + UNRESOLVED_PAGE)}>
              Show {Math.min(UNRESOLVED_PAGE, unresolved.length - listed)} more
            </button>
          )}
        </div>
      )}

      {shownStatus?.endpoints && developer && server && !readOnly && <EndpointsPart key={connection.connectionId} opening={opening} connection={connection} status={shownStatus} refresh={refresh} held={testing} onChecked={(c) => setCheck({ key, check: c })} />}
      {server && !developer && <p className="field-hint">The site’s server endpoints for the store are installed here with Developer mode on, in App settings &gt; General.</p>}
    </div>
  );
}
