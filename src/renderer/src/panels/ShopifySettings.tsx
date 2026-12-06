/**
 * Site settings > Shopify (#3218): the store the site sells from. Three ways in (one of Shopify's demo stores, the
 * author's own store, or a new one made at Shopify and then connected), each tested in the main process before it is
 * saved, and what the test found said as one of the connection's states with what to do about it. Once connected, the
 * store leads: whether it works, which store it is, and Disconnect beside it, then what to do next (switch a demo store
 * for a live one, test it again, replace its token, open its admin), then a sample of its catalogue. A test of a store
 * not yet saved never says "Connected": it says the test passed, and nothing changes until it is connected. Replacing
 * the token keeps the store; switching to another names the store it replaces. A site with a server (in Developer
 * mode) installs its /api/shopify endpoints here, with the store's private token, which is typed in once, kept in the
 * project's .env and never shown again. A demo store's website is delivered only once the author allows a demo of it,
 * labelled so on every page; and what components chose from another store waits here to be chosen again from this one.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, CircleDashed, ExternalLink, Plus, ShoppingBag, Store, TriangleAlert } from 'lucide-react';
import { unresolvedShopifyBindings, type ShopifyBindingUse } from '@engine/shopify-bindings';
import { runsOnNode } from '@shared/deploy-target';
import {
  MOCK_SHOP_STORES,
  isShopifyConnection,
  parseShopDomain,
  publicTokenProblem,
  type ShopifyConnection,
  type ShopifyMode
} from '@shared/shopify/connection';
import { formatMoney } from '@shared/shopify/money';
import {
  REMEDIES,
  SHOPIFY_CREATE_STORE_URL,
  SHOPIFY_ENDPOINTS,
  SHOPIFY_PRIVATE_TOKEN_ENV,
  SHOPIFY_TOKENS_PATH,
  shopifyAdminUrl,
  type ShopifyCheck,
  type ShopifyChoice,
  type ShopifyConnectionState,
  type ShopifyDraft,
  type ShopifyEndpointsChange,
  type ShopifyFailure,
  type ShopifyRemedy,
  type ShopifyShop,
  type ShopifyStatus
} from '@shared/shopify-setup';
import type { ProjectState } from '@shared/types';
import { api, confirmDialog, toast, useStore } from '../store';
import { Field, Segmented, Spinner, SwitchRow } from '../components/ui';
import './ShopifySettings.css';

/** Shopify's own page on finding a Headless storefront's public access token. */
const TOKEN_HELP_URL = 'https://shopify.dev/docs/storefronts/headless/building-with-the-storefront-api/manage-headless-channels';

type CheckState = ShopifyCheck['state'];

/** What a test of the saved store found, beside the store. */
const SAVED_LABELS: Record<CheckState, string> = {
  'connected-demo': 'Connected',
  'connected-live': 'Connected',
  degraded: 'Connected, with a problem',
  'invalid-credentials': 'Credentials refused',
  'empty-catalog': 'Connected, with no products',
  offline: 'Can’t reach Shopify'
};

/** What a test of the saved store found, as its line says it: an address with no store is not a refused token. */
const savedLabel = (check: ShopifyCheck) =>
  check.state === 'invalid-credentials' && check.remedies.includes('domain') ? 'Store not found' : SAVED_LABELS[check.state];

/** What a test of a store not yet saved found: never "Connected", since nothing is until it is saved. */
const DRAFT_LABELS: Record<CheckState, string> = {
  'connected-demo': 'Test passed',
  'connected-live': 'Test passed',
  degraded: 'Store unavailable',
  'invalid-credentials': 'Credentials refused',
  'empty-catalog': 'No products or collections on the storefront',
  offline: 'Can’t reach Shopify'
};

type Tone = 'ok' | 'warn' | 'bad';

/**
 * The tone a state is shown in: its glyph's colour, never its words'. A store not yet saved that can't be connected is a
 * failure (red); an empty catalogue, which can be, is a warning. A saved store that can't be reached now is a warning:
 * the site still sells from it.
 */
const tone = (state: CheckState, draft?: boolean): Tone =>
  state === 'connected-live' || state === 'connected-demo'
    ? 'ok'
    : state === 'invalid-credentials' || (draft && state !== 'empty-catalog')
      ? 'bad'
      : 'warn';

/** A state's glyph: the hue is never the only sign (tokens.css). */
function StateGlyph({ tone: t }: { tone: Tone | 'quiet' | 'none' }): ReactNode {
  if (t === 'ok') return <CircleCheck aria-hidden />;
  if (t === 'bad') return <CircleAlert aria-hidden />;
  if (t === 'warn') return <TriangleAlert aria-hidden />;
  // Saved, not tested since: a dashed ring, which no other state uses. No store at all: the store itself.
  if (t === 'quiet') return <CircleDashed aria-hidden />;
  return <Store aria-hidden />;
}

/** The ways in, for a site with no store yet. */
type Path = 'demo' | 'connect' | 'create';

/** What the form is for: a first store, another store in place of the saved one, or a new token for the saved one. */
type Purpose = 'new' | 'switch' | 'token';

const errorOf = (e: unknown): ShopifyFailure => ({ ok: false, message: e instanceof Error ? e.message : String(e) });

/** A connection as it is saved: a report of a test is shown only beside the connection it tested, token and all. */
const connectionKey = (c: ShopifyConnection) => JSON.stringify(c);

/** Whether a test found the store usable. */
const passes = (check: ShopifyCheck) =>
  check.state === 'connected-demo' || check.state === 'connected-live' || check.state === 'empty-catalog';

/** A demo store's name, as the editor calls it everywhere ("Apparel demo store"), whatever Shopify answers for it. */
const demoName = (domain: string) => `${MOCK_SHOP_STORES.find((m) => m.domain === domain)?.name ?? 'Mock.shop'} demo store`;

/** What the store is called: a demo store by its catalogue, a live one by the name its test read, else its address. */
const storeName = (mode: ShopifyMode, domain: string, shop?: ShopifyShop | null) =>
  mode === 'mock' ? demoName(domain) : (shop?.name ?? domain);

/** The scope Site settings shows beside the section's title. */
export function shopifyScope(site: ProjectState['site']): string {
  const c = site.shopify;
  if (!c) return 'Not connected';
  if (!isShopifyConnection(c)) return 'Needs attention';
  return c.mode === 'mock' ? `Demo store (${c.shopDomain})` : c.shopDomain;
}

/**
 * What a test found: its state with a glyph, the store it reached, what it means and what to do. A draft that passed, or
 * reached a store with nothing on its storefront, says so in a label; anything else leads with what Shopify said. The
 * whole report is one region: an alert when the store can't be used, never the catalogue. For a live store a draft
 * reached, the report links to its admin, where most of the fixes are made. `draft` for a store not yet saved; `note`
 * for a line after it; `tokenRemedy` for a refused token's fix where an empty token is not one.
 */
function CheckResult({
  check,
  mode,
  domain,
  draft,
  note,
  id,
  tokenRemedy
}: {
  check: ShopifyCheck;
  mode: ShopifyMode;
  domain: string;
  draft?: boolean;
  note?: ReactNode;
  id?: string;
  tokenRemedy?: string;
}): ReactNode {
  const t = tone(check.state, draft);
  const shop = check.shop;
  const labelled = draft && passes(check);
  const head = labelled ? DRAFT_LABELS[check.state] : check.message.replace(/\.$/, '');
  // The store a draft reached (or the address it tried); a saved store is named on its own line already.
  const named = draft && (shop || domain) ? storeName(mode, domain, shop) : '';
  const remedy = (r: ShopifyRemedy) => (r === 'token' && tokenRemedy ? tokenRemedy : REMEDIES[r]);
  const working = check.state === 'connected-demo' || check.state === 'connected-live';
  const parsed = parseShopDomain(domain);
  const admin =
    draft && !working && check.state !== 'offline' && !check.remedies.includes('domain') && parsed
      ? shopifyAdminUrl({ mode, shopDomain: parsed })
      : null;
  // Publishing to a channel never fixes a refused token: that advice belongs to an empty storefront.
  const remedies =
    check.state === 'invalid-credentials' && check.remedies.includes('token')
      ? check.remedies.filter((r) => r !== 'headless-channel')
      : check.remedies;
  const [only, ...more] = remedies;
  return (
    <div className={`shopify-result is-${t}`} id={id}>
      <div className="shopify-result-said" role={passes(check) ? undefined : 'alert'}>
        <p className="shopify-result-head">
          <StateGlyph tone={t} />
          <span>
            <strong>{head}</strong>
            {named && (
              <span className="shopify-result-shop">
                {named}
                {shop?.currency ? <span className="shopify-result-currency">Prices in {shop.currency}</span> : null}
              </span>
            )}
          </span>
        </p>
        {only && !more.length && <p className="shopify-result-text">{remedy(only)}</p>}
        {more.length > 0 && (
          <ul className="shopify-remedies">
            {remedies.map((r) => (
              <li key={r}>{remedy(r)}</li>
            ))}
          </ul>
        )}
      </div>
      {admin && (
        <p className="shopify-result-text">
          <ShopifyLink url={admin}>Open Shopify admin</ShopifyLink>
        </p>
      )}
      {check.checkoutNotice && <p className="shopify-result-text shopify-checkout-notice">{check.checkoutNotice}</p>}
      {note && <p className="shopify-result-text shopify-result-note">{note}</p>}
    </div>
  );
}

/** A product's picture, or a plain tile when it has none or it doesn't load: never the browser's broken image. */
function Thumb({ url }: { url: string | null }): ReactNode {
  const [failed, setFailed] = useState(false);
  if (!url || failed) return <span className="shopify-thumb is-blank" aria-hidden />;
  return <img className="shopify-thumb" src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

/** The first products and collections a test read: evidence that this is the store, kept small. */
function Catalogue({ shop }: { shop: ShopifyShop }): ReactNode {
  if (!shop.products.length && !shop.collections.length) return null;
  return (
    <div className="shopify-catalog">
      {shop.products.length > 0 && (
        <>
          <p className="shopify-catalog-label">
            Products <span>{shop.moreProducts ? `(the first ${shop.products.length})` : `(${shop.products.length})`}</span>
          </p>
          <ul className="shopify-sample">
            {shop.products.map((p) => (
              <li key={p.id}>
                <Thumb url={p.imageUrl} />
                <span className="shopify-sample-text">
                  <span className="shopify-sample-title">{p.title}</span>
                  {p.price && <span className="shopify-sample-price">{formatMoney(p.price, 'en')}</span>}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {shop.collections.length > 0 && (
        <p className="shopify-collections">
          <span className="shopify-catalog-label">Collections</span> {shop.collections.map((c) => c.title).join(', ')}
          {shop.moreCollections ? ', and more' : ''}
        </p>
      )}
    </div>
  );
}

/** What is under way, and what a test came to, for readers of the page: always mounted, so each change is announced. */
function Announce({ text }: { text: string }): ReactNode {
  return (
    <p className="sr-only" role="status">
      {text}
    </p>
  );
}

/** What is under way, shown and announced (the endpoints' install). */
function Progress({ text }: { text: string }): ReactNode {
  return (
    <p className={text ? 'shopify-progress' : 'sr-only'} role="status">
      {text && <Spinner decorative />}
      {text}
    </p>
  );
}

/** A message beside a report, unless the report says it already. */
function Problem({ message, check }: { message?: string | null; check?: ShopifyCheck | null }): ReactNode {
  if (!message || message === check?.message) return null;
  return (
    <p className="shopify-problem" role="alert">
      <CircleAlert aria-hidden /> <span>{message}</span>
    </p>
  );
}

/** A link out to Shopify, opened in the browser: the same style and trailing glyph as Publish's (HostLink). */
function ShopifyLink({ url, children, primary }: { url: string; children: ReactNode; primary?: boolean }): ReactNode {
  return (
    <button
      type="button"
      className={primary ? 'btn btn-sm btn-primary shopify-go' : 'link-btn shopify-link'}
      onClick={() => void api.app.openExternal(url)}
    >
      {children} <ExternalLink aria-hidden />
    </button>
  );
}

/**
 * A button's label, and the label it has while its work is under way, stacked in one place: the button keeps its width,
 * so nothing after it moves, and only the label shown is read out.
 */
function BusyLabel({ busy, idle, working }: { busy: boolean; idle: string; working: string }): ReactNode {
  return (
    <span className="shopify-swap" data-busy={busy || undefined}>
      <span>{idle}</span>
      <span>
        <Spinner decorative />
        {working}
      </span>
    </span>
  );
}

/** What to do about a refused token where the form can't fall back on an empty one: the token form, or a test with none. */
const TOKEN_ONLY_REMEDY = `Check the token: copy the Storefront API public access token from ${SHOPIFY_TOKENS_PATH}.`;
const TOKENLESS_REMEDY = `Add the storefront’s token: copy the Storefront API public access token from ${SHOPIFY_TOKENS_PATH}.`;

/** Said when a private or Admin token is pasted, which is cleared from the field at once. */
const PRIVATE_CLEARED =
  'That was a private or Admin token, so it was cleared: it must never be saved with the site. Paste the storefront’s public access token';

/**
 * Choosing a store and testing it, then saving it. `new`: the three ways in. `switch`: another store in place of the
 * saved one, which it names with what that means first. `token`: a new public token for the saved store, whose address
 * stays. A test that passes makes the save the form's one primary action; the catalogue it read follows the buttons, so
 * they stay in view. Return in a field always tests: saving is only ever the save button, pressed. What is missing or
 * mistyped is said at its field when Test is pressed, and a private token is cleared as soon as it is pasted.
 */
function ConnectForm({
  opening,
  current,
  currentName,
  purpose,
  onDone,
  onCancel,
  onPurpose
}: {
  opening: string;
  current: ShopifyConnection | null;
  currentName?: string;
  purpose: Purpose;
  onDone: (check: ShopifyCheck, connection: ShopifyConnection) => void;
  onCancel?: (stoppedTest: boolean) => void;
  onPurpose?: (p: Purpose) => void;
}): ReactNode {
  const id = useId();
  const testButton = useRef<HTMLButtonElement>(null);
  // The test that is current: the answer to one stopped or overtaken is dropped.
  const run = useRef(0);
  const [path, setPath] = useState<Path>(purpose === 'new' ? 'demo' : 'connect');
  const [demo, setDemo] = useState(current?.mode === 'mock' ? current.shopDomain : MOCK_SHOP_STORES[0].domain);
  const [domain, setDomain] = useState(purpose === 'token' && current ? current.shopDomain : '');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [found, setFound] = useState<{ key: string; check?: ShopifyCheck; message?: string; attempt: number } | null>(null);
  // Set once Test is pressed with something missing or mistyped: from then on each field says what it needs.
  const [tried, setTried] = useState(false);
  const [cleared, setCleared] = useState(false);
  const [stopped, setStopped] = useState(false);

  // Arriving to switch or to replace the token, the first field to fill is where the keyboard is.
  useEffect(() => {
    if (purpose !== 'new') document.getElementById(`${id}-${purpose === 'token' ? 'token' : 'domain'}`)?.focus();
  }, [id, purpose]);

  // The keyboard goes to a field once React has drawn what it says.
  const focusLater = (field: string) => requestAnimationFrame(() => document.getElementById(`${id}-${field}`)?.focus());

  // The saved store with its token: an empty field keeps that token (the main process does the same).
  const keepsToken = current?.mode === 'live' && !!current.publicToken && domain.trim().toLowerCase() === current.shopDomain;
  const draft: ShopifyDraft | null =
    path === 'demo'
      ? { mode: 'mock', shopDomain: demo }
      : path === 'connect'
        ? { mode: 'live', shopDomain: domain.trim(), publicToken: token.trim() }
        : null;
  const key = JSON.stringify(draft);
  const shown = found && found.key === key ? found : null;
  const passed = !!shown?.check && passes(shown.check);
  const refused = shown?.check?.state === 'invalid-credentials' ? shown.check : null;
  const asksAddress = path === 'connect' && purpose !== 'token';
  // A live store's address: a demo store's is chosen from the catalogues, never typed.
  const parsed = parseShopDomain(domain);
  const address = parsed?.endsWith('.myshopify.com') ? parsed : null;
  // Switching to the store that is already connected changes nothing: its token is replaced on its own.
  const sameStore = purpose === 'switch' && current?.mode === 'live' && address === current.shopDomain;
  const domainProblem = !asksAddress
    ? null
    : sameStore
      ? 'This store is already connected. To change its token, use Replace token.'
      : !domain.trim()
        ? 'Enter the store’s address to test it.'
        : !address
          ? 'That isn’t a store’s address: use the one that ends in .myshopify.com.'
          : null;
  const optional = purpose !== 'token';
  const clearedSaid = `${PRIVATE_CLEARED}${optional ? ', or leave it empty and test.' : '.'}`;
  // A cleared private token holds the test only where a token is needed; where it is optional, empty is a fine answer.
  const tokenProblem =
    path !== 'connect'
      ? null
      : cleared && !optional
        ? clearedSaid
        : purpose === 'token' && !token.trim()
          ? 'Paste the token to test it.'
          : token.trim() && publicTokenProblem(token.trim(), 'live')
            ? 'That isn’t a public access token, which is 32 letters and digits.'
            : null;
  const canTest = !!draft && !domainProblem && !tokenProblem;
  // Said at its field once Test is pressed; the store already connected and a cleared private token, straight away.
  const domainError = tried || sameStore ? domainProblem : null;
  const tokenError = cleared ? clearedSaid : tried ? tokenProblem : null;

  const stop = () => {
    run.current++;
    void api.project.shopifyCancel();
    setBusy(null);
    setStopped(true);
  };
  // A change while a test runs stops that test: the change is never ignored, and nothing is locked but a save.
  const edit = (apply: () => void) => {
    if (busy === 'save') return;
    if (busy === 'test') stop();
    else setStopped(false);
    // What a field says it needs waits for the next Test: never mid-word.
    setTried(false);
    apply();
  };
  // Leaving the form, or this purpose for another, stops a test under way.
  const leave = (go: (stoppedTest: boolean) => void) => {
    if (busy === 'save') return;
    const testing = busy === 'test';
    if (testing) stop();
    go(testing);
  };
  const test = async () => {
    if (busy) return;
    setStopped(false);
    if (!canTest) {
      setTried(true);
      return focusLater(domainProblem ? 'domain' : 'token');
    }
    if (!draft) return;
    // Testing with the cleared field left empty is the answer the error offered: it has been taken.
    setCleared(false);
    const mine = ++run.current;
    setBusy('test');
    const r = await api.project.shopifyTest({ draft }, opening).catch(errorOf);
    if (mine !== run.current) return;
    setBusy(null);
    if (!r.ok && r.canceled) return;
    // Each attempt is its own report, so the same failure twice is still said again.
    setFound((f) => ({ key, attempt: (f?.attempt ?? 0) + 1, ...(r.ok ? { check: r.check } : { message: r.message }) }));
  };
  const save = async () => {
    if (!passed) return testButton.current?.focus();
    if (!draft || busy) return;
    setBusy('save');
    const r = await api.project.shopifySave({ draft }, opening).catch(errorOf);
    setBusy(null);
    // Not saved: what the test found, and why it was not saved, both shown; a passing report alone would say it was.
    if (!r.ok)
      return setFound((f) => ({ key, attempt: (f?.attempt ?? 0) + 1, message: r.message, ...(r.check ? { check: r.check } : {}) }));
    if (r.message) toast(r.message, 'info');
    onDone(r.check, r.connection);
  };

  const saveLabel = purpose === 'token' ? 'Save token' : purpose === 'switch' ? 'Switch to this store' : 'Connect';
  const verb = purpose === 'token' ? 'save the token' : purpose === 'switch' ? 'switch to it' : 'connect it';
  const name = draft && shown?.check ? storeName(draft.mode, draft.shopDomain, shown.check.shop) : '';
  const was = current ? `${current.mode === 'mock' ? 'the ' : ''}${currentName ?? storeName(current.mode, current.shopDomain)}` : '';
  const nothingYet =
    purpose === 'token'
      ? 'The saved token stays until you save this one.'
      : purpose === 'switch'
        ? `Nothing changes until you switch, and the published site not until you next publish. Then components showing products or collections from ${was} need them chosen again.`
        : 'Nothing changes on the site until you connect it.';
  const passNote = !shown?.check
    ? null
    : shown.check.state === 'empty-catalog'
      ? `You can ${verb} now and publish products later. ${nothingYet}`
      : passed
        ? nothingYet
        : null;
  const fieldSaid = (cleared && tokenError) || (sameStore && domainError) || (tried && (domainError ?? tokenError)) || '';
  const announced =
    busy === 'test'
      ? 'Testing the store…'
      : busy === 'save'
        ? 'Saving…'
        : stopped
          ? 'Test stopped.'
          : fieldSaid
            ? fieldSaid
            : shown?.check && passed
              ? [`${DRAFT_LABELS[shown.check.state]}: ${name}.`, shown.check.checkoutNotice, passNote].filter(Boolean).join(' ')
              : '';
  const resultId = `${id}-result`;
  const saving = busy === 'save';
  const gateId = `${id}-gate`;
  const tokenHint = keepsToken
    ? 'The saved token is kept until you save a new one. Public tokens are safe to save with the site; never paste a private or Admin one.'
    : purpose === 'token'
      ? 'Paste the storefront’s public token. Public tokens are safe to save with the site; never paste a private or Admin one.'
      : 'Leave it empty and test: Shopify says if the store needs one. Public tokens are safe to save with the site; never paste a private or Admin one.';
  // A refused test's fix for the token, where leaving it empty is not the answer.
  const tokenRemedy =
    purpose === 'token' ? TOKEN_ONLY_REMEDY : path === 'connect' && !token.trim() && !keepsToken ? TOKENLESS_REMEDY : undefined;

  return (
    <form
      className="shopify-connect"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void test();
      }}
    >
      {purpose === 'new' && (
        <Segmented<Path>
          label="How to start"
          cards
          value={path}
          onChange={(p) =>
            edit(() => {
              setPath(p);
              setCleared(false);
            })
          }
          options={[
            {
              value: 'demo',
              label: 'Demo store',
              icon: <ShoppingBag aria-hidden />,
              detail: 'Shopify’s sample products. No account needed.'
            },
            { value: 'connect', label: 'My store', icon: <Store aria-hidden />, detail: 'Connect a store you already have.' },
            { value: 'create', label: 'New store', icon: <Plus aria-hidden />, detail: 'Make one at Shopify, then connect it.' }
          ]}
        />
      )}
      {/* Once a store has passed, the note beside the switch says what it changes; said here too it would be read twice. */}
      {purpose === 'switch' && current && (
        <p className="shopify-text">
          Layouts and styles stay as they are.
          {passNote ? '' : ` Components showing products or collections from ${was} need them chosen again from the new store.`}
        </p>
      )}
      {path === 'demo' && (
        <Field label="Sample catalog" hint="Its products are Shopify’s samples, and its checkout is not real." controlId={`${id}-demo`}>
          <select
            id={`${id}-demo`}
            className="select"
            value={demo}
            onChange={(e) => {
              const v = e.target.value;
              edit(() => setDemo(v));
            }}
          >
            {MOCK_SHOP_STORES.map((s) => (
              <option key={s.domain} value={s.domain}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {path === 'connect' && (
        <>
          {asksAddress && (
            <Field
              label="Store address"
              hint="Its permanent address, ending in .myshopify.com, from Shopify admin > Settings > Domains."
              error={domainError}
              controlId={`${id}-domain`}
            >
              <input
                id={`${id}-domain`}
                className="input"
                value={domain}
                placeholder="your-store.myshopify.com"
                inputMode="url"
                spellCheck={false}
                autoComplete="off"
                readOnly={saving}
                aria-invalid={!!domainError || refused?.remedies.includes('domain') || undefined}
                aria-describedby={refused?.remedies.includes('domain') ? resultId : undefined}
                onChange={(e) => {
                  const v = e.target.value;
                  edit(() => setDomain(v));
                }}
              />
            </Field>
          )}
          <Field
            label={
              <>
                Storefront public access token
                {purpose !== 'token' && (
                  <>
                    {' '}
                    <span className="shopify-optional">Optional</span>
                  </>
                )}
              </>
            }
            action={<ShopifyLink url={TOKEN_HELP_URL}>Where to find it</ShopifyLink>}
            error={tokenError}
            hint={tokenHint}
            controlId={`${id}-token`}
          >
            <input
              id={`${id}-token`}
              className="input shopify-token"
              value={token}
              placeholder={keepsToken ? 'A token is saved' : '32 letters and digits'}
              spellCheck={false}
              autoComplete="off"
              readOnly={saving}
              aria-invalid={!!tokenError || refused?.remedies.includes('token') || undefined}
              aria-describedby={refused?.remedies.includes('token') ? resultId : undefined}
              onChange={(e) => {
                const v = e.target.value;
                // A private or Admin token never stays on screen, nor in the form.
                const secret = publicTokenProblem(v.trim(), 'live') === 'private';
                edit(() => {
                  setToken(secret ? '' : v);
                  setCleared(secret);
                });
              }}
            />
          </Field>
        </>
      )}
      {path === 'create' && (
        <div className="shopify-create">
          <p className="shopify-text">
            Make a store at Shopify, then come back with its myshopify.com address, from Shopify admin &gt; Settings &gt; Domains, to test
            it and connect it here.
          </p>
          <div className="shopify-actions">
            <ShopifyLink url={SHOPIFY_CREATE_STORE_URL} primary>
              Create a store at Shopify
            </ShopifyLink>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                edit(() => {
                  setPath('connect');
                  focusLater('domain');
                })
              }
            >
              Connect my store
            </button>
          </div>
        </div>
      )}
      <Announce text={announced} />
      {shown?.check && draft && (
        <CheckResult
          key={shown.attempt}
          id={resultId}
          check={shown.check}
          mode={draft.mode}
          domain={draft.shopDomain}
          draft
          note={passNote}
          tokenRemedy={tokenRemedy}
        />
      )}
      <Problem message={shown?.message} check={shown?.check} />
      {path !== 'create' && (
        <div className="shopify-actions">
          <button
            ref={testButton}
            type="submit"
            className={`btn btn-sm${passed ? '' : ' btn-primary'}`}
            aria-disabled={saving || sameStore || undefined}
            aria-busy={busy === 'test' || undefined}
          >
            <BusyLabel busy={busy === 'test'} idle={passed ? 'Test again' : 'Test connection'} working="Testing…" />
          </button>
          <button
            type="button"
            className={`btn btn-sm${passed ? ' btn-primary' : ''}`}
            aria-disabled={!passed || busy === 'test' || undefined}
            aria-busy={saving || undefined}
            aria-describedby={passed ? undefined : gateId}
            onClick={() => void save()}
          >
            <BusyLabel busy={saving} idle={saveLabel} working="Saving…" />
          </button>
          {!passed && (
            <span className="sr-only" id={gateId}>
              Test the store first: it can be saved once a test passes.
            </span>
          )}
          {busy === 'test' && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                stop();
                requestAnimationFrame(() => testButton.current?.focus());
              }}
            >
              Stop
            </button>
          )}
          {onCancel && (
            <button
              type="button"
              className="btn btn-sm btn-ghost shopify-cancel"
              aria-disabled={saving || undefined}
              onClick={() => leave(onCancel)}
            >
              Cancel
            </button>
          )}
        </div>
      )}
      {sameStore && onPurpose && (
        <p className="shopify-text">
          <button type="button" className="link-btn" onClick={() => leave(() => onPurpose('token'))}>
            Replace this store’s token
          </button>
        </p>
      )}
      {purpose === 'switch' && current?.mode === 'mock' && !shown?.check?.shop && (
        <p className="shopify-text">
          No store yet? <ShopifyLink url={SHOPIFY_CREATE_STORE_URL}>Create one at Shopify</ShopifyLink>
        </p>
      )}
      {purpose === 'token' && onPurpose && (
        <p className="shopify-text">
          Moving to another Shopify store?{' '}
          <button type="button" className="link-btn" onClick={() => leave(() => onPurpose('switch'))}>
            Switch store
          </button>
        </p>
      )}
      {shown?.check?.shop && passed && <Catalogue shop={shown.check.shop} />}
    </form>
  );
}

/**
 * The site's endpoints, in a site with a server: installed or not, and the private token they sign in with. Installing
 * again finishes an install that stopped partway, and points endpoints that name another store at this one.
 */
function EndpointsPart({
  opening,
  connection,
  status,
  refresh,
  held,
  onChecked
}: {
  opening: string;
  connection: ShopifyConnection;
  status: ShopifyStatus;
  refresh: () => void;
  held: boolean;
  onChecked: (check: ShopifyCheck) => void;
}): ReactNode {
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
    <button
      type="button"
      className={`btn btn-sm${primary ? ' btn-primary' : ''}`}
      disabled={off}
      onClick={() =>
        void run(
          () =>
            api.project.shopifyInstallEndpoints(
              { connectionId: connection.connectionId, ...(token.trim() ? { privateToken: token.trim() } : {}) },
              opening
            ),
          done
        )
      }
    >
      {label}
    </button>
  );
  const tokenField = live && (
    <Field label="Private access token" hint={`Optional. Find it in ${SHOPIFY_TOKENS_PATH}.`} controlId={`${id}-private`}>
      <input
        id={`${id}-private`}
        className="input"
        type="password"
        value={token}
        autoComplete="off"
        spellCheck={false}
        readOnly={off}
        placeholder={hasToken ? 'Saved: paste a new one to replace it' : 'shpat_…'}
        onChange={(ev) => setToken(ev.target.value)}
      />
    </Field>
  );
  // The same list before and after installing; only an install has files to remark on.
  const routes = (
    <ul className="shopify-files">
      {SHOPIFY_ENDPOINTS.map((x) => (
        <li key={x.route}>
          <code>
            {x.method} {x.route}
          </code>{' '}
          {none ? null : e.changed.some((f) => f.includes(`${x.route}/`)) ? (
            <span className="shopify-file-note">changed by you</span>
          ) : e.missing.some((f) => f.includes(`${x.route}/`)) ? (
            <span className="shopify-file-note">not there</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="ss-group shopify-endpoints">
      <p className="ss-group-label">Server endpoints</p>
      {none ? (
        <>
          <div className="shopify-endpoints-about">
            <p className="shopify-text">
              Lets the site’s pages read the catalog and keep a visitor’s cart through its own server. Installing adds these to the site’s
              code:
            </p>
            {routes}
          </div>
          {tokenField}
          <div className="shopify-actions">{install('Install endpoints', 'Installed the Shopify endpoints.', true)}</div>
        </>
      ) : (
        <>
          {routes}
          {elsewhere && (
            <p className="shopify-text shopify-error">
              {!e.declared
                ? 'An install stopped partway: a variable the endpoints read is not declared.'
                : e.domain
                  ? `The endpoints name ${e.domain} in .env, not this store, so they answer nothing.`
                  : 'The private token in .env names no store, so the endpoints answer nothing.'}
            </p>
          )}
          {!elsewhere && live && (
            <p className="shopify-text">
              {hasToken
                ? 'Signs in with the private token saved in .env.'
                : 'Signs in with the public token: give it a private token to sign in as a server.'}
            </p>
          )}
          {tokenField}
          {/* A demo store with nothing to repair has no action: no empty row, which would take a gap of its own. */}
          {(live || repair) && (
            <div className="shopify-actions">
              {repair &&
                install(
                  e.missing.length > 0 ? 'Install the missing endpoints' : !e.declared ? 'Finish installing' : 'Point them at this store',
                  'The Shopify endpoints are set up for this store.',
                  true
                )}
              {live && !repair && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={off || !token.trim()}
                  onClick={() =>
                    void run(
                      () =>
                        api.project.shopifySetPrivateToken({ connectionId: connection.connectionId, privateToken: token.trim() }, opening),
                      'Replaced the private token.'
                    )
                  }
                >
                  {hasToken ? 'Replace token' : 'Save token'}
                </button>
              )}
              {live && hasToken && !repair && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={off}
                  onClick={() =>
                    void run(
                      () => api.project.shopifySetPrivateToken({ connectionId: connection.connectionId, privateToken: null }, opening),
                      'Removed the private token from .env.'
                    )
                  }
                >
                  Remove token
                </button>
              )}
            </div>
          )}
        </>
      )}
      <Progress text={busy ? 'Working…' : ''} />
      {failed?.check && <CheckResult check={failed.check} mode={connection.mode} domain={connection.shopDomain} />}
      <Problem message={failed?.message} check={failed?.check} />
    </div>
  );
}

/** One product or collection a component chose from another store: choose it again from this one. */
function Remap({
  opening,
  use,
  connectionId,
  held,
  readOnly
}: {
  opening: string;
  use: ShopifyBindingUse;
  connectionId: string;
  held: boolean;
  readOnly: boolean;
}): ReactNode {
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
    const r = await api.project
      .shopifyCatalogue({ kind, search: q, ...(more && shown?.after ? { after: shown.after } : {}) }, opening)
      .catch(errorOf);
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
          <label className="shopify-search-label" htmlFor={`${id}-q`}>
            Search the store’s {kind}s
          </label>
          <div className="shopify-actions">
            <input
              id={`${id}-q`}
              className="input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void search(false)}
            />
            <button type="button" className="btn" disabled={off} onClick={() => void search(false)}>
              Search
            </button>
          </div>
          {shown && shown.choices.length === 0 && <p className="shopify-text">Nothing in the store matches.</p>}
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
            <p className="shopify-problem" role="alert">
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

/** When a test ran, as the store's details line says it ("Tested at 2:41 pm"). */
const testedAt = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'Tested' : `Tested at ${d.toLocaleTimeString(undefined, { timeStyle: 'short' })}`;
};

/** The Shopify section's body. */
export function ShopifySettings(): ReactNode {
  const snap = useStore((s) => s.snapshot);
  const developer = useStore((s) => !!s.settings?.developerMode);
  const [editing, setEditing] = useState<Exclude<Purpose, 'new'> | null>(null);
  const [check, setCheck] = useState<{ key: string; check: ShopifyCheck } | null>(null);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ key: string; status: ShopifyStatus } | null>(null);
  const [asked, setAsked] = useState(0);
  const [listed, setListed] = useState(UNRESOLVED_PAGE);
  const [said, setSaid] = useState('');
  // The name a test last read for each connection: a later test that fails to read it still names the store.
  const [known, setKnown] = useState<{ key: string; shop: ShopifyShop } | null>(null);
  const head = useRef<HTMLParagraphElement>(null);
  const backToHead = useRef(false);
  const testAgain = useRef<HTMLButtonElement>(null);
  // The test that is current: the answer to one stopped is dropped.
  const run = useRef(0);
  const opening = snap?.workspaceKey ?? '';
  const state = snap?.state;
  const raw = state?.site.shopify;
  const connection = isShopifyConnection(raw) ? raw : null;
  const connectionId = connection?.connectionId ?? null;
  const key = connection ? connectionKey(connection) : '';
  // The connection shown now, for a test that ends after it changed.
  const shownKey = useRef(key);
  shownKey.current = key;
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

  // Leaving a form (connected, switched, saved or called off) or a store (disconnected), the keyboard goes back to the
  // section's first line: the store's, or "No store connected".
  useEffect(() => {
    if (!backToHead.current || editing) return;
    backToHead.current = false;
    head.current?.focus();
  }, [editing, connection]);

  if (!snap || !state) return null;
  const refresh = () => setAsked((n) => n + 1);
  // What the main process said of the connection as it is now, never of one before it.
  const shownStatus = status && status.key === key ? status.status : null;
  const shownCheck = check && check.key === key ? check.check : null;
  const unresolved = unresolvedShopifyBindings(state);
  const readOnly = !!snap.readOnly;
  const remember = (k: string, c: ShopifyCheck) => {
    setCheck({ key: k, check: c });
    if (c.shop) setKnown({ key: k, shop: c.shop });
  };

  const testNow = async () => {
    if (testing || !connection) return;
    const tested = key;
    const mine = ++run.current;
    setTesting(true);
    setSaid('Testing the store…');
    const r = await api.project.shopifyTest({}, opening).catch(errorOf);
    if (mine !== run.current) return;
    setTesting(false);
    if (r.ok) {
      remember(tested, r.check);
      // A failure is said by its report's alert; anything else here, once.
      // A test of a connection no longer shown is kept for it, and never announced over the one that is.
      if (shownKey.current !== tested) return setSaid('');
      setSaid(
        passes(r.check)
          ? [
              `${savedLabel(r.check)}: ${storeName(connection.mode, connection.shopDomain, r.check.shop ?? (known?.key === tested ? known.shop : null))}.`,
              r.check.checkoutNotice
            ]
              .filter(Boolean)
              .join(' ')
          : ''
      );
    } else if (!r.canceled) {
      setSaid('');
      toast(r.message, 'error');
    }
  };
  const disconnect = async (c: ShopifyConnection) => {
    // What goes with the store, as it is on disk now: never what the panel was told before.
    const fresh = await api.project.shopifyStatus(opening).catch(errorOf);
    if (!fresh.ok) return toast(fresh.message, 'error');
    setStatus({ key, status: fresh.status });
    const e = fresh.status.endpoints;
    if (e?.changed.length)
      return toast(
        `${e.changed.join(', ')} changed since it was installed and imports what the site makes only while it sells from a store. Remove it in API endpoints, or put it back as it was, then disconnect.`,
        'error'
      );
    const yes = await confirmDialog({
      title: `Disconnect ${storeName(c.mode, c.shopDomain, shownCheck?.shop ?? (known?.key === key ? known.shop : null))}?`,
      body: 'The site stops selling from this store: the project now, the published site when you next publish. Components that show its products or collections show nothing until a store is connected and they are chosen again. Pages, layouts and styles stay as they are.',
      ...(c.publicToken
        ? {
            body: 'The site stops selling from this store, and its saved public token is removed: the project now, the published site when you next publish. Components that show its products or collections show nothing until a store is connected and they are chosen again. Pages, layouts and styles stay as they are.'
          }
        : {}),
      confirmLabel: 'Disconnect',
      tone: 'caution',
      details: e?.installed.length
        ? [
            { kind: 'lose', text: 'The site’s /api/shopify endpoints are removed, with the store’s address and private token in .env.' },
            {
              kind: 'undo',
              text: 'Undo connects the store again, with what components chose from it, but not the endpoints or private token removed with it: install those here again.'
            }
          ]
        : [
            {
              kind: 'undo',
              text: c.publicToken
                ? 'Undo connects the store again, with its public token and what components chose from it.'
                : 'Undo connects the store again, with what components chose from it.'
            }
          ]
    });
    if (!yes) return;
    const r = await api.project
      .shopifyDisconnect({ connectionId: c.connectionId, endpoints: !!e?.installed.length }, opening)
      .catch(errorOf);
    if (!r.ok) {
      refresh();
      return toast(r.message, 'error');
    }
    setCheck(null);
    backToHead.current = true;
    setSaid('Disconnected.');
    if (r.message) toast(r.message, 'info');
    refresh();
  };
  const allowDemo = async (allow: boolean) => {
    const r = await api.project.shopifyAllowDemo(allow, opening).catch(errorOf);
    if (!r.ok) return toast(r.message, 'error');
    refresh();
  };
  const saved = (c: ShopifyCheck, to: ShopifyConnection) => {
    const tokenSaved = editing === 'token';
    backToHead.current = true;
    setEditing(null);
    // Shown once the editor shows the connection as saved.
    remember(connectionKey(to), c);
    setSaid(
      [tokenSaved ? 'Public token saved.' : `${savedLabel(c)}: ${storeName(to.mode, to.shopDomain, c.shop)}.`, c.checkoutNotice]
        .filter(Boolean)
        .join(' ')
    );
  };
  const stopEditing = (stoppedTest = false) => {
    backToHead.current = true;
    setEditing(null);
    if (stoppedTest) setSaid('Test stopped.');
  };

  const body = (): ReactNode => {
    if (raw && !connection)
      return (
        <>
          <p className="shopify-problem">
            <CircleAlert aria-hidden />{' '}
            <span>
              The site’s Shopify connection in siteorigin/site.json was changed by hand and can’t be used. Connect a store again to replace
              it.
            </span>
          </p>
          {readOnly ? (
            <p className="shopify-text">{snap.readOnly?.reason}</p>
          ) : (
            <ConnectForm opening={opening} current={null} purpose="new" onDone={saved} />
          )}
        </>
      );

    if (!connection)
      return (
        <>
          <div className="shopify-head">
            <p className="shopify-head-title" ref={head} tabIndex={-1}>
              <span className="shopify-state is-quiet">
                <StateGlyph tone="none" />
                <span>No store connected</span>
              </span>
            </p>
          </div>
          <p className="shopify-text">
            Try a demo store first, or connect your own. Switching stores later keeps layouts and styles as they are.
          </p>
          {readOnly ? (
            <p className="shopify-text">{snap.readOnly?.reason}</p>
          ) : (
            <ConnectForm key={`new-${opening}`} opening={opening} current={null} purpose="new" onDone={saved} />
          )}
        </>
      );

    const demo = connection.mode === 'mock';
    const admin = shopifyAdminUrl(connection);
    const shop = shownCheck?.shop ?? (known?.key === key ? known.shop : null);
    const name = storeName(connection.mode, connection.shopDomain, shop);
    const t: Tone | 'quiet' = shownCheck ? tone(shownCheck.state) : 'quiet';
    // A saved store not tested since the project opened is still the site's store: only how it is doing is unknown.
    const stateText = shownCheck ? savedLabel(shownCheck) : 'Connected, not tested';
    const currency = shop?.currency;
    const meta = [
      demo ? connection.shopDomain : name === connection.shopDomain ? null : connection.shopDomain,
      demo ? 'Sample products, and a checkout that isn’t real' : connection.publicToken ? 'Public token saved' : 'No public token',
      currency ? `Prices in ${currency}` : null,
      shownCheck ? testedAt(shownCheck.checkedAt) : null
    ].filter((fact): fact is string => !!fact);
    const problem = shownCheck && !(shownCheck.state === 'connected-demo' || shownCheck.state === 'connected-live') ? shownCheck : null;
    // What fixes a saved store's problem is its one primary: a refused token, Replace token; no store at the address, Switch
    // store; anything else, or a store not tested yet, Test.
    const fix =
      problem?.state === 'invalid-credentials'
        ? problem.remedies.includes('domain')
          ? 'switch'
          : 'token'
        : problem || (!demo && !shownCheck)
          ? 'test'
          : null;
    const editTitle =
      editing === 'token'
        ? connection.publicToken
          ? 'Replace the public token'
          : 'Add a public token'
        : demo
          ? 'Switch to your own store'
          : 'Switch to another store';

    return (
      <>
        {/* The store first: whether it works, which store it is, and Disconnect, quiet, at the end of its line. */}
        <div className="shopify-summary">
          <div className="shopify-head">
            <p className="shopify-head-title" ref={head} tabIndex={-1}>
              <strong className="shopify-name">{name}</strong>
              {demo && <span className="badge">Demo</span>}
              <span className={`shopify-state is-${shownCheck ? t : 'untested'}`}>
                {testing ? <Spinner decorative /> : <StateGlyph tone={t} />}
                <span>{testing ? 'Testing…' : stateText}</span>
              </span>
            </p>
            {!readOnly && !editing && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-disabled={testing || undefined}
                onClick={() => !testing && void disconnect(connection)}
              >
                Disconnect
              </button>
            )}
          </div>
          <ul className="shopify-meta">
            {meta.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
          {/* A working store whose password page is on: its checkout opens it too (#3551). A problem's report says it, while shown. */}
          {(!problem || editing) && shownCheck?.checkoutNotice && (
            <p className="shopify-checkout-notice is-saved">{shownCheck.checkoutNotice}</p>
          )}
        </div>

        {editing ? (
          <section className="shopify-edit" aria-labelledby={`shopify-edit-${connectionId}`}>
            <h3 className="shopify-edit-title" id={`shopify-edit-${connectionId}`}>
              {editTitle}
            </h3>
            <ConnectForm
              key={`${connectionId}-${editing}`}
              opening={opening}
              current={connection}
              currentName={name}
              purpose={editing}
              onDone={saved}
              onCancel={stopEditing}
              onPurpose={(p) => p !== 'new' && setEditing(p)}
            />
          </section>
        ) : (
          <>
            {problem && (
              <CheckResult
                key={problem.checkedAt}
                check={problem}
                mode={connection.mode}
                domain={connection.shopDomain}
                tokenRemedy={TOKEN_ONLY_REMEDY}
              />
            )}
            {!readOnly && (
              <div className="shopify-actions">
                {demo && (
                  <button
                    type="button"
                    className={`btn btn-sm${fix ? '' : ' btn-primary'}`}
                    aria-disabled={testing || undefined}
                    onClick={() => !testing && setEditing('switch')}
                  >
                    Switch to my store
                  </button>
                )}
                <button
                  ref={testAgain}
                  type="button"
                  className={`btn btn-sm${fix === 'test' ? ' btn-primary' : ''}`}
                  aria-disabled={testing || undefined}
                  aria-busy={testing || undefined}
                  onClick={() => void testNow()}
                >
                  {/* The store's line says it is testing, with the spinner; the button keeps its place and its words. */}
                  {shownCheck ? 'Test again' : 'Test connection'}
                </button>
                {!demo && (
                  <>
                    <button
                      type="button"
                      className={`btn btn-sm${fix === 'token' ? ' btn-primary' : ''}`}
                      aria-disabled={testing || undefined}
                      onClick={() => !testing && setEditing('token')}
                    >
                      {connection.publicToken ? 'Replace token' : 'Add a token'}
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm${fix === 'switch' ? ' btn-primary' : ''}`}
                      aria-disabled={testing || undefined}
                      onClick={() => !testing && setEditing('switch')}
                    >
                      Switch store
                    </button>
                  </>
                )}
                {admin && <ShopifyLink url={admin}>Open Shopify admin</ShopifyLink>}
                {testing && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost shopify-cancel"
                    onClick={() => {
                      run.current++;
                      void api.project.shopifyCancel();
                      setTesting(false);
                      setSaid('Test stopped.');
                      requestAnimationFrame(() => testAgain.current?.focus());
                    }}
                  >
                    Stop
                  </button>
                )}
              </div>
            )}

            {demo && !readOnly && (
              <div className="ss-group">
                <SwitchRow
                  checked={!!shownStatus?.demoAllowed}
                  disabled={testing}
                  onChange={(v) => void allowDemo(v)}
                  label="Allow publishing a demo website"
                  hint="A site on a demo store isn’t exported, published or pushed to Git unless this is on. With it on, every page says “Demo store”. It turns off when the project closes."
                />
              </div>
            )}

            {/* Only what a test here read: never a catalogue from before, beside a store not tested since. */}
            {shownCheck?.shop && <Catalogue shop={shownCheck.shop} />}
          </>
        )}

        {unresolved.length > 0 && !editing && (
          <div className="ss-group">
            <p className="ss-group-label shopify-label-warn">
              <TriangleAlert aria-hidden /> Chosen from another store ({unresolved.length})
            </p>
            <p className="shopify-text">
              These were chosen from a store the site is no longer connected to, so they show nothing. Choose each again from this store.
            </p>
            <ul className="shopify-unresolved-list">
              {unresolved.slice(0, listed).map((u) => (
                <Remap
                  key={`${connection.connectionId}:${JSON.stringify(u.place)}`}
                  opening={opening}
                  use={u}
                  connectionId={connection.connectionId}
                  held={testing}
                  readOnly={readOnly}
                />
              ))}
            </ul>
            {unresolved.length > listed && (
              <button type="button" className="btn btn-sm" onClick={() => setListed((n) => n + UNRESOLVED_PAGE)}>
                Show {Math.min(UNRESOLVED_PAGE, unresolved.length - listed)} more
              </button>
            )}
          </div>
        )}

        {shownStatus?.endpoints && developer && server && !readOnly && !editing && (
          <EndpointsPart
            key={connection.connectionId}
            opening={opening}
            connection={connection}
            status={shownStatus}
            refresh={refresh}
            held={testing}
            onChecked={(c) => remember(key, c)}
          />
        )}
        {server && !developer && !editing && (
          <p className="shopify-text">
            The site’s server endpoints for the store are installed here with Developer mode on, in App settings &gt; General.
          </p>
        )}
      </>
    );
  };

  return (
    <div className="shopify-settings">
      <Announce text={said} />
      {body()}
    </div>
  );
}
