/**
 * The export's rich-text runtime, which the theme's forms import for their privacy notice, for the tests that build a
 * form by hand: RichText.svelte and the Link and Image components it draws with, compiled as the form is.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from 'svelte/compiler';
import { RUNTIME_DIR } from '@generator/index';

const RICH_RUNTIME = ['RichText.svelte', 'Link.svelte', 'Image.svelte'];

/** The `$app/paths` the rich-text runtime reads besides `resolve`: a file's address. */
export const ASSET_STUB = 'export const asset = (path) => path;';

/** The runtime as modules for a browser bundle, by the specifiers the form and RichText.svelte import them with. */
export function clientRichRuntime(files: Map<string, string>): Record<string, string> {
  const compiled = (name: string) => compile(files.get(`${RUNTIME_DIR}/${name}`)!, { filename: name, generate: 'client', css: 'injected', runes: true }).js.code;
  return { '../runtime/RichText.svelte': compiled('RichText.svelte'), './Link.svelte': compiled('Link.svelte'), './Image.svelte': compiled('Image.svelte') };
}

/**
 * The runtime rendered on the server, written to `<dir>/runtime/` beside the form, its `$app/paths` imports pointed at
 * `pathsFile`, and `$app/navigation`, whose `afterNavigate` the server never calls. Returns the form's compiled code
 * with its imports of RichText.svelte and `$app/navigation` pointed at the written modules.
 */
export function writeServerRichRuntime(dir: string, files: Map<string, string>, pathsFile: string): (formCode: string) => string {
  for (const name of RICH_RUNTIME) {
    const code = compile(files.get(`${RUNTIME_DIR}/${name}`)!, { filename: name, generate: 'server', runes: true }).js.code;
    writeFileSync(join(dir, 'runtime', `${name}.js`), code.replace(/(["'])\$app\/paths\1/g, JSON.stringify(pathsFile)).replace(/(["'])\.\/(Link|Image)\.svelte\1/g, "'./$2.svelte.js'"));
  }
  const navigation = join(dir, 'app-navigation.js');
  writeFileSync(navigation, 'export const afterNavigate = () => {};\n');
  return (formCode) => formCode.replace(/(["'])\.\.\/runtime\/RichText\.svelte\1/g, "'../runtime/RichText.svelte.js'").replace(/(["'])\$app\/navigation\1/g, JSON.stringify(navigation));
}

/** `$app/navigation` for a browser bundle without a router: no page is ever arrived on after the first. */
export const AFTER_NAVIGATE_STUB = 'export const afterNavigate = () => {};';
