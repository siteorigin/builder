/**
 * Personalize with AI for the whole site (#5507): the parts of a starter a draft may rewrite (each still exactly as its
 * kit made it, across every page and the shared header and footer), what it leaves (the author's own changes, sections
 * of facts only they have), the requests to the bundled model, and the one edit that writes it all: one History entry,
 * one Undo, written only where the author hasn't changed anything meanwhile.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { isUntouchedStarterPart, starterPartKey, starterPartMarks, starterPartsOf } from '@shared/starter-parts';
import {
  PERSONALIZE_SITE_LABEL,
  contactBaseValue,
  contactIdentity,
  contactSeen,
  noticeContactChanges,
  settleContactBase,
  personalizeSitePlan,
  siteContactOf,
  siteSummaryText,
  type ContactBase,
  type ContactView,
  type PersonalizeProgress,
  type SiteDraft
} from '@shared/personalize';
import { planSitePersonalization, type SiteJob } from '@pipeline/personalize-site';
import { inventsNumbers, readSiteSection, siteSectionPrompt } from '@agent/personalize';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import { createBundledModel, type BundledModelRuntime } from '../../src/main/bundled-model';
import { createPersonalizer } from '../../src/main/personalize';
import { ProjectSession } from '../../src/main/project/session';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';

const NAME = 'Kestrel Coffee Roasters';
const BRIEF = { doing: 'We roast coffee in Leeds for home brewers and cafés', next: 'Order a bag of beans' };
const INPUT = { name: NAME, brief: BRIEF };

const business = () => createStarterState('business', NAME, false);
const studio = () => createStarterState('studio', NAME, false);

const said = (text: string): ModelEvent[] => [{ type: 'done', stopReason: 'end', text, toolCalls: [] }];

/** A model that rewrites every piece it is asked for, as the keys the request names. */
class Writer implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private reply: (prompt: string, n: number) => ModelEvent[] | Promise<ModelEvent[]> = (p) => said(answer(p))) {}
  capabilities() {
    return {
      toolCalling: 'native',
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: false,
      contextWindowTokens: 32000,
      maxOutputTokens: 4096
    } as ModelCapabilities;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const first = req.items[0];
    for (const ev of await this.reply(first.kind === 'user' ? first.text : '', this.requests.length)) yield ev;
  }
}

/** A key as words with no number in them, as a draft gives none the owner didn't: "k2" is "Kestrel b". */
const wordsFor = (key: string) => `Kestrel ${key.replace(/^k(\d+)$/, (_m, n: string) => String.fromCharCode(96 + Number(n)))}`;

/** The answer to a request: each key it asks for, filled in. */
function answer(prompt: string): string {
  const out: Record<string, unknown> = {};
  for (const m of prompt.matchAll(
    /^- "(\w+)": (an array of (?:one paragraph|(\d+) paragraphs)|text|its search description|the page’s search title)/gm
  )) {
    if (m[2].startsWith('an array'))
      out[m[1]] = Array.from({ length: m[3] ? Number(m[3]) : 1 }, (_, i) => `Kestrel paragraph ${String.fromCharCode(97 + i)}.`);
    else out[m[1]] = wordsFor(m[1]);
  }
  return JSON.stringify(out);
}

function runtimeFor(adapter: AgentModelAdapter): BundledModelRuntime {
  return {
    state: () => 'ready',
    model: () => 'siteorigin-local',
    open: () => ({ adapter, model: 'siteorigin-local' }),
    onChange: () => () => undefined
  };
}

const sectionsOf = (s: ProjectState, title: string) => {
  const page = Object.values(s.pages).find((p) => p.title === title)!;
  return { page, nodes: page.rootIds.map((id) => page.nodes[id] as InstanceNode) };
};
const named = (s: ProjectState, title: string, componentId: string) => {
  const { page, nodes } = sectionsOf(s, title);
  const n = nodes.find((x) => s.components[x.definitionId]?.componentId === componentId)!;
  return { page, node: n };
};

describe('the parts a kit made', () => {
  it('are marked for every page, Home included, its search settings, and the shared header and footer, all untouched', () => {
    for (const s of [business(), studio(), createStarterState('journal', NAME, false)]) {
      const parts = starterPartsOf(s);
      const home = s.pages[s.site.homePageId];
      expect(parts).toContainEqual({ kind: 'section', pageId: home.id, nodeId: home.rootIds[1] });
      expect(parts).toContainEqual({ kind: 'shell', part: 'footer' });
      for (const p of parts) {
        expect(Object.hasOwn(s.manifest.starterParts!, starterPartKey(p))).toBe(true);
        expect(isUntouchedStarterPart(s, p)).toBe(true);
      }
    }
  });

  it('are not marked on a blank site or the showcase', () => {
    expect(createStarterState('blank', NAME, false).manifest.starterParts).toBeUndefined();
    expect(planSitePersonalization(createStarterState('blank', NAME, false))).toEqual({
      jobs: [],
      seo: [],
      skipped: { edited: 0, details: 0, failed: 0 }
    });
  });
});

describe('what a whole-site draft rewrites', () => {
  it('reaches every page of a multi-page starter, the header and footer, and each page’s search settings', () => {
    const s = studio();
    const plan = planSitePersonalization(s);
    const pages = new Set(plan.jobs.flatMap((j) => (j.part.kind === 'section' ? [s.pages[j.part.pageId].title] : [])));
    expect([...pages].sort()).toEqual(['About', 'Contact', 'Home', 'Process', 'Work']);
    expect(plan.jobs.some((j) => j.part.kind === 'shell' && j.part.part === 'header')).toBe(true);
    expect(plan.jobs.some((j) => j.part.kind === 'shell' && j.part.part === 'footer')).toBe(true);
    expect(plan.seo.map((j) => j.title).sort()).toEqual(['About', 'Contact', 'Home', 'Process', 'Work']);
    // The home page's opening, and the cards of its services.
    const hero = plan.jobs.find((j) => j.nodeId === s.pages[s.site.homePageId].rootIds[0])!;
    expect(hero.fields.map((f) => f.prop)).toEqual(['eyebrow', 'heading', 'lead', 'primaryLabel', 'secondaryLabel']);
    expect(hero.fields.find((f) => f.prop === 'primaryLabel')!.leadsTo).toBe("the site's “Contact” page");
    const services = named(s, 'Home', 'features.grid');
    const cards = plan.jobs.filter((j) => j.nodeId === services.node.id).flatMap((j) => j.fields);
    expect(cards.filter((f) => f.prop === 'items').map((f) => f.field)).toContain('description');
  });

  it('leaves the site’s name, contact details, navigation, a page title heading and sections of facts only the author has', () => {
    const s = business();
    const plan = planSitePersonalization(s);
    const fields = plan.jobs.flatMap((j) => j.fields.map((f) => ({ ...f, where: j.where })));
    const words = fields.flatMap((f) => (Array.isArray(f.current) ? f.current : [f.current]));
    expect(words).not.toContain(NAME);
    expect(words.some((w) => /example\.com|555/.test(w))).toBe(false);
    expect(fields.some((f) => f.prop === 'links' || f.prop === 'contact' || f.prop === 'copyright' || f.prop === 'siteName')).toBe(false);
    // Testimonials, the team, the figures, the clients' names, the questions and answers and the contact details.
    for (const [page, id] of [
      ['Home', 'testimonials.grid'],
      ['Home', 'stats.row'],
      ['Home', 'logos.strip'],
      ['About', 'team.grid'],
      ['Contact', 'faq.list']
    ])
      expect(plan.jobs.some((j) => j.nodeId === named(s, page, id).node.id)).toBe(false);
    expect(plan.skipped).toEqual({ edited: 0, details: 5, failed: 0 });
  });

  it('rewrites the words around the contact details, never the details themselves', () => {
    const s = business();
    const contact = named(s, 'Contact', 'contact.details').node;
    const job = planSitePersonalization(s).jobs.find((j) => j.nodeId === contact.id)!;
    expect(job.fields.map((f) => f.prop)).toContain('lead');
    expect(job.fields.some((f) => f.prop === 'items')).toBe(false);
  });

  it('leaves a list of figures with its words, though its values aren’t text', () => {
    const s = business();
    const { node } = named(s, 'Contact', 'contact.details');
    const items = node.props.items as Array<Record<string, unknown>>;
    node.props.items = items.map((it, i) => ({ ...it, value: i + 12 }));
    s.manifest.starterParts = starterPartMarks(s);
    expect(planSitePersonalization(s).jobs.some((j) => j.nodeId === node.id)).toBe(false);
    // Nor a list with no values at all: nothing says what its rows are.
    node.props.items = items.map((it) => ({ ...it, value: '' }));
    s.manifest.starterParts = starterPartMarks(s);
    expect(planSitePersonalization(s).jobs.some((j) => j.nodeId === node.id)).toBe(false);
  });

  it('leaves a heading that just names its page', () => {
    const s = studio();
    const work = named(s, 'Work', 'intro.page').node;
    expect(work.props.heading).toBe('Work');
    const fields = planSitePersonalization(s)
      .jobs.filter((j) => j.nodeId === work.id)
      .flatMap((j) => j.fields);
    expect(fields.some((f) => f.prop === 'heading')).toBe(false);
  });

  it('leaves a rich text with bold or other marks, which plain new words would lose', () => {
    const s = business();
    const { node } = named(s, 'Home', 'content.media');
    const body = node.props.body as Array<{ spans: Array<Record<string, unknown>> }>;
    expect(body.some((b) => b.spans.some((sp) => sp.strong))).toBe(true);
    const fields = planSitePersonalization(s)
      .jobs.filter((j) => j.nodeId === node.id)
      .flatMap((j) => j.fields);
    expect(fields.some((f) => f.prop === 'body')).toBe(false);
    // The same words without the bold are rewritten.
    node.props.body = body.map((b) => ({ ...b, spans: [{ text: b.spans.map((sp) => sp.text).join('') }] }));
    s.manifest.starterParts = starterPartMarks(s);
    const plain = planSitePersonalization(s)
      .jobs.filter((j) => j.nodeId === node.id)
      .flatMap((j) => j.fields);
    expect(plain.find((f) => f.prop === 'body')?.current).toHaveLength(body.length);
  });

  it('reaches a section’s placements inside an element that holds them', () => {
    const s = business();
    const home = s.pages[s.site.homePageId];
    const hero = home.rootIds[0];
    home.nodes.n_wrap = { id: 'n_wrap', kind: 'element', tag: 'section', children: [hero] } as never;
    home.rootIds = ['n_wrap', ...home.rootIds.slice(1)];
    s.manifest.starterParts = starterPartMarks(s);
    const job = planSitePersonalization(s).jobs.find((j) => j.nodeId === hero)!;
    expect(job.part).toEqual({ kind: 'section', pageId: home.id, nodeId: 'n_wrap' });
    expect(job.fields.map((f) => f.prop)).toContain('heading');
  });

  it('skips a section the author has changed, keeps its untouched siblings, and takes it back once it is restored', () => {
    const s = business();
    const { page, node } = named(s, 'About', 'content.media');
    const was = node.props.heading;
    node.props.heading = 'Our own words';
    const plan = planSitePersonalization(s);
    expect(plan.jobs.some((j) => j.nodeId === node.id)).toBe(false);
    expect(plan.jobs.some((j) => j.part.kind === 'section' && j.part.pageId === page.id)).toBe(true);
    expect(plan.skipped.edited).toBe(1);
    // A style is a change too.
    node.props.heading = was;
    expect(planSitePersonalization(s).jobs.some((j) => j.nodeId === node.id)).toBe(true);
    node.styles = { base: { color: 'red' } } as never;
    expect(planSitePersonalization(s).jobs.some((j) => j.nodeId === node.id)).toBe(false);
  });

  it('leaves a page’s search settings once its title or settings change', () => {
    const s = business();
    const about = sectionsOf(s, 'About').page;
    about.seo = { ...about.seo, description: 'Ours.' };
    expect(planSitePersonalization(s).seo.some((j) => j.pageId === about.id)).toBe(false);
  });
});

describe('the requests to the model', () => {
  const job = (): SiteJob => planSitePersonalization(business()).jobs[0];

  it('names each piece, what it says now, where a button leads, and the keys to reply with', () => {
    const prompt = siteSectionPrompt(INPUT, job());
    expect(prompt).toContain(`Business name: ${JSON.stringify(NAME)}`);
    expect(prompt).toContain("a button that leads to the site's “Contact” page");
    expect(prompt).toContain('Reply with a JSON object with exactly these keys:');
    expect(prompt).toMatch(/^- "k1": text, at most \d+ characters$/m);
  });

  it('keeps each piece it can use, and leaves the rest as they are', () => {
    const j = job();
    const reply = {
      k1: 'Small-batch roasters',
      k2: 'Founded 1998, roasting for 25 years',
      k3: 'x'.repeat(5000),
      k4: j.fields[3].current,
      k5: ''
    };
    expect(readSiteSection(reply, j, INPUT)).toEqual([{ prop: 'eyebrow', value: 'Small-batch roasters' }]);
  });

  it('never lets a number the owner didn’t give through', () => {
    expect(inventsNumbers('Open 7 days a week', INPUT)).toBe(true);
    expect(inventsNumbers('Fresh coffee in Leeds', INPUT)).toBe(false);
    expect(inventsNumbers('Since 2019', { name: NAME, brief: { ...BRIEF, doing: 'Roasting since 2019' } })).toBe(false);
  });

  it('writes a rich text’s paragraphs as paragraphs', () => {
    const s = studio();
    const j = planSitePersonalization(s).jobs.find((x) => x.fields.some((f) => Array.isArray(f.current)))!;
    const rich = j.fields.find((f) => Array.isArray(f.current))!;
    const got = readSiteSection({ [rich.key]: ['First.', 'Second.'] }, j, INPUT);
    expect(got).toEqual([{ prop: rich.prop, value: ['First.', 'Second.'] }]);
  });
});

describe('main’s whole-site draft', () => {
  const request = { requestId: 'r1', opening: 'w', revision: 3, ...BRIEF, scope: 'site' as const };

  it('asks for each part in turn, saying how far it has got, and returns what it wrote with what it left', async () => {
    const adapter = new Writer();
    const model = createBundledModel();
    model.attach(runtimeFor(adapter));
    const heard: PersonalizeProgress[] = [];
    const p = createPersonalizer({ model, aiOn: () => true, progress: (x) => heard.push(x) });
    const state = business();
    state.site.identity = { email: 'orders@kestrel.coffee' };
    const plan = planSitePersonalization(state);
    const r = await p.draft({ state, revision: 3, readOnly: null }, request, () => true);
    if (!r.ok || !('site' in r)) throw new Error(JSON.stringify(r));
    // Site details as the draft found it is no guide to what the author changed (#6974): the brief keeps that.
    expect(Object.keys(r.site)).not.toContain('contact');
    const total = plan.jobs.length + plan.seo.length;
    expect(adapter.requests).toHaveLength(total);
    expect(heard.at(-1)).toEqual({ requestId: 'r1', done: total, total });
    expect(r.site.name).toBe(NAME);
    expect(r.site.sections.length).toBe(plan.jobs.length);
    expect(r.site.seo.map((x) => x.pageId).sort()).toEqual(plan.seo.map((x) => x.pageId).sort());
    expect(r.site.skipped).toEqual({ edited: 0, details: 5, failed: 0 });
    // The SEO request knows what the page's sections say once rewritten.
    const seo = adapter.requests.at(-1)!.items[0];
    expect(seo.kind === 'user' && seo.text).toContain('Kestrel');
  });

  it('tells the search request only the headings rewritten for this business, never a starter’s own', async () => {
    // Each section leaves its heading as it is (""), so every heading is still the starter's.
    const keep = (prompt: string) => {
      const out = JSON.parse(answer(prompt)) as Record<string, unknown>;
      for (const m of prompt.matchAll(/^- "(\w+)" \(Heading[,)]/gm)) out[m[1]] = '';
      return JSON.stringify(out);
    };
    const adapter = new Writer((prompt) => said(keep(prompt)));
    const model = createBundledModel();
    model.attach(runtimeFor(adapter));
    const p = createPersonalizer({ model, aiOn: () => true });
    const state = business();
    const plan = planSitePersonalization(state);
    const r = await p.draft({ state, revision: 3, readOnly: null }, request, () => true);
    if (!r.ok || !('site' in r)) throw new Error(JSON.stringify(r));
    const asked = adapter.requests.map((q) => (q.items[0].kind === 'user' ? q.items[0].text : ''));
    expect(asked.slice(0, plan.jobs.length).some((t) => /^- "\w+" \(Heading[,)]/m.test(t))).toBe(true);
    for (const t of asked.slice(plan.jobs.length)) expect(t).not.toContain('whose sections are headed');
  });

  it('counts a part whose replies can’t be used, and carries on with the rest', async () => {
    const adapter = new Writer((prompt, n) => (n <= 2 ? said('Sorry, I cannot help with that.') : said(answer(prompt))));
    const model = createBundledModel();
    model.attach(runtimeFor(adapter));
    const p = createPersonalizer({ model, aiOn: () => true });
    const state = business();
    const r = await p.draft({ state, revision: 3, readOnly: null }, request, () => true);
    if (!r.ok || !('site' in r)) throw new Error(JSON.stringify(r));
    expect(r.site.skipped.failed).toBe(1);
    expect(r.site.sections.length).toBe(planSitePersonalization(state).jobs.length - 1);
  });

  it('asks again for a reply with none of the keys asked for, and counts a search request that fails', async () => {
    const state = business();
    const plan = planSitePersonalization(state);
    // The first section answers `{}` twice; the last request (a page's search settings) can't be read either time.
    const total = plan.jobs.length + plan.seo.length;
    const adapter = new Writer((prompt, n) => (n <= 2 ? said('{}') : n >= total + 1 ? said('no') : said(answer(prompt))));
    const model = createBundledModel();
    model.attach(runtimeFor(adapter));
    const p = createPersonalizer({ model, aiOn: () => true });
    const r = await p.draft({ state, revision: 3, readOnly: null }, request, () => true);
    if (!r.ok || !('site' in r)) throw new Error(JSON.stringify(r));
    expect(adapter.requests).toHaveLength(total + 2);
    expect(r.site.skipped.failed).toBe(2);
    expect(r.site.seo).toHaveLength(plan.seo.length - 1);
  });

  it('stops at once when cancelled, with nothing to write', async () => {
    let p: ReturnType<typeof createPersonalizer>;
    const adapter = new Writer((prompt, n) => {
      if (n === 2) p.cancel('r1');
      return said(answer(prompt));
    });
    const model = createBundledModel();
    model.attach(runtimeFor(adapter));
    p = createPersonalizer({ model, aiOn: () => true });
    const r = await p.draft({ state: business(), revision: 3, readOnly: null }, request, () => true);
    expect(r).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(adapter.requests).toHaveLength(2);
  });

  it('says so when nothing is left to rewrite', async () => {
    const model = createBundledModel();
    model.attach(runtimeFor(new Writer()));
    const p = createPersonalizer({ model, aiOn: () => true });
    const state = createStarterState('blank', NAME, false);
    expect(await p.draft({ state, revision: 3, readOnly: null }, request, () => true)).toMatchObject({ ok: false, reason: 'changed' });
  });
});

const NONE = { edited: 0, details: 0, failed: 0 };

/** What Site details holds for each contact detail now, as the brief takes it when the author enters one. */
const baseOf = (state: ProjectState): ContactBase => ({
  email: siteContactOf(state, 'email'),
  phone: siteContactOf(state, 'phone'),
  address: siteContactOf(state, 'address')
});

/** A whole-site draft of `state`, every piece rewritten as the Writer would. */
function draftOf(state: ProjectState): SiteDraft {
  const plan = planSitePersonalization(state);
  return {
    name: state.site.name,
    sections: plan.jobs.map((j) => ({
      part: j.part,
      nodeId: j.nodeId,
      fields: readSiteSection(JSON.parse(answer(siteSectionPrompt(INPUT, j))), j, INPUT)
    })),
    seo: plan.seo.map((j) => ({ pageId: j.pageId, seoTitle: `Kestrel ${j.title}`, description: `Kestrel’s ${j.title} page.` })),
    skipped: plan.skipped
  };
}

describe('writing a whole-site draft', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('writes only what is still as the kit made it, and leaves a site renamed meanwhile alone', () => {
    const s = business();
    const draft = draftOf(s);
    const { node } = named(s, 'Home', 'cta.banner');
    node.props.heading = 'Changed while it drafted';
    const plan = personalizeSitePlan(s, draft, { email: 'hello@kestrel.coffee' }, baseOf(s))!;
    const touched = plan.operations.flatMap((op) => (op.type === 'instance.setProp' ? [op.nodeId] : []));
    expect(touched).not.toContain(node.id);
    expect(plan.summary.skipped.edited).toBe(1);
    expect(plan.operations.at(-1)).toEqual({ type: 'site.update', identity: { email: 'hello@kestrel.coffee' } });
    s.site.name = 'Another name';
    expect(personalizeSitePlan(s, draft)).toBeNull();
  });

  it('keeps a contact detail the author set in Site details while it drafted, and counts search settings changed meanwhile', () => {
    const s = business();
    const base = baseOf(s);
    const draft = draftOf(s);
    s.site.identity = { email: 'orders@kestrel.coffee' };
    const about = sectionsOf(s, 'About').page;
    about.seo = { ...about.seo, description: 'Ours.' };
    const plan = personalizeSitePlan(s, draft, { email: 'hello@kestrel.coffee', phone: '0113 496 0000' }, base)!;
    expect(plan.operations.at(-1)).toEqual({ type: 'site.update', identity: { telephone: '0113 496 0000' } });
    expect(plan.operations.some((op) => op.type === 'page.update' && op.pageId === about.id)).toBe(false);
    expect(plan.summary.skipped.edited).toBe(1);
    expect(plan.summary.kept).toEqual(['email']);
    // Nothing of the card's left to set: no Site details edit at all.
    expect(personalizeSitePlan(s, draft, { email: 'hello@kestrel.coffee' }, base)!.operations.some((op) => op.type === 'site.update')).toBe(
      false
    );
  });

  it('counts a section asked for in several requests once, written or changed', () => {
    const s = studio();
    const draft = draftOf(s);
    const long = draft.sections.find((d, i) => draft.sections.findIndex((x) => x.nodeId === d.nodeId) !== i)!;
    expect(long).toBeDefined();
    const pageId = long.part.kind === 'section' ? long.part.pageId : '';
    const page = s.pages[pageId];
    const written = personalizeSitePlan(s, draft)!.summary.pages.find((p) => p.title === page.title)!.sections;
    expect(written).toBe(
      new Set(draft.sections.filter((d) => d.part.kind === 'section' && d.part.pageId === pageId).map((d) => d.nodeId)).size
    );
    (page.nodes[long.nodeId] as InstanceNode).props.heading = 'Ours';
    const plan = personalizeSitePlan(s, draft)!;
    expect(plan.summary.skipped.edited).toBe(1);
    expect(plan.summary.pages.find((p) => p.title === page.title)!.sections).toBe(written - 1);
  });

  it('says what it changed and what it left, concisely', () => {
    expect(
      siteSummaryText({
        pages: [
          { title: 'Home', sections: 5 },
          { title: 'About', sections: 2 }
        ],
        header: true,
        footer: true,
        seo: 3,
        contact: true,
        kept: [],
        skipped: { edited: 1, details: 2, failed: 0 }
      })
    ).toBe(
      'Rewrote 7 sections on 2 pages, the header and footer and 3 pages’ search settings. Your contact details are set in Site details. Left as they were: 1 part you had already changed and 2 sections that need your own details, such as testimonials or team members.'
    );
    expect(
      siteSummaryText({ pages: [], header: false, footer: false, seo: 0, contact: false, kept: ['email', 'address'], skipped: NONE })
    ).toBe('Kept the email and address you changed in Site details.');
  });

  it('is one History entry that one Undo takes back whole, the site, its search settings and contact details as they were', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-personalize-site-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, business());
    try {
      const before = structuredClone({ site: session.state.site, pages: session.state.pages });
      const plan = personalizeSitePlan(
        session.state,
        draftOf(session.state),
        { email: 'hello@kestrel.coffee', phone: '0113 496 0000' },
        baseOf(session.state)
      )!;
      expect(plan.summary.pages.map((p) => p.title)).toEqual(['Home', 'About', 'Contact']);
      const entries = session.historyInfo().entries.length;
      const r = await session.apply(
        { operations: plan.operations, expectedRevision: session.revision },
        { label: 'Personalize with AI: whole site', source: 'user' }
      );
      expect(r.ok).toBe(true);
      expect(session.historyInfo().entries.length).toBe(entries + 1);
      const home = session.state.pages[session.state.site.homePageId];
      expect((home.nodes[home.rootIds[0]] as InstanceNode).props.heading).toBe('Kestrel b');
      expect(home.seo.description).toBe('Kestrel’s Home page.');
      expect(session.state.site.identity?.email).toBe('hello@kestrel.coffee');
      // The footer's sample contact details follow Site details.
      const footer = session.state.site.shell.footer;
      expect(JSON.stringify(footer.nodes)).toContain('hello@kestrel.coffee');
      const undone = await session.undoEntry(r.entryId!);
      expect(undone.ok).toBe(true);
      expect({ site: session.state.site, pages: session.state.pages }).toEqual(before);
      for (const p of starterPartsOf(session.state)) expect(isUntouchedStarterPart(session.state, p)).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('changes nothing when any of its edits is refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-personalize-site-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, business());
    try {
      const before = structuredClone(session.state.pages);
      const plan = personalizeSitePlan(session.state, draftOf(session.state))!;
      const broken: EditOperation[] = [
        ...plan.operations,
        {
          type: 'instance.setProp',
          owner: { kind: 'page', id: session.state.site.homePageId },
          nodeId: 'n_missing',
          prop: 'heading',
          value: 'x'
        }
      ];
      const entries = session.historyInfo().entries.length;
      const r = await session.apply({ operations: broken, expectedRevision: session.revision }, { label: 'Personalize', source: 'user' });
      expect(r.ok).toBe(false);
      expect(session.state.pages).toEqual(before);
      expect(session.historyInfo().entries.length).toBe(entries);
    } finally {
      await session.close();
    }
  });
});

describe('contact details changed in Site details since the brief took them (#6974)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const GIVEN = { email: 'hello@kestrel.coffee', phone: '0113 496 0000' };
  const identityOf = (plan: ReturnType<typeof personalizeSitePlan>) =>
    plan!.operations.flatMap((op) => (op.type === 'site.update' ? [op.identity] : []));
  /** The project with Site details' contact details `identity`, and History listing `entries`. */
  const view = (
    identity: Record<string, string> | undefined,
    entries: Array<{ id: string; label: string; applied: boolean }> = []
  ): ContactView => {
    const state = business();
    if (identity) state.site.identity = identity;
    return { state, history: { entries } };
  };
  const card = (applied: boolean) => ({ id: 'e1', label: PERSONALIZE_SITE_LABEL, applied });
  const author = { id: 'e2', label: 'Site details', applied: true };
  it('keeps an email changed in Site details before the draft was asked for, and sets the phone still wanted', () => {
    const s = business();
    s.site.identity = { email: 'old@kestrel.coffee' };
    // Entered in the brief while Site details held the old email and no phone.
    const base = baseOf(s);
    s.site.identity = { email: 'orders@kestrel.coffee' };
    // Drafted from the site as it is now: what it held when the draft was asked for is no guide.
    const plan = personalizeSitePlan(s, draftOf(s), GIVEN, base)!;
    expect(identityOf(plan)).toEqual([{ telephone: '0113 496 0000' }]);
    expect(plan.contact).toEqual({ telephone: '0113 496 0000' });
    expect(plan.summary.kept).toEqual(['email']);
    expect(plan.summary.contact).toBe(true);
    expect(siteSummaryText(plan.summary)).toContain('Kept the email you changed in Site details.');
  });

  it('keeps a deliberate clear, and one changed while the draft was written, and sets one still as it was', () => {
    const s = business();
    s.site.identity = { email: 'old@kestrel.coffee', telephone: '0113 000 0000', address: '1 Wharf Street, Leeds' };
    const base = baseOf(s);
    expect(base).toEqual({ email: 'old@kestrel.coffee', phone: '0113 000 0000', address: '1 Wharf Street, Leeds' });
    const draft = draftOf(s);
    s.site.identity = { telephone: '0113 999 9999', address: '1 Wharf Street, Leeds' };
    const plan = personalizeSitePlan(s, draft, { ...GIVEN, address: '2 Mill Lane,  Leeds' }, base)!;
    expect(identityOf(plan)).toEqual([{ address: '2 Mill Lane, Leeds' }]);
    expect(plan.summary.kept).toEqual(['email', 'phone']);
    // A base of nothing is no wildcard: Site details holding a detail now is a change.
    expect(personalizeSitePlan(s, draft, GIVEN, { email: '', phone: '' })!.summary.kept).toEqual(['phone']);
  });

  it('sets a detail entered again, or chosen, after Site details changed, and one it already holds, for the samples', () => {
    const s = business();
    s.site.identity = { email: 'orders@kestrel.coffee', telephone: '0113 496 0000' };
    // Entered, or chosen with Use this email, against what Site details holds now.
    const plan = personalizeSitePlan(s, draftOf(s), GIVEN, baseOf(s))!;
    expect(identityOf(plan)).toEqual([{ email: 'hello@kestrel.coffee', telephone: '0113 496 0000' }]);
    expect(plan.summary.kept).toEqual([]);
    // One Site details already holds is no change of the author's, whatever its base.
    expect(personalizeSitePlan(s, draftOf(s), GIVEN, { email: '', phone: null })!.summary.kept).toEqual(['email']);
  });

  it('never sets a detail with no base, or one Site details won’t take', () => {
    const s = business();
    expect(personalizeSitePlan(s, draftOf(s), GIVEN, {})!.summary.kept).toEqual(['email', 'phone']);
    const plan = personalizeSitePlan(s, draftOf(s), { email: 'hello@office', phone: '0113 496 0000' }, { email: '', phone: '' })!;
    expect(identityOf(plan)).toEqual([{ telephone: '0113 496 0000' }]);
    expect(plan.summary.kept).toEqual([]);
  });

  it('marks a detail Site details was seen to change for good, even back again, and to the brief’s own value', () => {
    let base: ContactBase = { email: 'old@kestrel.coffee', phone: '', address: '' };
    // Set by hand to the very address the brief gives, then cleared: the author's change and the author's clear.
    base = noticeContactChanges(view({ email: 'old@kestrel.coffee' }), view({ email: 'hello@kestrel.coffee' }, [author]), GIVEN, base);
    expect(base).toEqual({ email: null, phone: '', address: '' });
    const after = noticeContactChanges(view({ email: 'hello@kestrel.coffee' }, [author]), view(undefined, [author]), GIVEN, base);
    expect(after).toBe(base);
    const s = view(undefined).state;
    const plan = personalizeSitePlan(s, draftOf(s), GIVEN, base)!;
    expect(identityOf(plan)).toEqual([{ telephone: '0113 496 0000' }]);
    expect(plan.summary.kept).toEqual(['email']);
    // A detail not given is never marked, nor one with no base; a change elsewhere in Site details is none of theirs.
    const fresh: ContactBase = { phone: '', address: '' };
    expect(noticeContactChanges(view(undefined), view({ address: '1 Wharf Street, Leeds', email: 'x@y.co' }), GIVEN, fresh)).toBe(fresh);
    const mine: ContactBase = { email: '', phone: '' };
    expect(noticeContactChanges(view({ email: '' }), view({ email: '', address: '1 Wharf Street, Leeds' }), GIVEN, mine)).toBe(mine);
  });

  it('takes the card’s own draft, its Undo and its Redo as the card’s, and any other change as the author’s', () => {
    const base: ContactBase = { email: '', phone: '' };
    const written = { email: 'hello@kestrel.coffee', telephone: '0113 496 0000' };
    // Written, undone and redone: History says the card's own entry moved with each.
    expect(noticeContactChanges(view(undefined), view(written, [card(true)]), GIVEN, base)).toBe(base);
    expect(noticeContactChanges(view(written, [card(true)]), view(undefined, [card(false)]), GIVEN, base)).toBe(base);
    expect(noticeContactChanges(view(undefined, [card(false)]), view(written, [card(true)]), GIVEN, base)).toBe(base);
    // Undone, a retry sets both again.
    const s = view(undefined).state;
    expect(identityOf(personalizeSitePlan(s, draftOf(s), GIVEN, base))).toEqual([written]);
    // Cleared by hand while the draft stands, with History's entry as it was: the author's clear, kept after its Undo too.
    const cleared = noticeContactChanges(
      view(written, [card(true)]),
      view({ telephone: '0113 496 0000' }, [card(true), author]),
      GIVEN,
      base
    );
    expect(cleared).toEqual({ email: null, phone: '' });
    const u = view(undefined, [card(false), author]).state;
    expect(personalizeSitePlan(u, draftOf(u), GIVEN, cleared)!.summary.kept).toEqual(['email']);
    expect(identityOf(personalizeSitePlan(u, draftOf(u), GIVEN, cleared))).toEqual([{ telephone: '0113 496 0000' }]);
    // An entry of the card's History lets go of is no move of the card's: a change beside it is the author's.
    expect(noticeContactChanges(view(written, [card(true)]), view({ telephone: '0113 496 0000' }), GIVEN, base)).toEqual({
      email: null,
      phone: ''
    });
  });

  it('takes a jump through History that moves the author’s steps with the card’s as the author’s', () => {
    const base: ContactBase = { email: '', phone: '' };
    // The draft set the phone; the author set the email; both undone, then redone, in one step each. Which step changed
    // which detail is not said, so neither is taken for the draft's: both are kept unless the author chooses them.
    const both = { email: 'orders@kestrel.coffee', telephone: '0113 496 0000' };
    const redone = [card(true), author];
    const undone = [card(false), { ...author, applied: false }];
    expect(noticeContactChanges(view(both, redone), view(undefined, undone), GIVEN, base)).toEqual({ email: null, phone: null });
    expect(noticeContactChanges(view(undefined, undone), view(both, redone), GIVEN, base)).toEqual({ email: null, phone: null });
  });

  it('marks, as the card starts watching, a detail Site details changed while it couldn’t see, but not the brief’s own', () => {
    const base: ContactBase = { email: 'old@kestrel.coffee', phone: '', address: '' };
    const s = view({ email: 'orders@kestrel.coffee', telephone: '0113 496 0000' }).state;
    expect(settleContactBase(s, GIVEN, base)).toEqual({ email: null, phone: '', address: '' });
    const still: ContactBase = { email: 'orders@kestrel.coffee', phone: '' };
    expect(settleContactBase(s, GIVEN, still)).toBe(still);
    expect(settleContactBase(s, {}, base)).toBe(base);
    // What the card last saw decides, when it saw anything: the card's own Redo of an older draft is no change of the
    // author's, and a change to the brief's own value while it couldn't see is.
    const fresh: ContactBase = { email: 'sales@kestrel.coffee', phone: '' };
    expect(settleContactBase(s, GIVEN, fresh, { email: 'orders@kestrel.coffee', phone: '0113 496 0000' })).toBe(fresh);
    expect(settleContactBase(s, GIVEN, fresh, { email: 'orders@kestrel.coffee', phone: '' })).toEqual({
      email: 'sales@kestrel.coffee',
      phone: null
    });
    // A clear while it couldn't see.
    const cleared = view(undefined).state;
    expect(settleContactBase(cleared, GIVEN, still, { email: 'orders@kestrel.coffee', phone: '' })).toEqual({ email: null, phone: '' });
    expect(settleContactBase(cleared, GIVEN, still)).toEqual({ email: null, phone: '' });
  });

  it('says what Site details holds now for each detail given, leaving out one too long to keep whole', () => {
    expect(contactSeen(view({ email: 'orders@kestrel.coffee' }).state, GIVEN)).toEqual({ email: 'orders@kestrel.coffee', phone: '' });
    expect(contactSeen(view(undefined).state, {})).toEqual({});
    const long = view({ address: 'a'.repeat(301), telephone: '0113 496 0000' }).state;
    expect(contactSeen(long, { phone: '0113 496 0000', address: '1 Wharf Street' })).toEqual({ phone: '0113 496 0000' });
    expect(contactSeen(view({ address: 'a'.repeat(300) }).state, { address: 'x' })).toEqual({ address: 'a'.repeat(300) });
  });

  it('takes a base too long to compare as changed', () => {
    expect(contactBaseValue('a'.repeat(300))).toBe('a'.repeat(300));
    expect(contactBaseValue('a'.repeat(301))).toBeNull();
  });

  it('takes the brief’s detail as Site details keeps it', () => {
    expect(contactIdentity({ phone: ' 0113  496\t0000 ', address: ' 1  Wharf Street ' })).toEqual({
      telephone: '0113 496 0000',
      address: '1 Wharf Street'
    });
  });

  it('keeps the newer email through the draft’s Undo and a retry, while setting the phone each time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-personalize-site-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, business());
    try {
      const base = baseOf(session.state);
      // The author's own Site details edit after answering the brief.
      const own = await session.apply(
        { operations: [{ type: 'site.update', identity: { email: 'orders@kestrel.coffee' } }], expectedRevision: session.revision },
        { label: 'Site details', source: 'user' }
      );
      expect(own.ok).toBe(true);
      const write = async () => {
        const plan = personalizeSitePlan(session.state, draftOf(session.state), GIVEN, base)!;
        expect(identityOf(plan)).toEqual([{ telephone: '0113 496 0000' }]);
        const r = await session.apply(
          { operations: plan.operations, expectedRevision: session.revision },
          { label: 'Personalize with AI: whole site', source: 'user' }
        );
        expect(r.ok).toBe(true);
        expect(session.state.site.identity).toMatchObject({ email: 'orders@kestrel.coffee', telephone: '0113 496 0000' });
        return r.entryId!;
      };
      const first = await write();
      expect((await session.undoEntry(first)).ok).toBe(true);
      expect(session.state.site.identity?.email).toBe('orders@kestrel.coffee');
      expect(session.state.site.identity?.telephone).toBeUndefined();
      await write();
    } finally {
      await session.close();
    }
  });
});
