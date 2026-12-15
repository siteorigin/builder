/** The Ask AI shortcut as Settings stores it (#750): what is saved, what is refused, and what survives a restart. */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';

const userData = mkdtempSync(join(tmpdir(), 'so-shortcuts-'));
vi.mock('electron', () => ({ app: { getPath: () => userData, isPackaged: false } }));
afterAll(() => rmSync(userData, { recursive: true, force: true }));

const settingsFile = join(userData, 'settings.json');
/** A fresh copy of the settings module, as an app restart reads it. */
const restart = async () => {
  vi.resetModules();
  return import('../../src/main/settings');
};

describe('the Ask AI shortcut in Settings', () => {
  beforeEach(() => rmSync(settingsFile, { force: true }));

  it('starts at Cmd/Ctrl+J, and keeps a new binding across a restart', async () => {
    let m = await restart();
    expect((await m.loadSettings()).settings.shortcuts.askAi).toBe('Mod+J');
    expect(m.currentShortcuts().askAi).toBe('Mod+J');
    const s = await m.updateSettings({ shortcuts: { askAi: 'Mod+Shift+L' } });
    expect(s.shortcuts.askAi).toBe('Mod+Shift+L');
    expect(m.currentShortcuts().askAi).toBe('Mod+Shift+L');
    expect(JSON.parse(readFileSync(settingsFile, 'utf8')).settings.shortcuts.askAi).toBe('Mod+Shift+L');

    m = await restart();
    expect((await m.loadSettings()).settings.shortcuts.askAi).toBe('Mod+Shift+L');
    // Reset to default is a binding like any other, and is kept too.
    expect((await m.updateSettings({ shortcuts: { askAi: 'Mod+J' } })).shortcuts.askAi).toBe('Mod+J');
    m = await restart();
    expect((await m.loadSettings()).settings.shortcuts.askAi).toBe('Mod+J');
  });

  // A folder without write permission stops the save only where POSIX permissions apply.
  it.skipIf(process.platform === 'win32')(
    'goes back to the binding on disk when saving a new one fails, even with two failing at once',
    async () => {
      writeFileSync(settingsFile, JSON.stringify({ settings: { shortcuts: { askAi: 'Mod+L' } } }));
      // The binding to go back to is the one read at start, with no save made since.
      const m = await restart();
      chmodSync(userData, 0o500);
      try {
        const results = await Promise.allSettled([
          m.updateSettings({ shortcuts: { askAi: 'Mod+P' } }),
          m.updateSettings({ shortcuts: { askAi: 'Mod+T' } })
        ]);
        expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
      } finally {
        chmodSync(userData, 0o700);
      }
      // The main process forwards what Settings still shows.
      expect(m.currentShortcuts().askAi).toBe('Mod+L');
    }
  );

  it('refuses a binding that is taken or unusable, naming why, and changes nothing else in that request', async () => {
    const m = await restart();
    await m.updateSettings({ shortcuts: { askAi: 'Mod+L' } });
    await expect(m.updateSettings({ developerMode: true, shortcuts: { askAi: 'Mod+K' } })).rejects.toThrow(/command menu/);
    await expect(m.updateSettings({ shortcuts: { askAi: 'Mod+W' } })).rejects.toThrow(/Close Window/);
    await expect(m.updateSettings({ shortcuts: { askAi: 'Alt+J' } })).rejects.toThrow(/not a shortcut/);
    const s = (await m.loadSettings()).settings;
    expect(s.shortcuts.askAi).toBe('Mod+L');
    expect(s.developerMode).toBe(false);
    // Nothing refused reached the disk either.
    const disk = JSON.parse(readFileSync(settingsFile, 'utf8')).settings;
    expect(disk.shortcuts.askAi).toBe('Mod+L');
    expect(disk.developerMode).toBe(false);
  });

  it('is asked of a change before anything else, refusing one Settings would refuse, so nothing under way stops for it (#4566)', async () => {
    const m = await restart();
    expect(m.askedShortcut({ developerMode: true })).toBeUndefined();
    expect(m.askedShortcut({ shortcuts: { askAi: 'Mod+Shift+L' } })).toBe('Mod+Shift+L');
    expect(() => m.askedShortcut({ ai: { enabled: false }, shortcuts: { askAi: 'Alt+J' } })).toThrow(/not a shortcut/);
    expect(() => m.askedShortcut({ shortcuts: { askAi: 'Mod+K' } })).toThrow(/command menu/);
    // The Settings request asks it first thing, before turning AI off stops anything (src/main/app/ipc/app.ts): nothing in the
    // handler comes before it but reading the patch it checks.
    const file = 'src/main/app/ipc/app.ts';
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    let body: ts.Block | undefined;
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'handle' &&
        ts.isStringLiteral(node.arguments[0]) &&
        node.arguments[0].text === 'app:setSettings'
      ) {
        const fn = node.arguments[1];
        if (fn && ts.isArrowFunction(fn) && ts.isBlock(fn.body)) body = fn.body;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    const statements = body?.statements.map((st) => st.getText(source)) ?? [];
    expect(statements.slice(0, 2)).toEqual(['const patch = settingsPatch(raw);', 'askedShortcut(patch);']);
  });

  it('leaves the shortcut alone when another setting changes', async () => {
    const m = await restart();
    await m.updateSettings({ shortcuts: { askAi: 'Mod+L' } });
    const s = await m.updateSettings({ developerMode: true });
    expect(s.shortcuts.askAi).toBe('Mod+L');
    expect(s.developerMode).toBe(true);
  });

  it('reads a hand-edited binding it cannot use, or one now taken, as the default', async () => {
    for (const askAi of ['Ctrl+Banana', 'Mod+K', 'Mod+W', 42]) {
      writeFileSync(settingsFile, JSON.stringify({ settings: { shortcuts: { askAi } } }));
      const m = await restart();
      expect((await m.loadSettings()).settings.shortcuts.askAi).toBe('Mod+J');
    }
  });
});
