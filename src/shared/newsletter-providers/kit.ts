/**
 * Kit, formerly ConvertKit (#5793): a Signup form posts to its Kit form's subscription address as a plain HTML form,
 * as Kit's own HTML embed does (https://help.kit.com/en/articles/4009572-form-embedding-basics). Kit's own page answers
 * the visitor, so the site never learns whether it took the sign-up. No API key takes part.
 */
import type { PostingNewsletterProvider } from '@shared/form-contract';

/** A form's numeric ID, on its own. */
const FORM_ID = /^[1-9]\d*$/;
/** A form's subscription address, on Kit's host or the one it had as ConvertKit. */
const SUBSCRIPTIONS = /^https:\/\/(app\.(?:kit|convertkit)\.com)\/forms\/([1-9]\d*)\/subscriptions\/?$/;
/** A tag's attributes, a `>` inside a quoted value included. An unclosed tag ends at the next `<`, so a paste is read fast. */
const ATTRIBUTES = String.raw`((?:[^<>"']|"[^"]*"|'[^']*')*)`;
/**
 * Embed code, read a piece at a time: a comment, an element whose text is not markup (a script, a style), or an opening
 * or closing tag, so a form only written inside one of the first two, or inside another tag's attribute, is none.
 */
const PIECE = new RegExp(
  String.raw`<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title)(?=[\s/>])${ATTRIBUTES}>[\s\S]*?(?:</\1(?=[\s/>])[^>]*>|$)|<(/?[a-z][^\s/<>]*)(?![^\s/<>])${ATTRIBUTES}>`,
  'gi'
);
/** One attribute of a tag: its name, and its value however it is quoted. */
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const addressOf = (host: string, id: string): string => `https://${host}/forms/${id}/subscriptions`;

/** A subscription address as the form posts to it, or undefined for any other. */
function subscriptionAddress(text: string): string | undefined {
  const found = SUBSCRIPTIONS.exec(text);
  return found ? addressOf(found[1], found[2]) : undefined;
}

/** Where the one form in pasted embed code posts to, or undefined: no form, several, or one that posts elsewhere. */
function embedAddress(html: string): string | undefined {
  const tags = [...html.matchAll(PIECE)].filter((piece) => piece[3]);
  // A button's `formaction` would post somewhere else, and a form in a `<template>` is not on the page.
  if (tags.some((tag) => tag[3].toLowerCase() === 'template' || /(?:^|[\s/"'])formaction\b/i.test(tag[4]))) return undefined;
  const forms = tags.filter((tag) => tag[3].toLowerCase() === 'form');
  if (forms.length !== 1) return undefined;
  // The first `action`, as a browser reads a tag that says it twice.
  const action = [...forms[0][4].matchAll(ATTRIBUTE)].find((a) => a[1].toLowerCase() === 'action');
  return action ? subscriptionAddress((action[2] ?? action[3] ?? action[4] ?? '').trim()) : undefined;
}

/** Where pasted embed code posts to, or undefined for text that is not embed code, or code that posts elsewhere. */
const fromEmbedCode = (text: string): string | undefined => (text.startsWith('<') ? embedAddress(text) : undefined);

export const KIT: PostingNewsletterProvider = {
  id: 'kit',
  label: 'Kit',
  setup:
    'Paste your Kit form’s HTML embed code, the address it posts to, or its form ID. Sign-ups go straight to Kit, with no API key. Kit gets the email address, and a Name field as the first name, so make anything else your Kit form requires optional, the first name too if this form has no Name field.',
  links: [{ name: 'Kit', url: 'https://kit.com' }],
  hosts: ['app.kit.com', 'app.convertkit.com'],
  mode: 'native-post',
  settings: [
    {
      prop: 'kitForm',
      label: 'Kit form',
      missing: 'Add your Kit form: its HTML embed code, the address it posts to, or its form ID.',
      invalid:
        'Use your Kit form’s HTML embed code, its numeric form ID, or the address it posts to, such as https://app.kit.com/forms/1234567/subscriptions.',
      read(text) {
        if (FORM_ID.test(text)) return addressOf('app.kit.com', text);
        return text.startsWith('<') ? fromEmbedCode(text) : subscriptionAddress(text);
      },
      fromEmbedCode
    }
  ],
  action: (values) => values.kitForm,
  fields: { email: 'email_address', name: 'fields[first_name]' },
  confirmsDelivery: false
};
