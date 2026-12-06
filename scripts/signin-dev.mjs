#!/usr/bin/env node
// `npm run signin:dev`: the sign-in Worker (signin/) on http://127.0.0.1:8788. Wrangler's local request traces and its
// debug log files are turned off: they would keep callback addresses, which hold codes and states (signin/README.md).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const wrangler = join(dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'bin', 'wrangler.js');
const args = [
  'dev',
  '--config',
  'signin/wrangler.toml',
  '--local',
  '--ip',
  '127.0.0.1',
  '--port',
  '8788',
  '--persist-to',
  '.tmp/signin-dev',
  ...process.argv.slice(2)
];
const child = spawn(process.execPath, [wrangler, ...args], {
  stdio: 'inherit',
  env: { ...process.env, X_LOCAL_OBSERVABILITY: 'false', WRANGLER_WRITE_LOGS: 'false' }
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
