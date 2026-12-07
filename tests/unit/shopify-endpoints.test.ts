/**
 * The Shopify endpoints Site settings > Shopify installs in a site with a server (#3218), on disk: three short
 * `+server.ts` files of the site's own, which the Endpoints editor reads as clean, and the two variables they read,
 * declared through the project's own environment, with the store's address and private token in `.env` (mode 0600)
 * and nowhere else. An install that could not finish is refused before anything is written, and one that stopped
 * partway is finished by installing again; the two names are never taken from code of the developer's own; the store's
 * address follows a switch of store, and a private token for the other store goes first; a token is only ever saved
 * beside the store it was tested with; disconnecting takes away only what was installed and is unchanged.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsPromises,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENV_NAMES_FILE, LOCAL_ENV_FILE } from '@shared/endpoint-env';
import {
  SHOPIFY_DOMAIN_ENV,
  SHOPIFY_ENDPOINTS,
  SHOPIFY_ENV_NAMES,
  SHOPIFY_PRIVATE_TOKEN_ENV,
  shopifyEndpointFile,
  shopifyEndpointText
} from '@shared/shopify-setup';
import {
  installShopifyEndpoints,
  removeShopifyEndpoints,
  setShopifyEndpointsStore,
  setShopifyPrivateToken,
  shopifyEndpointsState
} from '../../src/main/project/shopify-endpoints';
import { changeEndpointVariable, readLocalEnvValue, readLocalEnvValues } from '../../src/main/project/endpoint-env';
import { endpointDiagnostics } from '../../src/main/project/agent-endpoints';

const PRIVATE_TOKEN = 'shpss_SENTINEL_PRIVATE_TOKEN_install';
const DOMAIN = 'harbour-lane.myshopify.com';
const FILES = SHOPIFY_ENDPOINTS.map((e) => shopifyEndpointFile(e.route));

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-shopify-endpoints-')));
  dirs.push(d);
  return d;
};
const open = async (w: () => Promise<void>) => (await w(), true);
const shut = async () => false;
const declared = (dir: string) =>
  existsSync(join(dir, ENV_NAMES_FILE)) ? (JSON.parse(readFileSync(join(dir, ENV_NAMES_FILE), 'utf8')) as string[]) : [];

describe('the endpoints’ text', () => {
  it('is a thin route of the site’s own, reading only the variables installed with it, which the Endpoints editor marks nothing in', () => {
    for (const e of SHOPIFY_ENDPOINTS) {
      const text = shopifyEndpointText(e);
      expect(text).toContain(`export const ${e.method} = shopifyProxy(`);
      expect(text).toContain(`).${e.handler};`);
      // SvelteKit 3's own alias, which the starter's package.json maps (the old $lib is gone).
      expect(text).toContain("from '#lib/siteorigin/shopify/proxy.server'");
      expect(text).toContain("from '#lib/siteorigin/shopify-store'");
      expect(text).not.toContain('$lib');
      expect(text).toContain('export const prerender = false;');
      expect(endpointDiagnostics('ts', text, [...SHOPIFY_ENV_NAMES])).toEqual([]);
      // Without the variables declared, the editor says what it reads that is not.
      expect(endpointDiagnostics('ts', text, []).length).toBeGreaterThan(0);
    }
    expect(FILES).toEqual([
      'src/routes/api/shopify/products/+server.ts',
      'src/routes/api/shopify/product/+server.ts',
      'src/routes/api/shopify/cart/+server.ts'
    ]);
  });
});

describe('installing the endpoints', () => {
  it('writes the three files and declares the store’s address and private token, kept in .env alone', async () => {
    const dir = temp();
    const r = await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open);
    expect(r).toEqual({ ok: true, files: FILES });
    for (const [i, e] of SHOPIFY_ENDPOINTS.entries()) expect(readFileSync(join(dir, FILES[i]), 'utf8')).toBe(shopifyEndpointText(e));
    expect(declared(dir)).toEqual(expect.arrayContaining([SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV]));
    expect(await readLocalEnvValue(dir, SHOPIFY_DOMAIN_ENV)).toBe(DOMAIN);
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBe(PRIVATE_TOKEN);
    if (process.platform !== 'win32') expect(statSync(join(dir, LOCAL_ENV_FILE)).mode & 0o777).toBe(0o600);
    // The token is in .env and nowhere else in the project.
    const holding: string[] = [];
    const walk = (at: string) => {
      for (const f of readdirSync(join(dir, at), { withFileTypes: true })) {
        const rel = at ? `${at}/${f.name}` : f.name;
        if (f.isDirectory()) walk(rel);
        else if (readFileSync(join(dir, rel), 'utf8').includes(PRIVATE_TOKEN)) holding.push(rel);
      }
    };
    walk('');
    expect(holding).toEqual([LOCAL_ENV_FILE]);
    expect(JSON.stringify(r)).not.toContain(PRIVATE_TOKEN);
    expect(await shopifyEndpointsState(dir)).toEqual({
      installed: FILES,
      changed: [],
      missing: [],
      local: { [SHOPIFY_DOMAIN_ENV]: true, [SHOPIFY_PRIVATE_TOKEN_ENV]: true },
      domain: DOMAIN,
      declared: true
    });
  });

  it('declares the private token with no value when none is given', async () => {
    const dir = temp();
    expect((await installShopifyEndpoints(dir, { domain: DOMAIN }, open)).ok).toBe(true);
    expect(declared(dir)).toEqual(expect.arrayContaining([SHOPIFY_PRIVATE_TOKEN_ENV]));
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBeNull();
    expect((await shopifyEndpointsState(dir)).local).toEqual({ [SHOPIFY_DOMAIN_ENV]: true, [SHOPIFY_PRIVATE_TOKEN_ENV]: false });
  });

  it('finishes an install that stopped partway, keeping the token kept for the same store, and taking one for another', async () => {
    const dir = temp();
    await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open);
    rmSync(join(dir, FILES[1]));
    rmSync(join(dir, FILES[2]));
    const first = readFileSync(join(dir, FILES[0]), 'utf8');
    expect(await installShopifyEndpoints(dir, { domain: DOMAIN }, open)).toEqual({ ok: true, files: [FILES[1], FILES[2]] });
    expect(readFileSync(join(dir, FILES[0]), 'utf8')).toBe(first);
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBe(PRIVATE_TOKEN);
    // Installed again for another store: the token kept for the store before goes, before the address changes.
    expect(await installShopifyEndpoints(dir, { domain: 'riverside.myshopify.com' }, open)).toEqual({ ok: true, files: [] });
    expect(await readLocalEnvValue(dir, SHOPIFY_DOMAIN_ENV)).toBe('riverside.myshopify.com');
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBeNull();
  });

  it('never takes the two names from code of the developer’s own, nor overwrites their values', async () => {
    const dir = temp();
    await changeEndpointVariable(dir, { name: SHOPIFY_DOMAIN_ENV, declare: true, value: 'mine.myshopify.com' }, open);
    await changeEndpointVariable(dir, { name: SHOPIFY_PRIVATE_TOKEN_ENV, declare: true, value: 'shpss_theirs' }, open);
    const env = readFileSync(join(dir, LOCAL_ENV_FILE), 'utf8');
    expect(await installShopifyEndpoints(dir, { domain: DOMAIN }, open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('already used by this project’s own code')
    });
    expect(readFileSync(join(dir, LOCAL_ENV_FILE), 'utf8')).toBe(env);
    expect(existsSync(join(dir, FILES[0]))).toBe(false);
  });

  it('keeps a file that turns up after the routes were looked at, and says so', async () => {
    const dir = temp();
    const mine = 'export const POST = () => new Response("mine");\n';
    const cart = join(dir, FILES[2]);
    // The file lands as the cart endpoint's folder is made: after the routes were looked at, before it is written.
    const mkdir = fsPromises.mkdir.bind(fsPromises);
    const spy = vi.spyOn(fsPromises, 'mkdir').mockImplementation(async (at, opts) => {
      const r = await mkdir(at, opts);
      if (String(at).endsWith('cart') && !existsSync(cart)) writeFileSync(cart, mine);
      return r;
    });
    try {
      expect(await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open)).toMatchObject({
        ok: false,
        message: expect.stringContaining('turned up')
      });
    } finally {
      spy.mockRestore();
    }
    expect(readFileSync(cart, 'utf8')).toBe(mine);
    // The files come first: nothing of .env changed, and the two made before it are the endpoints' own to finish.
    expect(existsSync(join(dir, LOCAL_ENV_FILE))).toBe(false);
    expect(declared(dir)).toEqual([]);
    expect((await shopifyEndpointsState(dir)).installed).toEqual(FILES.slice(0, 2));
    rmSync(cart);
    expect(await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open)).toEqual({
      ok: true,
      files: [FILES[2]]
    });
    expect(await readLocalEnvValues(dir, [SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV])).toEqual({
      [SHOPIFY_DOMAIN_ENV]: DOMAIN,
      [SHOPIFY_PRIVATE_TOKEN_ENV]: PRIVATE_TOKEN
    });
  });

  it('never leaves a token beside an address it is not for, whichever write of .env fails', async () => {
    const dir = temp();
    await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open);
    const NEW_TOKEN = 'shpss_SENTINEL_TOKEN_for_riverside';
    // Each write of .env in turn fails, on an install for another store with its own token, leaving exactly this.
    const left = [`${DOMAIN} ${PRIVATE_TOKEN}`, `${DOMAIN} null`, 'riverside.myshopify.com null'];
    for (let failing = 1; failing <= 3; failing++) {
      const rename = fsPromises.rename.bind(fsPromises);
      let writes = 0;
      const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
        if (basename(String(to)) === LOCAL_ENV_FILE && ++writes === failing)
          throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        return rename(from, to);
      });
      try {
        expect(await installShopifyEndpoints(dir, { domain: 'riverside.myshopify.com', privateToken: NEW_TOKEN }, open)).toMatchObject({
          ok: false,
          message: expect.stringContaining('Install again to finish')
        });
      } finally {
        spy.mockRestore();
      }
      expect(writes, 'the failure was injected').toBe(failing);
      const env = await readLocalEnvValues(dir, [SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV]);
      expect(`${env[SHOPIFY_DOMAIN_ENV]} ${env[SHOPIFY_PRIVATE_TOKEN_ENV]}`, `write ${failing} failed`).toBe(left[failing - 1]);
      // Installing again finishes it.
      expect(await installShopifyEndpoints(dir, { domain: 'riverside.myshopify.com', privateToken: NEW_TOKEN }, open)).toMatchObject({
        ok: true
      });
      expect(await readLocalEnvValues(dir, [SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV])).toEqual({
        [SHOPIFY_DOMAIN_ENV]: 'riverside.myshopify.com',
        [SHOPIFY_PRIVATE_TOKEN_ENV]: NEW_TOKEN
      });
      // Back to the first store for the next round.
      await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open);
    }
    // A token made from another variable is kept for its store all the same: it goes when the endpoints change store.
    writeFileSync(
      join(dir, LOCAL_ENV_FILE),
      readFileSync(join(dir, LOCAL_ENV_FILE), 'utf8').replace(
        `${SHOPIFY_PRIVATE_TOKEN_ENV}=${PRIVATE_TOKEN}`,
        `${SHOPIFY_PRIVATE_TOKEN_ENV}=\${OTHER_SECRET}`
      )
    );
    expect(readFileSync(join(dir, LOCAL_ENV_FILE), 'utf8')).toContain('=${OTHER_SECRET}');
    expect(await installShopifyEndpoints(dir, { domain: 'riverside.myshopify.com' }, open)).toMatchObject({ ok: true });
    expect(readFileSync(join(dir, LOCAL_ENV_FILE), 'utf8')).not.toContain('OTHER_SECRET');
    await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open);
    // No address left at all (removed by hand): the token kept is for no store this one can be sure of, so it goes too.
    await changeEndpointVariable(dir, { name: SHOPIFY_DOMAIN_ENV, value: null }, open);
    expect(await installShopifyEndpoints(dir, { domain: 'riverside.myshopify.com' }, open)).toMatchObject({ ok: true });
    expect(await readLocalEnvValues(dir, [SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV])).toEqual({
      [SHOPIFY_DOMAIN_ENV]: 'riverside.myshopify.com',
      [SHOPIFY_PRIVATE_TOKEN_ENV]: null
    });
  });

  it('takes away a file it could not finish writing, so installing again makes it', async () => {
    const dir = temp();
    const real = fsPromises.open.bind(fsPromises);
    const spy = vi.spyOn(fsPromises, 'open').mockImplementation(async (...args: Parameters<typeof fsPromises.open>) => {
      const handle = await real(...args);
      if (String(args[0]).split('\\').join('/').endsWith(FILES[1])) {
        const write = handle.writeFile.bind(handle);
        handle.writeFile = (async (data: string) => {
          await write(data.slice(0, 20));
          throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        }) as typeof handle.writeFile;
      }
      return handle;
    });
    try {
      expect(await installShopifyEndpoints(dir, { domain: DOMAIN }, open)).toMatchObject({ ok: false, message: 'disk full' });
    } finally {
      spy.mockRestore();
    }
    expect(existsSync(join(dir, FILES[1]))).toBe(false);
    expect(await shopifyEndpointsState(dir)).toMatchObject({
      installed: [FILES[0]],
      changed: [],
      missing: FILES.slice(1),
      declared: false
    });
    expect(await installShopifyEndpoints(dir, { domain: DOMAIN }, open)).toEqual({ ok: true, files: FILES.slice(1) });
    expect(await shopifyEndpointsState(dir)).toMatchObject({ installed: FILES, declared: true });
    // A variable they read undeclared: the state says so, and installing again declares it.
    for (const name of SHOPIFY_ENV_NAMES) {
      await changeEndpointVariable(dir, { name, declare: false }, open);
      expect((await shopifyEndpointsState(dir)).declared, name).toBe(false);
      expect(await installShopifyEndpoints(dir, { domain: DOMAIN }, open)).toEqual({ ok: true, files: [] });
      expect((await shopifyEndpointsState(dir)).declared, name).toBe(true);
    }
  });

  it('is refused whole, writing nothing, where a route already has an endpoint, or the project can’t be changed', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'src/routes/api/shopify/cart'), { recursive: true });
    writeFileSync(join(dir, 'src/routes/api/shopify/cart/+server.js'), 'export const POST = () => new Response("mine");\n');
    const r = await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('/api/shopify/cart') });
    expect(existsSync(join(dir, FILES[0]))).toBe(false);
    expect(declared(dir)).toEqual([]);
    expect(existsSync(join(dir, LOCAL_ENV_FILE))).toBe(false);
    expect(await installShopifyEndpoints(temp(), { domain: DOMAIN }, shut)).toEqual({
      ok: false,
      message: 'The project can’t be changed here now.'
    });
  });

  it('is refused where the developer declares the project’s variables themselves', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src/env.ts'), 'export const variables = {};\n');
    expect(await installShopifyEndpoints(dir, { domain: DOMAIN }, open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('declares its variables itself')
    });
    expect(existsSync(join(dir, FILES[0]))).toBe(false);
  });

  it('is refused where a public variable is made from the private token', async () => {
    const dir = temp();
    await changeEndpointVariable(dir, { name: 'PUBLIC_LEAK', declare: true, value: `\${${SHOPIFY_PRIVATE_TOKEN_ENV}}` }, open);
    expect(await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('PUBLIC_LEAK')
    });
    expect(existsSync(join(dir, FILES[0]))).toBe(false);
  });
});

describe('after the endpoints are installed', () => {
  it('follows a switch of store with the address, and takes away a private token kept for the other store', async () => {
    const dir = temp();
    await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open);
    expect(await setShopifyEndpointsStore(dir, { domain: 'riverside.myshopify.com' }, open)).toEqual({ ok: true, tokenRemoved: true });
    expect(await readLocalEnvValue(dir, SHOPIFY_DOMAIN_ENV)).toBe('riverside.myshopify.com');
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBeNull();
    expect(declared(dir)).toEqual(expect.arrayContaining([SHOPIFY_PRIVATE_TOKEN_ENV]));
    // A site without the endpoints has no address to set.
    const none = temp();
    expect(await setShopifyEndpointsStore(none, { domain: DOMAIN }, open)).toEqual({ ok: true, tokenRemoved: false });
    expect(existsSync(join(none, LOCAL_ENV_FILE))).toBe(false);
  });

  it('saves a private token only beside the store it was tested with, and never where a public variable is made from it', async () => {
    const dir = temp();
    await installShopifyEndpoints(dir, { domain: DOMAIN }, open);
    expect(await setShopifyPrivateToken(dir, { domain: 'riverside.myshopify.com', token: PRIVATE_TOKEN }, open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('another store')
    });
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBeNull();
    // A public variable made from it since the install: refused, and .env left as it was.
    await changeEndpointVariable(dir, { name: 'PUBLIC_LEAK', declare: true, value: `\${${SHOPIFY_PRIVATE_TOKEN_ENV}}` }, open);
    const env = readFileSync(join(dir, LOCAL_ENV_FILE), 'utf8');
    expect(await setShopifyPrivateToken(dir, { domain: DOMAIN, token: PRIVATE_TOKEN }, open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('PUBLIC_LEAK')
    });
    expect(readFileSync(join(dir, LOCAL_ENV_FILE), 'utf8')).toBe(env);
    await changeEndpointVariable(dir, { name: 'PUBLIC_LEAK', declare: false, value: null }, open);
    expect(await setShopifyPrivateToken(dir, { domain: DOMAIN, token: PRIVATE_TOKEN }, open)).toEqual({ ok: true, changed: true });
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBe(PRIVATE_TOKEN);
    expect(await setShopifyPrivateToken(dir, { domain: DOMAIN, token: null }, open)).toEqual({ ok: true, changed: true });
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBeNull();
    expect(await setShopifyPrivateToken(dir, { domain: DOMAIN, token: PRIVATE_TOKEN }, shut)).toEqual({
      ok: false,
      message: 'The project can’t be changed here now.'
    });
    // Nor where a local file the preview reads in place of .env sets it.
    writeFileSync(join(dir, '.env.local'), `${SHOPIFY_PRIVATE_TOKEN_ENV}=shpss_local\n`);
    expect(await setShopifyPrivateToken(dir, { domain: DOMAIN, token: PRIVATE_TOKEN }, open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('.env.local')
    });
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBeNull();
    rmSync(join(dir, '.env.local'));
    // Removing one goes by the same store: not the token of a store .env names in place of this one.
    await setShopifyPrivateToken(dir, { domain: DOMAIN, token: PRIVATE_TOKEN }, open);
    expect(await setShopifyPrivateToken(dir, { domain: 'riverside.myshopify.com', token: null }, open)).toMatchObject({ ok: false });
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBe(PRIVATE_TOKEN);
  });

  it('names the store beside a private token given to endpoints that named none yet, as the assistant installs them (#3222)', async () => {
    const dir = temp();
    await installShopifyEndpoints(dir, { domain: DOMAIN }, open);
    // The assistant's install declares the names and sets no value.
    await changeEndpointVariable(dir, { name: SHOPIFY_DOMAIN_ENV, value: null }, open);
    expect(await readLocalEnvValue(dir, SHOPIFY_DOMAIN_ENV)).toBeNull();
    expect(await setShopifyPrivateToken(dir, { domain: DOMAIN, token: PRIVATE_TOKEN }, open)).toEqual({ ok: true, changed: true });
    expect(await readLocalEnvValues(dir, [SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV])).toEqual({
      [SHOPIFY_DOMAIN_ENV]: DOMAIN,
      [SHOPIFY_PRIVATE_TOKEN_ENV]: PRIVATE_TOKEN
    });
    // Taking a token away names no store that was not named before it.
    const other = temp();
    await installShopifyEndpoints(other, { domain: DOMAIN }, open);
    await changeEndpointVariable(other, { name: SHOPIFY_DOMAIN_ENV, value: '' }, open);
    expect(await setShopifyPrivateToken(other, { domain: DOMAIN, token: null }, open)).toMatchObject({ ok: true });
    expect(await readLocalEnvValue(other, SHOPIFY_DOMAIN_ENV)).toBe('');
    // An address in other case or with spaces around it names the same store, as the endpoints read it.
    const spaced = temp();
    await installShopifyEndpoints(spaced, { domain: DOMAIN }, open);
    await changeEndpointVariable(spaced, { name: SHOPIFY_DOMAIN_ENV, value: ` ${DOMAIN.toUpperCase()} ` }, open);
    const written = await readLocalEnvValue(spaced, SHOPIFY_DOMAIN_ENV);
    expect(written?.trim().toLowerCase()).toBe(DOMAIN);
    expect(await setShopifyPrivateToken(spaced, { domain: DOMAIN, token: PRIVATE_TOKEN }, open)).toEqual({ ok: true, changed: true });
    expect(await readLocalEnvValues(spaced, [SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV])).toEqual({
      [SHOPIFY_DOMAIN_ENV]: written,
      [SHOPIFY_PRIVATE_TOKEN_ENV]: PRIVATE_TOKEN
    });
    // The same token again where its store was not named yet names it, and says it changed, so the preview restarts.
    const retried = temp();
    await installShopifyEndpoints(retried, { domain: DOMAIN }, open);
    await changeEndpointVariable(retried, { name: SHOPIFY_DOMAIN_ENV, value: null }, open);
    await changeEndpointVariable(retried, { name: SHOPIFY_PRIVATE_TOKEN_ENV, value: PRIVATE_TOKEN }, open);
    expect(await setShopifyPrivateToken(retried, { domain: DOMAIN, token: PRIVATE_TOKEN }, open)).toEqual({ ok: true, changed: true });
    expect(await readLocalEnvValue(retried, SHOPIFY_DOMAIN_ENV)).toBe(DOMAIN);
  });

  it('counts an empty private token as none, as the endpoints read it (#3222)', async () => {
    const dir = temp();
    await installShopifyEndpoints(dir, { domain: DOMAIN }, open);
    await changeEndpointVariable(dir, { name: SHOPIFY_PRIVATE_TOKEN_ENV, value: '' }, open);
    expect((await shopifyEndpointsState(dir)).local[SHOPIFY_PRIVATE_TOKEN_ENV]).toBe(false);
    await changeEndpointVariable(dir, { name: SHOPIFY_PRIVATE_TOKEN_ENV, value: '   ' }, open);
    expect((await shopifyEndpointsState(dir)).local[SHOPIFY_PRIVATE_TOKEN_ENV]).toBe(false);
    await changeEndpointVariable(dir, { name: SHOPIFY_PRIVATE_TOKEN_ENV, value: PRIVATE_TOKEN }, open);
    expect((await shopifyEndpointsState(dir)).local[SHOPIFY_PRIVATE_TOKEN_ENV]).toBe(true);
    // One made from another variable is one, as the endpoints read it.
    writeFileSync(
      join(dir, '.env'),
      `SHOPIFY_STORE_DOMAIN=${DOMAIN}\nKEPT_TOKEN=${PRIVATE_TOKEN}\nSHOPIFY_STOREFRONT_PRIVATE_TOKEN=\${KEPT_TOKEN}\n`
    );
    expect((await shopifyEndpointsState(dir)).local[SHOPIFY_PRIVATE_TOKEN_ENV]).toBe(true);
  });

  it('changes nothing of names the endpoints did not install, on a switch of store', async () => {
    const dir = temp();
    await changeEndpointVariable(dir, { name: SHOPIFY_DOMAIN_ENV, declare: true, value: 'mine.myshopify.com' }, open);
    await changeEndpointVariable(dir, { name: SHOPIFY_PRIVATE_TOKEN_ENV, declare: true, value: 'shpss_mine' }, open);
    expect(await setShopifyEndpointsStore(dir, { domain: DOMAIN }, open)).toEqual({ ok: true, tokenRemoved: false });
    expect(await readLocalEnvValues(dir, [SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV])).toEqual({
      [SHOPIFY_DOMAIN_ENV]: 'mine.myshopify.com',
      [SHOPIFY_PRIVATE_TOKEN_ENV]: 'shpss_mine'
    });
    expect(await setShopifyPrivateToken(dir, { domain: 'mine.myshopify.com', token: null }, open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Install the Shopify endpoints first')
    });
  });

  it('writes nothing when the fence’s check finds the store changed meanwhile', async () => {
    const dir = temp();
    const changed = async () => {
      throw new Error('The site’s Shopify store changed meanwhile, so nothing was written. Try again.');
    };
    expect(await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, changed)).toEqual({
      ok: false,
      message: expect.stringContaining('changed meanwhile')
    });
    expect(existsSync(join(dir, LOCAL_ENV_FILE))).toBe(false);
    expect(existsSync(join(dir, FILES[0]))).toBe(false);
  });

  it('takes them away on disconnecting, with their variables and values, and the folders they leave empty', async () => {
    const dir = temp();
    await changeEndpointVariable(dir, { name: 'MAIL_KEY', declare: true, value: 'keep' }, open);
    await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open);
    expect(await removeShopifyEndpoints(dir, open)).toEqual({ ok: true, files: FILES });
    for (const f of FILES) expect(existsSync(join(dir, f))).toBe(false);
    expect(existsSync(join(dir, 'src/routes/api/shopify'))).toBe(false);
    expect(declared(dir)).toEqual(['MAIL_KEY']);
    expect(readFileSync(join(dir, LOCAL_ENV_FILE), 'utf8')).not.toContain(PRIVATE_TOKEN);
    expect(await readLocalEnvValue(dir, 'MAIL_KEY')).toBe('keep');
    // Nothing installed: nothing to do.
    expect(await removeShopifyEndpoints(dir, open)).toEqual({ ok: true, files: [] });
  });

  it('is refused whole, leaving them all, once the developer changed one', async () => {
    const dir = temp();
    await installShopifyEndpoints(dir, { domain: DOMAIN, privateToken: PRIVATE_TOKEN }, open);
    const edited = `${readFileSync(join(dir, FILES[2]), 'utf8')}// mine\n`;
    writeFileSync(join(dir, FILES[2]), edited);
    const before = FILES.map((f) => readFileSync(join(dir, f), 'utf8'));
    expect(await shopifyEndpointsState(dir)).toMatchObject({ installed: FILES.slice(0, 2), changed: [FILES[2]] });
    const r = await removeShopifyEndpoints(dir, open);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('changed since it was installed') });
    expect(FILES.map((f) => readFileSync(join(dir, f), 'utf8'))).toEqual(before);
    expect(readFileSync(join(dir, FILES[2]), 'utf8')).toBe(edited);
    expect(await readLocalEnvValue(dir, SHOPIFY_DOMAIN_ENV)).toBe(DOMAIN);
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBe(PRIVATE_TOKEN);
    // Installing over it is refused too, and leaves it as it is.
    expect(await installShopifyEndpoints(dir, { domain: DOMAIN }, open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('is not the endpoint Site settings installs')
    });
    expect(readFileSync(join(dir, FILES[2]), 'utf8')).toBe(edited);
  });
});
