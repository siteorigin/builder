/**
 * A theme file (.sopack) that brings data only, for the e2e scripts that install a theme into an app that has none
 * (#5060, tests/e2e/no-themes.mjs): Foundation's components as managed designs under another identity, unsigned, with
 * one font and no site kits, layouts or patterns. An unsigned release may not bring code of its own, and with no theme
 * loaded there is no first-party code for it to reuse either.
 *
 *   tsx --tsconfig tsconfig.node.json tests/e2e/fixtures/data-theme.ts <out.sopack> [id] [name] [version] [lora|newer]
 *
 * With `lora`, its headings are set in the font it brings, so a page wraps them alike on any machine. With `newer`, the release changes what a project takes from its theme as a whole (#5353): its base stylesheet (a
 * marker, NEWER_MARK), the accent's default, an added font its headings are set in, and a default motion.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { createPack } from '@catalogue/dsl';
import { builtinFont, builtinFontStack } from '@catalogue/builtin-fonts';
import { findTheme } from '@catalogue/index';
import { buildPack, writeRelease } from '../../../src/main/packs/build';
import { loadBundledPacks } from '../../../src/main/packs/installed';
import { zipEntries } from '../../../src/main/zip';
import { asManaged } from '../../unit/fixtures/managed';

const [out, id = 'studio', name = 'Studio', version = '1.0.0', look = ''] = process.argv.slice(2);
if (!out) throw new Error('Name the .sopack file to write.');
const ROOT = resolve(import.meta.dirname, '..', '..', '..');

await loadBundledPacks(ROOT);
const foundation = findTheme('foundation');
if (!foundation) throw new Error('Foundation is not committed under resources/packs.');
// Its identity and design data only: no built files, code, sample pictures or plain-HTML checks of Foundation's own.
const {
  components: _c,
  previews: _p,
  digest: _d,
  source: _s,
  fonts: _f,
  media: _m,
  signed: _g,
  firstParty: _fp,
  staticHtml: _h,
  ...meta
} = foundation;
void [_c, _p, _d, _s, _f, _m, _g, _fp, _h];
/** What a `newer` release's base stylesheet carries, so a test can tell which release a site is styled with. */
const NEWER_MARK = '/* data-theme newer release */';
const newer = look === 'newer';
const headings = newer ? 'Inter' : look === 'lora' ? 'Lora' : null;
/** Foundation's tokens, with the font the release sets its headings in, and a `newer` one's accent. */
const tokens = meta.tokens.map((t) => {
  if (t.id === 'font.display' && headings) return { ...t, value: builtinFontStack(headings) };
  return t.id === 'color.accent' && newer ? { ...t, value: '#0b6e4f' } : t;
});
const author = createPack({
  ...meta,
  tokens,
  id,
  name,
  version,
  license: 'MIT',
  description: 'A theme installed from a file in a test.',
  devOnly: undefined,
  fonts: newer ? [builtinFont('Lora'), builtinFont('Inter')] : [builtinFont('Lora')],
  pageLayouts: undefined,
  patterns: undefined,
  siteKits: undefined,
  collectionLayouts: undefined,
  defaults: newer ? { motion: { entrance: 'fade', speed: 'brisk' } } : undefined,
  ...(newer ? { baseCss: `${meta.baseCss ?? ''}\n${NEWER_MARK}\nbody { letter-spacing: 0.01em; }\n` } : {})
});
const authored = author.define(foundation.components.map((c) => author.adopt(c.kind === 'code' ? asManaged(c) : c)));
const { pack, files } = buildPack(authored, ROOT);

const work = mkdtempSync(join(tmpdir(), 'so-data-theme-'));
try {
  const dir = join(work, pack.id);
  writeRelease(dir, pack, files);
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const abs = join(e.parentPath, e.name);
      return { name: `${pack.id}/${relative(dir, abs).split('\\').join('/')}`, data: readFileSync(abs) };
    });
  writeFileSync(out, await zipEntries(entries));
  console.log(`Wrote ${out} (${pack.id} ${pack.version}, ${pack.components.length} components).`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
