import { describe, expect, it } from 'vitest';
import { OPERATION_SCHEMAS, validateOperation } from '@shared/ops';
import { FORM_DESTINATIONS } from '@shared/form-contract';
import {
  canCall,
  canEditOperation,
  checkEditBatch,
  checkRpcRequest,
  COLLABORATOR_METHODS,
  COLLABORATOR_OPERATIONS,
  COPY_EDITOR_METHODS,
  HOST_ONLY_PROPS,
  LIVE_BATCH_MAX_COPIES,
  LIVE_BATCH_MAX_OPERATIONS,
  VIEWER_METHODS
} from '@shared/live/capabilities';
import { COPY_EDITOR_OPERATIONS } from '@shared/live/copy-editor';
import { GUEST_ROLES, leastRole, narrower } from '@shared/live/limits';
import { readsProject } from '@shared/live/roles';

const page = { kind: 'page', id: 'pg_home' } as const;
const setText = { type: 'node.setContent', owner: page, nodeId: 'n_title', field: 'text', value: 'Hello' };
const setStyle = { type: 'node.setStyle', owner: page, nodeId: 'n_title', scope: 'base', property: 'color', value: '#123456' };
const updateSource = { type: 'component.updateSource', definitionId: 'cmp_hero', source: '<script>alert(1)</script>' };

/**
 * Every operation a collaborator is refused, so that together with COLLABORATOR_OPERATIONS this lists each operation
 * type exactly once. A new operation fails the partition test below until someone decides which list it belongs in;
 * until then it is refused.
 */
const REFUSED_OPERATIONS = [
  'node.paste',
  // Saved styles are the host's own library, applied from the host's Site styles (#5312).
  'token.applyPreset',
  'token.applyColorScheme',
  // Locking a section against changes is the host's alone (#2404).
  'node.setLocked',
  'site.update',
  'brief.update',
  'handover.update',
  'health.setRule',
  // What a WordPress import found (#5770) is the host's evidence of the move.
  'wordpressMigration.record',
  'wordpressMigration.manage',
  'wordpressMigration.resolve',
  // The project's to-do list is the host's alone (#1927).
  'task.add',
  'task.update',
  'task.setDone',
  'task.move',
  'task.remove',
  'task.clearCompleted',
  // The site's author directory is the host's to keep (#4325): a profile credits a writer and grants no one anything.
  'author.create',
  'author.update',
  'author.remove',
  'source.upsert',
  'source.remove',
  // The site's Shopify connection, and what components chose from it, are tested and saved on the host's computer (#3218).
  'shopify.connect',
  'shopify.disconnect',
  'shopify.remapBinding',
  // Making a storefront template the project's own creates a component, as component.create does (#3219).
  'storefront.customize',
  'redirect.add',
  'redirect.update',
  'redirect.remove',
  // A language's own version of the shared header or footer is site structure, like the site settings' language switcher.
  'shell.localize',
  'shell.unlocalize',
  'component.create',
  'component.upsert',
  'component.createFromNode',
  'component.makeUnique',
  'component.duplicate',
  'component.rename',
  'component.setInsertAs',
  'component.fork',
  'component.convertToCode',
  'component.createCode',
  'component.updateSource',
  'component.remove',
  'component.import',
  'component.setPropSchema',
  'component.removePropSchema',
  'component.orderProperties',
  'component.setPropDefault',
  'component.setState',
  'component.removeState',
  // Turns a container in a component's design into a slot: a change to the definition every placement shows.
  'component.containerToSlot',
  'component.setPart',
  'component.removePart',
  'component.setPartVariable',
  'component.removePartVariable',
  'component.setVariant',
  'component.removeVariant',
  'component.setSlot',
  'component.removeSlot',
  'theme.apply',
  'theme.refresh',
  'collection.create',
  'collection.update',
  'collection.remove',
  'collection.createTerm',
  'collection.renameTerm',
  'collection.removeTerm',
  'entry.reorder',
  'entry.remove',
  'asset.add',
  'asset.update',
  'asset.remove',
  'asset.replace',
  'asset.relink',
  'asset.edit',
  'asset.convert',
  'asset.fillAlt'
];

/** Host-only BuilderApi methods: projects, dialogs, export, settings and credentials, AI, source, versions, conflicts and history. */
const HOST_ONLY_METHODS = [
  'app.getSettings',
  'app.setSettings',
  'app.openExternal',
  'dialogs.chooseFolder',
  'dialogs.chooseImages',
  'dialogs.chooseTableFile',
  'dialogs.chooseFigmaFile',
  'figma.tokenStatus',
  'figma.setToken',
  'figma.fetchFrame',
  'figma.cancelFetch',
  'dialogs.chooseTokenFile',
  'projects.recents',
  'projects.open',
  'projects.close',
  'projects.duplicate',
  'projects.reveal',
  'project.exportSource',
  'project.exportStatic',
  'project.reviewEditions',
  'project.captureReviewEdition',
  'project.stopReviewCapture',
  'project.exportReviewSheet',
  'project.deleteReviewEdition',
  'project.exportComponent',
  'project.importComponent',
  // A library image converted in place (#4635) is the host's to make, as a crop is.
  'project.convertImage',
  // Site settings > Shopify (#3218): the store, its endpoints and private token, and a demo's delivery are the host's.
  'project.shopifyStatus',
  'project.shopifyTest',
  'project.shopifyCancel',
  'project.shopifySave',
  'project.shopifyDisconnect',
  'project.shopifyInstallEndpoints',
  'project.shopifySetPrivateToken',
  'project.shopifyAllowDemo',
  'project.shopifyCatalogue',
  'project.stopShopifyCatalogue',
  'project.shopifyCatalogueCount',
  'project.shopifyRemap',
  // External media hosts (#4643): connections and their keys are the host's own, kept in the host's app data.
  'project.mediaHosts',
  'project.mediaHostDiscover',
  'project.mediaHostCancel',
  'project.mediaHostSave',
  'project.mediaHostRemove',
  'project.mediaHostList',
  'project.mediaHostCreateFolder',
  'project.mediaHostUpload',
  'project.mediaHostReplace',
  'project.mediaHostRename',
  'project.mediaHostDelete',
  'project.mediaHostPreview',
  'project.mediaHostPreviewEnd',
  'project.renameSavedComponent',
  'project.exportSavedComponent',
  'project.importAssets',
  'project.readSource',
  'project.generatedSource',
  'project.validateSource',
  'project.restoreGenerated',
  'project.resolveConflict',
  'project.unlock',
  'project.saveVersion',
  'project.restoreVersion',
  'project.testSource',
  'project.saveSource',
  'project.syncSource',
  'project.sourceSecretNames',
  'project.setSourceSecret',
  // Linking a source's secret to an endpoint variable, whose value is in the host's own .env (#3045).
  'project.sourceSecretLinks',
  'project.linkSourceSecret',
  // Publishing straight to a hosting provider, with the host's own tokens (#2492).
  'project.hostingStatus',
  'project.hostingConnect',
  'project.hostingDisconnect',
  'project.hostingListSites',
  'project.hostingCreateSite',
  'project.hostingBinding',
  'project.hostingSetBinding',
  // The provider link files in the project's folder, checked against the host's own connections (#4561).
  'project.hostingDetectLinks',
  'project.hostingPublish',
  'project.hostingCancel',
  'project.hostingCheckLive',
  // Restarting a web server's Node.js app the last publish went to, and checking it again (#3340).
  'project.hostingRestartApp',
  // A target's earlier deployments, and rolling back to one (#3880).
  'project.hostingDeployments',
  'project.hostingRollback',
  // Discarding a static site's preview at its host (#3882).
  'project.hostingDiscardPreview',
  // Named destinations (#4559): read and changed by the host alone.
  'project.hostingDestinations',
  'project.hostingChangeDestination',
  // Keeping a moved project's targets (#2654).
  'project.publishingFormer',
  'project.publishingAdopt',
  // A full site's variables on its host (#2522): names only, and a value that goes one way.
  'project.hostingEnv',
  'project.hostingSetEnv',
  'project.hostingRemoveEnv',
  // Publishing to a Git repository over HTTPS, with the host's own credential (#2289).
  'project.gitRemoteStatus',
  'project.gitRemoteConnect',
  'project.gitRemoteDisconnect',
  // Publishing scheduled entries from the repository (#5510): the connection's own setting.
  'project.gitRemoteSetScheduled',
  'project.gitRemoteCheck',
  'project.gitRemotePublish',
  'project.gitRemotePull',
  'project.gitRemoteCancel',
  // Who the user publishes as (#2662): the host's own setting, for every project.
  'project.gitPublicationAuthor',
  'project.gitSetPublicationAuthor',
  // The host's own API endpoints and the environment they read (#1481).
  'project.listEndpoints',
  'project.readEndpoint',
  'project.saveEndpoint',
  'project.createEndpoint',
  'project.deleteEndpoint',
  'project.staticExportEndpoints',
  'project.publicEnv',
  'project.sendEndpointRequest',
  'project.stopEndpointRequest',
  'project.endpointEnvironment',
  'project.changeEndpointVariable',
  'project.reloadEndpointEnvironment',
  'project.checkEndpoint',
  // The host's History, stepped through: a guest's Undo and Redo take only its own edits, one at a time (#4648).
  'project.undoEntry',
  'project.stepHistory',
  'project.copy',
  'project.saveLocalState',
  'ai.providers',
  'ai.setKey',
  'ai.testProvider',
  'ai.localModels',
  'ai.localContext',
  'ai.conversations',
  'ai.newConversation',
  'ai.openConversation',
  'ai.renameConversation',
  'ai.deleteConversation',
  'ai.organizeConversations',
  'ai.clearHistory',
  'ai.undoTurn',
  'ai.fixCode',
  'ai.cancelFix',
  // Describing a library image sends its picture to the host's provider (#4262).
  'ai.describeImage',
  'ai.cancelDescribeImage',
  'ai.describerChoice',
  'on',
  'platform',
  'constructor',
  '__proto__',
  'project.snapshot ',
  ''
];

describe('role methods', () => {
  it('keeps the project from a viewer, and lets a copy editor and a collaborator read and edit it (#4324)', () => {
    expect(VIEWER_METHODS).toEqual(['notes.list', 'notes.add']);
    expect(COPY_EDITOR_METHODS).toEqual(['project.snapshot', 'notes.list', 'notes.add', 'project.apply', 'project.undo', 'project.redo']);
    expect(COLLABORATOR_METHODS).toEqual([
      'project.snapshot',
      'notes.list',
      'notes.add',
      'project.apply',
      'project.undo',
      'project.redo',
      'notes.resolve',
      'notes.delete',
      'ai.send',
      'ai.stop',
      'ai.answer',
      'live.elementLock'
    ]);
    // Only a collaborator claims what it selects to edit (#4647).
    expect(canCall('collaborator', 'live.elementLock')).toBe(true);
    expect(canCall('copy-editor', 'live.elementLock')).toBe(false);
    expect(canCall('viewer', 'live.elementLock')).toBe(false);
    for (const role of ['viewer', 'copy-editor', 'collaborator'] as const) {
      expect(canCall(role, 'notes.list')).toBe(true);
      expect(canCall(role, 'notes.add')).toBe(true);
    }
    // Resolving and deleting notes stays with the host and collaborators.
    for (const role of ['viewer', 'copy-editor'] as const) {
      expect(canCall(role, 'notes.resolve')).toBe(false);
      expect(canCall(role, 'notes.delete')).toBe(false);
    }
    expect(canCall('collaborator', 'notes.resolve')).toBe(true);
    expect(canCall('collaborator', 'notes.delete')).toBe(true);
    expect(canCall('viewer', 'project.snapshot')).toBe(false);
    expect(canCall('viewer', 'project.apply')).toBe(false);
    // Undo and Redo of a guest's own edits (#4648) go with editing.
    expect(canCall('viewer', 'project.undo')).toBe(false);
    expect(canCall('viewer', 'project.redo')).toBe(false);
    expect(readsProject('viewer')).toBe(false);
    for (const role of ['copy-editor', 'collaborator'] as const) {
      expect(canCall(role, 'project.snapshot')).toBe(true);
      expect(canCall(role, 'project.apply')).toBe(true);
      expect(canCall(role, 'project.undo')).toBe(true);
      expect(canCall(role, 'project.redo')).toBe(true);
      expect(readsProject(role)).toBe(true);
    }
  });

  it('orders the roles by what each may do, so a guest holds the least of any still in play', () => {
    expect(GUEST_ROLES).toEqual(['viewer', 'copy-editor', 'collaborator']);
    expect(narrower('copy-editor', 'collaborator')).toBe(true);
    expect(narrower('viewer', 'copy-editor')).toBe(true);
    expect(narrower('collaborator', 'copy-editor')).toBe(false);
    expect(narrower('copy-editor', 'copy-editor')).toBe(false);
    expect(leastRole('collaborator')).toBe('collaborator');
    expect(leastRole('collaborator', 'copy-editor', 'collaborator')).toBe('copy-editor');
    expect(leastRole('copy-editor', 'collaborator', 'viewer', 'collaborator')).toBe('viewer');
    expect(leastRole('collaborator', 'collaborator', 'copy-editor')).toBe('copy-editor');
    expect(leastRole('copy-editor', 'viewer')).toBe('viewer');
  });

  it('lets a collaborator ask the host’s AI, which the host still has to allow, and never a viewer or a copy editor (#769)', () => {
    for (const method of ['ai.send', 'ai.stop', 'ai.answer']) {
      expect(canCall('collaborator', method), method).toBe(true);
      expect(canCall('viewer', method), method).toBe(false);
      expect(canCall('copy-editor', method), method).toBe(false);
    }
  });

  it('refuses every host-only method to both roles', () => {
    for (const role of GUEST_ROLES) for (const method of HOST_ONLY_METHODS) expect(canCall(role, method), `${role} ${method}`).toBe(false);
  });

  it('grants nothing to a role it does not know', () => {
    expect(canCall('host' as never, 'project.snapshot')).toBe(false);
    expect(canCall('toString' as never, 'project.snapshot')).toBe(false);
    expect(canEditOperation('host' as never, 'node.setStyle')).toBe(false);
  });
});

describe('role operations', () => {
  it('sorts every operation type into exactly one of allowed and refused', () => {
    const allowed = [...COLLABORATOR_OPERATIONS];
    expect(new Set(allowed).size).toBe(allowed.length);
    expect(new Set(REFUSED_OPERATIONS).size).toBe(REFUSED_OPERATIONS.length);
    expect(allowed.filter((t) => REFUSED_OPERATIONS.includes(t))).toEqual([]);
    expect([...allowed, ...REFUSED_OPERATIONS].sort()).toEqual(Object.keys(OPERATION_SCHEMAS).sort());
  });

  it('allows visual edits to collaborators only, and a copy editor only the text and properties of what is placed', () => {
    for (const type of COLLABORATOR_OPERATIONS) {
      expect(canEditOperation('collaborator', type)).toBe(true);
      expect(canEditOperation('viewer', type)).toBe(false);
      expect(canEditOperation('copy-editor', type), type).toBe((COPY_EDITOR_OPERATIONS as readonly string[]).includes(type));
    }
    expect([...COPY_EDITOR_OPERATIONS].sort()).toEqual([
      'entry.create',
      'entry.update',
      'instance.editTable',
      'instance.setProp',
      'node.setContent',
      'page.update'
    ]);
  });

  it('refuses code, settings, theme, import and asset-library edits to both roles', () => {
    for (const role of GUEST_ROLES)
      for (const type of [...REFUSED_OPERATIONS, 'page.future', 'toString', ''])
        expect(canEditOperation(role, type), `${role} ${type}`).toBe(false);
  });
});

describe('checking a batch', () => {
  it('lets a collaborator add the site theme’s layouts and patterns, and leaves another theme’s to the host', () => {
    expect(checkEditBatch('collaborator', { operations: [{ type: 'page.create', title: 'About', layoutId: 'about' }] })).toMatchObject({
      ok: true
    });
    expect(
      checkEditBatch('collaborator', { operations: [{ type: 'pattern.insert', owner: page, parentId: null, patternId: 'cta' }] })
    ).toMatchObject({ ok: true });
    expect(
      checkEditBatch('collaborator', { operations: [{ type: 'page.create', title: 'About', layoutId: 'about', layoutTheme: 'studio' }] })
    ).toMatchObject({ ok: false });
    expect(
      checkEditBatch('collaborator', {
        operations: [{ type: 'pattern.insert', owner: page, parentId: null, patternId: 'cta', packId: 'studio' }]
      })
    ).toMatchObject({ ok: false });
    expect(checkEditBatch('copy-editor', { operations: [{ type: 'theme.applyVariation', variationId: 'ink' }] })).toMatchObject({
      ok: false
    });
  });

  it('lets a collaborator edit and remove an unused style preset, and leaves unlinking one everywhere to the host (#5388)', () => {
    const remove = (detach?: boolean) =>
      checkEditBatch('collaborator', {
        operations: [{ type: 'stylePreset.remove', presetId: 'sp_cardcard', ...(detach ? { detach } : {}) }]
      });
    expect(remove()).toMatchObject({ ok: true });
    expect(
      checkEditBatch('collaborator', {
        operations: [{ type: 'stylePreset.setStyle', presetId: 'sp_cardcard', property: 'color', value: '#123456' }]
      })
    ).toMatchObject({ ok: true });
    expect(remove(true)).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Only the host can unlink a style preset/) } });
  });

  it('refuses a batch that would change the project’s Project health rules, whatever comes before it (#4553)', () => {
    for (const role of ['collaborator', 'copy-editor'] as const) {
      const result = checkEditBatch(role, { operations: [setText, { type: 'health.setRule', code: 'SECTION_EMPTY', level: 'off' }] });
      expect(result).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 1 } });
    }
  });

  it('accepts a collaborator’s visual edits and returns them as parsed, not as sent', () => {
    const result = checkEditBatch('collaborator', {
      operations: [{ ...setText, note: 'dropped' }, setStyle],
      expectedRevision: 4,
      label: 'Edit text'
    });
    expect(result).toEqual({ ok: true, value: { operations: [setText, setStyle], expectedRevision: 4, label: 'Edit text' } });
  });

  it('keeps edits on pages and the shared header and footer', () => {
    expect(checkEditBatch('collaborator', { operations: [{ ...setText, owner: { kind: 'shell', id: 'header' } }] })).toMatchObject({
      ok: true
    });
    // The same operations on a page are ordinary edits, so the refusals below are for where they land.
    for (const op of [
      { type: 'node.setStateAction', owner: page, nodeId: 'n_button', action: null },
      { type: 'node.setBinding', owner: page, nodeId: 'n_title', field: 'text', binding: { $entry: 'title' } }
    ])
      expect(checkEditBatch('collaborator', { operations: [op] }), op.type).toMatchObject({ ok: true });
    // Component definitions and collection layouts are shared designs, whatever operation would reach them.
    for (const owner of [
      { kind: 'component', id: 'cmp_hero' },
      { kind: 'template', id: 'posts' }
    ]) {
      for (const op of [
        { ...setText, owner },
        { ...setStyle, owner },
        { type: 'node.setStateAction', owner, nodeId: 'n_button', action: null },
        { type: 'node.setBinding', owner, nodeId: 'n_title', field: 'text', binding: { $entry: 'title' } }
      ])
        expect(checkEditBatch('collaborator', { operations: [op] }), `${op.type} in ${owner.kind}`).toMatchObject({
          ok: false,
          error: { code: 'PERMISSION_DENIED', operationIndex: 0 }
        });
      expect(
        checkEditBatch('collaborator', { operations: [{ type: 'node.copy', owner: page, nodeId: 'n_card', toOwner: owner }] })
      ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
      // Every operation of a batch is checked, not just the first.
      expect(checkEditBatch('collaborator', { operations: [setText, setStyle, { ...setText, owner }] })).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED', operationIndex: 2 }
      });
    }
  });

  it('leaves where a contact form sends its messages to the host', () => {
    // Exactly the settings that send a form's messages to someone's account are protected.
    expect([...HOST_ONLY_PROPS].sort()).toEqual([...FORM_DESTINATIONS].sort());
    for (const prop of HOST_ONLY_PROPS) {
      expect(
        checkEditBatch('collaborator', {
          operations: [{ type: 'instance.setProp', owner: page, nodeId: 'n_form', prop, value: 'https://elsewhere.example/f/1' }]
        }),
        prop
      ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
      expect(
        checkEditBatch('collaborator', {
          operations: [
            {
              type: 'node.insert',
              owner: page,
              parentId: null,
              componentId: 'contact.form',
              props: { heading: 'Write to us', [prop]: 'x' }
            }
          ]
        }),
        prop
      ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
    }
    // The form's other properties, and inserting one without its settings, are ordinary edits; so is a property
    // that only shares a name with a form setting on another component.
    expect(
      checkEditBatch('collaborator', {
        operations: [{ type: 'instance.setProp', owner: page, nodeId: 'n_form', prop: 'heading', value: 'Say hello' }]
      })
    ).toMatchObject({ ok: true });
    expect(
      checkEditBatch('collaborator', {
        operations: [{ type: 'instance.setProp', owner: page, nodeId: 'n_card', prop: 'provider', value: 'Acme Plumbing' }]
      })
    ).toMatchObject({ ok: true });
    expect(
      checkEditBatch('collaborator', {
        operations: [{ type: 'node.insert', owner: page, parentId: null, componentId: 'contact.form', props: { heading: 'Write to us' } }]
      })
    ).toMatchObject({ ok: true });
  });

  it('lets a collaborator rename, move and lay out a page, but not publish, hide or redirect it', () => {
    expect(
      checkEditBatch('collaborator', {
        operations: [
          {
            type: 'page.update',
            pageId: 'pg_about',
            title: 'About us',
            route: '/about-us/',
            navLabel: 'About',
            showHeader: false,
            showFooter: true,
            socialImage: 'img_1'
          }
        ]
      })
    ).toMatchObject({ ok: true });
    for (const field of [
      { draft: false },
      { draft: true },
      { noindex: true },
      { searchHidden: true },
      { canonical: 'https://elsewhere.example/' },
      { structuredData: { type: 'WebPage' } }
    ])
      expect(
        checkEditBatch('collaborator', { operations: [{ type: 'page.update', pageId: 'pg_about', title: 'About', ...field }] }),
        Object.keys(field)[0]
      ).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED', message: expect.stringContaining(Object.keys(field)[0]), operationIndex: 0 }
      });
  });

  it('holds a batch to a few copies, which could otherwise each double the page', () => {
    const copy = { type: 'node.duplicate', owner: page, nodeId: 'n_section' };
    expect(checkEditBatch('collaborator', { operations: Array(LIVE_BATCH_MAX_COPIES).fill(copy) })).toMatchObject({ ok: true });
    expect(
      checkEditBatch('collaborator', {
        operations: [...Array(LIVE_BATCH_MAX_COPIES).fill(copy), { type: 'page.duplicate', pageId: 'pg_home' }]
      })
    ).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT', operationIndex: LIVE_BATCH_MAX_COPIES } });
  });

  it('keeps a draft duplicate to the host', () => {
    expect(checkEditBatch('collaborator', { operations: [{ type: 'page.duplicate', pageId: 'pg_about' }] })).toMatchObject({ ok: true });
    expect(checkEditBatch('collaborator', { operations: [{ type: 'page.duplicate', pageId: 'pg_about', draft: true }] })).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('Only the host') }
    });
  });

  it('keeps a page’s version in another language to the host (#4164)', () => {
    expect(
      checkEditBatch('collaborator', {
        operations: [{ type: 'page.duplicate', pageId: 'pg_about', translation: { language: 'es', route: '/es/about/' } }]
      })
    ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('Only the host') } });
    expect(
      checkEditBatch('collaborator', { operations: [{ type: 'page.duplicate', pageId: 'pg_about', translation: { language: 'es' } }] })
    ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
  });

  it('lets a collaborator add a page, but not make it a draft', () => {
    expect(
      checkEditBatch('collaborator', {
        operations: [{ type: 'page.create', title: 'Workshops', route: '/workshops/', layoutId: 'services', addToNavigation: true }]
      })
    ).toMatchObject({ ok: true });
    for (const field of [{ draft: true }, { draft: false }])
      expect(
        checkEditBatch('collaborator', { operations: [{ type: 'page.create', title: 'News', ...field }] }),
        Object.keys(field)[0]
      ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
  });

  it('refuses a page operation carrying the article details pages no longer have (#2320)', () => {
    for (const role of ['collaborator'] as const)
      for (const field of [
        { articleDate: '2026-01-01' },
        { byline: 'By Ana Ruiz' },
        { excerpt: 'Spring dates' },
        { newsHidden: false },
        { article: false }
      ])
        for (const op of [
          { type: 'page.create', title: 'News', ...field },
          { type: 'page.update', pageId: 'pg_about', ...field }
        ])
          // Refused as an operation this version does not have, wherever it sits in the batch.
          expect(
            checkEditBatch(role, { operations: [{ type: 'page.update', pageId: 'pg_about', title: 'About' }, op] }),
            `${role} ${op.type} ${Object.keys(field)[0]}`
          ).toMatchObject({
            ok: false,
            error: { code: 'INVALID_ARGUMENT', operationIndex: 1, message: expect.stringContaining(Object.keys(field)[0]) }
          });
  });

  it('takes a copy editor’s text and property edits, and refuses every structural one before anything runs', () => {
    const setProp = { type: 'instance.setProp', owner: page, nodeId: 'n_hero', prop: 'heading', value: 'Fresh bread' };
    expect(checkEditBatch('copy-editor', { operations: [setText, setProp], expectedRevision: 2, label: 'Reword' })).toEqual({
      ok: true,
      value: { operations: [setText, setProp], expectedRevision: 2, label: 'Reword' }
    });
    // Layout, styles and structure, each an edit a collaborator may make.
    for (const op of [
      setStyle,
      { type: 'node.remove', owner: page, nodeId: 'n_title' },
      { type: 'node.insert', owner: page, parentId: null, primitive: 'paragraph', text: 'New' },
      { type: 'node.move', owner: page, nodeId: 'n_title', parentId: null, index: 0 },
      { type: 'node.duplicate', owner: page, nodeId: 'n_title' },
      { type: 'instance.setVariant', owner: page, nodeId: 'n_hero', axis: 'tone', variant: 'muted' },
      { type: 'page.update', pageId: 'pg_home', title: 'Home' },
      { type: 'page.create', title: 'Workshops' },
      { type: 'token.set', tokenId: 'color.primary', value: '#123456' }
    ]) {
      expect(checkEditBatch('collaborator', { operations: [op] }), op.type).toMatchObject({ ok: true });
      expect(checkEditBatch('copy-editor', { operations: [setText, op] }), op.type).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED', operationIndex: 1 }
      });
    }
    // The shared header and footer's words are a page's copy (#2340).
    expect(checkEditBatch('copy-editor', { operations: [{ ...setText, owner: { kind: 'shell', id: 'header' } }] })).toMatchObject({
      ok: true
    });
    // The operations it may make, reaching past what it may change: a component's design, a list item's field, a binding,
    // where a contact form sends, an element's link.
    for (const op of [
      { ...setText, owner: { kind: 'component', id: 'hero' } },
      { ...setProp, itemId: 'i_1' },
      { ...setProp, field: 'title' },
      { ...setProp, value: { $entry: 'title' } },
      { ...setText, value: [{ type: 'p', children: [{ text: { $prop: 'heading' } }] }] },
      { ...setProp, prop: 'endpoint', value: 'https://evil.example/f' },
      { ...setText, field: 'link', value: { href: 'https://evil.example/' } }
    ])
      expect(checkEditBatch('copy-editor', { operations: [op] }), JSON.stringify(op)).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED', operationIndex: 0 }
      });
  });

  it('refuses any edit from a viewer', () => {
    expect(checkEditBatch('viewer', { operations: [setText] })).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
  });

  it('refuses a whole batch when one operation is not allowed, naming it', () => {
    expect(checkEditBatch('collaborator', { operations: [setText, updateSource] })).toEqual({
      ok: false,
      error: {
        code: 'PERMISSION_DENIED',
        message: expect.stringContaining('component.updateSource'),
        recoverable: false,
        operationIndex: 1
      }
    });
    for (const op of [
      { type: 'component.createCode', name: 'X', source: '<p>x</p>' },
      { type: 'component.convertToCode', owner: page, nodeId: 'n_1' },
      { type: 'component.fork', definitionId: 'cmp_hero' },
      { type: 'site.update', baseUrl: 'https://evil.example' },
      { type: 'theme.apply', themeId: 'other' },
      { type: 'asset.relink', assetId: 'a1', file: 'static/assets/a.png', mime: 'image/png', bytes: 1, hash: 'x' }
    ])
      expect(checkEditBatch('collaborator', { operations: [op] }), op.type).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED', operationIndex: 0 }
      });
  });

  it('refuses an allowed operation that is not valid, before anything runs', () => {
    expect(checkEditBatch('collaborator', { operations: [setText, { ...setStyle, nodeId: undefined }] })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', operationIndex: 1 }
    });
    // Reserved lookup names are refused as the local pipeline refuses them.
    expect(checkEditBatch('collaborator', { operations: [{ ...setText, nodeId: '__proto__' }] })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', operationIndex: 0 }
    });
    expect(checkEditBatch('collaborator', { operations: [{ nodeId: 'n_1' }] })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', operationIndex: 0 }
    });
    expect(checkEditBatch('collaborator', { operations: [null] })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', operationIndex: 0 }
    });
    expect(checkEditBatch('collaborator', { operations: [setText, [setText]] })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', operationIndex: 1 }
    });
    expect(
      checkEditBatch('collaborator', {
        operations: [
          JSON.parse(
            '{"type":"node.setContent","__proto__":{"x":1},"owner":{"kind":"page","id":"pg_home"},"nodeId":"n","field":"text","value":"x"}'
          )
        ]
      })
    ).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT', operationIndex: 0 } });
    // A reserved name inside a list of IDs is refused too, before the engine looks it up.
    for (const reserved of ['__proto__', 'constructor', 'prototype'])
      expect(
        checkEditBatch('collaborator', { operations: [{ type: 'page.reorder', pageIds: ['pg_home', reserved] }] }),
        reserved
      ).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT', operationIndex: 0 } });
    // Content may hold those words, in a property of any name.
    expect(
      validateOperation({
        type: 'node.insert',
        owner: page,
        parentId: null,
        componentId: 'content.text',
        props: { careerPath: ['prototype'], memberIds: ['constructor'] }
      })
    ).toMatchObject({ ok: true });
    expect(validateOperation({ type: 'node.wrap', owner: page, nodeIds: ['n_1', 'constructor'], primitive: 'row' })).toMatchObject({
      ok: false
    });
    expect(validateOperation({ type: 'node.wrap', owner: page, nodeIds: ['n_1', 'n_2'], primitive: 'row' })).toMatchObject({ ok: true });
    expect(validateOperation({ type: 'page.reorder', pageIds: ['pg_home', 'pg_about'] })).toMatchObject({ ok: true });
  });

  it('refuses a batch that is not exactly a guest’s batch', () => {
    for (const bad of [
      null,
      [],
      { operations: [] },
      { operations: Array.from({ length: LIVE_BATCH_MAX_OPERATIONS + 1 }, () => setText) },
      { operations: [setText], expectedRevision: -1 },
      { operations: [setText], label: 'x'.repeat(121) },
      // The host chooses the opening and the history key; a guest naming them is refused.
      { operations: [setText], opening: '/Users/host/site#1' },
      { operations: [setText], coalesceKey: 'k' },
      { operations: [setText], scope: { kind: 'site', targetIds: [] } }
    ])
      expect(checkEditBatch('collaborator', bad)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
  });
});

describe('checking a call', () => {
  it('passes allowed calls through with their checked arguments', () => {
    expect(checkRpcRequest('copy-editor', 'project.snapshot', [])).toEqual({ ok: true, value: { method: 'project.snapshot', args: [] } });
    expect(checkRpcRequest('viewer', 'notes.list', [])).toEqual({ ok: true, value: { method: 'notes.list', args: [] } });
    expect(checkRpcRequest('collaborator', 'project.apply', [{ operations: [setText] }])).toMatchObject({
      ok: true,
      value: { method: 'project.apply', args: [{ operations: [{ type: 'node.setContent' }] }] }
    });
  });

  it('refuses methods the role does not have, and extra or missing arguments', () => {
    expect(checkRpcRequest('viewer', 'project.apply', [{ operations: [setText] }])).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED' }
    });
    for (const role of GUEST_ROLES)
      for (const method of HOST_ONLY_METHODS)
        expect(checkRpcRequest(role, method, [])).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    // A viewer is never sent the project (#4324), however it asks.
    for (const args of [[], ['extra']])
      expect(checkRpcRequest('viewer', 'project.snapshot', args)).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(checkRpcRequest('collaborator', 'project.snapshot', ['extra'])).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' }
    });
    // A guest's Undo or Redo (#4648) names the step it was offered, and nothing else.
    for (const method of ['project.undo', 'project.redo'] as const) {
      expect(checkRpcRequest('copy-editor', method, [{ entryId: 'h-1' }])).toEqual({
        ok: true,
        value: { method, args: [{ entryId: 'h-1' }] }
      });
      expect(checkRpcRequest('viewer', method, [{ entryId: 'h-1' }])).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
      for (const args of [
        [],
        [{}],
        [{ entryId: '' }],
        [{ entryId: 'h-1', revision: 3 }],
        [{ entryId: 'h-1' }, 'extra'],
        [{ entryId: 'h'.repeat(5000) }]
      ])
        expect(checkRpcRequest('collaborator', method, args), JSON.stringify(args).slice(0, 60)).toMatchObject({
          ok: false,
          error: { code: 'INVALID_ARGUMENT' }
        });
    }
    // The local API's options object (label, coalesceKey, opening) never comes from a guest.
    expect(checkRpcRequest('collaborator', 'project.apply', [{ operations: [setText] }, { opening: 'x' }])).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' }
    });
    expect(checkRpcRequest('collaborator', 'project.apply', [])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(checkRpcRequest('collaborator', 'project.apply', [{ operations: [updateSource] }])).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED', operationIndex: 0 }
    });
  });
});

describe('checking an AI call (#769)', () => {
  const page = { scope: 'page', pageId: 'p1', selection: null, viewport: 1200 };
  const heading = { owner: { kind: 'page', id: 'p1' }, instancePath: [], nodeId: 'n1' };
  const header = { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: 'logo' };

  it('takes a request about the page shown, or the element selected there or in the header, trimmed', () => {
    expect(checkRpcRequest('collaborator', 'ai.send', ['  Make the heading bigger  ', page])).toEqual({
      ok: true,
      value: { method: 'ai.send', args: ['Make the heading bigger', page] }
    });
    expect(
      checkRpcRequest('collaborator', 'ai.send', [
        'Bolder',
        { ...page, scope: 'selection', selection: heading, selectionLabel: 'Home → Heading' }
      ])
    ).toMatchObject({
      ok: true,
      value: { args: ['Bolder', { scope: 'selection', selection: heading, selectionLabel: 'Home → Heading' }] }
    });
    expect(checkRpcRequest('collaborator', 'ai.send', ['Bolder', { ...page, scope: 'selection', selection: header }])).toEqual({
      ok: true,
      value: { method: 'ai.send', args: ['Bolder', { ...page, scope: 'selection', selection: header }] }
    });
    // A question about the page or the element, and an edit of the whole site from the page shown (#1806).
    expect(checkRpcRequest('collaborator', 'ai.send', ['Why?', { ...page, mode: 'ask' }])).toEqual({
      ok: true,
      value: { method: 'ai.send', args: ['Why?', { ...page, mode: 'ask' }] }
    });
    expect(checkRpcRequest('collaborator', 'ai.send', ['Warmer buttons', { ...page, scope: 'site' }])).toEqual({
      ok: true,
      value: { method: 'ai.send', args: ['Warmer buttons', { ...page, scope: 'site' }] }
    });
    expect(checkRpcRequest('collaborator', 'ai.send', ['Hi', { ...page, mode: 'edit' }])).toEqual({
      ok: true,
      value: { method: 'ai.send', args: ['Hi', page] }
    });
    expect(checkRpcRequest('collaborator', 'ai.stop', ['run-1'])).toEqual({ ok: true, value: { method: 'ai.stop', args: ['run-1'] } });
    // What becomes of its changes goes with it (#6943): nothing but the two it knows.
    for (const how of ['keep', 'undo'])
      expect(checkRpcRequest('collaborator', 'ai.stop', ['run-1', how])).toEqual({
        ok: true,
        value: { method: 'ai.stop', args: ['run-1', how] }
      });
    for (const args of [
      ['run-1', 'later'],
      ['run-1', true],
      ['run-1', 'keep', 'x']
    ])
      expect(checkRpcRequest('collaborator', 'ai.stop', args)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(checkRpcRequest('collaborator', 'ai.answer', ['run-1', 'q1', ' Yes '])).toEqual({
      ok: true,
      value: { method: 'ai.answer', args: ['run-1', 'q1', 'Yes'] }
    });
  });

  it('refuses a viewer, and anything a request can carry on the host that a guest never chooses', () => {
    for (const [method, args] of [
      ['ai.send', ['Hi', page]],
      ['ai.stop', ['run-1']],
      ['ai.answer', ['run-1', 'q1', 'Yes']]
    ] as const)
      expect(checkRpcRequest('viewer', method, [...args]), method).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    const refused = (args: unknown[]) =>
      expect(checkRpcRequest('collaborator', 'ai.send', args), JSON.stringify(args)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT' }
      });
    refused(['   ', page]);
    refused(['x'.repeat(8001), page]);
    refused(['Hi']);
    refused(['Hi', page, 'conversation-1']);
    // A model, a mode of its own, a component edited everywhere, a post, a layout or attached images: the host's.
    for (const extra of [
      { recipient: { provider: 'openai', model: 'x' } },
      { mode: 'chat' },
      { component: { id: 'c', name: 'C' } },
      { post: { collectionId: 'c', entryId: 'e', title: 't' } },
      { template: { collectionId: 'c', name: 'C' } },
      { assetIds: ['a1'] },
      { task: 'component' }
    ])
      refused(['Hi', { ...page, ...extra }]);
    // A question is about the page or the element, never the whole site, and a whole-site edit names no selection.
    refused(['Hi', { ...page, mode: 'ask', scope: 'site' }]);
    refused(['Hi', { ...page, scope: 'site', selection: heading }]);
    // A selection request names its selection, on the page it is about or in the shared header and footer.
    refused(['Hi', { ...page, scope: 'selection' }]);
    refused(['Hi', { ...page, selection: heading }]);
    refused(['Hi', { ...page, scope: 'selection', selection: { ...heading, owner: { kind: 'page', id: 'p2' } } }]);
    refused(['Hi', { ...page, scope: 'selection', selection: { ...heading, owner: { kind: 'component', id: 'card' } } }]);
    refused(['Hi', { ...page, viewport: 50 }]);
    refused(['Hi', { ...page, viewport: 8193 }]);
    expect(checkRpcRequest('collaborator', 'ai.stop', [])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(checkRpcRequest('collaborator', 'ai.answer', ['run-1', 'q1', ''])).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' }
    });
    // An answer is words, trimmed, or one offered image by its ID alone (#2029): the host checks it was offered.
    expect(checkRpcRequest('collaborator', 'ai.answer', ['run-1', 'q1', '  Yes  '])).toEqual({
      ok: true,
      value: { method: 'ai.answer', args: ['run-1', 'q1', 'Yes'] }
    });
    expect(checkRpcRequest('collaborator', 'ai.answer', ['run-1', 'q1', { assetId: 'a1' }])).toEqual({
      ok: true,
      value: { method: 'ai.answer', args: ['run-1', 'q1', { assetId: 'a1' }] }
    });
    for (const bad of [{ assetId: '' }, { assetId: 'x'.repeat(129) }, { assetId: 'a1', name: 'Hero' }, { assetId: 1 }, {}, null, 3])
      expect(checkRpcRequest('collaborator', 'ai.answer', ['run-1', 'q1', bad]), JSON.stringify(bad)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT' }
      });
    expect(checkRpcRequest('viewer', 'ai.answer', ['run-1', 'q1', { assetId: 'a1' }])).toMatchObject({ ok: false });
  });
});

describe('claiming what a collaborator selected (#4647)', () => {
  const ref = { owner: { kind: 'page', id: 'pg_home' }, instancePath: [], nodeId: 'n_title' };
  it('takes one claim or take-over, exactly as the contract has it', () => {
    const select = { kind: 'select', claimId: 'c_abcdefgh', ref };
    expect(checkRpcRequest('collaborator', 'live.elementLock', [select])).toEqual({
      ok: true,
      value: { method: 'live.elementLock', args: [select] }
    });
    const take = { kind: 'take', claimId: 'c_abcdefgh', version: 2 };
    expect(checkRpcRequest('collaborator', 'live.elementLock', [take])).toEqual({
      ok: true,
      value: { method: 'live.elementLock', args: [take] }
    });
    for (const args of [[], [select, select], [{ ...select, ref: { ...ref, extra: 1 } }], [{ kind: 'take', claimId: 'c_abcdefgh' }]])
      expect(checkRpcRequest('collaborator', 'live.elementLock', args), JSON.stringify(args)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT' }
      });
    expect(checkRpcRequest('copy-editor', 'live.elementLock', [select])).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
  });
});
