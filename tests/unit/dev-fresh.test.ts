import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without declarations
import { freshEnv } from '../../scripts/dev-fresh.mjs';

describe('npm run dev:fresh', () => {
  const root = join('/tmp', 'fresh');

  it('keeps the profile, new projects and exports in its own folder, whatever the caller had set', () => {
    const env = freshEnv({ SITEORIGIN_USER_DATA: '/mine', SITEORIGIN_HOME: '/mine', SITEORIGIN_DOCUMENTS: '/mine' }, root);
    expect(env).toEqual({
      SITEORIGIN_USER_DATA: join(root, 'profile'),
      SITEORIGIN_HOME: join(root, 'home'),
      SITEORIGIN_DOCUMENTS: join(root, 'home', 'Documents')
    });
  });

  it('leaves out the provider keys a development build would use, and passes the rest on', () => {
    const caller = { OPENAI_API_KEY: 'a', ANTHROPIC_API_KEY: 'b', PATH: '/bin', SITEORIGIN_CATALOGUE_URL: 'off' };
    const env = freshEnv(caller, root);
    expect(env).not.toHaveProperty('OPENAI_API_KEY');
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(env).toMatchObject({ PATH: '/bin', SITEORIGIN_CATALOGUE_URL: 'off' });
    expect(caller.OPENAI_API_KEY).toBe('a');
  });
});
