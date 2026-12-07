// Design capture for README.md as GitHub shows it: the text rendered by GitHub's own Markdown API (`gh api /markdown`)
// in GitHub's Markdown styles, at the width of a repository's front page, in light and dark. Opt-in only, never part
// of `npm run test:e2e`; needs an authenticated `gh` and network:
//
//   DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] [DESIGN_README_ROOT=/abs/checkout] node tests/e2e/design/readme-page.mjs
//
// Writes `readme-full--{theme}.png` (the whole page) and `readme-{n}--{theme}.png` (one screen at a time, 1280x900,
// the way a visitor scrolls it). Images load from the working tree, so retaken screenshots show before they are
// committed. Mermaid diagrams are drawn in the page with Mermaid itself, as GitHub draws them in the browser.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('README page capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
// DESIGN_README_ROOT renders another checkout's README with its own images, such as the base branch's for a comparison.
const ROOT = process.env.DESIGN_README_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'readme-page');
mkdirSync(OUT, { recursive: true });

const html = execFileSync(
  'gh',
  ['api', '/markdown', '-f', 'mode=gfm', '-f', 'context=siteorigin/builder', '-F', `text=@${join(ROOT, 'README.md')}`],
  { encoding: 'utf8', maxBuffer: 1 << 26 }
);
// GitHub's Markdown styles, from the github-markdown-css package when it is installed, else its published copy.
let css;
try {
  css = readFileSync(createRequire(import.meta.url).resolve('github-markdown-css/github-markdown.css'), 'utf8');
} catch {
  css = await (await fetch('https://cdn.jsdelivr.net/npm/github-markdown-css@5/github-markdown.css')).text();
}
const page = `<!doctype html><html><head><meta charset="utf-8"><base href="${pathToFileURL(ROOT + '/').href}">
<style>${css}
body { margin: 0; background: var(--bgColor-default, #fff); }
@media (prefers-color-scheme: dark) { body { background: #0d1117; } }
section[data-type="mermaid"] { margin-bottom: 16px; text-align: center; }
.frame { box-sizing: border-box; width: 1012px; margin: 24px auto; padding: 32px; border: 1px solid #d1d9e0; border-radius: 6px; }
@media (prefers-color-scheme: dark) { .frame { border-color: #3d444d; } }
</style></head><body><div class="frame"><article class="markdown-body">${html}</article></div>
<script type="module">
  import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
  for (const section of document.querySelectorAll('section[data-type="mermaid"]')) {
    const pre = document.createElement('pre');
    pre.className = 'mermaid';
    pre.textContent = section.querySelector('[data-plain]').getAttribute('data-plain');
    section.replaceChildren(pre);
  }
  mermaid.initialize({ startOnLoad: false, theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default' });
  await mermaid.run();
  document.body.dataset.mermaid = 'drawn';
</script></body></html>`;
const file = join(OUT, 'readme.html');
writeFileSync(file, page);

const browser = await chromium.launch();
for (const theme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, colorScheme: theme });
  const tab = await ctx.newPage();
  await tab.goto(pathToFileURL(file).href);
  await tab.waitForLoadState('networkidle');
  if (html.includes('data-type="mermaid"')) await tab.waitForSelector('body[data-mermaid="drawn"]', { timeout: 30000 });
  const broken = await tab.evaluate(() =>
    [...document.images].filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute('src'))
  );
  if (broken.length) throw new Error(`images did not load: ${broken.join(', ')}`);
  await tab.screenshot({ path: join(OUT, `readme-full--${theme}.png`), fullPage: true });
  const height = await tab.evaluate(() => document.documentElement.scrollHeight);
  for (let n = 0, y = 0; y < height; n++, y += 900) {
    await tab.evaluate((top) => scrollTo(0, top), y);
    await tab.waitForTimeout(100);
    await tab.screenshot({ path: join(OUT, `readme-${String(n + 1).padStart(2, '0')}--${theme}.png`) });
  }
  console.log(`${theme}: ${Math.ceil(height / 900)} screens`);
  await ctx.close();
}
await browser.close();
console.log('wrote', OUT);
