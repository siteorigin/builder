/**
 * The real Studio Help source under `documentation/` (#5784): every file is read from disk and checked as the shipped
 * corpus, the two seed articles say what the issue requires, and the template and author guide stay out of Help.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseHelpArticle } from '@shared/help-docs/article';
import { compileHelp } from '@shared/help-docs/bundle';
import { readHelpCorpus, resolveHelpSections, type HelpSourceFile } from '@shared/help-docs/corpus';
import { rankHelpKeywords, searchHelp } from '@shared/help-docs/search';
import { VIEWPORT_PRESETS, VIEWPORT_PRESET_NAMES } from '@shared/styles';

const ROOT = join(__dirname, '..', '..', 'documentation');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

const files: HelpSourceFile[] = walk(ROOT)
  .filter((f) => f.toLowerCase().endsWith('.md'))
  .map((f) => ({ path: relative(ROOT, f).split(sep).join('/'), source: readFileSync(f, 'utf8') }));

const corpus = readHelpCorpus(files);
// With problems the corpus cannot be resolved: the first test reports them with their file, line and column instead.
const sections = corpus.problems.length ? [] : resolveHelpSections(corpus, 'en');
const section = (ref: string) => sections.find((s) => s.ref === ref)!;

describe('the shipped Help source', () => {
  it('reads with no problems', () => {
    expect(corpus.problems.map((p) => `${p.file} ${p.line}:${p.column} ${p.message}`)).toEqual([]);
  });

  it('distinguishes the scope of page redirects, local preview and field choices', () => {
    const redirects = section('editing.links#redirects').text;
    expect(redirects).toMatch(/keeps only the path/i);
    expect(redirects).toMatch(/old domain.+old host/i);
    expect(section('editing.publishing#publish').text).toMatch(/Preview.+without publishing/i);
    expect(section('editing.contact-form#choices').text).toMatch(/instead of (?:\*\*)?Dropdown/i);
  });

  it('publishes the seed articles, and never the template or the guides', () => {
    expect([...corpus.locales.get('en')!.keys()]).toEqual(expect.arrayContaining(['history.versions', 'importing.wordpress']));
    expect(corpus.skipped).toEqual(expect.arrayContaining(['README.md', 'AUTHORING.md', '_template.md']));
    for (const s of sections) expect(s.article).not.toBe('topic.example');
  });

  it('finds the offline editor, its download controls and the separate online advice choice', () => {
    const help = compileHelp(corpus);
    const first = (text: string) => searchHelp(help, { text, locale: 'en' })[0]?.ref;
    for (const query of [
      'offline editor',
      'download local model',
      'Qwen3.5 2B',
      'Qwen3.5 4B',
      'Qwen3.5 0.8B',
      'Studio One',
      'Studio One 0.8B',
      'Studio One 2B',
      'Studio One 4B'
    ])
      expect(first(query), query).toMatch(/^editing\.offline-editor(?:#|$)/u);
    expect(first('OpenAI design advice')).toBe('editing.offline-editor#advice');
    const downloads = section('editing.offline-editor#download').text;
    expect(downloads).toContain('Use for new chats');
    expect(downloads).toContain('Studio One 2B');
    expect(downloads).toContain('Studio One 4B');
    expect(downloads).toContain('Studio One 0.8B');
    expect(downloads).toContain('Resume');
    expect(first('offline model memory target and precision')).toBe('editing.offline-editor#memory');
    const controls = section('editing.offline-editor#memory').text;
    for (const term of [
      'Advanced model options',
      'Memory target',
      'Working memory',
      'Model precision',
      'Compact',
      'Balanced',
      'Fast',
      '6-bit'
    ])
      expect(controls).toContain(term);
    const advice = section('editing.offline-editor#advice').text;
    for (const term of ['Off', 'OpenAI', 'files', 'question', 'Low', 'High']) expect(advice).toContain(term);
    expect(section('editing.offline-editor#retry').text).toContain('Undo all');
    expect(first('turn off local thinking')).toBe('editing.offline-editor#thinking');
    const thinking = section('editing.offline-editor#thinking').text;
    for (const phrase of ['on by default', 'all three model sizes', 'Automatic', 'Local thinking', 'Design advice'])
      expect(thinking).toContain(phrase);
  });

  it('finds section links, old addresses and individual placements from a setup question', () => {
    const help = compileHelp(corpus);
    const first = (text: string) => searchHelp(help, { text, locale: 'en' })[0]?.ref;
    for (const query of ['link to section anchor on page', 'anchor jump link section id', 'jump to section'])
      expect(first(query), query).toBe('editing.links#section');
    for (const query of ['external URL button', 'link to another website external URL button'])
      expect(first(query), query).toBe('editing.links#website');
    for (const query of ['change page address redirect old links', 'redirect old address page moved', '404 old URL forwarding redirects'])
      expect(first(query), query).toBe('editing.links#redirects');
    for (const query of ['insert section', 'add a section to a page', 'add component section to page'])
      expect(first(query), query).toBe('editing.first-edits#insert');
    const jump = section('editing.links#section').text;
    for (const keyword of ['Top of page', 'Section', 'Page', 'heading', 'automatically', 'Anchor ID']) expect(jump).toContain(keyword);
    expect(section('editing.links#website').text).toContain('Web address');
    expect(section('editing.links#redirects').text).toMatch(/exported.+old address/);
    expect(section('editing.links#redirects').text).toContain('Test an address');
    expect(section('editing.first-edits#insert').text).toContain('Insert');
    expect(section('editing.first-edits#insert').text).toContain('theme');
  });

  it('explains access limits, manual and connected items, review and selective recovery in standalone answers', () => {
    const help = compileHelp(corpus);
    for (const [ref, queries, controls] of [
      ['editing.sharing#live', ['Copy editor role', 'Copy editor permissions'], ['asset library', 'empty slots', 'reorder']],
      ['editing.first-edits#items', ['add item to list section', 'add another item to a list'], ['Add', 'Remove', 'Inspector']],
      [
        'editing.collections#list',
        ['show collection entries in a section', 'collection entries list component'],
        ['A collection', 'Sort entries by', 'Its own items']
      ],
      [
        'editing.first-edits#replace-words',
        ['find and replace text across site', 'replace words everywhere'],
        ['Find and Replace', 'Match case', 'Link address']
      ],
      [
        'editing.first-edits#component',
        ['create reusable component', 'make unique component'],
        ['Create component', 'Edit everywhere', 'Make unique']
      ],
      [
        'editing.first-edits#alt',
        ['review alt text', 'decorative image'],
        ['Review alt text', 'No alt text', 'Save and next', 'Decorative image']
      ],
      [
        'editing.pages#search',
        ['search title description', 'hide from search engines'],
        ['SEO', 'Search title', 'Hide from site search', 'public']
      ],
      ['history.versions#one-item', ['restore one page', 'restore one file'], ['Restore one at a time', 'Replace file', 'Undo']]
    ] as const) {
      for (const text of queries)
        expect(
          searchHelp(help, { text, locale: 'en' })
            .slice(0, 3)
            .map((hit) => hit.ref),
          text
        ).toContain(ref);
      for (const label of controls) expect(section(ref).text, ref).toContain(label);
    }
  });

  it('explains the direct hero image control before optional list navigation', () => {
    const text = section('editing.first-edits#replace-picture').text;
    expect(text).toMatch(/Layers[^.]*Inspector[^.]*Content[^.]*Image/iu);
    expect(text).toMatch(/Change…/u);
    expect(text).toMatch(/Choose image…/u);
    expect(text).toMatch(/If the picture belongs to a list[^.]*Show in[^.]*Open/iu);
    expect(text.indexOf('Choose image…')).toBeLessThan(text.indexOf('Show in'));
  });

  it('finds the controls for specific Foundation blocks, links and picture questions', () => {
    const help = compileHelp(corpus);
    for (const [ref, queries, details] of [
      ['editing.first-edits#faq', ['FAQ component', 'FAQ accordion questions answers open'], ['Items', 'Heading', 'Content', 'closed']],
      ['editing.contact-form#choices', ['dropdown select choices field options'], ['Dropdown', 'Choices', 'Field name']],
      [
        'editing.contact-form#signup',
        ['newsletter signup form mailing list', 'signup form footer newsletter slot', 'signup form provider'],
        ['Show a sign-up form', 'Edit sign-up', 'Form service', 'Slots', 'Signup form']
      ],
      ['editing.links#document', ['download file link library document'], ['Document', 'Import and link', 'browser']],
      [
        'editing.collections#feature',
        ['pin post sticky top of blog', 'pin entry to top of list'],
        ['Featured first', 'Pinned entry', 'Collection order', 'Move to first']
      ],
      ['editing.collections#picture', ['post featured image'], ['Featured image', 'Content']],
      ['editing.pictures#size', ['optimise pictures performance'], ['web-sized copy', 'Convert format', 'Assets']],
      ['editing.pictures#shape', ['image size aspect ratio shape photos'], ['Aspect ratio', 'Image shape', 'Crop and rotate']]
    ] as const) {
      for (const text of queries)
        expect(
          searchHelp(help, { text, locale: 'en' })
            .slice(0, 3)
            .map((hit) => hit.ref),
          text
        ).toContain(ref);
      for (const detail of details) expect(section(ref).text, ref).toContain(detail);
    }
  });

  it('explains booking, scheduling, permissions and external store options before an author connects a service', () => {
    const help = compileHelp(corpus);
    for (const [ref, query, facts] of [
      ['editing.contact-form#booking', 'booking request form', ['Contact form', 'Date', 'Time', 'availability']],
      ['editing.publishing#notice', 'header notice end date', ['End date', 'reminder', 'Notice text', 'publish']],
      ['editing.collections#events', 'update listings events often', ['Content', 'entry', 'publish']],
      ['editing.sharing#contributors', 'user accounts login password', ['browser', 'review', 'link']],
      ['editing.sharing#contributors', 'limit access to one page or section', ['What they can write']],
      ['editing.shop#external', 'shopify link out external store', ['Web address', 'store']],
      ['editing.links#embed', 'embed code script custom HTML', ['Embed address', 'iframe', 'script']],
      ['editing.shop#payment-link', 'payment link button external link', ['Payment link', 'Checkout link']]
    ] as const) {
      expect(
        searchHelp(help, { text: query, locale: 'en' })
          .slice(0, 3)
          .map((hit) => hit.ref),
        query
      ).toContain(ref);
      for (const fact of facts) expect(section(ref).text, ref).toContain(fact);
    }
  });

  it('looks up price changes and event dates before instructions for publishing updates', () => {
    const help = compileHelp(corpus);
    const first = (text: string) => searchHelp(help, { text, locale: 'en' })[0]?.ref;
    for (const query of [
      'add events calendar',
      'update event dates calendar',
      'update events dates calendar',
      'update listings events often'
    ])
      expect(first(query), query).toBe('editing.collections#events');
    for (const query of ['change prices update pricing', 'update prices change text content', 'change prices packages text'])
      expect(first(query), query).toBe('editing.first-edits#prices');
    expect(first('schedule publish date automatically')).toMatch(/^editing\.publishing/);
  });

  it('distinguishes one protected page from the whole site and explains multiple assignments', () => {
    const password = section('editing.pages#password').text;
    for (const name of ['Who can see the site', 'Public', 'Password protected pages', 'Set password']) expect(password).toContain(name);
    const assignment = section('editing.sharing#contributors').text;
    expect(assignment).toContain('Add something else…');
    expect(assignment).toContain('32');
    expect(assignment).toContain('cannot restrict a page assignment to one section or field');
  });

  it('points a page folder request to the right workflow and keeps manual edits easy to find', () => {
    const help = compileHelp(corpus);
    const first = (text: string) => searchHelp(help, { text, locale: 'en' })[0]?.ref;
    for (const q of ['page folder', 'attach a folder', 'how can I build a page from Markdown and photos'])
      expect(first(q), q).toMatch(/^editing\.page-folder(?:#(?:prepare|attach))?$/);
    expect(section('editing.page-folder#prepare').text).toContain('64');
    expect(section('editing.page-folder#attach').text).toContain('Page pictures.json');
    expect(first('edit the text')).toBe('editing.first-edits#edit-text');
    expect(first('image')).toBe('editing.first-edits#replace-picture');
  });

  it('distinguishes ordinary pages and navigation from collection entries and their shared index', () => {
    const help = compileHelp(corpus);
    const first = (text: string) => searchHelp(help, { text, locale: 'en' })[0]?.ref;
    expect(first('edit page content')).toBe('editing.first-edits#edit-text');
    // A whole heading wins even when semantic search favours a form's message settings.
    expect(rankHelpKeywords(help, { text: 'edit page content', locale: 'en' }).exact[0]?.ref).toBe('editing.first-edits#edit-text');
    for (const query of ['add new page', 'new page', 'create new page route address', 'pages list create page'])
      expect(first(query), query).toMatch(/^editing\.pages(?:#(?:new|address))?$/);
    for (const query of ['header menu', 'menu link navigation header', 'add menu item header navigation links'])
      expect(first(query), query).toBe('editing.pages#menu');
    expect(first('password protect page')).toBe('editing.pages#password');
    const password = section('editing.pages#password').text;
    for (const phrase of ['Require a password', 'Site visibility', 'Node.js server', 'Cloudflare Pages', 'anyone with the address'])
      expect(password).toContain(phrase);
    expect(first('draft page hidden from visitors')).toBe('editing.pages#draft');
    for (const query of ['add a collection', 'create a collection add entries', 'new collection content left rail'])
      expect(first(query), query).toMatch(/^editing\.collections(?:#create)?$/);
    expect(first('add collection entry publish')).toBe('editing.collections#entry');
    for (const query of [
      'archive index posts per page',
      'collection archive page layout index',
      'collection index visitor browsing search settings'
    ])
      expect(first(query), query).toMatch(/^editing\.collections#(?:index|browsing)$/);
    const page = section('editing.pages#new').text;
    for (const label of ['Add page', 'Inside', 'Starts with', 'Add to header menu', 'Add to footer links']) expect(page).toContain(label);
    expect(section('editing.pages#menu').text).toContain('Edit header menu');
    expect(section('editing.pages#draft').text).toContain('Make draft');
    expect(section('editing.pages#address').text).toContain('Page settings');
    expect(section('editing.collections#create').text).toContain('Custom collection');
    const entry = section('editing.collections#entry').text;
    for (const label of ['Create draft', 'Add to next publish', 'Publish the site with each post']) expect(entry).toContain(label);
    expect(section('editing.collections#index').text).toContain('Index settings');
  });

  it('keeps publishing distinct from a live session and an editable handoff distinct from website files', () => {
    const help = compileHelp(corpus);
    const first = (text: string) => searchHelp(help, { text, locale: 'en' })[0]?.ref;
    expect(first('publish changes live')).toBe('editing.publishing#publish');
    expect(first('Publish to web')).toBe('editing.publishing#first-publish');
    for (const query of ['go live', 'publish website go live', 'publish live site online hosting'])
      expect(first(query), query).toMatch(/^editing\.publishing(?:#(?:first-)?publish)?$/);
    for (const query of ['export hand off another person', 'hand over project to client transfer ownership'])
      expect(first(query), query).toMatch(/^editing\.publishing(?:#handoff)?$/);
    expect(first('live session')).toBe('editing.sharing#live');
    expect(section('editing.publishing').text).toContain('Publish to web');
    expect(section('editing.publishing').text).toContain('Editable project');
    expect(section('editing.publishing#publish').text).toContain('Publish changes');
    const handoff = section('editing.publishing#handoff').text;
    for (const name of ['Export files', 'Editable project', 'ZIP file', 'Open project…', 'Save here']) expect(handoff).toContain(name);
    expect(section('editing.publishing#website').text).toContain('Website files');
  });

  it('answers a first-time publisher who has neither a domain nor a host (#6863)', () => {
    const help = compileHelp(corpus);
    for (const text of [
      'Do I need a domain?',
      'free hosting',
      'publish for free',
      'How do I get a web address?',
      'How do I get my website online?'
    ])
      expect(searchHelp(help, { text, locale: 'en' })[0]?.ref, text).toBe('editing.publishing#first-publish');
    const first = section('editing.publishing#first-publish').text;
    for (const name of [
      'Publish to web',
      'Where to publish',
      'Use a free hosting service',
      'Recommended for this site.',
      'Create site',
      'Replace on next publish',
      'Open live site',
      'Copy address',
      'Copy published address',
      'Add a domain'
    ])
      expect(first).toContain(name);
    // A site is made, then published to, and its link is given out only once it is live.
    const steps = ['Create site', 'choose Publish.', 'Open live site', 'Copy address'].map((name) => first.indexOf(name));
    expect(steps.every((at, i) => at > (steps[i - 1] ?? -1))).toBe(true);
  });

  it('finds page assignments, live roles and form delivery by the words used in setup questions', () => {
    const help = compileHelp(corpus);
    const find = (text: string) =>
      searchHelp(help, { text, locale: 'en' })
        .slice(0, 3)
        .map((hit) => hit.ref);
    for (const query of [
      'give someone access team permissions',
      'invite collaborator permissions access role',
      'collaborate users roles',
      'invite editor account'
    ])
      expect(
        find(query).some((ref) => ref.startsWith('editing.sharing')),
        query
      ).toBe(true);
    expect(find('contributor links')).toContain('editing.sharing#contributors');
    expect(section('editing.sharing').text).toContain('Contributor links…');
    expect(section('editing.sharing').text).toContain('drafts');
    const assignment = section('editing.sharing#contributors').text;
    for (const label of ['What they can write', 'New link', 'Make link', 'Revoke link']) expect(assignment).toContain(label);
    expect(section('editing.sharing#live').text).toContain('Copy editor');
    expect(section('editing.sharing#live').text).toContain('Ask to join');
    for (const query of ['contact form endpoint form service', 'form submission email', 'web3forms', 'contact form messages not sending'])
      expect(
        find(query).some((ref) => ref.startsWith('editing.contact-form')),
        query
      ).toBe(true);
    expect(find('form endpoint')).toContain('editing.contact-form#sending');
    expect(section('editing.contact-form').text).toContain('Form service');
    expect(section('editing.contact-form#sending').text).toContain('Form endpoint URL');
    expect(section('editing.contact-form#fields').text).toContain('Telephone');
    expect(section('editing.contact-form#test').text).toContain('Send one real test message');
    expect(section('editing.contact-form#messages').text).toContain('After sending, go to');
  });

  it('answers file upload questions with the field, the receiving service and its limits', () => {
    const help = compileHelp(corpus);
    const ref = 'editing.contact-form#files';
    for (const text of ['contact form file upload', 'file attachment', 'where do uploaded files go']) {
      const top = searchHelp(help, { text, locale: 'en' }).slice(0, 3);
      expect(
        top.map((hit) => hit.ref),
        text
      ).toContain(ref);
    }
    const answer = section(ref).text;
    for (const fact of ['Add field', 'File upload', 'Accepted files', 'Form service', 'size limit', 'built-in form handler'])
      expect(answer).toContain(fact);
  });

  it('answers shop questions before choosing a design and separates sample products from checkout', () => {
    const help = compileHelp(corpus);
    const find = (text: string) =>
      searchHelp(help, { text, locale: 'en' })
        .slice(0, 3)
        .map((hit) => hit.ref);
    for (const query of ['shop', 'add a shop later', 'Shopify store', 'ecommerce', 'ecommerce checkout payments'])
      expect(find(query), query).toContain('editing.shop#connect');
    for (const query of ['sell tickets shop checkout payments', 'add shop ecommerce to existing site'])
      expect(
        find(query).some((ref) => ref === 'editing.shop' || ref.startsWith('editing.shop#')),
        query
      ).toBe(true);
    expect(find('payment link')).toContain('editing.shop#payment-link');
    expect(section('editing.shop#connect').text).toContain('Site settings');
    expect(section('editing.shop#connect').text).toContain('Shopify store');
    expect(section('editing.shop#connect').text).toMatch(/demo.+payment/i);
    expect(section('editing.shop#products').text).toContain('Product details');
    expect(section('editing.shop#payment-link').text).toContain('Checkout link');
  });

  it('finds reversible section visibility and distinguishes one width from the whole page', () => {
    const help = compileHelp(corpus);
    for (const text of ['hide a section without deleting it', 'show a hidden section', 'hide on phone only']) {
      const refs = searchHelp(help, { text, locale: 'en' })
        .slice(0, 3)
        .map((hit) => hit.ref);
      expect(refs, text).toContain('editing.screen-sizes#visibility');
    }
    const visibility = section('editing.screen-sizes#visibility').text;
    for (const name of ['Layers', 'Hide on phone only', 'Hide at every size', 'Show at every size', 'Preview'])
      expect(visibility).toContain(name);
  });

  it('distinguishes Welcome pictures, page widths and the responsive check in Studio Help', () => {
    const help = compileHelp(corpus);
    for (const text of ['mobile phone reading text', 'mobile responsive view', 'preview device tablet phone']) {
      const refs = searchHelp(help, { text, locale: 'en' })
        .slice(0, 3)
        .map((hit) => hit.ref);
      expect(refs, text).toContain('editing.screen-sizes#preview');
    }
    expect(section('editing.screen-sizes#designs').text).toContain('Side by side');
    const preview = section('editing.screen-sizes#preview').text;
    for (const [key, width] of Object.entries(VIEWPORT_PRESETS)) {
      expect(preview).toContain(VIEWPORT_PRESET_NAMES[key as keyof typeof VIEWPORT_PRESETS]);
      expect(preview).toContain(String(width));
    }
    expect(preview).toContain('Compare sizes');
    expect(section('editing.screen-sizes#phone-text').text).toContain('Edit styles for');
    expect(section('editing.screen-sizes#check').text).toContain('Check responsive layout');
  });

  it('has no placeholder or editorial notes in any published section', () => {
    for (const s of sections) expect(`${s.heading}\n${s.text}`).not.toMatch(/\b(TODO|TBD|FIXME|lorem|placeholder)\b/i);
  });

  it('gives every section its own text and a standalone answer', () => {
    for (const s of sections) expect(s.text.trim().length, s.ref).toBeGreaterThan(40);
  });
});

describe('the WordPress article', () => {
  it('names the destinations from Welcome and from an open project', () => {
    expect(section('importing.wordpress#new-project').destinations).toEqual(['welcome.wordpress']);
    expect(section('importing.wordpress#existing-project').destinations).toEqual(['import.wordpress']);
  });

  it('separates a new project, an existing one and a connected source', () => {
    expect(section('importing.wordpress#new-project').text).toMatch(/WordPress site…/);
    expect(section('importing.wordpress#existing-project').text).toMatch(/one-time copy/);
    expect(section('importing.wordpress#connected-source').text).toMatch(/sync/);
  });

  it('explains the common terms and makes no promise about plugins or missing pictures', () => {
    const terms = section('importing.wordpress#file-types').text;
    for (const word of [/WXR/, /XML/, /backup/i]) expect(terms).toMatch(word);
    const pictures = section('importing.wordpress#pictures').text;
    expect(pictures).toMatch(/not included/);
    expect(pictures).toMatch(/does not recreate the site's plugins/);
  });
});

describe('the history article', () => {
  it('can look up the controls for stopping or undoing a request separately from a saved version', () => {
    const help = compileHelp(corpus);
    for (const text of ['undo changes earlier version history', 'stop and undo', 'stop and keep', 'undo AI edit']) {
      const hits = searchHelp(help, { text, locale: 'en' });
      expect(
        hits.slice(0, 3).map((hit) => hit.ref),
        text
      ).toContain('history.versions#undo');
    }
    const undo = section('history.versions#undo').text;
    for (const control of [
      'Stop and keep',
      'Stop and undo',
      'Continue',
      'Stop capture',
      'Undo all',
      'Review in history',
      'toolbar',
      'guest',
      'host'
    ])
      expect(undo).toContain(control);
  });

  it('links the saved versions section to its destination and says which action copies', () => {
    expect(section('history.versions#saved-versions').destinations).toEqual(['history.versions']);
    const restore = section('history.versions#one-item').text;
    expect(restore).toContain('restores the entire page');
    expect(restore).toContain('later changes');
    expect(section('history.versions#new-chat').text).toMatch(/makes no copy/);
    expect(section('history.versions#branch').text).toMatch(/copy of the chat and the design/);
  });
});

describe('the article template', () => {
  it('is a valid article once copied into a locale folder, and links resolve in the corpus', () => {
    const template = files.find((f) => f.path === '_template.md')!;
    const copy: HelpSourceFile = { path: 'en/topic/example.md', source: template.source };
    expect(parseHelpArticle(copy.path, copy.source).problems).toEqual([]);
    const withCopy = readHelpCorpus([...files, copy]);
    expect(withCopy.problems).toEqual([]);
  });
});
