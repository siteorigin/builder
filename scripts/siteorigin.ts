/**
 * The project CLI (#4576) run from this checkout, with the theme releases it has: `npm run cli -- doctor --project <folder>`.
 * The app's build bundles the same CLI as `siteorigin.mjs` (scripts/sync-cli.ts, buildProjectCli). As an MCP server,
 * run it with `npm run --silent cli -- mcp`, so npm's own lines stay off standard output.
 */
import { readFileSync } from 'node:fs';
import { main } from '../src/main/project-cli/main';
import { syncPacks } from './sync-cli';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

void main(process.argv.slice(2), syncPacks(), version);
