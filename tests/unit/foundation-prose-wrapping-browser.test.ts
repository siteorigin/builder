/**
 * Clock ranges inside right-to-left prose, and long email addresses in phone-width cards, in a real browser (#3184).
 *
 * A range such as "16:30–17:30" has no letters of its own, so inside Arabic text the Unicode bidi rules lay its two times
 * out right to left: the end time shows first. Foundation's card text and the rich text helper show it as written,
 * start time first, in Western or Arabic-Indic digits alike, without adding anything to the text itself.
 *
 * An email address in a contact card at phone width is one long word; the page's `overflow-wrap: anywhere` used to
 * break it wherever the line ran out, stranding part of its top-level domain (".exam" / "ple"). It now breaks only
 * after its "@" or before a dot. The exported Home page is rendered on the server as the static site ships it.
 */
import { existsSync } from 'node:fs';
import { chromium, webkit, type Browser, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { STYLES_DIR, generateProject } from '@generator/index';
import { removeRendered, serverHtml } from './generated-site';
import { scopedStyles } from './fixtures/split-layout-styles';
import { routeCss } from './fixtures/route-css';

const ORIGIN = 'https://prose-wrapping.test';
const WESTERN = '16:30–17:30';
const ARABIC_INDIC = '١٦:٣٠–١٧:٣٠';
const SPACED = '09:00 - 10:15';
/** "م" (evening) written onto the end time, as Arabic often has it. */
const EVENING = '٤:٣٠–٥:٣٠';
const RANGES = [WESTERN, ARABIC_INDIC, SPACED, EVENING];
/** Each range inside Arabic prose, in a card description and in rich text alike. */
const PROSE = [
  `ورشة الخزف من ${WESTERN} في القاعة الكبرى`,
  `ورشة الخزف من ${ARABIC_INDIC} في القاعة الكبرى`,
  `ورشة الخزف من ${SPACED} في القاعة الكبرى`,
  `ورشة الخزف من ${EVENING}م في القاعة الكبرى`
];
const EMAIL = 'reservations@studio.commonground.example';
const PARTS = ['reservations@', 'studio', '.commonground', '.example'];

function withHome(nodes: (s: ProjectState) => InstanceNode[]): Map<string, string> {
  const s = createStarterState('business', 'Common Ground', false);
  const home = s.pages[s.site.homePageId];
  const placed = nodes(s);
  for (const n of placed) home.nodes[n.id] = n;
  home.rootIds = placed.map((n) => n.id);
  return generateProject(s);
}

function proseSite(): Map<string, string> {
  return withHome((s) => [
    makeInstance(s.components[installComponent(s, 'features.grid')], {
      heading: 'البرنامج',
      items: PROSE.map((description, i) => ({ id: `card_${i}`, icon: 'clock', title: 'ورشة', description }))
    }),
    makeInstance(s.components[installComponent(s, 'content.text')], {
      heading: 'المواعيد',
      body: PROSE.map((text) => ({ type: 'p', spans: [{ text }] }))
    })
  ]);
}

function contactSite(): Map<string, string> {
  return withHome((s) => [
    makeInstance(s.components[installComponent(s, 'contact.details')], {
      heading: 'Get in touch',
      items: [{ id: 'email', icon: 'mail', label: 'Email', value: EMAIL, link: { type: 'email', target: EMAIL } }]
    })
  ]);
}

async function pageHtml(files: Map<string, string>, lang: string, dir: string): Promise<string> {
  const { css, ssr } = scopedStyles(files, files, await serverHtml(files, 'prose-wrapping-'));
  const styles = [
    ...[...['tokens', 'theme', 'components', 'site'].map((f) => files.get(`${STYLES_DIR}/${f}.css`) ?? ''), routeCss(files)],
    css
  ].join('\n');
  return `<!doctype html><html lang="${lang}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style></head><body><div id="app">${ssr}</div></body></html>`;
}

interface CharBox {
  ch: string;
  x: number;
  top: number;
}

/** Each element's text, and its characters in text order with where each one paints. */
async function readChars(page: Page, selector: string): Promise<Array<{ text: string; chars: CharBox[] }>> {
  return (await page.evaluate(`(() => {
    return [...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => {
      const chars = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        for (let i = 0; i < n.data.length; i++) {
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          chars.push({ ch: n.data[i], x: r.left + r.width / 2, top: Math.round(r.top) });
        }
      }
      return { text: el.textContent, chars };
    });
  })()`)) as Array<{ text: string; chars: CharBox[] }>;
}

/** The range's characters (spaces aside) in the order they paint, left to right. */
function paintedRange(chars: CharBox[], text: string, range: string): string {
  const at = text.indexOf(range);
  const own = chars.slice(at, at + range.length).filter((c) => !/\s/.test(c.ch));
  return own
    .sort((a, b) => a.x - b.x)
    .map((c) => c.ch)
    .join('');
}

const ENGINES: Array<[string, BrowserType]> = [
  ['chromium', chromium],
  ['webkit', webkit]
];

afterAll(removeRendered);

describe.each(ENGINES)('Foundation prose in %s (#3184)', (_name, engine) => {
  const installed = existsSync(engine.executablePath());
  let browser: Browser;
  let prose = '';
  let contact = '';

  beforeAll(async () => {
    if (!installed) return;
    prose = await pageHtml(proseSite(), 'ar', 'rtl');
    contact = await pageHtml(contactSite(), 'en', 'ltr');
    browser = await engine.launch({ headless: true, timeout: 30_000 });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  async function open(body: string, width: number): Promise<Page> {
    const page = await browser.newPage({ viewport: { width, height: 1600 } });
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body }));
    await page.goto(`${ORIGIN}/`);
    return page;
  }

  it.runIf(installed)(
    'shows a clock range inside Arabic card text and rich text start time first, its text unchanged',
    async () => {
      const page = await open(prose, 1280);
      try {
        const blocks = [...(await readChars(page, '.features__text')), ...(await readChars(page, '.so-rich p'))];
        expect(blocks).toHaveLength(PROSE.length * 2);
        for (const [i, block] of blocks.entries()) {
          const written = PROSE[i % PROSE.length];
          const range = RANGES[i % PROSE.length];
          // Nothing is added to the words a visitor copies or a screen reader reads.
          expect(block.text).toBe(written);
          expect(paintedRange(block.chars, block.text, range), written).toBe(range.replace(/\s/g, ''));
        }
      } finally {
        await page.close();
      }
    },
    60_000
  );

  it.runIf(installed)(
    'breaks a long email address in a phone-width contact card only after its "@" or before a dot',
    async () => {
      const page = await open(contact, 390);
      try {
        const [value] = await readChars(page, '.contact__value');
        expect(value.text).toBe(EMAIL);
        expect(await page.locator('.contact__value').getAttribute('href')).toBe(`mailto:${EMAIL}`);
        const tops = [...new Set(value.chars.map((c) => c.top))].sort((a, b) => a - b);
        const lines = tops.map((top) =>
          value.chars
            .filter((c) => c.top === top)
            .map((c) => c.ch)
            .join('')
        );
        // The address is too long for the card's line, so it does break.
        expect(lines.length).toBeGreaterThan(1);
        // Each line is whole parts of the address: none ends inside the name, the domain or ".example".
        for (const line of lines) {
          let rest = line;
          for (const part of PARTS) if (rest.startsWith(part)) rest = rest.slice(part.length);
          expect(rest, `line "${line}" of ${JSON.stringify(lines)}`).toBe('');
        }
        // And it stays inside its card.
        const inside = await page.evaluate(`(() => {
          const card = document.querySelector('.contact__method').getBoundingClientRect();
          const words = document.createRange();
          words.selectNodeContents(document.querySelector('.contact__value'));
          const r = words.getBoundingClientRect();
          return r.left >= card.left - 0.5 && r.right <= card.right + 0.5;
        })()`);
        expect(inside).toBe(true);
      } finally {
        await page.close();
      }
    },
    60_000
  );
});
