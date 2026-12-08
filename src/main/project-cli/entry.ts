/** The entry of the bundled `siteorigin.mjs` (scripts/sync-cli.ts, buildProjectCli): the shipped themes are built in. */
import type { ThemePack } from '@catalogue/index';
import { main } from './main';

declare const __CLI_PACKS__: ThemePack[];
/** The app's version, which `siteorigin mcp` gives its clients. */
declare const __CLI_VERSION__: string;

void main(process.argv.slice(2), __CLI_PACKS__, __CLI_VERSION__);
