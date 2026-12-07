/**
 * The project CLI (#4576) run from this checkout, with the theme releases it has: `npm run cli -- doctor --project <folder>`.
 * The app's build bundles the same CLI as `siteorigin.mjs` (scripts/sync-cli.ts, buildProjectCli).
 */
import { main } from '../src/main/project-cli/main';
import { syncPacks } from './sync-cli';

void main(process.argv.slice(2), syncPacks());
