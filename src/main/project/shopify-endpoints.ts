/**
 * The Shopify endpoints of a site with a server, on disk (#3218): Site settings > Shopify installs the three endpoints
 * of shared/shopify-setup.ts (SHOPIFY_ENDPOINTS) as the site's own `+server.ts` files, and declares the two variables
 * they read (SHOPIFY_STORE_DOMAIN, SHOPIFY_STOREFRONT_PRIVATE_TOKEN) through the Endpoints panel's own variables
 * (main/project/endpoint-env.ts): so the store's address and its private token are in the project's `.env` (mode 0600,
 * which no export, saved version or preview serves) and nowhere else on this computer, and Publish to web offers to set
 * them at the host, as it does every variable the site's code reads.
 *
 * An install is refused whole, before anything is written, where it could not finish: a route that already has an
 * endpoint or page of the developer's, declarations the developer keeps themselves, a local file the preview reads in
 * place of `.env`, a public variable made from the private token, or the two names already used by code of the
 * developer's own. The endpoints' files are made before anything of `.env` changes, so an install that stopped partway
 * always leaves an endpoint behind as it was installed, which marks the names as the endpoints' own, and installing again
 * finishes it. In `.env`, a token kept for another store goes before the address changes, and a new token is written
 * only after it: whatever stops between two writes, the address never names a store its token is not for.
 * Disconnecting takes away only what was installed and is unchanged, the variables before the files, and is refused
 * whole while an endpoint was changed. Nothing here depends on Electron, so it is unit tested directly.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { MAX_ENV_NAMES } from '@shared/endpoint-env';
import {
  SHOPIFY_DOMAIN_ENV,
  SHOPIFY_ENDPOINTS,
  SHOPIFY_ENV_NAMES,
  SHOPIFY_PRIVATE_TOKEN_ENV,
  shopifyEndpointFile,
  shopifyEndpointText,
  type ShopifyEndpointsResult,
  type ShopifyEndpointsState
} from '@shared/shopify-setup';
import { safeJoin } from './fsutil';
import { lookPlain, routeTaken } from './endpoints';
import {
  changeEndpointVariable,
  LocalEnvReferenceError,
  localEnvOverride,
  publicEnvAlias,
  readEndpointEnvironment,
  readLocalEnvValue,
  readLocalEnvValues
} from './endpoint-env';

type Fence = (write: () => Promise<void>) => Promise<boolean>;

/** A write run where it is: inside a fence already held. */
const inline: Fence = async (write) => {
  await write();
  return true;
};

/** Each endpoint's file, and whether it is there as it was installed, changed, or not there. */
async function endpointFiles(
  dir: string
): Promise<Array<{ endpoint: (typeof SHOPIFY_ENDPOINTS)[number]; file: string; is: 'installed' | 'changed' | 'missing' }>> {
  const out = [];
  for (const endpoint of SHOPIFY_ENDPOINTS) {
    const file = shopifyEndpointFile(endpoint.route);
    const at = lookPlain(dir, file);
    const is =
      at.kind === 'missing'
        ? 'missing'
        : at.kind === 'other'
          ? 'changed'
          : (await fs.readFile(at.abs, 'utf8').catch(() => null)) === shopifyEndpointText(endpoint)
            ? 'installed'
            : 'changed';
    out.push({ endpoint, file, is } as const);
  }
  return out;
}

/** The endpoints, and the variables they read, as they are in the project at `dir`. `domain`: the store `.env` names. */
export async function shopifyEndpointsState(dir: string): Promise<ShopifyEndpointsState> {
  const out: ShopifyEndpointsState = { installed: [], changed: [], missing: [], local: {}, domain: null, declared: false };
  for (const f of await endpointFiles(dir)) out[f.is].push(f.file);
  const env = await readEndpointEnvironment(dir).catch(() => null);
  for (const name of SHOPIFY_ENV_NAMES) out.local[name] = !!env?.variables.some((v) => v.name === name && v.local);
  out.declared = SHOPIFY_ENV_NAMES.every((name) => !!env?.variables.some((v) => v.name === name && v.declared));
  out.domain = await readLocalEnvValue(dir, SHOPIFY_DOMAIN_ENV).catch(() => null);
  // A private token is one the endpoints sign in with: an empty one, as they read it, is none.
  // One made from another variable is one; one that can't be read is said not to be.
  if (out.local[SHOPIFY_PRIVATE_TOKEN_ENV])
    out.local[SHOPIFY_PRIVATE_TOKEN_ENV] = await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV).then(
      (v) => !!v?.trim(),
      (e: unknown) => e instanceof LocalEnvReferenceError
    );
  return out;
}

/**
 * Why the private token can't be set in `.env` here, or null: a local file the preview reads in place of `.env` sets
 * it, or a public variable (whose value is sent to browsers) is made from it. Asked inside the fence of every write.
 */
async function privateTokenProblem(dir: string): Promise<string | null> {
  for (const name of SHOPIFY_ENV_NAMES) {
    const over = await localEnvOverride(dir, name);
    if (over)
      return `${over} sets ${name} too, and the preview reads that value in place of the one in .env. Remove ${name} from ${over} first.`;
  }
  const alias = await publicEnvAlias(dir, SHOPIFY_PRIVATE_TOKEN_ENV);
  if (alias)
    return `${alias} is made from ${SHOPIFY_PRIVATE_TOKEN_ENV}, and a public variable’s value is sent to browsers, so the private token is not set here. Remove ${alias} first.`;
  return null;
}

/**
 * What installing the endpoints in the project at `dir` would make (each endpoint not there as it was installed) and
 * the variables it would declare, or why nothing is installed: declarations the developer keeps themselves, a local file
 * the preview reads in place of `.env`, a public variable made from the private token, an endpoint changed since it was
 * installed, a route that has an endpoint or page of the developer's, the two names already used by the developer's own
 * code (unless these endpoints, installed partway, declared them), or no room for two more names. Shared by Site
 * settings' install and the assistant's (#3222), which asks it again where nothing else writes.
 */
export async function shopifyInstallPlan(
  dir: string
): Promise<{ files: Awaited<ReturnType<typeof endpointFiles>>; declare: string[] } | { message: string }> {
  const env = await readEndpointEnvironment(dir);
  if (env.declarations === 'own')
    return {
      message: `This project declares its variables itself (in its own src/env.js or src/env.ts), so the endpoints are not installed from here: declare ${SHOPIFY_DOMAIN_ENV} and ${SHOPIFY_PRIVATE_TOKEN_ENV} there first.`
    };
  const problem = await privateTokenProblem(dir);
  if (problem) return { message: problem };
  const files = await endpointFiles(dir);
  const changed = files.find((f) => f.is === 'changed');
  if (changed)
    return {
      message: `${changed.file} is not the endpoint Site settings installs. Nothing was installed: remove it first, or keep your own endpoints.`
    };
  for (const f of files.filter((x) => x.is === 'missing')) {
    const taken = await routeTaken(dir, f.endpoint.route);
    if (taken) return { message: `${taken} Nothing was installed: remove it first, or keep your own endpoints.` };
  }
  // The two names are the endpoints' alone: code of the developer's own that reads them keeps them, unless these
  // endpoints (an install that stopped partway) are what declared them.
  const ours = files.some((f) => f.is === 'installed');
  const used = env.variables.filter((v) => SHOPIFY_ENV_NAMES.includes(v.name) && (v.declared || v.local)).map((v) => v.name);
  if (used.length && !ours)
    return {
      message: `${used.join(' and ')} ${used.length > 1 ? 'are' : 'is'} already used by this project’s own code. Nothing was installed: rename ${used.length > 1 ? 'them' : 'it'} in API endpoints first, or keep your own endpoints.`
    };
  const declared = env.variables.filter((v) => v.declared).map((v) => v.name);
  const declare = SHOPIFY_ENV_NAMES.filter((n) => !declared.includes(n));
  if (declared.length + declare.length > MAX_ENV_NAMES)
    return { message: `A project can declare at most ${MAX_ENV_NAMES} variables here: remove one you no longer need first.` };
  return { files, declare };
}

/**
 * Install the endpoints in the project at `dir`, for the store at `domain`, inside `fence` (the controller's
 * writeFence, whose check sees that the store is still the one asked for): each endpoint not already there as it was
 * installed, made only where nothing is; then a token kept for another store removed, the address, and the private
 * token when one is given (none given keeps one already there for this same store).
 */
export async function installShopifyEndpoints(
  dir: string,
  opts: { domain: string; privateToken?: string },
  fence: Fence
): Promise<ShopifyEndpointsResult> {
  let outcome: ShopifyEndpointsResult | null = null;
  try {
    const wrote = await fence(async () => {
      const plan = await shopifyInstallPlan(dir);
      if ('message' in plan) {
        outcome = { ok: false, message: plan.message };
        return;
      }
      const { files } = plan;
      // The files first: an install that stops after one of them is the endpoints' own to finish.
      const made: string[] = [];
      for (const f of files.filter((x) => x.is === 'missing')) {
        const abs = safeJoin(dir, f.file);
        await fs.mkdir(join(abs, '..'), { recursive: true });
        // Made only where nothing is: a file that turned up since the route was looked at is kept.
        const handle = await fs.open(abs, 'wx');
        let whole = false;
        try {
          await handle.writeFile(shopifyEndpointText(f.endpoint));
          whole = true;
        } finally {
          await handle.close();
          // A file only partly written is never left to look like one the developer changed.
          if (!whole) await fs.rm(abs, { force: true }).catch(() => undefined);
        }
        made.push(f.file);
      }
      // Then .env, in an order that never leaves a token beside an address it is not for.
      // A token kept where .env does not name this very store (another store, or none) is never kept for this one.
      // The address and the token from one reading of .env. A token made from another variable can't be read as a
      // literal: it counts as kept, and the address is read on its own.
      const now = await readLocalEnvValues(dir, [SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV]).catch((e: unknown) => {
        if (e instanceof LocalEnvReferenceError) return null;
        throw e;
      });
      const before = now ? now[SHOPIFY_DOMAIN_ENV] : await readLocalEnvValue(dir, SHOPIFY_DOMAIN_ENV);
      const kept = now ? now[SHOPIFY_PRIVATE_TOKEN_ENV] !== null : true;
      const steps = [
        ...(before !== opts.domain && kept ? [{ name: SHOPIFY_PRIVATE_TOKEN_ENV, value: null }] : []),
        { name: SHOPIFY_DOMAIN_ENV, declare: true, value: opts.domain },
        { name: SHOPIFY_PRIVATE_TOKEN_ENV, declare: true, ...(opts.privateToken ? { value: opts.privateToken } : {}) }
      ];
      for (const step of steps) {
        const r = await changeEndpointVariable(dir, step, inline);
        if (!r.ok) {
          outcome = { ok: false, message: `${r.message} Install again to finish.` };
          return;
        }
      }
      outcome = { ok: true, files: made };
    });
    if (!wrote) return { ok: false, message: 'The project can’t be changed here now.' };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST')
      return {
        ok: false,
        message: 'An endpoint file turned up while the endpoints were being installed. Look at API endpoints, then install again.'
      };
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  return outcome ?? { ok: false, message: 'The endpoints could not be installed.' };
}

/**
 * Replace the private token the endpoints sign in with (null: remove it), inside `fence`: refused where the preview
 * would read another value, or a public variable is made from it, as an install is, and where `.env` names a store
 * other than `domain`, the one the token was tested with.
 */
export async function setShopifyPrivateToken(
  dir: string,
  opts: { domain: string; token: string | null },
  fence: Fence
): Promise<{ ok: true; changed: boolean } | { ok: false; message: string }> {
  const { token } = opts;
  let outcome: { ok: true; changed: boolean } | { ok: false; message: string } | null = null;
  try {
    const wrote = await fence(async () => {
      const env = await readEndpointEnvironment(dir);
      if (
        !env.variables.some((v) => v.name === SHOPIFY_PRIVATE_TOKEN_ENV && v.declared) ||
        !(await endpointFiles(dir)).some((f) => f.is === 'installed')
      ) {
        outcome = { ok: false, message: 'Install the Shopify endpoints first: the private token is theirs.' };
        return;
      }
      // As the endpoints read it: an empty address names no store, and case and spaces around it don't count.
      const named = (await readLocalEnvValue(dir, SHOPIFY_DOMAIN_ENV))?.trim().toLowerCase() || null;
      if (named !== null && named !== opts.domain) {
        outcome = {
          ok: false,
          message: `The endpoints name another store in .env, so the token was not changed: install them again here to point them at ${opts.domain} first.`
        };
        return;
      }
      const problem = token === null ? null : await privateTokenProblem(dir);
      if (problem) {
        outcome = { ok: false, message: problem };
        return;
      }
      const r = await changeEndpointVariable(dir, { name: SHOPIFY_PRIVATE_TOKEN_ENV, value: token }, inline);
      // Endpoints that named no store yet (the assistant's install, #3222) name this one once its token is in place:
      // until then a token with no store named answers nothing, so no token is ever beside another store's address.
      let addressed = false;
      if (r.ok && named === null && token !== null) {
        const domain = await changeEndpointVariable(dir, { name: SHOPIFY_DOMAIN_ENV, value: opts.domain }, inline);
        if (!domain.ok) {
          outcome = domain;
          return;
        }
        addressed = domain.changed;
      }
      // Changed when either was: a retry that only names the store still restarts the preview.
      outcome = r.ok ? { ok: true, changed: r.changed || addressed } : r;
    });
    if (!wrote) return { ok: false, message: 'The project can’t be changed here now.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  return outcome ?? { ok: false, message: 'The token could not be saved.' };
}

/**
 * Set the store's address in `.env` for the endpoints, while they are installed: after the site changed stores. The
 * private token kept for the store before is removed first, since it could never sign in at this one: whatever stops
 * between the two writes, the address never names a store its token is not for.
 */
export async function setShopifyEndpointsStore(
  dir: string,
  opts: { domain: string },
  fence: Fence
): Promise<{ ok: true; tokenRemoved: boolean } | { ok: false; message: string }> {
  let outcome: { ok: true; tokenRemoved: boolean } | { ok: false; message: string } | null = null;
  try {
    const wrote = await fence(async () => {
      const env = await readEndpointEnvironment(dir);
      // Only the endpoints' own address: none installed, and the names are not theirs to change.
      if (
        !env.variables.some((v) => v.name === SHOPIFY_DOMAIN_ENV && v.declared) ||
        !(await endpointFiles(dir)).some((f) => f.is === 'installed')
      ) {
        outcome = { ok: true, tokenRemoved: false };
        return;
      }
      const before = await readLocalEnvValue(dir, SHOPIFY_DOMAIN_ENV);
      if (before === opts.domain) {
        outcome = { ok: true, tokenRemoved: false };
        return;
      }
      const hadToken = env.variables.some((v) => v.name === SHOPIFY_PRIVATE_TOKEN_ENV && v.local);
      if (hadToken) {
        const token = await changeEndpointVariable(dir, { name: SHOPIFY_PRIVATE_TOKEN_ENV, value: null }, inline);
        if (!token.ok) {
          outcome = token;
          return;
        }
      }
      const domain = await changeEndpointVariable(dir, { name: SHOPIFY_DOMAIN_ENV, value: opts.domain }, inline);
      outcome = domain.ok ? { ok: true, tokenRemoved: hadToken } : domain;
    });
    if (!wrote) return { ok: false, message: 'The project can’t be changed here now.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  return outcome ?? { ok: false, message: 'The endpoints’ store could not be set.' };
}

/**
 * Take the endpoints away, with the variables they read and their values in `.env`, before the site stops selling from
 * a store: only while every one still holds what was installed. One the developer changed is refused, whole: it reads
 * the variables, and imports what the site makes only while it sells from a store.
 */
export async function removeShopifyEndpoints(dir: string, fence: Fence): Promise<ShopifyEndpointsResult> {
  let outcome: ShopifyEndpointsResult | null = null;
  try {
    const wrote = await fence(async () => {
      const files = await endpointFiles(dir);
      const changed = files.filter((f) => f.is === 'changed').map((f) => f.file);
      if (changed.length) {
        outcome = {
          ok: false,
          message: `${changed.join(', ')} changed since it was installed and imports what the site makes only while it sells from a store. Remove it in API endpoints, or put it back as it was, then disconnect.`
        };
        return;
      }
      const installed = files.filter((f) => f.is === 'installed').map((f) => f.file);
      if (!installed.length) {
        outcome = { ok: true, files: [] };
        return;
      }
      // The variables first: endpoints left behind by a failure are found and removed by the next disconnect or install.
      for (const name of SHOPIFY_ENV_NAMES) {
        const r = await changeEndpointVariable(dir, { name, declare: false, value: null }, inline);
        if (!r.ok) {
          outcome = { ok: false, message: `The Shopify endpoints were left as they are: ${name} could not be removed (${r.message}).` };
          return;
        }
      }
      for (const file of installed) await fs.unlink(safeJoin(dir, file));
      // The folders they leave empty, from the deepest up; rmdir keeps any that holds something else.
      for (const e of SHOPIFY_ENDPOINTS) await fs.rmdir(safeJoin(dir, `src/routes${e.route}`)).catch(() => undefined);
      await fs.rmdir(safeJoin(dir, 'src/routes/api/shopify')).catch(() => undefined);
      outcome = { ok: true, files: installed };
    });
    if (!wrote) return { ok: false, message: 'The project can’t be changed here now.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  return outcome ?? { ok: false, message: 'The endpoints could not be removed.' };
}
