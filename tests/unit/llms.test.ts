/**
 * Issue 588: llms.txt, llms-full.txt and the Markdown copies of pages and entries, for AI agents. They list only the
 * documents search engines may list (published and not noindex), say what each one shows as clean Markdown, and the
 * pages link to their copies.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { InstanceNode, ProjectState, RichText } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { generateProject, pageFile, entryFile } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { documentMarkdown, generateLlmsTxt } from '@generator/llms';
import { agentDiscovery } from '@shared/llms';
import { validateRoute } from '@shared/routes';
import { entryRoute } from '@shared/collections';
import { archivePages } from '@shared/archives';
import { runSeoAudit } from '@pipeline/seo-audit';
import { applyOperations } from '@pipeline/apply';
import { heldAsMedia } from '../../src/main/project/versions';
import { ProjectSession } from '../../src/main/project/session';
import { projectSummary } from '../../src/agent/context';
import { run, seoSite } from './fixtures/seo-site';
import { createStarterState } from '@catalogue/starters';
import { markdownDesigns } from './fixtures/llms-designs';
import { richTextMarkdown } from '@generator/markdown';

const SECRET = 'PRIVATE-SENTINEL-7f3a';

const discovery = (s: ProjectState, on = true) => run(s, { type: 'site.update', llmsFull: on, markdownMirrors: on });
const files = (s: ProjectState) => generateProject(s);
const llmsTxt = (s: ProjectState) => files(s).get('static/llms.txt');
const discoveryFiles = (s: ProjectState) =>
  [...files(s).keys()].filter((p) => /^static\/(llms(-full)?\.txt|(.*\/)?index\.html\.md)$/.test(p)).sort();
/** Place a catalogue component (by its component ID) or one of the project's own designs (by its definition ID). */
const insert = (s: ProjectState, pageId: string, component: string, props: Record<string, unknown>) => {
  const which = s.components[component]?.owner === 'project' ? { definitionId: component } : { componentId: component };
  const r = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: pageId }, ...which, props } as never]);
  return { state: r.state, nodeId: r.results[0].nodeId as string };
};
const postRoute = (s: ProjectState) => entryRoute(s.collections.posts, s.collections.posts.entries.en_spring)!;
/**
 * The SEO site with the managed designs the Markdown writer is read through. Foundation's sections are code
 * components, whose words the writer cannot know (generator/markdown.ts), so what it makes of headings, rich text,
 * lists, quotes, buttons, cards and feeds is shown on designs of the project's own.
 */
const designedSite = () => {
  const site = seoSite();
  return { ...site, d: markdownDesigns(site.state) };
};

describe('llms.txt', () => {
  it('lists the published, indexable pages and entries with their own descriptions, under the site’s name and summary', () => {
    const { state } = seoSite();
    expect(agentDiscovery(state.site)).toEqual({ llmsTxt: true, llmsFull: false, markdownMirrors: false, summary: state.site.description });
    expect(llmsTxt(state)).toBe(
      [
        '# Riverside Studio',
        '',
        '> A pottery studio by the river, with classes for beginners and a shop of handmade work.',
        '',
        '## Pages',
        '',
        '- [Home](https://example.com/studio/): Pottery classes for beginners and a shop of handmade bowls, cups and plates, by the river in town.',
        '- [Services](https://example.com/studio/services/): Weekly wheel classes, private lessons and commissioned tableware made to order in the studio.',
        `- [${state.collections.posts.settings.name}](https://example.com/studio/blog/): A pottery studio by the river, with classes for beginners and a shop of handmade work.`,
        '',
        `## ${state.collections.posts.settings.name}`,
        '',
        `- [Spring pottery classes](https://example.com/studio${postRoute(state)}): Spring wheel classes open for bookings: six weeks of throwing, trimming and glazing.`,
        ''
      ].join('\n')
    );
  });

  it('never lists drafts or noindex pages and entries, or anything of them', () => {
    const { state, services } = seoSite();
    let s = run(
      state,
      { type: 'page.update', pageId: services, noindex: true },
      { type: 'page.create', pageId: 'pg_secret', title: `Draft ${SECRET}`, route: '/launch/' },
      { type: 'page.update', pageId: 'pg_secret', draft: true, description: SECRET },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_draft', title: `Unpublished ${SECRET}`, draft: true, excerpt: SECRET }
    );
    s = discovery(s);
    const text = llmsTxt(s)!;
    expect(text).not.toContain('Services');
    expect(text).not.toContain(SECRET);
    expect(text).toContain('Spring pottery classes');
    // No copy of the draft or of the noindex page, and nothing of them in the full text.
    const out = files(s);
    expect(discoveryFiles(s)).toEqual(
      [
        'static/index.html.md',
        'static/blog/index.html.md',
        'static/llms-full.txt',
        'static/llms.txt',
        `static${postRoute(s)}index.html.md`
      ].sort()
    );
    for (const p of discoveryFiles(s)) expect(out.get(p)).not.toContain(SECRET);
    expect(out.get('static/llms-full.txt')).not.toContain('Weekly wheel classes');
  });

  it('is turned off by the author, and its full text and copies are only written when asked for', () => {
    const { state } = seoSite();
    expect(discoveryFiles(state)).toEqual(['static/llms.txt']);
    const off = run(state, { type: 'site.update', llmsTxt: false });
    expect(off.site.llmsTxt).toBe(false);
    expect(discoveryFiles(off)).toEqual([]);
    // The copies and the full text stand on their own, and each without the other.
    expect(discoveryFiles(discovery(off))).toEqual(
      [
        'static/index.html.md',
        'static/blog/index.html.md',
        'static/llms-full.txt',
        'static/services/index.html.md',
        `static${postRoute(state)}index.html.md`
      ].sort()
    );
    expect(discoveryFiles(run(state, { type: 'site.update', llmsFull: true }))).toEqual(['static/llms-full.txt', 'static/llms.txt']);
    expect(discoveryFiles(run(state, { type: 'site.update', markdownMirrors: true }))).toEqual(
      [
        'static/index.html.md',
        'static/blog/index.html.md',
        'static/llms.txt',
        'static/services/index.html.md',
        `static${postRoute(state)}index.html.md`
      ].sort()
    );
    expect(llmsTxt(run(state, { type: 'site.update', markdownMirrors: true }))).not.toContain('llms-full.txt');
    expect(llmsTxt(run(state, { type: 'site.update', llmsFull: true }))).toContain('- [Services](https://example.com/studio/services/): ');
  });

  it('links to the Markdown copies and the full text when the site writes them', () => {
    const s = discovery(seoSite().state);
    const text = llmsTxt(s)!;
    expect(text).toContain(
      'The full text of every page and post listed here is in [llms-full.txt](https://example.com/studio/llms-full.txt).'
    );
    expect(text).toContain('- [Home](https://example.com/studio/index.html.md): ');
    expect(text).toContain('- [Services](https://example.com/studio/services/index.html.md): ');
    expect(text).toContain(`- [Spring pottery classes](https://example.com/studio${postRoute(s)}index.html.md): `);
  });

  it('writes links relative to each file without a public URL, so they hold in any folder', () => {
    let s = run(discovery(seoSite().state), { type: 'site.update', baseUrl: '' });
    s = run(s, { type: 'page.update', pageId: s.site.homePageId, description: '' });
    const out = files(s);
    expect(out.get('static/llms.txt')).toContain('- [Services](./services/index.html.md): ');
    expect(out.get('static/llms.txt')).toContain('[llms-full.txt](./llms-full.txt)');
    expect(out.get('static/services/index.html.md')).toContain('URL: ../services/');
    expect(out.get('static/llms-full.txt')).toContain('URL: ./services/');
    // Two folders down, a post's copy climbs both.
    const depth = postRoute(s).split('/').filter(Boolean).length;
    expect(depth).toBe(2);
    expect(out.get(`static${postRoute(s)}index.html.md`)).toContain(`URL: ../../${postRoute(s).slice(1)}`);
  });

  it('opens with the author’s summary, and writes titles and words that look like Markdown literally', () => {
    const { state, services } = seoSite();
    const s = run(
      state,
      { type: 'site.update', llmsSummary: '  Hand-thrown  pottery\nby the river.  ' },
      { type: 'page.update', pageId: services, title: 'Classes [new]\n# and *more*' }
    );
    expect(s.site.llmsSummary).toBe('Hand-thrown pottery by the river.');
    const text = llmsTxt(s)!;
    expect(text).toContain('> Hand-thrown pottery by the river.\n');
    expect(text).toContain('- [Classes \\[new\\] # and \\*more\\*](https://example.com/studio/services/): ');
    // Exactly one line per document: nothing a title holds starts a line of its own.
    expect(text.split('\n').filter((l) => l.startsWith('- ['))).toHaveLength(4);
    expect(run(s, { type: 'site.update', llmsSummary: '' }).site.llmsSummary).toBeUndefined();
    // A summary or description that starts like a heading or a list stays words in its quote.
    for (const [summary, quoted] of [
      ['# Release notes', '> \\# Release notes'],
      ['- First', '> \\- First'],
      ['1. First', '> 1\\. First'],
      ['`code` here', '> \\`code\\` here']
    ])
      expect(llmsTxt(run(s, { type: 'site.update', llmsSummary: summary }))).toContain(`\n${quoted}\n`);
  });

  it('writes words that look like Markdown literally in a document, and keeps a line break as a line break', () => {
    const { state, home, d } = designedSite();
    const body: RichText = [
      { type: 'p', spans: [{ text: '## Details' }] },
      { type: 'p', spans: [{ text: '>quoted' }] },
      { type: 'p', spans: [{ text: '1. First\n2) Second\n---' }] },
      { type: 'p', spans: [{ text: '12 River Lane\nTownsville' }] }
    ];
    const s = insert(discovery(state), home, d.text, { heading: '', body }).state;
    const md = files(s).get('static/index.html.md')!;
    expect(md).toContain('\\## Details\n\n\\>quoted\n\n1\\. First\\\n2\\) Second\\\n\\---\n\n12 River Lane\\\nTownsville');
  });

  it('previews the summary as it is typed, for the same documents', () => {
    const { state } = seoSite();
    expect(generateLlmsTxt(state, { summary: 'Typed so far' })).toBe(
      llmsTxt(state)!.replace(`> ${state.site.description}`, '> Typed so far')
    );
    expect(generateLlmsTxt(state, { summary: '' })).toBe(llmsTxt(state));
  });

  it('keeps a collection’s entries under its own heading, whatever it is called', () => {
    const { state } = seoSite();
    const s = run(state, { type: 'collection.update', collectionId: 'posts', name: 'Pages' } as never);
    expect(s.collections.posts.settings.name).toBe('Pages');
    const text = llmsTxt(s)!;
    expect(text.match(/^## Pages$/gm)).toHaveLength(2);
    expect(text.split('## Pages')[2]).toContain('Spring pottery classes');
    expect(text.split('## Pages')[1]).not.toContain('Spring pottery classes');
  });
});

describe('Markdown copies', () => {
  const BODY: RichText = [
    {
      type: 'p',
      spans: [
        { text: 'We throw, ' },
        { text: 'trim', strong: true },
        { text: ' and glaze. See ' },
        { text: 'our services', link: { type: 'page', target: 'pg_services' } },
        { text: '.' }
      ]
    },
    { type: 'h3', spans: [{ text: 'What to bring' }] },
    { type: 'ul', items: [[{ text: 'An apron' }], [{ text: 'Old clothes' }]] }
  ];

  /**
   * Home with a text section and questions, and Foundation's table. `release` places Foundation's own text section and
   * FAQ; otherwise the project's designs stand in for them.
   */
  function richHome({ release = false } = {}) {
    const site = designedSite();
    let s = discovery(site.state);
    const home = site.home;
    const text = insert(s, home, release ? 'content.text' : site.d.text, { heading: 'How classes run', body: BODY });
    s = text.state;
    s = insert(s, home, release ? 'faq.list' : site.d.faq, {
      heading: 'Questions',
      ...(release ? { lead: '', eyebrow: '' } : {}),
      items: [{ id: 'q1', question: 'Do I need experience?', answer: 'No. Beginners are welcome.' }]
    }).state;
    s = insert(s, home, 'data.table', {
      heading: 'Timetable',
      caption: 'Weekly classes',
      table: {
        columns: [
          { id: 'col_day', label: 'Day' },
          { id: 'col_class', label: 'Class | level' }
        ],
        rows: [
          { id: 'row_mon', cells: { col_day: 'Monday', col_class: 'Wheel | beginners' } },
          { id: 'row_any', cells: { col_class: 'Glazing' } }
        ]
      }
    }).state;
    return { s, home, services: site.services, textNode: text.nodeId, d: site.d };
  }

  it('keeps a design’s headings, paragraphs, lists, links and questions with their answers, and the theme’s table, without the header and footer', () => {
    const { s } = richHome();
    const md = files(s).get('static/index.html.md')!;
    expect(md.startsWith('# Home\n\nURL: https://example.com/studio/\n\n> Pottery classes for beginners')).toBe(true);
    // The page's own headings sit under its title.
    expect(md).toContain('\n### How classes run\n');
    expect(md).toContain('We throw, **trim** and glaze. See [our services](https://example.com/studio/services/).');
    expect(md).toContain('#### What to bring\n\n- An apron\n- Old clothes');
    expect(md).toContain('**Do I need experience?**\n\nNo. Beginners are welcome.');
    expect(md).toContain(
      '### Timetable\n\n**Weekly classes**\n\n| Day | Class \\| level |\n| --- | --- |\n| Monday | Wheel \\| beginners |\n|   | Glazing |'
    );
    // The shared header's menu and the footer are not the page's content.
    const header = s.site.shell.header.rootIds.map((id) => s.site.shell.header.nodes[id] as InstanceNode)[0];
    expect(header).toBeTruthy();
    expect(md).not.toContain('Skip to');
    expect(md.match(/\[Services\]/g)).toBeNull();
    const footer = generateProject(s).get('src/lib/siteorigin/shell/Footer.svelte') ?? '';
    const footerWords = [...s.site.shell.footer.rootIds]
      .flatMap((id) => Object.values((s.site.shell.footer.nodes[id] as InstanceNode).props ?? {}))
      .filter((v): v is string => typeof v === 'string' && v.length > 6);
    expect(footer.length + footerWords.length).toBeGreaterThan(0);
    for (const words of footerWords) expect(md).not.toContain(words);
  });

  it('writes a table column’s alignment, and its cells’ marks and links, keeping each cell on its row (issue #1901)', () => {
    const { s: s0, home, services } = richHome({ release: true });
    const table = Object.entries(s0.pages[home].nodes).find(
      ([, n]) => n.kind === 'instance' && (n.props as Record<string, unknown>)?.heading === 'Timetable'
    )![0];
    const owner = { kind: 'page' as const, id: home };
    const s = applyOperations(s0, [
      { type: 'instance.editTable', owner, nodeId: table, prop: 'table', action: 'alignColumn', columnId: 'col_class', value: 'end' },
      {
        type: 'instance.editTable',
        owner,
        nodeId: table,
        prop: 'table',
        action: 'setCell',
        rowId: 'row_mon',
        columnId: 'col_class',
        value: `**Wheel** | *beginners*, [book](${s0.pages[services].route})`
      }
    ]).state;
    const md = files(s).get('static/index.html.md')!;
    expect(md).toContain(
      '| Day | Class \\| level |\n| --- | ---: |\n| Monday | **Wheel** \\| *beginners*, [book](https://example.com/studio/services/) |\n|   | Glazing |'
    );
  });

  it('writes the table’s heading at the level its placement chooses', () => {
    const { s, home } = richHome({ release: true });
    const table = Object.entries(s.pages[home].nodes).find(
      ([, n]) => n.kind === 'instance' && (n.props as Record<string, unknown>)?.heading === 'Timetable'
    )![0];
    const r = applyOperations(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: table, prop: 'headingLevel', value: 'h1' }
    ]).state;
    const md = files(r).get('static/index.html.md')!;
    // One level under the page's own title, as every heading of the page is.
    expect(md).toContain('\n## Timetable\n');
    expect(md).not.toContain('### Timetable');
  });

  it('keeps the table of Foundation’s sections, without the header and footer', () => {
    // What a Foundation site's own sections say, as the app ships them.
    const { s } = richHome({ release: true });
    const md = files(s).get('static/index.html.md')!;
    expect(md.startsWith('# Home\n\nURL: https://example.com/studio/\n\n> Pottery classes for beginners')).toBe(true);
    expect(md).toContain(
      '### Timetable\n\n**Weekly classes**\n\n| Day | Class \\| level |\n| --- | --- |\n| Monday | Wheel \\| beginners |\n|   | Glazing |'
    );
    // The shared header's menu and the footer are not the page's content.
    const header = s.site.shell.header.rootIds.map((id) => s.site.shell.header.nodes[id] as InstanceNode)[0];
    expect(header).toBeTruthy();
    expect(md).not.toContain('Skip to');
    expect(md.match(/\[Services\]/g)).toBeNull();
    const footer = generateProject(s).get('src/lib/siteorigin/shell/Footer.svelte') ?? '';
    const footerWords = [...s.site.shell.footer.rootIds]
      .flatMap((id) => Object.values((s.site.shell.footer.nodes[id] as InstanceNode).props ?? {}))
      .filter((v): v is string => typeof v === 'string' && v.length > 6);
    expect(footer.length + footerWords.length).toBeGreaterThan(0);
    for (const words of footerWords) expect(md).not.toContain(words);
  });

  it('writes a Foundation form’s privacy notice with its links, and not the page it goes to after sending (issue #1914)', () => {
    const site = designedSite();
    const notice: RichText = [
      {
        type: 'p',
        spans: [
          { text: 'We reply within a day and keep nothing else. See ' },
          { text: 'how we work', link: { type: 'page', target: site.services } },
          { text: '.' }
        ]
      }
    ];
    const thanks = run(discovery(site.state), { type: 'page.create', pageId: 'pg_thanks', title: 'Thank you', route: '/thank-you/' });
    const s = insert(thanks, site.home, 'contact.form', {
      heading: 'Book a class',
      lead: '',
      eyebrow: '',
      privacyNotice: notice,
      redirect: { type: 'page', target: 'pg_thanks' }
    }).state;
    const md = files(s).get('static/index.html.md')!;
    const at = md.indexOf('## Book a class');
    expect(at).toBeGreaterThan(-1);
    const form = md.slice(at).split('\n## ')[0];
    expect(form).toMatch(
      /^## Book a class\n\nWe reply within a day and keep nothing else\. See \[how we work\]\(https:\/\/example\.com\/studio\/services\/\)\.$/m
    );
    expect(form).not.toMatch(/thank-you/);
  });

  it('keeps the headings, paragraphs, lists, links and questions with their answers of Foundation’s text and FAQ sections', () => {
    const { s } = richHome({ release: true });
    const md = files(s).get('static/index.html.md')!;
    expect(md).toContain('\n### How classes run\n');
    expect(md).toContain('We throw, **trim** and glaze. See [our services](https://example.com/studio/services/).');
    expect(md).toContain('#### What to bring\n\n- An apron\n- Old clothes');
    expect(md).toContain('**Do I need experience?**\n\nNo. Beginners are welcome.');
  });

  it('writes what the Business starter’s Foundation sections say, in each copy and in the full text (#1350)', () => {
    const s = run(createStarterState('business', 'Harbor Studio', false), {
      type: 'site.update',
      baseUrl: 'https://example.com',
      llmsFull: true,
      markdownMirrors: true
    });
    const out = files(s);
    const contact = out.get('static/contact/index.html.md')!;
    // The page's introduction, every contact method and every question with its answer.
    for (const words of [
      'Let’s talk',
      'Whether you are planning a single room or a whole building',
      'Get in touch',
      'hello@example.com',
      '+1 555 0134',
      'What happens at a consultation visit?',
      'After a free first call'
    ])
      expect(contact).toContain(words);
    const home = out.get('static/index.html.md')!;
    // The Split hero, the Services grid, Content with image, the statistics, the testimonials and the call to action.
    for (const words of [
      'Calm, considered spaces for everyday life',
      'Start a project',
      'Everything your project needs, in one place',
      'Planning & layout',
      'Room-by-room plans that make the most of light',
      'Good design starts with listening',
      'That conversation shapes **every decision** that follows',
      'A small studio with a long record',
      'In practice',
      'What clients say once the builders have gone',
      'Amelia Hart',
      'Let’s make your space work better',
      'Get in touch'
    ])
      expect(home).toContain(words);
    // Each button and contact method where it goes, and an address that goes nowhere as its words alone.
    expect(home).toContain('[Start a project](https://example.com/contact/)\n\n[About the studio](https://example.com/about/)');
    expect(contact).toContain(
      '- Email\n  [hello@example.com](mailto:hello@example.com)\n- Phone\n  [+1 555 0134](tel:+15550134)\n- Studio\n  12 Harbor Lane, Millbrook'
    );
    for (const question of [
      'What happens at a consultation visit?',
      'How long does a typical project take?',
      'How are your fees calculated?',
      'Do you work outside the local area?',
      'Can you recommend builders?'
    ])
      expect(contact).toMatch(new RegExp(`\\*\\*${question.replace(/\?/g, '\\?')}\\*\\*\\n\\n\\S`));
    const about = out.get('static/about/index.html.md')!;
    expect(about).toContain('- **Hannah Wells**\n  Founder & lead designer\n  Fifteen years designing homes and small workplaces.');
    // The full text holds every copy, in the index's order.
    const full = out.get('static/llms-full.txt')!;
    expect(full.indexOf(home.trimEnd())).toBeGreaterThan(0);
    expect(full.indexOf(about.trimEnd())).toBeGreaterThan(full.indexOf(home.trimEnd()));
    expect(full.indexOf(contact.trimEnd())).toBeGreaterThan(full.indexOf(about.trimEnd()));
  });

  it('writes the same words for a publication, whose sections carry no editor markers (#1351)', async () => {
    const { withoutCodeMarkers } = await import('../../src/main/codecheck');
    const started = run(createStarterState('business', 'Harbor Studio', false), {
      type: 'site.update',
      baseUrl: 'https://example.com',
      llmsFull: true,
      markdownMirrors: true
    });
    // The comparison of plans, which the Markdown writes as a table of its own.
    const s = insert(started, started.site.homePageId, 'pricing.compare', {}).state;
    const published = structuredClone(s);
    for (const def of Object.values(published.components))
      if (def.kind === 'code' && typeof def.source === 'string') def.source = await withoutCodeMarkers(def.source);
    const home = files(s).get('static/index.html.md')!;
    expect(home).toContain('Calm, considered spaces for everyday life');
    expect(home).toContain('| Consultation |');
    expect(files(published).get('static/index.html.md')).toBe(home);
  });

  it('writes the menu / price list under its categories, as its page shows them', () => {
    const site = designedSite();
    const items = [
      { id: 'm1', category: 'Mains', name: 'Risotto', price: '$24', description: 'Mushrooms and thyme.', tags: 'GF, Vegan' },
      { id: 'm2', category: '', name: 'Bread', price: '$6', description: '', tags: '' },
      { id: 'm3', category: 'Desserts', name: 'Tart', price: '$12', description: '', tags: '' },
      // " mains" is the same category as "Mains", shown where the items first name it.
      { id: 'm4', category: ' mains', name: 'Gnocchi', price: '$22', description: '', tags: '' }
    ];
    const menu = insert(discovery(site.state), site.home, 'pricing.menu', {
      eyebrow: '',
      heading: 'Dinner',
      lead: '',
      note: 'Ask about allergies.',
      items
    });
    expect(files(menu.state).get('static/index.html.md')).toContain(
      '### Dinner\n\n- **Bread** — $6\n\n#### Mains\n\n- **Risotto** — $24 Mushrooms and thyme. (GF, Vegan)\n- **Gnocchi** — $22\n\n#### Desserts\n\n- **Tart** — $12\n\nAsk about allergies.'
    );
  });

  it('writes the Posts section’s entries with only what its placement shows of each (#2626)', () => {
    const site = designedSite();
    const bylined = run(discovery(site.state), {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: site.entry,
      authors: [{ credit: 'Ana Ruiz' }]
    } as EditOperation);
    /** The Markdown of the Posts section alone, from its heading on. */
    const md = (props: Record<string, unknown>) => {
      const all = files(
        insert(bylined, site.home, 'blog.posts', { eyebrow: '', heading: 'From the studio', lead: '', ...props }).state
      ).get('static/index.html.md')!;
      expect(all).toContain('### From the studio');
      return all.slice(all.indexOf('### From the studio'));
    };
    const EXCERPT = 'Spring wheel classes open for bookings';
    const shows = (out: string) => ({
      title: out.includes('Spring pottery classes'),
      excerpt: out.includes(EXCERPT),
      date: /2027/.test(out),
      author: out.includes('Ana Ruiz')
    });
    expect(shows(md({}))).toEqual({ title: true, excerpt: true, date: true, author: true });
    // Each setting takes its own field out, and only that one.
    expect(shows(md({ showExcerpt: false }))).toEqual({ title: true, excerpt: false, date: true, author: true });
    expect(shows(md({ showDate: false }))).toEqual({ title: true, excerpt: true, date: false, author: true });
    expect(shows(md({ showAuthor: false }))).toEqual({ title: true, excerpt: true, date: true, author: false });
  });

  it('leaves out a part of a Foundation section hidden at every size, for every item or for one', () => {
    const site = designedSite();
    const owner = { kind: 'page' as const, id: site.home };
    const items = [
      { id: 'q1', question: 'Do I need experience?', answer: 'No. Beginners are welcome.' },
      { id: 'q2', question: 'What should I wear?', answer: 'Old clothes.' }
    ];
    const faq = insert(discovery(site.state), site.home, 'faq.list', { eyebrow: '', heading: 'Questions we hear', lead: '', items });
    expect(files(faq.state).get('static/index.html.md')).toContain(
      '### Questions we hear\n\n**Do I need experience?**\n\nNo. Beginners are welcome.\n\n**What should I wear?**\n\nOld clothes.'
    );
    const s = run(
      faq.state,
      { type: 'node.setStyle', owner, nodeId: faq.nodeId, partId: 'heading', scope: 'base', property: 'hidden', value: true },
      { type: 'node.setStyle', owner, nodeId: faq.nodeId, partId: 'answer', itemId: 'q1', scope: 'base', property: 'hidden', value: true },
      // Hidden on phones only, the second answer still shows.
      { type: 'node.setStyle', owner, nodeId: faq.nodeId, partId: 'answer', itemId: 'q2', scope: 'phone', property: 'hidden', value: true }
    );
    const md = files(s).get('static/index.html.md')!;
    expect(md).not.toContain('Questions we hear');
    expect(md).toContain('**Do I need experience?**');
    expect(md).not.toContain('Beginners are welcome');
    expect(md).toContain('**What should I wear?**\n\nOld clothes.');
    // Every answer hidden: the questions stay.
    const none = files(
      run(s, { type: 'node.setStyle', owner, nodeId: faq.nodeId, partId: 'answer', scope: 'base', property: 'hidden', value: true })
    ).get('static/index.html.md')!;
    expect(none).toContain('**What should I wear?**');
    expect(none).not.toContain('Old clothes.');
  });

  it('writes nothing of a Foundation section made unique, or changed from what the app ships, whose code decides what it shows', () => {
    const site = designedSite();
    const placed = insert(discovery(site.state), site.home, 'content.text', { heading: 'How classes run', body: BODY });
    expect(files(placed.state).get('static/index.html.md')).toContain('### How classes run');
    const unique = run(placed.state, { type: 'component.makeUnique', owner: { kind: 'page', id: site.home }, nodeId: placed.nodeId });
    expect(unique.components[(unique.pages[site.home].nodes[placed.nodeId] as InstanceNode).definitionId].owner).toBe('project');
    const changed = structuredClone(placed.state);
    const def = changed.components[(changed.pages[site.home].nodes[placed.nodeId] as InstanceNode).definitionId];
    def.source = `${def.source}\n<p>{heading}</p>`;
    for (const s of [unique, changed]) {
      const md = files(s).get('static/index.html.md')!;
      expect(md).not.toContain('How classes run');
      expect(md).not.toContain('We throw');
    }
  });

  it('writes the words Foundation’s sections show beyond what the canvas types into: a featured card, both periods’ prices and a comparison', () => {
    const { state, home } = designedSite();
    let s = discovery(state);
    for (const section of ['features.bento', 'pricing.toggle', 'pricing.compare']) s = insert(s, home, section, {}).state;
    const md = files(s).get('static/index.html.md')!;
    expect(md).toContain('- **One designer, start to finish**\n  The designer who walks your rooms');
    // Both billing periods are on the page, the switch showing one at a time, each named by its label there.
    expect(md).toContain('**Monthly** $29 per month');
    expect(md).toContain('**Annual** $290 per year, billed once');
    expect(md).toContain(
      '|   | Consultation | Design (Recommended) | Full service |\n| --- | --- | --- | --- |\n|   | $350 One session | $4,800 From, per project | Custom Quoted after the visit |\n| Site visit: Two hours at your home, with measurements | Included | Included | Included |'
    );
    expect(md).toContain('Fees exclude furniture and building work, which are quoted separately.');
  });

  it('writes Foundation’s comparison of plans as a table, as its placement shows it', () => {
    const site = designedSite();
    const owner = { kind: 'page' as const, id: site.home };
    const plan = (name: string, price: string, actionLabel = '', actionLink: unknown = { type: 'none', target: '' }) => ({
      name,
      price,
      period: 'a year',
      actionLabel,
      actionLink
    });
    const placed = insert(discovery(site.state), site.home, 'pricing.compare', {
      eyebrow: '',
      heading: 'Compare',
      lead: '',
      planOne: plan('Basic', '$10'),
      planTwo: plan('Pro | plus', '$20', 'Buy Pro', { type: 'page', target: site.services }),
      planThree: plan('', '$30', 'Talk to us'),
      features: [
        {
          id: 'f1',
          feature: 'Visits',
          detail: 'At home',
          one: 'included',
          oneNote: '',
          two: 'excluded',
          twoNote: 'Ask us',
          three: 'included',
          threeNote: ''
        },
        // A row the placement never filled in shows each plan's default.
        { id: 'f2', feature: 'Drawings' }
      ]
    });
    const s = run(placed.state, { type: 'instance.setVariant', owner, nodeId: placed.nodeId, axis: 'highlight', variant: 'one' });
    const md = files(s).get('static/index.html.md')!;
    // The third plan has no name, so it is not shown; the first is the recommended one.
    expect(md).toContain(
      [
        '### Compare',
        '',
        '|   | Basic (Recommended) | Pro \\| plus |',
        '| --- | --- | --- |',
        '|   | $10 a year | $20 a year |',
        '| Visits: At home | Included | Not included Ask us |',
        '| Drawings | Included | Included |',
        '|   |   | [Buy Pro](https://example.com/studio/services/) |'
      ].join('\n')
    );
    expect(md).not.toContain('$30');
    // A hidden price, and one row's hidden feature name, are left out with nothing else.
    const hidden = files(
      run(
        s,
        { type: 'node.setStyle', owner, nodeId: placed.nodeId, partId: 'price', scope: 'base', property: 'hidden', value: true },
        {
          type: 'node.setStyle',
          owner,
          nodeId: placed.nodeId,
          partId: 'feature',
          itemId: 'f1',
          scope: 'base',
          property: 'hidden',
          value: true
        }
      )
    ).get('static/index.html.md')!;
    expect(hidden).toContain('|   | a year | a year |\n| At home | Included | Not included Ask us |\n| Drawings |');
    expect(hidden).not.toContain('$10');
    // With the plans' row hidden, each value still names its plan where the columns stack: the names stay, the prices go.
    const row = files(
      run(s, { type: 'node.setStyle', owner, nodeId: placed.nodeId, partId: 'plans', scope: 'base', property: 'hidden', value: true })
    ).get('static/index.html.md')!;
    expect(row).toContain('|   | Basic | Pro \\| plus |\n| --- | --- | --- |\n| Visits: At home |');
    expect(row).not.toContain('$10');
  });

  it('writes a named fourth plan in its own column, after the second when the third has no name', () => {
    const site = designedSite();
    const owner = { kind: 'page' as const, id: site.home };
    const plan = (name: string, price: string, actionLabel = '', actionLink: unknown = { type: 'none', target: '' }) => ({
      name,
      price,
      period: 'a month',
      actionLabel,
      actionLink
    });
    const placed = insert(discovery(site.state), site.home, 'pricing.compare', {
      eyebrow: '',
      heading: 'Memberships',
      lead: '',
      planOne: plan('Day pass', '$25'),
      planTwo: plan('Hot desk', '$190'),
      planThree: plan('  ', '$320', 'Reserve a desk'),
      planFour: plan('Private office', '$1,150', 'Book a tour', { type: 'page', target: site.services }),
      features: [
        {
          id: 'f1',
          feature: 'Meeting rooms',
          detail: '',
          one: 'excluded',
          oneNote: '',
          two: 'included',
          twoNote: '',
          three: 'included',
          threeNote: 'THIRDNOTE',
          four: 'text',
          fourNote: '12 hours'
        },
        // A row the placement never filled in: the fourth plan's cell starts as an empty note, not a check.
        { id: 'f2', feature: 'Lockers' },
        {
          id: 'f3',
          feature: 'Day passes for guests',
          detail: '',
          one: 'excluded',
          oneNote: '',
          two: 'included',
          twoNote: '',
          three: 'included',
          threeNote: '',
          four: 'excluded',
          fourNote: ''
        }
      ]
    });
    const s = run(placed.state, { type: 'instance.setVariant', owner, nodeId: placed.nodeId, axis: 'highlight', variant: 'four' });
    const md = files(s).get('static/index.html.md')!;
    expect(md).toContain(
      [
        '### Memberships',
        '',
        '|   | Day pass | Hot desk | Private office (Recommended) |',
        '| --- | --- | --- | --- |',
        '|   | $25 a month | $190 a month | $1,150 a month |',
        '| Meeting rooms | Not included | Included | 12 hours |',
        '| Lockers | Included | Included |   |',
        '| Day passes for guests | Not included | Included | Not included |',
        '|   |   |   | [Book a tour](https://example.com/studio/services/) |'
      ].join('\n')
    );
    expect(md).not.toContain('$320');
    expect(md).not.toContain('THIRDNOTE');
    // Named, the third takes its place between the second and the fourth: four plans side by side.
    const all = files(
      run(s, { type: 'instance.setProp', owner, nodeId: placed.nodeId, prop: 'planThree', field: 'name', value: 'Dedicated desk' })
    ).get('static/index.html.md')!;
    expect(all).toContain(
      [
        '|   | Day pass | Hot desk | Dedicated desk | Private office (Recommended) |',
        '| --- | --- | --- | --- | --- |',
        '|   | $25 a month | $190 a month | $320 a month | $1,150 a month |',
        '| Meeting rooms | Not included | Included | Included THIRDNOTE | 12 hours |',
        '| Lockers | Included | Included | Included |   |',
        '| Day passes for guests | Not included | Included | Included | Not included |'
      ].join('\n')
    );
    // Without a name the fourth plan goes too, its stored words and highlight with it.
    const two = files(run(s, { type: 'instance.setProp', owner, nodeId: placed.nodeId, prop: 'planFour', field: 'name', value: '' })).get(
      'static/index.html.md'
    )!;
    expect(two).toContain('|   | Day pass | Hot desk |\n| --- | --- | --- |');
    expect(two).not.toContain('$1,150');
    expect(two).not.toContain('Book a tour');
    expect(two).not.toContain('Recommended');
  });

  it('names each tab’s panel by its tab, and writes a plan’s features as its text says them', () => {
    const site = designedSite();
    let s = insert(discovery(site.state), site.home, 'tabs.showcase', {
      tabs: [
        {
          id: 't1',
          label: 'Eligibility',
          icon: 'sparkles',
          heading: '',
          copy: [{ type: 'p', spans: [{ text: 'Who can apply.' }] }],
          actionLabel: '',
          actionLink: { type: 'none', target: '' },
          image: { assetId: null, alt: '' }
        },
        {
          id: 't2',
          label: 'Appeals',
          icon: 'star',
          heading: '',
          copy: [{ type: 'p', spans: [{ text: 'How to appeal.' }] }],
          actionLabel: '',
          actionLink: { type: 'none', target: '' },
          image: { assetId: null, alt: '' }
        }
      ]
    }).state;
    s = insert(s, site.home, 'pricing.plans', {
      plans: [
        { id: 'p1', name: 'Listed', features: ['Two visits', 'Drawings'] },
        { id: 'p2', name: 'Written', features: [{ type: 'p', spans: [{ text: 'Setup billed separately' }] }] }
      ]
    }).state;
    const md = files(s).get('static/index.html.md')!;
    expect(md).toContain('**Eligibility**\n\nWho can apply.\n\n**Appeals**\n\nHow to appeal.');
    // Plain strings are the feature list's items; text written as paragraphs stays paragraphs.
    expect(md).toContain('- [x] Two visits\n  - [x] Drawings');
    expect(md).toContain('Setup billed separately');
    expect(md).not.toContain('- [x] Setup billed separately');
  });

  it('writes a tab’s heading one level below its section’s, as the page renders it (#2884)', () => {
    const tabs = [
      {
        id: 't1',
        label: 'Eligibility',
        icon: 'sparkles',
        heading: 'Who can apply',
        copy: '',
        actionLabel: '',
        actionLink: { type: 'none', target: '' },
        image: { assetId: null, alt: '' }
      },
      {
        id: 't2',
        label: 'Appeals',
        icon: 'star',
        heading: 'How to appeal',
        copy: '',
        actionLabel: '',
        actionLink: { type: 'none', target: '' },
        image: { assetId: null, alt: '' }
      }
    ];
    const md = (headingLevel: string) => {
      const site = designedSite();
      return files(insert(discovery(site.state), site.home, 'tabs.showcase', { heading: 'Services', headingLevel, tabs }).state).get(
        'static/index.html.md'
      )!;
    };
    /** The Markdown heading marks before `words`, whose number is the heading's level below the document's title. */
    const marks = (text: string, words: string) => new RegExp(`^(#+) ${words}$`, 'm').exec(text)?.[1].length;
    for (const [level, deeper] of [
      ['h2', 1],
      ['h3', 1],
      ['h6', 0]
    ] as const) {
      const text = md(level);
      const section = marks(text, 'Services')!;
      // Every tab's panel is in the page, the inactive one too, each heading one level below the section's.
      expect([marks(text, 'Who can apply'), marks(text, 'How to appeal')], level).toEqual([section + deeper, section + deeper]);
    }
    expect(marks(md('h3'), 'Who can apply')).toBe(marks(md('h2'), 'Who can apply')! + 1);
  });

  it('leaves out a connected list’s entries agents are not told of, all of their words', () => {
    const site = designedSite();
    const placed = insert(discovery(site.state), site.home, 'team.grid', { heading: 'Our writers' });
    let s = run(placed.state, {
      type: 'instance.setListSource',
      owner: { kind: 'page', id: site.home },
      nodeId: placed.nodeId,
      prop: 'people',
      source: { query: { collectionId: 'posts' }, fields: { name: 'title', bio: 'excerpt' } }
    } as never);
    expect(files(s).get('static/index.html.md')).toContain('- **Spring pottery classes**\n  Spring wheel classes open for bookings');
    s = run(s, { type: 'entry.update', collectionId: 'posts', entryId: site.entry, noindex: true });
    const md = files(s).get('static/index.html.md')!;
    expect(md).toContain('### Our writers');
    expect(md).not.toContain('Spring pottery classes');
    expect(md).not.toContain('Spring wheel classes');
    // A data-only collection's entries are no documents of their own: what the list shows of them stays.
    const data = run(s, { type: 'collection.update', collectionId: 'posts', pages: { detail: false, archive: false } } as never);
    expect(files(data).get('static/index.html.md')).toContain('- **Spring pottery classes**\n  Spring wheel classes open for bookings');
  });

  it('gives a cached run the same copies as a fresh one when a section placed on several pages changes', () => {
    const cache = new GenerationCache();
    const site = designedSite();
    let s = insert(discovery(site.state), site.home, 'intro.page', { heading: 'Welcome home' }).state;
    s = insert(s, site.services, 'intro.page', { heading: 'Our services' }).state;
    const same = (state: ProjectState) =>
      expect([...generateProject(state, {}, cache).entries()].sort()).toEqual([...generateProject(state).entries()].sort());
    same(s);
    // Changed from what the app ships, the section's code decides what it shows: neither copy says it any more.
    const changed = structuredClone(s);
    const def = Object.values(changed.components).find((d) => d.componentId === 'intro.page')!;
    def.source = `${def.source}\n<p>{heading}</p>`;
    same(changed);
    const out = generateProject(changed, {}, cache);
    expect(out.get('static/index.html.md')).not.toContain('Welcome home');
    expect(out.get('static/services/index.html.md')).not.toContain('Our services');
    same(s);
  });

  it('keeps a quote apart from the words after it in a list item, and a working button’s words when its page is not listed', () => {
    const { state, home, services, d } = designedSite();
    let s = discovery(run(state, { type: 'page.update', pageId: services, noindex: true }));
    s = insert(s, home, d.testimonials, {
      heading: 'Kind words',
      items: [{ id: 't1', quote: 'The best class in town.', name: 'Ana Ruiz', role: 'Student' }]
    }).state;
    s = insert(s, home, d.cta, {
      heading: 'Ready?',
      primaryLabel: 'See our classes',
      primaryLink: { type: 'page', target: services }
    }).state;
    const md = files(s).get('static/index.html.md')!;
    const item = md.slice(md.indexOf('- '), md.indexOf('Ana Ruiz') + 'Ana Ruiz'.length);
    expect(item).toMatch(/^- (> )?.*The best class in town\./);
    if (item.includes('> ')) expect(item).toMatch(/town\.\n\n {2}/);
    expect(md).toContain('See our classes');
    expect(md).not.toContain('services');
  });

  it('is the same Markdown in the copy and in the full text once the site has a public URL', () => {
    const { s } = richHome();
    const out = files(s);
    const full = out.get('static/llms-full.txt')!;
    const copies = [
      'static/index.html.md',
      'static/services/index.html.md',
      'static/blog/index.html.md',
      `static${postRoute(s)}index.html.md`
    ].map((p) => out.get(p)!.trimEnd());
    // The site's opening, then each document once, in the index's order.
    expect(full).toBe(
      ['# Riverside Studio\n\n> A pottery studio by the river, with classes for beginners and a shop of handmade work.', ...copies].join(
        '\n\n---\n\n'
      ) + '\n'
    );
  });

  it('writes an entry’s title, dates, excerpt and what its page shows, and a link to a draft entry as its words alone', () => {
    let s = discovery(seoSite().state);
    s = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', updatedAt: '2027-03-09' } as never);
    expect(files(s).get(`static${postRoute(s)}index.html.md`)).toContain('Published: 2027-03-02 · Updated: 2027-03-09');
    s = run(s, { type: 'entry.create', collectionId: 'posts', entryId: 'en_later', title: `Later ${SECRET}`, draft: true }, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_spring',
      updatedAt: '2027-03-02',
      body: [
        { type: 'p', spans: [{ text: 'Read the ' }, { text: 'next post', link: { type: 'entry', target: 'en_later' } }, { text: '.' }] }
      ]
    } as never);
    expect(files(s).get(`static${postRoute(s)}index.html.md`)).toContain('Read the next post.');
    s = discovery(seoSite().state);
    const md = files(s).get(`static${postRoute(s)}index.html.md`)!;
    expect(md).toBe(
      [
        '# Spring pottery classes',
        '',
        `URL: https://example.com/studio${postRoute(s)}`,
        '',
        '> Spring wheel classes open for bookings: six weeks of throwing, trimming and glazing.',
        '',
        'Published: 2027-03-02',
        '',
        // Its page, as its collection's layout shows it, headings one level below their own as a page's are.
        '## Spring pottery classes',
        '',
        'Spring wheel classes open for bookings: six weeks of throwing, trimming and glazing.',
        '',
        'March 2, 2027 1 min read',
        '',
        'Our spring classes open for bookings this week.',
        '',
        '### What you will make',
        '',
        '#### Bowls and cups',
        '',
        'Every student leaves with a set.',
        '',
        '### When',
        ''
      ].join('\n')
    );
  });

  it('keeps the words of a link to a noindex page but not where it goes, and leaves out its card', () => {
    const { s: rich, home, services, d } = richHome();
    let s = run(rich, { type: 'page.update', pageId: services, noindex: true, description: `Hidden ${SECRET}` });
    s = insert(s, home, d.pages, {
      heading: 'Explore',
      items: [{ id: 'it1', pageLink: { type: 'page', target: services }, title: '', description: '' }]
    }).state;
    const md = files(s).get('static/index.html.md')!;
    expect(md).toContain('We throw, **trim** and glaze. See our services.');
    expect(md).not.toContain('/services/');
    expect(md).not.toContain(SECRET);
    // Listed again, the card shows the page's own title and description, as a link.
    const listed = run(s, { type: 'page.update', pageId: services, noindex: false });
    expect(files(listed).get('static/index.html.md')).toContain(
      `### Explore\n\n- [Services](https://example.com/studio/services/)\n  Hidden ${SECRET}`
    );
  });

  it('lists the posts of feeds that agents are told of, and leaves out the rest', () => {
    const { state, home, d } = designedSite();
    let s = discovery(
      run(state, {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_kilnday',
        title: 'Kiln day',
        slug: 'kiln-day',
        publishedAt: '2027-01-05',
        draft: false,
        excerpt: `Classes ${SECRET}`
      })
    );
    s = insert(s, home, d.posts, { heading: 'Latest posts' }).state;
    const md = files(s).get('static/index.html.md')!;
    expect(md).toContain(`[Spring pottery classes](https://example.com/studio${postRoute(s)})`);
    expect(md).toContain(`- **[Kiln day](https://example.com/studio/blog/kiln-day/)**\n  Classes ${SECRET}`);
    // Hidden from search engines, the post leaves the list: nothing of it is shown.
    const hidden = files(run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_kilnday', noindex: true })).get(
      'static/index.html.md'
    )!;
    expect(hidden).toContain('### Latest posts');
    expect(hidden).not.toContain(SECRET);
    expect(hidden).not.toContain('kiln-day');
    // The other post stays listed.
    expect(hidden).toContain(`[Spring pottery classes](https://example.com/studio${postRoute(s)})`);
    // The post keeps its own copy.
    expect(files(s).has(`static${postRoute(s)}index.html.md`)).toBe(true);
  });

  it('leaves out a component part hidden at every size, and an entry text its layout does not show', () => {
    const { s: rich, home } = richHome();
    const faq = Object.values(rich.pages[home].nodes).find((n) => n.kind === 'instance' && rich.components[n.definitionId].name === 'FAQ')!;
    const s = run(rich, {
      type: 'node.setStyle',
      owner: { kind: 'page', id: home },
      nodeId: faq.id,
      partId: 'answer',
      scope: 'base',
      property: 'hidden',
      value: true
    });
    const md = files(s).get('static/index.html.md')!;
    expect(md).toContain('**Do I need experience?**');
    expect(md).not.toContain('Beginners are welcome');
    // A layout without the entry's text: its page shows none, nor does its copy.
    const layout = s.collections.posts.settings.template!;
    const bodyNode = Object.values(layout.nodes).find((n) => n.kind === 'text' && JSON.stringify(n.text).includes('"$entry":"body"'));
    expect(bodyNode).toBeTruthy();
    const noBody = run(s, { type: 'node.remove', owner: { kind: 'template', id: 'posts' }, nodeId: bodyNode!.id });
    const copy = files(noBody).get(`static${postRoute(noBody)}index.html.md`)!;
    expect(copy).toContain('# Spring pottery classes');
    expect(copy).not.toContain('Every student leaves with a set.');
  });

  it('is linked from the head of each page and entry that has one, and only while the site writes them', () => {
    const { state, services } = seoSite();
    const s = discovery(run(state, { type: 'page.update', pageId: services, noindex: true }));
    const out = files(s);
    const LINK = '<link rel="alternate" type="text/markdown" href="./index.html.md" />';
    // In the head, where agents look for it.
    for (const file of [pageFile(s.pages[s.site.homePageId]), entryFile(postRoute(s))]) {
      const source = out.get(file)!;
      expect(source.indexOf(LINK)).toBeGreaterThan(source.indexOf('<svelte:head>'));
      expect(source.indexOf(LINK)).toBeLessThan(source.indexOf('</svelte:head>'));
    }
    expect(out.get(pageFile(s.pages[services]))).not.toContain(LINK);
    const off = discovery(s, false);
    expect(files(off).get(pageFile(off.pages[off.site.homePageId]))).not.toContain(LINK);
  });

  it('gives a cached run the same files as a fresh one as the settings and pages change, and leaves the index alone for a body edit', () => {
    const cache = new GenerationCache();
    const { s: rich, home, services, textNode } = richHome();
    const steps: ProjectState[] = [
      rich,
      run(rich, { type: 'page.update', pageId: services, noindex: true }),
      discovery(rich, false),
      run(rich, { type: 'page.update', pageId: services, route: '/classes/' })
    ];
    for (const s of steps) {
      const cached = generateProject(s, {}, cache);
      expect([...cached.entries()].sort()).toEqual([...generateProject(s).entries()].sort());
    }
    // Words on Home change Home's copy and the full text, and never the index of titles and descriptions.
    const last = steps[steps.length - 1];
    const before = generateProject(last, {}, cache);
    const edited = run(last, {
      type: 'instance.setProp',
      owner: { kind: 'page', id: home },
      nodeId: textNode,
      prop: 'heading',
      value: 'Classes by the river'
    });
    const after = generateProject(edited, {}, cache);
    expect(after.get('static/index.html.md')).toContain('### Classes by the river');
    expect(after.get('static/llms-full.txt')).toContain('### Classes by the river');
    expect([...after.entries()].sort()).toEqual([...generateProject(edited).entries()].sort());
    expect(cache.made).toContain(`md:page\n${home}\n`);
    expect(cache.made).not.toContain('llms.txt');
    expect(after.get('static/llms.txt')).toBe(before.get('static/llms.txt'));
  });

  it('writes the document for a file anywhere, and nothing for a document agents are not told of', () => {
    const { state, services } = seoSite();
    expect(documentMarkdown(state, { kind: 'page', pageId: services }, '/')).toContain('# Services');
    expect(
      documentMarkdown(run(state, { type: 'page.update', pageId: services, noindex: true }), { kind: 'page', pageId: services }, '/')
    ).toBe('');
  });
});

describe('settings, audit and reserved addresses', () => {
  it('stores each setting only while it differs from its default', () => {
    const { state } = seoSite();
    const on = run(state, { type: 'site.update', llmsTxt: false, llmsFull: true, markdownMirrors: true, llmsSummary: 'Pots.' });
    expect([on.site.llmsTxt, on.site.llmsFull, on.site.markdownMirrors, on.site.llmsSummary]).toEqual([false, true, true, 'Pots.']);
    const back = run(on, { type: 'site.update', llmsTxt: true, llmsFull: false, markdownMirrors: false, llmsSummary: ' ' });
    for (const k of ['llmsTxt', 'llmsFull', 'markdownMirrors', 'llmsSummary']) expect(Object.hasOwn(back.site, k)).toBe(false);
    // A value of another kind, written by hand, is no choice: the defaults stand.
    expect(
      agentDiscovery({
        ...state.site,
        llmsTxt: 'no' as never,
        llmsFull: 1 as never,
        markdownMirrors: 'yes' as never,
        llmsSummary: 42 as never
      })
    ).toEqual({ llmsTxt: true, llmsFull: false, markdownMirrors: false, summary: state.site.description });
  });

  it('tells the AI the settings once they differ from the defaults', () => {
    const { state } = seoSite();
    expect(projectSummary(state, 1).site).not.toHaveProperty('agentDiscovery');
    const changed = run(state, { type: 'site.update', markdownMirrors: true, llmsSummary: 'Pots.' });
    expect(projectSummary(changed, 1).site).toMatchObject({
      agentDiscovery: { llmsTxt: true, llmsFull: false, markdownMirrors: true, summary: 'Pots.' }
    });
  });

  it('reports a site whose llms.txt lists nothing, and never one with llms.txt off', () => {
    const { state, home, services } = seoSite();
    const codes = (s: ProjectState) =>
      runSeoAudit(s)
        .filter((f) => f.code.startsWith('SEO_LLMS'))
        .map((f) => [f.code, f.pillar, f.severity, f.site, f.destination ?? null]);
    expect(codes(state)).toEqual([]);
    // An index the author turned off is their choice (#2338).
    expect(codes(run(state, { type: 'site.update', llmsTxt: false }))).toEqual([]);
    const hidden = run(
      state,
      { type: 'page.update', pageId: home, noindex: true },
      { type: 'page.update', pageId: services, noindex: true },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', draft: true } as never,
      { type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } } as never
    );
    expect(codes(hidden)).toEqual([['SEO_LLMS_TXT_EMPTY', 'agentic', 'warning', 'llmsTxt', null]]);
    // An empty index that is off is not reported as empty either.
    expect(codes(run(hidden, { type: 'site.update', llmsTxt: false }))).toEqual([]);
    // A published collection index alone is something llms.txt lists (#2323).
    expect(
      codes(run(hidden, { type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: true } } as never))
    ).toEqual([]);
  });

  it('leaves llms.txt off while Crawlers keeps AI search and AI assistants out, until the author turns it on (#2249)', () => {
    const { state } = seoSite();
    const only = run(state, { type: 'site.update', crawlerPolicy: { preset: 'search-engines-only' } });
    const agentic = (s: ProjectState) =>
      runSeoAudit(s)
        .filter((f) => f.code.startsWith('SEO_LLMS'))
        .map((f) => f.code);
    expect(agentDiscovery(only.site).llmsTxt).toBe(false);
    expect(llmsTxt(only)).toBeUndefined();
    expect(agentic(only)).toEqual([]);
    // Turned off by the author as well: still nothing to report.
    expect(agentic(run(only, { type: 'site.update', llmsTxt: false }))).toEqual([]);
    // Turned on against the policy, it is kept, in the same edit as the policy or after it, and off again goes back to the default.
    for (const on of [
      run(only, { type: 'site.update', llmsTxt: true }),
      run(state, { type: 'site.update', crawlerPolicy: { preset: 'search-engines-only' }, llmsTxt: true })
    ]) {
      expect(on.site.llmsTxt).toBe(true);
      expect(llmsTxt(on)).toContain('# ');
      expect(projectSummary(on, 1).site).toMatchObject({ agentDiscovery: { llmsTxt: true } });
    }
    expect(projectSummary(only, 1).site).not.toHaveProperty('agentDiscovery');
    // Turned off, it stays off when Crawlers lets AI readers back in.
    const off = run(only, { type: 'site.update', llmsTxt: false });
    expect(off.site.llmsTxt).toBe(false);
    expect(projectSummary(off, 1).site).toMatchObject({ agentDiscovery: { llmsTxt: false } });
    expect(agentDiscovery(run(off, { type: 'site.update', crawlerPolicy: { preset: 'allow-all' } }).site).llmsTxt).toBe(false);
    // Custom keeping every AI search and assistant crawler out reads the same; keeping out only one still has AI readers.
    const ai = ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot', 'ChatGPT-User', 'Claude-User', 'Perplexity-User'];
    const custom = run(state, {
      type: 'site.update',
      crawlerPolicy: { preset: 'custom', overrides: Object.fromEntries(ai.map((t) => [t, 'disallow'])) }
    });
    expect(agentDiscovery(custom.site).llmsTxt).toBe(false);
    // Nor is keeping every AI search engine out reported, as it is when only some are.
    expect(runSeoAudit(custom).map((f) => f.code)).not.toContain('SEO_AI_SEARCH_CRAWLERS_BLOCKED');
    // Closing the whole site as well leaves that to the search engines' warning.
    const closed = run(custom, { type: 'site.update', crawlerPolicy: { disallowPaths: ['/'] } });
    expect(runSeoAudit(closed).map((f) => f.code)).toEqual(expect.arrayContaining(['SEO_SEARCH_CRAWLERS_BLOCKED']));
    expect(runSeoAudit(closed).map((f) => f.code)).not.toContain('SEO_AI_SEARCH_CRAWLERS_BLOCKED');
    const one = run(state, { type: 'site.update', crawlerPolicy: { preset: 'custom', overrides: { 'OAI-SearchBot': 'disallow' } } });
    expect(agentDiscovery(one.site).llmsTxt).toBe(true);
    expect(agentic(run(one, { type: 'site.update', llmsTxt: false }))).toEqual([]);
    expect(runSeoAudit(one).map((f) => f.code)).toContain('SEO_AI_SEARCH_CRAWLERS_BLOCKED');
    // Search engines only with one AI assistant let back in has an AI reader again.
    const letIn = run(state, {
      type: 'site.update',
      crawlerPolicy: { preset: 'custom', base: 'search-engines-only', overrides: { 'Claude-User': 'allow' } }
    });
    expect(agentDiscovery(letIn.site).llmsTxt).toBe(true);
  });

  it('keeps the discovery files’ addresses from pages, and their files out of saved versions', () => {
    for (const route of ['/llms.txt/', '/llms-full.txt/', '/about/index.html.md/']) expect(validateRoute(route)).not.toBeNull();
    expect(validateRoute('/llms/')).toBeNull();
    expect(heldAsMedia('static/llms.txt')).toBe(false);
    expect(heldAsMedia('static/llms-full.txt')).toBe(false);
    expect(heldAsMedia('static/guide/notes.md')).toBe(true);
  });
});

describe('a Markdown copy edited outside the app', () => {
  it('stays named in Project health once the website no longer has it, so no export carries its words, until it is restored away', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-llms-'));
    try {
      const { state, services } = seoSite();
      const s = await ProjectSession.create(dir, discovery(state));
      s.settleMs = 0;
      const rel = 'static/services/index.html.md';
      const edited = readFileSync(join(dir, rel), 'utf8') + `\n${SECRET}\n`;
      writeFileSync(join(dir, rel), edited);
      // Hidden from search engines, the page has no copy: the edited file stays, and is named, save after save.
      await s.apply({ operations: [{ type: 'page.update', pageId: services, noindex: true }] }, { label: 'Hide' });
      expect(readFileSync(join(dir, rel), 'utf8')).toBe(edited);
      expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated', builderMissing: true }));
      await s.apply({ operations: [{ type: 'page.update', pageId: services, title: 'Classes' }] }, { label: 'Rename' });
      expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated' }));
      // Restored, it goes, and what was written in it is kept as a copy.
      await s.restoreGeneratedFile(rel);
      expect(existsSync(join(dir, rel))).toBe(false);
      expect(s.conflicts.some((c) => c.path === rel)).toBe(false);
      const kept = s.savedCopies.find((c) => c.path === rel)!;
      expect(readFileSync(join(dir, kept.file), 'utf8')).toBe(edited);
      expect(readdirSync(join(dir, 'static/services')).filter((f) => f.includes('restoring'))).toEqual([]);
      await s.apply({ operations: [{ type: 'page.update', pageId: services, title: 'Services' }] }, { label: 'Rename' });
      expect(s.conflicts).toEqual([]);
      // A copy nobody edited is simply removed when the page leaves the index, and a folder put where one was is not a copy.
      const home = 'static/index.html.md';
      const post = `static${postRoute(s.state)}index.html.md`;
      rmSync(join(dir, post));
      mkdirSync(join(dir, post));
      writeFileSync(join(dir, post, 'notes.txt'), 'Notes');
      await s.apply({ operations: [{ type: 'site.update', markdownMirrors: false }] }, { label: 'Off' });
      expect(existsSync(join(dir, home))).toBe(false);
      expect(existsSync(join(dir, post, 'notes.txt'))).toBe(true);
      expect(s.conflicts).toEqual([]);
      await s.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves the save unfinished when files for a state taken from disk cannot be written, so no export runs on old ones', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-llms-'));
    try {
      const s = await ProjectSession.create(dir, discovery(seoSite().state));
      const inner = s as unknown as { publishGenerated: () => Promise<string[]>; publishInstalled: () => Promise<string[]> };
      const spy = vi.spyOn(inner, 'publishGenerated').mockRejectedValueOnce(new Error('The disk is full.'));
      await expect(inner.publishInstalled()).rejects.toThrow('The disk is full.');
      expect(s.saveUnfinished).toBe(true);
      spy.mockRestore();
      await s.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("an article's code, tables, rules and lists inside lists in its Markdown copy (#1880)", () => {
  const state = createStarterState('business', 'Riverside Pottery', false);
  const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
  const md = (blocks: RichText) =>
    richTextMarkdown({ state, route: '/posts/x/', listedPage: () => true, listedEntry: () => true, href: (p) => p }, blocks);

  it('writes code, fenced blocks of code, tables, rules and nested lists as Markdown reads them', () => {
    const text = md([
      { type: 'p', spans: [{ text: 'Run ' }, { text: 'a `b` c', code: true }, { text: ' then *this*.' }] },
      { type: 'pre', spans: [{ text: '```\n<b>raw</b> *not em*' }] },
      { type: 'pre', spans: [{ text: 'ls -la' }], lang: 'bash' },
      { type: 'hr' },
      {
        type: 'table',
        head: true,
        rows: [
          [[{ text: 'Plan' }], [{ text: 'Price | tax' }]],
          [[{ text: 'Basic', strong: true }], [{ text: 'See', link: { type: 'page', target: about.id } }]],
          [[], [{ text: 'two\nlines' }]]
        ]
      },
      { type: 'table', rows: [[[{ text: 'x' }], [{ text: 'y' }]]] },
      { type: 'ul', items: [[{ text: 'One' }]] },
      { type: 'ol', depth: 1, items: [[{ text: 'Step' }], []] },
      { type: 'check', depth: 2, items: [[{ text: 'Deep' }]] },
      { type: 'ul', items: [[{ text: 'Two' }]] }
    ]);
    expect(text).toBe(
      [
        'Run ``a `b` c`` then \\*this\\*.',
        '````\n```\n<b>raw</b> *not em*\n````',
        // A block of code's language after its opening fence (#2236).
        '```bash\nls -la\n```',
        '---',
        '| Plan | Price \\| tax |\n| --- | --- |\n| **Basic** | [See](/about/) |\n|   | two<br>lines |',
        '|   |   |\n| --- | --- |\n| x | y |',
        '- One',
        '  1. Step\n  2. ',
        '     - [x] Deep',
        '- Two'
      ].join('\n\n')
    );
  });
});

describe("a collection's index in the files for AI agents (#2323)", () => {
  const withIndex = () => discovery(seoSite().state);
  const indexOf = (s: ProjectState) => archivePages(s).find((a) => a.collectionId === 'posts' && !a.term && a.page === 1)!;

  it('lists the published index with its Markdown copy, its description and its entries, in llms.txt and llms-full.txt', () => {
    const s = withIndex();
    const index = indexOf(s);
    const name = s.collections.posts.settings.name;
    expect(llmsTxt(s)).toContain(`- [${name}](https://example.com/studio${index.route}index.html.md): `);
    const md = files(s).get(`static${index.route}index.html.md`)!;
    expect(md).toContain(`# ${name}`);
    expect(md).toContain(`URL: https://example.com/studio${index.route}`);
    expect(md).toContain(`- [Spring pottery classes](https://example.com/studio${postRoute(s)}index.html.md)`);
    expect(files(s).get('static/llms-full.txt')).toContain(`# ${name}\n\nURL: https://example.com/studio${index.route}`);
    // Only the first page of the index: its later pages and its categories and tags are not documents of their own.
    expect(files(s).has(`static${index.route}page/2/index.html.md`)).toBe(false);
    // The page points to its copy.
    expect(files(s).get(`src/routes/${index.route.replace(/^\/|\/$/g, '')}/+page.svelte`)).toContain(
      'rel="alternate" type="text/markdown"'
    );
  });

  it('leaves it out while robots.txt keeps crawlers off it, and without a copy when the site writes none', () => {
    const s = withIndex();
    const index = indexOf(s);
    const closed = run(s, { type: 'site.update', crawlerPolicy: { preset: 'custom', disallowPaths: [index.route] } });
    expect(llmsTxt(closed)).not.toContain(index.route);
    expect(files(closed).has(`static${index.route}index.html.md`)).toBe(false);
    const plain = run(s, { type: 'site.update', markdownMirrors: false, llmsFull: false });
    expect(llmsTxt(plain)).toContain(`](https://example.com/studio${index.route})`);
  });

  it('leaves it out when the collection has no index on the website', () => {
    const s = run(withIndex(), { type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } } as never);
    expect(archivePages(s).some((a) => a.collectionId === 'posts')).toBe(false);
    expect(llmsTxt(s)).not.toContain('example.com/studio/blog/)');
    expect(files(s).has('static/blog/index.html.md')).toBe(false);
  });
});

describe('a collection entry’s Markdown copy says what its page shows (#2152)', () => {
  const opened = () =>
    run(
      createStarterState('business', 'Riverside Studio', false),
      { type: 'site.update', baseUrl: 'https://example.com', llmsFull: true, markdownMirrors: true },
      {
        type: 'collection.create',
        collectionId: 'team',
        kind: 'structured',
        singularName: 'Team member',
        hasBody: false,
        pages: { detail: false, archive: false }
      },
      { type: 'entry.create', collectionId: 'team', entryId: 'en_draft', title: `Unpublished ${SECRET}`, draft: true },
      {
        type: 'collection.create',
        collectionId: 'projects',
        kind: 'structured',
        singularName: 'Project',
        route: '/work/',
        pages: { detail: true, archive: false },
        fields: {
          client: { type: 'string', label: 'Client' },
          website: { type: 'link', label: 'Website' },
          summary: { type: 'richtext', label: 'Summary' },
          completed: { type: 'date', label: 'Completed' },
          lead: { type: 'reference', label: 'Lead', collection: 'team' }
        }
      },
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_hall',
        title: 'Town hall',
        draft: false,
        values: {
          client: 'Riverside Council',
          website: 'https://hall.example.com',
          summary: 'A **civic** hall by the water.',
          completed: '2026-04-30',
          lead: 'en_draft'
        }
      } as EditOperation
    );
  const COPY = 'static/work/town-hall/index.html.md';
  const nodeOf = (s: ProjectState, collectionId: string, field: string) =>
    Object.values(s.collections[collectionId].settings.template!.nodes).find(
      (n) => n.kind === 'text' && JSON.stringify(n.text) === JSON.stringify({ $entry: field })
    )!;

  it('writes a record’s fields as its layout shows them, in its copy and in the full text, and leaves out what its page does not show', () => {
    const s = opened();
    const out = files(s);
    const copy = out.get(COPY)!;
    expect(copy).toMatch(/^# Town hall$/m);
    expect(copy).toContain('Client\n\nRiverside Council');
    expect(copy).toContain('Completed\n\nApril 30, 2026');
    expect(copy).toContain('[Website](https://hall.example.com)');
    expect(copy).toContain('### Summary\n\nA **civic** hall by the water.');
    expect(out.get('static/llms-full.txt')).toContain(copy.trimEnd());
    // A field naming a draft shows nothing of it, as the website's page does not.
    expect(copy).not.toContain(SECRET);
    expect(out.get('static/llms-full.txt')).not.toContain(SECRET);
    // A field its layout hides at every size, or no longer shows, is left out.
    const client = nodeOf(s, 'projects', 'field.client');
    const hidden = run(s, {
      type: 'node.setStyle',
      owner: { kind: 'template', id: 'projects' },
      nodeId: client.id,
      scope: 'base',
      property: 'hidden',
      value: true
    } as EditOperation);
    expect(files(hidden).get(COPY)).not.toContain('Riverside Council');
    const removed = run(s, { type: 'node.remove', owner: { kind: 'template', id: 'projects' }, nodeId: client.id });
    for (const state of [hidden, removed]) {
      const out = files(state);
      for (const text of [out.get(COPY)!, out.get('static/llms-full.txt')!]) {
        expect(text).not.toContain('Riverside Council');
        expect(text).toContain('Completed\n\nApril 30, 2026');
        expect(text).toContain('A **civic** hall by the water.');
      }
    }
  });

  it('writes an article’s byline and groupings with its text', () => {
    const s = run(
      opened(),
      {
        type: 'collection.create',
        collectionId: 'journal',
        name: 'Journal',
        route: '/journal/',
        taxonomies: { categories: { label: 'Categories', terms: { materials: { label: 'Materials' } } } }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'journal',
        entryId: 'en_glaze',
        title: 'Glazing at home',
        authors: [{ credit: 'Mia Chen' }],
        publishedAt: '2026-04-01',
        draft: false,
        body: ['Mix the glaze thin.'],
        terms: { categories: ['materials'] }
      } as EditOperation
    );
    const copy = files(s).get('static/journal/glazing-at-home/index.html.md')!;
    expect(copy).toContain('Mia Chen');
    expect(copy).toContain('Materials');
    expect(copy).toContain('Mix the glaze thin.');
  });

  it('gives a cached run the same copies as a fresh one as an entry, its layout and its neighbours change', () => {
    const cache = new GenerationCache();
    const s = opened();
    const client = nodeOf(s, 'projects', 'field.client');
    const edited = run(s, {
      type: 'entry.update',
      collectionId: 'projects',
      entryId: 'en_hall',
      values: { client: 'Harbour Trust' }
    } as EditOperation);
    const unplaced = run(edited, { type: 'node.remove', owner: { kind: 'template', id: 'projects' }, nodeId: client.id });
    const neighbour = run(unplaced, {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_mill',
      title: 'Old mill',
      draft: false
    } as EditOperation);
    const made = [s, edited, unplaced, neighbour].map((step) => {
      const cached = generateProject(step, {}, cache);
      expect([...cached.entries()].sort()).toEqual([...generateProject(step).entries()].sort());
      return cached.get(COPY)!;
    });
    expect(made[1]).toContain('Harbour Trust');
    expect(made[2]).not.toContain('Harbour Trust');
    expect(made[2]).toContain('Completed\n\nApril 30, 2026');
  });

  it('follows a referenced record into and out of draft in a cached run, whichever document reads the drafts first', () => {
    // A record named by a project, with another draft left in the project so the published projection is a copy.
    const named = (s: ProjectState) =>
      run(
        s,
        { type: 'entry.create', collectionId: 'team', entryId: 'en_ruiz', title: 'Ana Ruiz', draft: false } as EditOperation,
        { type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', values: { lead: 'en_ruiz' } } as EditOperation
      );
    const withUrl = named(
      run(opened(), { type: 'entry.create', collectionId: 'projects', entryId: 'en_arch', title: 'Arches', draft: false } as EditOperation)
    );
    const withoutUrl = named(run(opened(), { type: 'site.update', baseUrl: '' }));
    for (const shown of [withUrl, withoutUrl]) {
      const cache = new GenerationCache();
      const hidden = run(shown, { type: 'entry.update', collectionId: 'team', entryId: 'en_ruiz', draft: true } as EditOperation);
      for (const [step, has] of [
        [shown, true],
        [hidden, false],
        [shown, true]
      ] as const) {
        const cached = generateProject(step, {}, cache);
        expect([...cached.entries()].sort()).toEqual([...generateProject(step).entries()].sort());
        expect(cached.get(COPY)!.includes('Ana Ruiz')).toBe(has);
        expect(cached.get('static/llms-full.txt')!.includes('Ana Ruiz')).toBe(has);
      }
    }
  });
});
