/**
 * `npm run dev:fresh`: `npm run dev` as someone sees the app the first time they open it.
 *
 * The app gets an empty profile (settings, recent projects, saved keys, installed themes, caches) and an empty home
 * folder for new projects, both in a temporary folder that is deleted when it quits. Your own profile and ~/SiteOrigin
 * are never read or changed. The provider keys a development build takes from the environment are left out too, so the
 * assistant starts with none.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The keys a development build reads when none is saved (ENV_KEYS in src/main/settings.ts). */
const PROVIDER_KEYS = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'];

/** The folders a first run starts with, inside `root`. */
export function freshFolders(root) {
  const home = join(root, 'home');
  return { profile: join(root, 'profile'), home, documents: join(home, 'Documents') };
}

/** `env` for a first run kept in `root`: its own folders, and no provider keys. */
export function freshEnv(env, root) {
  const { profile, home, documents } = freshFolders(root);
  const fresh = { ...env, SITEORIGIN_USER_DATA: profile, SITEORIGIN_HOME: home, SITEORIGIN_DOCUMENTS: documents };
  for (const name of PROVIDER_KEYS) delete fresh[name];
  return fresh;
}

function main() {
  const npm = process.env.npm_execpath;
  if (!npm) {
    console.error('Start this with `npm run dev:fresh`.');
    process.exit(1);
  }
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'siteorigin-fresh-'));
  for (const dir of Object.values(freshFolders(root))) mkdirSync(dir, { recursive: true });
  console.log(`Starting as a first run in ${root}\nEverything in it, projects included, is deleted when the app quits.\n`);

  const child = spawn(process.execPath, [npm, 'run', 'dev', '--', ...process.argv.slice(2)], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: freshEnv(process.env, root),
    stdio: 'inherit'
  });
  // Ctrl+C reaches the app from the terminal as well: this stays until it has quit, then clears up.
  process.on('SIGINT', () => {});
  for (const signal of ['SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
  const finish = (status) => {
    try {
      // The app's last processes can still be writing as they close.
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (e) {
      console.error(`Could not delete ${root}: ${e.message}`);
    }
    process.exit(status);
  };
  child.on('error', (e) => {
    console.error(e.message);
    finish(1);
  });
  child.on('exit', (code, signal) => finish(signal ? 128 + (constants.signals[signal] ?? 0) : (code ?? 0)));
}

// A symlinked path (macOS /var vs /private/var) must still count as running this file.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
