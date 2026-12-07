import { describe, expect, it } from 'vitest';
import { cleanLogLine, PACKAGE_LOG_LIMIT, PackageLog, packageDiff } from '../../src/main/runtime/package-review';

const pkg = (sections: Record<string, Record<string, string>>) => JSON.stringify({ name: 'site', ...sections });
const lock = (versions: Record<string, string>) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': {},
      ...Object.fromEntries(Object.entries(versions).map(([n, v]) => [`node_modules/${n}`, { version: v }])),
      'node_modules/zod/node_modules/inner': { version: '9.9.9' }
    }
  });

describe('packageDiff', () => {
  it('names each package added, removed or changed, with what package.json asks for and the lock resolves', () => {
    const before = {
      'package.json': pkg({ dependencies: { zod: '3.22.0', marked: '^9.0.0', '@scope/x': '1.0.0' } }),
      'package-lock.json': lock({ zod: '3.22.0', marked: '9.1.0', '@scope/x': '1.0.0' })
    };
    const after = {
      'package.json': pkg({ dependencies: { zod: '4.1.0', '@scope/x': '1.0.0', dayjs: '1.11.0' } }),
      'package-lock.json': lock({ zod: '4.1.0', '@scope/x': '1.0.0', dayjs: '1.11.0' })
    };
    expect(packageDiff(before, after)).toEqual([
      {
        name: 'dayjs',
        change: 'added',
        section: 'dependencies',
        wantedBefore: null,
        wantedAfter: '1.11.0',
        resolvedBefore: null,
        resolvedAfter: '1.11.0',
        major: false
      },
      {
        name: 'marked',
        change: 'removed',
        section: 'dependencies',
        wantedBefore: '^9.0.0',
        wantedAfter: null,
        resolvedBefore: '9.1.0',
        resolvedAfter: null,
        major: false
      },
      {
        name: 'zod',
        change: 'changed',
        section: 'dependencies',
        wantedBefore: '3.22.0',
        wantedAfter: '4.1.0',
        resolvedBefore: '3.22.0',
        resolvedAfter: '4.1.0',
        major: true
      }
    ]);
  });

  it('shows a range the lock resolves anew, and a move between sections', () => {
    const before = { 'package.json': pkg({ devDependencies: { a: '^1.0.0' } }), 'package-lock.json': lock({ a: '1.0.0' }) };
    const after = { 'package.json': pkg({ dependencies: { a: '^1.0.0' } }), 'package-lock.json': lock({ a: '1.2.0' }) };
    expect(packageDiff(before, after)).toEqual([
      expect.objectContaining({ name: 'a', change: 'changed', section: 'dependencies', fromSection: 'devDependencies', major: false })
    ]);
  });

  it('takes a new minor below 1.0 as a major change, and leaves out what did not change', () => {
    const before = { 'package.json': pkg({ dependencies: { a: '0.3.0', b: '2.0.0' } }), 'package-lock.json': lock({ a: '0.3.0', b: '2.0.0' }) };
    const after = { 'package.json': pkg({ dependencies: { a: '0.4.0', b: '2.0.0' } }), 'package-lock.json': lock({ a: '0.4.0', b: '2.0.0' }) };
    expect(packageDiff(before, after)).toEqual([expect.objectContaining({ name: 'a', major: true })]);
  });

  it('reads files that are missing or not JSON as declaring nothing', () => {
    expect(packageDiff({ 'package.json': null, 'package-lock.json': null }, { 'package.json': '{', 'package-lock.json': 'x' })).toEqual([]);
  });
});

describe('cleanLogLine', () => {
  it('takes queries, fragments and credentials out of web addresses', () => {
    expect(cleanLogLine('GET https://user:pa55@registry.example.com/zod/-/zod-4.1.0.tgz?token=abc123&sig=x 200')).toBe(
      'GET https://…@registry.example.com/zod/-/zod-4.1.0.tgz?… 200'
    );
    expect(cleanLogLine('fetch http://registry.npmjs.org/zod#frag done')).toBe('fetch http://registry.npmjs.org/zod done');
    expect(cleanLogLine('see https://example.com/a@b/c')).toBe('see https://example.com/a@b/c');
    expect(cleanLogLine('//registry.example.com/:_authToken=secret-value')).toBe('//registry.example.com/:_authToken=…');
    expect(cleanLogLine('Authorization: Bearer abc.def')).toBe('Authorization: Bearer …');
  });

  it('leaves a line with no address as it is', () => {
    expect(cleanLogLine('added 12 packages in 3s')).toBe('added 12 packages in 3s');
  });
});

describe('PackageLog', () => {
  it('keeps the newest lines within the limit, cleaned', () => {
    const log = new PackageLog();
    expect(log.add('   ')).toBeNull();
    expect(log.add('https://x.test/a?secret=1')).toBe('https://x.test/a?…');
    const long = 'y'.repeat(1000);
    for (let i = 0; i < 100; i++) log.add(`${i} ${long}`);
    expect(log.text().length).toBeLessThanOrEqual(PACKAGE_LOG_LIMIT);
    expect(log.dropped).toBe(true);
    expect(log.text().endsWith(`99 ${long}`)).toBe(true);
    expect(log.text()).not.toContain('secret');
  });
});
