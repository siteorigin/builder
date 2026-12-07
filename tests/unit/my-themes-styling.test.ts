import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const tsx = readFileSync('src/renderer/src/panels/MyThemes.tsx', 'utf8');
const css = readFileSync('src/renderer/src/panels/SettingsModal.css', 'utf8');

describe('Settings → Themes headings and cards', () => {
  it('uses only classes the stylesheet defines, and no inner Themes heading', () => {
    expect(tsx).not.toContain('settings-h"');
    expect(tsx).not.toMatch(/<h3[^>]*>Themes<\/h3>/);
    expect(tsx).toMatch(/<h3 className="settings-group-title" id="my-themes-installed">\s*Installed themes\s*<\/h3>/);
    expect(tsx).toMatch(/<h3 className="settings-group-title" id="my-themes-licenses">\s*License keys\s*<\/h3>/);
    // The retired free-standing theme cards and their chips are gone.
    expect(tsx).not.toContain('className="chip"');
    expect(css).not.toContain('--card-ring');
  });

  it('builds installed themes and license keys from the settings cards and rows the other sections use', () => {
    expect(tsx.match(/className="settings-group"/g)?.length).toBe(2);
    expect(tsx).toContain('<li className="settings-row my-theme">');
    // The license field keeps a visible label and its note as its description.
    expect(tsx).toContain('htmlFor="my-themes-license-key"');
    expect(tsx).toContain('aria-describedby="my-themes-license-note"');
    expect(css).toMatch(/\.my-themes section > \.note \{[^}]*color: var\(--text-2\);/);
  });
});
