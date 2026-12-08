// A run of the memory hog alone, for tests/unit/rss-guard.test.ts: no bundling, the RSS marker as its only setup.
import { resolve } from 'node:path';

export default {
  root: resolve(import.meta.dirname, '../../../..'),
  test: {
    include: ['tests/unit/fixtures/rss-guard/*.fixture.ts'],
    setupFiles: ['tests/unit/helpers/rss-marker.ts'],
    pool: 'forks',
    testTimeout: 30_000
  }
};
