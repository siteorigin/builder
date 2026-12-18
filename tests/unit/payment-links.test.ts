/**
 * Hosted payment links (#5508): a button that hands the visitor to a provider's checkout page, validated by provider,
 * rendered as a plain anchor with its price label, and flagged before publishing while it is a stand-in or a test link.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { createRawSnippet, type Component } from 'svelte';
import { z } from 'zod';
import type { LinkNode, LinkValue, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { OPERATION_SCHEMAS, validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { PAYMENT_LINK_CODE, paymentLinkDiagnostics, validateState } from '@pipeline/validate';
import { generateProject, pageFile } from '@generator/index';
import { linkSvelte } from '@generator/runtime-files';
import { unlinkedButtons } from '@generator/checks';
import { resolveLink } from '@generator/resolve';
import { normalizeLink, normalizeRichText } from '@engine/values';
import { checkPaymentLink, paymentLinkCaution, paymentLinkProblem, providerList } from '@shared/payment-links';
import { publishChecksText } from '@shared/export-summary';
import { isRuleOff } from '@shared/health-rules';

/* eslint-disable @typescript-eslint/no-explicit-any -- the renderer's readiness is loaded untyped, as other node tests load it, so its DOM types stay out of this project. */
const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const fresh = () => createStarterState('business', 'Test Studio', false);
const homeOf = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const STRIPE = 'https://buy.stripe.com/9AQ5mN1gH2aB3cD4eF';
// A checkout link's secret as Polar makes one: `polar_cl_` and 43 letters and digits.
const POLAR_SECRET = 'polar_cl_Xk3pQ9vRt2LmN8sWb4HcY6dJf1GaZe7TuKo5Bn0Ui3M';
// Paddle's documented examples: a hosted checkout's ID, and the IDs of two prices and a transaction to open it with.
const PADDLE_ID = 'hsc_01jt8s46kx4nv91002z7vy4ecj_1as3scas9cascascasasx23dsa3asd2a';
const PADDLE_PRICE = 'pri_01h1vjg3sqjj1y9tvazkdqe5vt';
const PADDLE_PRICE_2 = 'pri_01hv0vax6rv18t4tamj848ne4d';
const PADDLE_TXN = 'txn_01gp3z8cfkqgdq07hcr3ja0q95';
const PADDLE = `https://pay.paddle.io/checkout/${PADDLE_ID}`;

/** The Business starter with a "Pay deposit" button on Home linked to `link`. */
function withButton(link: unknown): ProjectState {
  const s = fresh();
  const placed = run(s, {
    type: 'node.insert',
    owner: homeOf(s),
    primitive: 'button',
    newNodeId: 'n_pay',
    text: 'Pay deposit'
  } as EditOperation);
  return run(placed, { type: 'node.setContent', owner: homeOf(s), nodeId: 'n_pay', field: 'link', value: link } as EditOperation);
}
const button = (s: ProjectState) => s.pages[s.site.homePageId].nodes.n_pay as LinkNode;
/** The same project with the button's stored link swapped by hand, as a hand edit or a theme's default leaves it. */
const handEdited = (s: ProjectState, link: LinkValue): ProjectState => {
  const home = s.pages[s.site.homePageId];
  return {
    ...s,
    pages: { ...s.pages, [home.id]: { ...home, nodes: { ...home.nodes, n_pay: { ...button(s), link } as LinkNode } } }
  };
};

const CREEM_ID = 'prod_7CIbZEZnRC5DWibmoOboOu';

describe('which addresses are checkout links', () => {
  it.each([
    ['stripe', 'https://buy.stripe.com/9AQ5mN1gH2aB3cD4eF'],
    ['stripe', 'https://donate.stripe.com/14k3cd8Ef0'],
    ['stripe', 'https://book.stripe.com/aEU5kF2g'],
    ['paypal', 'https://www.paypal.com/ncp/payment/ABCD1234EFGH5'],
    ['paypal', 'https://www.paypal.com/invoice/p/#INV2-ABCD-EFGH-IJKL-MNOP'],
    ['paypal', 'https://paypal.me/riversidestudio/50USD'],
    ['paypal', 'https://www.paypal.com/paypalme/riversidestudio'],
    ['paypal', 'https://www.paypal.com/invoice/payerView/details/INV2-ABCD-EFGH'],
    ['paypal', 'https://www.paypal.com/donate/?hosted_button_id=AB12CD34EF56G'],
    ['paypal', 'https://www.paypal.com/cgi-bin/webscr?cmd=_s-xclick&hosted_button_id=AB12CD34EF56G'],
    ['paypal', 'https://www.paypal.com/cgi-bin/webscr?cmd=_donations&business=studio%40riverside.test&currency_code=USD'],
    ['paypal', 'https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=ABCDEF1234567&amount=50'],
    ['square', 'https://square.link/u/AbCdEf12'],
    ['square', 'https://checkout.square.site/merchant/ML123/checkout/ABC123'],
    ['square', 'https://squareup.com/pay-invoice/inv_0123abc'],
    ['gumroad', 'https://riverside.gumroad.com/l/field-guide?wanted=true'],
    ['gumroad', 'https://gumroad.com/l/field-guide'],
    ['gumroad', 'https://gum.co/fieldguide'],
    ['gumroad', 'https://riverside.gumroad.com/l/your-guide'],
    ['kofi', 'https://ko-fi.com/riversidestudio'],
    ['kofi', 'https://www.ko-fi.com/riversidestudio/'],
    ['kofi', 'https://ko-fi.com/riversidestudio/shop'],
    ['kofi', 'https://ko-fi.com/riversidestudio/shop/prints'],
    ['kofi', 'https://ko-fi.com/riversidestudio/commissions'],
    ['kofi', 'https://ko-fi.com/riversidestudio/tiers'],
    ['kofi', 'https://ko-fi.com/s/103a137148'],
    ['kofi', 'https://ko-fi.com/c/3a952ae5bb'],
    ['kofi', 'https://ko-fi.com/summary/1ba09790-2552-449c-b4ef-0c2ca7ddbbb2'],
    ['buymeacoffee', 'https://buymeacoffee.com/riversidestudio'],
    ['buymeacoffee', 'https://www.buymeacoffee.com/riversidestudio'],
    ['buymeacoffee', 'https://buymeacoffee.com/riversidestudio/e/26895'],
    ['buymeacoffee', 'https://www.buymeacoffee.com/riversidestudio/e/75725'],
    ['buymeacoffee', 'https://buymeacoffee.com/riversidestudio/extras'],
    ['buymeacoffee', 'https://buymeacoffee.com/riversidestudio/membership'],
    ['buymeacoffee', 'https://buymeacoffee.com/riversidestudio/commissions'],
    ['buymeacoffee', 'https://bmc.link/riversidestudio'],
    ['buymeacoffee', 'https://coff.ee/riversidestudio'],
    // Names that look like a site's own pages but are creators' there.
    ['buymeacoffee', 'https://buymeacoffee.com/studio'],
    ['buymeacoffee', 'https://buymeacoffee.com/features'],
    ['gumroad', 'https://riverside.gumroad.com/l/your-landing-page'],
    ['polar', `https://buy.polar.sh/${POLAR_SECRET}`],
    ['polar', `https://buy.polar.sh/${POLAR_SECRET}?theme=dark&reference_id=spring`],
    ['polar', `https://api.polar.sh/v1/checkout-links/${POLAR_SECRET}/redirect`],
    ['polar', `HTTPS://BUY.POLAR.SH/${POLAR_SECRET}/`],
    // A link made before Polar's secrets took a checksum: URL-safe base64, `-` and `_` included.
    ['polar', 'https://buy.polar.sh/polar_cl_q-7Hn_2LxVb9KpR4tYc-8WmE1sDf_6GjZa3NuQo0Ti5'],
    ['paddle', PADDLE],
    ['paddle', `${PADDLE}?price_id=${PADDLE_PRICE}`],
    ['paddle', `${PADDLE}?price_id=${PADDLE_PRICE},${PADDLE_PRICE_2}`],
    ['paddle', `${PADDLE}?price_id=${PADDLE_PRICE}%2C${PADDLE_PRICE_2}`],
    ['paddle', `${PADDLE}?price_id=${PADDLE_PRICE}&user_email=sam%40example.com`],
    ['paddle', `${PADDLE}?price_id=${PADDLE_PRICE}&discount_code=BF20OFF`],
    ['paddle', `${PADDLE}?price_id=${PADDLE_PRICE}&variant=express`],
    ['paddle', `${PADDLE}?transaction_id=${PADDLE_TXN}&locale=pt-BR&theme=dark`],
    ['paddle', `${PADDLE}?discount_id=dsc_01gtf15svsqzgp9325ss4ebmwt&paddle_customer_id=ctm_01gm82kny0ad1tk358gxmsq87m`],
    ['paddle', `HTTPS://PAY.PADDLE.IO/checkout/${PADDLE_ID}/`],
    // The rest of the query Paddle documents, and a key with capitals: its form isn't given.
    ['paddle', `${PADDLE}?country_code=US&postal_code=10021&app_user_id=u42&allowed_payment_methods=card,paypal&show_add_tax_id=false`],
    ['paddle', 'https://pay.paddle.io/checkout/hsc_01jt8s46kx4nv91002z7vy4ecj_1As3sCas9c'],
    // A seller's own subdomain, as Paddle's guide gives it.
    ['paddle', `https://aeroedit.paddle.io/pay/${PADDLE_ID}`],
    ['paddle', `https://aeroedit.paddle.io/pay/${PADDLE_ID}?price_id=${PADDLE_PRICE}`],
    // Patreon's checkout of one tier: its current address, the older join form and the legacy pledge link.
    ['patreon', 'https://www.patreon.com/checkout/riversidestudio?rid=10010522'],
    ['patreon', 'https://patreon.com/checkout/1750261?rid=935796'],
    // Tier 0 is a pledge of the visitor's own amount.
    ['patreon', 'https://www.patreon.com/checkout/riversidestudio?rid=0'],
    ['patreon', 'https://www.patreon.com/checkout/Riverside_Studio/?utm_source=site&rid=935796'],
    ['patreon', 'https://www.patreon.com/join/riversidestudio/checkout?rid=8934&redirect_uri=%2Fposts'],
    ['patreon', 'https://www.patreon.com/bePatron?u=4256395&rid=935796'],
    ['patreon', 'https://www.patreon.com/bePatron?c=1750261&rid=935796'],
    ['stripe', 'HTTPS://BUY.STRIPE.COM/9AQ5mN1gH2'],
    // Creem's product payment link, with the checkout's own parameters.
    ['creem', `https://creem.io/payment/${CREEM_ID}`],
    ['creem', `https://www.creem.io/payment/${CREEM_ID}?theme=dark`],
    ['creem', `https://creem.io/payment/${CREEM_ID}/?discount_code=LAUNCH50&theme=dark&metadata[source]=email`],
    ['creem', `HTTPS://CREEM.IO/payment/${CREEM_ID}`]
  ])('a %s checkout: %s', (provider, address) => {
    expect(checkPaymentLink(address)).toEqual({ status: 'ok', provider });
    expect(paymentLinkProblem(address)).toBeNull();
    expect(paymentLinkCaution(address)).toBeNull();
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'http://buy.stripe.com/9AQ5mN1gH2',
    'ftp://buy.stripe.com/9AQ5mN1gH2',
    '//buy.stripe.com/9AQ5mN1gH2',
    'buy.stripe.com/9AQ5mN1gH2',
    'https://user:pass@buy.stripe.com/9AQ5mN1gH2',
    'https://buy.stripe.com:8443/9AQ5mN1gH2',
    'https://buy.stripe.com/9AQ5 mN1gH2',
    'https:\\\\buy.stripe.com\\9AQ5mN1gH2',
    'https://buy.stripe.com/9AQ5\\mN1gH2',
    'https://user@buy.stripe.com/9AQ5mN1gH2',
    'https://:pass@buy.stripe.com/9AQ5mN1gH2',
    'https://[bad/9AQ5',
    `http://buy.polar.sh/polar_cl_Xk3pQ9vRt2LmN8sWb4HcY6dJf1GaZe7TuKo5Bn0Ui3M`,
    'https://user@buy.polar.sh/polar_cl_Xk3pQ9vRt2LmN8sWb4HcY6dJf1GaZe7TuKo5Bn0Ui3M',
    `http://pay.paddle.io/checkout/${PADDLE_ID}`,
    `//pay.paddle.io/checkout/${PADDLE_ID}`,
    `https://user@pay.paddle.io/checkout/${PADDLE_ID}`,
    'https://localhost/pay',
    'https://127.0.0.1/checkout'
  ])('refuses an unsafe address: %s', (address) => {
    expect(checkPaymentLink(address)).toEqual({ status: 'unsafe' });
    expect(paymentLinkProblem(address)).toMatch(/full https:\/\/ checkout link/);
  });

  it.each([
    'https://evil.io/buy.stripe.com/9AQ5',
    'https://buy.stripe.com.evil.io/9AQ5mN1gH2',
    'https://stripe.com/pricing',
    'https://checkout.stripe.com/c/pay/cs_live_a1b2c3',
    'https://buy.stripe.com/',
    'https://www.paypal.com/',
    'https://www.paypal.com/signin',
    'https://square.link/',
    // Lemon Squeezy is not a supported provider, whatever the checkout's form.
    'https://riverside.lemonsqueezy.com/checkout/buy/0c6f8a1e-1234-4bcd-9abc-0123456789ab',
    'https://riverside.lemonsqueezy.com/checkout/custom/0c6f8a1e',
    'https://riverside.lemonsqueezy.com/buy/0c6f8a1e',
    'https://your-store.lemonsqueezy.com/checkout/buy/0c6f8a1e',
    'https://riverside.lemonsqueezy.com/checkout/buy/YOUR_LINK_ID',
    'https://a.b.gumroad.com/l/field-guide',
    'https://gumroad.com.evil.io/l/field-guide',
    'https://gumroad.com/discover',
    'https://gumroad.com/discover/product',
    'https://www.paypal.com/donate/buttons',
    'https://www.paypal.com/donate/',
    'https://www.paypal.com/cgi-bin/webscr',
    'https://www.paypal.com/invoice/p/',
    'https://www.paypal.com/invoice#overview',
    'https://www.paypal.com/cgi-bin/webscr?cmd=_donations&business=YOUR_PAYPAL_EMAIL',
    'https://www.paypal.com/cgi-bin/webscr?cmd=_cart&business=studio%40riverside.test',
    'https://www.paypal.com/ncp/payment/',
    'https://square.link/x/AbCdEf12',
    'https://checkout.square.site/merchant/ML123',
    'https://shop.riverside.com/checkout',
    'https://ko-fi.com/',
    'https://ko-fi.com/explore',
    'https://ko-fi.com/Login',
    'https://ko-fi.com/manage/settings',
    'https://ko-fi.com/account/login',
    'https://ko-fi.com/settings',
    'https://ko-fi.com/help',
    'https://ko-fi.com/robots.txt',
    'https://ko-fi.com/s',
    'https://ko-fi.com/s/103a137148/extra',
    'https://ko-fi.com/riversidestudio/posts',
    'https://ko-fi.com/riversidestudio/gallery',
    'https://help.ko-fi.com/hc/en-us',
    'https://ko-fi.com.evil.io/riversidestudio',
    'https://kofi.com/riversidestudio',
    'https://buymeacoffee.com/',
    'https://buymeacoffee.com/login',
    'https://buymeacoffee.com/faq',
    'https://buymeacoffee.com/explore-creators',
    'https://buymeacoffee.com/app/settings',
    'https://buymeacoffee.com/e/26895',
    'https://buymeacoffee.com/riversidestudio/e',
    'https://buymeacoffee.com/riversidestudio/posts',
    'https://buymeacoffee.com/riversidestudio/thank-you',
    'https://help.buymeacoffee.com/en/articles/1',
    'https://buymeacoffee.com.evil.io/riversidestudio',
    'https://bmc.link/',
    'https://coff.ee/',
    'https://bmc.link.evil.io/riversidestudio',
    'https://ko-fi.com/commissions',
    'https://ko-fi.com/s/not-an-id',
    'https://ko-fi.com/c/103a13714',
    'https://ko-fi.com/summary/not-a-uuid',
    'https://buymeacoffee.com/community-guidelines',
    'https://buymeacoffee.com/riversidestudio/e/not-an-id',
    'https://bmc.link/faq',
    'https://coff.ee/login',
    // Polar's storefronts, product pages and checkout sessions (which expire) are no checkout link.
    'https://polar.sh/riverside',
    'https://polar.sh/riverside/products/0c6f8a1e-1234-4bcd-9abc-0123456789ab',
    'https://polar.sh/checkout/polar_c_Xk3pQ9vRt2LmN8sWb4HcY6dJf1GaZe7TuKo5Bn0Ui3M',
    'https://sandbox.polar.sh/riverside',
    'https://sandbox.polar.sh/checkout/polar_c_Xk3pQ9vRt2LmN8sWb4HcY6dJf1GaZe7TuKo5Bn0Ui3M',
    'https://buy.polar.sh/',
    'https://buy.polar.sh/riverside',
    'https://buy.polar.sh/polar_cl_',
    'https://buy.polar.sh/polar_c_Xk3pQ9vRt2LmN8sWb4HcY6dJf1GaZe7TuKo5Bn0Ui3M',
    `https://buy.polar.sh/${POLAR_SECRET}/extra`,
    `https://api.polar.sh/v1/checkout-links/${POLAR_SECRET}`,
    'https://api.polar.sh/v1/checkout-links/0c6f8a1e-1234-4bcd-9abc-0123456789ab',
    `https://buy.polar.sh.evil.io/${POLAR_SECRET}`,
    `https://buy-polar.sh/${POLAR_SECRET}`,
    `https://sandbox.buy.polar.sh/${POLAR_SECRET}`,
    // A secret cut short, or with a character too many.
    `https://buy.polar.sh/${POLAR_SECRET.slice(0, -1)}`,
    `https://buy.polar.sh/${POLAR_SECRET}x`,
    `https://buy.polar.sh/${POLAR_SECRET.slice(0, -1)}~`,
    `https://buy.polar.sh//${POLAR_SECRET}`,
    `https://api.polar.sh/v1//checkout-links/${POLAR_SECRET}/redirect`,
    `https://api.polar.sh/v1/checkout-links/${POLAR_SECRET}/details`,
    `https://api.polar.sh.evil.io/v1/checkout-links/${POLAR_SECRET}/redirect`,
    // Paddle's other pages, and a seller's default payment link, which is their own page running Paddle.js.
    'https://www.paddle.com/pricing',
    'https://vendors.paddle.com/',
    'https://pay.paddle.io/',
    'https://pay.paddle.io/checkout',
    'https://aeroedit.paddle.io/pay',
    `https://aeroedit.com/pay?_ptxn=${PADDLE_TXN}`,
    // Not where Paddle puts a checkout on that host.
    `https://pay.paddle.io/${PADDLE_ID}`,
    `https://pay.paddle.io/pay/${PADDLE_ID}`,
    `https://aeroedit.paddle.io/checkout/${PADDLE_ID}`,
    `https://sandbox.paddle.io/pay/${PADDLE_ID}`,
    `${PADDLE}/extra`,
    `https://pay.paddle.io//checkout/${PADDLE_ID}`,
    // Lookalike hosts.
    `https://pay.paddle.io.evil.io/checkout/${PADDLE_ID}`,
    `https://pay-paddle.io/checkout/${PADDLE_ID}`,
    `https://paypaddle.io/checkout/${PADDLE_ID}`,
    `https://pay.paddle.com/checkout/${PADDLE_ID}`,
    `https://a.aeroedit.paddle.io/pay/${PADDLE_ID}`,
    // An ID cut short, or of another kind.
    'https://pay.paddle.io/checkout/hsc_',
    'https://pay.paddle.io/checkout/hsc_01jt8s46kx4nv91002z7vy4ecj',
    'https://pay.paddle.io/checkout/hsc_01jt8s46kx4nv91002z7vy4ec_1as3scas9cascascasasx23dsa3asd2a',
    `https://pay.paddle.io/checkout/${PADDLE_PRICE}`,
    // A query Paddle doesn't document for a hosted checkout, or an ID in it that isn't one.
    `${PADDLE}?_ptxn=${PADDLE_TXN}`,
    `${PADDLE}?_pp=${PADDLE_PRICE}`,
    `${PADDLE}?prices[]=${PADDLE_PRICE}`,
    `${PADDLE}?price_id[]=${PADDLE_PRICE}`,
    `${PADDLE}?priceId=${PADDLE_PRICE}`,
    `${PADDLE}?price_id=${PADDLE_PRICE}&quantity=2`,
    `${PADDLE}?price_id=`,
    `${PADDLE}?price_id=${PADDLE_PRICE},`,
    `${PADDLE}?price_id=${PADDLE_PRICE}&price_id=${PADDLE_PRICE_2}`,
    `${PADDLE}?price_id=${PADDLE_PRICE.slice(0, -1)}`,
    `${PADDLE}?price_id=${PADDLE_TXN}`,
    `${PADDLE}?transaction_id=${PADDLE_TXN},${PADDLE_TXN}`,
    // Patreon's own pages, a creator's pages and tier list, and a post: none of them enters a checkout.
    'https://www.patreon.com/',
    'https://www.patreon.com/login',
    'https://www.patreon.com/riversidestudio',
    'https://www.patreon.com/c/riversidestudio',
    'https://www.patreon.com/cw/riversidestudio/membership',
    'https://www.patreon.com/riversidestudio/membership',
    'https://www.patreon.com/riversidestudio?rid=935796',
    'https://www.patreon.com/join/riversidestudio',
    'https://www.patreon.com/join/riversidestudio?rid=935796',
    'https://www.patreon.com/posts/spring-field-notes-12345678',
    // A checkout naming no tier or no creator, or an ID that is none.
    'https://www.patreon.com/checkout',
    'https://www.patreon.com/checkout?rid=935796',
    'https://www.patreon.com/checkout/riversidestudio',
    'https://www.patreon.com/checkout/riversidestudio?rid=',
    'https://www.patreon.com/checkout/riversidestudio?rid=gold',
    'https://www.patreon.com/checkout/riversidestudio/extra?rid=935796',
    'https://www.patreon.com/checkout//riversidestudio?rid=935796',
    'https://www.patreon.com/join/riversidestudio/checkout',
    'https://www.patreon.com/bePatron?u=4256395',
    'https://www.patreon.com/bePatron?rid=935796',
    'https://www.patreon.com/bePatron?u=riversidestudio&rid=935796',
    'https://www.patreon.com/bePatron?u=0&rid=935796',
    'https://www.patreon.com/checkout/%20?rid=935796',
    'https://www.patreon.com/checkout/%2F?rid=935796',
    'https://www.patreon.com/bePatron?u=4256395&c=1750261&rid=935796',
    'https://www.patreon.com/checkout/riversidestudio?rid=935796&rid=10010522',
    'https://www.patreon.com.evil.io/checkout/riversidestudio?rid=935796',
    'https://patreon-checkout.com/checkout/riversidestudio?rid=935796',
    'https://shop.patreon.com/checkout/riversidestudio?rid=935796',
    // Creem's own pages, a product page, a one-off checkout session and its API are no payment link.
    'https://creem.io/',
    'https://www.creem.io/pricing',
    'https://creem.io/payment',
    'https://creem.io/payment/riverside',
    'https://creem.io/payment/prod_',
    'https://creem.io/payment/prod_abc-def',
    // A short link can lead anywhere, a test checkout included, so it is a Web address and no payment link.
    'https://l.creem.io/field-guide',
    `https://creem.io/payment/${CREEM_ID}/extra`,
    `https://creem.io//payment/${CREEM_ID}`,
    `https://creem.io/test//payment/${CREEM_ID}`,
    `https://creem.io/product/${CREEM_ID}`,
    `https://creem.io/test/${CREEM_ID}`,
    'https://checkout.creem.io/ch_1QyIQDw9cbFWdA1ry5Qc6I',
    'https://test-api.creem.io/v1/checkouts',
    `https://docs.creem.io/payment/${CREEM_ID}`,
    `https://creem.io.evil.io/payment/${CREEM_ID}`,
    `https://creem-io.com/payment/${CREEM_ID}`
  ])('refuses an address that is no provider’s checkout: %s', (address) => {
    expect(checkPaymentLink(address)).toEqual({ status: 'unsupported' });
    expect(paymentLinkProblem(address)).toMatch(/Stripe, PayPal, Square, Gumroad, Polar, Paddle, Creem, Patreon, Ko-fi or Buy Me a Coffee/);
  });

  it.each([
    ['kofi', 'https://ko-fi.com/yourname'],
    ['kofi', 'https://ko-fi.com/yournewname'],
    ['kofi', 'https://ko-fi.com/your-username'],
    ['kofi', 'https://ko-fi.com/USERNAME/shop'],
    ['kofi', 'https://ko-fi.com/s/YOUR_ITEM_ID'],
    ['kofi', 'https://ko-fi.com/c/xxxx'],
    ['kofi', 'https://ko-fi.com/summary/{uuid}'],
    ['buymeacoffee', 'https://buymeacoffee.com/yourpage'],
    ['buymeacoffee', 'https://buymeacoffee.com/<username>'],
    ['buymeacoffee', 'https://buymeacoffee.com/yourusername/e/26895'],
    ['buymeacoffee', 'https://buymeacoffee.com/riversidestudio/e/ID'],
    ['buymeacoffee', 'https://buymeacoffee.com/riversidestudio/e/000'],
    ['buymeacoffee', 'https://bmc.link/your_handle'],
    ['buymeacoffee', 'https://coff.ee/replace-me'],
    ['polar', 'https://buy.polar.sh/YOUR_CHECKOUT_LINK'],
    ['polar', 'https://buy.polar.sh/polar_cl_...'],
    ['polar', 'https://buy.polar.sh/polar_cl_xxxx'],
    ['polar', `https://buy.polar.sh/polar_cl_${'x'.repeat(43)}`],
    ['polar', `https://buy.polar.sh/${POLAR_SECRET}?reference_id={ID}`],
    ['polar', `https://api.polar.sh/v1/checkout-links/${POLAR_SECRET}/redirect?reference_id=%7BID%7D`],
    ['polar', 'https://buy.polar.sh/polar_cl_YOUR_LINK_ID'],
    ['polar', 'https://buy.polar.sh/polar_cl_{client_secret}'],
    ['polar', 'https://buy.polar.sh/{client_secret}'],
    ['polar', 'https://sandbox-api.polar.sh/v1/checkout-links/<client_secret>/redirect'],
    ['paddle', 'https://pay.paddle.io/checkout/hsc_...'],
    ['paddle', 'https://pay.paddle.io/checkout/hsc_xxxx'],
    ['paddle', 'https://pay.paddle.io/checkout/hsc_xxxx_xxxx'],
    ['paddle', `https://pay.paddle.io/checkout/hsc_${'x'.repeat(26)}_${'x'.repeat(32)}`],
    ['paddle', 'https://pay.paddle.io/checkout/hsc_01jt8s46kx4nv91002z7vy4ecj_xxxx'],
    ['paddle', 'https://pay.paddle.io/checkout/YOUR_CHECKOUT_ID'],
    ['paddle', 'https://pay.paddle.io/checkout/hsc_YOUR_CHECKOUT_ID'],
    ['paddle', 'https://pay.paddle.io/checkout/{hosted_checkout_id}'],
    ['paddle', 'https://sandbox-pay.paddle.io/checkout/hsc_TODO'],
    ['paddle', `https://your-company-name.paddle.io/pay/${PADDLE_ID}`],
    ['paddle', `${PADDLE}?price_id=YOUR_PRICE_ID`],
    ['paddle', `${PADDLE}?price_id=pri_xxxx`],
    ['paddle', `${PADDLE}?price_id=${PADDLE_PRICE},pri_YOUR_PRICE_ID`],
    ['paddle', `${PADDLE}?price_id={PRICE_ID}`],
    ['paddle', `${PADDLE}?transaction_id=%7Btransaction_id%7D`],
    ['paddle', `${PADDLE}?price_id=${PADDLE_PRICE}&user_email=<email>`],
    ['patreon', 'https://www.patreon.com/checkout/yourname?rid=935796'],
    ['patreon', 'https://www.patreon.com/checkout/CREATOR_NAME?rid=0'],
    ['patreon', 'https://www.patreon.com/checkout/riversidestudio?rid=TIER_ID'],
    ['patreon', 'https://www.patreon.com/checkout/riversidestudio?rid=YOUR_TIER_ID'],
    ['patreon', 'https://www.patreon.com/checkout/riversidestudio?rid={tier_id}'],
    ['patreon', 'https://www.patreon.com/checkout/<campaign_id>?rid=<tier_id>'],
    ['patreon', 'https://www.patreon.com/checkout/campaign_id?rid=tier_id'],
    ['patreon', 'https://www.patreon.com/join/yourpage/checkout?rid=xxxx'],
    ['patreon', 'https://www.patreon.com/bePatron?u=USER_ID&rid=935796'],
    ['patreon', 'https://www.patreon.com/bePatron?c=1750261&rid=000'],
    ['creem', 'https://creem.io/payment/prod_xxxxx'],
    ['creem', 'https://www.creem.io/payment/prod_your_product'],
    ['creem', 'https://creem.io/payment/YOUR_PRODUCT_ID'],
    ['creem', 'https://creem.io/payment/PRODUCT_ID'],
    ['creem', 'https://creem.io/payment/prod_YOUR_PRODUCT_ID'],
    ['creem', 'https://creem.io/test/payment/prod_xxxx'],
    ['creem', 'https://creem.io/payment/{product_id}'],
    ['creem', `https://creem.io/payment/${CREEM_ID}?discount_code={CODE}`]
  ])('flags a %s stand-in: %s', (provider, address) => {
    expect(checkPaymentLink(address)).toEqual({ status: 'placeholder', provider });
  });

  it.each([
    `http://creem.io/payment/${CREEM_ID}`,
    'http://ko-fi.com/riversidestudio',
    'http://bmc.link/riversidestudio',
    '//buymeacoffee.com/riversidestudio',
    'http://www.patreon.com/checkout/riversidestudio?rid=935796'
  ])('refuses a creator page that isn’t https: %s', (address) => {
    expect(checkPaymentLink(address)).toEqual({ status: 'unsafe' });
  });

  it('names the supported providers in the link schema an edit is written against', () => {
    const schema = JSON.stringify(z.toJSONSchema(OPERATION_SCHEMAS['component.upsert'], { unrepresentable: 'any', io: 'input' }));
    expect(schema).toContain(`for a payment link the https:// checkout link from ${providerList()}.`);
  });

  it.each([
    `https://creem.io/test/payment/${CREEM_ID}`,
    `https://www.creem.io/test/payment/${CREEM_ID}/?discount_code=LAUNCH50&theme=light`
  ])('reads a Creem test-mode link as one: %s', (address) => {
    expect(checkPaymentLink(address)).toEqual({ status: 'test', provider: 'creem' });
    expect(paymentLinkProblem(address)).toBeNull();
    expect(paymentLinkCaution(address)).toMatch(/Creem test-mode link/);
  });

  it('keeps a Creem link’s parameters, and warns before publishing while it is a test one', () => {
    const address = `https://creem.io/test/payment/${CREEM_ID}?discount_code=LAUNCH50&theme=dark&metadata[source]=site`;
    const s = withButton({ type: 'payment', target: address });
    expect(button(s).link).toMatchObject({ type: 'payment', target: address });
    expect(resolveLink(button(s).link as LinkValue, { state: s })?.href).toBe(address);
    expect(paymentLinkDiagnostics(s)).toEqual([
      expect.objectContaining({ code: PAYMENT_LINK_CODE, message: expect.stringMatching(/Creem test-mode link/) })
    ]);
  });

  it('keeps a stand-in or a test-mode link, with a caution to replace it', () => {
    for (const address of [
      'https://buy.stripe.com/TODO',
      'https://buy.stripe.com/xxxx',
      'https://buy.stripe.com/YOUR_LINK_ID',
      'https://buy.stripe.com/YOUR_STRIPE_LINK',
      'https://your-store.gumroad.com/l/field-guide',
      'https://riverside.gumroad.com/l/YOUR_PRODUCT',
      'https://gumroad.com/l/YOUR_PRODUCT',
      'https://square.link/u/replace-me',
      'https://www.paypal.com/invoice/payerView/details/TODO#overview',
      'https://buy.stripe.com/%7BLINK_ID%7D',
      'https://square.link/u/placeholder',
      'https://example.com/pay',
      'TODO'
    ]) {
      expect(checkPaymentLink(address).status, address).toBe('placeholder');
      expect(paymentLinkProblem(address), address).toBeNull();
      expect(paymentLinkCaution(address), address).toMatch(/placeholder/);
    }
    expect(checkPaymentLink('https://buy.stripe.com/test_9AQ5mN1gH2')).toEqual({ status: 'test', provider: 'stripe' });
    expect(checkPaymentLink('https://www.sandbox.paypal.com/ncp/payment/ABCD1234')).toEqual({ status: 'test', provider: 'paypal' });
    expect(checkPaymentLink('https://sandbox.square.link/u/d1Nflwbe')).toEqual({ status: 'test', provider: 'square' });
    const polarSandbox = `https://sandbox-api.polar.sh/v1/checkout-links/${POLAR_SECRET}/redirect`;
    expect(checkPaymentLink(polarSandbox)).toEqual({ status: 'test', provider: 'polar' });
    expect(paymentLinkProblem(polarSandbox)).toBeNull();
    expect(paymentLinkCaution(polarSandbox)).toMatch(/Polar test-mode link/);
    for (const address of [
      `https://sandbox-pay.paddle.io/checkout/${PADDLE_ID}`,
      `https://sandbox-pay.paddle.io/checkout/${PADDLE_ID}?price_id=${PADDLE_PRICE}`,
      `https://sandbox.pay.paddle.io/checkout/${PADDLE_ID}`,
      `https://aeroedit.sandbox.paddle.io/pay/${PADDLE_ID}`
    ]) {
      expect(checkPaymentLink(address), address).toEqual({ status: 'test', provider: 'paddle' });
      expect(paymentLinkProblem(address), address).toBeNull();
      expect(paymentLinkCaution(address), address).toMatch(/Paddle test-mode link/);
    }
    expect(checkPaymentLink('https://www.paypal.com/donate/?hosted_button_id=YOUR_LINK_ID')).toEqual({
      status: 'placeholder',
      provider: 'paypal'
    });
    for (const test of ['https://buy.stripe.com/test_9AQ5mN1gH2', 'https://www.sandbox.paypal.com/ncp/payment/ABCD1234'])
      expect(paymentLinkProblem(test), test).toBeNull();
    expect(paymentLinkCaution('https://buy.stripe.com/test_9AQ5mN1gH2')).toMatch(/Stripe test-mode link/);
    expect(paymentLinkCaution('https://www.sandbox.paypal.com/ncp/payment/ABCD1234')).toMatch(/PayPal test-mode link/);
    // An identifier merely containing a stand-in's letters is a real one.
    expect(checkPaymentLink('https://buy.stripe.com/todo9AQ5mN1')).toEqual({ status: 'ok', provider: 'stripe' });
    expect(checkPaymentLink('')).toEqual({ status: 'missing' });
  });
});

describe('a payment link as the project keeps it', () => {
  const s = fresh();

  it('keeps the checkout address, its price and a new tab, and nothing a checkout has no use for', () => {
    expect(
      normalizeLink(
        { type: 'payment', target: `  ${STRIPE}  `, price: '  USD   50 ', newTab: true, anchor: 'top', rel: ['sponsored'], count: {} },
        s,
        'Link'
      )
    ).toEqual({ type: 'payment', target: STRIPE, price: 'USD 50', newTab: true });
    expect(normalizeLink({ type: 'payment', target: STRIPE, price: '   ' }, s, 'Link')).toEqual({ type: 'payment', target: STRIPE });
    expect(normalizeLink({ type: 'payment', target: 'https://square.link/u/Zz9', price: 'From €120', newTab: false }, s, 'Link')).toEqual({
      type: 'payment',
      target: 'https://square.link/u/Zz9',
      price: 'From €120'
    });
    expect(normalizeLink({ type: 'payment', target: STRIPE, price: ` ${'y'.repeat(40)} ` }, s, 'Link').price).toBe('y'.repeat(40));
    // A test or stand-in link is kept, for Project health to flag before publishing.
    expect(normalizeLink({ type: 'payment', target: 'https://buy.stripe.com/TODO' }, s, 'Link').target).toBe('https://buy.stripe.com/TODO');
  });

  it('refuses an unsafe or unknown address, and a price too long or not text', () => {
    expect(() => normalizeLink({ type: 'payment', target: 'javascript:alert(1)' }, s, 'Link')).toThrow(/full https:\/\//);
    expect(() => normalizeLink({ type: 'payment', target: 'http://buy.stripe.com/abc' }, s, 'Link')).toThrow(/full https:\/\//);
    expect(() => normalizeLink({ type: 'payment', target: 'https://shop.riverside.com/pay' }, s, 'Link')).toThrow(/Web address/);
    expect(() => normalizeLink({ type: 'payment', target: '' }, s, 'Link')).toThrow(/Paste the checkout link/);
    expect(() => normalizeLink({ type: 'payment', target: STRIPE, price: 'x'.repeat(41) }, s, 'Link')).toThrow(/at most 40/);
    expect(() => normalizeLink({ type: 'payment', target: STRIPE, price: 50 }, s, 'Link')).toThrow(/price is text/);
  });

  it('keeps an ordinary web address to a provider a web address link', () => {
    expect(normalizeLink(STRIPE, s, 'Link')).toEqual({ type: 'url', target: STRIPE });
    expect(normalizeLink({ type: 'url', target: STRIPE, price: 'USD 50' }, s, 'Link')).toEqual({ type: 'url', target: STRIPE });
  });

  it('is a button’s, never words in text, which can’t write its kind or price', () => {
    expect(() =>
      normalizeRichText([{ type: 'p', spans: [{ text: 'Pay', link: { type: 'payment', target: STRIPE } }] }], s, 'Text')
    ).toThrow(/not on words in text/);
    expect(normalizeRichText([{ type: 'p', spans: [{ text: 'Pay', link: { type: 'url', target: STRIPE } }] }], s, 'Text')).toBeTruthy();
  });

  it('is set on a button through an edit, which the operation schema takes with its price', () => {
    const op = {
      type: 'node.setContent',
      owner: homeOf(s),
      nodeId: 'n_pay',
      field: 'link',
      value: { type: 'payment', target: STRIPE, price: 'USD 50' }
    };
    expect(validateOperation(op).ok).toBe(true);
    // A design's button takes one in the typed link schema, price and all.
    const upsert = validateOperation({
      type: 'component.upsert',
      name: 'Deposit',
      properties: {},
      parts: {},
      nodes: [{ kind: 'link', id: 'pay', link: { type: 'payment', target: STRIPE, price: 'USD 50' }, label: 'Pay deposit' }]
    });
    expect(upsert.ok).toBe(true);
    if (upsert.ok) expect(JSON.stringify(upsert.op)).toContain('"price":"USD 50"');
    expect(
      validateOperation({
        type: 'component.upsert',
        name: 'Deposit',
        properties: {},
        parts: {},
        nodes: [{ kind: 'link', id: 'pay', link: { type: 'payment', target: STRIPE, price: 'x'.repeat(41) }, label: 'Pay' }]
      }).ok
    ).toBe(false);
    expect(button(withButton({ type: 'payment', target: STRIPE, price: 'USD 50' })).link).toEqual({
      type: 'payment',
      target: STRIPE,
      price: 'USD 50'
    });
    expect(() => withButton({ type: 'payment', target: 'data:text/html,hi' })).toThrow(/full https:\/\//);
  });
});

describe('a payment link on the website', () => {
  it('resolves to its address with noopener noreferrer, in this tab or a new one, and its price', () => {
    const s = fresh();
    expect(resolveLink({ type: 'payment', target: STRIPE, price: 'USD 50' }, { state: s })).toEqual({
      href: STRIPE,
      rel: 'noopener noreferrer',
      price: 'USD 50'
    });
    expect(resolveLink({ type: 'payment', target: STRIPE, newTab: true }, { state: s })).toEqual({
      href: STRIPE,
      newTab: true,
      rel: 'noopener noreferrer'
    });
    // A test or stand-in link still renders, so the site can be laid out and tried before the real link exists.
    expect(resolveLink({ type: 'payment', target: 'https://buy.stripe.com/test_abc' }, { state: s })?.href).toBe(
      'https://buy.stripe.com/test_abc'
    );
    expect(resolveLink({ type: 'payment', target: 'https://buy.stripe.com/TODO' }, { state: s })?.href).toBe('https://buy.stripe.com/TODO');
    // A hand edit's unsafe or unknown address, or a bare stand-in, goes nowhere: the words alone.
    for (const target of ['javascript:alert(1)', 'data:text/html,hi', 'http://buy.stripe.com/abc', 'https://evil.io/pay', 'TODO'])
      expect(resolveLink({ type: 'payment', target } as LinkValue, { state: s }), target).toBeNull();
  });

  it('renders a plain anchor with its price after the words, each security token once', async () => {
    mkdirSync(resolve('.tmp'), { recursive: true });
    const dir = mkdtempSync(join(resolve('.tmp'), 'payment-link-helper-'));
    roots.push(dir);
    writeFileSync(join(dir, 'paths.js'), 'export const resolve = (p) => p;\n');
    writeFileSync(
      join(dir, 'Link.js'),
      compile(linkSvelte(), { filename: 'Link.svelte', generate: 'server', runes: true }).js.code.replace(
        /(["'])\$app\/paths\1/g,
        "'./paths.js'"
      )
    );
    const Link = (await import(/* @vite-ignore */ join(dir, 'Link.js'))).default as Component<Record<string, unknown>>;
    const words = createRawSnippet(() => ({ render: () => '<span>Pay deposit</span>' }));
    const html = (props: Record<string, unknown>) =>
      render(Link, { props: { children: words, ...props } }).body.replace(/<!--[\s\S]*?-->/g, '');
    expect(html({ appearance: 'primary', link: { href: STRIPE, rel: 'noopener noreferrer', price: 'USD <50>' } })).toBe(
      `<a href="${STRIPE}" class="so-btn so-btn--primary" rel="noopener noreferrer"><span>Pay deposit</span> <span class="so-link-price">(USD &lt;50>)</span></a>`
    );
    expect(html({ appearance: 'primary', link: { href: STRIPE, newTab: true, rel: 'noopener noreferrer', price: '€9' } })).toBe(
      `<a href="${STRIPE}" class="so-btn so-btn--primary" target="_blank" rel="noopener noreferrer"><span>Pay deposit</span> <span class="so-link-price">(€9)</span></a>`
    );
    expect(html({ appearance: 'primary', link: { href: STRIPE, rel: 'noopener noreferrer' } })).toBe(
      `<a href="${STRIPE}" class="so-btn so-btn--primary" rel="noopener noreferrer"><span>Pay deposit</span></a>`
    );
    // A button with nowhere to go is left out, price and all.
    expect(html({ appearance: 'primary', link: null })).toBe('');
    // A linked heading's words show it too.
    expect(html({ inline: true, link: { href: STRIPE, rel: 'noopener noreferrer', price: 'USD 50' } })).toBe(
      `<a href="${STRIPE}" rel="noopener noreferrer"><span>Pay deposit</span> <span class="so-link-price">(USD 50)</span></a>`
    );
  });

  it('keeps the price out of the words the editor’s canvas edits', () => {
    expect(linkSvelte(true)).toContain('<span class="so-link-price" data-so-aside="" contenteditable="false">');
    expect(linkSvelte()).not.toContain('data-so-aside');
  });

  it('is plain Link markup in the generated page, with no script of its own', () => {
    const s = withButton({ type: 'payment', target: STRIPE, price: 'USD 50', newTab: true });
    const home = generateProject(s).get(pageFile(s.pages[s.site.homePageId]))!;
    expect(home).toContain(JSON.stringify({ href: STRIPE, newTab: true, rel: 'noopener noreferrer', price: 'USD 50' }));
    expect(home).not.toMatch(/stripe\.js|js\.stripe\.com/);
  });

  it('links a Paddle checkout as a plain anchor, with nothing of Paddle’s loaded', () => {
    const address = `${PADDLE}?price_id=${PADDLE_PRICE},${PADDLE_PRICE_2}&variant=express`;
    const s = withButton({ type: 'payment', target: address });
    const files = generateProject(s);
    expect(files.get(pageFile(s.pages[s.site.homePageId]))).toContain(JSON.stringify({ href: address, rel: 'noopener noreferrer' }));
    for (const [path, content] of files) if (typeof content === 'string') expect(content, path).not.toMatch(/cdn\.paddle\.com|paddle\.js/i);
  });
});

describe('payment links before publishing', () => {
  it('flags a Polar sandbox or unfilled checkout link, and nothing on a live one', () => {
    const live = withButton({ type: 'payment', target: `https://buy.polar.sh/${POLAR_SECRET}` });
    expect(paymentLinkDiagnostics(live)).toEqual([]);
    const sandbox = `https://sandbox-api.polar.sh/v1/checkout-links/${POLAR_SECRET}/redirect`;
    expect(paymentLinkDiagnostics(handEdited(live, { type: 'payment', target: sandbox }))).toEqual([
      expect.objectContaining({
        code: PAYMENT_LINK_CODE,
        nodeId: 'n_pay',
        at: { prop: 'link' },
        message: expect.stringMatching(/Polar test-mode link/)
      })
    ]);
    expect(paymentLinkDiagnostics(handEdited(live, { type: 'payment', target: 'https://buy.polar.sh/YOUR_CHECKOUT_LINK' }))).toEqual([
      expect.objectContaining({ code: PAYMENT_LINK_CODE, message: expect.stringMatching(/placeholder/) })
    ]);
  });

  it('flags a Paddle sandbox, unfilled or unsupported checkout link, and nothing on a live one', () => {
    const live = withButton({ type: 'payment', target: `${PADDLE}?price_id=${PADDLE_PRICE}` });
    expect(paymentLinkDiagnostics(live)).toEqual([]);
    const messageFor = (target: string) => paymentLinkDiagnostics(handEdited(live, { type: 'payment', target })).map((d) => d.message);
    expect(messageFor(`https://sandbox-pay.paddle.io/checkout/${PADDLE_ID}`)).toEqual([expect.stringMatching(/Paddle test-mode link/)]);
    expect(messageFor(`${PADDLE}?price_id=YOUR_PRICE_ID`)).toEqual([expect.stringMatching(/placeholder/)]);
    expect(messageFor(`https://aeroedit.com/pay?_ptxn=${PADDLE_TXN}`)).toEqual([
      expect.stringMatching(/isn’t a checkout link from .*Paddle/)
    ]);
  });

  it('says nothing of a live checkout link', () => {
    const s = withButton({ type: 'payment', target: STRIPE });
    expect(paymentLinkDiagnostics(s)).toEqual([]);
    expect(validateState(s).filter((d) => d.code === PAYMENT_LINK_CODE)).toEqual([]);
    // The same button with a test link is flagged, so the empty list above is the live link's.
    expect(paymentLinkDiagnostics(handEdited(s, { type: 'payment', target: 'https://buy.stripe.com/test_abc' }))).toHaveLength(1);
  });

  it('flags a stand-in, a test-mode link and a broken one, leading to the button’s link, and leaves the address out', async () => {
    const placeholder = withButton({ type: 'payment', target: 'https://buy.stripe.com/TODO' });
    const found = paymentLinkDiagnostics(placeholder);
    expect(found).toEqual([
      expect.objectContaining({
        severity: 'warning',
        code: PAYMENT_LINK_CODE,
        nodeId: 'n_pay',
        owner: homeOf(placeholder),
        at: { prop: 'link' },
        message: expect.stringMatching(/“Pay deposit” payment link is a placeholder, not a real checkout link/)
      })
    ]);
    expect(found[0].message).not.toContain('buy.stripe.com');
    expect(validateState(placeholder).some((d) => d.code === PAYMENT_LINK_CODE)).toBe(true);

    const test = withButton({ type: 'payment', target: 'https://buy.stripe.com/test_9AQ5mN1gH2' });
    expect(paymentLinkDiagnostics(test)[0].message).toMatch(/Stripe test-mode link, which takes no real payment/);

    for (const target of ['javascript:alert(1)', 'https://shop.riverside.com/pay', '']) {
      const broken = handEdited(placeholder, { type: 'payment', target });
      const said = paymentLinkDiagnostics(broken);
      expect(said, target).toHaveLength(1);
      expect(said[0].message, target).toMatch(target ? /isn’t a checkout link from Stripe/ : /has no checkout link yet/);
      // The payment check owns a broken payment button in Project health: it isn't also a button with no link there,
      // while the Inspector and the export's receipt (unlinkedButtons) still say it shows nowhere.
      expect(
        validateState(broken).filter((d) => d.code === 'BUTTON_UNLINKED' && d.nodeId === 'n_pay'),
        target
      ).toEqual([]);
      expect(
        unlinkedButtons(broken, broken.pages[broken.site.homePageId]).map((b) => b.nodeId),
        target
      ).toContain('n_pay');
    }

    // The publish dialog lists it to review, leading to the button's link field.
    const { contentFacts, publishStops, websiteReadiness } = await load('../../src/renderer/src/lib/publish-readiness');
    const r = websiteReadiness(placeholder, '2026-12-11');
    expect(r.paymentLinkNotes).toHaveLength(1);
    expect(r.paymentLinkNotes[0].destination).toMatchObject({ kind: 'prop', nodeId: 'n_pay', prop: 'link' });
    const facts = contentFacts({ ...r, sourceSyncs: [] }, []);
    expect(facts.paymentLinks).toBe(1);
    expect(publishStops({ readOnly: false, aiBusy: false, heldBack: false, toolsSettingUp: false, ...facts })).toContainEqual({
      at: 'payment-links',
      kind: 'review'
    });
    expect(
      publishChecksText({
        forms: 0,
        sampleContacts: [],
        search: false,
        paymentLinks: 2,
        notices: 0,
        sourceSyncs: 0,
        tasks: 0,
        problems: 0,
        warnings: 0,
        seo: 0,
        other: 0,
        samples: 0
      }).lead
    ).toBe('2 payment links have no real checkout yet.');
    // A project that turned the check off hears nothing of it there.
    const off = { ...placeholder, manifest: { ...placeholder.manifest, healthRules: { [PAYMENT_LINK_CODE]: 'off' } } } as ProjectState;
    expect(isRuleOff(off.manifest, PAYMENT_LINK_CODE)).toBe(true);
    expect(websiteReadiness(off, '2026-12-11').paymentLinkNotes).toEqual([]);
  });

  it('leaves out a draft page’s payment links, which the website leaves out', () => {
    let s = fresh();
    s = run(s, { type: 'page.create', pageId: 'pg_draft', title: 'Draft', route: '/draft/' });
    s = run(s, { type: 'page.update', pageId: 'pg_draft', draft: true } as EditOperation);
    const draft: OwnerRef = { kind: 'page', id: 'pg_draft' };
    s = run(
      s,
      { type: 'node.insert', owner: draft, primitive: 'button', newNodeId: 'n_pay', text: 'Pay' } as EditOperation,
      {
        type: 'node.setContent',
        owner: draft,
        nodeId: 'n_pay',
        field: 'link',
        value: { type: 'payment', target: 'https://buy.stripe.com/TODO' }
      } as EditOperation
    );
    expect(paymentLinkDiagnostics(s)).toEqual([]);
    // Published, the same page's link is flagged.
    s = run(s, { type: 'page.update', pageId: 'pg_draft', draft: false } as EditOperation);
    expect(paymentLinkDiagnostics(s)).toEqual([expect.objectContaining({ code: PAYMENT_LINK_CODE, nodeId: 'n_pay' })]);
  });
});

describe('payment links an entry holds', () => {
  it('flags a published entry’s link field holding a test checkout, which its layout’s buttons take, and not a draft’s', () => {
    const entry = (draft: boolean) =>
      run(
        fresh(),
        { type: 'collection.create', collectionId: 'services' } as EditOperation,
        {
          type: 'collection.update',
          collectionId: 'services',
          fields: { checkout: { type: 'link', label: 'Checkout' } }
        } as EditOperation,
        {
          type: 'entry.create',
          collectionId: 'services',
          entryId: 'en_session',
          title: 'Coaching session',
          publishedAt: '2026-01-01',
          draft,
          values: { checkout: { type: 'payment', target: 'https://buy.stripe.com/test_9AQ5', price: 'USD 90' } }
        } as EditOperation
      );
    const s = entry(false);
    expect(s.collections.services.entries.en_session.values.checkout).toEqual({
      type: 'payment',
      target: 'https://buy.stripe.com/test_9AQ5',
      price: 'USD 90'
    });
    expect(paymentLinkDiagnostics(s)).toEqual([
      expect.objectContaining({
        code: PAYMENT_LINK_CODE,
        owner: { kind: 'entry', id: 'en_session' },
        message: expect.stringMatching(/^Coaching session \(.+\): a payment link is a Stripe test-mode link/)
      })
    ]);
    expect(paymentLinkDiagnostics(entry(true))).toEqual([]);
  });

  it('flags one in a collection with no pages of its own, whose entries the site’s lists show', () => {
    const s = run(
      fresh(),
      {
        type: 'collection.create',
        collectionId: 'plans',
        kind: 'structured',
        singularName: 'Plan',
        hasBody: false,
        pages: { detail: false, archive: false },
        fields: { checkout: { type: 'link', label: 'Checkout' } }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'plans',
        entryId: 'en_basic',
        title: 'Basic',
        draft: false,
        values: { checkout: { type: 'payment', target: 'https://square.link/u/TODO' } }
      } as EditOperation
    );
    expect(paymentLinkDiagnostics(s)).toEqual([
      expect.objectContaining({ owner: { kind: 'entry', id: 'en_basic' }, message: expect.stringMatching(/is a placeholder/) })
    ]);
  });
});
