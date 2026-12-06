/**
 * A source export's README names each theme whose components the project carries, with its licence (#3804).
 */
import { describe, expect, it } from 'vitest';
import { componentThemesNotice, isGeneratedReadme, projectReadme, themeNotice } from '../../src/main/export';
import { createStarterState } from '../../src/catalogue/starters';
import type { ComponentDefinition } from '../../src/shared/types';

const fontNotices = { theme: true, served: true, samples: false };

function withComponent(s: ReturnType<typeof createStarterState>, id: string, pack: string, license?: string) {
  s.components[id] = { id, owner: 'theme', provenance: { pack }, ...(license ? { license } : {}) } as unknown as ComponentDefinition;
}

describe('componentThemesNotice', () => {
  it('is empty when every component comes from the site theme', () => {
    const s = createStarterState('business', 'Plain', false);
    expect(componentThemesNotice(s)).toBe('');
  });

  it('names a removed theme and the site theme, each with its licence', () => {
    const s = createStarterState('business', 'Mixed', false);
    withComponent(s, 'acme.hero', 'acme-pro', 'LicenseRef-SiteOrigin-Commercial-1.0');
    withComponent(s, 'free.hero', s.site.themeId, 'MIT-0');
    const text = componentThemesNotice(s);
    expect(text).toContain('acme-pro');
    expect(text).toContain('LicenseRef-SiteOrigin-Commercial-1.0');
    expect(text).toContain(`\`${s.site.themeId}\``);
    expect(text).toContain('MIT-0');
  });

  it('names a commercial component of the site theme under another licence', () => {
    const s = createStarterState('business', 'Mixed', false);
    withComponent(s, 'free.hero', s.site.themeId, 'MIT-0');
    withComponent(s, 'paid.hero', s.site.themeId, 'LicenseRef-SiteOrigin-Commercial-1.0');
    expect(componentThemesNotice(s)).toContain('LicenseRef-SiteOrigin-Commercial-1.0');
  });

  it('stays a generated README', () => {
    const s = createStarterState('business', 'Mixed', false);
    withComponent(s, 'acme.hero', 'acme-pro', 'LicenseRef-SiteOrigin-Commercial-1.0');
    const readme = projectReadme(
      'Mixed',
      false,
      themeNotice({ name: 'Foundation', license: 'MIT-0' }, fontNotices, componentThemesNotice(s))
    );
    expect(readme).toContain('acme-pro');
    expect(isGeneratedReadme(readme)).toBe(true);
    // Beside the sample pictures' notice (#3803), still the app's.
    expect(
      isGeneratedReadme(
        projectReadme(
          'Mixed',
          false,
          themeNotice({ name: 'Foundation', license: 'MIT-0' }, { ...fontNotices, samples: true }, componentThemesNotice(s))
        )
      )
    ).toBe(true);
    expect(isGeneratedReadme(readme.replace('acme-pro', 'other'))).toBe(true);
    expect(isGeneratedReadme(readme.replace(/\n$/, ' Redistribution needs our sign-off.\n'))).toBe(false);
  });
});
