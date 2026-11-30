import { describe, expect, it } from 'vitest';
import { VERCEL_PROJECT_NAME_RE } from '../../src/main/hosting/vercel';
import { vercelProjectName } from '../../src/renderer/src/panels/VercelHost';

describe('the project name suggested to Vercel (#2501)', () => {
  it('makes a name Vercel takes from the website’s name', () => {
    expect(vercelProjectName('Harbour Lane Studio')).toBe('harbour-lane-studio');
    expect(vercelProjectName('Café — Zoë & Co.')).toBe('cafe-zoe-co.');
    expect(vercelProjectName('a --- b')).toBe('a-b');
    for (const name of ['Harbour Lane Studio', 'Café — Zoë & Co.', 'a --- b', 'x'.repeat(200)]) expect(vercelProjectName(name)).toMatch(VERCEL_PROJECT_NAME_RE);
  });

  it('suggests nothing for a name with no Latin letters or numbers', () => {
    expect(vercelProjectName('株式会社')).toBe('');
  });
});
