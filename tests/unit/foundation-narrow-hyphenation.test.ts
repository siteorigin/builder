/**
 * A long word in a narrow box that holds a word or two (a German compound in a header submenu link or a table cell,
 * issue #2216) hyphenates where the page's language allows, as a heading's does, instead of `overflow-wrap: anywhere`
 * splitting it at whatever letter reached the edge and leaving an orphaned "g" on a line of its own.
 */
import { existsSync, readFileSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const RELEASES = ['resources/packs/foundation/pack.json', 'resources/packs-dev/foundation-alt/pack.json'];
const browserInstalled = existsSync(chromium.executablePath());

const WORDS = ['Röntgendiagnostikabteilung', 'Krankenhausaufenthaltskostenversicherung'];
/** Turns the body's emergency wrapping off, so a word can only break at a hyphen. */
const NO_EMERGENCY = 'a, td { overflow-wrap: normal; }';

const baseCss = (file: string): string => (JSON.parse(readFileSync(file, 'utf8')) as { baseCss: string }).baseCss;

describe.each(RELEASES)('%s', (file) => {
  it('hyphenates long words in navigation and table cells on the same terms as headings', () => {
    const css = baseCss(file);
    const rule = css.match(/(^|\n)nav, th, td \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toMatch(/[^-]hyphens: auto;/);
    expect(rule).toMatch(/hyphenate-limit-chars: 12 5 5;/);
  });

  it('turns it off again in WebKit, after the rule that asks for it (issue #1844)', () => {
    const css = baseCss(file);
    const rule = css.search(/(^|\n)nav, th, td \{[^}]*hyphens: auto;/);
    const webkitOnly = css.search(
      /@supports \(-webkit-hyphenate-limit-before: 5\) \{[^@]*\n {2}nav, th, td \{ -webkit-hyphens: manual; hyphens: manual; \}\s*\}/
    );
    expect(rule).toBeGreaterThanOrEqual(0);
    expect(webkitOnly).toBeGreaterThan(rule);
  });
});

describe.skipIf(!browserInstalled)('a long German word in a submenu link and a table cell', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  });
  afterAll(async () => {
    await browser?.close();
  });

  /**
   * Lays `word` out in a German submenu link and in a fixed-layout table's cell, each 180px wide, with `css` and then `extra`.
   * `index` is the first letter of `word` that starts a new line (-1 when it stays on one line), and `over` how far
   * the text reaches past the box's content edge.
   */
  type Layout = { index: number; hyphens: string; over: number };
  async function lay(css: string, word: string, extra = ''): Promise<{ link: Layout; cell: Layout }> {
    await page.setContent(
      `<!doctype html><html lang="de"><head><style>${css}</style><style>
        body { margin: 0; font-family: Arial, sans-serif; font-size: 16px; }
        ul { list-style: none; margin: 0; padding: 0; }
        a { display: block; box-sizing: border-box; width: 180px; padding: 4px 8px; }
        table { border-collapse: collapse; table-layout: fixed; width: 180px; }
        td { box-sizing: border-box; padding: 4px 8px; }
        ${extra}
      </style></head><body>
        <header><nav><ul class="so-header__sub"><li><a class="so-header__link" href="#">${word}</a></li></ul></nav></header>
        <table><tbody><tr><td>${word}</td></tr></tbody></table>
      </body></html>`
    );
    // A script string: the test files are type-checked without the DOM library.
    return page.evaluate<{ link: Layout; cell: Layout }>(`((word) => {
      const measure = (box) => {
        const text = box.firstChild;
        const lines = (i) => {
          const range = document.createRange();
          range.setStart(text, 0);
          range.setEnd(text, i + 1);
          return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
        };
        let index = -1;
        for (let i = 1; i < word.length; i++) {
          if (lines(i) > 1) {
            index = i;
            break;
          }
        }
        const range = document.createRange();
        range.selectNodeContents(box);
        const right = Math.max(...[...range.getClientRects()].map((r) => r.right));
        const style = getComputedStyle(box);
        const edge = box.getBoundingClientRect().right - parseFloat(style.paddingRight);
        return { index, hyphens: style.hyphens, over: right - edge };
      };
      return { link: measure(document.querySelector('a')), cell: measure(document.querySelector('td')) };
    })(${JSON.stringify(word)})`);
  }

  /** Whether this browser hyphenates German: with no emergency wrapping, the long word breaks only at a hyphen. */
  async function hasGermanDictionary(): Promise<boolean> {
    const probe = await lay('a, td { hyphens: auto; overflow-wrap: normal; }', WORDS[0]);
    return probe.link.index !== -1;
  }

  it.each(RELEASES)('%s asks for hyphenation in both boxes and keeps the word inside them', async (file) => {
    for (const word of WORDS) {
      const { link, cell } = await lay(baseCss(file), word);
      for (const [name, box] of Object.entries({ link, cell })) {
        expect(box.hyphens, `${name}: ${word}`).toBe('auto');
        expect(box.index, `${name}: ${word}`).toBeGreaterThan(0);
        expect(box.over, `${name}: ${word}`).toBeLessThanOrEqual(0.5);
      }
    }
  });

  it.for(RELEASES)('%s breaks each word at a hyphen, at least 5 letters from either end', async (file, { skip }) => {
    // Playwright's Chromium may ship without a German dictionary (on Linux), and then only the fallback can be seen.
    if (!(await hasGermanDictionary())) skip('this browser has no German hyphenation dictionary');
    for (const word of WORDS) {
      const { link, cell } = await lay(baseCss(file), word, NO_EMERGENCY);
      for (const [name, box] of Object.entries({ link, cell })) {
        expect(box.index, `${name}: ${word}`).toBeGreaterThanOrEqual(5);
        expect(box.index, `${name}: ${word}`).toBeLessThanOrEqual(word.length - 5);
      }
      // The same boxes without hyphenation do not break the word at all, so the breaks above were hyphens.
      const manual = await lay(baseCss(file), word, `${NO_EMERGENCY} a, td { hyphens: manual; }`);
      expect(manual.link.index, word).toBe(-1);
      expect(manual.cell.index, word).toBe(-1);
    }
  });
});
