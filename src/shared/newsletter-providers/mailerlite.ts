/**
 * MailerLite (#5777): its own embedded form takes the sign-up, through either of the ways MailerLite documents
 * (https://www.mailerlite.com/help/how-to-add-a-form-to-your-website):
 *
 * - the form's two JavaScript snippets, MailerLite Universal and the form's own container, pasted together. They are
 *   read for the account and the form they name and never run: the published website adds MailerLite's script and the
 *   container itself (generator/newsletter.ts);
 * - the form's Share URL, a page of MailerLite's that the form's button links to.
 *
 * Nothing is posted to MailerLite by the site, and no API key takes part.
 */
import type { ProviderFormNewsletterProvider } from '@shared/form-contract';

/** The script MailerLite's snippet loads. */
const UNIVERSAL = 'https://assets.mailerlite.com/js/universal.js';
/** A form's Share URL: its account's and its own numbers. */
const SHARE = /^https:\/\/dashboard\.mailerlite\.com\/forms\/(\d{1,20})\/(\d{1,30})\/share\/?$/;
/** Far longer than the two snippets are. */
const MAX_PASTE = 4096;

/** One of the paste's elements, with nothing but space between them. */
const SCRIPT = /^<script(?:\s+type=(?:"text\/javascript"|'text\/javascript'))?\s*>([^<]*)<\/script\s*>/i;
const CONTAINER = /^<div((?:\s+[a-z-]+=(?:"[^"<>]*"|'[^'<>]*'))+)\s*>\s*<\/div\s*>/i;
const COMMENT = /^<!--\s*(?:End )?MailerLite Universal\s*-->/i;

/** MailerLite Universal's code up to the account's number, without its spaces, which a paste can lose. */
const LOADER =
  '(function(w,d,e,u,f,l,n){w[f]=w[f]||function(){(w[f].q=w[f].q||[]).push(arguments);},l=d.createElement(e),l.async=1,l.src=u,' +
  `n=d.getElementsByTagName(e)[0],n.parentNode.insertBefore(l,n);})(window,document,'script','${UNIVERSAL}','ml');ml('account','`;

/** The account MailerLite Universal names, when the script is that snippet and nothing more. */
function accountOf(code: string): string | undefined {
  // Read as it is written: a number with a space in it is none.
  if (!/(['"])account\1\s*,\s*(['"])\d+\2\s*\)\s*;?\s*$/.test(code)) return undefined;
  const bare = code.replace(/\s+/g, '').replace(/"/g, "'");
  return bare.startsWith(LOADER) ? /^(\d{1,20})'\);?$/.exec(bare.slice(LOADER.length))?.[1] : undefined;
}

/** The form a container names: an `ml-embedded` element with its `data-form` and nothing else of its own. */
function formOf(attributes: string): string | undefined {
  const found = new Map<string, string>();
  for (const m of attributes.matchAll(/([a-z-]+)=(?:"([^"]*)"|'([^']*)')/gi)) {
    const name = m[1].toLowerCase();
    if (found.has(name) || (name !== 'class' && name !== 'data-form')) return undefined;
    found.set(name, (m[2] ?? m[3]).trim());
  }
  const form = found.get('data-form') ?? '';
  return found.get('class') === 'ml-embedded' && /^[A-Za-z0-9]{1,40}$/.test(form) ? form : undefined;
}

/** The account and form the two snippets name, in either order, or undefined for any other code. */
function snippets(text: string): { account: string; form: string } | undefined {
  let rest = text.trim();
  let account: string | undefined;
  let form: string | undefined;
  while (rest) {
    const comment = COMMENT.exec(rest);
    const script = comment ? null : SCRIPT.exec(rest);
    const container = comment || script ? null : CONTAINER.exec(rest);
    const read = comment ?? script ?? container;
    if (!read) return undefined;
    if (script) {
      if (account !== undefined || (account = accountOf(script[1])) === undefined) return undefined;
    } else if (container && (form !== undefined || (form = formOf(container[1])) === undefined)) return undefined;
    rest = rest.slice(read[0].length).trim();
  }
  return account !== undefined && form !== undefined ? { account, form } : undefined;
}

export const MAILERLITE: ProviderFormNewsletterProvider = {
  id: 'mailerlite',
  label: 'MailerLite',
  setup:
    'In MailerLite, open your embedded form’s Overview and copy both JavaScript snippets, MailerLite Universal and the form’s own, and paste them here one after the other to show the form on your page. Or paste its Share URL to link to it. No API key is needed.',
  links: [{ name: 'MailerLite', url: 'https://www.mailerlite.com/help/how-to-add-a-form-to-your-website' }],
  hosts: ['assets.mailerlite.com', 'dashboard.mailerlite.com'],
  mode: 'provider-form',
  settings: [
    {
      prop: 'mailerliteForm',
      label: 'MailerLite form',
      missing: 'Add your MailerLite form’s two JavaScript snippets, or its Share URL.',
      invalid:
        "Paste both JavaScript snippets from your embedded form’s Overview in MailerLite, unchanged (the one with “ml('account', …)” and the one with “ml-embedded”), or its Share URL, which starts with https://dashboard.mailerlite.com/forms/.",
      // Read as `account/form` from the snippets, or the Share URL as it is.
      read(text) {
        if (text.length > MAX_PASTE) return undefined;
        const share = SHARE.exec(text);
        if (share) return `https://dashboard.mailerlite.com/forms/${share[1]}/${share[2]}/share`;
        const found = snippets(text);
        return found && `${found.account}/${found.form}`;
      }
    }
  ],
  form({ mailerliteForm }) {
    if (mailerliteForm.startsWith('https:')) return { kind: 'hosted', url: mailerliteForm };
    const [account, form] = mailerliteForm.split('/');
    return { kind: 'script', url: UNIVERSAL, data: { account, form } };
  },
  confirmsDelivery: false
};
