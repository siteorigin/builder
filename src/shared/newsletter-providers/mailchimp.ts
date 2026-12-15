/**
 * Mailchimp (#5794): a Signup form posts to the audience's subscribe address as a plain HTML form, as Mailchimp's own
 * embedded form does (https://mailchimp.com/help/add-a-signup-form-to-your-website/), with its hidden anti-bot input.
 * Mailchimp's own page answers the visitor, so the site never learns whether it took the sign-up. No API key takes part.
 */
import type { PostingNewsletterProvider } from '@shared/form-contract';
import { embedFormAction } from '@shared/newsletter-providers/embed-code';

/**
 * A subscribe address: on list-manage.com, under a data centre (`us21`) with or without the account's own domain before
 * it, at the path an embedded form posts to. Read as text, so a lookalike host, a name or a port is never taken.
 */
const SUBSCRIBE = /^https:\/\/((?:[a-z0-9-]+\.)*[a-z]{2}\d+\.list-manage\.com)\/subscribe\/post\?([^\s#]+)$/i;
/** The account's, the audience's and the form's IDs. */
const ID = /^[a-z0-9]+$/i;

/** A subscribe address as the form posts to it, with its IDs and Mailchimp's `SIGNUP` location tag, or undefined. */
function subscribeAddress(text: string): string | undefined {
  // Copied out of the code, the address has its `&` written as an entity.
  const found = SUBSCRIBE.exec(text.replace(/&(?:amp|#38|#x26);/gi, '&'));
  if (!found) return undefined;
  const query = new URLSearchParams(found[2]);
  const [u, id, form, signup] = ['u', 'id', 'f_id', 'SIGNUP'].map((name) => {
    const all = query.getAll(name);
    return all.length > 1 ? null : (all[0] ?? '');
  });
  if (!u || !id || form === null || signup === null || !ID.test(u) || !ID.test(id) || (form && !ID.test(form))) return undefined;
  return `https://${found[1].toLowerCase()}/subscribe/post?u=${u}&id=${id}${form ? `&f_id=${form}` : ''}${signup ? `&SIGNUP=${encodeURIComponent(signup)}` : ''}`;
}

/** Where pasted embed code posts to, or undefined for text that is not embed code, or code that posts elsewhere. */
function fromEmbedCode(text: string): string | undefined {
  if (!text.startsWith('<')) return undefined;
  const action = embedFormAction(text);
  // Mailchimp's older code leaves the scheme to the page.
  return action === undefined ? undefined : subscribeAddress(action.replace(/^\/\//, 'https://'));
}

export const MAILCHIMP: PostingNewsletterProvider = {
  id: 'mailchimp',
  label: 'Mailchimp',
  setup:
    'Paste your Mailchimp embedded form code, or the address it posts to. Sign-ups go straight to your audience, with no API key. This covers audiences that ask for an email address, or an email address with a first and last name (add fields called First name and Last name, sent as Mailchimp’s standard FNAME and LNAME). Make any other field your audience requires optional in Mailchimp.',
  links: [{ name: 'Mailchimp', url: 'https://mailchimp.com/help/add-a-signup-form-to-your-website/' }],
  hosts: ['*.list-manage.com'],
  mode: 'native-post',
  settings: [
    {
      prop: 'mailchimpAction',
      label: 'Mailchimp form',
      missing: 'Add your Mailchimp form: its embedded form code, or the address it posts to.',
      invalid:
        'Use your Mailchimp embedded form code, or the address it posts to, such as https://example.us21.list-manage.com/subscribe/post?u=…&id=….',
      read: (text) => (text.startsWith('<') ? fromEmbedCode(text) : subscribeAddress(text)),
      fromEmbedCode
    }
  ],
  action: (values) => values.mailchimpAction,
  // A form's field names are sent in lowercase, and Mailchimp's merge tags are written in capitals.
  fields: {
    email: 'EMAIL',
    name: 'FNAME',
    others: { fname: 'FNAME', 'first-name': 'FNAME', lname: 'LNAME', 'last-name': 'LNAME' }
  },
  // The input Mailchimp's code hides from people: a robot fills it in, so it is sent empty.
  hidden: (values) => {
    const query = new URL(values.mailchimpAction).searchParams;
    return { [`b_${query.get('u')}_${query.get('id')}`]: '' };
  },
  confirmsDelivery: false
};
