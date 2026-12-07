import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const tsx = readFileSync('src/renderer/src/panels/MyThemes.tsx', 'utf8');
const css = readFileSync('src/renderer/src/panels/SettingsModal.css', 'utf8');

describe('Settings → Themes headings and intro copy', () => {
  it('uses only classes the stylesheet defines, and no inner Themes heading', () => {
    expect(tsx).not.toContain('settings-h"');
    expect(tsx).not.toMatch(/<h3[^>]*>Themes<\/h3>/);
    expect(tsx).toContain('<h3 className="settings-group-title">License keys</h3>');
  });

  it('zeroes the margins and mutes the intro copy inside the grid', () => {
    expect(css).toMatch(/\.my-themes \.settings-group-title \{\s*margin: 0;\s*\}/);
    expect(css).toMatch(/\.my-themes section > \.note \{\s*margin: 0;\s*color: var\(--text-2\);\s*\}/);
  });
});
