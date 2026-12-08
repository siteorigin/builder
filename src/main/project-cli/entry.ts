/**
 * The entry of the bundled `siteorigin.mjs` (scripts/sync-cli.ts, buildProjectCli), which carries no theme of its own
 * (#5059). In a packaged app it sits unpacked from the app's archive, `<resources>/app.asar.unpacked/out/main/`, and reads
 * the releases the app ships from `<resources>/resources/packs`; anywhere else, only the installed themes.
 */
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trustPackKeyForTests } from '../packs/signing';
import { main } from './main';

/** The app's version, which `siteorigin mcp` gives its clients. */
declare const __CLI_VERSION__: string;
/** Keys a test's build of the script trusts as well as the app's (buildProjectCli): none in the app's own build. */
declare const __CLI_TEST_KEYS__: Record<string, string>;

for (const [keyId, pem] of Object.entries(__CLI_TEST_KEYS__)) trustPackKeyForTests(keyId, pem);
const unpacked = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
void main(process.argv.slice(2), {
  resources: basename(unpacked) === 'app.asar.unpacked' ? dirname(unpacked) : undefined,
  version: __CLI_VERSION__
});
