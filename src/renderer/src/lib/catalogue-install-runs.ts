/**
 * The installs from the theme catalogue this window asks for (catalogue-installs.ts), one set for every place that
 * offers them: App settings › Themes (#4989) and the Themes view (#5145). Closing either leaves an install running, and
 * the other shows how far it has got, or why it failed.
 */
import { api, toast } from '../store';
import { createCatalogueInstalls, type CatalogueInstalls } from './catalogue-installs';
import type { AvailableTheme } from './settings-themes';

let installs: CatalogueInstalls | null = null;
export const catalogueInstalls = () => (installs ??= createCatalogueInstalls(api));

/**
 * Install `theme`'s newest release from the catalogue, in place of the older one installed when `update`, saying what
 * came of it once it is in place.
 */
export async function installFromCatalogue({ entry, release, update = false }: AvailableTheme & { update?: boolean }) {
  const r = await catalogueInstalls().install({
    theme: entry.id,
    name: entry.name,
    version: release.version,
    digest: release.digest,
    ...(update ? { update: true } : {})
  });
  if (r?.ok)
    toast(
      r.already
        ? `${r.name} ${r.version} was installed meanwhile, so nothing was downloaded.`
        : `${r.name} ${r.version} is ${update ? 'updated' : 'installed'}. Start a project with it from New project, or use its patterns and layouts in this one.`,
      'info'
    );
}
