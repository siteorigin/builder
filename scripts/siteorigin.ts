/**
 * The project CLI (#4576) run from this checkout: `npm run cli -- doctor --project <folder>`. Like the app run from a
 * checkout by hand, it reads the themes installed in the app (src/main/project-cli/themes.ts), never the releases
 * committed here, so it checks a project against the release the app made it with; `--themes-dir resources/packs` reads
 * the committed ones in their place.
 * The app's build bundles the same CLI as `siteorigin.mjs` (scripts/sync-cli.ts, buildProjectCli). As an MCP server,
 * run it with `npm run --silent cli -- mcp`, so npm's own lines stay off standard output.
 */
import { readFileSync } from 'node:fs';
import { main } from '../src/main/project-cli/main';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

void main(process.argv.slice(2), { version });
