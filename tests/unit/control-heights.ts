/**
 * A row of controls shares one height (#2986, #3389): a button beside a field is as tall as the field. Browser tests
 * read a row's boxed controls here, buttons and icon buttons alike, so a `.btn-sm` or a 24px icon button beside a
 * taller one is caught whether its size comes from a class or from a stylesheet's override.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator } from 'playwright';

const CONTROLS =
  'button.btn, button.icon-btn, button.input, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="file"]), select, textarea';

/**
 * The height of every control showing in `row`, in document order, to a tenth of a pixel. Assert the whole list, so a
 * row that lost a control can't pass on what is left. A row that wraps is read whole, every line of it.
 */
export const controlHeights = (row: Locator): Promise<number[]> =>
  row.evaluate(
    (el, selector) =>
      [
        ...(
          el as unknown as {
            querySelectorAll: (
              s: string
            ) => Iterable<{ getBoundingClientRect: () => { width: number; height: number }; checkVisibility: (o: object) => boolean }>;
          }
        ).querySelectorAll(selector)
      ]
        .filter((c) => c.checkVisibility({ visibilityProperty: true }))
        .map((c) => c.getBoundingClientRect())
        // A control drawn only for assistive technology is a pixel.
        .filter((r) => r.width > 1 && r.height > 1)
        .map((r) => Math.round(r.height * 10) / 10),
    CONTROLS
  );

/**
 * The app's stylesheets in its cascade order, for a test whose bundle leaves them out: the shared ones, then `files`
 * (paths under src/renderer/src). A page given them with `addStyleTag` draws controls at the sizes the app does.
 */
export const appCss = (...files: string[]): string => {
  const read = (f: string) => readFileSync(resolve('src/renderer/src', f), 'utf8');
  const layers = /^@layer [\w, ]+;$/m.exec(read('styles/index.css'))?.[0];
  if (!layers) throw new Error('styles/index.css no longer declares the layer order');
  return [layers, ...['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', ...files].map(read)].join(
    '\n'
  );
};
