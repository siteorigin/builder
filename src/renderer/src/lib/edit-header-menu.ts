import { headerMenu, shellMenus } from '@engine/tree';
import { pageLanguage } from '@shared/languages';
import { openSection } from '../components/ui';
import { getState, setState, toast } from '../store';
import { editingIndexLanguage, goToShellPart } from './actions';

/**
 * Edit header menu: select the shared header and land on its navigation list, ready to edit. `chosen` names a menu
 * (the one a new page's link was to join); else it is the menu of the header the page on screen shows, in its language
 * (shared/shell-languages.ts).
 */
export function editHeaderMenu(chosen?: ReturnType<typeof headerMenu>) {
  const s = getState();
  const { snapshot, pageId } = s;
  const st = snapshot?.state;
  if (!st) return;
  const on = pageId && Object.hasOwn(st.pages, pageId) ? st.pages[pageId] : undefined;
  // A toast keeps its menu for a while: one removed since gives way to the usual choice.
  const kept = chosen && shellMenus(st, 'header').find((m) => m.node.id === chosen.node.id);
  const language = editingIndexLanguage(s) ?? (on ? pageLanguage(st.site, on) : undefined);
  const menu = kept ?? headerMenu(st, language) ?? headerMenu(st) ?? shellMenus(st, 'header')[0] ?? null;
  if (!menu) return;
  // Its menu is edited on a page that shows the header.
  if (!goToShellPart('header', menu.node.id))
    return toast('No page shows the shared header. Turn it on in a page’s settings to edit its menu.', 'info');
  setState({
    selection: { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: menu.node.id },
    rightTab: 'inspect',
    dockOpen: true,
    definitionMode: null
  });
  setTimeout(() => {
    openSection('content');
    setTimeout(() => {
      const list = document.querySelector<HTMLElement>('#dock-panel-inspect [data-list="links"]');
      list?.scrollIntoView({ block: 'nearest' });
      (list?.querySelector<HTMLElement>('.list-editor-head .title') ?? list?.querySelector<HTMLElement>('.insp-add'))?.focus();
    }, 250);
  }, 50);
}
