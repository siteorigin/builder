/**
 * test:changed's selection of the tests that build or read the renderer (scripts/renderer-tests.mjs): no import links a
 * browser test to the panels it bundles, so `vitest --changed` alone ran none of them for a change to the renderer,
 * and they broke unseen on develop.
 */
import { beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error A plain script, without types.
import { rendererTests } from '../../scripts/renderer-tests.mjs';

describe('the tests a renderer change reaches', () => {
  // The first call reads every test and follows the renderer's imports, once for the process (a few seconds when idle,
  // far longer on a loaded runner); the cases below then only select from it.
  beforeAll(() => {
    rendererTests(['src/renderer/src/panels/PagesPanel.tsx']);
  }, 120_000);

  it('lists the browser tests that bundle a changed panel, through the code that imports it', () => {
    const selected: string[] = rendererTests(['src/renderer/src/panels/PagesPanel.tsx']);
    expect(selected).toContain('tests/unit/pages-folding-browser.test.ts');
    expect(rendererTests(['src/renderer/src/panels/RedirectsManager.tsx'])).toContain('tests/unit/redirect-form-browser.test.ts');
    // A test of the engine alone builds nothing of the renderer.
    expect(selected).not.toContain('tests/unit/archive-layouts.test.ts');
  });

  it('lists the tests that load a changed stylesheet, and those reading every stylesheet through fs', () => {
    const selected: string[] = rendererTests(['src/renderer/src/panels/Chat.css']);
    expect(selected).toEqual(expect.arrayContaining(['tests/unit/chat-renders-browser.test.ts', 'tests/unit/css-has-anchors.test.ts']));
  });

  it('follows entries named under src, and the shared code a named panel imports, whatever else the test builds at run time', () => {
    // `src('renderer/src/panels/Chat')`: a path from the source folder.
    expect(rendererTests(['src/renderer/src/panels/Chat.tsx'])).toEqual(
      expect.arrayContaining(['tests/unit/chat-model-menu-browser.test.ts'])
    );
    // The focus editor's test also builds stylesheet paths at run time; the panel it names is still followed.
    expect(rendererTests(['src/shared/focus.ts'])).toContain('tests/unit/focus-editor-steps-browser.test.ts');
  });

  it('lists every renderer test when a renderer file is deleted or renamed away, which no graph of the tree still has', () => {
    for (const gone of ['src/renderer/src/panels/Gone.css', 'src/renderer/src/panels/Gone.tsx']) {
      const selected: string[] = rendererTests([gone]);
      expect(selected).toEqual(
        expect.arrayContaining(['tests/unit/chat-renders-browser.test.ts', 'tests/unit/pages-folding-browser.test.ts'])
      );
    }
  });

  it('lists a test that builds a renderer path at run time for any renderer change, beyond the files it names', () => {
    // tests/unit/focus-editor-steps-browser.test.ts reads `src/renderer/src/styles/${n}.css`: a change anywhere in the
    // renderer may be what such a path reads or imports.
    expect(rendererTests(['src/renderer/src/components/ui.tsx'])).toContain('tests/unit/focus-editor-steps-browser.test.ts');
  });

  it('lists none for a change outside the source', () => {
    expect(rendererTests(['docs/releasing.md', 'tests/unit/archive-layouts.test.ts'])).toEqual([]);
  });

  it('leaves out a test whose renderer files never reach the change', () => {
    const selected: string[] = rendererTests(['src/renderer/src/panels/PagesPanel.css']);
    expect(selected).not.toContain('tests/unit/chat-renders-browser.test.ts');
  });
});
