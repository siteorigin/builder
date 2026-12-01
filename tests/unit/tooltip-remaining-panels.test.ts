import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * The remaining panels and popovers (#2974) name their controls through the app tooltip (components/Tooltip), never a
 * native `title`, which waits for the OS delay and never shows on keyboard focus. A `title` prop on one of our own
 * components (a dialog's, a host panel's) is untouched: only a DOM element's attribute is a native tooltip.
 */
const FILES = [
  'Welcome.tsx',
  'components/ui.tsx',
  'components/CodeEditor.tsx',
  'components/JoinRequests.tsx',
  'components/WindowMenuButton.tsx',
  'panels/ClientReview.tsx',
  'panels/CodeWorkspace.tsx',
  'panels/CommandMenu.tsx',
  'panels/FindReplace.tsx',
  'panels/FirstSteps.tsx',
  'panels/FormEndpointPicks.tsx',
  'panels/FormPractice.tsx',
  'panels/NotesPopover.tsx',
  'panels/PreviewStatus.tsx',
  'panels/ProjectTasks.tsx',
  'panels/PublishChanges.tsx',
  'panels/PublishPanel.tsx',
  'panels/RemoteSession.tsx',
  'panels/SharePopover.tsx',
  'panels/SiteSettings.tsx',
  'panels/StudioControls.tsx',
  'panels/VisitorText.tsx',
  'panels/WebServerPanel.tsx'
];

/** The DOM elements (lower-case tags) in a file that carry a `title` attribute, with where. */
function nativeTitles(file: string): string[] {
  const path = resolve('src/renderer/src', file);
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      if (/^[a-z]/.test(tag) && node.attributes.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText(source) === 'title')) {
        found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1} <${tag}>`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('the app tooltip in the remaining panels and popovers (#2974)', () => {
  it.each(FILES)('%s has no native title tooltip', (file) => {
    expect(nativeTitles(file)).toEqual([]);
  });
});
