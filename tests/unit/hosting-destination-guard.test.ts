/**
 * Named destinations fail closed (#4559): a destination never publishes where Production, or another destination,
 * does. The guard compares what each target resolves to at the host: the project or site and its account, a Worker's
 * name, a Pages alias as Cloudflare cuts it (28 characters), a Netlify alias, and the Git branches deployed from.
 */
import { describe, expect, it } from 'vitest';
import {
  aliasForms,
  destinationAliasProblem,
  destinationConflict,
  destinationNameProblem,
  hostingAliasable,
  PAGES_ALIAS_MAX,
  productionClaim,
  suggestedAlias,
  type ClaimedTarget
} from '@shared/hosting-destinations';

const pages = { provider: 'cloudflare', accountId: 'acc1', kind: 'pages' as const, siteId: 'my-site', siteName: 'my-site' };
const production = productionClaim(pages);
const alias = (label: string, a: string, id = `hd_${label}`): ClaimedTarget => ({ ...pages, label, destinationId: id, alias: a });
const whole = (label: string, t: Partial<ClaimedTarget>, id = `hd_${label}`): ClaimedTarget => ({
  ...pages,
  label,
  destinationId: id,
  alias: null,
  ...t
});

describe('the destination guard', () => {
  it('lets an alias on Production’s own target through: the live site never serves it', () => {
    expect(destinationConflict(alias('Staging', 'staging'), [production])).toBeNull();
  });

  it('refuses a destination on Production’s whole target, by the project’s name in its account whatever its case', () => {
    expect(destinationConflict(whole('Staging', { siteId: 'MY-SITE', siteName: 'MY-SITE' }), [production])).toMatch(
      /Staging and Production both publish to the Cloudflare/
    );
    // Another account's project of the same name is another project.
    expect(destinationConflict(whole('Staging', { accountId: 'acc2' }), [production])).toBeNull();
  });

  it('refuses the same Worker, Netlify site or Vercel project reached through another connection', () => {
    const worker = { provider: 'cloudflare', accountId: 'acc1', kind: 'worker' as const, siteId: 'api', siteName: 'api' };
    expect(destinationConflict(whole('QA', worker), [productionClaim(worker)])).not.toBeNull();
    const netlify = { provider: 'netlify', accountId: 'team-a', kind: 'site' as const, siteId: 'site-uuid', siteName: 'brochure' };
    // The site's own ID is the host's, whichever team or token listed it.
    expect(destinationConflict(whole('QA', { ...netlify, accountId: 'team-b' }), [productionClaim(netlify)])).not.toBeNull();
    const vercel = { provider: 'vercel', accountId: 'team', kind: 'site' as const, siteId: 'prj_1', siteName: 'shop' };
    expect(destinationConflict(whole('QA', { ...vercel, siteId: 'prj_2' }), [productionClaim(vercel)])).toMatch(/both publish to/);
  });

  it('tells a Worker from a Pages project of the same name, and a Vercel project by its ID or its name in its team', () => {
    const worker = { provider: 'cloudflare', accountId: 'acc1', kind: 'worker' as const, siteId: 'my-site', siteName: 'my-site' };
    expect(destinationConflict(whole('API', worker), [production])).toBeNull();
    const vercel = { provider: 'vercel', accountId: 'team-a', kind: 'site' as const, siteId: 'prj_1', siteName: 'shop' };
    // Renamed since: the same project, by its ID.
    expect(destinationConflict(whole('QA', { ...vercel, siteName: 'shop-renamed' }), [productionClaim(vercel)])).not.toBeNull();
    // Another team's project of the same name is another project.
    expect(destinationConflict(whole('QA', { ...vercel, accountId: 'team-b', siteId: 'prj_2' }), [productionClaim(vercel)])).toBeNull();
    expect(destinationConflict(whole('QA', { ...vercel, siteId: 'prj_2', siteName: 'blog' }), [productionClaim(vercel)])).toBeNull();
  });

  it('refuses two aliases Cloudflare serves at the same address, as it cuts them to 28 characters', () => {
    const long = 'a'.repeat(PAGES_ALIAS_MAX);
    expect(destinationConflict(alias('One', `${long}-one`), [alias('Two', `${long}-two`)])).toMatch(/both publish at/);
    // Different within the first 28 characters: two addresses.
    expect(destinationConflict(alias('One', 'client-review'), [alias('Two', 'client-reviews')])).toBeNull();
  });

  it('refuses aliases that differ only in what Cloudflare turns into hyphens', () => {
    expect(aliasForms('Fix/API', PAGES_ALIAS_MAX)).toContain('fix-api');
    expect(destinationConflict(alias('One', 'fix-api'), [alias('Two', 'Fix/API')])).not.toBeNull();
    // Runs of them as one, as Cloudflare is seen to serve them.
    expect(destinationConflict(alias('One', 'fix-api'), [alias('Two', 'Fix_/API')])).not.toBeNull();
  });

  it('refuses an alias the host deploys the live site from, or SiteOrigin Builder’s previews go to', () => {
    expect(destinationConflict(alias('Staging', 'main'), [production], { productionBranch: 'main' })).toMatch(/replace Production/);
    expect(destinationConflict(alias('Staging', 'siteorigin-preview'), [production])).toMatch(/previews/);
  });

  it('refuses an alias the project’s Git publishing pushes to, or a branch the host deploys', () => {
    expect(destinationConflict(alias('Staging', 'staging'), [production], { gitBranch: 'Staging' })).toMatch(/Git publishing/);
    const netlify = { provider: 'netlify', accountId: 't', kind: 'site' as const, siteId: 's', siteName: 'brochure' };
    const mine: ClaimedTarget = { ...netlify, label: 'QA', destinationId: 'hd_qa', alias: 'qa' };
    expect(destinationConflict(mine, [productionClaim(netlify)], { branches: ['dev', 'qa'] })).toMatch(/deploys the branch qa/);
    expect(destinationConflict(mine, [productionClaim(netlify)], { branches: ['dev'] })).toBeNull();
    // Every branch deployed: any alias may meet one.
    expect(destinationConflict(mine, [productionClaim(netlify)], { allBranches: true })).toMatch(/every branch/);
  });

  it('never compares a destination with itself', () => {
    const mine = alias('Staging', 'staging');
    expect(destinationConflict(mine, [production, mine])).toBeNull();
  });
});

describe('a destination’s name and alias', () => {
  it('takes a name once, never Production’s, and at most 40 characters', () => {
    expect(destinationNameProblem('Staging', [])).toBeNull();
    expect(destinationNameProblem('  ', [])).toMatch(/Name/);
    expect(destinationNameProblem('production', [])).toMatch(/live site/);
    expect(destinationNameProblem('staging ', ['Staging'])).toMatch(/Another destination/);
    expect(destinationNameProblem('x'.repeat(41), [])).toMatch(/40/);
  });

  it('offers an alias made of the name, within the host’s limit', () => {
    expect(suggestedAlias('Client Review', 'cloudflare')).toBe('client-review');
    expect(suggestedAlias('A very long destination name indeed', 'cloudflare').length).toBeLessThanOrEqual(PAGES_ALIAS_MAX);
    expect(suggestedAlias('A very long destination name indeed', 'cloudflare')).toBe('a-very-long-destination-name');
    expect(suggestedAlias('Client Review: Round 2!', 'netlify')).toBe('client-review-round-2');
  });

  it('takes an alias as one DNS label the host serves as it is', () => {
    expect(destinationAliasProblem('staging', 'cloudflare', 'my-site')).toBeNull();
    expect(destinationAliasProblem('Staging', 'cloudflare', 'my-site')).toMatch(/lower-case/);
    expect(destinationAliasProblem('a--b', 'netlify', 'site')).toMatch(/single hyphens/);
    expect(destinationAliasProblem('a'.repeat(29), 'cloudflare', 'my-site')).toMatch(/at most 28/);
    expect(destinationAliasProblem('deploy-preview-12', 'netlify', 'site')).toMatch(/Netlify uses/);
    expect(destinationAliasProblem('a'.repeat(30), 'netlify', 'n'.repeat(40))).toMatch(/too long/);
    expect(destinationAliasProblem('siteorigin-preview', 'cloudflare', 'my-site')).toMatch(/previews/);
  });

  it('is an alias only on a static Pages project or Netlify site', () => {
    expect(hostingAliasable('cloudflare', 'pages', 'static')).toBe(true);
    expect(hostingAliasable('netlify', 'site', 'static')).toBe(true);
    expect(hostingAliasable('cloudflare', 'worker', 'full')).toBe(false);
    expect(hostingAliasable('netlify', 'site', 'full')).toBe(false);
    expect(hostingAliasable('vercel', 'site', 'static')).toBe(false);
  });
});
