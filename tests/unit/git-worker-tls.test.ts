/** The Git workers trust the operating system's CAs and keep the user's own CA settings (#2290). */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const userData = mkdtempSync(join(tmpdir(), 'so-git-tls-'));
vi.mock('electron', () => ({
  app: { getPath: () => userData },
  utilityProcess: { fork: () => ({}) },
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('git worker TLS trust', () => {
  it('passes the user CA variables through to the worker', async () => {
    vi.stubEnv('NODE_EXTRA_CA_CERTS', '/ca/corp.pem');
    vi.stubEnv('SSL_CERT_FILE', '/ca/file.pem');
    vi.stubEnv('SSL_CERT_DIR', '/ca/dir');
    vi.stubEnv('SECRET_KEY', 'nope');
    const { workerEnv } = await import('../../src/main/git/process');
    const env = workerEnv();
    expect(env).toMatchObject({
      NODE_EXTRA_CA_CERTS: '/ca/corp.pem',
      SSL_CERT_FILE: '/ca/file.pem',
      SSL_CERT_DIR: '/ca/dir',
    });
    expect(env.SECRET_KEY).toBeUndefined();
  });

  it('starts the workers with --use-system-ca', async () => {
    const { WORKER_EXEC_ARGV } = await import('../../src/main/git/process');
    expect(WORKER_EXEC_ARGV).toContain('--use-system-ca');
    const src = (await import('node:fs')).readFileSync('src/main/git/process.ts', 'utf8');
    expect(src).toMatch(/execArgv: WORKER_EXEC_ARGV/);
  });

  it('adds the system roots to the default store, once each', async () => {
    const { trustSystemCAs } = await import('../../src/main/git/trust-system-ca');
    const set = vi.fn();
    const get = vi.fn((which: string) => (which === 'system' ? ['corp', 'shared'] : ['shared', 'mozilla']));
    expect(trustSystemCAs({ getCACertificates: get as never, setDefaultCACertificates: set })).toBe(true);
    expect(set).toHaveBeenCalledWith(['shared', 'mozilla', 'corp']);
  });

  it('leaves the store alone when there are no system roots or the API throws', async () => {
    const { trustSystemCAs } = await import('../../src/main/git/trust-system-ca');
    const set = vi.fn();
    expect(trustSystemCAs({ getCACertificates: (() => []) as never, setDefaultCACertificates: set })).toBe(false);
    expect(
      trustSystemCAs({
        getCACertificates: (() => {
          throw new Error('no');
        }) as never,
        setDefaultCACertificates: set,
      }),
    ).toBe(false);
    expect(set).not.toHaveBeenCalled();
  });
});
