import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const tsx = readFileSync('src/renderer/src/panels/MyThemes.tsx', 'utf8');
const css = readFileSync('src/renderer/src/panels/SettingsModal.css', 'utf8');

describe('Settings → Themes headings and cards', () => {
  it('uses only classes the stylesheet defines, and no inner Themes heading', () => {
    expect(tsx).not.toContain('settings-h"');
    expect(tsx).not.toMatch(/<h3[^>]*>Themes<\/h3>/);
    expect(tsx).toMatch(/<h3 className="settings-group-title" id="my-themes-installed">\s*Installed themes\s*<\/h3>/);
    // The retired free-standing theme cards and their chips are gone.
    expect(tsx).not.toContain('className="chip"');
    expect(css).not.toContain('--card-ring');
  });

  it('builds the installed themes from the settings cards and rows the other sections use, with Browse themes for more (#5148)', () => {
    // One card, for the installed themes: the catalogue's are found in the Themes view, not listed here.
    expect(tsx.match(/className="settings-group"/g)?.length).toBe(1);
    expect(tsx).toContain('<li className="settings-row my-theme">');
    expect(tsx).not.toContain('Available themes');
    expect(tsx).toMatch(/id="my-themes-browse-label"[^>]*>\s*Find more themes\s*</);
    expect(css).toMatch(/\.my-themes section > \.note \{[^}]*color: var\(--text-2\);/);
    // No search or tag filters are left, nor their hidden rows.
    expect(css).not.toContain('.my-themes-tag');
    expect(css).not.toContain('li[hidden]');
  });
});
