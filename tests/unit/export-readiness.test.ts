/**
 * Export readiness (issue 17): the website export names each contact form visitors cannot send, in Project health's
 * own words, and every note or finding that can be fixed in the editor leads to where it is fixed: the form's
 * settings, or a field of Site details. A note about an earlier export says once it was fixed that the files need
 * exporting again.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import type { Diagnostic, ExportNote } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { FORM_SERVICES } from '@shared/form-contract';
import { projectDesign } from './fixtures/packs';
import { installComponent, makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import {
  formNameDiagnostics,
  formNameNotes,
  searchSocketNote,
  validateState,
  websiteFormNotes,
  websiteFormProblems
} from '@pipeline/validate';
import { overlongHostRules, overlongRuleMessage } from '@generator/host-redirects';
import { generateProject } from '@generator/index';
import { headingOutline, publicUrlNote, publicUrlWarning } from '@generator/checks';
import { destinationForDiagnostic, destinationLabel, formDestinationField, noteState } from '../../src/renderer/src/lib/destinations';

const fresh = () => createStarterState('business', 'Test Studio', false);
const apply = (s: ProjectState, ops: Parameters<typeof applyOperations>[1]) => {
  const r = applyOperations(s, ops);
  return r.state;
};

/** A Lookbook page holding a new contact form, as inserted: its service setting left blank. */
function lookbook(props: Record<string, unknown> = {}): { s: ProjectState; node: InstanceNode; pageId: string } {
  const s = apply(fresh(), [{ type: 'page.create', pageId: 'pg_lookbook', title: 'Lookbook', route: '/lookbook/' }]);
  const node = place(s, s.pages.pg_lookbook, props);
  return { s, node, pageId: 'pg_lookbook' };
}

function place(s: ProjectState, tree: NodeTree, props: Record<string, unknown> = {}): InstanceNode {
  const def = s.components[installComponent(s, 'contact.form')];
  const node = makeInstance(def, props);
  tree.nodes[node.id] = node;
  tree.rootIds.push(node.id);
  return node;
}

const healthForms = (s: ProjectState) => validateState(s).filter((d) => d.code === 'FORM_UNCONNECTED');
const at = (d: Pick<Diagnostic, 'owner' | 'nodeId'>) => `${d.owner?.kind}:${d.owner?.id}:${d.nodeId}`;

describe('the website’s contact forms visitors cannot send', () => {
  it('are Project health’s own findings, naming the page, each leading to its form', () => {
    const { s, node } = lookbook();
    const health = healthForms(s).filter((d) => d.nodeId === node.id);
    expect(health).toHaveLength(1);
    expect(websiteFormProblems(s)).toEqual(health);
    expect(health[0].message).toBe(
      `Lookbook: the contact form is not connected to a form service, so visitors cannot send it. ${FORM_SERVICES.endpoint.missing}`
    );
    expect(websiteFormNotes(s)).toEqual([
      {
        message: health[0].message,
        // Also in parts, so the Publish dialog says what several forms share once (#5946).
        place: 'Lookbook',
        subject: 'contact form',
        cause: 'Not connected to a form service.',
        remedy: FORM_SERVICES.endpoint.missing,
        destination: { kind: 'form', owner: { kind: 'page', id: 'pg_lookbook' }, nodeId: node.id, setting: 'connection' }
      }
    ]);
  });

  it('tells two forms with the same words apart by where they lead', () => {
    const { s, node } = lookbook();
    const second = place(s, s.pages.pg_lookbook);
    const notes = websiteFormNotes(s);
    expect(notes.map((n) => n.message)).toEqual([notes[0].message, notes[0].message]);
    expect(notes.map((n) => n.destination?.kind === 'form' && n.destination.nodeId)).toEqual([node.id, second.id]);
  });

  it('leaves out a connected form', () => {
    const { s } = lookbook({ endpoint: 'https://formspree.io/f/abcd1234' });
    expect(websiteFormProblems(s)).toEqual([]);
  });

  it('leaves out a form on a draft, which the website leaves out, while Project health still lists it', () => {
    const { s, node } = lookbook();
    const drafted = apply(s, [{ type: 'page.update', pageId: 'pg_lookbook', draft: true }]);
    expect(healthForms(drafted).map(at)).toContain(`page:pg_lookbook:${node.id}`);
    expect(websiteFormProblems(drafted)).toEqual([]);
  });

  it('lists a form in the shared footer while a published page, entry or collection index shows it', () => {
    const s = fresh();
    const node = place(s, s.site.shell.footer);
    expect(websiteFormProblems(s).map(at)).toEqual([`shell:footer:${node.id}`]);
    expect(websiteFormProblems(s)[0].message).toMatch(/^Footer: the contact form is not connected/);
    for (const id of s.site.pageOrder) s.pages[id].showFooter = false;
    expect(websiteFormProblems(s)).toEqual([]);
    // A draft entry shows nothing to visitors; a published one shows the footer.
    const drafted = apply(s, [
      { type: 'collection.create', collectionId: 'posts', pages: { detail: true, archive: false } },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_soon', title: 'Coming soon' }
    ]);
    expect(websiteFormProblems(drafted)).toEqual([]);
    const published = apply(drafted, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_soon', draft: false }]);
    expect(websiteFormProblems(published).map(at)).toEqual([`shell:footer:${node.id}`]);
    // A collection's index shows it from the start, with no entry published (#1348).
    const indexed = apply(drafted, [{ type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: true } }]);
    expect(websiteFormProblems(indexed).map(at)).toEqual([`shell:footer:${node.id}`]);
  });

  it('lists a form in a collection’s layout only while an entry of it is published', () => {
    const drafted = apply(fresh(), [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_soon', title: 'Coming soon' }
    ]);
    const layout = drafted.collections.posts.settings.template!;
    const node = place(drafted, layout);
    expect(healthForms(drafted).map(at)).toContain(`template:posts:${node.id}`);
    expect(websiteFormProblems(drafted).filter((d) => d.owner?.kind === 'template')).toEqual([]);
    const published = apply(drafted, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_soon', draft: false }]);
    expect(
      websiteFormProblems(published)
        .filter((d) => d.owner?.kind === 'template')
        .map(at)
    ).toEqual([`template:posts:${node.id}`]);
  });

  it('refuses a layout’s form taking its endpoint from each entry, which would let an entry decide where it sends', () => {
    // Entry content › Form endpoint URL › each entry's excerpt: editing an entry, or syncing it from a CMS, would send
    // visitors' messages wherever its excerpt says (#1127).
    const s = apply(fresh(), [
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_open',
        title: 'Open studio',
        draft: false,
        excerpt: 'https://formspree.io/f/abcd1234'
      }
    ]);
    const node = place(s, s.collections.posts.settings.template!);
    expect(() =>
      apply(s, [
        {
          type: 'node.setBinding',
          owner: { kind: 'template', id: 'posts' },
          nodeId: node.id,
          field: 'prop',
          prop: 'endpoint',
          binding: { $entry: 'excerpt' }
        }
      ])
    ).toThrow(/a form's destination is set on the form, never read from an entry/);
    // Written by hand, it is an error, and the form is judged by its own settings: it has none, so it cannot send.
    node.props.endpoint = { $entry: 'excerpt' };
    expect(
      validateState(s)
        .filter((d) => d.nodeId === node.id)
        .map((d) => [d.severity, d.code])
    ).toEqual(
      expect.arrayContaining([
        ['error', 'COLLECTION_SOURCE'],
        ['warning', 'FORM_UNCONNECTED']
      ])
    );
    expect(websiteFormProblems(s).map((d) => [at(d), d.message])).toEqual([
      [
        `template:posts:${node.id}`,
        `Posts layout: the contact form is not connected to a form service, so visitors cannot send it. ${FORM_SERVICES.endpoint.missing}`
      ]
    ]);
    // Go to form opens the layout at the setting, typed in Content.
    const dest = {
      kind: 'form' as const,
      owner: { kind: 'template' as const, id: 'posts' },
      nodeId: node.id,
      setting: 'connection' as const
    };
    expect(formDestinationField(s, dest)).toEqual({ prop: 'endpoint', label: 'Form endpoint URL' });
  });

  it('lets a layout’s connected form show each entry’s own words, and judges it by the layout’s settings', () => {
    // Each entry's Invitation, which nothing else on its page shows, is its form's heading.
    const s = apply(fresh(), [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'collection.update', collectionId: 'posts', fields: { invite: { type: 'string', label: 'Invitation' } } },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_open',
        title: 'Open studio',
        draft: false,
        values: { invite: 'Book a studio visit' }
      },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_blank',
        title: 'Coming soon',
        draft: false,
        values: { invite: 'Ask about the launch' }
      }
    ]);
    const node = place(s, s.collections.posts.settings.template!, { provider: 'endpoint', endpoint: 'https://formspree.io/f/abcd1234' });
    const bound = apply(s, [
      {
        type: 'node.setBinding',
        owner: { kind: 'template', id: 'posts' },
        nodeId: node.id,
        field: 'prop',
        prop: 'heading',
        binding: { $entry: 'field.invite' }
      }
    ]);
    expect(validateState(bound).filter((d) => d.nodeId === node.id && (d.severity === 'error' || d.code === 'FORM_UNCONNECTED'))).toEqual(
      []
    );
    expect(websiteFormProblems(bound)).toEqual([]);
    const page = (slug: string) =>
      String([...generateProject(bound).entries()].find(([path]) => path.includes(slug) && path.endsWith('.svelte'))?.[1]);
    for (const [slug, invite] of [
      ['open-studio', 'Book a studio visit'],
      ['coming-soon', 'Ask about the launch']
    ]) {
      expect(page(slug)).toContain(invite);
      expect(page(slug)).toContain('https://formspree.io/f/abcd1234');
    }
  });

  it('never stops Project health over a setting written by hand that cannot be read', () => {
    const unreadable = { toString: null };
    const { s, node } = lookbook({ provider: 'web3forms', accessKey: unreadable });
    expect(() => validateState(s)).not.toThrow();
    // A layout's form, with a key of its own no one can read.
    const posts = apply(fresh(), [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_soon', title: 'Coming soon', draft: false }
    ]);
    place(posts, posts.collections.posts.settings.template!, { provider: 'web3forms', accessKey: unreadable });
    expect(() => validateState(posts)).not.toThrow();
    expect(() => websiteFormProblems(posts)).not.toThrow();
    expect(node.id).toBeTruthy();
  });
});

describe('the public URL note', () => {
  it('leads to the Public URL field, and says the URL is optional and where it is', () => {
    const s = fresh();
    s.site.baseUrl = '';
    expect(publicUrlNote(s)).toEqual({ message: publicUrlWarning(s), destination: { kind: 'site', field: 'baseUrl' } });
    expect(publicUrlWarning(s)).toBe(
      'No public site URL is set, so canonical links, social image URLs and the sitemap were omitted. If the site will have its own address, add it as the Public URL in Site settings › Site details.'
    );
    s.site.baseUrl = 'https://example.com';
    expect(publicUrlNote(s)).toBeNull();
  });
});

describe('the SearchSocket note (#1903)', () => {
  const ENDPOINT = 'https://search.example.com/api/search';
  const withSearch = (s: ProjectState = fresh()) =>
    apply(s, [{ type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, componentId: 'site.search' }]);
  const socket = (s: ProjectState, search: Record<string, unknown> = {}) =>
    apply(s, [{ type: 'site.update', search: { provider: 'searchsocket', ...search } } as Parameters<typeof applyOperations>[1][number]]);

  it('names a published Site search asking SearchSocket with no address, leading to Site search', () => {
    const s = socket(withSearch());
    const note = searchSocketNote(s)!;
    expect(note).toEqual({
      message:
        'Site search uses Upstash search (SearchSocket), but no Search address is set, so every search on the website fails. Set the Search address, or choose This site’s own index, in Site settings › Site search, then export again.',
      destination: { kind: 'site', field: 'search' }
    });
    expect(destinationLabel(note.destination!)).toBe('Go to Site search');
    expect(noteState(s, note, [])).toBe('open');
    // An address that can't be used fixes nothing; one that works does, as does the site's own index.
    const unusable = structuredClone(s);
    unusable.site.search = { provider: 'searchsocket', endpoint: 'http://search.example.com/api/search' };
    expect(noteState(unusable, note, [])).toBe('open');
    expect(noteState(socket(s, { endpoint: ENDPOINT }), note, [])).toBe('fixed');
    expect(
      noteState(
        apply(s, [{ type: 'site.update', search: { provider: 'builtin' } } as Parameters<typeof applyOperations>[1][number]]),
        note,
        []
      )
    ).toBe('fixed');
    // Gone once the website shows no Site search: its page made a draft, or the box removed.
    const gone = structuredClone(s);
    const home = gone.pages[gone.site.homePageId];
    for (const id of Object.keys(home.nodes))
      if (home.nodes[id].kind === 'instance' && (home.nodes[id] as InstanceNode).definitionId.includes('search')) delete home.nodes[id];
    home.rootIds = home.rootIds.filter((id) => Object.hasOwn(home.nodes, id));
    expect(noteState(gone, note, [])).toBe('gone');
  });

  it('names a saved address that can’t be used, and why', () => {
    const s = withSearch();
    s.site.search = { provider: 'searchsocket', endpoint: 'http://search.example.com/api/search' };
    const note = searchSocketNote(s)!;
    expect(note.message).toContain('at an address that can’t be used');
    expect(note.message).not.toContain('search.example.com');
    expect(note.message).toContain('must start with https://');
    expect(noteState(s, note, [])).toBe('open');
  });

  it('says nothing while search works or the website shows no Site search', () => {
    expect(searchSocketNote(socket(withSearch(), { endpoint: ENDPOINT }))).toBeNull();
    expect(searchSocketNote(withSearch())).toBeNull();
    // SearchSocket chosen, but no published page searches.
    expect(searchSocketNote(socket(fresh()))).toBeNull();
    const draft = socket(
      apply(fresh(), [
        { type: 'page.create', pageId: 'pg_find', title: 'Find', route: '/find/', draft: true } as Parameters<
          typeof applyOperations
        >[1][number]
      ])
    );
    const onDraft = apply(draft, [{ type: 'node.insert', owner: { kind: 'page', id: 'pg_find' }, componentId: 'site.search' }]);
    expect(searchSocketNote(onDraft)).toBeNull();
  });
});

describe('the signup form block (#664)', () => {
  it('is checked as a form: it cannot send until connected, and its finding leads to its settings', () => {
    const s = fresh();
    const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const next = apply(s, [
      { type: 'node.insert', newNodeId: 'n_signsec', owner, parentId: null, componentId: 'layout.section' },
      { type: 'node.insert', newNodeId: 'n_signup', owner, parentId: 'n_signsec', slot: 'content', componentId: 'block.signup' }
    ]);
    const found = healthForms(next).filter((d) => d.nodeId === 'n_signup');
    expect(found).toHaveLength(1);
    expect(found[0].message).toMatch(/the signup form is not connected to a form service, so visitors cannot send it\. /);
    expect(destinationForDiagnostic(next, found[0])).toEqual({ kind: 'form', owner, nodeId: 'n_signup', setting: 'connection' });
    // Listed before an export, leading to its endpoint.
    const signupNote = (s: ProjectState) =>
      websiteFormNotes(s).find((n) => n.destination?.kind === 'form' && n.destination.nodeId === 'n_signup');
    const note = signupNote(next);
    expect(note?.message).toBe(found[0].message);
    expect(note?.destination?.kind === 'form' ? formDestinationField(next, note.destination) : null).toMatchObject({ prop: 'endpoint' });
    // With Web3Forms chosen, it leads to the access key instead.
    const web3 = apply(next, [{ type: 'instance.setProp', owner, nodeId: 'n_signup', prop: 'provider', value: 'web3forms' }]);
    const keyNote = signupNote(web3);
    expect(keyNote?.destination?.kind === 'form' ? formDestinationField(web3, keyNote.destination) : null).toMatchObject({
      prop: 'accessKey'
    });
    const connected = apply(next, [
      { type: 'instance.setProp', owner, nodeId: 'n_signup', prop: 'endpoint', value: 'https://formspree.io/f/mknqwzrb' }
    ]);
    expect(healthForms(connected).filter((d) => d.nodeId === 'n_signup')).toEqual([]);
    expect(signupNote(connected)).toBeUndefined();
  });

  it('shows its heading as a Heading 3, in the page outline and its Markdown copy alike', () => {
    const s = fresh();
    const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const next = apply(s, [
      { type: 'site.update', markdownMirrors: true },
      { type: 'node.insert', newNodeId: 'n_signsec', owner, parentId: null, componentId: 'layout.section' },
      { type: 'node.insert', newNodeId: 'n_signup', owner, parentId: 'n_signsec', slot: 'content', componentId: 'block.signup' }
    ]);
    expect(
      headingOutline(next, s.site.homePageId)
        .filter((h) => h.text === 'Get our newsletter')
        .map((h) => h.level)
    ).toEqual([3]);
    // The copy's headings sit one below its own title (#): a Heading 3 is ####, as a section's Heading 2 is ###.
    expect(generateProject(next).get('static/index.html.md')).toMatch(/^#### Get our newsletter$/m);
  });

  it('names the kind of form in a Netlify name clash: signup forms, or forms of both kinds', () => {
    const s = fresh();
    const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const netlify = (nodeId: string, name: string): Parameters<typeof applyOperations>[1] => [
      { type: 'instance.setProp', owner, nodeId, prop: 'provider', value: 'netlify' },
      { type: 'instance.setProp', owner, nodeId, prop: 'formName', value: name }
    ];
    const base = apply(s, [
      { type: 'node.insert', newNodeId: 'n_signsec', owner, parentId: null, componentId: 'layout.section' },
      { type: 'node.insert', newNodeId: 'n_signup1', owner, parentId: 'n_signsec', slot: 'content', componentId: 'block.signup' },
      { type: 'node.insert', newNodeId: 'n_signup2', owner, parentId: 'n_signsec', slot: 'content', componentId: 'block.signup' },
      { type: 'node.insert', newNodeId: 'n_contact', owner, parentId: null, componentId: 'contact.form' }
    ]);
    const signups = apply(base, [
      ...netlify('n_signup1', 'newsletter'),
      ...netlify('n_signup2', 'newsletter'),
      ...netlify('n_contact', 'contact')
    ]);
    expect(formNameDiagnostics(signups).map((d) => d.message)).toEqual(
      expect.arrayContaining([expect.stringContaining('2 signup forms send to the Netlify form “newsletter”')])
    );
    const mixed = apply(base, [...netlify('n_signup1', 'contact'), ...netlify('n_contact', 'contact')]);
    expect(formNameDiagnostics(mixed).map((d) => d.message)).toEqual(
      expect.arrayContaining([expect.stringContaining('2 forms send to the Netlify form “contact”')])
    );
  });
});

describe('where a Project health finding leads', () => {
  it('opens a form’s settings for its form findings, and Site details for a site image', () => {
    const { s, node } = lookbook();
    const owner: OwnerRef = { kind: 'page', id: 'pg_lookbook' };
    const finding = (code: string): Diagnostic => ({ severity: 'warning', code, message: '', owner, nodeId: node.id });
    expect(destinationForDiagnostic(s, finding('FORM_UNCONNECTED'))).toEqual({
      kind: 'form',
      owner,
      nodeId: node.id,
      setting: 'connection'
    });
    expect(destinationForDiagnostic(s, finding('FORM_FIELD_KEYS'))).toEqual({ kind: 'form', owner, nodeId: node.id, setting: 'fieldKeys' });
    expect(destinationForDiagnostic(s, finding('FORM_NO_CHOICES'))).toEqual({
      kind: 'form',
      owner,
      nodeId: node.id,
      setting: 'fieldChoices'
    });
    expect(destinationForDiagnostic(s, finding('FORM_NAME_DUPLICATE'))).toEqual({
      kind: 'form',
      owner,
      nodeId: node.id,
      setting: 'formName'
    });
    // Anything else keeps its own action.
    expect(destinationForDiagnostic(s, finding('BUTTON_UNLINKED'))).toBeNull();
    // The site's icon or sharing image, set to something that is not a picture: Site details.
    expect(destinationForDiagnostic(s, { severity: 'error', code: 'ASSET_NOT_IMAGE', message: '', site: 'favicon' })).toEqual({
      kind: 'site',
      field: 'favicon'
    });
    expect(destinationForDiagnostic(s, { severity: 'error', code: 'ASSET_NOT_IMAGE', message: '', site: 'socialImage' })).toEqual({
      kind: 'site',
      field: 'socialImage'
    });
    // A page's own sharing image is the page's, not the site's.
    expect(destinationForDiagnostic(s, { severity: 'error', code: 'ASSET_NOT_IMAGE', message: '', owner, site: 'socialImage' })).toBeNull();
    expect([
      destinationLabel({ kind: 'form', owner, nodeId: node.id, setting: 'connection' }),
      destinationLabel({ kind: 'site', field: 'baseUrl' })
    ]).toEqual(['Go to form', 'Go to Public URL']);
  });

  it('keeps Show on page for a clash found at a placement whose design holds the form', () => {
    const s = fresh();
    const form = s.components[installComponent(s, 'contact.form')];
    // A banner design of the project's own, placed on Home, whose tree holds the form.
    const wrapper = projectDesign(s, {
      componentId: 'project.banner',
      name: 'Banner',
      properties: {},
      parts: {},
      build: (b) => b.el('root', 'section', {}, [])
    });
    const inner = makeInstance(form, { provider: 'netlify' });
    wrapper.tree!.nodes[inner.id] = inner;
    (wrapper.tree!.nodes[wrapper.tree!.rootIds[0]] as { children: string[] }).children.push(inner.id);
    const home = s.pages[s.site.homePageId];
    const placed = makeInstance(wrapper);
    home.nodes[placed.id] = placed;
    home.rootIds.push(placed.id);
    const again = { ...structuredClone(placed), id: 'n_banner_again' };
    home.nodes[again.id] = again;
    home.rootIds.push(again.id);
    const clashes = formNameDiagnostics(s).filter((d) => d.owner?.kind === 'page');
    expect(clashes.length).toBeGreaterThan(0);
    for (const d of clashes) expect(destinationForDiagnostic(s, d)).toBeNull();
    // A setting of the placement's own that happens to share the name is not the form's.
    wrapper.properties.formName = { type: 'string', label: 'Form name', default: '' } as never;
    for (const d of clashes) expect(destinationForDiagnostic(s, d)).toBeNull();
  });

  it('focuses the setting the form’s service needs now, or the service when none can be read', () => {
    const { s, node } = lookbook();
    const dest = {
      kind: 'form' as const,
      owner: { kind: 'page' as const, id: 'pg_lookbook' },
      nodeId: node.id,
      setting: 'connection' as const
    };
    expect(formDestinationField(s, dest)?.prop).toBe('endpoint');
    node.props.provider = 'web3forms';
    expect(formDestinationField(s, dest)?.prop).toBe('accessKey');
    node.props.provider = 'carrier-pigeon';
    expect(formDestinationField(s, dest)?.prop).toBe('provider');
    expect(formDestinationField(s, { ...dest, setting: 'formName' })?.prop).toBe('formName');
    // A field finding opens the row with the problem: the second of two fields sent under one name, or a question with
    // no choices. With none found, the list itself.
    const fields = [
      { id: 'f_name', label: 'Name', name: 'name', type: 'text' },
      { id: 'f_pick', label: 'Pick one', name: 'pick', type: 'choice', options: [] },
      { id: 'f_again', label: 'Your name', name: 'name', type: 'text' }
    ];
    node.props.fields = fields;
    expect(formDestinationField(s, { ...dest, setting: 'fieldKeys' })).toEqual({
      prop: 'fields',
      label: 'Fields',
      itemId: 'f_again',
      field: 'name'
    });
    expect(formDestinationField(s, { ...dest, setting: 'fieldChoices' })).toEqual({
      prop: 'fields',
      label: 'Fields',
      itemId: 'f_pick',
      field: 'options'
    });
    node.props.fields = [fields[0]];
    expect(formDestinationField(s, { ...dest, setting: 'fieldKeys' })).toEqual({ prop: 'fields', label: 'Fields' });
    // A form deleted since has nowhere to go.
    delete s.pages.pg_lookbook.nodes[node.id];
    expect(formDestinationField(s, dest)).toBeNull();
  });

  it('leads each of a form’s field findings to its own row', () => {
    const { s, node } = lookbook();
    node.props.fields = [
      { id: 'f_one', label: 'Pick one', name: 'one', type: 'choice', options: [] },
      { id: 'f_two', label: 'Pick two', name: 'two', type: 'choice', options: [] }
    ];
    const findings = validateState(s).filter((d) => d.code === 'FORM_NO_CHOICES' && d.nodeId === node.id);
    expect(findings.map((d) => d.site)).toEqual([`${node.id}|fields|f_one`, `${node.id}|fields|f_two`]);
    const rows = findings.map(
      (d) => formDestinationField(s, destinationForDiagnostic(s, d) as Parameters<typeof formDestinationField>[1])?.itemId
    );
    expect(rows).toEqual(['f_one', 'f_two']);
    // A row deleted since: the first that still has the problem.
    node.props.fields = [(node.props.fields as unknown[])[1]];
    expect(formDestinationField(s, destinationForDiagnostic(s, findings[0]) as Parameters<typeof formDestinationField>[1])?.itemId).toBe(
      'f_two'
    );
  });
});

describe('an earlier export’s note, read against the project now', () => {
  it('leads to the form while it still cannot send, then says to export again', () => {
    const { s, node } = lookbook();
    // Another form visitors cannot send stays on the site throughout: the note is about its own form only.
    place(s, s.pages[s.site.homePageId]);
    const note = websiteFormNotes(s).find((n) => n.destination?.kind === 'form' && n.destination.nodeId === node.id)!;
    expect(noteState(s, note, websiteFormNotes(s))).toBe('open');
    // Renaming the page changes the words, not the form the note is about.
    const renamed = apply(s, [{ type: 'page.update', pageId: 'pg_lookbook', title: 'Look book' }]);
    expect(noteState(renamed, note, websiteFormNotes(renamed))).toBe('open');
    // Another service with its setting still missing is still a form visitors cannot send.
    const switched = apply(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: 'pg_lookbook' }, nodeId: node.id, prop: 'provider', value: 'web3forms' }
    ]);
    expect(noteState(switched, note, websiteFormNotes(switched))).toBe('open');
    const connected = apply(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: 'pg_lookbook' },
        nodeId: node.id,
        prop: 'endpoint',
        value: 'https://formspree.io/f/abcd1234'
      }
    ]);
    expect(noteState(connected, note, websiteFormNotes(connected))).toBe('fixed');
    const drafted = apply(s, [{ type: 'page.update', pageId: 'pg_lookbook', draft: true }]);
    expect(noteState(drafted, note, websiteFormNotes(drafted))).toBe('gone');
    // Connected and then kept as a draft: off the website, not something visitors can now send.
    const connectedDraft = apply(connected, [{ type: 'page.update', pageId: 'pg_lookbook', draft: true }]);
    expect(noteState(connectedDraft, note, websiteFormNotes(connectedDraft))).toBe('gone');
    const removed = apply(s, [{ type: 'node.remove', owner: { kind: 'page', id: 'pg_lookbook' }, nodeId: node.id }]);
    expect(noteState(removed, note, websiteFormNotes(removed))).toBe('gone');
  });

  it('leads to the Public URL until a usable one is saved', () => {
    const s = fresh();
    s.site.baseUrl = '';
    const note = publicUrlNote(s)!;
    expect(noteState(s, note, [])).toBe('open');
    s.site.baseUrl = 'example.com';
    expect(noteState(s, note, [])).toBe('open');
    s.site.baseUrl = 'https://example.com';
    expect(noteState(s, note, [])).toBe('fixed');
    // Cleared again (or undone): the note leads to the field again.
    s.site.baseUrl = '';
    expect(noteState(s, note, [])).toBe('open');
    s.site.baseUrl = 'https://example.com';
    // A note with nothing to fix has no state.
    expect(noteState(s, { message: 'Private files were left out.' } satisfies ExportNote, [])).toBeNull();
  });
});

describe('a contact form made unique', () => {
  it('keeps reporting that visitors cannot send it', () => {
    const { s, node } = lookbook();
    const before = healthForms(s).filter((d) => d.nodeId === node.id);
    expect(before).toHaveLength(1);
    const made = apply(s, [
      { type: 'component.makeUnique', owner: { kind: 'page', id: 'pg_lookbook' }, nodeId: node.id, name: 'Enquiry form' }
    ]);
    const copy = made.pages.pg_lookbook.nodes[node.id] as InstanceNode;
    expect(made.components[copy.definitionId].componentId).not.toBe('contact.form');
    expect(
      healthForms(made)
        .filter((d) => d.nodeId === node.id)
        .map((d) => d.message)
    ).toEqual(before.map((d) => d.message));
    expect(websiteFormNotes(made).map((n) => n.message)).toEqual(websiteFormNotes(s).map((n) => n.message));
    expect(websiteFormNotes(made)[0].destination).toEqual({
      kind: 'form',
      owner: { kind: 'page', id: 'pg_lookbook' },
      nodeId: node.id,
      setting: 'connection'
    });
  });
});

describe('publish notes that lead to a fix (#2664)', () => {
  const note = (destination: ExportNote['destination'], message = 'Said of the website.'): ExportNote => ({ message, destination });

  it('leads a shared Netlify form name to that form, until each has a name of its own', () => {
    const { s, node, pageId } = lookbook({ provider: 'netlify', formName: 'enquiry' });
    const other = place(s, s.pages.pg_lookbook, { provider: 'netlify', formName: 'enquiry' });
    const [said] = formNameNotes(s);
    expect(said.destination).toEqual({ kind: 'form', owner: { kind: 'page', id: pageId }, nodeId: node.id, setting: 'formName' });
    expect(destinationLabel(said.destination!)).toBe('Go to form');
    expect(noteState(s, said, websiteFormNotes(s))).toBe('open');
    const renamed = apply(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: other.id, prop: 'formName', value: 'callback' }
    ]);
    expect(formNameNotes(renamed)).toEqual([]);
    expect(noteState(renamed, said, websiteFormNotes(renamed))).toBe('fixed');
  });

  it('calls no shared form name fixed while other forms still share it', () => {
    const { s, node, pageId } = lookbook({ provider: 'netlify', formName: 'enquiry' });
    place(s, s.pages.pg_lookbook, { provider: 'netlify', formName: 'enquiry' });
    place(s, s.pages.pg_lookbook, { provider: 'netlify', formName: 'enquiry' });
    const [said] = formNameNotes(s);
    const renamed = apply(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: node.id, prop: 'formName', value: 'callback' }
    ]);
    expect(noteState(renamed, said, websiteFormNotes(renamed))).toBeNull();
  });

  it('keeps a form-name note open when the form is renamed to a name another form has', () => {
    const { s, node, pageId } = lookbook({ provider: 'netlify', formName: 'enquiry' });
    place(s, s.pages.pg_lookbook, { provider: 'netlify', formName: 'enquiry' });
    place(s, s.pages.pg_lookbook, { provider: 'netlify', formName: 'callback' });
    const [said] = formNameNotes(s);
    const renamed = apply(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: node.id, prop: 'formName', value: 'callback' }
    ]);
    expect(noteState(renamed, said, websiteFormNotes(renamed))).toBe('open');
  });

  it('keeps an old address with no redirect open until one is added', () => {
    const said = note({ kind: 'site', field: 'redirects', from: '/old-services/' });
    const s = fresh();
    expect(noteState(s, said, [])).toBe('open');
    expect(destinationLabel(said.destination!)).toBe('Go to Redirects');
    expect(noteState(apply(s, [{ type: 'redirect.add', from: '/old-services/', to: '/contact/' }]), said, [])).toBe('fixed');
  });

  it('keeps a redirect too long for its host open until it is shortened', () => {
    // Each address is kept, and the two together are too long for a line of Cloudflare's rules (redirects-temporary).
    const long = 'x'.repeat(440);
    const from = `/${'a'.repeat(60)}/${'b'.repeat(60)}/`;
    const s = apply(fresh(), [
      { type: 'redirect.add', from: '/next/', to: `/about/#${long}` },
      { type: 'redirect.add', from, to: `/next/?q=${long}` }
    ]);
    expect(overlongHostRules(s)).toEqual([from]);
    const said = note({ kind: 'site', field: 'redirects' }, overlongRuleMessage(from));
    expect(noteState(s, said, [])).toBe('open');
    expect(noteState(apply(s, [{ type: 'redirect.remove', from }]), said, [])).toBe('fixed');
  });

  it('leads the not-found page note to its settings', () => {
    const said = note({ kind: 'site', field: 'notFound' });
    expect(noteState(fresh(), said, [])).toBe('open');
    expect(destinationLabel(said.destination!)).toBe('Go to Not-found page');
  });
});
