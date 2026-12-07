/** The entry of the bundled `siteorigin.mjs` (scripts/sync-cli.ts, buildProjectCli): the shipped themes are built in. */
import type { ThemePack } from '@catalogue/index';
import { main } from './main';

declare const __CLI_PACKS__: ThemePack[];

void main(process.argv.slice(2), __CLI_PACKS__);
