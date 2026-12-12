/**
 * New project polish (#3760, #4988): the style variation belongs to the theme that offered it, so choosing another theme
 * clears it; Enter on an empty name says what is missing, and Enter that creates is held back from the Cancel that takes
 * the focus; the name has the same length limit as Duplicate project; Project options hides when closed, whatever its
 * own layout, and the sample-images switch hugs its label.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const tsx = readFileSync(resolve('src/renderer/src/components/ProjectDialogs.tsx'), 'utf8');
const css = readFileSync(resolve('src/renderer/src/components/ProjectDialogs.css'), 'utf8');
const galleryState = readFileSync(resolve('src/renderer/src/lib/design-gallery-state.ts'), 'utf8');

describe('New project dialog polish (#3760, #4988)', () => {
  it('resets the variation when a blank site’s theme changes, and when a design of another theme is opened', () => {
    expect(tsx).toMatch(/onTheme=\{\(themeId\) => \{[\s\S]*?setVariation\(''\);\s*setPicked\(\{ themeId, starter: generic \}\)/);
    // A design opened from its card goes through the gallery's shared choose, which always starts it in its own style.
    expect(tsx).toMatch(/const openDesign = \(d: Design\) => \{[\s\S]*?choose\(d\.theme\.id, d\.kit\.id\);/);
    expect(galleryState).toMatch(
      /const choose = \(themeId: string, starter: StarterId\) => \{\s*setVariation\(''\);\s*setPicked\(\{ themeId, starter \}\);/
    );
  });
  it('limits the name and answers Enter on an empty one', () => {
    expect(tsx).toMatch(/id="new-project-name"[\s\S]{0,80}maxLength=\{MAX_COPY_NAME\}/);
    expect(tsx).toMatch(
      /if \(!name\.trim\(\) && !running\) \{[^}]*?if \(!problem\) setProblem\(\{ about: 'other', text: EMPTY_NAME \}\);\s*nameRef\.current\?\.focus\(\);/
    );
    expect(tsx).toMatch(
      /if \(e\.key !== 'Enter' \|\| e\.repeat \|\| isImeComposing\(e\)\) return;\s*e\.preventDefault\(\);\s*void create\(\);/
    );
  });
  it('hides Project options when closed, and sizes the switch to its label', () => {
    expect(css).toMatch(/\.np-options-body\[hidden\] \{\s*display: none;/);
    expect(css).toMatch(/\.np-options-body > \.switch-row \{[^}]*justify-content: flex-start/);
  });
});
