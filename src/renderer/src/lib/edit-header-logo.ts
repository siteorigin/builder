import { headerLogo } from '@engine/tree';
import { pageLanguage } from '@shared/languages';
import type { InstanceNode, ProjectState } from '@shared/types';
import { pageShowing } from '@shared/page-shell';
import { getState, toast } from '../store';
import { openEditorDestination } from './open-destination';

/**
 * The header logo Site details links to (#3777): the shared header's placement with a `logo` picture, in the header the
 * page on screen shows (its language's own, src/shared/shell-languages.ts), else the one pages in the site's language
 * show. Only one a page shows: a header no page shows (or only a collection's layouts) has no canvas to edit it on here.
 */
export function shownHeaderLogo(state: ProjectState, pageId: string | null | undefined) {
  const on = pageId && Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  const shown = (node: InstanceNode | null) => (node && pageShowing(state, 'header', pageId, node.id) ? node : null);
  return (on ? shown(headerLogo(state, pageLanguage(state.site, on))) : null) ?? shown(headerLogo(state));
}

/**
 * Edit header logo: select the shared header where a page shows it, with its Inspector open at the Logo picture. It is
 * the logo visitors see at the top of every page, apart from Site details' Publisher logo, which only search results show.
 */
export function editHeaderLogo() {
  const { snapshot, pageId } = getState();
  const st = snapshot?.state;
  if (!st) return;
  const node = shownHeaderLogo(st, pageId);
  if (!node) return toast('The shared header has no logo to set.', 'info');
  openEditorDestination({ kind: 'prop', owner: { kind: 'shell', id: 'header' }, nodeId: node.id, prop: 'logo' });
}
