/**
 * Beehiiv (#5778): its own subscribe form takes the sign-up, framed in the page or on the publication's subscribe page.
 * Beehiiv has given out three embed codes (https://www.beehiiv.com/support/article/12977090590487-creating-an-embedded-subscribe-form),
 * and each names one form by its ID:
 *
 * - a script, `v3/loader.js` with the form in `data-beehiiv-form`, which frames the form's page (the code it gives today);
 * - an <iframe> of the form on subscribe-forms.beehiiv.com, beside a script that sizes it;
 * - an <iframe> of the form on embeds.beehiiv.com.
 *
 * A paste is read for the form's address and nothing else: the website frames that address itself, and no script of
 * Beehiiv's is written into it. Nothing is posted to Beehiiv by the site, and no API key takes part.
 */
import type { ProviderFormNewsletterProvider } from '@shared/form-contract';

const FORMS = 'https://subscribe-forms.beehiiv.com/';
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
/** A form's own address, in each shape Beehiiv frames one at. */
const EMBED = new RegExp(
  `^https://(?:embeds\\.beehiiv\\.com/${UUID}(?:\\?slim=(?:true|false))?|subscribe-forms\\.beehiiv\\.com/(?:v3/forms/)?${UUID})$`,
  'i'
);
const FORM_ID = new RegExp(`^${UUID}$`, 'i');
/** A publication's subscribe page, on the address every publication has at beehiiv.com. */
const HOSTED = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.beehiiv\.com\/subscribe\/?$/i;
/** Beehiiv's own sites, which are no publication's. */
const NOT_PUBLICATIONS: ReadonlySet<string> = new Set([
  'www',
  'app',
  'api',
  'embeds',
  'subscribe-forms',
  'developers',
  'docs',
  'help',
  'support',
  'status',
  'mcp',
  'media'
]);
/** As much as a text setting holds, and far longer than any of the embed codes is. */
const MAX_PASTE = 2000;

/** The embed codes' elements, each with nothing but space inside it. */
const ELEMENT = /^<(script|iframe)((?:\s+[a-z-]+(?:\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))?)*)\s*>\s*<\/\1\s*>/i;
const COMMENT = /^<!--(?:(?!-->)[\s\S])*-->/;
const LOADER = `${FORMS}v3/loader.js`;
/** The scripts beside a framed form, which size it and note where the visitor came from: the form works without them. */
const BESIDE: ReadonlySet<string> = new Set([`${FORMS}embed.js`, `${FORMS}attribution.js`]);

/**
 * An element's attributes by name, or undefined when one is there twice, or makes it something other than the address
 * it names: a frame's `srcdoc` shows in place of its `src`, and an `on…` handler is code of its own.
 */
function attributesOf(source: string): Map<string, string> | undefined {
  const found = new Map<string, string>();
  for (const m of source.matchAll(/([a-z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/gi)) {
    const name = m[1].toLowerCase();
    if (found.has(name) || name === 'srcdoc' || name.startsWith('on')) return undefined;
    found.set(name, (m[2] ?? m[3] ?? '').trim());
  }
  return found;
}

/** The address of the one form an embed code names, or undefined for any other code. */
function embedCode(text: string): string | undefined {
  let rest = text;
  let address: string | undefined;
  while (rest) {
    const comment = COMMENT.exec(rest);
    const element = comment ? null : ELEMENT.exec(rest);
    const read = comment ?? element;
    if (!read) return undefined;
    if (element) {
      const attributes = attributesOf(element[2]);
      const src = attributes?.get('src');
      if (!attributes || !src) return undefined;
      const script = element[1].toLowerCase() === 'script';
      if (!script || !BESIDE.has(src)) {
        const form = attributes.get('data-beehiiv-form') ?? '';
        const named = !script ? src : src === LOADER && FORM_ID.test(form) ? `${FORMS}v3/forms/${form}` : undefined;
        if (address !== undefined || !named || !EMBED.test(named)) return undefined;
        address = named;
      }
    }
    rest = rest.slice(read[0].length).trim();
  }
  return address?.toLowerCase();
}

export const BEEHIIV: ProviderFormNewsletterProvider = {
  id: 'beehiiv',
  label: 'Beehiiv',
  setup:
    'In Beehiiv, open your subscribe form, choose Get embed code and paste the code here to show the form on your page. Or paste your publication’s subscribe page address to link to it. No API key is needed.',
  links: [{ name: 'Beehiiv', url: 'https://www.beehiiv.com/support/article/12977090590487-creating-an-embedded-subscribe-form' }],
  hosts: ['*.beehiiv.com'],
  mode: 'provider-form',
  settings: [
    {
      prop: 'beehiivForm',
      label: 'Beehiiv form',
      missing: 'Add your Beehiiv form’s embed code, or your publication’s subscribe page address.',
      invalid:
        'Paste the embed code of one Beehiiv subscribe form, unchanged, or your publication’s subscribe page at its beehiiv.com address, such as https://your-publication.beehiiv.com/subscribe. A custom domain can’t be used here.',
      // Read as the address of the form or of the subscribe page, whichever was pasted.
      read(text) {
        if (text.length > MAX_PASTE) return undefined;
        if (text.startsWith('<')) return embedCode(text);
        if (EMBED.test(text)) return text.toLowerCase();
        const publication = HOSTED.exec(text)?.[1].toLowerCase();
        return publication && !NOT_PUBLICATIONS.has(publication) ? `https://${publication}.beehiiv.com/subscribe` : undefined;
      }
    }
  ],
  form: ({ beehiivForm }) => ({ kind: EMBED.test(beehiivForm) ? 'embed' : 'hosted', url: beehiivForm }),
  confirmsDelivery: false
};
