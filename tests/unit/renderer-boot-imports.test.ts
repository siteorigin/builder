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
      'src/renderer/src/lib/clipboard.ts',
      'src/renderer/src/lib/actions.ts'
    ])
      expect(files).not.toContain(file);
    // Settings is reachable here and in the editor. Only the waiting dialog loads with Welcome.
    expect(files.filter((f) => f.startsWith('src/renderer/src/panels/'))).toEqual(['src/renderer/src/panels/DialogSkeleton.tsx']);
  });

  it('can read names, tasks and note text without constructing the editor’s validation schemas', () => {
    expect(packages.has('zod')).toBe(false);
    expect(files).not.toContain('src/shared/live/messages.ts');
    const { packages: editor } = atLaunch('src/renderer/src/editor-entry.ts');
    expect(editor.has('zod')).toBe(true);
  });

  it('draws a Showcase sketch without building a starter', () => {
    expect(files).toContain('src/catalogue/showcase-pages.ts');
    expect(files).not.toContain('src/catalogue/showcase.ts');
  });

  it('keeps track of the post in view without the tools for editing it', () => {
    expect(files).not.toContain('src/renderer/src/lib/posts.ts');
  });

  it('leaves generating and checking a website to the editor', () => {
    for (const file of [
      'src/generator/index.ts',
      'src/shared/first-steps.ts',
      'src/generator/checks.ts',
      'src/generator/resolve.ts',
      'src/generator/prepare-loops.ts',
      'src/renderer/src/lib/page-navigation.ts',
      'src/renderer/src/components/RenameOffer.tsx',
      'src/renderer/src/components/DetailOffers.tsx'
    ])
      expect(files).not.toContain(file);
    const editor = atLaunch('src/renderer/src/editor-entry.ts');
    expect(editor.files).toContain('src/renderer/src/components/RenameOffer.tsx');
    expect(editor.files).toContain('src/renderer/src/lib/page-navigation.ts');
  });

  it('keeps unsent drafts without loading the follow-up checks or resolving a chat target', () => {
    expect(files).toContain('src/renderer/src/lib/chat-queue-state.ts');
    for (const name of ['chatQueue', 'result', 'chatTarget']) expect(files).not.toContain(`src/renderer/src/lib/${name}.ts`);
  });

  it('checks icon names without loading the drawings for the editor', () => {
    expect(files).not.toContain('src/shared/icons.ts');
  });

  it('loads the settings panels together when the dialog is opened', () => {
    const { files: settings } = atLaunch('src/renderer/src/panels/SettingsModal.tsx');
    expect(settings.filter((f) => f.startsWith('src/renderer/src/panels/')).sort()).toEqual([
      'src/renderer/src/panels/DictationSettings.tsx',
      'src/renderer/src/panels/DictationWords.tsx',
      'src/renderer/src/panels/EditorModels.tsx',
      'src/renderer/src/panels/HostingSettings.tsx',
      'src/renderer/src/panels/LocalModelSettings.tsx',
      'src/renderer/src/panels/MyThemes.tsx',
      'src/renderer/src/panels/SettingsModal.tsx',
      'src/renderer/src/panels/SettingsPage.tsx',
      'src/renderer/src/panels/ShortcutSettings.tsx',
      'src/renderer/src/panels/SiteOriginAiSettings.tsx'
    ]);
  });

  it('never the Help reader, nor the Markdown parser it reads with (#5809)', () => {
    expect(files).toContain('src/renderer/src/components/StudioHelp.tsx');
    expect(files).not.toContain('src/renderer/src/panels/HelpReader.tsx');
    expect([...packages.keys()].filter((p) => /mdast|micromark/.test(p))).toEqual([]);
    const reader = atLaunch('src/renderer/src/panels/HelpReader.tsx');
    expect(reader.files.filter((f) => f.startsWith('src/renderer/src/panels/')).sort()).toEqual([
      'src/renderer/src/panels/HelpMarkdown.tsx',
      'src/renderer/src/panels/HelpReader.tsx'
    ]);
    // Reading needs the references' shape and the destinations Studio knows (#5812), and its search field (#5811) the
    // limits on what is asked, which import nothing: none of the search, nor the checker that Help is built with.
    expect(reader.files.filter((f) => f.startsWith('src/shared/help-docs/')).sort()).toEqual([
      'src/shared/help-docs/destinations.ts',
      'src/shared/help-docs/ref.ts',
      'src/shared/help-docs/types.ts'
    ]);
    // Where a section can take the person loads with the reader, not before it.
    for (const file of ['src/renderer/src/lib/help-destinations.ts', 'src/renderer/src/components/DestinationAction.tsx'])
      expect(files).not.toContain(file);
  });

  it('never the code editor, nor the engine’s editing', () => {
    expect([...packages.keys()].filter((p) => /codemirror|@lezer|@uiw/.test(p))).toEqual([]);
    // An element lock needs the guest's allowed targets, never the RPC or edit validators.
    for (const file of ['src/pipeline/apply.ts', 'src/pipeline/validate.ts', 'src/shared/live/capabilities.ts', 'src/shared/ops.ts'])
      expect(files).not.toContain(file);
  });

  it('reads the editor’s English with no fetch, and no other language’s messages until something shows them (#4564)', () => {
    const catalogs = files.filter((f) => f.startsWith('src/shared/i18n/catalogs/')).sort();
    expect(catalogs).toEqual([
      'src/shared/i18n/catalogs/en/app.ts',
      'src/shared/i18n/catalogs/en/help.ts',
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

  it('hands the engine a script parser in the editor and its project worker, which Find and the alt text list read pictures with (#6521)', () => {
    expect(files).not.toContain('src/renderer/src/lib/script-parser.ts');
    for (const entry of ['src/renderer/src/editor-entry.ts', 'src/renderer/src/lib/project-worker/project-state.worker.ts'])
      expect(atLaunch(entry).files).toContain('src/renderer/src/lib/script-parser.ts');
    expect(readFileSync('src/renderer/src/lib/script-parser.ts', 'utf8')).toMatch(
      /^provideScriptParser\(\{ parse, parseExpressionAt \}\);$/m
    );
  });
});
