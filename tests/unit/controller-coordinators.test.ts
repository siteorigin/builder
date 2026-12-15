/**
 * The Controller (src/main/controller.ts) delegates the Shopify connection, the project's API endpoints and source
 * secrets, and the code workspace to coordinators of their own (#3715), as it does export and publishing (#3714), and
 * snapshots, pinned notes, the project's lifecycle and preview, external changes, editing, assets, the libraries, posts
 * import and sources (#3716), and the lifecycle's own parts: making and opening projects, conflicts, copies, the
 * preview, the website tools and packages (#5714). None of them may import controller.ts, even for a type, or the
 * Controller and its parts would load in a circle; and every method of theirs the Controller still has stays a delegate
 * that forwards each of its parameters, in order, so its signature and the IPC calls through it are what they were.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** `delegated`: each method the Controller keeps for the coordinator, as it was before the move. */
const COORDINATORS: Array<{ file: string; cls: string; field: string; delegated: string[] }> = [
  {
    file: 'src/main/controller/shopify.ts',
    cls: 'ShopifyCoordinator',
    field: 'shopify',
    delegated: [
      'shopifyStatus',
      'shopifyTest',
      'shopifyCancel',
      'shopifySave',
      'shopifyDisconnect',
      'shopifyInstallEndpoints',
      'shopifySetPrivateToken',
      'shopifyAllowDemo',
      'shopifyCatalogue',
      'shopifyCatalogueCount',
      'stopShopifyCatalogue',
      'shopifyRemap',
      'agentShopify'
    ]
  },
  {
    file: 'src/main/controller/endpoints.ts',
    cls: 'EndpointCoordinator',
    field: 'endpoints',
    delegated: [
      'agentEndpoints',
      'sourceSecretNames',
      'setSourceSecret',
      'sourceSecretLinks',
      'linkSourceSecret',
      'staticExportEndpoints',
      'publicEnv',
      'listEndpoints',
      'readEndpoint',
      'saveEndpoint',
      'createEndpoint',
      'deleteEndpoint',
      'sendEndpointRequest',
      'stopEndpointRequest',
      'endpointEnvironment',
      'changeEndpointVariable',
      'reloadEndpointEnvironment'
    ]
  },
  {
    file: 'src/main/controller/code-workspace.ts',
    cls: 'CodeWorkspace',
    field: 'code',
    delegated: [
      'codeFiles',
      'readCodeFile',
      'saveCodeFile',
      'createCodeFile',
      'renameCodeFile',
      'deleteCodeFile',
      'openInEditor',
      'chooseExternalEditor',
      'projectChecks',
      'runProjectCheck',
      'stopProjectCheck',
      'stopProjectChecks',
      'previewLog',
      'codeIntel'
    ]
  },
  {
    file: 'src/main/controller/snapshots.ts',
    cls: 'SnapshotFeed',
    field: 'snapshots',
    delegated: [
      'snapshot',
      'broadcast',
      'forgetEditorCopy',
      'resyncEditor',
      'editorFeed',
      'guestSnapshot',
      'applyGuest',
      'stepGuestHistory'
    ]
  },
  {
    file: 'src/main/controller/notes.ts',
    cls: 'PinnedNotes',
    field: 'notes',
    delegated: ['listNotes', 'addNote', 'resolveNote', 'editNote', 'deleteNote', 'notesForAi', 'noteForAi']
  },
  {
    file: 'src/main/controller/lifecycle.ts',
    cls: 'ProjectLifecycle',
    field: 'lifecycle',
    delegated: [
      'setEditingMode',
      'setPublishPostsLive',
      'setProjectName',
      'mayLeave',
      'takeStartupBrief',
      'dismissStartupBrief',
      'closeProject',
      'close',
      'keptDraftsOf',
      'keepDraft',
      'dropDraft',
      'saveLocalState',
      'forgetConversation',
      'flush',
      'flushLocalState'
    ]
  },
  {
    file: 'src/main/controller/creation.ts',
    cls: 'ProjectCreation',
    field: 'creation',
    delegated: ['create', 'stopCreating', 'cancelCreate', 'checkCreateDestination', 'suggestRedesignFolder', 'discardWordPressStart']
  },
  {
    file: 'src/main/controller/opening.ts',
    cls: 'ProjectOpening',
    field: 'opener',
    delegated: ['open', 'cancelOpen', 'trustAndOpen', 'unlock', 'reopenWithTheme']
  },
  {
    file: 'src/main/controller/unpacking.ts',
    cls: 'ProjectUnpacking',
    field: 'unpacker',
    delegated: ['cancelUnpacking', 'cancelDownload', 'interruptedUnpacks', 'clearUnpack', 'dismissUnpack']
  },
  {
    file: 'src/main/controller/damaged.ts',
    cls: 'DamagedProjects',
    field: 'damaged',
    delegated: ['repairDamaged']
  },
  {
    file: 'src/main/controller/conflicts.ts',
    cls: 'SaveConflicts',
    field: 'conflicts',
    delegated: [
      'unfinishedSave',
      'compareConflict',
      'compareCloudCopy',
      'resolveCloudCopy',
      'readSavedCopy',
      'dismissSavedCopy',
      'restoreSavedCopy',
      'retrySave',
      'settlePartialSave',
      'reloadFromDisk',
      'resolveConflict'
    ]
  },
  {
    file: 'src/main/controller/duplication.ts',
    cls: 'ProjectDuplication',
    field: 'duplication',
    delegated: ['duplicate', 'settleDuplicates']
  },
  {
    file: 'src/main/controller/preview-runtime.ts',
    cls: 'PreviewRuntime',
    field: 'runtime',
    delegated: ['startRuntime', 'retryPreview', 'windowClosed', 'windowOpened', 'settlePreview']
  },
  {
    file: 'src/main/controller/early-previews.ts',
    cls: 'EarlyPreviews',
    field: 'earlyStarts',
    delegated: ['warm', 'dropWarm']
  },
  {
    file: 'src/main/controller/preview-stage.ts',
    cls: 'PreviewStage',
    field: 'previewStage',
    delegated: ['previewRevision', 'previewPublished', 'previewServerUrl', 'previewRouteReady', 'warmPreviewRoute', 'setPreviewShopView']
  },
  {
    file: 'src/main/controller/page-pictures.ts',
    cls: 'PagePictures',
    field: 'pictures',
    delegated: ['keepPages', 'keepPage', 'starterPicture', 'keepPlace', 'keptPicture', 'recentPicture']
  },
  {
    file: 'src/main/controller/page-previews.ts',
    cls: 'PagePreviews',
    field: 'pagePreviews',
    delegated: [
      'prepareComponentPreview',
      'releaseComponentPreview',
      'hasComponentPreview',
      'prepareDraftPage',
      'prepareSavedVersionPage',
      'prepareBranchPagePreview',
      'releaseBranchPagePreview',
      'prepareThemeReleasePages'
    ]
  },
  {
    file: 'src/main/controller/website-tools.ts',
    cls: 'ToolSetup',
    field: 'tools',
    delegated: ['websiteTools', 'releaseWebsiteTools', 'repairDependencies', 'ensureHostTools']
  },
  {
    file: 'src/main/controller/package-changes.ts',
    cls: 'PackageChanges',
    field: 'packages',
    delegated: ['reviewPackageChange', 'applyPackageChange', 'rollbackPackageChange', 'cancelPackageChange']
  },
  {
    file: 'src/main/controller/package-lookups.ts',
    cls: 'PackageLookups',
    field: 'packageLookups',
    delegated: [
      'projectPackages',
      'setPackageRegistryConsent',
      'searchPackages',
      'packageDetails',
      'cancelPackageLookups',
      'checkPackageUpdates',
      'checkPackageAdvisories',
      'setPackageAdvisoryConsent',
      'cancelPackageChecks',
      'packageUsage'
    ]
  },
  {
    file: 'src/main/controller/external-changes.ts',
    cls: 'ExternalChanges',
    field: 'external',
    delegated: []
  },
  {
    file: 'src/main/controller/editing.ts',
    cls: 'EditingCoordinator',
    field: 'editing',
    delegated: [
      'apply',
      'saveWhileAsking',
      'checkThemeSwitch',
      'undo',
      'redo',
      'undoEntry',
      'reviewAiTurn',
      'aiTurnChanges',
      'keepAiTurnChanges',
      'aiTurnCaptures',
      'revertAiTurn',
      'checkVariation',
      'reviewVariation',
      'adoptVariation',
      'stepHistory',
      'storageInfo',
      'reclaimStorage',
      'copy',
      'copiedFrom',
      'draftCopyProject',
      'copyComponent',
      'pasteComponent',
      'saveVersion',
      'reviewVersion',
      'versionDiff',
      'cancelVersionDiffs',
      'restoreVersion',
      'restoreVersionItem',
      'renameVersion',
      'pinVersion',
      'deleteVersion'
    ]
  },
  {
    file: 'src/main/controller/assets.ts',
    cls: 'AssetCoordinator',
    field: 'assets',
    delegated: [
      'fileDiagnostics',
      'photoMetadata',
      'copiesMade',
      'reviewImport',
      'importAssets',
      'fontFile',
      'themeFontFace',
      'fontTypography',
      'webCopyPlan',
      'makeWebCopy',
      'editImage',
      'convertImage',
      'locateEditSource',
      'locateAsset',
      'regenerateAssetCopies'
    ]
  },
  {
    file: 'src/main/controller/library.ts',
    cls: 'LibraryCoordinator',
    field: 'library',
    delegated: [
      'componentThumb',
      'addLibraryFont',
      'agentFontLibrary',
      'agentImages',
      'stageFigmaImages',
      'openThemeId',
      'whileProjectQuiet',
      'themeIdsInUse',
      'themeIdsInstallsKeep',
      'adoptedReleaseFor',
      'themeReleasesInUse',
      'themesReloaded',
      'fontLibraryPreview',
      'fontsourceFamilies',
      'exportComponent',
      'importComponent',
      'savedComponents',
      'saveComponentToLibrary',
      'savedComponentThumb',
      'renameSavedComponent',
      'exportSavedComponent',
      'removeSavedComponent',
      'restoreSavedComponent',
      'insertSavedComponent',
      'savedStyles',
      'saveStyleToLibrary',
      'saveColorSchemeToLibrary',
      'updateSavedColorScheme',
      'renameSavedStyle',
      'removeSavedStyle',
      'agentLibrary'
    ]
  },
  {
    file: 'src/main/controller/posts-import.ts',
    cls: 'PostsImport',
    field: 'posts',
    delegated: [
      'chooseWordPress',
      'chooseWebsiteFolder',
      'reviewContentImport',
      'chooseImportSite',
      'unlockBackup',
      'forgetBackupPassword',
      'dropBackupPasswords',
      'reviewPostImport',
      'refreshPostImport',
      'stopPostRead',
      'cancelPostImport',
      'commitPostImport',
      'reviewPostImportKeep',
      'comparePostImport',
      'comparePageImport'
    ]
  },
  {
    file: 'src/main/controller/sources.ts',
    cls: 'SourceCoordinator',
    field: 'sources',
    delegated: [
      'readRecordFile',
      'exportCollectionCsv',
      'importRecords',
      'cancelRecordImport',
      'syncSource',
      'sanityDraft',
      'testSource',
      'saveSource',
      'agentSources'
    ]
  },
  {
    file: 'src/main/controller/media-hosts.ts',
    cls: 'MediaHostCoordinator',
    field: 'media',
    delegated: [
      'mediaHosts',
      'mediaHostDiscover',
      'mediaHostCancel',
      'mediaHostSave',
      'mediaHostRemove',
      'mediaHostList',
      'mediaHostPreview',
      'mediaHostPreviewEnd',
      'mediaHostCreateFolder',
      'mediaHostUpload',
      'mediaHostReplace',
      'mediaHostRename',
      'mediaHostDelete'
    ]
  }
];
const CONTROLLER = 'src/main/controller.ts';
const ALIASES: Record<string, string> = {
  '@shared': 'src/shared',
  '@engine': 'src/engine',
  '@generator': 'src/generator',
  '@pipeline': 'src/pipeline',
  '@catalogue': 'src/catalogue',
  '@agent': 'src/agent',
  '@runtime': 'src/runtime',
  '@renderer': 'src/renderer/src'
};

const parse = (file: string) =>
  ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

/** The source file a specifier names, or null for a package or an asset. */
function sourceOf(from: string, spec: string): string | null {
  const alias = Object.keys(ALIASES).find((a) => spec === a || spec.startsWith(`${a}/`));
  const base = alias ? resolve(ALIASES[alias] + spec.slice(alias.length)) : spec.startsWith('.') ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  const bare = base.replace(/\.[cm]?js$/, '');
  for (const file of [base, `${bare}.ts`, `${bare}.tsx`, join(base, 'index.ts')]) if (/\.tsx?$/.test(file) && existsSync(file)) return file;
  return null;
}

/** Every module `source` names: imports and re-exports, types included, `import … = require(…)`, `import('…')` types and dynamic imports. */
function specifiers(source: ts.SourceFile): string[] {
  const out: string[] = [];
  (function walk(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
      out.push(node.moduleSpecifier.text);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    )
      out.push(node.moduleReference.expression.text);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal))
      out.push(node.argument.literal.text);
    else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    )
      out.push(node.arguments[0].text);
    ts.forEachChild(node, walk);
  })(source);
  return out;
}

/** The source files each file names, read once: every coordinator's walk crosses most of the app. */
const namesOf = new Map<string, Array<string | null>>();
const namedBy = (file: string) => {
  let out = namesOf.get(file);
  if (!out) namesOf.set(file, (out = specifiers(parse(file)).map((spec) => sourceOf(file, spec))));
  return out;
};

/** Every source file `entry` names, followed all the way, with how each is reached. */
function reached(entry: string): Map<string, string> {
  const via = new Map<string, string>([[resolve(entry), entry]]);
  const queue = [resolve(entry)];
  while (queue.length) {
    const file = queue.pop()!;
    for (const next of namedBy(file)) {
      if (!next || via.has(next)) continue;
      via.set(next, `${via.get(file)} → ${relative(process.cwd(), next).split(sep).join('/')}`);
      queue.push(next);
    }
  }
  return via;
}

/** The members of class `name` in `file`. */
const members = (file: string, name: string) =>
  parse(file).statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name)!.members;

/** What each of the Controller's one-line delegates (`return this.<field>.<name>(…)`) hands on, by method name. */
function delegates(): Map<string, { field: string; target: string; forwards: boolean }> {
  const out = new Map<string, { field: string; target: string; forwards: boolean }>();
  for (const m of members(CONTROLLER, 'Controller')) {
    const ret = ts.isMethodDeclaration(m) && m.body?.statements.length === 1 ? m.body.statements[0] : null;
    const call = ret && ts.isReturnStatement(ret) && ret.expression && ts.isCallExpression(ret.expression) ? ret.expression : null;
    const on = call && ts.isPropertyAccessExpression(call.expression) ? call.expression : null;
    const owner =
      on && ts.isPropertyAccessExpression(on.expression) && on.expression.expression.kind === ts.SyntaxKind.ThisKeyword
        ? on.expression.name.text
        : null;
    if (!call || !on || !owner) continue;
    const method = m as ts.MethodDeclaration;
    out.set(method.name.getText(), {
      field: owner,
      target: on.name.text,
      forwards: call.arguments.map((a) => a.getText()).join(', ') === method.parameters.map((p) => p.name.getText()).join(', ')
    });
  }
  return out;
}

describe('the coordinators the Controller delegates to (#3715)', () => {
  it('never import controller.ts, directly or through another module, even for a type', () => {
    for (const { file } of COORDINATORS) {
      const via = reached(file);
      // The walk follows the app's own modules: one that reached nothing would prove nothing.
      expect(via.size, file).toBeGreaterThan(1);
      expect(via.get(resolve(CONTROLLER)), file).toBeUndefined();
    }
    // Even a type named through import('…') or import … = require(…) counts.
    const named = specifiers(
      ts.createSourceFile(
        'x.ts',
        "import type C = require('../controller'); let c: import('../controller').Controller; void import('../controller.js');",
        ts.ScriptTarget.Latest,
        true
      )
    );
    expect(named.map((spec) => sourceOf(resolve('src/main/controller/x.ts'), spec))).toEqual([
      resolve(CONTROLLER),
      resolve(CONTROLLER),
      resolve(CONTROLLER)
    ]);
  });

  it('are each reached from controller.ts, and made by it', () => {
    const via = reached(CONTROLLER);
    const text = readFileSync(CONTROLLER, 'utf8');
    for (const { file, cls, field } of COORDINATORS) {
      expect(via.has(resolve(file)), file).toBe(true);
      // Made once, and handed to the others as a peer: a type import alone would leave the field undefined.
      expect(text, cls).toMatch(new RegExp(`this\\.${field} = peers\\.${field} = new ${cls}\\(context, peers\\);`));
      // Only once: a second one would leave the Controller's delegates and the other coordinators with different parts.
      expect(text.match(new RegExp(`\\bnew ${cls}\\(`, 'g')), cls).toHaveLength(1);
      expect(text.match(new RegExp(`\\bpeers\\.${field} =`, 'g')), field).toHaveLength(1);
    }
  });

  it('keep every method the Controller delegates to them, which forwards each parameter in order', () => {
    const all = delegates();
    for (const { file, cls, field, delegated } of COORDINATORS) {
      const own = new Set(
        members(file, cls).flatMap((m) =>
          ts.isMethodDeclaration(m) && !m.modifiers?.some((x) => x.kind === ts.SyntaxKind.PrivateKeyword) ? [m.name.getText()] : []
        )
      );
      const mine = [...all].filter(([, d]) => d.field === field);
      // Each of the Controller's methods of this part stands for a method of the same name, kept there as it was.
      expect(mine.map(([name]) => name).sort(), field).toEqual([...delegated].sort());
      expect(
        mine.filter(([name, d]) => d.target !== name || !own.has(name) || !d.forwards).map(([name]) => name),
        field
      ).toEqual([]);
    }
  });

  it('left the Controller none of the code they took with them', () => {
    const text = readFileSync(CONTROLLER, 'utf8');
    for (const word of [
      'shopifyRuns',
      'shopifyDemoFor',
      'shopifyQueue',
      'shopifyListings',
      'shopifyTestRun',
      'endpointRequest',
      'endpointRequestsNamed',
      'environmentRestart',
      'codeChecks',
      'checksEnding',
      'codeEpoch'
    ])
      expect(text, word).not.toMatch(new RegExp(`\\b${word}\\b`));
    // #3716: the state of the parts it moved, and the module helpers that went with them.
    for (const word of [
      'feedTo',
      'settled',
      'notesStore',
      'warmEnds',
      'openAborts',
      'earlyExits',
      'previewRest',
      'closeNow',
      'watchTimer',
      'folderPoll',
      'importQueue',
      'copyRuns',
      'postReviews',
      'syncStatusWrites',
      'stagedRunStatus',
      'writePackageFiles',
      'warmInputs',
      'openFailure'
    ])
      expect(text, word).not.toMatch(new RegExp(`\\b${word}\\b`));
    // Nothing a coordinator has is declared on the Controller again, but for the delegates and accessors that hand on to it.
    const all = delegates();
    const controller = members(CONTROLLER, 'Controller');
    for (const { file, cls, field } of COORDINATORS) {
      const theirs = new Set(members(file, cls).flatMap((m) => (m.name ? [m.name.getText()] : [])));
      const again = controller.filter(
        (m) =>
          m.name &&
          theirs.has(m.name.getText()) &&
          all.get(m.name.getText())?.field !== field &&
          !ts.isGetAccessor(m) &&
          !ts.isSetAccessor(m)
      );
      expect(
        again.map((m) => m.name!.getText()),
        field
      ).toEqual([]);
    }
  });
});
