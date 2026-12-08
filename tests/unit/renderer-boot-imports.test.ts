/**
 * What the editor's page evaluates before Welcome can show (#958): its script's static imports, followed through the
 * app's own modules. The editor itself (its screen, the canvas, the panels, the code editor) loads only when a project
 * opens (lib/editor-module.ts), so a launch to Welcome compiles and runs a fraction of the editor's code.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { atLaunch } from './static-imports';

describe('what the editor’s page evaluates to show Welcome', () => {
  const { files, packages } = atLaunch('src/renderer/src/main.tsx');

  it('never the editor: its screen, the canvas, its panels, inspection or the clipboard', () => {
    for (const file of [
      'src/renderer/src/Editor.tsx',
      'src/renderer/src/editor-entry.ts',
      'src/renderer/src/panels/Canvas.tsx',
      'src/renderer/src/panels/InsertPanel.tsx',
      'src/renderer/src/panels/Inspector.tsx',
      'src/renderer/src/panels/Chat.tsx',
      'src/renderer/src/lib/inspect.ts',
      'src/renderer/src/lib/clipboard.ts',
      'src/renderer/src/lib/actions.ts'
    ])
      expect(files).not.toContain(file);
    // Welcome's own dialogs are the only panels: Settings and the settings it shows (My themes, SiteOrigin AI, Dictation with its words, and Hosting among them).
    expect(files.filter((f) => f.startsWith('src/renderer/src/panels/')).sort()).toEqual([
      'src/renderer/src/panels/DictationSettings.tsx',
      'src/renderer/src/panels/DictationWords.tsx',
      'src/renderer/src/panels/HostingSettings.tsx',
      'src/renderer/src/panels/LocalModelSettings.tsx',
      'src/renderer/src/panels/MyThemes.tsx',
      'src/renderer/src/panels/SettingsModal.tsx',
      'src/renderer/src/panels/ShortcutSettings.tsx',
      'src/renderer/src/panels/SiteOriginAiSettings.tsx'
    ]);
  });

  it('never the code editor, nor the engine’s editing', () => {
    expect([...packages.keys()].filter((p) => /codemirror|@lezer|@uiw/.test(p))).toEqual([]);
    for (const file of ['src/pipeline/apply.ts', 'src/pipeline/validate.ts']) expect(files).not.toContain(file);
  });

  it('reads the editor’s English with no fetch, and no other language’s messages until something shows them (#4564)', () => {
    const catalogs = files.filter((f) => f.startsWith('src/shared/i18n/catalogs/')).sort();
    expect(catalogs).toEqual([
      'src/shared/i18n/catalogs/en/app.ts',
      'src/shared/i18n/catalogs/en/settings.ts',
      'src/shared/i18n/catalogs/en/welcome.ts'
    ]);
    expect(files).toContain('src/shared/i18n/catalogs.ts');
    expect(files).toContain('src/renderer/src/lib/i18n.tsx');
  });

  it('only the icons Welcome draws, never Lucide’s whole set', () => {
    const lucide = packages.get('lucide-react');
    expect(lucide?.size).toBeGreaterThan(0);
    for (const all of ['icons', '*', 'default']) expect(lucide?.has(all)).toBe(false);
  });

  it('loads the editor by import() alone, from one place', () => {
    const loader = readFileSync('src/renderer/src/lib/editor-module.ts', 'utf8');
    expect(loader).toMatch(/import\('\.\.\/editor-entry'\)/);
  });

  it('hands the store the engine’s editing when the editor loads, which a typed save reads back with', () => {
    const { files: editor } = atLaunch('src/renderer/src/editor-entry.ts');
    expect(editor).toContain('src/pipeline/apply.ts');
    expect(readFileSync('src/renderer/src/editor-entry.ts', 'utf8')).toMatch(/^provideEditing\(applyOperations\);$/m);
  });
});
