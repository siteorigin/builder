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
import type { LinkNode, LinkValue, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { PAYMENT_LINK_CODE, paymentLinkDiagnostics, validateState } from '@pipeline/validate';
import { generateProject, pageFile } from '@generator/index';
import { linkSvelte } from '@generator/runtime-files';
import { unlinkedButtons } from '@generator/checks';
import { resolveLink } from '@generator/resolve';
import { normalizeLink, normalizeRichText } from '@engine/values';
import { checkPaymentLink, paymentLinkCaution, paymentLinkProblem } from '@shared/payment-links';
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
    ['lemonsqueezy', 'https://riverside.lemonsqueezy.com/checkout/buy/0c6f8a1e-1234-4bcd-9abc-0123456789ab'],
    ['lemonsqueezy', 'https://riverside.lemonsqueezy.com/buy/0c6f8a1e'],
    ['gumroad', 'https://riverside.gumroad.com/l/field-guide?wanted=true'],
    ['gumroad', 'https://gumroad.com/l/field-guide'],
    ['gumroad', 'https://gum.co/fieldguide'],
    ['gumroad', 'https://riverside.gumroad.com/l/your-guide'],
    ['stripe', 'HTTPS://BUY.STRIPE.COM/9AQ5mN1gH2']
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
    'https://app.lemonsqueezy.com/checkout/buy/abc',
    'https://a.b.lemonsqueezy.com/checkout/buy/abc',
    'https://lemonsqueezy.com.evil.io/checkout/buy/abc',
    'https://riverside.lemonsqueezy.com/checkout',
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
    'https://shop.riverside.com/checkout'
  ])('refuses an address that is no provider’s checkout: %s', (address) => {
    expect(checkPaymentLink(address)).toEqual({ status: 'unsupported' });
    expect(paymentLinkProblem(address)).toMatch(/Stripe, PayPal, Square, Lemon Squeezy or Gumroad/);
  });

  it('keeps a stand-in or a test-mode link, with a caution to replace it', () => {
    for (const address of [
      'https://buy.stripe.com/TODO',
      'https://buy.stripe.com/xxxx',
      'https://buy.stripe.com/YOUR_LINK_ID',
      'https://buy.stripe.com/YOUR_STRIPE_LINK',
      'https://your-store.lemonsqueezy.com/checkout/buy/0c6f8a1e-1234-4bcd-9abc-0123456789ab',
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
});

describe('payment links before publishing', () => {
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
        sampleContacts: 0,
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
