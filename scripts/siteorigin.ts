/**
 * The project CLI (#4576) run from this checkout: `npm run cli -- doctor --project <folder>`. It reads the theme releases
 * committed here, as the app run from a checkout does, and the themes installed in the app (src/main/project-cli/themes.ts).
 * The app's build bundles the same CLI as `siteorigin.mjs` (scripts/sync-cli.ts, buildProjectCli). As an MCP server,
 * run it with `npm run --silent cli -- mcp`, so npm's own lines stay off standard output.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { main } from '../src/main/project-cli/main';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

void main(process.argv.slice(2), { resources: fileURLToPath(new URL('..', import.meta.url)), version });
