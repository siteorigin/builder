/**
 * Nothing secret is committed in the import corpus (#5558, #3712). Every file under `tests/import-corpus/` is searched
 * for the leak-check markers, password hashes, wp-config salts and anything shaped like a key. The only ones allowed are
 * the values planted in the WordPress seed's throwaway site, which the manifest lists, and only in the seed's own files
 * and the manifest.
 * The planted markers must be there, so the import corpus test can check that none of them reaches an imported project.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CORPUS, corpusManifest, plantedFor, type CorpusPlanted } from './helpers/import-corpus';

const ROOT = resolve(CORPUS, '..', '..');
const MANIFEST = 'tests/import-corpus/manifest.json';

const SHAPES: Record<string, RegExp> = {
  'a leak-check marker': /leak-check@example\.com|sk-leakcheck-123/g,
  // WordPress's own ($wp$2y$ since 6.8, and $generic$ for a reset key), bcrypt's, phpass's ($P$) and Argon2's.
  'a password hash':
    /\$(?:wp\$)?2[aby]\$\d\d\$[./A-Za-z0-9]{53}|\$[PH]\$[./A-Za-z0-9]{31}|\$argon2(?:id|i|d)\$[^\s'"]+|\$generic\$[A-Za-z0-9_-]{20,}/g,
  // The value alone, of a wp-config line or of the option WordPress keeps a salt in when wp-config has none, so a
  // planted salt is the planted value it is.
  'a wp-config salt':
    /planted-[a-z-]+-hillside-seed|(?<=define\s*\(\s*['"](?:AUTH|SECURE_AUTH|LOGGED_IN|NONCE)_(?:KEY|SALT)['"]\s*,\s*['"])(?!put your unique phrase here['"])[^'"]+|(?<=['"](?:auth|secure_auth|logged_in|nonce)_(?:key|salt)['"]\s*,\s*['"])[^'"]+/g,
  'a key':
    /sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{22,}|xox[abprs]-[A-Za-z0-9-]{10,}|-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----|AIza[0-9A-Za-z_-]{35}/g
};

/** Every file under the corpus folder, by its path from the repository's root. */
function corpusFiles(): string[] {
  return readdirSync(CORPUS, { recursive: true, encoding: 'utf8' })
    .map((p) => join(CORPUS, p))
    .filter((p) => statSync(p).isFile())
    .map((p) => relative(ROOT, p).split('\\').join('/'));
}

/**
 * The secrets in `text`, the content of corpus file `file`, that may not be committed there: anything of a secret's
 * shape but a planted value in the seed or the manifest, and a planted value anywhere else, whatever its shape.
 */
function secretsIn(file: string, text: string, planted: CorpusPlanted): string[] {
  // The manifest lists them, so it holds them too.
  const allowed = file.startsWith(planted.in) || file === MANIFEST ? planted.values : [];
  const hits = new Map<string, string>();
  for (const [shape, pattern] of Object.entries(SHAPES))
    for (const hit of text.match(pattern) ?? []) if (!allowed.includes(hit) && !hits.has(hit)) hits.set(hit, shape);
  if (!allowed.length) for (const value of planted.values) if (text.includes(value) && !hits.has(value)) hits.set(value, 'a planted value');
  return [...hits].map(([hit, shape]) => `${file}: ${shape}, ${hit.slice(0, 12)}…`);
}

describe('the import corpus', () => {
  const manifest = corpusManifest();
  const { planted } = manifest;
  const files = corpusFiles();

  it('commits no secret but the ones planted in the WordPress seed, and only there', () => {
    const found = files.flatMap((file) => secretsIn(file, readFileSync(join(ROOT, file)).toString('latin1'), planted));
    expect(found).toEqual([]);
  });

  it('gives check 7 the planted values of each WordPress seed the corpus imports, and each seed holds what its kind does', () => {
    for (const marker of ['leak-check@example.com', 'sk-leakcheck-123']) expect(planted.values).toContain(marker);
    const seeds = manifest.files.filter((f) => plantedFor(manifest, f).length);
    // Every route a WordPress site comes in by: its export, a dump of its database and a backup.
    expect(seeds.map((f) => f.path).sort()).toEqual(
      manifest.files
        .filter((f) => !f.suite && f.path.startsWith('tests/import-corpus/wordpress/'))
        .map((f) => f.path)
        .sort()
    );
    expect(seeds.map((f) => extname(f.path)).sort()).toEqual(['.sql', '.wpress', '.xml']);
    // An export holds the authors' emails, and a dump or a backup the whole database. None holds wp-config, so none
    // holds the salts.
    const database = planted.values.filter((v) => !/^planted-[a-z-]+-hillside-seed$/.test(v));
    const holds: Record<string, readonly string[]> = { '.xml': ['leak-check@example.com'], '.sql': database, '.wpress': database };
    for (const seed of seeds) {
      const text = readFileSync(join(ROOT, seed.path)).toString('latin1');
      expect(
        holds[extname(seed.path)]!.filter((v) => !text.includes(v)),
        `planted values ${seed.path} no longer holds`
      ).toEqual([]);
    }
  });
});

describe('the corpus scrub', () => {
  const planted: CorpusPlanted = {
    in: 'tests/import-corpus/wordpress/',
    values: ['planted-auth-key-hillside-seed', 'leak-check@example.com', 'planted-without-a-shape']
  };
  const config = [
    "define( 'AUTH_KEY', 'planted-auth-key-hillside-seed' );",
    "define('NONCE_SALT', 'q!Zr7#a real salt');",
    'define ("LOGGED_IN_KEY", "spaced-out salt");',
    "define('SECURE_AUTH_KEY', 'put your unique phrase here');",
    "define('AUTH_SALT', 'put your unique phrase here, then a real one');"
  ].join('\n');

  it('takes a planted salt in a seed’s wp-config as the planted value, and finds any other salt there', () => {
    expect(secretsIn('tests/import-corpus/wordpress/wp-config.php', config, planted)).toEqual([
      'tests/import-corpus/wordpress/wp-config.php: a wp-config salt, q!Zr7#a real…',
      'tests/import-corpus/wordpress/wp-config.php: a wp-config salt, spaced-out s…',
      'tests/import-corpus/wordpress/wp-config.php: a wp-config salt, put your uni…'
    ]);
  });

  it('finds a reset key, and a salt kept as an option, in a database a seed holds', () => {
    const dump = [
      "INSERT INTO `wp_options` VALUES (104,'nonce_salt','d1rty-salt-from-the-database','off');",
      "INSERT INTO `wp_users` VALUES (2,'sam','x','sam','s@corpus.example','','2026-12-12','1765551234:$generic$Zm9vYmFyYmF6cXV4cXV1eHh5eg',0,'Sam');"
    ].join('\n');
    expect(secretsIn('tests/import-corpus/wordpress/site.sql', dump, planted)).toEqual([
      'tests/import-corpus/wordpress/site.sql: a password hash, $generic$Zm9…',
      'tests/import-corpus/wordpress/site.sql: a wp-config salt, d1rty-salt-f…'
    ]);
  });

  it('finds a planted value anywhere outside the seed, whatever its shape, once each', () => {
    expect(secretsIn('tests/import-corpus/notes.md', 'leak-check@example.com and planted-without-a-shape', planted)).toEqual([
      'tests/import-corpus/notes.md: a leak-check marker, leak-check@e…',
      'tests/import-corpus/notes.md: a planted value, planted-with…'
    ]);
    expect(secretsIn('tests/import-corpus/wordpress/site.sql', 'leak-check@example.com and planted-without-a-shape', planted)).toEqual([]);
  });
});
