/**
 * Search engine verification (#2047): the code Google Search Console or Bing Webmaster Tools gives, pasted bare or as
 * its whole <meta> tag, kept as the code alone, written by the published website into every page's <head>, and set
 * without Developer mode.
 */
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { developerModeRefusal } from '@pipeline/developer-mode';
import { validateState } from '@pipeline/validate';
import { generateProject, publishedHead } from '@generator/index';
import { CONSENT_TEMPLATE_ID, showsConsent } from '@generator/privacy-consent';
import { linkEventsScript } from '@generator/link-events';
import { GenerationCache } from '@generator/cache';
import { formEventsScript } from '@generator/form-events';
import {
  readVerification,
  verificationCode,
  verificationHead,
  VERIFICATION_INPUT_MAX,
  VERIFICATION_SERVICES
} from '@shared/site-verification';
import { locate } from '@engine/locate';
import { siteSeoToolSchema } from '../../src/agent/seo-tools';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';
import { projectSummary } from '../../src/agent/context';
import { checkHeld, fieldKey, readField, readFields, shownField, typedText } from '@shared/held';

const LAYOUT = 'src/routes/+layout.svelte';
const GOOGLE = 'gH3kQ9rT2vXw7yZ1aB4cD5eF6gH7iJ8kL9mN0pQ1rS2';
const BING = '0123456789ABCDEF0123456789ABCDEF';

const fresh = () => createStarterState('blank', 'Riverside Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const refusal = (s: ProjectState, op: EditOperation) => {
  try {
    applyOperations(s, [op]);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The operation was not refused.');
};
const code = (id: 'google' | 'bing', input: string) => {
  const read = readVerification(id, input);
  return 'code' in read ? read.code : `problem: ${read.problem}`;
};

describe('reading what the author pasted', () => {
  it('takes the bare code, or the code from the whole tag however it is written', () => {
    expect(code('google', `  ${GOOGLE}  `)).toBe(GOOGLE);
    expect(code('google', `<meta name="google-site-verification" content="${GOOGLE}" />`)).toBe(GOOGLE);
    expect(code('google', `<META content='${GOOGLE}' NAME='Google-Site-Verification'>`)).toBe(GOOGLE);
    expect(code('google', `\n<meta\n  name=google-site-verification\n  content=${GOOGLE}>\n`)).toBe(GOOGLE);
    expect(code('bing', `<meta name="msvalidate.01" content="${BING}" />`)).toBe(BING);
    // Space alone removes it.
    expect(code('bing', ' \n')).toBe('');
  });

  it('refuses the DNS record a service gives for verifying a domain, pointing to the HTML tag method', () => {
    expect(code('google', `google-site-verification=${GOOGLE}`)).toMatch(
      /^problem: This is a DNS record, which goes in your domain’s settings\. For the website, choose the HTML tag method in Google Search Console/
    );
    expect(code('bing', `MSVALIDATE.01=${BING}`)).toMatch(/^problem: This is a DNS record/);
    // Inside a pasted tag, or saved by hand, it is no code either.
    expect(code('google', `<meta name="google-site-verification" content="google-site-verification=${GOOGLE}">`)).toMatch(
      /^problem: This is a DNS record/
    );
    const s = fresh();
    s.site.verification = { google: `google-site-verification=${GOOGLE}` };
    expect(verificationHead(s.site)).toBe('');
    expect(
      validateState(s)
        .filter((d) => d.code === 'VERIFICATION_INVALID')
        .map((d) => d.site)
    ).toEqual(['verification.google']);
  });

  it('refuses another service’s tag, saying where it goes', () => {
    expect(code('google', `<meta name="msvalidate.01" content="${BING}" />`)).toBe(
      'problem: This is the tag Bing Webmaster Tools gives. Paste it into Bing Webmaster Tools’s field.'
    );
    expect(code('bing', `<meta name="google-site-verification" content="${GOOGLE}">`)).toMatch(
      /^problem: This is the tag Google Search Console gives/
    );
  });

  it('refuses anything that is not one tag of the service with one usable code', () => {
    const bad = [
      `<meta name="description" content="${GOOGLE}">`,
      `<meta name="google-site-verification" content="${GOOGLE}" id="x">`,
      `<meta name="google-site-verification" content="${GOOGLE}" content="other">`,
      `<meta name="google-site-verification" name="msvalidate.01" content="${GOOGLE}">`,
      `<meta name="google-site-verification" name="google-site-verification" content="${GOOGLE}">`,
      // A no-break space is part of a tag's name in HTML, so this is no <meta> tag.
      `<meta\u00a0name="google-site-verification" content="${GOOGLE}">`,
      `<meta name="google-site-verification"\u00a0content="${GOOGLE}">`,
      `<meta name="google-site-verification" content="${GOOGLE}"><script>alert(1)</script>`,
      `<meta name="google-site-verification" content="${GOOGLE}">x`,
      `<meta name="google-site-verification" content="">`,
      `<meta name="google-site-verification">`,
      `<meta name="google-site-verification" content="a&quot;b">`,
      `<meta name="google-site-verification" content="a"onload="x">`,
      `<link rel="x" href="${GOOGLE}">`,
      `<metaname="google-site-verification" content="${GOOGLE}">`,
      'abc"><script>alert(1)</script>',
      'two words',
      'a&amp;b',
      // The build's own marker would stop the website's build.
      '__VITE_ASSET__AAAAAAAAAAAAAAAAAAAAAA__',
      'x'.repeat(101)
    ];
    for (const input of bad) expect(code('google', input), input).toMatch(/^problem: /);
  });
});

describe('site.update', () => {
  it('keeps only the code of a pasted tag, changes only the services given, and removes the setting with the last code', () => {
    let s = run(fresh(), { type: 'site.update', verification: { google: `<meta name="google-site-verification" content="${GOOGLE}" />` } });
    expect(s.site.verification).toEqual({ google: GOOGLE });
    s = run(s, { type: 'site.update', verification: { bing: BING } });
    expect(s.site.verification).toEqual({ google: GOOGLE, bing: BING });
    // An update that leaves it out leaves it alone, and so does an empty set of services.
    s = run(s, { type: 'site.update', name: 'Riverside' }, { type: 'site.update', verification: {} });
    expect(s.site.verification).toEqual({ google: GOOGLE, bing: BING });
    s = run(s, { type: 'site.update', verification: { google: '' } });
    expect(s.site.verification).toEqual({ bing: BING });
    s = run(s, { type: 'site.update', verification: { bing: '  ' } });
    expect(Object.hasOwn(s.site, 'verification')).toBe(false);
  });

  it('refuses a code it cannot use, naming the service, and changes nothing in the batch', () => {
    const s = run(fresh(), { type: 'site.update', verification: { google: GOOGLE } });
    expect(refusal(s, { type: 'site.update', verification: { bing: 'not a code!' } })).toMatch(
      /^Bing Webmaster Tools: A Bing Webmaster Tools verification code is letters and digits/
    );
    expect(() =>
      applyOperations(s, [
        { type: 'site.update', verification: { bing: BING } },
        { type: 'site.update', verification: { google: '<meta name="msvalidate.01" content="X1234567">' } }
      ])
    ).toThrow(/Google Search Console: This is the tag Bing/);
    expect(s.site.verification).toEqual({ google: GOOGLE });
  });

  it('takes the field only as the operation’s schema allows', () => {
    expect(validateOperation({ type: 'site.update', verification: { google: GOOGLE, bing: '' } }).ok).toBe(true);
    for (const bad of [
      { verification: { yandex: 'x' } },
      { verification: { google: 1 } },
      { verification: { google: null } },
      { verification: 'x' },
      { verification: { google: 'x'.repeat(VERIFICATION_INPUT_MAX + 1) } }
    ])
      expect(validateOperation({ type: 'site.update', ...bad }).ok, JSON.stringify(bad).slice(0, 80)).toBe(false);
  });

  it('needs no Developer mode', () => {
    expect(
      developerModeRefusal(fresh(), [
        { type: 'site.update', verification: { google: `<meta name="google-site-verification" content="${GOOGLE}">` } }
      ])
    ).toBeNull();
  });
});

describe('the website', () => {
  const verified = () =>
    run(fresh(), { type: 'site.update', verification: { google: GOOGLE, bing: BING }, integrations: { fathom: { siteId: 'ABCDEFGH' } } });

  it('writes each tag into the published layout’s head, first, and never into the editor’s preview', () => {
    const clean = generateProject(verified()).get(LAYOUT)!;
    const tags = /\{#if !dev\}\{@html ("(?:[^"\\]|\\.)*")\}\{\/if\}/.exec(clean);
    // Last, the script that counts clicks on chosen links, since Fathom records them (#3614).
    expect(JSON.parse(tags![1])).toBe(
      `<meta name="google-site-verification" content="${GOOGLE}">\n<meta name="msvalidate.01" content="${BING}">\n<script src="https://cdn.usefathom.com/script.js" data-site="ABCDEFGH" data-spa="auto" data-canonical="false" defer></script>\n${formEventsScript(verified().site)}\n${linkEventsScript(verified().site)}`
    );
    for (const generate of ['server', 'client'] as const)
      expect(() => compile(clean, { generate, filename: '+layout.svelte' })).not.toThrow();
    const preview = generateProject(verified(), { instrument: true }).get(LAYOUT)!;
    expect(preview).not.toContain('google-site-verification');
    expect(preview).not.toContain('msvalidate');
    // Inside the head, before the integrations' tags and the author's own head code.
    const coded = run(verified(), { type: 'site.update', headCode: '<meta name="theme-x" content="y">' });
    const layout = generateProject(coded).get(LAYOUT)!;
    const head = layout.slice(layout.indexOf('<svelte:head>'), layout.indexOf('</svelte:head>'));
    const payload: string = JSON.parse(/\{#if !dev\}\{@html ("(?:[^"\\]|\\.)*")\}\{\/if\}/.exec(head)![1]);
    const clicks = `\n${linkEventsScript(coded.site)}`;
    expect(payload.endsWith(clicks)).toBe(true);
    expect(
      payload
        .slice(0, -clicks.length)
        .replace(`\n${formEventsScript(coded.site)}`, '')
        .split('\n')
    ).toEqual([
      `<meta name="google-site-verification" content="${GOOGLE}">`,
      `<meta name="msvalidate.01" content="${BING}">`,
      expect.stringContaining('usefathom'),
      '<meta name="theme-x" content="y">'
    ]);
    expect(verificationHead(fresh().site)).toBe('');
  });

  it('never holds a tag back for a visitor’s consent: a search engine checking the page must find it', () => {
    const asks = run(verified(), { type: 'site.update', privacyConsent: true });
    const head = publishedHead(asks);
    const template = head.slice(head.indexOf(`<template id="${CONSENT_TEMPLATE_ID}">`), head.indexOf('</template>'));
    expect(template).toContain('usefathom');
    expect(template).not.toContain('google-site-verification');
    expect(template).not.toContain('msvalidate');
    expect(
      head.startsWith(
        `<meta name="google-site-verification" content="${GOOGLE}">\n<meta name="msvalidate.01" content="${BING}">\n<template`
      )
    ).toBe(true);
    // A code alone asks nothing of the visitor: no banner while nothing waits.
    expect(showsConsent(run(fresh(), { type: 'site.update', verification: { google: GOOGLE }, privacyConsent: true }))).toBe(false);
  });

  it('makes again only the published layout when a code changes', () => {
    const cache = new GenerationCache();
    const made = (state: ProjectState) => {
      const out: string[] = [];
      for (const opts of [{}, { instrument: true }]) {
        expect([...generateProject(state, opts, cache)]).toEqual([...generateProject(state, opts)]);
        out.push(...cache.made);
      }
      return out;
    };
    let s = fresh();
    made(s);
    s = run(s, { type: 'site.update', verification: { google: GOOGLE } });
    expect(made(s)).toEqual(['layout#clean']);
    s = run(s, { type: 'site.update', verification: { bing: BING } });
    expect(made(s)).toEqual(['layout#clean']);
    s = run(s, { type: 'site.update', verification: { google: '', bing: '' } });
    expect(made(s)).toEqual(['layout#clean']);
    expect(generateProject(s).get(LAYOUT)).not.toContain('{@html');
  });

  it('leaves out, and reports, a code a hand edit left unusable, keeping the usable one', () => {
    const s = fresh();
    s.site.verification = { google: 'bad code"><script>', bing: BING };
    expect(verificationCode(s.site, 'google')).toBeNull();
    expect(verificationHead(s.site)).toBe(`<meta name="msvalidate.01" content="${BING}">`);
    expect(generateProject(s).get(LAYOUT)).not.toContain('<script>"');
    const found = validateState(s).filter((d) => d.code === 'VERIFICATION_INVALID');
    expect(found.map((d) => [d.site, d.severity])).toEqual([['verification.google', 'warning']]);
    expect(found[0].message).toMatch(/^Google Search Console has no verification code it can use/);
    for (const bad of ['x', 3, null, []]) {
      const t = fresh();
      t.site.verification = bad as never;
      expect(
        validateState(t)
          .filter((d) => d.code === 'VERIFICATION_INVALID')
          .map((d) => d.site),
        JSON.stringify(bad)
      ).toEqual(['verification']);
    }
    expect(validateState(verified()).filter((d) => d.code === 'VERIFICATION_INVALID')).toEqual([]);
    // A service Builder does not offer (a misspelt key) is reported, since it writes no tag.
    const misspelt = fresh();
    misspelt.site.verification = { googel: GOOGLE } as never;
    expect(verificationHead(misspelt.site)).toBe('');
    expect(
      validateState(misspelt)
        .filter((d) => d.code === 'VERIFICATION_INVALID')
        .map((d) => [d.site, d.message])
    ).toEqual([['verification.googel', expect.stringMatching(/^“googel” is not a search engine Builder verifies with/)]]);
    // Each warning leads to the section where the code is corrected.
    expect(destinationForDiagnostic(s, found[0])).toEqual({ kind: 'site', field: 'verification' });
  });
});

describe('the editor and the AI', () => {
  it('tells the AI the codes and integrations the website uses, outside the site’s own code', () => {
    const s = run(fresh(), { type: 'site.update', verification: { google: GOOGLE }, integrations: { fathom: { siteId: 'ABCDEFGH' } } });
    const site = projectSummary(s, 1).site as Record<string, unknown>;
    expect(site.verification).toEqual({ google: GOOGLE });
    expect(site.integrations).toEqual({ fathom: { siteId: 'ABCDEFGH' } });
    expect(site).not.toHaveProperty('siteCode');
    // Each on its own, and only what the website uses.
    const bingOnly = run(fresh(), { type: 'site.update', verification: { bing: BING } });
    expect((projectSummary(bingOnly, 1).site as Record<string, unknown>).verification).toEqual({ bing: BING });
    expect(projectSummary(bingOnly, 1).site).not.toHaveProperty('integrations');
    const broken = fresh();
    broken.site.verification = { google: 'bad code!', bing: BING };
    expect((projectSummary(broken, 1).site as Record<string, unknown>).verification).toEqual({ bing: BING });
    const none = projectSummary(fresh(), 1).site;
    expect(none).not.toHaveProperty('verification');
    expect(none).not.toHaveProperty('integrations');
  });

  it('offers the AI every service, and finds the section for it', () => {
    const props = (siteSeoToolSchema() as { properties: Record<string, { properties?: Record<string, unknown> }> }).properties;
    expect(Object.keys(props.verification.properties!)).toEqual(VERIFICATION_SERVICES.map((s) => s.id));
    expect(props.fathomSiteId).toMatchObject({ type: 'string' });
    const s = run(fresh(), { type: 'site.update', verification: { bing: BING } });
    expect(locate(s, { kind: 'site', field: 'verification' })).toEqual({
      ok: true,
      path: ['Site settings', 'Visibility', 'Search engine verification'],
      value: 'Bing Webmaster Tools'
    });
    expect(locate(fresh(), { kind: 'site', field: 'verification' })).toMatchObject({ ok: true, value: null });
  });

  it('holds a code typed while the AI changes the same service’s, and only that one', () => {
    const s = run(fresh(), { type: 'site.update', verification: { google: GOOGLE, bing: BING } });
    const google: EditOperation = { type: 'site.update', verification: { google: 'NEWgoogle123' } };
    const bing: EditOperation = { type: 'site.update', verification: { bing: 'FEDCBA9876543210' } };
    // A newer code for one service never replaces one held for the other.
    expect(fieldKey([google])).not.toBe(fieldKey([bing]));
    expect(fieldKey([google])).toBe(fieldKey([{ type: 'site.update', verification: { google: '' } }]));
    const base = (op: EditOperation) => readFields(s, [op])!.map((r) => (r.found ? r.value : undefined));
    expect(checkHeld(run(s, { type: 'site.update', verification: { bing: '' } }), [google], base(google)).kind).toBe('apply');
    expect(checkHeld(run(s, { type: 'site.update', verification: { google: 'OTHERcode1' } }), [google], base(google)).kind).toBe('changed');
    // The conflict says what each holds: the code typed, and the one saved meanwhile.
    expect(typedText(google)).toBe('NEWgoogle123');
    const now = readField(run(s, { type: 'site.update', verification: { google: 'OTHERcode1' } }), google)!;
    expect(now.found && shownField(google, now.value)).toBe('OTHERcode1');
    // The other way round: Bing's held code waits on Bing alone, and shows Bing's.
    expect(checkHeld(run(s, { type: 'site.update', verification: { google: '' } }), [bing], base(bing)).kind).toBe('apply');
    expect(checkHeld(run(s, { type: 'site.update', verification: { bing: 'ABCDEF0123456789' } }), [bing], base(bing)).kind).toBe('changed');
    expect(typedText(bing)).toBe('FEDCBA9876543210');
    const bingNow = readField(run(s, { type: 'site.update', verification: { bing: 'ABCDEF0123456789' } }), bing)!;
    expect(bingNow.found && shownField(bing, bingNow.value)).toBe('ABCDEF0123456789');
    // A removal types nothing, and one saved meanwhile shows as nothing.
    const clear: EditOperation = { type: 'site.update', verification: { bing: '' } };
    expect(typedText(clear)).toBe('');
    const cleared = readField(run(s, { type: 'site.update', verification: { bing: '' } }), bing)!;
    expect(cleared.found && shownField(bing, cleared.value)).toBe('');
  });
});
