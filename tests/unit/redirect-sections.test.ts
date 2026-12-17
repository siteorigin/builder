/**
 * Redirects to a section their page does not have (#5729): the website's build follows each redirect page's link and
 * stops on one to a missing section, so Project health, the Redirects list, Import redirects, Test an address and the
 * build's own failure each name the redirect, and never take landing on the page for finding the section.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { parseRedirectImport } from '@shared/redirect-import';
import { siteEntries } from '@shared/collections';
import { planRedirectImport, redirectImportSteps } from '@pipeline/redirect-import';
import { createRedirectTracer } from '@generator/redirect-trace';
import { publishedState } from '@engine/published-state';
import { makeInstance } from '@engine/install';
import { createSectionCheck, missingRedirectSections, sectionId, visitorSectionId } from '@generator/redirect-sections';
import { explainBuildFailure, sectionLinkWarnings } from '../../src/main/export';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/** Business, About unchanged, at https://example.org/studio: as the issue reproduced it. */
function site() {
  return run(createStarterState('business', 'Studio', false), { type: 'site.update', baseUrl: 'https://example.org/studio' });
}

const aboutId = (s: ProjectState) => s.site.pageOrder.find((id) => s.pages[id].route === '/about/')!;

/** About with a section whose ID is `team`. */
function withTeam(s: ProjectState) {
  const owner = { kind: 'page' as const, id: aboutId(s) };
  return run(
    s,
    { type: 'node.insert', owner, parentId: null, primitive: 'stack', newNodeId: 'n_team' },
    { type: 'node.setContent', owner, nodeId: 'n_team', field: 'anchor', value: 'team' }
  );
}

const findings = (s: ProjectState) => validateState(s).filter((d) => d.code === 'REDIRECT_SECTION_MISSING');

describe('missing sections redirects lead to', () => {
  it('flags a redirect to a section About does not have at its row, as an error the export stops on', () => {
    const s = run(site(), { type: 'redirect.add', from: '/summer/', to: '/about/#team' });
    expect(findings(s)).toEqual([
      expect.objectContaining({
        severity: 'error',
        site: 'redirect:/summer/',
        message: expect.stringContaining('#team on About (/about/)')
      })
    ]);
    expect(findings(s)[0].message).toMatch(/website export stops/);
    // A source export warns before the project is built.
    expect(sectionLinkWarnings(s).join('\n')).toMatch(/\/summer\//);
  });

  it('passes a section the page has, under the site’s sub-path, and clears once the section exists', () => {
    const s = run(withTeam(site()), { type: 'redirect.add', from: '/summer/', to: '/about/?ref=mail#team' });
    expect(findings(s)).toEqual([]);
    expect(findings(run(site(), { type: 'redirect.add', from: '/summer/', to: '/about/#top' }))).toEqual([]);
    expect(findings(run(site(), { type: 'redirect.add', from: '/summer/', to: '/about/#main' }))).toEqual([]);
  });

  it('flags a query before the section, and every redirect along a chain, naming the one that names the section', () => {
    const s = run(
      site(),
      { type: 'redirect.add', from: '/summer/', to: '/about/?ref=x#team' },
      { type: 'redirect.add', from: '/campaign/', to: '/summer/?ref=mail' }
    );
    const found = findings(s);
    expect(found.map((d) => d.site).sort()).toEqual(['redirect:/campaign/', 'redirect:/summer/']);
    const chain = found.find((d) => d.site === 'redirect:/campaign/')!;
    expect(chain.message).toMatch(/leads through \/summer\/ to #team on About/);
    expect(chain.message).toMatch(/for \/summer\//);
  });

  it('names the redirect in the middle of a chain that names the section', () => {
    const s = run(
      site(),
      { type: 'redirect.add', from: '/c/', to: '/about/' },
      { type: 'redirect.add', from: '/b/', to: '/c/#team' },
      { type: 'redirect.add', from: '/a/', to: '/b/' }
    );
    expect(missingRedirectSections(s).map((m) => [m.from, m.by])).toEqual([
      ['/b/', '/b/'],
      ['/a/', '/b/']
    ]);
    expect(createRedirectTracer(s)('/a/')!.section).toMatchObject({ status: 'missing', by: '/b/' });
  });

  it('follows a redirect kept at a draft’s address, as the website does', () => {
    const s = structuredClone(
      run(
        site(),
        { type: 'page.create', pageId: 'pg_summer001', title: 'Summer', route: '/summer/' },
        { type: 'page.update', pageId: 'pg_summer001', draft: true }
      )
    );
    s.site.redirects = [
      { from: '/summer/', to: '/about/#team', custom: true },
      { from: '/campaign/', to: '/summer/', custom: true }
    ];
    expect(missingRedirectSections(s).find((m) => m.from === '/campaign/')?.by).toBe('/summer/');
  });

  it('holds #top to its spelling, as the build does', () => {
    expect(findings(run(site(), { type: 'redirect.add', from: '/summer/', to: '/about/#TOP' }))).toHaveLength(1);
  });

  it('only warns on a Node.js server, which follows no redirect page', () => {
    const s = run(site(), { type: 'site.update', deployTarget: 'node' }, { type: 'redirect.add', from: '/summer/', to: '/about/#team' });
    expect(findings(s)).toEqual([expect.objectContaining({ severity: 'warning', message: expect.stringMatching(/top of the page/) })]);
    expect(createRedirectTracer(s)('/summer/')!.section).toMatchObject({ status: 'missing', stops: false });
  });

  it('takes the section nearest the end of a chain, as the website does', () => {
    const s = run(
      withTeam(site()),
      { type: 'redirect.add', from: '/summer/', to: '/about/#team' },
      { type: 'redirect.add', from: '/campaign/', to: '/summer/#gone' }
    );
    // /summer/'s #team wins along the way, and About has it.
    expect(findings(s)).toEqual([]);
    expect(missingRedirectSections(s)).toEqual([]);
  });

  it('leaves out a redirect to a draft, which the website leaves out, and a file’s old address only warns', () => {
    const base = site();
    const draft = run(
      base,
      { type: 'page.update', pageId: aboutId(base), draft: true },
      { type: 'redirect.add', from: '/summer/', to: '/about/#team' }
    );
    expect(findings(draft)).toEqual([]);
    const file = run(site(), { type: 'redirect.add', from: '/s/brochure.pdf', to: '/about/#team' });
    expect(findings(file)).toEqual([expect.objectContaining({ severity: 'warning', message: expect.stringMatching(/top of the page/) })]);
  });

  it('reads a section as the build does, and says an entry’s page can only be checked by the build', () => {
    expect(sectionId('#%54eam')).toBe('Team');
    expect(sectionId('#')).toBeNull();
    const s = run(
      site(),
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'New kiln', publishedAt: '2026-04-01', draft: false }
    );
    const entry = siteEntries(s)[0];
    const check = createSectionCheck(s);
    expect(check({ to: entry.route }, '#team')).toEqual({ status: 'unknown', id: 'team' });
    expect(check({ to: 'https://example.com/' }, '#team')).toBeNull();
    expect(check({ to: '/about/', page: s.pages[aboutId(s)] }, '')).toBeNull();
    // Unchecked is no finding: the build says, and names the redirect.
    expect(findings(run(s, { type: 'redirect.add', from: '/old-kiln/', to: `${entry.route}#team` }))).toEqual([]);
  });
});

describe('a page whose IDs only the build knows', () => {
  it('says the section can only be checked by the build where the project’s own code works out an ID', () => {
    const s = structuredClone(
      run(
        site(),
        {
          type: 'component.createCode',
          name: 'Team list',
          source: '<script>\n  let { anchor = "crew" } = $props();\n</script>\n\n<section id={anchor}>Team</section>\n',
          properties: {}
        },
        { type: 'redirect.add', from: '/summer/', to: '/about/#team' }
      )
    );
    const def = Object.values(s.components).find((d) => d.owner === 'project')!;
    const about = s.pages[aboutId(s)];
    const node = makeInstance(def, {});
    about.nodes[node.id] = node;
    about.rootIds.push(node.id);
    expect(findings(s)).toEqual([]);
    expect(createRedirectTracer(s)('/summer/')!.section).toMatchObject({ status: 'unknown', id: 'team', by: '/summer/' });
  });
});

describe('IDs the project’s own code may leave out', () => {
  it('does not take an ID project code writes inside a condition for found', () => {
    const s = structuredClone(
      run(
        site(),
        {
          type: 'component.createCode',
          name: 'Team list',
          source: '<script>\n  let { show = false } = $props();\n</script>\n\n{#if show}<h2 id="team">Team</h2>{/if}\n',
          properties: {}
        },
        { type: 'redirect.add', from: '/summer/', to: '/about/#team' }
      )
    );
    const def = Object.values(s.components).find((d) => d.owner === 'project')!;
    const about = s.pages[aboutId(s)];
    const node = makeInstance(def, {});
    about.nodes[node.id] = node;
    about.rootIds.push(node.id);
    expect(createRedirectTracer(s)('/summer/')!.section).toMatchObject({ status: 'unknown', id: 'team' });
    // Nor is another ID it never writes taken for unchecked: that code has no ID it works out.
    s.site.redirects = [{ from: '/summer/', to: '/about/#crew', custom: true }];
    expect(findings(s)).toHaveLength(1);
  });
});

describe('a spread in a component’s script', () => {
  it('is no ID the markup writes, so a missing section is still found', () => {
    const s = structuredClone(
      run(
        site(),
        {
          type: 'component.createCode',
          name: 'Logo',
          source:
            '<script>\n  const picture = { ...{ src: "/logo.svg" }, alt: "Logo" };\n</script>\n\n<img src={picture.src} alt={picture.alt} />\n',
          properties: {}
        },
        { type: 'redirect.add', from: '/summer/', to: '/about/#team' }
      )
    );
    const def = Object.values(s.components).find((d) => d.owner === 'project')!;
    const about = s.pages[aboutId(s)];
    const node = makeInstance(def, {});
    about.nodes[node.id] = node;
    about.rootIds.push(node.id);
    expect(findings(s)).toHaveLength(1);
  });
});

describe('a script tag in a string of the markup', () => {
  it('leaves the markup after it read, so an ID it works out stays unchecked', () => {
    const s = structuredClone(
      run(
        site(),
        {
          type: 'component.createCode',
          name: 'Team',
          source: '<p>{"<script>"}</p><h2 id={anchor}>Team</h2>\n<script>\n  const anchor = "team";\n</script>\n',
          properties: {}
        },
        { type: 'redirect.add', from: '/summer/', to: '/about/#team' }
      )
    );
    const def = Object.values(s.components).find((d) => d.owner === 'project')!;
    const about = s.pages[aboutId(s)];
    const node = makeInstance(def, {});
    about.nodes[node.id] = node;
    about.rootIds.push(node.id);
    expect(findings(s)).toEqual([]);
  });
});

describe('Import redirects', () => {
  const plan = (s: ProjectState, text: string) => planRedirectImport(s, parseRedirectImport(text));

  it('checks the same section destinations for the editor preview and the final import', () => {
    const state = withTeam(site());
    const input = '/old/ /about/#team 301\n/older/ /about/#unknown 302';
    const preview = redirectImportSteps(state, parseRedirectImport(input));
    let result = preview.next();
    while (!result.done) result = preview.next();
    expect(result.value).toEqual(plan(state, input));
    expect(result.value.rows[0].section).toBeUndefined();
    expect(result.value.rows[1].section).toMatchObject({ missing: true, stops: true });
  });

  it('adds the line, saying its section is missing, and a real section says nothing', () => {
    const p = plan(site(), '/summer/ /about/#team 301');
    expect(p.ops).toHaveLength(1);
    expect(p.rows[0].problem).toBeUndefined();
    expect(p.rows[0].note).toBeUndefined();
    expect(p.rows[0].section).toEqual({
      stops: true,
      missing: true,
      text: expect.stringMatching(/About \(\/about\/\) has no section with the ID “team”/)
    });
    expect(plan(withTeam(site()), '/summer/ /about/#team 301').rows[0].section).toBeUndefined();
  });

  it('names the redirect already kept that names the section, for a line leading through it', () => {
    const s = run(site(), { type: 'redirect.add', from: '/summer/', to: '/about/#team' });
    const row = plan(s, '/campaign/ /summer/').rows[0];
    expect(row.section).toMatchObject({
      missing: true,
      stops: true,
      text: expect.stringMatching(/comes from the redirect from \/summer\//)
    });
  });

  it('checks the section at the end of a chain made by the lines pasted together', () => {
    const p = plan(site(), ['/campaign/ /summer/?ref=mail', '/summer/ /about/#team'].join('\n'));
    expect(p.rows.map((r) => r.section?.missing)).toEqual([true, true]);
  });
});

describe('Test an address', () => {
  it('lands on the page but does not take the section for found, naming the redirect that names it', () => {
    const s = run(
      site(),
      { type: 'redirect.add', from: '/summer/', to: '/about/?ref=x#team' },
      { type: 'redirect.add', from: '/campaign/', to: '/summer/' }
    );
    const t = createRedirectTracer(s)('/campaign/')!;
    expect(t.landing).toBe('/studio/about/?ref=x#team');
    expect(t.section).toMatchObject({ status: 'missing', id: 'team', by: '/summer/' });
    expect(createRedirectTracer(withTeam(s))('/campaign/')!.section).toMatchObject({ status: 'present', id: 'team' });
  });

  it('checks the section a pasted address names itself, as no redirect’s fault and nothing a build stops on (#6470)', () => {
    const s = run(withTeam(site()), { type: 'redirect.add', from: '/summer/', to: '/about/' });
    const trace = createRedirectTracer(s);
    const old = trace('/summer/?ref=brochure#visits')!;
    expect(old.landing).toBe('/studio/about/?ref=brochure#visits');
    expect(old.section).toMatchObject({ status: 'missing', id: 'visits', stops: false });
    expect(old.section!.by).toBeUndefined();
    expect(trace('/summer/?ref=brochure#team')!.section).toMatchObject({ status: 'present', id: 'team' });
    expect(trace('https://example.org/studio/summer/#visits')!.section).toMatchObject({ status: 'missing', id: 'visits' });
    expect(trace('/summer/?ref=brochure')!.section).toBeUndefined();
    expect(trace('/summer/#')!.section).toBeUndefined();
    // Only the pasted address is out of date: nothing is wrong with the project.
    expect(findings(s)).toEqual([]);
    expect(missingRedirectSections(s)).toEqual([]);
  });

  it('checks it on a page reached with no redirect, but not at a draft, where visitors get no page', () => {
    const s = withTeam(site());
    expect(createRedirectTracer(s)('/about/#visits')).toMatchObject({ hops: [], section: { status: 'missing', id: 'visits' } });
    expect(createRedirectTracer(s)('/about/#team')!.section).toMatchObject({ status: 'present' });
    const draft = run(
      s,
      { type: 'page.update', pageId: aboutId(s), draft: true },
      { type: 'redirect.add', from: '/summer/', to: '/about/' },
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'New kiln', publishedAt: '2026-04-01', draft: true }
    );
    expect(createRedirectTracer(draft)(`${siteEntries(draft)[0].route}#team`)).toMatchObject({ end: { kind: 'entry', draft: true } });
    expect(createRedirectTracer(draft)(`${siteEntries(draft)[0].route}#team`)!.section).toBeUndefined();
    expect(createRedirectTracer(draft)('/about/#visits')!.section).toBeUndefined();
    expect(createRedirectTracer(draft)('/summer/#visits')!.section).toBeUndefined();
  });

  it('checks the section a redirect names over the visitor’s own', () => {
    const s = run(withTeam(site()), { type: 'redirect.add', from: '/summer/', to: '/about/#team' });
    expect(createRedirectTracer(s)('/summer/#visits')!.section).toMatchObject({ status: 'present', id: 'team', by: '/summer/' });
    const gone = run(withTeam(site()), { type: 'redirect.add', from: '/summer/', to: '/about/#visits' });
    expect(createRedirectTracer(gone)('/summer/#team')!.section).toMatchObject({
      status: 'missing',
      id: 'visits',
      by: '/summer/',
      stops: true
    });
  });

  it('reads the visitor’s section as a browser does', () => {
    const trace = createRedirectTracer(withTeam(site()));
    expect(trace('/about/#%74eam')!.section).toMatchObject({ status: 'present', id: 'team' });
    expect(trace('/about/#team:~:text=Our%20people')!.section).toMatchObject({ status: 'present', id: 'team' });
    expect(trace('/about/#:~:text=Our%20people')!.section).toBeUndefined();
    expect(trace('/about/#TOP')!.section).toBeUndefined();
    expect(trace('/about/#Team')!.section).toMatchObject({ status: 'missing', id: 'Team' });
    expect(visitorSectionId('#a%2Fb%zz')).toBe('a/b%zz');
    expect(visitorSectionId('#caf%C3%A9')).toBe('café');
  });

  it('says a section the visitor asked for on an entry’s page can’t be checked', () => {
    const s = run(
      site(),
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'New kiln', publishedAt: '2026-04-01', draft: false }
    );
    const trace = createRedirectTracer(s);
    const { route } = siteEntries(s)[0];
    expect(trace(`${route}#team`)!.section).toEqual({ status: 'unknown', id: 'team', stops: false });
    // Every page has these, an entry's too.
    expect(trace(`${route}#main`)!.section).toBeUndefined();
    expect(trace(`${route}#Top`)!.section).toBeUndefined();
  });
});

describe('a build stopped by a redirect to a missing section', () => {
  /** SvelteKit 3's refusal, as printed: the address and ID in backticks, then the pages holding the links. */
  const refusal = (path: string, id: string, ...referrers: string[]) =>
    `[prerender_missing_id] The following pages contain links to \`${path}#${id}\`, but no element with \`id="${id}"\` exists on \`${path}\`:\n${referrers.map((r) => `  - ${r}`).join('\n')}`;

  it('names the redirect under the site’s sub-path, with its row to change it in', () => {
    const s = run(site(), { type: 'redirect.add', from: '/summer/', to: '/about/#team' });
    const live = publishedState(s);
    const r = explainBuildFailure(live, { error: 'Prerendering failed', logs: [refusal('/studio/about/', 'team', '/studio/summer/')] });
    expect(r.message).toMatch(/the redirect from \/summer\/ sends visitors to #team on About/);
    expect(r.fixes).toEqual([{ kind: 'site', field: 'redirects', from: '/summer/' }]);
    // SvelteKit's own line stays in the technical details, out of the visible warnings (#6260).
    expect(r.warnings.join('\n')).not.toMatch(/prerender_missing_id|following pages contain/);
    expect(r.details).toContain('[prerender_missing_id]');
  });

  it('reads an ID with a space, as SvelteKit prints a decoded %20', () => {
    const live = publishedState(run(site(), { type: 'redirect.add', from: '/summer/', to: '/about/#team%20bio' }));
    const r = explainBuildFailure(live, { error: 'Prerendering failed', logs: [refusal('/studio/about/', 'team bio', '/studio/summer/')] });
    expect(r.fixes).toEqual([{ kind: 'site', field: 'redirects', from: '/summer/' }]);
  });

  it('never blames a redirect for a header link its page shows to another page', () => {
    const live = publishedState(run(withTeam(site()), { type: 'redirect.add', from: '/summer/', to: '/about/#team' }));
    const r = explainBuildFailure(live, { error: 'Prerendering failed', logs: [refusal('/studio/contact/', 'team', '/studio/summer/')] });
    expect(r.fixes).toBeUndefined();
    expect(r.message).not.toMatch(/redirect/);
  });

  it('names each redirect the build named, and leaves a page’s own link to Project health', () => {
    const s = run(
      site(),
      { type: 'redirect.add', from: '/summer/', to: '/about/#team' },
      { type: 'redirect.add', from: '/campaign/', to: '/summer/' }
    );
    const live = publishedState(s);
    const r = explainBuildFailure(live, {
      error: 'Prerendering failed',
      logs: [refusal('/studio/about/', 'team', '/studio/summer/', '/studio/campaign/', '/studio/contact/')]
    });
    expect(r.message).toMatch(/2 redirects send visitors to sections their pages do not have/);
    expect(r.fixes?.map((f) => (f as { from?: string }).from).sort()).toEqual(['/campaign/', '/summer/']);
    // Each named in the editor's words, SvelteKit's own line kept to the details (#6260).
    expect(r.warnings.every((w) => w.startsWith('The redirect from '))).toBe(true);
    expect(r.warnings).toHaveLength(2);
    // A page's own link, with no redirect at its address, is the links Project health lists.
    const other = explainBuildFailure(live, {
      error: 'Prerendering failed',
      logs: [refusal('/studio/about/', 'team', '/studio/contact/')]
    });
    expect(other.fixes).toBeUndefined();
    expect(other.message).toMatch(/a link goes to a section its page does not have/);
  });
});
