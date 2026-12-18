/**
 * The main process's side of the assistant's Shopify tools (#3222, agent/shopify-tools.ts), for one run in the project
 * it started in: a Mock.shop demo store tested as Site settings > Shopify tests one, the connected store's products and
 * collections read through the website's own Storefront transport and cleaned before any of it reaches the model, a
 * product or collection looked up by its exact ID or handle, and the store's server endpoints installed through the run
 * (ProjectSession.writeRunFiles, so its History step, a rollback and a crash recovery take them back with its
 * documents). Nothing here reads, sends or sets a private token, and nothing writes `.env`: the endpoints ask the store
 * with its public token, or none, until the author gives them a private token in Site settings > Shopify. Every request
 * is one of a fixed set of documents. Nothing here depends on Electron, so it is unit tested directly.
 */
import type { ProjectState } from '@shared/types';
import {
  isShopifyConnection,
  isShopifyHandle,
  MOCK_SHOP_STORES,
  type ShopifyBinding,
  type ShopifyConnection
} from '@shared/shopify/connection';
import { createStorefrontClient } from '@shared/shopify/client';
import { isShopifyGid } from '@shared/shopify/gid';
import { StorefrontError, storefrontTransport, type StorefrontAuth } from '@shared/shopify/transport';
import { failureCheck, SHOPIFY_DOMAIN_ENV, SHOPIFY_ENDPOINTS, shopifyEndpointFile, shopifyEndpointText } from '@shared/shopify-setup';
import { ENV_DECLARATIONS, ENV_DECLARATIONS_FILE, ENV_NAMES_FILE, envNamesJson, readEnvNames } from '@shared/endpoint-env';
import { runsOnNode } from '@shared/deploy-target';
import type { ShopifyCatalogueItem, ShopifyEndpointPlanFile, ShopifyKind, ShopifyToolHost } from '@agent/shopify-tools';
import { CATALOGUE_MAX } from '@agent/shopify-tools';
import { draftShopifyConnection, testShopifyConnection } from '../shopify-connect';
import { shopifyEndpointsState, shopifyInstallPlan } from './shopify-endpoints';
import { declarationsManaged, readLocalEnvValue } from './endpoint-env';
import { readRunFile } from './run-files';

/** The session the run holds, as the host reads and writes through it. */
export interface AgentShopifySession {
  readonly dir: string;
  readonly state: ProjectState;
  writeRunFiles(
    runId: string,
    changes: Array<{ path: string; expected: string | null; next: string | null }>,
    allowed?: () => boolean,
    refused?: () => Promise<string | null>
  ): Promise<{ ok: true } | { ok: false; message: string; conflict?: string; written?: string[] }>;
}

export interface AgentShopifyDeps {
  session: AgentShopifySession;
  runId: string;
  /** The run's Stop and undo: an install under way is called off with it. */
  signal: AbortSignal;
  /** Either of its stops (#6943): a request to the store under way, which changes nothing, is called off with it. */
  reads?: AbortSignal;
  /**
   * Why the run may not use the store now (another project, closing), or null. `write`: the project must be writable
   * too; `code`: the endpoints also need Developer mode, as it was when the run started.
   */
  blocked(opts?: { write?: boolean; code?: boolean }): Promise<string | null>;
  /** Whether the run may still write the endpoints, asked at once as the write lands (Developer mode not turned off since). */
  stillAllowed(): boolean;
  /** Keep a request under way with the project's, so its close ends it: returns what forgets it. */
  track(abort: AbortController): () => void;
  /** Start the preview again: its server reads the declarations only as it starts. */
  restartPreview(): void;
  fetch?: typeof globalThis.fetch;
  /** How a retry waits (tests: no wait). */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** The editor's own question for a page of products, with what the assistant reads of each: never a description. */
export const CATALOGUE_PRODUCTS_QUERY = `query AssistantCatalogueProducts($first: Int!, $after: String, $query: String, $country: CountryCode, $language: LanguageCode) @inContext(country: $country, language: $language) {
  products(first: $first, after: $after, query: $query) {
    pageInfo {
      hasNextPage
      endCursor
    }
    nodes {
      id
      handle
      title
      availableForSale
      priceRange {
        minVariantPrice {
          amount
          currencyCode
        }
        maxVariantPrice {
          amount
          currencyCode
        }
      }
      options(first: 3) {
        name
      }
    }
  }
}`;

/** And for a page of collections: their IDs, handles and titles alone. */
export const CATALOGUE_COLLECTIONS_QUERY = `query AssistantCatalogueCollections($first: Int!, $after: String, $query: String, $country: CountryCode, $language: LanguageCode) @inContext(country: $country, language: $language) {
  collections(first: $first, after: $after, query: $query) {
    pageInfo {
      hasNextPage
      endCursor
    }
    nodes {
      id
      handle
      title
    }
  }
}`;

/** The longest cursor kept for the next page; a longer one is not Shopify's. */
const MAX_CURSOR = 512;
const TITLE_CHARS = 120;
const OPTION_CHARS = 40;
const AMOUNT = /^\d{1,12}(?:\.\d{1,6})?$/;
const CURRENCY = /^[A-Z]{3}$/;

/**
 * Text from the store as the model may read it: control, format (bidirectional and zero-width) and line-separator
 * characters taken out, spaces collapsed, cut to `max`. Null when nothing is left.
 */
export function cleanStoreText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const text = v
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** A price as the store sent it, when it is one. */
const money = (v: unknown): { amount: string; currency: string } | null => {
  const m = v as { amount?: unknown; currencyCode?: unknown } | null | undefined;
  return m && typeof m.amount === 'string' && AMOUNT.test(m.amount) && typeof m.currencyCode === 'string' && CURRENCY.test(m.currencyCode)
    ? { amount: m.amount, currency: m.currencyCode }
    : null;
};

/** The longest ID kept: what a bind tool takes back. */
const MAX_ID = 300;
/** Characters an opaque value from the store (an ID, a cursor) never holds: one that does is dropped, never rewritten. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]/u;
const opaque = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !UNSAFE.test(v);

/** One node of a catalogue page as the model may read it, or null for one that is not a product's or collection's. */
function catalogueItem(kind: ShopifyKind, v: unknown): ShopifyCatalogueItem | null {
  const n = v as Record<string, unknown> | null;
  if (
    !n ||
    typeof n !== 'object' ||
    !opaque(n.id, MAX_ID) ||
    !isShopifyGid(n.id, kind === 'product' ? 'Product' : 'Collection') ||
    !isShopifyHandle(n.handle)
  )
    return null;
  const item: ShopifyCatalogueItem = { id: n.id, handle: n.handle, title: cleanStoreText(n.title, TITLE_CHARS) ?? n.handle };
  if (kind === 'collection') return item;
  const range = n.priceRange as { minVariantPrice?: unknown; maxVariantPrice?: unknown } | null | undefined;
  const min = money(range?.minVariantPrice);
  const max = money(range?.maxVariantPrice);
  if (min && max && min.currency === max.currency) item.price = { min: min.amount, max: max.amount, currency: min.currency };
  const options = Array.isArray(n.options)
    ? n.options
        .map((o) => cleanStoreText((o as { name?: unknown } | null)?.name, OPTION_CHARS))
        .filter((o): o is string => !!o)
        .slice(0, 3)
    : [];
  if (options.length) item.options = options;
  if (typeof n.availableForSale === 'boolean') item.available = n.availableForSale;
  return item;
}

/** What a failed request to the store says: always the app's own words, never Shopify's. */
const failed = (e: unknown, connection: ShopifyConnection, signal: AbortSignal): string => {
  if (signal.aborted) return 'Canceled.';
  const kind = e instanceof StorefrontError ? e.kind : 'unknown';
  return failureCheck(kind, connection.mode)?.message ?? 'The store could not be read.';
};

/** The Shopify tools' host for one run. */
export function createAgentShopify(deps: AgentShopifyDeps): ShopifyToolHost {
  const { session, runId, signal, reads = deps.signal } = deps;
  const transportOptions = { ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.wait ? { wait: deps.wait } : {}), retries: 1 };
  /** What the run did here, by file or name, as its card lists it. */
  const done = new Map<string, string>();

  /** Run `task` with a request of its own, ended by the run's Stop or the project's close. */
  async function request<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const abort = new AbortController();
    const off = () => abort.abort();
    if (reads.aborted) abort.abort();
    reads.addEventListener('abort', off, { once: true });
    const forget = deps.track(abort);
    try {
      return await task(abort.signal);
    } finally {
      // Whatever the task left going (a request beside one that failed) ends with it.
      abort.abort();
      forget();
      reads.removeEventListener('abort', off);
    }
  }

  /** The site's connection, when it can be used. */
  const connection = (): ShopifyConnection | null => (isShopifyConnection(session.state.site.shopify) ? session.state.site.shopify : null);

  /**
   * Why switching the site to the demo at `domain` would leave its installed endpoints asking another store, or null.
   * Endpoints Site settings set up for the store the site sells from now go on asking it: only Site settings, which
   * points them at the new one too, switches such a site. An address .env makes from another variable is not one the
   * assistant can check, so it is refused too.
   */
  async function endpointsElsewhere(domain: string): Promise<string | null> {
    const endpoints = await shopifyEndpointsState(session.dir).catch(() => null);
    if (!endpoints?.installed.length) return null;
    let named: string | null;
    try {
      named = (await readLocalEnvValue(session.dir, SHOPIFY_DOMAIN_ENV))?.trim().toLowerCase() || null;
    } catch {
      return 'The site’s Shopify endpoints read their store’s address in .env from another variable, which the assistant can’t check, so it does not switch stores here. The author writes the current store’s address in .env in its place, then switches stores in Site settings > Shopify.';
    }
    return named && named !== domain
      ? `The site’s Shopify endpoints are set up for ${named} in .env, so switching here would leave them answering nothing. The author switches stores in Site settings > Shopify, which points them at the new one too.`
      : null;
  }

  /** What an install writes now, or why it can't: asked again where nothing else writes. */
  async function plan(): Promise<{ ok: true; files: ShopifyEndpointPlanFile[]; variables: string[] } | { ok: false; message: string }> {
    const no = await deps.blocked({ write: true, code: true });
    if (no) return { ok: false, message: no };
    if (!connection()) return { ok: false, message: 'The site is not connected to a Shopify store.' };
    if (!runsOnNode(session.state.site))
      return {
        ok: false,
        message: 'The endpoints run on a server: the author sets Site type to Site with server in Site settings > Deployment first.'
      };
    const p = await shopifyInstallPlan(session.dir);
    if ('message' in p) return { ok: false, message: p.message };
    return {
      ok: true,
      files: p.files.filter((f) => f.is === 'missing').map((f) => ({ file: f.file, text: shopifyEndpointText(f.endpoint) })),
      variables: p.declare
    };
  }

  return {
    async testDemo(domain) {
      const no = await deps.blocked({ write: true });
      if (no) return { ok: false, message: no };
      if (!MOCK_SHOP_STORES.some((s) => s.domain === domain))
        return { ok: false, message: 'Only Mock.shop’s demo stores are connected by the assistant.' };
      const now = session.state.site.shopify;
      if (now?.mode === 'live')
        return { ok: false, message: 'The site sells from a live store, which only the author changes, in Site settings > Shopify.' };
      const elsewhere = await endpointsElsewhere(domain);
      if (elsewhere) return { ok: false, message: elsewhere };
      const made = draftShopifyConnection(now, { mode: 'mock', shopDomain: domain });
      if ('message' in made) return { ok: false, message: made.message };
      const tested = await request((s) => testShopifyConnection(made.connection, { ...transportOptions, signal: s }));
      if (reads.aborted) return { ok: false, message: 'Canceled.', canceled: true };
      if (!tested.ok) return { ok: false, message: tested.message, ...(tested.canceled ? { canceled: true } : {}) };
      // Its own words for what it found, never the store's: a demo that read its catalogue, or an empty one.
      if (tested.check.state !== 'connected-demo' && tested.check.state !== 'empty-catalog')
        return { ok: false, message: tested.check.message };
      // Asked again: .env may have been changed while the store answered.
      const since = await endpointsElsewhere(domain);
      if (since) return { ok: false, message: since };
      return { ok: true, connection: made.connection };
    },

    async catalogue({ kind, connectionId, query, after, first }) {
      const no = await deps.blocked();
      if (no) return { ok: false, message: no };
      const c = connection();
      if (!c) return { ok: false, message: 'The site is not connected to a Shopify store.' };
      // The store the run read the site as connected to, and no other: a question reads the site as it was asked.
      if (c.connectionId !== connectionId)
        return { ok: false, message: 'The site’s Shopify store changed since this request began. Ask again.' };
      const auth: StorefrontAuth = c.publicToken ? { kind: 'public', token: c.publicToken } : { kind: 'tokenless' };
      const variables = {
        first: Math.max(1, Math.min(CATALOGUE_MAX, first)),
        ...(after ? { after: after.slice(0, MAX_CURSOR) } : {}),
        ...(query ? { query: query.slice(0, 100) } : {}),
        ...(c.market ? { country: c.market.country, language: c.market.language } : {})
      };
      try {
        const data = await request((s) =>
          storefrontTransport(
            c,
            auth,
            transportOptions
          )<Record<string, { pageInfo?: { hasNextPage?: unknown; endCursor?: unknown }; nodes?: unknown[] } | undefined>>({
            document: kind === 'product' ? CATALOGUE_PRODUCTS_QUERY : CATALOGUE_COLLECTIONS_QUERY,
            variables,
            mutation: false,
            signal: s
          })
        );
        const page = data?.[kind === 'product' ? 'products' : 'collections'];
        const items = (Array.isArray(page?.nodes) ? page.nodes : [])
          .map((n) => catalogueItem(kind, n))
          .filter((n): n is ShopifyCatalogueItem => !!n)
          .slice(0, CATALOGUE_MAX);
        const cursor = page?.pageInfo?.hasNextPage === true && opaque(page.pageInfo.endCursor, MAX_CURSOR) ? page.pageInfo.endCursor : null;
        if (connection()?.connectionId !== c.connectionId)
          return { ok: false, message: 'The site’s Shopify store changed while it was read. Read it again.' };
        return { ok: true, connectionId: c.connectionId, items, after: cursor };
      } catch (e) {
        return { ok: false, message: failed(e, c, reads) };
      }
    },

    async lookup({ kind, connectionId, id, handle }) {
      const no = await deps.blocked();
      if (no) return { ok: false, message: no };
      const c = connection();
      if (!c || c.connectionId !== connectionId) return { ok: false, message: 'That is not the store the site is connected to now.' };
      const type = kind === 'product' ? 'Product' : 'Collection';
      if (id !== undefined && (!opaque(id, MAX_ID) || !isShopifyGid(id, type)))
        return { ok: false, message: `That is not a ${kind}’s id (gid://shopify/${type}/…).` };
      if (handle !== undefined && !isShopifyHandle(handle)) return { ok: false, message: `That is not a ${kind}’s handle.` };
      const lookup = id !== undefined ? { id } : { handle: handle! };
      let found: { id?: unknown; handle?: unknown; title?: unknown } | null;
      try {
        const client = createStorefrontClient(c, transportOptions);
        found = await request<{ id?: unknown; handle?: unknown; title?: unknown } | null>((s) =>
          kind === 'product' ? client.getProduct({ ...lookup, signal: s }) : client.getCollection({ ...lookup, first: 1, signal: s })
        );
      } catch (e) {
        return { ok: false, message: failed(e, c, reads) };
      }
      // Exactly the one asked for, as the store names it: never another found by a looser match.
      if (
        !found ||
        !opaque(found.id, MAX_ID) ||
        !isShopifyGid(found.id, type) ||
        !isShopifyHandle(found.handle) ||
        (id !== undefined ? found.id !== id : found.handle !== handle)
      )
        return { ok: false, message: `The store has no ${kind} with that ${id !== undefined ? 'id' : 'handle'} on its storefront.` };
      if (connection()?.connectionId !== c.connectionId)
        return { ok: false, message: 'The site’s Shopify store changed while it was read.' };
      const binding: ShopifyBinding = { kind, connectionId: c.connectionId, id: found.id, handle: found.handle };
      return { ok: true, binding, title: cleanStoreText(found.title, TITLE_CHARS) ?? found.handle };
    },

    endpointsPlan: plan,

    async installEndpoints(asked) {
      const now = await plan();
      if (!now.ok) return now;
      // For the store the author was told of, and no other.
      if (connection()?.connectionId !== asked.connectionId)
        return { ok: false, message: 'The site’s Shopify store changed since the author was asked.' };
      // What the author allowed, and nothing else: anything changed since is asked about again.
      const same = (a: { files: ShopifyEndpointPlanFile[]; variables: string[] }) =>
        JSON.stringify([a.files.map((f) => [f.file, f.text]), a.variables]);
      if (same(now) !== same(asked)) return { ok: false, message: 'The project’s endpoints changed since the author was asked.' };
      if (signal.aborted) return { ok: false, message: 'Canceled.' };
      let namesText: string | null;
      let declarations: string | null;
      try {
        [namesText, declarations] = await Promise.all([
          readRunFile(session.dir, ENV_NAMES_FILE),
          readRunFile(session.dir, ENV_DECLARATIONS_FILE)
        ]);
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
      const current = readEnvNames(namesText);
      const added = now.variables.filter((n) => !current.includes(n));
      // The declarations SvelteKit reads are written only while they are none, or exactly the panel's own.
      const managed =
        (declarations === null || declarations === ENV_DECLARATIONS) && (await declarationsManaged(session.dir, declarations));
      if (added.length && !managed)
        return { ok: false, message: 'This project declares its variables itself, so the endpoints are not installed from here.' };
      // The declarations before the names: an install that stops between them leaves the names undeclared, which Site
      // settings > Shopify finishes, never names it counts as declared with nothing SvelteKit reads.
      const changes = [
        ...now.files.map((f) => ({ path: f.file, expected: null, next: f.text })),
        ...(added.length && declarations !== ENV_DECLARATIONS
          ? [{ path: ENV_DECLARATIONS_FILE, expected: declarations, next: ENV_DECLARATIONS }]
          : []),
        ...(added.length ? [{ path: ENV_NAMES_FILE, expected: namesText, next: envNamesJson([...current, ...added]) }] : [])
      ];
      if (!changes.length) return { ok: true, files: [], variables: [] };
      // Asked again where nothing else writes: the same files and names as the author allowed, for the same store, on a
      // site with a server. An endpoint or page the developer made or removed meanwhile is asked about again.
      const refused = async () => {
        if (connection()?.connectionId !== asked.connectionId || !runsOnNode(session.state.site))
          return 'The site’s Shopify store or its type changed since the author was asked.';
        const again = await shopifyInstallPlan(session.dir);
        if ('message' in again) return again.message;
        const files = again.files.filter((f) => f.is === 'missing').map((f) => ({ file: f.file, text: shopifyEndpointText(f.endpoint) }));
        return same({ files, variables: again.declare }) === same(now)
          ? null
          : 'The project’s endpoints changed since the author was asked.';
      };
      let w: Awaited<ReturnType<typeof session.writeRunFiles>>;
      try {
        w = await session.writeRunFiles(runId, changes, deps.stillAllowed, refused);
      } catch (e) {
        // A file that failed as it was saved may have been written, and those before it were: never said to be none.
        return {
          ok: false,
          unsure: true,
          message: `${e instanceof Error ? e.message : String(e)} The install stopped partway, and some of its files may have been written: Site settings > Shopify shows which endpoints are there.`
        };
      }
      if (!w.ok) {
        // A write refused partway keeps what it wrote in the run, which its Undo takes back: said as the session wrote it.
        const made = w.written ?? [];
        for (const f of made) done.set(f, `Wrote ${f} before the install stopped`);
        return { ok: false, message: w.message, ...(made.length ? { partial: made } : {}) };
      }
      if (added.length) deps.restartPreview();
      for (const f of now.files) {
        const route = SHOPIFY_ENDPOINTS.find((e) => shopifyEndpointFile(e.route) === f.file)?.route ?? f.file;
        done.set(f.file, `Installed the ${route} endpoint (${f.file})`);
      }
      for (const n of added) done.set(`env:${n}`, `Declared the ${n} variable`);
      return { ok: true, files: now.files.map((f) => f.file), variables: added };
    },

    changes: () => [...done.values()]
  };
}
