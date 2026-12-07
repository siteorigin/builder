import type { Catalog } from '../../types';

/** What the app says about the screen it shows, whichever screen that is (App.tsx). */
export default {
  'opening.named': 'Opening {name}…',
  'opening.finding': 'Finding {name}…',
  'opening.unnamed': 'Opening a project…'
} as const satisfies Catalog;
