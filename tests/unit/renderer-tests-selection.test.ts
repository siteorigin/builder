/**
 * PR CI's selection of the tests that build or read the renderer (scripts/renderer-tests.mjs): no import links a
 * browser test to the panels it bundles, so `vitest --changed` alone ran none of them for a change to the renderer,
 * and they broke unseen on develop.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error A plain script, without types.
import { rendererTests } from '../../scripts/renderer-tests.mjs';

describe('the tests a renderer change reaches', () => {
  it('lists the browser tests that bundle a changed panel, through the code that imports it', () => {
    const selected: string[] = rendererTests(['src/renderer/src/panels/PagesPanel.tsx']);
    expect(selected).toEqual(expect.arrayContaining(['tests/unit/pages-folding-browser.test.ts', 'tests/unit/redirect-form-browser.test.ts']));
    // A test of the engine alone builds nothing of the renderer.
    expect(selected).not.toContain('tests/unit/archive-layouts.test.ts');
  });

  it('lists the tests that load a changed stylesheet, and those reading every stylesheet through fs', () => {
    const selected: string[] = rendererTests(['src/renderer/src/panels/Chat.css']);
    expect(selected).toEqual(expect.arrayContaining(['tests/unit/chat-renders-browser.test.ts', 'tests/unit/css-has-anchors.test.ts']));
  });

  it('lists none for a change outside the source', () => {
    expect(rendererTests(['docs/releasing.md', 'tests/unit/archive-layouts.test.ts'])).toEqual([]);
  });

  it('leaves out a test whose renderer files never reach the change', () => {
    const selected: string[] = rendererTests(['src/renderer/src/panels/PagesPanel.css']);
    expect(selected).not.toContain('tests/unit/chat-renders-browser.test.ts');
  });
});
