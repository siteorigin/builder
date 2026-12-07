/**
 * The site's Shopify connection and storefront endpoints (#3218, #3222), moved out of the Controller (#3715): testing,
 * saving and disconnecting a store, installing the endpoints that sign in to it, the catalogue pickers, choosing a
 * product or collection again, and the assistant's Shopify tools.
 */
import { app, dialog } from 'electron';
import { type EditOperation, validateOperation } from '@shared/ops';
import type { ShopifyCatalogueCount, ShopifyCatalogueResult } from '@shared/api';
import { runsOnNode } from '@shared/deploy-target';
import { ProjectSession } from '../project/session';
import { written } from '../project/save-error';
import { loadSettings } from '../settings';
import { readLocalEnvValues } from '../project/endpoint-env';
import { CATALOGUE_COUNT_MS, countShopifyCatalogue, listShopifyCatalogue } from '../shopify-catalogue';
import { sameValue } from '@shared/same';
import { newId } from '@shared/ids';
import {
  failureCheck,
  SHOPIFY_DOMAIN_ENV,
  SHOPIFY_PRIVATE_TOKEN_ENV,
  shopifyDeliveryStop,
  type ShopifyChange,
  type ShopifyCheck,
  type ShopifyEndpointsChange,
  type ShopifySaved,
  type ShopifyStatus,
  type ShopifyTestOutcome
} from '@shared/shopify-setup';
import { isShopifyConnection, type ShopifyConnection } from '@shared/shopify/connection';
import { createStorefrontClient } from '@shared/shopify/client';
import { isShopifyGid } from '@shared/shopify/gid';
import { StorefrontError } from '@shared/shopify/transport';
import { draftShopifyConnection, testShopifyConnection } from '../shopify-connect';
import {
  installShopifyEndpoints,
  removeShopifyEndpoints,
  setShopifyEndpointsStore,
  setShopifyPrivateToken,
  shopifyEndpointsState
} from '../project/shopify-endpoints';
import { createAgentShopify } from '../project/agent-shopify';
import type { ShopifyToolHost } from '@agent/shopify-tools';
import { isShopifyBinding } from '@engine/shopify-bindings';
import type { ControllerContext, Coordinators } from './context';

/** Everything the open project does with its Shopify store. */
export class ShopifyCoordinator {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  // -------------------------------------------------------------------------
  // The site's Shopify connection (#3218)
  // -------------------------------------------------------------------------

  /** The store tests and catalogue reads under way: each is ended when its project closes. */
  private shopifyRuns = new Set<AbortController>();
  /** The test Site settings > Shopify asked for last: a newer one ends it, as does Cancel. */
  private shopifyTestRun: AbortController | null = null;
  /** The demo website the author allowed: for one opening of the project and one connection, never kept. */
  private shopifyDemoFor: { opening: string; connectionId: string } | null = null;
  /** The Shopify changes asked for, one at a time: a Disconnect's cleanup and its edit are never split by another. */
  private shopifyQueue: Promise<unknown> = Promise.resolve();

  /** Run `task` once every Shopify change asked for before it has ended. */
  private shopifySerial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.shopifyQueue.then(task, task);
    this.shopifyQueue = run.catch(() => undefined);
    return run;
  }

  /** The connection a demo website may be delivered for now, or null. */
  shopifyDemoAllowed(): string | null {
    const d = this.shopifyDemoFor;
    return d && d.opening === this.context.workspaceKey ? d.connectionId : null;
  }

  /** Why the open project's website is not delivered now (a demo store's, not allowed), or null: see shopifyDeliveryStop. */
  shopifyStop(s: ProjectSession): string | null {
    return shopifyDeliveryStop(s.state.site.shopify, this.shopifyDemoAllowed());
  }

  /** The open project, while it is still the opening asked about; for a change, one this app may write now. */
  private shopifySession(opening: unknown, opts: { write?: boolean } = {}): { s: ProjectSession } | { message: string } {
    const s = this.context.session;
    if (!s || this.context.closing || typeof opening !== 'string' || opening !== this.context.workspaceKey)
      return { message: 'No project is open.' };
    if (opts.write && s.readOnly) return { message: s.readOnly.reason };
    if (opts.write && this.context.aiBusy())
      return { message: 'The AI is making changes. Stop it before changing the Shopify connection.' };
    return { s };
  }

  /** Whether `s` is still the open project, at the same opening. */
  private stillOpen(s: ProjectSession, opening: unknown): boolean {
    return this.context.session === s && !this.context.closing && opening === this.context.workspaceKey;
  }

  /** The connection a draft from the editor makes beside the site's own, or why it cannot make one: draftShopifyConnection. */
  private draftConnection(s: ProjectSession, draft: unknown): { connection: ShopifyConnection } | { message: string } {
    return draftShopifyConnection(s.state.site.shopify, draft);
  }

  /** Test `connection` (with `privateToken` too, when given), ended with the project, or by `signal`. */
  private async testShopify(
    s: ProjectSession,
    connection: ShopifyConnection,
    opts: { privateToken?: string; signal?: AbortSignal } = {}
  ): Promise<ShopifyTestOutcome> {
    const abort = new AbortController();
    const off = () => abort.abort();
    opts.signal?.addEventListener('abort', off, { once: true });
    this.shopifyRuns.add(abort);
    try {
      const r = await testShopifyConnection(connection, {
        signal: abort.signal,
        ...(opts.privateToken !== undefined ? { privateToken: opts.privateToken } : {})
      });
      return this.context.session === s ? r : { ok: false, message: 'The project was closed before the store was tested.' };
    } finally {
      this.shopifyRuns.delete(abort);
      opts.signal?.removeEventListener('abort', off);
    }
  }

  /**
   * The private token the site's endpoints sign in with on this computer, when .env gives one for `connection`'s store:
   * one kept beside another store's address (a switch undone, say) is never sent to this one. Never sent to the editor.
   */
  private async localShopifyToken(s: ProjectSession, connection: ShopifyConnection): Promise<string | undefined> {
    try {
      // Both from one reading of .env, so a write between two readings can't pair one store's address with another's token.
      const env = await readLocalEnvValues(s.dir, [SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV]);
      return env[SHOPIFY_DOMAIN_ENV] === connection.shopDomain ? env[SHOPIFY_PRIVATE_TOKEN_ENV] || undefined : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * A write fence for `s` that writes only while the site is still connected to `connection` as it was (the same ID
   * and store), no AI run is making changes, and, for the endpoints (`server`), the site still runs on a server.
   */
  private shopifyFence(s: ProjectSession, connection: ShopifyConnection, opts: { server?: boolean } = {}) {
    return this.context.writeFence(s, () => {
      const now = s.state.site.shopify;
      if (!now || now.connectionId !== connection.connectionId || now.shopDomain !== connection.shopDomain)
        throw new Error('The site’s Shopify store changed meanwhile, so nothing was written. Try again.');
      if (this.context.aiBusy()) throw new Error('The AI is making changes. Stop it, then try again.');
      if (opts.server && !runsOnNode(s.state.site)) throw new Error('The site is no longer a site with a server, so nothing was written.');
    });
  }

  /** The site's connection, while it is still the one with ID `expected` the editor showed. */
  private shownConnection(s: ProjectSession, expected: unknown): { connection: ShopifyConnection } | { message: string } {
    const c = s.state.site.shopify;
    if (!isShopifyConnection(c)) return { message: 'The site is not connected to a Shopify store.' };
    if (typeof expected !== 'string' || expected !== c.connectionId)
      return { message: 'The site’s Shopify store changed since this was shown. Look again, then try again.' };
    return { connection: c };
  }

  /** What Site settings > Shopify shows beside the connection: the endpoints on disk, and whether a demo is allowed. */
  async shopifyStatus(opening: unknown): Promise<{ ok: true; status: ShopifyStatus } | { ok: false; message: string }> {
    const at = this.shopifySession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    // Looked at in any mode, so Disconnect says what goes with the store; only Developer mode installs them.
    const onDisk = await shopifyEndpointsState(at.s.dir).catch(() => null);
    // A site with a server shows them; any other still says what is on disk, which Disconnect takes away with the store.
    const endpoints = onDisk && (runsOnNode(at.s.state.site) || onDisk.installed.length || onDisk.changed.length) ? onDisk : null;
    if (!this.stillOpen(at.s, opening)) return { ok: false, message: 'No project is open.' };
    const id = at.s.state.site.shopify?.connectionId;
    return { ok: true, status: { endpoints, demoAllowed: !!id && this.shopifyDemoAllowed() === id } };
  }

  /**
   * Test a store: a draft the author is setting up, or (`draft` absent) the connection the site has, with the private
   * token its endpoints have in .env for that store. A newer test, or Cancel, ends this one, from the moment it is asked.
   */
  async shopifyTest(request: unknown, opening: unknown): Promise<ShopifyTestOutcome> {
    const at = this.shopifySession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    this.shopifyTestRun?.abort();
    const run = new AbortController();
    this.shopifyTestRun = run;
    try {
      const r = (request && typeof request === 'object' ? request : {}) as { draft?: unknown };
      let connection: ShopifyConnection;
      let privateToken: string | undefined;
      if (r.draft !== undefined) {
        const made = this.draftConnection(at.s, r.draft);
        if ('message' in made) return { ok: false, message: made.message };
        connection = made.connection;
      } else {
        const saved = at.s.state.site.shopify;
        if (!isShopifyConnection(saved)) return { ok: false, message: 'The site is not connected to a Shopify store.' };
        connection = saved;
        if (saved.mode === 'live') privateToken = await this.localShopifyToken(at.s, saved);
      }
      if (run.signal.aborted) return { ok: false, message: 'Stopped.', canceled: true };
      const tested = await this.testShopify(at.s, connection, { signal: run.signal, ...(privateToken ? { privateToken } : {}) });
      return this.stillOpen(at.s, opening) ? tested : { ok: false, message: 'The project was closed before the store was tested.' };
    } finally {
      if (this.shopifyTestRun === run) this.shopifyTestRun = null;
    }
  }

  /** End the test Site settings > Shopify asked for last. */
  shopifyCancel() {
    this.shopifyTestRun?.abort();
  }

  /**
   * Connect the site to the store `draft` names, once a test of it passes now: a store that answered with its catalogue,
   * or with an empty one (its credentials work). Saved against the project as it was when the test began; a store with
   * another address or mode takes a new connection ID, so every product a component chose before waits to be chosen
   * again, and its endpoints' address follows it in .env (a private token for the other store is removed first).
   */
  shopifySave(request: unknown, opening: unknown): Promise<ShopifySaved> {
    return this.shopifySerial(() => this.shopifySaveNow(request, opening));
  }

  private async shopifySaveNow(request: unknown, opening: unknown): Promise<ShopifySaved> {
    const at = this.shopifySession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    const made = this.draftConnection(s, (request as { draft?: unknown } | null)?.draft);
    if ('message' in made) return { ok: false, message: made.message };
    const { connection } = made;
    const before = s.state.site.shopify;
    const revision = s.revision;
    const tested = await this.testShopify(s, connection);
    if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the store was saved.' };
    if (!tested.ok) return tested;
    if (tested.check.state !== 'connected-demo' && tested.check.state !== 'connected-live' && tested.check.state !== 'empty-catalog')
      return { ok: false, message: tested.check.message, check: tested.check };
    if (this.context.aiBusy())
      return { ok: false, message: 'The AI is making changes. Stop it before changing the Shopify connection.', check: tested.check };
    const switching = !!before && before.connectionId !== connection.connectionId;
    const label = !before
      ? 'Connect a Shopify store'
      : switching
        ? before.mode === 'mock' && connection.mode === 'live'
          ? 'Switch the demo store to a live store'
          : 'Connect another Shopify store'
        : 'Update the Shopify connection';
    const r = await s.apply(
      { operations: [{ type: 'shopify.connect', connection } as unknown as EditOperation], expectedRevision: revision },
      { label, source: 'user' }
    );
    if (!r.ok)
      return {
        ok: false,
        message:
          r.error?.code === 'STALE_REVISION'
            ? 'The project changed while the store was being tested, so it was not saved. Save it again.'
            : (r.error?.message ?? 'The connection could not be saved.'),
        check: tested.check
      };
    // A demo allowed for the store before is not allowed for another.
    if (switching) this.shopifyDemoFor = null;
    let message: string | undefined;
    if (before && before.shopDomain !== connection.shopDomain) {
      const env = await setShopifyEndpointsStore(s.dir, { domain: connection.shopDomain }, this.shopifyFence(s, connection));
      if (!env.ok)
        message = `The site’s endpoints still name the other store: ${env.message} Install them again in Shopify to point them at this one.`;
      else if (env.tokenRemoved)
        message = 'The private token for the other store was removed from .env: give the endpoints this store’s in Server endpoints.';
      if (env.ok && this.context.session === s) this.peers.endpoints.restartForEnvironment(s);
    }
    return { ok: true, revision: r.revision, check: tested.check, connection, ...(message ? { message } : {}) };
  }

  /**
   * Disconnect the site from the store the editor showed (`connectionId`). The endpoints installed for it, unchanged, go
   * first, with the variables they read and their values in .env, while the site is still connected to it; only then
   * does the site stop selling from it, so no endpoint is ever left importing what the site no longer makes. One the
   * developer changed stops the disconnection until it is removed or put back.
   */
  shopifyDisconnect(request: unknown, opening: unknown): Promise<ShopifyChange> {
    return this.shopifySerial(() => this.shopifyDisconnectNow(request, opening));
  }

  private async shopifyDisconnectNow(request: unknown, opening: unknown): Promise<ShopifyChange> {
    const at = this.shopifySession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    const c = s.state.site.shopify;
    if (!c) return { ok: true, revision: s.revision };
    const req = (request && typeof request === 'object' ? request : {}) as { connectionId?: unknown; endpoints?: unknown };
    if (req.connectionId !== c.connectionId)
      return { ok: false, message: 'The site’s Shopify store changed since this was shown. Look again, then try again.' };
    // Confirmed without endpoints to remove: none installed since may go unasked.
    if (req.endpoints !== true && (await shopifyEndpointsState(s.dir).catch(() => null))?.installed.length)
      return { ok: false, message: 'The store’s endpoints were installed since this was shown. Look again, then disconnect.' };
    const removed = await removeShopifyEndpoints(
      s.dir,
      this.context.writeFence(s, () => {
        if (s.state.site.shopify?.connectionId !== c.connectionId)
          throw new Error('The site’s Shopify store changed meanwhile, so nothing was removed. Look again, then try again.');
        if (this.context.aiBusy()) throw new Error('The AI is making changes. Stop it before changing the Shopify connection.');
        // Nothing goes while the disconnection itself would be refused.
        const blocked = s.documentsBlocked;
        if (blocked) throw new Error(blocked);
      })
    );
    if (!removed.ok) return { ok: false, message: removed.message };
    if (removed.files.length && this.context.session === s) {
      await this.peers.exports.readEndpoints(s);
      this.peers.endpoints.restartForEnvironment(s);
    }
    if (!this.stillOpen(s, opening)) return { ok: false, message: 'No project is open.' };
    if (s.state.site.shopify?.connectionId !== c.connectionId)
      return { ok: false, message: 'The site’s Shopify store changed meanwhile. Look again, then try again.' };
    const r = await s.apply(
      { operations: [{ type: 'shopify.disconnect' } as EditOperation], expectedRevision: s.revision },
      { label: 'Disconnect the Shopify store', source: 'user' }
    );
    if (!r.ok)
      return {
        ok: false,
        message: `${removed.files.length ? 'The store’s endpoints were removed, but the' : 'The'} store could not be disconnected: ${r.error?.message ?? 'try again.'}`
      };
    this.shopifyDemoFor = null;
    return { ok: true, revision: r.revision };
  }

  /**
   * Install the site's Shopify endpoints (a site with a server, in Developer mode), with the store's address and, when
   * given, its private token in .env, once a test of the store with that token passes. Installing again finishes an
   * install that stopped partway, and points endpoints that name another store at this one.
   */
  shopifyInstallEndpoints(request: unknown, opening: unknown): Promise<ShopifyEndpointsChange> {
    return this.shopifySerial(() => this.shopifyInstallEndpointsNow(request, opening));
  }

  private async shopifyInstallEndpointsNow(request: unknown, opening: unknown): Promise<ShopifyEndpointsChange> {
    const at = await this.peers.endpoints.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    if (this.context.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before installing endpoints.' };
    const req = (request && typeof request === 'object' ? request : {}) as { connectionId?: unknown; privateToken?: unknown };
    const shown = this.shownConnection(s, req.connectionId);
    if ('message' in shown) return { ok: false, message: shown.message };
    const { connection } = shown;
    if (!runsOnNode(s.state.site))
      return {
        ok: false,
        message: 'The endpoints run on a server: set Site type to Site with server in Site settings > Deployment first.'
      };
    const privateToken = typeof req.privateToken === 'string' && req.privateToken.trim() ? req.privateToken.trim() : undefined;
    if (privateToken && connection.mode !== 'live') return { ok: false, message: 'A demo store takes no private token.' };
    let check: ShopifyCheck | undefined;
    if (privateToken) {
      const tested = await this.testShopify(s, connection, { privateToken });
      if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the endpoints were installed.' };
      if (!tested.ok) return tested;
      check = tested.check;
      if (check.state !== 'connected-live' && check.state !== 'empty-catalog') return { ok: false, message: check.message, check };
    }
    const r = await installShopifyEndpoints(
      s.dir,
      { domain: connection.shopDomain, ...(privateToken ? { privateToken } : {}) },
      this.shopifyFence(s, connection, { server: true })
    );
    if (!r.ok) return { ...r, ...(check ? { check } : {}) };
    if (this.context.session === s) {
      await this.peers.exports.readEndpoints(s);
      this.peers.endpoints.restartForEnvironment(s);
    }
    return { ok: true, files: r.files, ...(check ? { check } : {}) };
  }

  /** Replace the private token the endpoints sign in with, once a test with it passes; null removes it. */
  shopifySetPrivateToken(request: unknown, opening: unknown): Promise<ShopifyEndpointsChange> {
    return this.shopifySerial(() => this.shopifySetPrivateTokenNow(request, opening));
  }

  private async shopifySetPrivateTokenNow(request: unknown, opening: unknown): Promise<ShopifyEndpointsChange> {
    const at = await this.peers.endpoints.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    if (this.context.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before changing the token.' };
    const req = (request && typeof request === 'object' ? request : {}) as { connectionId?: unknown; privateToken?: unknown };
    const shown = this.shownConnection(s, req.connectionId);
    if ('message' in shown) return { ok: false, message: shown.message };
    const { connection } = shown;
    if (connection.mode !== 'live') return { ok: false, message: 'Only a live store takes a private token.' };
    const privateToken = typeof req.privateToken === 'string' ? req.privateToken.trim() : null;
    if (req.privateToken !== null && !privateToken) return { ok: false, message: 'Paste the private token.' };
    let check: ShopifyCheck | undefined;
    if (privateToken) {
      const tested = await this.testShopify(s, connection, { privateToken });
      if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the token was saved.' };
      if (!tested.ok) return tested;
      check = tested.check;
      if (check.state !== 'connected-live' && check.state !== 'empty-catalog') return { ok: false, message: check.message, check };
    }
    const r = await setShopifyPrivateToken(
      s.dir,
      { domain: connection.shopDomain, token: privateToken },
      this.shopifyFence(s, connection, { server: true })
    );
    if (!r.ok) return { ...r, ...(check ? { check } : {}) };
    if (r.changed && this.context.session === s) this.peers.endpoints.restartForEnvironment(s);
    return { ok: true, ...(check ? { check } : {}) };
  }

  /**
   * Allow, or stop allowing, a demo website of the site's demo store to be delivered (exported, published, pushed) in this
   * opening of the project. Every page of it says it is a demo. Never kept: the project opened again asks again.
   */
  shopifyAllowDemo(allow: unknown, opening: unknown): { ok: true; demoAllowed: boolean } | { ok: false; message: string } {
    const at = this.shopifySession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    const c = at.s.state.site.shopify;
    if (allow === true) {
      if (!isShopifyConnection(c) || c.mode !== 'mock')
        return { ok: false, message: 'Only a site connected to a demo store has a demo website.' };
      this.shopifyDemoFor = { opening: opening as string, connectionId: c.connectionId };
      return { ok: true, demoAllowed: true };
    }
    this.shopifyDemoFor = null;
    return { ok: true, demoAllowed: false };
  }

  /** The store listings under way, by the ID each was asked for with: each is in shopifyRuns too, so it ends with its project. */
  private shopifyListings = new Map<string, AbortController>();

  /**
   * A page of the open project's own Shopify store's products or collections, to choose one from by name (the
   * Inspector's picker, #3220, and Site settings > Shopify's, #3218), read with the connection the project holds. Its
   * answer is given only while the project, and its connection, are still the ones it was asked of. `id` names it to stop.
   */
  async shopifyCatalogue(request: unknown, opening: unknown, id?: unknown): Promise<ShopifyCatalogueResult> {
    const at = this.shopifySession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    const connection = s.state.site.shopify;
    if (!isShopifyConnection(connection)) return { ok: false, message: 'The site is not connected to a Shopify store. Connect one first.' };
    const job = new AbortController();
    const named = typeof id === 'string' && id ? id : newId('shopify');
    this.shopifyListings.get(named)?.abort();
    this.shopifyListings.set(named, job);
    this.shopifyRuns.add(job);
    try {
      const answer = await listShopifyCatalogue(connection, request, { signal: job.signal });
      if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the store answered.', stopped: true };
      if (!sameValue(s.state.site.shopify, connection))
        return { ok: false, message: 'The site’s store connection changed before the store answered. Try again.' };
      return answer;
    } finally {
      this.shopifyRuns.delete(job);
      if (this.shopifyListings.get(named) === job) this.shopifyListings.delete(named);
    }
  }

  /**
   * How many of the open project's store's products and collections a static website's build would make pages of, for
   * the Export dialog's summary (#3605), counted with the connection the project holds. Its answer is given only while
   * the project, and its connection, are still the ones it was asked of; a store that takes longer than
   * CATALOGUE_COUNT_MS leaves the summary uncounted. `id` names it to stop with stopShopifyCatalogue.
   */
  async shopifyCatalogueCount(opening: unknown, id?: unknown): Promise<ShopifyCatalogueCount> {
    const at = this.shopifySession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    const connection = s.state.site.shopify;
    if (!isShopifyConnection(connection)) return { ok: false, message: 'The site is not connected to a Shopify store.' };
    const job = new AbortController();
    const named = typeof id === 'string' && id ? id : newId('shopify');
    this.shopifyListings.get(named)?.abort();
    this.shopifyListings.set(named, job);
    this.shopifyRuns.add(job);
    const timer = setTimeout(() => job.abort(), CATALOGUE_COUNT_MS);
    try {
      const answer = await countShopifyCatalogue(connection, { signal: job.signal });
      if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the store answered.', stopped: true };
      if (!sameValue(s.state.site.shopify, connection))
        return { ok: false, message: 'The site’s store connection changed before the store answered.' };
      return answer;
    } finally {
      clearTimeout(timer);
      this.shopifyRuns.delete(job);
      if (this.shopifyListings.get(named) === job) this.shopifyListings.delete(named);
    }
  }

  /** Call off the store's listing asked for with `id`. */
  stopShopifyCatalogue(id: unknown) {
    if (typeof id === 'string') this.shopifyListings.get(id)?.abort();
  }

  /**
   * Choose again the product or collection a component names from another store (engine/shopify-bindings.ts): the one
   * with ID `id` in the connected store the choice was read from (`connectionId`), looked up exactly (never by its
   * handle or title), put in place of `from` at `place` while that is still there.
   */
  shopifyRemap(request: unknown, opening: unknown): Promise<ShopifyChange> {
    return this.shopifySerial(() => this.shopifyRemapNow(request, opening));
  }

  private async shopifyRemapNow(request: unknown, opening: unknown): Promise<ShopifyChange> {
    const at = this.shopifySession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    const r = (request && typeof request === 'object' ? request : {}) as {
      connectionId?: unknown;
      place?: unknown;
      from?: unknown;
      id?: unknown;
    };
    const shown = this.shownConnection(s, r.connectionId);
    if ('message' in shown) return { ok: false, message: shown.message };
    const { connection } = shown;
    if (!isShopifyBinding(r.from)) return { ok: false, message: 'That is not a product or collection a component shows.' };
    const from = r.from;
    const type = from.kind === 'product' ? 'Product' : 'Collection';
    if (!isShopifyGid(r.id, type)) return { ok: false, message: `Choose a ${from.kind} of the store.` };
    // A place the change could never be saved at is refused before the store is asked anything (#4566).
    const asked = { kind: from.kind, connectionId: connection.connectionId, id: r.id, handle: from.handle };
    if (!validateOperation({ type: 'shopify.remapBinding', place: r.place, from, to: asked }).ok)
      return { ok: false, message: `That ${from.kind} can’t be chosen there.` };
    const revision = s.revision;
    const abort = new AbortController();
    this.shopifyRuns.add(abort);
    let found: { id: string; handle: string } | null;
    try {
      const client = createStorefrontClient(connection);
      found =
        from.kind === 'product'
          ? await client.getProduct({ id: r.id, signal: abort.signal })
          : await client.getCollection({ id: r.id, first: 1, signal: abort.signal });
    } catch (e) {
      const kind = e instanceof StorefrontError ? e.kind : 'unknown';
      return { ok: false, message: failureCheck(kind, connection.mode)?.message ?? 'The store could not be read.' };
    } finally {
      this.shopifyRuns.delete(abort);
    }
    if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the choice was saved.' };
    if (!found) return { ok: false, message: `The store has no such ${from.kind} on its storefront now.` };
    if (this.context.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before changing what a component shows.' };
    const to = { kind: from.kind, connectionId: connection.connectionId, id: found.id, handle: found.handle };
    const applied = await s.apply(
      { operations: [{ type: 'shopify.remapBinding', place: r.place, from, to } as unknown as EditOperation], expectedRevision: revision },
      { label: `Choose the ${from.kind} “${found.handle}”`, source: 'user' }
    );
    if (!applied.ok)
      return {
        ok: false,
        message:
          applied.error?.code === 'STALE_REVISION'
            ? 'The project changed while the store was being read. Choose it again.'
            : (applied.error?.message ?? 'The choice could not be saved.')
      };
    return { ok: true, revision: applied.revision };
  }

  /**
   * The assistant's Shopify tools (#3222) for run `runId` in `session`, the project it started in, ended with `signal`:
   * null when that is no longer the open project. Each call asks again that it still is, in the same opening; the
   * endpoints' install also that Developer mode is still on, as it was when the run started. A store test or catalogue
   * read under way is ended with the project, as Site settings' own are.
   */
  agentShopify(session: unknown, runId: string, signal: AbortSignal): ShopifyToolHost | null {
    const s = this.context.session;
    if (!s || s !== session || this.context.closing) return null;
    const opening = this.context.workspaceKey;
    const epoch = this.peers.code.codeEpoch;
    const current = () => this.context.session === s && !this.context.closing && this.context.workspaceKey === opening;
    return createAgentShopify({
      session: s,
      runId,
      signal,
      blocked: async (opts = {}) => {
        if (signal.aborted) return 'Canceled';
        if (!current()) return 'The project was closed.';
        if (opts.code) {
          if (this.peers.code.codeEpoch !== epoch || !(await loadSettings()).settings.developerMode)
            return 'The Shopify endpoints are server code, which needs Developer mode, and it was turned off. Tell the author.';
          if (!current() || this.peers.code.codeEpoch !== epoch) return 'The project was closed.';
        }
        if (opts.write && s.readOnly) return s.readOnly.reason;
        return null;
      },
      stillAllowed: () => current() && this.peers.code.codeEpoch === epoch && !signal.aborted,
      track: (abort) => {
        this.shopifyRuns.add(abort);
        return () => this.shopifyRuns.delete(abort);
      },
      restartPreview: () => this.peers.endpoints.restartForEnvironment(s)
    });
  }

  /** The project is closing: a store being tested or read is ended, and a demo website allowed was for this opening alone. */
  endProject() {
    for (const run of this.shopifyRuns) run.abort();
    this.shopifyRuns.clear();
    this.shopifyDemoFor = null;
  }
}
