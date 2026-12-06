import { app, BrowserWindow, dialog, nativeTheme, shell, type OpenDialogOptions, type WebContents } from 'electron';
import { hostRuleMessages } from '@generator/host-redirects';
import { markdownMirrorRoute } from '@shared/llms';
import { forgetOwnIntegrations, rememberOwnIntegrations } from '@shared/integrations';
import { PREVIEW_PROJECT_STYLES, PREVIEW_SITE_STYLES } from '@shared/component-preview';
import { firstStepsStart } from '@shared/first-steps';
import { sampleFixtures } from '@engine/sample-content';
import { SiteFolderChanged, applySiteFolderUpdate, enclosingSiteFolder, exportFolderName, folderIdentity, hashSiteFiles, keptSiteFilesNote, namesList, planSiteFolderUpdate, prepareSiteFolderUpdate, recordSiteFolder, recordedFolder, recordedSiteFolder } from './site-folder-update';
import { constants as fsConstants, existsSync, mkdtempSync, promises as fs, readdirSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { AiTurnCaptures, AiTurnReview, CollectionCsvResult, RecordFileResult, ComponentExportResult, ConflictChoice, ComponentImportResult, SavedComponent, SavedInsertPlace, SavedInsertResult, SavedRenameResult, SaveToLibraryResult, PostImportExisting, PostImportKind, PostImportResult, PostImportReviewResult, CreateProjectOptions, DuplicateProjectOptions, DuplicateProjectResult, ExportBrowserCheck, ExportCheckedPage, ExportFormat, ExportNote, ExportNotesChoice, ExportNotesConsent, ExportResult, ExportStage, StaticExportOptions, FileText, FontFileData, ImportChoices, ImportReview, ImportReviewRow, LocalWorkspaceState, ProjectSnapshot, SavedAltReview, ProgressEvent, RecentExport, UnexportedChanges, RecheckExportResult, RestoreVersionResult, RuntimeState, StorageInfo, VersionReview, WebCopyPlan, WebsiteTools, ProjectPackages } from '@shared/api';
import { validateOperation, type ApplyResult, type EditBatch, type EditOperation } from '@shared/ops';
import { formRoutingReview } from '@engine/form-routing';
import { handoverPublicationOf } from '@shared/handover-note';
import type { AltReview, AssetRecord, ElementRef, FontCategory, FontSource, HandoverPublication, ProjectState, PublishedDoc, SourceDoc } from '@shared/types';
import type { WebServerHostReport } from '@shared/web-server-app';
import type { AppSettings, ComponentCopy, ThemeOrigin, DamagedProject, NearbyProject, SavedCopy, ShopifyCatalogueCount, ShopifyCatalogueResult, SourceReply, SourceSettingsDraft, SourceSyncStatus, TrustRequest, Downloading, Unpacking } from '@shared/api';
import { EXPORT_CANCELLED } from '@shared/api';
import { componentCopy, type ComponentCapture } from './app-clipboard';
import { maskSecrets } from '../runtime/build-diagnostics';
import { ProjectFeed, type ProjectChange } from '@shared/project-feed';
import { createStarterState, startersFor, starterProblem, starterTakesSamples } from '@catalogue/starters';
import { findTheme, installedThemeNote, installedThemeRequirement } from '@catalogue/index';
import { isFileAddress, routeUrl, slugify } from '@shared/routes';
import { isExternalRedirect } from '@shared/redirects';
import { applyOperations, sourceHash } from '@engine/apply';
import { formNameNotes, searchSocketNote, websiteForm, websiteFormNotes, type Diagnostic } from '@engine/validate';
import { formPrint, formTestPage, formTestPages, hostFormNotes, websiteForms, withHostFormNotes } from '@engine/website-forms';
import { builtStore, exportedCounts, siteOwnRoutes } from '../renderer/src/lib/export-summary';
import { heldSummary } from '../renderer/src/lib/held';
import { notePlaceLabel } from '../renderer/src/lib/noteHandoff';
import { holdingState, HOLDING_PAGE_CLASS, isHoldingWebsite } from '@generator/holding';
import { basePath, generateManagedComponent, generatePage, defFile, liveRedirects, isDraftPage, nodeRedirectAnswer, notFoundLanguageSections, publishedState, siteEntries } from '@generator/index';
import { changedParts, endpointParts, laterWebsiteEdits, unexportedChanges, websitePrint, withEndpoints, type WebsitePrint } from './later-edits';
import { PUBLISH_HISTORY_FILE, publishSlot, publishStatus, publishVersionName, readPublishRecords, writePublishRecords, type PublishBy, type PublishRecord, type PublishRecords, type PublishSlot, type PublishTargets } from './publish-status';
import { EXPORT_HISTORY_FILE, keptExports, readExportHistory, writeExportHistory, type ExportHistory, type WebsiteBaseline } from './export-history';
import { archivePages, deliveredArchives } from '@shared/archives';
import { NOT_FOUND_FILE } from '@shared/not-found';
import { placeholderImageCount } from '@generator/checks';
import { otherHostsFiles, VERCEL_CONFIG_FILE } from '@generator/host-redirects';
import { NODE_SERVER_MIN_VERSION, publishDeployTarget, runsOnNode } from '@shared/deploy-target';
import { WEB_SERVER_APP_SETUP_NEEDED, WEB_SERVER_STARTUP_FILE, webServerAppAddress, webServerAppAwaitsSetup, webServerAppNotAnswering, webServerAppNotAnsweringMessage, webServerAppRoot, webServerAppSetupKey, webServerNodeUnavailableMessage, webServerSameNodeAccount, type WebServerNodeApp } from '@shared/web-server-app';
import { ownServerHook } from './project/server-hook';
import type { BuildFailureContext } from './build-failure';
import { zipDirectory } from './zip';
import { markHandover } from './project/handover-marker';
import { notAProject, NOT_A_PROJECT } from './near-project';
import { expectedFolder, filesToWrite, NOT_A_PROJECT_ZIP, readProjectZip, unpackProject, WEBSITE_ZIP, ZipError } from './unzip';
import { StaticPreviews } from './static-preview';
import { listReviewEditions, openReviewEdition, readReviewEdition, removeReviewEdition, ReviewEditionChanged, writeReviewEdition } from './review-edition';
import { reviewSheet, reviewSheetName, writeReviewSheet } from './review-sheet';
import type { ReviewShot } from './review-shot';
import type { PageCheck, PageCheckCookie } from './page-check';
import { pickReviewPages, REVIEWS_DIR, reviewDraftsAsked, reviewPages, reviewRoundWords, reviewRoutes, reviewState, reviewWidths, type ReviewCaptureStep, type ReviewDeleteResult, type ReviewDrafts, type ReviewEditionManifest, type ReviewEditionResult, type ReviewPage, type ReviewSheetResult, type ReviewShown } from '@shared/review-edition';
import { answersUnavailable, CLOUDFLARE_PASSWORD_COST, holdingMode, holdingNoindex, holdingServerOf, HOST_PASSWORD_EXPORT_NOTE, isPasswordHost, passwordDeliveryStop, passwordLeftToHost, passwordProtected, passwordPublishStop, sitePassword, SITE_VISIBILITY_LABELS, type PasswordHost } from '@shared/site-visibility';
import { answerMaintenanceOnNode, answerMaintenanceOnWorker, builtAppDir, MaintenanceBuildError, unansweredMaintenance } from './maintenance';
import { firstScriptFile, PASSWORD_CONFIG_FILE, PasswordBuildError, protectNodeServer, SESSION_COOKIE, SESSION_SECONDS, sessionValue, unlockedAddress } from './password-gate';
import { PAGES_GATE_FILE, PAGES_SERVER_FILES, protectPagesSite, protectWorkerSite, rewriteRule } from './password-gate-worker';
import { answeredAddressFile, assetSizeWarnings, sizesWriters, isPlainFile, fileAtAddress, spelledExactly, builtPhotosMessage, deliverVercelConfig, hostRulesStop, pageLanguageWarning, publicUrlNote, cleanBuiltSite, cleanWebsiteMedia, cleanWebsitePhotos, copyProjectSource, writeHandoverPublication, draftLinksStop, draftOnlyAssetFiles, draftSourceNotes, editSourceFiles, heldDraftAssetsNote, heldEditSourcesNote, missingEditSourceWarnings, publishedChanged, withheldRoutes, withheldStaticFiles, editedGeneratedFile, explainBuildFailure, finishExportedSource, nameExportedProject, leaveOutDrafts, leaveOutOwnPages, leaveOutRetiredAssets, listFiles, locatedMedia, locatedPhotos, locationKeptNote, locationRemovedNote, mediaLocationKeptNote, mediaLocationRemovedNote, missingAssetsStop, missingSourceWarnings, missingUnusedWarnings, missingWebsiteAssets, notFoundAddressWarning, notFoundHostNote, notFoundPageProblem, omittedAssetsWarning, ownNotFoundFileNote, ownNotFoundFileStop, ownServerHookNote, readNotFoundPage, rootOnlyFiles, settleServerHook, sourcePathKept, settlePageModules, shipFeedSizes, stripCodeMarkers, carriesCodeMarker, projectInventory, inventoryChanged, readExportFile, type ExportHashes, projectReadme, publishFolder, pruneWebsiteAssets, replaceEmptyFolder, readLibraryImage, sectionLinkWarnings, uncleanableMessage, uniqueChild, unlinkedButtonWarnings, unlinkedMenuLinkWarnings, emptySectionWarnings, blankPageWarnings, formNameWarnings, netlifyFormMarkup, runtimeFontWarnings, brokenPagesStop, checkedPage, errorPageDetail, inBatches, nodeServerEnvNames, nodeServerHostNote, nodeUncleanedMessage, writeNodeServerFiles, variantCredits, writeExportedNotes, writeExportedSources, exportedSourcesProblem, listNames } from './export';
import { LOCAL_DIR, NO_LOCK, ProjectLockedError, ProjectSession, ThemeUnavailableError, type AiTurnCommitted, type ExportedVersion } from './project/session';
import { written } from './project/save-error';
import { couldNotRead, DOC_DIR, MANIFEST_FILE, NOT_JSON, ProjectFormatError, readState, stateToDocs, type DamagedFile } from './project/documents';
import { startFreshSite } from '@engine/fresh-site';
import { AUDIO_EXTENSIONS, DOCUMENT_EXTENSIONS, FONT_EXTENSIONS, IMAGE_EXTENSIONS, IMPORT_IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, fontName, importAsset, importAssetBatch, importImageBytes, importPackageImage, makePendingCopies, MEDIA_PARALLEL, isAssetOfKind, inspectLibraryImage, isOpaquePicture, libraryWebCopyPlan, locateAssetFile, measuredWebCopyPlan, originalNameOf, pictureMime, releaseMediaWorkers, restoreAssetFiles, restoreEditSource, reviewAudioFile, reviewImportFile, storeImageEdit, storeLibraryWebCopy } from './project/assets';
import { editSourceOf, sameEdit, settleEdit, type ImageEdit } from '@shared/image-edit';
import { postReader, stopPostReads } from './posts-import/process';
import { sourceSpoolRoot, sourceStores, sourceSyncRunner, stopSourceSyncs } from './sources/process';
import { linkedValue } from './sources/secrets';
import { gitClient, remoteGitClient } from './git/process';
import { approveEndpoint, GitError, MIN_REMOTE_TOKEN, type GitRepository, type Oid } from './git/protocol';
import { opaqueOk, readRemoteState, receiptOk, RemoteStateError, writeRemoteState, type DeploymentStatus, type PushPublicationResult, type RemoteBinding, type RemoteFailure, type RemoteResult, type RemoteState } from './remote/binding';
import { authorEmailProblem, authorNameProblem, checkedAuthor, DEFAULT_PUBLISH_BRANCH, EMPTY_REPOSITORY_BRANCH, publishBranchProblem, publishBranchRef, type GitPublicationAuthor, type GitPublicationAuthorResult, type GitRemote, type GitRemoteCheckResult, type GitRemoteFailure, type GitRemotePublishResult, type GitRemoteResult, type GitSetPublicationAuthorResult } from '@shared/git-publish';
import { gitConfigAuthor } from './git-config-author';
import { createRemoteCredentialStore, REMOTE_CREDENTIALS_FILE, RemoteCredentialError, type CredentialOwner, type RemoteCredentialStore } from './remote/credentials';
import { createHostingCredentialStore, HostingCredentialError, HOSTING_CREDENTIALS_FILE, type HostingAuth, type HostingConnectionInfo, type HostingCredentialStore } from './hosting/credentials';
import { dnsManagerOf } from './hosting/dns-manager';
import { recordName, shownDomain } from './hosting/shown-domain';
import { DEPLOY_BINDING_ID_RE, DEPLOY_STATE_FILE, deployBindingsFit, publicHttpsUrl, publishesWith, readDeployBinding, readDeployBindings, readDeployBindingsToReplace, readFormerDeployBindings, writeDeployBindings, type DeployOwner } from './hosting/binding';
import type { HandoverHost } from './handover';
import { LOOPBACK_TIMEOUT_MS, LoopbackError, startLoopback, type Loopback } from './hosting/loopback';
import { grantOf, HostingDnsConflict, HostingError, HostingPermissionRequired, HostingSignInRefused, signedInAdapter, UnconfirmedAddressError, type EnvTarget, type HostingDnsTokens, type HostingProviderAdapter, type HostingProviders, type HostingServerBuilder, type StagedServerBuild } from './hosting/provider';
import { createNetlifyAdapter } from './hosting/netlify';
import { createVercelAdapter } from './hosting/vercel';
import { createCloudflareAdapter } from './hosting/cloudflare';
import { deployBuilt, hostingStageOf, siteAddress } from './hosting/publish';
import { checkTarget, TARGET_CHECK_MS } from './hosting/target-check';
import { locateServerBuild, ServerBuildError, SERVER_HOST_NAMES, unservedBuiltFile, type LocatedServerBuild } from './hosting/server-build';
import { smokeAsks, smokeCheck, smokeMessage, type SmokeOptions } from './hosting/smoke';
import { connectWebServer } from './hosting/web-server-connect';
import { publicUrl, siteMount } from '@shared/public-url';
import { credentialSecrets, listWebServerFolders, MissingFolderError, NodeAppsUnavailableError, reasonOf, testWebServer, WebServerError, type WebServerConnector, type WebServerTarget } from './hosting/web-server';
import { changeWebServerEnv, listWebServerEnv, type WebServerEnvAt } from './hosting/web-server-env';
import { WEB_SERVER_BACKUPS_DIR } from './hosting/web-server-backup';
import { createWebServerCredentialStore, WEB_SERVER_CREDENTIALS_FILE, webServerCredentialOk, type WebServerCredential, type WebServerCredentialOwner, type WebServerCredentialStore } from './hosting/web-server-credentials';
import { openWebServerLog, type WebServerLog, type WebServerLogWrite } from './hosting/web-server-log';
import { createWebServerHost, WEB_SERVER_CAPABILITIES, WEB_SERVER_OUTCOME_UNKNOWN, webServerTarget, type WebServerHostAdapter } from './hosting/web-server-host';
import { nodeAppWanted } from './hosting/web-server-node-app';
import type { AppRelease } from './hosting/web-server-release';
import {
  ownDeployIds,
  receiptDeployIds,
  HOSTING_KIND_MODES,
  HOSTING_PROVIDER_KINDS,
  HOSTING_PUBLISH_MODES,
  hostingCan,
  hostingKindNoun,
  isHostingPublishMode,
  isHostingTargetKind,
  type HostingCapabilities,
  type HostingEnvResult,
  type HostingEnvSetup,
  type HostingEnvVariable,
  type HostingPublishMode,
  type HostingSetEnvResult,
  type HostingRemoveEnvResult,
  type HostingTargetKind,
  CLOUDFLARE_TOKEN_TEMPLATE_URL,
  NETLIFY_AUTHORIZED_APPS_URL,
  NETLIFY_SIGNIN_NOTICE,
  NETLIFY_TOKEN_URL,
  HOSTING_CANCELLED,
  HOSTING_CHANGED_SINCE_CHECKS,
  HOSTING_CONNECTION_ID_RE,
  HOSTING_PROVIDER_LABELS,
  HOSTING_PROVIDERS,
  dnsRecordsInWords,
  hostingDomainName,
  isCloudHostingProvider,
  hostingTokenOk,
  isHostingProvider,
  type HostingAccount,
  type HostingBinding,
  type HostingBindings,
  type HostingBindingResult,
  type HostingProductionUrlResult,
  type HostingVisitorAccessResult,
  type HostingVisitorAccess,
  type HostingWwwRedirect,
  type HostingPermissionNeed,
  type HostingSignInFeature,
  HOSTING_SIGNIN_FEATURE_DOING,
  isHostingSignInFeature,
  namesInWords,
  type AdoptPublishingRequest,
  type AdoptPublishingResult,
  type FormerPublishingResult,
  HOSTING_RECEIPT_FORMS,
  type HostingCancelResult,
  type HostingCheckLiveResult,
  type HostingLiveDeployment,
  type HostingLiveFailure,
  type HostingConnection,
  type HostingConnectResult,
  type DnsManager,
  type HostingDnsMade,
  type HostingDomain,
  type HostingDnsRecordInWay,
  type HostingDomainDnsResult,
  type HostingDomainResult,
  type HostingDomainsResult,
  type HostingRemoveDomainResult,
  type HostingReplacedDns,
  type HostingFailure,
  type HostingProviderId,
  type HostingPublishRequest,
  type HostingPublishResult,
  type HostingReceipt,
  type HostingRestartAppRequest,
  type HostingSmoke,
  type HostingSite,
  type HostingSignInResult,
  type HostingSiteResult,
  type HostingSitesResult,
  type HostingStage,
  type HostingStatusResult,
  appRestartPending,
  ENV_VALUE_WARNING_TEXT,
  WEB_SERVER_DEFAULT_PORTS,
  WEB_SERVER_BROWSE_MAX,
  WEB_SERVER_FINGERPRINT_RE,
  WEB_SERVER_PROTOCOLS,
  webServerAccountId,
  webServerFolder,
  webServerHost,
  webServerPublicUrl,
  webServerSiteName,
  webServerUsernameOk,
  type WebServerBackup,
  type WebServerBindingRequest,
  type WebServerBindingResult,
  type WebServerBrowseRequest,
  type WebServerBrowseResult,
  type WebServerFolder,
  type WebServerIdentityShown
} from '@shared/hosting';
import { httpsGitTransport, type RemotePushTransport } from './remote/transport';
import { GENERATED_MANIFEST, listSnapshotFiles, SNAPSHOT_ROOT_FILES } from './project/snapshot-inventory';
import { trustSummary } from './project/trust-summary';
import { commitPublication, credentialProblem, projectPublication, projectPublishedOnly, publishedTree, treeOid, type PreparedPublication, type Projection, type PublicationStatus } from './publication';
import { redactSecrets } from './sources/redact';
import { sampleSource, sourceDraftState, syncSource, type SourceSampleResult, type SourceSyncResult } from './sources/sync';
import { keptSyncResult, readSourceSyncStatus, SOURCE_SYNC_FILE, withSyncResult, writeSourceSyncStatus } from './sources/sync-status';
import { createAgentSources } from './sources/agent';
import { holdsSecretValue, isSecretName, MIN_SECRET_LENGTH, sourceFingerprint } from '@shared/sources';
import type { SourceToolHost } from '@agent/source-tools';
import type { EndpointToolHost } from '@agent/endpoint-tools';
import { createAgentEndpoints, staticExportEndpoints } from './project/agent-endpoints';
import type { AgentFontLibrary, AgentImages, AgentLibrary, AuthorSave } from '@agent/orchestrator';
import { downloadRemoteImage, remoteImageAddressProblem } from './remote-image';
import { checkPlan, knownPosts, planOperations, planPostImport, postImportTargetProblem, readerPages, selectPlan, widgetPictures, type PostImportPlan } from './posts-import/plan';
import { collectionSheet, recordImportTargetProblem } from '@engine/record-import';
import { MAX_RECORD_FILE_BYTES, RecordFileError, readRecordTable } from '@shared/record-table';
import { readTextFile } from './text-file';
import { csvText } from '@shared/csv';
import { offeredDownloads, postImportPreview } from './posts-import/preview';
import { applyDownloads, createDownloadStore, downloadPictures, dropDownloads, type DownloadStore } from './posts-import/download';
import type { ImageFetcher } from './sources/run';
import { dropPlan, loadPlan, storePlan, sweepPlans, type StoredPlan } from './posts-import/review-store';
import { folderReader, openPictures, type PictureReader } from './posts-import/pictures';
import { isImageBlock } from '@shared/richtext';
import { MAX_PICTURE_BYTES, pictureFile, type ParsedSource, type PictureOrigin, type SourceMedia } from './posts-import/source';
import { heicDecoder, type PhotoDecoder } from './project/photo-convert';
import { findMissingAssetFiles, missingFileDiagnostics, missingParts } from './project/asset-files';
import { heldDraftAssetFiles, heldDraftAssetsStop, holdDraftAssets } from './project/draft-assets';
import { atomicWrite, readIfExists, safeJoin, safeJoinLooking, sha, stageWrites, syncStaged, toJson } from './project/fsutil';
import { PUBLISHED_FILE, publishedDocProblem, withPublished } from '@shared/published';
import { POSTS_COLLECTION_ID, collectionRouteOwner, deliveredEntries, entryRoute, findEntry, isDraftEntry } from '@shared/collections';
import { fontCoverage, fontInfo } from './project/media';
import { FONT_FAMILY_RE, isValidFontAsset, projectFontStack } from '@shared/fonts';
import { acquireFamily, fontsourceListing, FontLibraryError, previewFamily } from './font-library';
import { FONTSOURCE_ID_RE, libraryFamily, type FontsourceListing, type LibraryFontRef } from '@catalogue/font-library';
import { LibraryImageReader } from './project/library-image';
import { watchTree, type FolderWatch } from './folder-watch';
import { importSamples, type SampleCache } from './project/starter-samples';
import { cloudFiles, downloadCloudOnly, removeConflictCopies } from './runtime/cloud-files';
import { DevServer, buildProject, dependenciesReady, nativeCheckStuck, npmCliPath, prepareDependencies, previewOutputReady, projectEnv, resolvePackageFiles, serveBuiltServer, stageDependencies, starterTools, unmarkTools, type BuildOutcome, type PackageFiles, type RuntimeStatus, type StagedDependencies } from './runtime/manager';
import { declaredVersion, listPackages, packageFailure, packageRequest, placeOf } from './runtime/packages';
import { declaredTestScript, runProjectTests } from './runtime/project-tests';
import { codeFilePath, createCodeFile, deleteCodeFile, listCodeFiles, projectFile, readCodeFile, renameCodeFile, saveCodeFile, type CodeChangeOptions } from './project/code-files';
import { shapesGeneration } from './project/page-module';
import { checkEditorApp, desktopHandOff, openInEditor } from './external-editor';
import { compileFile, type Compile } from './compile-file';
import type { CompiledBatch } from './compile-client';
import { MAX_CODE_FILES, PROJECT_TEST_TIMEOUT_MS, type CodeFileChange, type CodeFileList, type CodeFileRefusal, type CodeFileRead, type CodeFileSave, type EditorOpenResult, type EditorTarget, type PreviewLogLine, type ProjectCheckProblem, type ProjectCheckRun } from '@shared/code-workspace';
import { NETWORK_CODES, ToolsDownloadError } from './runtime/availability';
import { type BuildTools, createPreviewStage, KeptTools, removePreviewStage, sweepPreviewStages, syncPreviewStage } from './runtime/stage';
import { nativeStore } from './runtime/native-store';
import { clearComponentPreviews, componentPreviewsLeft, previewSpec, removeComponentPreview, writeComponentPreview } from './runtime/component-preview';
import { earlyTakeable, warmForOpen, WARM_LIMIT_MS, WARM_WATCH_MS } from './runtime/warm-preview';
import { ComponentThumbs, writeThumb, writeThumbReads, type CaptureFrame, type CaptureResult } from './runtime/component-thumbs';
import { inlinePackFonts, TurnCaptures, writeTurnCapture } from './runtime/ai-turn-captures';
import type { ComponentThumb } from '@shared/component-thumbs';
import { generateComponentPreview } from '@generator/preview';
import { canonicalDir, LOCAL_ENV } from '../runtime/policy';
import { unservableLocation, unservableProject } from './project-location';
import { waitForEndpointRoute, waitForPreviewPage } from '../runtime/preview-ready';
import { addRecent, isTrusted, keyValues, wasTrusted, loadSettings, publicationAuthor, rememberGetStartedHidden, rememberProjectParent, setExternalEditor, setPublicationAuthor, usableProjectParent, renameRecent, trust, untrust } from './settings';
import { MAX_COPY_NAME, exportBaseName, packageNameFor, projectDisplayName, projectFolder, projectFolderName } from '@shared/project-name';
import { RELAY_URL_ENV, resolveRelayUrl } from '@shared/live/relay-url';
import { LIVE_BATCH_LABEL_MAX, type LiveEditBatch } from '@shared/live/capabilities';
import { MAX_MESSAGE_LENGTH } from '@shared/live/limits';
import { normalizeDisplayName, RPC_ERROR_CODES, type RpcError } from '@shared/live/messages';
import { liveSnapshot, scrubHostPaths, type LiveApplyResult, type LiveProjectSnapshot, type LiveSnapshotSource } from '@shared/live/snapshot';
import { guestEditProblem } from '@engine/guest-edits';
import { copyEditableProps, copyEditorBatchProblem } from '@engine/copy-editor';
import { shippedHashes } from '@engine/shipped-copy';
import { formDestinationProblems } from '@engine/collection-sources';
import { displayName, instancesOf } from '@engine/tree';
import { LiveHostManager, type LiveGuestEdit, type LiveNotesAnswer } from './live/host';
import { makeNote, NoteMoves, notePlace, NotesStore, type NotesChange } from './project/notes';
import { fitNotePlace, NOTE_DRAFT_SCHEMA, NOTE_ID_RE, type GuestNotes, type LiveNote, type LiveNoteResult, type LiveNotes, type NoteAuthorRole, type NoteDraft } from '@shared/live/notes';
import { LiveGuestManager } from './live/guest';
import { loopbackPreview } from './live/preview-proxy';
import { createEndpoint, deleteEndpoint, endpointDigests, listEndpoints, readEndpoint, saveEndpoint, type EndpointDelete, type EndpointWrite } from './project/endpoints';
import { envValueWarning } from './project/env-value-warning';
import { changeEndpointVariable, LocalEnvReferenceError, localEnvOverride, publicEnvAlias, readDeclaredEnvNames, readEndpointEnvironment, readLocalEnvValue, readLocalEnvValues, readPublicEnvValues, type EnvChange } from './project/endpoint-env';
import { CATALOGUE_COUNT_MS, countShopifyCatalogue, listShopifyCatalogue } from './shopify-catalogue';
import { sameValue } from '@shared/same';
import { sendEndpointRequest, type EndpointRequest, type EndpointResponse } from './runtime/endpoint-request';
import { endpointAnswers, endpointFileFor, endpointProbe, newEndpointParams, type EndpointFile } from '@shared/endpoints';
import { ENV_DECLARATIONS_FILE, ENV_NAMES_FILE, envLinkProblem, envNameProblem, envValueProblem, isPublicEnvName, type EndpointEnvironment, type EndpointVariableChange, type PublicEnvResult } from '@shared/endpoint-env';
import { defaultAssetName } from '@shared/asset-name';
import { newId } from '@shared/ids';
import { MAX_PACKAGE_BYTES, decodeComponentPackage, packageFileName, type ComponentPackage } from '@shared/component-package';
import { packFileInfo, readPackFile, readRegularFile } from './packs/files';
import { sampleAssetId } from '@engine/theme-content';
import { carryOver } from '@engine/redesign';
import { codeBrought, collectionsRead, importedCode, missingFontNote, packagedDefinitions, planComponentPackage, reusedComponent, reusedDefinitions, updatableComponent, type ImportPlacement } from '@engine/component-package';
import { lineageOf, themeCopyHere, themeCopyRefusal } from '@shared/component-lineage';
import { definitionRole } from '@engine/insert-role';
import { definitionHash } from '@shared/definition-hash';
import { findSaved, hasSavedThumb, keepSavedThumb, listSaved, readSavedThumb, removeSaved, renameSaved, SaveCanceled, SaveStale, saveToLibrary, savedPackagePath } from './saved-components';
import { buildComponentPackage, importRefusedUnsaved, packComponent, preparePackageImport, readComponentPackage, type PreparedImport } from './project/component-package';
import { BRIEF_FILE } from '@shared/brief';
import { TASKS_FILE } from '@shared/tasks';
import { failureCheck, isShopifyOp, SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV, shopifyDeliveryStop, type ShopifyChange, type ShopifyCheck, type ShopifyEndpointsChange, type ShopifySaved, type ShopifyStatus, type ShopifyTestOutcome } from '@shared/shopify-setup';
import { isShopifyConnection, type ShopifyConnection } from '@shared/shopify/connection';
import { createStorefrontClient } from '@shared/shopify/client';
import { isShopifyGid } from '@shared/shopify/gid';
import { StorefrontError } from '@shared/shopify/transport';
import { draftShopifyConnection, testShopifyConnection } from './shopify-connect';
import { installShopifyEndpoints, removeShopifyEndpoints, setShopifyEndpointsStore, setShopifyPrivateToken, shopifyEndpointsState } from './project/shopify-endpoints';
import { createAgentShopify } from './project/agent-shopify';
import type { ShopifyToolHost } from '@agent/shopify-tools';
import { isShopifyBinding } from '@engine/shopify-bindings';
import { perf, perfNow, serializedSize, timed } from './perf';
import { svelteCompiler } from './lazy-packages';
import { trace, traced } from './trace';
import { pagePerformance, unmeasuredPage, cacheFinding, PERFORMANCE_BUDGETS, PERFORMANCE_VIEWPORT, type PerformanceReport, type PerformanceStatus } from '@shared/performance';
import { exportCachePolicies, immutableFiles, staticHostOf } from './cache-policy';
import { KeptPages } from './kept-pages';
import type { KeptPageStore } from './kept-page-store';
import type { KeptShot } from './kept-page-shot';
import { takeInputs } from './kept-page-inputs';
import { readKeptFrame, readKeptPlace, type KeptFrame, type KeptPageInfo } from '@shared/kept-page';

/** A refusal from the project's code files (code-files.ts), as the code workspace is told it. */
type CodeFileRefused = { ok: false; reason: CodeFileRefusal; message: string; target?: true };

/** Said with every editable project export: a statement, never a note to review, since nothing needs doing about it. */
const PRIVATE_FILES_LEFT_OUT = 'Private files such as .env, keys and credentials were left out.';
/** What a published-only editable export (#2140) says it left out. */
const PUBLISHED_ONLY_LEFT_OUT = 'It holds only the published content: drafts, unused library files and the originals of cropped or rotated images were left out, and photos no longer say where they were taken.';

/** How an editable project is exported: with `publishedOnly`, only what the website publishes (#2140). */
export interface SourceExportOptions {
  publishedOnly?: boolean;
}

/** Why an editable export asked for with options that make no sense was refused. */
export const BAD_SOURCE_EXPORT_OPTIONS = 'The export options could not be read, so nothing was exported. Close the Publish dialog and try again.';

/** The editable export's options as the renderer sent them, or null when they are malformed (no option means the complete project). */
export function sourceExportOptions(value: unknown): SourceExportOptions | null {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return null;
  const { publishedOnly, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length || (publishedOnly !== undefined && typeof publishedOnly !== 'boolean')) return null;
  return publishedOnly ? { publishedOnly: true } : {};
}

const INSTANCE_ID = randomUUID();

const READ_ONLY = 'This project is read-only.';

/** The automatic versions a delivered export is listed as (#1156). */
const EXPORTED_SITE = 'Exported website';
const EXPORTED_SOURCE = 'Exported source project';

/** How long a website export spends opening its built pages in a browser (openBuiltPages), at most, and how many at once. */
const PAGE_CHECKS_MS = 30_000;
const PAGE_CHECKS_AT_ONCE = 3;
/** How long checking a delivered website's pages again waits for its preview to say whether its folder is still there. */
const PREVIEW_PROBE_MS = 5_000;
/**
 * The share of the page checks' time in which pages are also measured (#1488), given on top of it: pages checked after
 * it are checked unmeasured, and the checks keep all their own time, so measuring never takes the time a check of a
 * later page needs to find that it fails.
 */
const MEASURE_SHARE = 0.4;

interface SnapshotOptions {
  /** The brief and to-do list an editable export was asked to carry (#2194): checked against the folder. */
  privateNotes?: ExportNotesChoice;
  forBuild?: boolean;
  /**
   * The copy builds the website visitors get (an export or a publish, not a review): in Coming soon or Maintenance its
   * generated files are the holding website's (generator/holding.ts), and the project's own routes are left out.
   */
  website?: boolean;
  /** Files at the project's top the fingerprints cover too (projectInventory). */
  roots?: readonly string[];
  /** The name of the version the export is listed as once delivered; its capture's release goes in `held`. */
  milestone?: string;
  held?: Array<() => void>;
  /** A publish to a host or a Git repository (#2649): the snapshot carries what it keeps of the hand-written files. */
  publishing?: boolean;
  /** The AI request a review edition is captured for (#1984): the snapshot does not wait for that request to finish (exportBlocked). */
  aiRun?: string;
  /**
   * The draft pages and draft entries a review build shows (#1848, #2327), each with the address it was asked for at:
   * those still there and a review can show as the snapshot is taken (reviewState).
   */
  reviewDrafts?: ReviewDraftRoutes;
}
/** `provider`'s latest connection: the one a call that names none uses. */
const latestConnection = (provider: HostingProviderId, connections: readonly HostingConnectionInfo[]): HostingConnectionInfo | undefined => connections.filter((c) => c.provider === provider).at(-1);

/**
 * How long a sign-in's access token must still be good for when a publish starts its upload: the upload itself, the
 * host's polling until the deployment is live, and the cleanup after it. One that would expire sooner is renewed first.
 */
export const HOSTING_UPLOAD_WINDOW_MS = 30 * 60_000;

/** The drafts a review build is asked to show: each draft page's and draft entry's address, by its ID. */
interface ReviewDraftRoutes {
  pages: ReadonlyMap<string, string>;
  entries: ReadonlyMap<string, string>;
}
const draftCount = (d: ReviewDraftRoutes | undefined): number => (d ? d.pages.size + d.entries.size : 0);

/** The address of the page of entry `id`, when the project has the entry and it has one. */
function entryAddress(state: ProjectState, id: string): string | undefined {
  const found = findEntry(state, id);
  return found && entryRoute(found.collection, found.entry);
}
/**
 * A snapshot for the editable project carries `drafts`: the text the drafts add to its generated files (leaveOutDrafts).
 * One for a review build that shows drafts carries `review`: the site it was built as, and the drafts it shows (#1848).
 */
/** What a publish keeps of the website it sends (#2649), taken as the project is copied. */
type PublishCapture = Pick<PublishRecord, 'print' | 'authored'> & { milestone?: ExportedVersion };
/** The name a publish's version is captured under, until it is listed by where it went. */
const PUBLISHED_VERSION = 'Published website';
type SourceSnapshot = { ok: true; revision: number; epoch: number; state: ProjectState; milestone?: ExportedVersion; authored?: string | null; unsaved?: string; drafts?: Map<string, string>; review?: { state: ProjectState; shown: ReviewShown } } | { ok: false; message: string };

/** Fingerprinted by projectInventory before and after an export's copy: any change there stops the export already. */
const FINGERPRINTED = new Set(['src', 'static', 'siteorigin']);

/**
 * Whether the files of the project `dir` that a milestone in Git holds from disk by their hashes (`files`) and the
 * export fingerprints don't cover (its setup files) were copied into `dest` as the milestone holds them, before anything
 * rewrote the copy: each with those very bytes, none removed from the project meanwhile (one the copy leaves out by
 * rule is still in the project), and no file at the project's top that a snapshot takes added since, but for the
 * milestone's documents (`docs`), which it holds as the app has them, checked to be the folder's before it was saved.
 */
/**
 * Rewrites, in the copy at `dir`, each canonical document `next` holds differently from `prev` (the state the copy was
 * taken from), and removes each one `next` no longer has: a fresh site's (#2133). Its generated files go too, so none
 * of them says the first site's details (an analytics ID, a verification tag) while the copy sits unopened: each is
 * still claimed by the copy's generated manifest, so its first opening writes it again from the new documents. Only
 * files still exactly as generated go, and never the setup files the copy's trust is judged by.
 */
async function writeChangedDocs(dir: string, prev: ProjectState, next: ProjectState): Promise<void> {
  const was = stateToDocs(prev);
  const now = stateToDocs(next);
  for (const [path, text] of now) {
    if (path === MANIFEST_FILE || was.get(path) === text) continue;
    const abs = safeJoin(dir, path);
    await fs.mkdir(dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
  }
  for (const path of was.keys()) if (!now.has(path)) await fs.rm(safeJoin(dir, path), { force: true });
  // The addresses an export delivered are the first site's, whatever the project held of them when it was copied.
  if (!next.published) await fs.rm(safeJoin(dir, PUBLISHED_FILE), { force: true });
  const manifest = await readIfExists(join(dir, GENERATED_MANIFEST));
  let parsed: { files?: unknown; pending?: unknown } | null = null;
  try {
    parsed = manifest ? JSON.parse(manifest) : null;
  } catch {
    parsed = null;
  }
  // A file is the app's as it was last written, or as a publication that stopped part way was about to write it.
  const claims = new Map<string, Set<string>>();
  for (const list of [parsed?.files, parsed?.pending])
    if (list && typeof list === 'object') for (const [path, hash] of Object.entries(list)) if (typeof hash === 'string') claims.set(path, (claims.get(path) ?? new Set()).add(hash));
  for (const [path, hashes] of claims) {
    if ((CONFIG_FILES as readonly string[]).includes(path)) continue;
    let abs: string;
    try {
      abs = safeJoin(dir, path);
    } catch {
      continue;
    }
    const bytes = await fs.readFile(abs).catch(() => null);
    if (bytes && hashes.has(sha(bytes))) await fs.rm(abs, { force: true });
  }
}

async function copiedAsCaptured(dir: string, dest: string, files: Map<string, string>, docs: Set<string>): Promise<boolean> {
  const covered = (rel: string) => FINGERPRINTED.has(rel.split('/')[0]) || rel === VERCEL_CONFIG_FILE;
  const read = (abs: string) => fs.readFile(abs).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'EISDIR' ? null : Promise.reject(e)));
  for (const [rel, hash] of files) {
    if (covered(rel)) continue;
    const bytes = await read(join(dest, rel));
    if (bytes ? sha(bytes) !== hash : !existsSync(join(dir, rel))) return false;
  }
  // Chosen from the copy as a snapshot chooses (never into a nested repository, nor through a link): its setup files
  // and tests (#1484), which the fingerprint doesn't cover.
  const copied = (await listSnapshotFiles(dest)).filter(({ path: rel }) => !covered(rel) && !files.has(rel) && !docs.has(rel));
  if (!copied.length) return true;
  // One the project's own walk leaves out is none a snapshot takes (in a repository whose marker, a link, the copy
  // dropped), unless it is gone from the project since.
  const held = await listSnapshotFiles(dir).then(
    (l) => new Set(l.map((f) => f.path)),
    () => null
  );
  return !!held && copied.every(({ path: rel }) => !held.has(rel) && existsSync(join(dir, rel)));
}

/** Remove an export's staging folder as far as can be done now; what cannot be removed yet is swept later. */
const removeStaging = (dir: string) => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
const STALE_INSERT = 'The page changed while the component was being inserted. Insert it again.';
const STALE_PASTE = 'The page changed while the component was being pasted. Paste it again.';
/**
 * Why a review capture or a website export was called off when the author stopped it (Controller.stopReviewCapture,
 * Controller.stopExport), not its project closing.
 */
const STOPPED = 'stopped';
const BUILD_CALLED_OFF = 'The build was called off.';
const EXPORT_CLOSED = 'The project was closed before the export finished.';
const REVIEW_STOPPED = 'The capture was stopped. No edition was kept; the editions captured before are unchanged.';
/** How long a close waits for the code workspace's stopped checks to end before it goes on without them. */
const CHECKS_END_MS = 10_000;
/** The longest a host is given to say where a target is served (#2640). */
const ADDRESS_MS = 20_000;
/** Who a host says a target is open to (#2815), as the editor is sent it: anything else is not known. */
const visitorAccessOf = (v: unknown): HostingVisitorAccess => (v === 'public' || v === 'team' ? v : 'unknown');
/** Whether two bindings name the same target at the same host, published the same way. */
const sameHostingTarget = (a: HostingBinding, b: HostingBinding) => a.connectionId === b.connectionId && a.provider === b.provider && a.accountId === b.accountId && a.kind === b.kind && a.siteId === b.siteId && a.mode === b.mode;
/** Said when the drafts chosen for a review edition (#1848) are no longer drafts it can show where they were chosen. */
const REVIEW_DRAFTS_CHANGED = 'The pages to capture changed. Check them, then capture again.';

/**
 * Why the drafts asked for a review edition (#1848, #2327) cannot be captured, or null: each must be a page or an entry
 * of the project at one of the addresses asked for, and a draft the review can show (`shown`, reviewState), or
 * published there since.
 */
function reviewDraftsStale(state: ProjectState, shown: ReviewShown, drafts: ReviewDrafts, routes: readonly string[]): string | null {
  for (const id of drafts.pages) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    if (!page || !routes.includes(page.route)) return REVIEW_DRAFTS_CHANGED;
    if (!shown.pages.has(id) && isDraftPage(state, page)) return REVIEW_DRAFTS_CHANGED;
  }
  for (const id of drafts.entries) {
    const found = findEntry(state, id);
    const route = entryAddress(state, id);
    if (!found || !route || !routes.includes(route)) return REVIEW_DRAFTS_CHANGED;
    if (!shown.entries.has(id) && isDraftEntry(found.entry)) return REVIEW_DRAFTS_CHANGED;
  }
  return null;
}

const TRUST_CHANGED = "This project's build settings changed outside SiteOrigin Builder. Close and reopen the project to review and trust them.";
/** A change to the project's packages asked for in an opening that has since closed (#1480). */
const PACKAGES_CLOSED = 'The project was closed before its packages could be changed.';

/** Why a package can't be removed: code components still import it, by name. */
const packageInUse = (name: string, users: string[]): string =>
  `“${name}” is still imported by ${users.length === 1 ? `the code component “${users[0]}”` : `${users.length} code components (${users.slice(0, 3).map((u) => `“${u}”`).join(', ')}${users.length > 3 ? ', …' : ''})`}. Remove the import from ${users.length === 1 ? 'it' : 'them'} first.`;

/** A file's text, or null when there is none; one that is there but can't be read throws. */
const readStrict = (path: string): Promise<string | null> => fs.readFile(path, 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));

/** A project's own npm settings, or null when it has none; settings that are there but can't be read throw. */
const readNpmrc = (dir: string): Promise<string | null> => readStrict(join(dir, '.npmrc'));

/**
 * Put a project's new package files in place together (#1480): both written out in full and flushed first, then the
 * lock and the manifest renamed over the old ones. `ready` is asked right before the first rename, and may refuse
 * (nothing is replaced); package.json must still be as it was right before the second, or the old lock goes back, so
 * the pair never disagree and an edit made meanwhile outside the app is never written over. Says whether they landed.
 */
async function writePackageFiles(dir: string, files: PackageFiles, before: ConfigFiles, ready: () => Promise<boolean>): Promise<boolean> {
  const lockPath = join(dir, 'package-lock.json');
  const pkgPath = join(dir, 'package.json');
  const [lock, pkg] = await stageWrites([
    { path: lockPath, data: files['package-lock.json'] },
    { path: pkgPath, data: files['package.json'] }
  ]);
  try {
    if (!(await lock.replace(ready))) return false;
    let landed = false;
    let failure: unknown = null;
    try {
      landed = await pkg.replace(async () => (await readIfExists(pkgPath)) === before['package.json']);
    } catch (e) {
      failure = e;
    }
    if (landed) {
      // Both are in place, whatever flushing their folder says: the change has landed.
      await syncStaged([lock, pkg]).catch(() => undefined);
      return true;
    }
    try {
      // Only the lock this wrote goes back, checked right before it does: one written meanwhile by someone else is theirs.
      const ours = async () => (await readStrict(lockPath)) === files['package-lock.json'];
      if (before['package-lock.json'] !== null) await atomicWrite(lockPath, before['package-lock.json'], { beforeReplace: ours });
      else if (await ours()) await fs.rm(lockPath, { force: true });
    } catch (e) {
      throw new Error(`package-lock.json no longer matches package.json, and the old one couldn’t be put back (${(e as Error).message}). Reinstall the website tools once package.json is as you want it.`);
    }
    if (failure) throw failure;
    return false;
  } finally {
    await Promise.all([lock.discard(), pkg.discard()]);
  }
}
const PREVIEW_UNAVAILABLE = 'This project has no preview here.';

/**
 * How often the open project's folder is looked for. A folder moved with a parent of it, or renamed as a whole, may tell
 * no watch, and the preview must not go on serving (and writing at) an address with no project there (#1454).
 */
export const FOLDER_POLL_MS = 1000;

/** A project this app cannot generate (its theme is not here) has no preview: its kind of read-only cannot be unlocked. */
function previewUnavailable(s: ProjectSession): boolean {
  return !!s.readOnly && !s.readOnly.canUnlock;
}

/** An export called off part way through: the project was taken over or closed, or the author stopped it. */
class ExportStopped extends Error {}

/** What a posts review read (#2132): its source, the collection it goes into, and the post types it offers. */
interface PostReviewRead {
  kind: PostImportKind;
  file: string;
  collectionId: string | null;
  postTypes: string[];
}

/**
 * The posts import under review (see Controller.postImport). `downloads`: the pictures downloaded for it so far (#2131),
 * kept by the review read again from it; `offer`: the addresses it offers to download, for each way of importing the
 * posts already here; `downloading`: a download under way, which letting go of the review stops.
 */
interface PendingPostImport {
  id: string;
  session: ProjectSession;
  opening: string;
  revision: number;
  stored: StoredPlan | null;
  problems: Record<PostImportExisting, string | null>;
  /** Where its pictures are (#3692): opened again only by its import, which closes it once they are read. */
  pictures: PictureOrigin;
  read: PostReviewRead;
  refreshing?: boolean;
  downloads: DownloadStore | null;
  offer: Record<PostImportExisting, string[]>;
  downloading?: { abort: AbortController; done: Promise<void> };
}

/**
 * Where a website built to be published straight to a host goes once it has passed every check (#2492): `out` is the
 * built website in the staging copy, removed once the handoff settles; `live` is the published state it was built from.
 * A full site (#2522) comes with its server build in its parts, inside `within`, the staged project.
 */
/** Why a website whose pages were opened must not go out (#1534). */
type BrokenPagesStop = ReturnType<typeof brokenPagesStop>;
type DeployHandoff = (built: {
  out: string;
  server?: { build: StagedServerBuild; within: string };
  live: ProjectState;
  state: ProjectState;
  revision: number;
  notes: ExportNote[];
  warn: (...messages: string[]) => void;
  sent: PublishCapture;
  browserCheck?: ExportBrowserCheck;
  /**
   * A static website's pages, opened in a browser (#1534) only once it is known to be sent (deployBuilt's checkPages):
   * why it must not go out, or the pages that could not be opened. Absent when they were opened as it was built.
   */
  checkPages?: () => Promise<{ stop: BrokenPagesStop } | { browserCheck?: ExportBrowserCheck }>;
  netlifyForms?: true;
}) => Promise<ExportResult>;

/** A website published straight to a host (#2492, #2522): the way it is published, and where the built website goes. */
interface DeployRun {
  mode: HostingPublishMode;
  provider: HostingProviderId;
  /** What builds a full site for the host (Controller.hostingServerBuilder), as it was when the publish began. */
  server: HostingServerBuilder | null;
  handoff: DeployHandoff;
  /** The Public URL the author's editor asked with, when it said (HostingPublishRequest.publicUrl). */
  publicUrl?: string;
  /** The revision a publish's checks ran on (HostingPublishRequest.checked): a snapshot of another is not built. */
  checked?: number;
  /** The author confirmed the host's own password protection is on (HostingPublishRequest.hostProtected, #2620). */
  hostProtected?: boolean;
}

/** What a publish says when the website it staged has another Public URL than the one it was asked with (#2641). */
/** What a static website's export says of the public variables it was built without (#3041). */
export function publicEnvMissingNote(names: readonly string[], again: 'export' | 'publish'): string {
  const one = names.length === 1;
  const list = one ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${list} ${one ? 'has' : 'have'} no value in .env on this computer, so the website was built without ${one ? 'it' : 'them'}: the site’s code reads nothing there. Set ${one ? 'it' : 'them'} in API endpoints, then ${again} again.`;
}
const PUBLIC_URL_CHANGED = 'The Public URL changed before the website was built, so nothing was published. Check it, then publish again.';

/** Why a website set to run as a server is not published as a static site (#2492, #2522). */
const HOSTING_WANTS_FULL = 'This website is set to run as a server in Site settings › Deployment, so it is published with its server code. Publish it with a server, or change it to a static website in Site settings.';
/** Why a static website is not published as a full site (#2522). */
const HOSTING_WANTS_STATIC = 'This website is set to be a static website in Site settings › Deployment, so it is published as a static site. Publish it as a static site, or set it to run as a server in Site settings to publish its server code.';
/** A server hook of the author's own in a staged copy of the project (#2798): under a name the generated hook never has. */
const stagedServerHook = (dir: string): string | undefined => ownServerHook(dir, true);
/** Why a static site with a server hook of the author's own is not published (#2798): the hook runs only on a server. */
const hostingHookNeedsServer = (hook: string): string => `Your site has its own server hook, ${hook}, which runs only on a site with a server, so nothing was published. Check where it publishes now, then publish again.`;
/** What a website set one way and published the other is told. */
const hostingModeMismatch = (asked: HostingPublishMode): string => (asked === 'full' ? HOSTING_WANTS_STATIC : HOSTING_WANTS_FULL);

/**
 * A website export the author can call off (#1891) until the moment its files are put in place: the signal that calls
 * it off, a way to say which stage it has reached, and that moment.
 */
interface SiteExportJob {
  signal: AbortSignal;
  stage(stage: ExportStage): void;
  /** The last check has passed and the files move into place now: a stop from here on is too late. */
  commit(): void;
}

/** `work`, or less: settles as soon as `signal` calls it off, leaving the work itself to go on. */
function untilCalledOff(work: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (!signal) return work.then(() => undefined);
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const off = () => resolve();
    signal.addEventListener('abort', off, { once: true });
    work.then(() => resolve(), reject).finally(() => signal.removeEventListener('abort', off));
  });
}

/**
 * Where new projects go by default: a SiteOrigin folder in the home folder. Documents is often synced (iCloud, OneDrive),
 * and a project's node_modules and caches should not be. The folder is made when a project is first created in it.
 */
export function defaultProjectsFolder(): string {
  return join(app.getPath('home'), 'SiteOrigin');
}

/** Where New project starts: the folder the last project was created in, or the default projects folder when that is gone. */
export async function suggestedProjectsFolder(): Promise<string> {
  return (await usableProjectParent().catch(() => undefined)) ?? defaultProjectsFolder();
}

/** The image a recovery was made for changed (relinked, removed) before its files could be written. */
class AssetChanged extends Error {}

/** Project health's missing-file entries; a hand-edited project may not follow the shapes they are worked out from. */
function safeMissingDiagnostics(s: ProjectSession) {
  try {
    // The uses the snapshot shows, worked out once per state.
    return missingFileDiagnostics(s.state, s.missingAssets, () => s.assetUsages());
  } catch {
    return [];
  }
}

/** A family from the font library being imported (#1916): into this session only, each file with where it came from. */
interface LibraryImport {
  session: ProjectSession;
  sources: ReadonlyMap<string, FontSource>;
  label: string;
  /** The family its package names, and the kind of face it is, which new files take over what their tables say. */
  family: string;
  category?: FontCategory;
  /** The AI run that chose the family (#2284): its files land as one of that run's own changes, while it holds the project. */
  run?: LandingRun;
}

const sameFontSource = (a: FontSource | undefined, b: FontSource) => !!a && a.package === b.package && a.license === b.license && a.notice === b.notice && a.unicodeRange === b.unicodeRange;

/** What adding a family from the font library did: the family the project now has and the stack that uses it. */
export interface LibraryFontResult {
  ok: boolean;
  family?: string;
  stack?: string;
  assetIds?: string[];
  message?: string;
  note?: string;
  /** For an AI run's import (#2284): what landed, for its report of the change. */
  ops?: EditOperation[];
}

export function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : app.getAppPath();
}

/**
 * Where this build keeps the sample photos its first project imported, for the projects after it
 * (project/starter-samples.ts); none for a build that cannot be told from the next (run unbundled, or from the dev
 * server, whose code changes under one build stamp).
 */
function sampleCache(): SampleCache | null {
  if (typeof __BUILD_DATE__ !== 'string' || (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)) return null;
  const commit = typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : '';
  return { dir: join(app.getPath('userData'), 'starter-samples'), build: `${app.getVersion()} ${commit} ${__BUILD_DATE__}` };
}

/** Licence notice for the Business starter's sample images. */
/**
 * The script an exported project with external sources syncs them with (#680), built beside the main process (see
 * scripts/sync-cli.ts); null when this build has none, and the export then goes without it.
 */
async function syncCliText(state: ProjectState): Promise<string | null> {
  if (!Object.keys(state.sources ?? {}).length) return null;
  return fs.readFile(join(dirname(fileURLToPath(import.meta.url)), 'sync-sources.mjs'), 'utf8').catch(() => null);
}

function starterNotice(): string {
  return join(resourcesDir(), 'resources', 'starter-assets', 'NOTICE.md');
}

/** The files every new project starts from. */
function templateFiles(): string {
  return join(resourcesDir(), 'templates', 'sveltekit-brochure', 'files');
}

/**
 * What a new project's session writes at the top of its folder: the manifest, the documents, and the generated site,
 * with the vercel.json every static website carries (#3101).
 */
const SESSION_ENTRIES = [MANIFEST_FILE, DOC_DIR, 'src', 'static', VERCEL_CONFIG_FILE];

/**
 * Undo a creation that stopped part way, so the same name and folder can be used again. Only the top-level entries the
 * attempt began to write are removed: anything else that turned up in the folder stays, and so does the folder itself
 * unless the attempt made it. The local folder goes last: it is the attempt's claim on the folder, and while it stands
 * no other creation can start writing there. Says whether everything the attempt wrote is gone.
 */
async function removeCreatedProject(dir: string, session: ProjectSession | null, wrote: Set<string>, madeFolder: boolean): Promise<boolean> {
  let removed = true;
  const remove = (name: string) => fs.rm(join(dir, name), { recursive: true, force: true }).catch(() => void (removed = false));
  for (const name of wrote) if (name !== LOCAL_DIR) await remove(name);
  // Closing the editor's project does not close a session that never reached it: its lock and heartbeat go here.
  // Closing one that was attached (and so already closed) again does nothing.
  await session?.close().catch(() => undefined);
  if (wrote.has(LOCAL_DIR)) await remove(LOCAL_DIR);
  // Never recursive: a folder that still holds something the attempt did not write is left as it is.
  if (madeFolder) await fs.rmdir(dir).catch(() => undefined);
  return removed;
}

/** The files of a project's build configuration, which run as code: what the author trusts (configHash). */
const CONFIG_FILES = ['package.json', 'package-lock.json', 'vite.config.js', 'vite.config.ts', 'svelte.config.js'] as const;
type ConfigFiles = Record<(typeof CONFIG_FILES)[number], string | null>;

async function readConfig(dir: string): Promise<ConfigFiles> {
  const parts = await Promise.all(CONFIG_FILES.map((f) => readIfExists(join(dir, f))));
  return Object.fromEntries(CONFIG_FILES.map((f, i) => [f, parts[i]])) as ConfigFiles;
}

const hashConfig = (files: ConfigFiles): string => sha(CONFIG_FILES.map((f) => files[f] ?? '').join('\n--\n'));

async function configHash(dir: string): Promise<string> {
  return hashConfig(await readConfig(dir));
}

/**
 * What a preview server reads as it starts besides the project's files (#1767): its configuration's hash, and the
 * local environment files Vite loads then and never again (a change to one restarts the preview).
 */
async function warmInputs(dir: string): Promise<string> {
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => LOCAL_ENV.test(n)).sort();
  const env = await Promise.all(names.map((n) => fs.stat(join(dir, n)).then((st) => `${n}:${st.size}:${st.mtimeMs}`, () => `${n}:gone`)));
  return [await configHash(dir), ...env].join('\0');
}

/** What the editor is sent, for the trace (trace.ts): each message's channel, and for the open project's, what moved. */
function traceSent(channel: string, payload: unknown) {
  try {
    traceSentNow(channel, payload);
  } catch {
    // A payload that cannot be described (a damaged file's value) is never the send's problem.
  }
}
function traceSentNow(channel: string, payload: unknown) {
  // The assistant's events stream as it answers: far too many, and none of them the opening's.
  if (channel === 'ai:event') return;
  const p = (payload ?? {}) as Record<string, unknown>;
  if (channel === 'runtime:status') return trace('send', `runtime:status ${String(p.state)}${typeof p.message === 'string' ? `: ${p.message.slice(0, 200)}` : ''}${typeof p.url === 'string' ? ` at ${p.url}` : ''}`);
  if (channel === 'project:changed') {
    const snap = (p.snapshot ?? p.fields ?? {}) as Record<string, unknown>;
    const runtime = snap.runtime as { state?: unknown } | undefined;
    return trace('send', `project:changed #${String(p.seq)} revision ${String(p.revision)}${p.base === null ? ' whole' : ` on #${String(p.base)}`}${typeof snap.workspaceKey === 'string' ? ` for ${snap.workspaceKey}` : ''}${runtime ? `, runtime ${String(runtime.state)}` : ''}`);
  }
  trace('send', channel);
}

type OpenResult = { ok: boolean; message?: string; needsTrust?: TrustRequest; nearby?: NearbyProject; damaged?: DamagedProject };

/**
 * The first old address the Node.js server built from `live`, served at `origin`, does not answer with its redirect
 * (HTTP 301, or 302 for a temporary one) to where it leads now, as generateRedirectModule has it, with what it
 * answered instead. Each is asked as a bookmark has it and with a query, which a move within the site keeps unless the
 * redirect names its own. Null when every one answers, or the check is called off.
 */
export async function unredirectedAddress(live: ProjectState, origin: string, signal?: AbortSignal, cookie?: string): Promise<{ from: string; to: string; temporary: boolean; answer: string } | null> {
  const mount = basePath(live);
  for (const r of liveRedirects(live)) {
    const { from, temporary } = r;
    const status = temporary ? 302 : 301;
    for (const query of ['', '?siteorigin-check=1']) {
      const expected = nodeRedirectAnswer(live, r, query);
      let answer: string;
      try {
        const res = await fetch(origin + mount + routeUrl(from) + query, { redirect: 'manual', ...(cookie ? { headers: { cookie } } : {}), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) });
        await res.body?.cancel();
        const got = res.headers.get('location');
        if (res.status === status && got === expected) continue;
        const bare = nodeRedirectAnswer(live, r, '');
        answer = res.status !== status ? `HTTP ${res.status}` : got === bare && bare !== expected ? `a redirect to ${bare} without the query` : `a redirect to ${got ?? 'nowhere'}`;
      } catch (e) {
        if (signal?.aborted) return null;
        answer = `no answer (${e instanceof Error ? e.message : String(e)})`;
      }
      return { from, to: nodeRedirectAnswer(live, r, ''), temporary, answer };
    }
  }
  return null;
}

/** A built website served for the export's own look at it (Controller.serveBuild), at its base path, ending in "/". */
interface ServedBuild {
  url: string;
  stop(): Promise<void>;
}

/**
 * A preview server started while its project was still opening (prepareRuntime), until its start takes it over:
 * `dev` once its checks passed and it was forked, `started` settling as its start did, and whether the opening's
 * publication was seen (`held`), how many project files it and any save before the takeover changed (`landed`), how
 * many of those are under way (`holding`), and who waits for none to be (`idle`).
 */
interface EarlyRuntime {
  session: ProjectSession;
  dev: DevServer | null;
  started: Promise<void>;
  held: boolean;
  landed: number;
  holding: number;
  idle: Array<() => void>;
  /** For one started when the project was pointed at (#1767): what it read as it started (WarmRuntime.inputs). */
  inputs?: string | null;
}

/**
 * A preview server started for a recent project pointed at on Welcome, before it is opened (#1767): `asked` is the
 * folder as Welcome named it and `dir` its real path, `lease` the session holding its lock while it runs, `dev` once it
 * is forked, with `started` settling as its start does. An open of that project takes it to its opening (`handed`: the
 * lease is the opening's session, which owns the lock from then on) and its preview takes the server over (`adopted`,
 * in prepareRuntime). Anything else ends it (`ended`, endWarm): its process exits before its lock goes.
 */
interface WarmRuntime {
  asked: string;
  dir: string;
  lease: ProjectSession | null;
  dev: DevServer | null;
  started: Promise<void>;
  /** What its server read as it started: the configuration's hash and the environment files (warmInputs). */
  inputs: string | null;
  handed: boolean;
  adopted: boolean;
  ended: boolean;
  /** Settles once it has ended: its process exited and, unless an open has it, its lock let go. */
  ending: Promise<void> | null;
  expiry: NodeJS.Timeout | null;
  /** Looks at its lock between heartbeats (WARM_WATCH_MS), until it is taken over or ends. */
  watch: NodeJS.Timeout | null;
  /** Its lock taken by another app (or its folder gone): it ends at once. */
  lost: () => void;
}

/**
 * Open project's picker. On macOS one picker takes a project folder, its siteorigin.project.json or a project ZIP file.
 * Windows and Linux cannot mix files and folders in one picker, so theirs takes the file or a ZIP file, and a folder
 * when one is asked for (Welcome's Open project folder).
 */
function openProjectDialog(folder: boolean): OpenDialogOptions {
  const defaultPath = existsSync(defaultProjectsFolder()) ? defaultProjectsFolder() : undefined;
  if (folder && process.platform !== 'darwin') return { title: 'Open a SiteOrigin Builder project folder', defaultPath, properties: ['openDirectory'] };
  return {
    title: 'Open a SiteOrigin Builder project',
    defaultPath,
    properties: process.platform === 'darwin' ? ['openDirectory', 'openFile'] : ['openFile'],
    filters: [{ name: 'SiteOrigin project or ZIP file', extensions: ['json', 'zip'] }]
  };
}

/**
 * Find folder… on a missing recent project (#217): a folder, on every platform. A ZIP file would unpack a new copy, never
 * the folder the project was moved to.
 */
function findFolderDialog(name: string | undefined): OpenDialogOptions {
  const defaultPath = existsSync(defaultProjectsFolder()) ? defaultProjectsFolder() : undefined;
  const message = name ? `Choose the folder ${name} is in now.` : 'Choose the folder the project is in now.';
  return { title: name ? `Find ${name}` : 'Find a project folder', message, defaultPath, properties: ['openDirectory'] };
}

/** Is `path` a ZIP file (a folder that happens to end in .zip is still a folder)? */
async function isZipFile(path: string): Promise<boolean> {
  if (!/\.zip$/i.test(path)) return false;
  return (await fs.stat(path).catch(() => null))?.isFile() ?? false;
}

/** A failure message that says which project folder it is about, as a sentence of its own. */
const inFolder = (message: string, dir: string) => `${/[.!?]["'”’)]*$/.test(message) ? message : `${message}.`} Project folder: "${dir}".`;

/** A file system failure a person can act on, by its cause; null for any other, which is reported as it is. */
function actionable(e: unknown): 'full' | 'denied' | null {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC') return 'full';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'denied';
  return null;
}

/** Why a project could not be opened, in plain words and with what to do, when the cause is one a person can fix. */
function openFailure(e: unknown, dir?: string): string | null {
  const cause = actionable(e);
  if (cause === 'full') return 'Your disk is full. Free up some space, then open the project again.';
  if (cause === 'denied') return `SiteOrigin Builder does not have permission to open the files in ${dir || 'that folder'}. Move the project folder somewhere you own, such as your projects folder (${defaultProjectsFolder()}), then open it again.`;
  return null;
}

/**
 * One operation's result as a live-session guest is given it: the IDs of what it made (`nodeId`, `pageId`,
 * `definitionIds`…), which the guest's next edit can name, and nothing else the engine reports.
 */
function sharedIds(result: Record<string, unknown>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(result ?? {})) {
    if (!/^[a-z][A-Za-z]*Ids?$/.test(key)) continue;
    if (typeof value === 'string') out[key] = value;
    else if (Array.isArray(value) && value.every((v) => typeof v === 'string')) out[key] = value as string[];
  }
  return out;
}

/**
 * A project asked for by its folder (a Recent projects card, Duplicate's Open copy) that is no longer there (#809). The
 * author chose no folder, so nothing says it is the wrong kind: the folder, or the project in it, was moved, renamed or
 * deleted. Welcome's list then reads the entry again, and its card offers Find folder….
 */
export function projectNotFound(dir: string): string {
  // A file where the folder was is no folder at all: the folder was not found.
  const isDirectory = (p: string) => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
  return isDirectory(dir)
    ? `The project in ${dir} was not found: its ${MANIFEST_FILE} is no longer there. It may have been moved, renamed or deleted.`
    : `The project folder ${dir} was not found. It may have been moved, renamed or deleted.`;
}

/**
 * Read just enough of a project's manifest to name it. A missing, empty, truncated or otherwise unreadable
 * manifest comes back as a message naming the file and folder; nothing is thrown and nothing is changed.
 */
export async function readManifestSummary(dir: string): Promise<{ ok: true; name: string } | { ok: false; message: string; damaged?: DamagedFile }> {
  const where = `${MANIFEST_FILE} in "${dir}"`;
  let text: string | null;
  try {
    text = await readIfExists(join(dir, MANIFEST_FILE));
  } catch (e) {
    return { ok: false, message: `Could not read ${where}: ${(e as Error).message}` };
  }
  // A manifest that is there but cannot be read is a damaged file, not a folder that is no project.
  if (text === null && existsSync(join(dir, MANIFEST_FILE))) {
    const reason = couldNotRead(MANIFEST_FILE, 'the file could not be opened');
    return { ok: false, message: `Could not read ${where}: the file could not be opened. The folder was not changed.`, damaged: { file: MANIFEST_FILE, reason } };
  }
  if (text === null) return { ok: false, message: NOT_A_PROJECT };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const damaged = { file: MANIFEST_FILE, reason: couldNotRead(MANIFEST_FILE, NOT_JSON) };
    return { ok: false, message: `${where} is incomplete or damaged, so the project was not opened. If it was copied or downloaded, replace it with a complete copy and try again, or choose another project. The folder was not changed.`, damaged };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const damaged = { file: MANIFEST_FILE, reason: couldNotRead(MANIFEST_FILE, 'it is not a valid project file') };
    return { ok: false, message: `${where} is not a valid project file, so the project was not opened. The folder was not changed.`, damaged };
  }
  const name = (parsed as { name?: unknown }).name;
  return { ok: true, name: typeof name === 'string' && name.trim() ? name : basename(dir) };
}

/** How long the preview server gets to notice files just written before a component is photographed. */
const THUMB_SETTLE_MS = 400;
/** How long the pictures of an AI turn's components wait for a preview that is not ready (starting, or starting again). */
const TURN_CAPTURE_SERVER_MS = 30_000;

/** Real web fonts are far smaller; a font file is read whole for the editor's samples. */
const MAX_FONT_FILE = 32 * 1024 * 1024;


/**
 * The editor's identity attributes on an element, or its bridge: never in a built page. A page's own words can say
 * the same names, in its text or in an attribute's value, so only an attribute of a start tag counts (a value's own
 * quotes are written &quot;, so `="` never occurs inside one).
 */
const EDITOR_MARKUP = /<[a-zA-Z][^<>]*\sdata-so-(?:ctx|node)="|siteorigin-bridge/;
/** Editor-only markup in a built page: the editor's own attributes and bridge, or a code component's editor marker. */
const editorMarkup = (html: string) => EDITOR_MARKUP.test(html) || carriesCodeMarker(html);
/** The same in a built script: the bridge, the editor's attributes, or a template that writes a code marker. */
const editorScript = (js: string) => /siteorigin-bridge|data-so-ctx/.test(js) || carriesCodeMarker(js);
/**
 * How often an import gives the pictures it added the copies made of them so far (#979), besides once at its end: each
 * time is one change, so the library is written and the editor sent the project once rather than once a picture.
 */
const COPIES_FILL_MS = 5000;

/** New project options as the editor window sent them, each of the right kind (without sample images, none are added). */
function createOptions(opts: unknown): opts is CreateProjectOptions {
  if (!opts || typeof opts !== 'object') return false;
  const o = opts as Record<string, unknown>;
  const optionalText = (v: unknown) => v === undefined || typeof v === 'string';
  return typeof o.name === 'string' && typeof o.parentDir === 'string' && typeof o.starter === 'string' && o.starter.length <= 80 && (o.variation === undefined || o.variation === null || (typeof o.variation === 'string' && o.variation.length <= 80)) && (o.sampleImages === undefined || typeof o.sampleImages === 'boolean') && optionalText(o.themeId) && optionalText(o.attempt) && (o.redesign === undefined || typeof o.redesign === 'boolean');
}

/** An edit batch as the editor window sent it: anything without a list of operations is refused before it is read. */
const editBatch = (batch: unknown): batch is EditBatch => !!batch && typeof batch === 'object' && Array.isArray((batch as { operations?: unknown }).operations);
const badBatch = (session: ProjectSession | null): ApplyResult => ({ ok: false, revision: session?.revision ?? 0, error: { code: 'INVALID_ARGUMENT', message: 'That change could not be read, so nothing was saved.', recoverable: false } });
/** An edit made in an opening the request does not name as text: never applied to the open project. */
const otherOpening = (session: ProjectSession | null): ApplyResult => ({ ok: false, revision: session?.revision ?? 0, error: { code: 'CONFLICT', message: 'The project was closed before this change could be saved.', recoverable: false } });

/**
 * An edit's options as the editor window sent them: a label or coalescing key that is not text is dropped. An opening
 * that is not text names no opening, so the options are refused (null) rather than the opening dropped and the edit
 * taken as the open project's, or matched against no opening while one closes.
 */
function editOptions(opts: unknown): { label?: string; coalesceKey?: string; steps?: string[]; opening?: string } | null {
  const o = (opts && typeof opts === 'object' ? opts : {}) as Record<string, unknown>;
  if (o.opening !== undefined && typeof o.opening !== 'string') return null;
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
  // Keys that are not all text are no steps: the session refuses a batch whose steps do not match its operations.
  const steps = o.steps === undefined ? undefined : Array.isArray(o.steps) && Array.from(o.steps as unknown[], (k) => typeof k === 'string').every(Boolean) ? (o.steps as string[]) : [];
  return { label: text(o.label), coalesceKey: text(o.coalesceKey), ...(steps ? { steps } : {}), opening: o.opening };
}

/** The label a batch carries, when it is text. */
const batchLabel = (batch: EditBatch): string | undefined => (typeof batch.label === 'string' ? batch.label : undefined);

/** What a publication says when the versions repository refused it: the repository's own words, which name no secret. */
function publicationFailed(e: unknown): { ok: false; message: string; warnings: string[] } {
  if (e instanceof GitError && e.code === 'conflict') return { ok: false, message: 'Another publication was prepared while this one was. Prepare the publication again.', warnings: [] };
  return { ok: false, message: e instanceof GitError ? e.message : 'The versions repository could not be used, so the publication was not prepared.', warnings: [] };
}

/** Why a read-only project's notes are not changed. */
const READ_ONLY_NOTES = 'This project is open read-only, so its notes can’t be changed.';

/**
 * What a push or a change to where the project is published says when it stops (#1157): the app's own words, which
 * name no credential (`secrets` are taken out of them all the same), and for a divergence the commit the host has.
 */
/** `v` with its address escapes undone, or as it is when they are not valid. */
function decodeURIComponentSafe(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    // A malformed escape anywhere stops the whole decode: each well-formed one is read on its own, so one bad escape
    // never hides a token spelled with the others.
    return v.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        // Bytes that are not all UTF-8: each sequence that is still reads as its character.
        return Buffer.from(run.match(/%[0-9a-f]{2}/gi)!.map((h) => parseInt(h.slice(1), 16))).toString('utf8');
      }
    });
  }
}

/** Whether two remote bindings are the same connection: the same ID, to the same address and branch. */
const sameBinding = (a: RemoteBinding, b: RemoteBinding) => a.id === b.id && a.url === b.url && a.branch === b.branch;

/** Said when an action asked for one connection to a host finds another (#2289): connected again, or changed on disk. */
const BINDING_CHANGED = 'Where this project publishes to has changed since. Check it, then try again.';

/** A Git repository's binding as the editor is shown it (#2289): never a credential. */
const shownRemote = (state: RemoteState | null): GitRemote | null => (state ? { bindingId: state.binding.id, url: state.binding.url, branch: state.binding.branch, acknowledged: state.acknowledged } : null);

/** A failure as the editor is sent it: only its code, words and the commit it names. */
const shownRemoteFailure = (f: RemoteFailure): GitRemoteFailure => ({ ok: false, code: f.code, message: f.message, ...(f.actual !== undefined ? { actual: f.actual } : {}) });

function remoteFailed(e: unknown, secrets: readonly string[] = []): RemoteFailure {
  if (e instanceof GitError) return { ok: false, code: e.code, message: redactSecrets(e.message, secrets), ...(e.actual !== undefined && (e.code === 'diverged' || e.code === 'conflict') ? { actual: e.actual } : {}) };
  if (e instanceof RemoteCredentialError || e instanceof RemoteStateError) return { ok: false, code: 'failed', message: e.message };
  return { ok: false, code: 'failed', message: 'The publication could not be pushed.' };
}

/** The AI request a package lands for (#1970): its run, and its signal, aborted when it is stopped. */
interface LandingRun {
  id: string;
  signal: AbortSignal;
}

/** Why a run's insert landed nothing, for the assistant to act on (#1970): the list or the project moved on, or the place was wrong. */
type LandingFailure = { stale?: boolean; rejected?: boolean };


/** Each kind of library file, as "it is not …" names it. */
const KIND_NOUN: Record<AssetRecord['kind'], string> = { image: 'an image', font: 'a font', document: 'a document', video: 'a video', audio: 'a recording' };
/** What an adapter has to have for a target to take the author's own domains (hosting/provider.ts). */
const DOMAIN_METHODS = ['addDomain', 'listDomains', 'getDomain', 'removeDomain'] as const;
/** How long a host has to answer about the author's domains (#2645) before the dialog is told it took too long. */
const DOMAIN_MS = 60_000;
/** How long it has to say what removing one would do to its DNS (#3326), which the confirmation waits for. */
const DOMAIN_DNS_MS = 10_000;
/** How much longer than that the dialog waits for an adapter that stops slowly, before saying the host took too long. */
const DOMAIN_GRACE_MS = 5_000;
/**
 * What a redirect of an added domain's www (#3328) leaves of the call's DOMAIN_MS, and how long past its own end it is
 * waited for: its answer, or that it took too long, always comes before the call's deadline, so a domain the host added
 * is never said to have failed.
 */
const DOMAIN_WWW_SPARE_MS = 3_000;
const DOMAIN_WWW_GRACE_MS = 1_000;

/** A binding without the name of its account. */
const withoutAccountName = ({ accountName: _name, ...rest }: HostingBinding): HostingBinding => (void _name, rest);

/** A full site's target at a host reached with a token, for its variables (#2522). */
type HostEnvAt = { s: ProjectSession; binding: HostingBinding; target: EnvTarget; adapter: NonNullable<HostingProviders[HostingProviderId]>; token: string; web?: undefined };
/** A full site's Node.js app on the author's own web server, for its variables (#3342): signed in to as its target is. */
type WebEnvAt = { s: ProjectSession; binding: HostingBinding; web: { target: WebServerTarget; root: string; publicUrl: string } };

export class Controller {
  session: ProjectSession | null = null;
  /** What Assets asks about the library images it shows, read once for both questions and remembered under each file's stat. */
  private libraryImages = new LibraryImageReader(
    () => this.session?.settleMs ?? 3000,
    (path, a, early) => inspectLibraryImage(path, a, true, early)
  );
  dev: DevServer | null = null;
  /** The preview server started early for a project still opening, for its start to take over (see prepareRuntime). */
  private early: EarlyRuntime | null = null;
  /** Early preview servers stopped and not yet exited, by folder: no other server starts there, and no lock goes, first. */
  private earlyExits = new Map<string, Promise<void>>();
  /** The preview started for a recent project pointed at on Welcome, until it is opened or let go (see warm). */
  private warmed: WarmRuntime | null = null;
  /** Every one of those still ending, so quitting waits until each process has exited and its lock has gone. */
  private warmEnds = new Set<Promise<void>>();
  /** Of those, the ones whose server is still stopping: a new one forks only once every one has exited. */
  private warmStops = new Set<Promise<void>>();
  /** Taken by an open of their project (takeWarm), until its preview takes the server over or they end. */
  private reserved = new Set<WarmRuntime>();
  /** Locks being taken for warm starts, by folder: an open of that folder waits for each to be taken or let go. */
  private leasings = new Map<string, Promise<void>>();
  private createAbort: AbortController | null = null;
  /** Set from a switch's close until its replacement is attached. */
  private handingOver = false;
  /** Set once the app is quitting: no project replaces the one being closed for it. */
  quitting = false;
  /** New projects being made (or unpacked from a ZIP file), each until it is shown or has gone again. */
  private creations = new Map<Promise<unknown>, AbortController>();
  /** Copies of the open project under way (see duplicate). */
  private duplicates = new Set<Promise<unknown>>();
  /** Every open under way, so its window going can call off a project ZIP file being opened. */
  private openAborts = new Set<AbortController>();
  /** The open whose ZIP file is being unpacked now: the one the unpacking dialog's Cancel means. */
  private unpacking: AbortController | null = null;
  /** The open whose project's files are being downloaded from a cloud drive now (#3413), by the id its dialog shows. */
  private downloading: { id: number; abort: AbortController } | null = null;
  /** The last id given a download, so a Cancel pressed for one that has ended never calls off another. */
  private downloads = 0;
  /** Project ZIP files are opened one at a time, each after the last has finished or cleaned up. */
  private zipOpens: Promise<unknown> = Promise.resolve();
  /** Previews of the open project's exported websites, one per export. */
  private previews = new StaticPreviews();
  /** What the open project exported, newest first: those of earlier openings as its `.siteorigin/export-history.json` keeps them (#2137). */
  private recentExports: RecentExport[] = [];
  /** The open project's website as it was last delivered from this computer (#2137), which what changed since is compared with. */
  private websiteBaseline: WebsiteBaseline | null = null;
  /** What changed since websiteBaseline, last worked out: for the project and baseline it was worked out for. */
  private unexportedFor: { state: ProjectState; baseline: WebsiteBaseline; endpoints: WebsitePrint | null; changes: UnexportedChanges | null } | null = null;
  /**
   * The open project's own API endpoint files as last read (#3052, endpointParts), which its website export has too:
   * read again whenever its files may have changed, one read at a time. Null until the first read.
   */
  private endpointPrint: { session: ProjectSession; parts: WebsitePrint } | null = null;
  private endpointReads: Promise<unknown> = Promise.resolve();
  /** The read of the endpoints waiting for the one under way, which every later ask for that project joins. */
  private endpointQueued: { session: ProjectSession; read: Promise<void> } | null = null;
  private endpointTimer: NodeJS.Timeout | null = null;
  /**
   * What the open project's bound targets are and were last published with (#2649), once read for this opening. Reads
   * run one at a time, so the last one asked for is the last to land.
   */
  private publishState: { session: ProjectSession; targets: PublishTargets; records: PublishRecords; authored: string | null } | null = null;
  private publishingRead: Promise<void> = Promise.resolve();
  /** Each hand-written file's hash by its stamp (ProjectSession.authoredDigest). */
  private authoredHashes = new Map<string, { stamp: string; hash: string }>();
  private publishingTimer: NodeJS.Timeout | null = null;
  private publishingWrites: Promise<unknown> = Promise.resolve();
  /** Openings whose export history file was there but could not be read: never written over. */
  private exportHistoryUnread = new WeakSet<ProjectSession>();
  /** The history is written one at a time, in the order it changed, so the file always ends as the last one left it. */
  private exportHistoryWrites: Promise<unknown> = Promise.resolve();
  /** How the open project's sources' syncs last went (#1859), as its `.siteorigin/source-sync.json` keeps them. */
  private sourceSyncStatus: Record<string, SourceSyncStatus> = {};
  /**
   * Each open project's count of changes that can change its website: every change but an export's own record of the
   * addresses it delivered. A performance report measured from a snapshot taken at one count is out of date at another.
   */
  private changeEpochs = new WeakMap<ProjectSession, number>();
  /** Each project's last performance report (#1488), with the change count of the snapshot it was built from. */
  private performanceReports = new WeakMap<ProjectSession, { report: PerformanceReport; epoch: number }>();
  private localState: LocalWorkspaceState = {};
  /**
   * Alt text checks Locate file kept with the workspace that no save from the editor has named yet (#1864): a save it
   * sent before hearing of one never drops it.
   */
  private locatedChecks = new Map<string, SavedAltReview>();
  /** Names this opening of the project in workspace saves; null while none is open or the open one is closing. */
  private workspaceKey: string | null = null;
  private openings = 0;
  /** Counts projects closed, so a replacement prepared meanwhile can tell that the project it replaces has gone. */
  private closings = 0;
  private localDirty = false;
  private localTimer: NodeJS.Timeout | null = null;
  private localWrites: Promise<void> = Promise.resolve();
  private exportPaths = new Set<string>();
  /** What a damaged project's Show in folder may reveal (#2151), each with the project folder it must still lead into. */
  private damagedReveals = new Map<string, string>();
  private watchers: FolderWatch[] = [];
  /** The folders the last watchExternalChanges could not watch because they were not there, project-relative. */
  private unwatched = new Set<string>();
  private watchTimer: NodeJS.Timeout | null = null;
  /** Which installation of the document watches is current: a look one that has gone set off never runs. */
  private watchGeneration = 0;
  /** Look at what the watches were told while an AI request held the project, now that it has ended (#1533). */
  private lookAfterAi: () => void = () => undefined;
  /** Every generated file the open project's watches cover is looked at soon, for an edit made outside the app (#2237). */
  private lookAtGenerated: () => void = () => undefined;
  private assetTimer: NodeJS.Timeout | null = null;
  private assetPoll: NodeJS.Timeout | null = null;
  private folderTimer: NodeJS.Timeout | null = null;
  private folderPoll: NodeJS.Timeout | null = null;
  /** The private copy the preview runs from while the project may not be written to (spec 16.6, 18.1). */
  private stage: string | null = null;
  private stageSync: Promise<unknown> = Promise.resolve();
  private stageTicket = 0;
  /** The project revision the private copy was last brought up to, and the preview told of (-1 before the first). */
  private stagedRevision = -1;
  /** Watches over the files the copy is made from, as the project's own dev server would watch them. */
  private stageWatchers: FolderWatch[] = [];
  private stageTimer: NodeJS.Timeout | null = null;
  /** The projects whose copy was already replaced once after a mirror failed, so a lasting failure cannot loop: held
   *  weakly, so a closed project is never kept for it (#1039). */
  private restaged = new WeakSet<ProjectSession>();
  /** The last preview status sent while no preview process runs (setting up, copying, or why it cannot start). */
  private pendingStatus: RuntimeState | null = null;
  /** Isolated component previews prepared for the preview server running now, by key, with the folder each is in. */
  private componentPreviews = new Map<string, string>();
  /** When the files the preview server shows last changed: the project's own, or its private copy's. */
  private filesChangedAt = 0;
  /**
   * Photographs a prepared component preview for Insert's thumbnails, and for the pictures of a component before and
   * after an AI turn (#3466); set by the app (main/thumb-capture).
   */
  thumbCapture: ((server: string, path: string, frame?: CaptureFrame) => Promise<CaptureResult>) | null = null;
  /**
   * Pictures of the project's page kept for its next opening, shown while its preview starts (#1766); set up by the
   * app (keepPages), which has the store, the camera (main/kept-page-capture) and the build.
   */
  private kept: KeptPages | null = null;
  /** The picture this opening may show of its first page, when the one kept from the last was still the page (#1766). */
  private keptPage: KeptPageInfo | null = null;
  /** The revision `keptPage` is the page of: any change after it, before the page has shown, is not on the picture. */
  private keptRevision = -1;
  /** The opening being closed, while a picture of its page may still be finishing (closeNow). */
  private keptClosing: string | null = null;
  /** Thumbnails of the project's components for Insert, kept in the project's editor cache. */
  readonly thumbs = new ComponentThumbs({
    current: () => {
      const s = this.session;
      // A project this app may not write to is read from, never written to: its new thumbnails stay in memory.
      return s && this.workspaceKey ? { opening: this.workspaceKey, state: s.state, cacheRoot: s.readOnly ? null : s.dir, readRoot: s.dir } : null;
    },
    previewServer: () => (this.dev?.status.state === 'ready' ? (this.dev.status as { url: string }).url : null),
    settle: async () => {
      // Every write already queued (the generated tokens and styles the preview loads among them), then the private
      // copy a read-only project is previewed from, then a moment for the preview server to notice the files changed
      // (as the AI's page measurements allow).
      const session = this.session;
      await session?.exclusive(async () => undefined);
      await this.stageSync;
      if (session && this.session === session) await this.previewPublished(session.revision, 10_000);
      const wait = this.filesChangedAt + THUMB_SETTLE_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    },
    prepare: (definitionId, variants) => this.prepareComponentPreview(Object.keys(variants).length ? { definitionId, variants } : { definitionId }),
    release: (key) => void this.releaseComponentPreview(key),
    capture: (server, path) => (this.thumbCapture ? this.thumbCapture(server, path) : Promise.resolve({ ok: false, message: 'Thumbnails cannot be drawn here.', transient: true })),
    persist: async (root, key, png, spare) => {
      const s = this.session;
      if (!s || s.readOnly || s.dir !== root) return;
      await s.whileOwner(() => writeThumb(root, key, png, undefined, spare));
    },
    persistReads: async (root, base, reads, spare) => {
      const s = this.session;
      if (!s || s.readOnly || s.dir !== root) return;
      await s.whileOwner(() => writeThumbReads(root, base, reads, undefined, spare));
    },
    // A token, base or Custom CSS stylesheet edited outside the app is what the preview shows, and no key says what is
    // in it; nor does one for the private copy a project this app may not write to is previewed from.
    ownStyles: () => {
      const s = this.session;
      const styles: readonly string[] = [...PREVIEW_PROJECT_STYLES, PREVIEW_SITE_STYLES];
      return !!s && !s.readOnly && !this.stage && !s.conflicts.some((c) => styles.includes(c.path));
    },
    showsStyles: async ({ tokens, baseCss, globalCss }) => {
      const s = this.session;
      if (!s || s.readOnly || this.stage) return false;
      // The preview server shows the project's file, or the editor's copy of it in the dev cache: both must be these.
      for (const [rel, want] of [[PREVIEW_PROJECT_STYLES[0], tokens], [PREVIEW_PROJECT_STYLES[1], baseCss], [PREVIEW_SITE_STYLES, globalCss]] as const) {
        for (const root of [s.dir, join(s.dir, '.siteorigin', 'cache', 'dev')]) {
          const got = await fs.readFile(safeJoin(root, rel), 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' && root !== s.dir ? undefined : null));
          if (got !== undefined && got !== want) return false;
        }
      }
      return true;
    },
    scheme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  });
  /**
   * Pictures of each component an AI turn changed, before and after it (#3466), kept in the project's editor cache:
   * taken once the turn's step is kept, from the two revisions the session hands over, never holding the turn up.
   */
  readonly turnCaptures = new TurnCaptures({
    current: () => {
      const s = this.session;
      // A project this app may not write to keeps none.
      return s && this.workspaceKey ? { opening: this.workspaceKey, cacheRoot: s.readOnly ? null : s.dir } : null;
    },
    server: async (wanted) => {
      // A preview that is starting (or starting again) is waited for a while, while the pictures are still wanted.
      for (const end = Date.now() + TURN_CAPTURE_SERVER_MS; ; ) {
        if (!wanted()) return null;
        const status = this.dev?.status;
        if (status?.state === 'ready') return (status as { url: string }).url;
        if (!this.session || Date.now() >= end) return null;
        await new Promise((r) => setTimeout(r, 250));
      }
    },
    prepare: (state, spec) => this.preparedComponentPreview(spec, state),
    release: (key) => void this.releaseComponentPreview(key),
    capture: (server, path, frame) => (this.thumbCapture ? this.thumbCapture(server, path, frame) : Promise.resolve({ ok: false, message: 'Components cannot be pictured here.', transient: true })),
    persist: async (root, record) => {
      const s = this.session;
      if (!s || s.readOnly || s.dir !== root) return;
      await s.whileOwner(() => writeTurnCapture(root, record));
    }
  });
  /**
   * The live session the open project is hosting, if any (#762). It belongs to the opening it was started in and ends
   * with it; its guests see the preview this project's own server shows.
   */
  readonly live = new LiveHostManager({
    opening: () => (this.session && this.workspaceKey ? { workspaceKey: this.workspaceKey, projectName: projectDisplayName(this.session.state) } : null),
    preview: () => (this.session && this.workspaceKey ? loopbackPreview(this.dev?.url) : null),
    publishing: () => !!this.dev?.holding,
    publishedRevision: () => (this.dev ? this.publishedRevision : null),
    relay: async () => resolveRelayUrl({ env: process.env[RELAY_URL_ENV], setting: (await loadSettings()).settings.liveRelayUrl }),
    guestSnapshot: (opening) => this.guestSnapshot(opening),
    applyGuest: (opening, guest, batch) => this.applyGuest(opening, guest, batch),
    hostPaths: () => (this.session ? [this.session.dir, homedir()] : [homedir()]),
    notes: {
      list: async (opening) => {
        const notes = await this.guestNotes(opening);
        return notes ? { ok: true, notes } : { ok: false, error: { code: 'UNAVAILABLE', message: 'The host’s project is not open.', recoverable: true } };
      },
      add: (opening, author, draft, check) => this.guestNoteChange(opening, check, (s, store, authorize) => this.addNoteTo(s, store, draft, author, authorize)),
      resolve: (opening, id, resolved, check) => this.guestNoteChange(opening, check, (_s, store, authorize) => store.resolve(id, resolved, authorize)),
      delete: (opening, id, check) => this.guestNoteChange(opening, check, (_s, store, authorize) => store.delete(id, authorize))
    },
    // The copy of the project its guests were given goes with the session.
    ended: () => void (this.shared = null),
    emit: (channel, payload) => {
      this.send(channel, payload);
      // A session that starts or ends with no window open changes who can see the preview (settlePreview).
      if (channel === 'live:state') this.settlePreview();
    }
  });
  /**
   * This app as a guest in another computer's live session (#766): the remote shell's connection. It holds no project
   * of this computer's, so it runs only while none is open here: opening one leaves it (attach).
   */
  readonly remote = new LiveGuestManager({
    emit: (channel: string, payload: unknown) => {
      this.send(channel, payload);
      if (channel === 'remote:state') this.onRemoteState?.();
    }
  });
  /** This app's place in another computer's live session changed (the menu offers Join only while it has none). */
  onRemoteState: (() => void) | null = null;
  /** The latest revision the running preview has published (a page loaded from it now shows it), or null before one. */
  private publishedRevision: number | null = null;
  /** Waits for the preview to publish a revision (previewPublished), each looking again when the preview moves on. */
  private publishWaits = new Set<() => void>();
  /**
   * The running preview server's notifications of a revision, numbered: the last one given, and the last one it has
   * published. A revision number alone does not say a change has been published: a file put back can be published at
   * the revision the project already had, and a server that starts during a save serves the revision before its files.
   */
  private noticeTicket = 0;
  private publishedTicket = 0;
  /** The open project's pinned notes (#770), for the session they were read in. */
  private notesStore: { session: ProjectSession; store: NotesStore } | null = null;
  /** The snapshot guests were last given, and what it was made from (guestSnapshot): a copy of the whole project, let
   *  go as soon as the live session ends and when the project closes (#1039). */
  private shared: (LiveSnapshotSource & { kept: object; snapshot: LiveProjectSnapshot }) | null = null;
  /**
   * Each open project's documents as of its last change that finished, with that change's revision. A save installs
   * its documents before its files have all landed and its revision moves on, so guests are given these instead:
   * never the documents of one revision under the number of the one before (#766). Keyed weakly by the session, so an
   * entry goes with its project once it is closed, and never keeps it (#1039).
   */
  private settled = new WeakMap<ProjectSession, { state: ProjectState; revision: number }>();
  /** Cancels a dependency install into the project when another app takes it over. */
  private prepareAbort: AbortController | null = null;
  /**
   * The website tools being set up or reinstalled in the open project's folder (#1395): how many such jobs are under
   * way, and how many have ever begun, so a website build can tell that its copy of the tools was made while none was
   * changing them.
   */
  private toolsWork = { running: 0, begun: 0 };
  /** The openings whose preview has looked at their website tools: until it has, tools not set up are about to be. */
  private toolsLooked = new WeakSet<ProjectSession>();
  private closing: Promise<void> | null = null;
  onSessionOpened: ((s: ProjectSession) => Promise<void>) | null = null;
  onSessionClosing: (() => Promise<void>) | null = null;
  /** The project has gone (a close that can no longer fail): the app ends the helpers it keeps for a project. */
  onSessionClosed: (() => void) | null = null;
  /** Asks the editor to save what is still being typed before the project is unloaded; false keeps it open. */
  beforeLeave: (() => Promise<boolean>) | null = null;
  /** A project opening began or ended (openingKey changed): a close that was allowed ends it as it starts. */
  onOpeningChange: (() => void) | null = null;
  aiBusy = () => false;
  aiRunId = (): string | null => null;
  /** Compiles Svelte files in the app's compile workers (index.ts sets it); the code workspace's Svelte check uses it. */
  compileSvelte: ((files: Array<[string, string]>) => Promise<CompiledBatch>) | null = null;
  /** Runs a project's own tests (runtime/project-tests.ts; a stand-in in tests). */
  projectTestRunner: typeof runProjectTests = runProjectTests;
  /** The code workspace's checks (#1483), each with its opening, as they last stood, and how to stop one still running. */
  private codeChecks = new Map<string, { run: ProjectCheckRun; abort: AbortController; done: Promise<void> }>();
  /** Checks stopped and still ending: a close waits for each, so no test of the project outlives its lock. */
  private checksEnding = new Set<Promise<void>>();
  /**
   * Moves on whenever what the workspace may do changes under a call already under way (Developer mode turned off, the
   * project taken over, the editor gone): a save or a hand-off begun before then does nothing.
   */
  private codeEpoch = 0;
  /** No editor window is open: macOS keeps the app, and the project with it, running without one (#1036). */
  private windowless = false;
  /**
   * The preview at rest because nobody can see it (settlePreview): `pending` once that is decided, until its stop has its
   * turn on the preview queue (a window back before then calls it off); `stopped` from that turn, or when a start was
   * refused for it, until a window or a guest needs it again and it starts.
   */
  private previewRest: 'none' | 'pending' | 'stopped' = 'none';
  /** Starts of the preview after a rest, for whoever needs it now, not yet done. */
  private resuming = 0;
  /** The preview server stopPreview is stopping now. */
  private stoppingDev: DevServer | null = null;
  /** Saves of the open project landing their files now, and those waiting for none to be (startRuntimeChecked). */
  private savesLanding = 0;
  private landingIdle: Array<() => void> = [];
  /**
   * Admits a save of the author's held edit while AI request `runId` waits for their answer (Orchestrator.admitSave):
   * null when it does not. `done` tells the request what was saved, or null for nothing.
   */
  admitSave = (_runId: string): { done: (edit: AuthorSave | null) => void } | null => null;
  /**
   * Admits an image the author adds as their answer to question `questionId` of AI request `runId` (#1968,
   * Orchestrator.admitAnswerImage): null when that question is not the one waiting. `edit`: the request holds the project.
   */
  admitAnswerImage = (_runId: string, _questionId: string): { edit: boolean; done: () => void } | null => null;
  /** The editor is sent each change against the copy it was sent before (#967), while it is the same page's. */
  private feed = new ProjectFeed();
  private feedTo: WebContents | null = null;

  constructor(private getWindow: () => BrowserWindow | null) {}

  send(channel: string, payload?: unknown) {
    const w = this.getWindow();
    if (!w || w.isDestroyed()) return void (channel !== 'ai:event' && trace('send', `${channel} not sent: no window`));
    w.webContents.send(channel, payload);
    traceSent(channel, payload);
    // What the editor is sent on every change (src/shared/perf.ts), only while marks are on: marked as sent now, then
    // sized as IPC serializes it, after the send so the editor gets it no later than it would. Sizing never throws.
    if (perf.on && channel === 'project:changed') {
      const at = perfNow();
      const bytes = serializedSize(payload);
      perf.count('ipc.projectChanged.sends');
      if (bytes !== null) perf.count('ipc.projectChanged.bytes', bytes);
      perf.mark('controller.snapshotSent', { revision: (payload as ProjectChange).revision, bytes }, at);
    } else if (perf.on && channel === 'ai:event') {
      // The assistant's events, counted and sized the same way (scripts/perf: the chat scenario).
      const bytes = serializedSize(payload);
      perf.count('ipc.aiEvent.sends');
      if (bytes !== null) perf.count('ipc.aiEvent.bytes', bytes);
      else perf.count('ipc.aiEvent.unsized');
    }
  }

  // -------------------------------------------------------------------------
  // Snapshots
  // -------------------------------------------------------------------------

  snapshot(): ProjectSnapshot | null {
    const s = this.session;
    if (!s) return null;
    const timing = perf.span('controller.snapshot', { revision: s.revision });
    const snap: ProjectSnapshot = {
      dir: s.dir,
      state: s.state,
      revision: s.revision,
      history: s.historyInfo(),
      versions: s.versionsInfo(),
      // Missing image files are for the author, not the AI: it cannot bring them back, and its checks compare messages.
      diagnostics: [...s.diagnostics(), ...safeMissingDiagnostics(s), ...s.refusedSourceDiagnostics()],
      runtime: this.runtimeStatus(),
      recoveryNotes: s.recoveryNotes,
      aiBusy: this.aiBusy(),
      aiRunId: this.aiRunId(),
      assetUsage: safeUsages(s),
      missingAssets: s.missingAssets,
      conflicts: s.shownConflicts,
      savedCopies: s.savedCopies,
      keptPageModules: s.keptPageModules,
      readOnly: s.readOnly,
      themeUpdates: s.readOnly ? undefined : s.themeUpdates(),
      localState: this.localState,
      workspaceKey: this.workspaceKey ?? '',
      recentExports: this.recentExports,
      ...(this.websiteBaseline ? { unexported: this.unexported(s) } : {}),
      // Another app may be publishing a project open read-only, so nothing is said of its live site.
      ...this.shownPublishStatus(s),
      sourceSyncStatus: this.sourceSyncStatus,
      performance: this.performanceStatus(),
      saveFailure: s.saveFailure,
      ...(this.keptPage ? { keptPage: this.keptPage } : {})
    };
    timing();
    return snap;
  }

  broadcast() {
    this.sendSnapshot();
    this.live.editorChanged();
  }

  /**
   * The editor window was brought to the front again: every generated file is compared with what the app wrote there,
   * so one edited in another program while the watch was silent is named now (#2237). Costs a stat per file.
   */
  windowFocused() {
    this.lookAtGenerated();
    this.publishingSoon();
  }

  /** An AI request that held the project ended: what the file watches were told meanwhile is looked at. */
  aiEnded() {
    this.lookAfterAi();
    void this.settleRunStatuses();
  }

  /**
   * What an AI run's own syncs and source changes did to its sources' sync status (#1964), in the order they did it,
   * kept until the run ends: all of it when its History step was kept, as Sync now and Save keep theirs. Otherwise the
   * run was rolled back, or changed nothing: what changed the project (`landed`) is let go, so a sync whose entries a
   * Stop took back never says it brought them in, and so is any sync that found the project up to date after one did;
   * a failure, and an up-to-date sync before anything landed, still say how the source is.
   */
  private stagedRunStatus: Array<{ runId: string; session: ProjectSession; landed: boolean; failed: boolean; keep: () => Promise<void> }> = [];

  /** Keep what the run that just ended staged (stagedRunStatus), in the order it was staged, decided once for each run. */
  private async settleRunStatuses() {
    const staged = this.stagedRunStatus.splice(0);
    const kept = new Map<string, boolean>();
    for (const item of staged) if (!kept.has(item.runId)) kept.set(item.runId, item.session.historyInfo().entries.some((e) => e.runId === item.runId && e.applied));
    const changed = new Set<string>();
    const keep: Array<() => Promise<void>> = [];
    for (const item of staged) {
      if (kept.get(item.runId)) keep.push(item.keep);
      else if (item.landed) changed.add(item.runId);
      else if (item.failed || !changed.has(item.runId)) keep.push(item.keep);
    }
    for (const k of keep) await k().catch(() => undefined);
  }

  /**
   * Send the editor the project as it is now, as a change from the copy it was sent before (shared/project-feed.ts):
   * whole to another window than the one last sent to, and after `forgetEditorCopy`.
   */
  private sendSnapshot(): boolean {
    const snap = this.snapshot();
    if (!snap) return false;
    const w = this.getWindow();
    const to = w && !w.isDestroyed() ? w.webContents : null;
    if (this.feedTo !== to) {
      this.feed.reset();
      this.feedTo = to;
    }
    const change = this.feed.next(snap);
    try {
      this.send('project:changed', change);
    } catch (e) {
      // Never sent: the next one is whole, not a change from a copy the editor never had.
      this.feed.reset();
      throw e;
    }
    return true;
  }

  /** The editor's copy of the project is gone (its window closed, the project closed): the next one sent is whole. */
  forgetEditorCopy() {
    this.feed.reset();
  }

  /**
   * The editor holds a copy a change does not fit (it missed one): send it the whole project on project:changed. False
   * when there is none to send (no project is open).
   */
  resyncEditor(): boolean {
    this.feed.reset();
    return this.sendSnapshot();
  }

  /**
   * The project as it is now, whole, for an editor page that has just loaded: the changes sent from here on are made
   * against it. Null when no project is open.
   */
  editorFeed(): ProjectChange | null {
    const snap = this.snapshot();
    const w = this.getWindow();
    this.feed.reset();
    this.feedTo = w && !w.isDestroyed() ? w.webContents : null;
    return snap ? this.feed.next(snap) : null;
  }

  /**
   * The project as a live session's guests are given it, in the opening `opening` (shared/live/snapshot.ts): its
   * documents, with nothing of this computer in them, and whether it can be edited now. The same object while none of
   * that has changed, so guests are sent each change once.
   */
  guestSnapshot(opening: string): LiveProjectSnapshot | null {
    const s = this.session;
    if (!s || !this.workspaceKey || opening !== this.workspaceKey) return null;
    const settled = this.settled.get(s) ?? { state: s.state, revision: s.revision };
    const source = { state: settled.state, revision: settled.revision, readOnly: !!s.readOnly, aiBusy: this.aiBusy(), runtime: this.runtimeStatus().state };
    // Sample content the author keeps as it is leaves the guests' Project health too, at the same revision.
    const kept = s.samplesKept;
    const last = this.shared;
    if (last && last.state === source.state && last.revision === source.revision && last.readOnly === source.readOnly && last.aiBusy === source.aiBusy && last.runtime === source.runtime && last.kept === kept) return last.snapshot;
    // What a copy editor may change is worked out from the same documents the guests are sent, once for each.
    const copyEditable = last && last.state === source.state ? last.copyEditable : copyEditableProps(source.state);
    // Which of them are as the app bundles them, code and all: guests are sent no code to tell (#2184).
    const shipped = last && last.state === source.state ? last.shipped : shippedHashes(source.state);
    // Project health of the documents the guests are sent (#1797), which may be a revision behind this session's own.
    const diagnostics = last && last.state === source.state && last.kept === kept ? last.diagnostics : s.documentDiagnostics(source.state);
    const snapshot = liveSnapshot({ ...source, copyEditable, shipped, diagnostics } satisfies LiveSnapshotSource, [s.dir, homedir()]);
    this.shared = { ...source, copyEditable, shipped, diagnostics, kept, snapshot };
    return snapshot;
  }

  /**
   * Make a live-session collaborator's edit (#765), already checked against what collaborators may do
   * (shared/live/capabilities.ts), in the opening `opening`: through the same pipeline as the editor's own edits, in
   * turn with them, as a History step of its own that names the guest. Never code, whatever Settings allow. Refused, as
   * local edits are, while the AI is making changes or the project is read-only; and refused whole if, by the time it
   * would be saved, the guest's access has changed or it would change where a contact form sends its messages. A copy
   * editor's edit is held, as it would be saved, to what a copy editor may change (engine/copy-editor.ts).
   */
  async applyGuest(opening: string, guest: LiveGuestEdit, batch: LiveEditBatch): Promise<LiveApplyResult> {
    const session = this.session;
    const refuse = (code: RpcError['code'], message: string, recoverable: boolean): LiveApplyResult => ({ ok: false, error: { code, message, recoverable } });
    const gone = () => this.session !== session || this.workspaceKey !== opening || !!this.closing;
    if (!session || gone()) return refuse('UNAVAILABLE', 'The host’s project is not open.', true);
    if (session.readOnly) return refuse('READ_ONLY', 'The host’s project is open read-only, so it can’t be changed now.', false);
    if (this.aiBusy()) return refuse('BUSY', 'The host’s AI is making changes. Try again once it has finished.', true);
    // Whatever a guest is told, in the engine's words or the host's, names nothing of this computer.
    const shared = (error: RpcError): LiveApplyResult => ({ ok: false, error: { ...error, message: scrubHostPaths(error.message, [session.dir, homedir()]).slice(0, MAX_MESSAGE_LENGTH) } });
    let refusal: RpcError | null = null;
    // The project as the batch would leave it is the same however often the guard asks: checked once.
    let checked: { next: ProjectState; problem: { message: string; operationIndex?: number } | null } | null = null;
    const problem = (next: ProjectState) => {
      const message = guestEditProblem(session.state, next);
      if (message) return { message };
      return guest.role === 'copy-editor' ? copyEditorBatchProblem(session.state, next, batch.operations) : null;
    };
    const guard = (next: ProjectState | null) => {
      refusal =
        guest.check() ??
        (gone() ? { code: 'UNAVAILABLE', message: 'The host’s project is not open.', recoverable: true } : null) ??
        (this.aiBusy() ? { code: 'BUSY', message: 'The host’s AI is making changes. Try again once it has finished.', recoverable: true } : null);
      if (!refusal && next) {
        if (checked?.next !== next) checked = { next, problem: problem(next) };
        if (checked.problem) refusal = { code: 'PERMISSION_DENIED', message: checked.problem.message, recoverable: false, ...(checked.problem.operationIndex !== undefined ? { operationIndex: checked.problem.operationIndex } : {}) };
      }
      return refusal ? { code: 'CANCELLED' as const, message: refusal.message, recoverable: refusal.recoverable } : null;
    };
    const label = `${normalizeDisplayName(batch.label, LIVE_BATCH_LABEL_MAX) ?? 'Edit'} (${guest.displayName})`;
    const r = await session.apply(
      { operations: batch.operations, ...(batch.expectedRevision !== undefined ? { expectedRevision: batch.expectedRevision } : {}) },
      { label, source: 'user', guestName: guest.displayName, ...(guest.grantId ? { guestGrant: guest.grantId } : {}), codeAllowed: false, guard }
    );
    if (refusal) return shared(refusal);
    if (r.ok) return { ok: true, revision: r.revision, results: (r.results ?? []).map(sharedIds) };
    if (session.readOnly) return refuse('READ_ONLY', 'The host’s project is open read-only, so it can’t be changed now.', false);
    const error = r.error ?? { code: 'INTERNAL', message: 'The host could not make that edit.', recoverable: false };
    const code = (RPC_ERROR_CODES as readonly string[]).includes(error.code) ? (error.code as RpcError['code']) : 'INTERNAL';
    // The engine's words, never its details.
    return shared({ code, message: error.message, recoverable: error.recoverable });
  }

  // -------------------------------------------------------------------------
  // Pinned notes (#770)

  /** The notes of the project open in the opening `key`, while it is not closing. */
  private notesIn(key: unknown): { session: ProjectSession; store: NotesStore } | null {
    const s = typeof key === 'string' ? this.openedAs(key) : null;
    if (!s) return null;
    if (this.notesStore?.session !== s) this.notesStore = { session: s, store: new NotesStore(s.local('notes.json'), (fn) => s.whileOwner(fn)) };
    return this.notesStore;
  }

  /** The project's notes, newest first, in the opening `key`; null when that is not the project open. */
  async listNotes(key: unknown): Promise<LiveNotes | null> {
    const held = this.notesIn(key);
    if (!held) return null;
    const notes = await held.store.list().catch(() => null);
    return notes && this.notesHeld(key, held) ? { notes: [...notes], guestNotes: this.live.guestNotes } : null;
  }

  /**
   * The notes as a live session's guests read them (#2188): with where each is, in words, as the project names it now,
   * since a guest in the browser has none of the project to name it from.
   */
  private async guestNotes(key: string): Promise<GuestNotes | null> {
    const held = this.notesIn(key);
    const notes = await this.listNotes(key);
    // Named from the project the notes were read from, while it is still the one open.
    if (!notes || !held || !this.notesHeld(key, held)) return null;
    const state = held.session.state;
    const places: Record<string, string> = {};
    for (const note of notes.notes) places[note.id] = fitNotePlace(notePlaceLabel(state, note));
    return { ...notes, places };
  }

  /** Whether the notes read for an opening are still that opening's, and it is still the one open. */
  private notesHeld(key: unknown, held: { session: ProjectSession; store: NotesStore }): boolean {
    return this.notesStore === held && typeof key === 'string' && this.openedAs(key) === held.session;
  }

  /** Leave a note of the host's own, in the opening `key`. */
  addNote(key: unknown, draft: unknown): Promise<LiveNoteResult> {
    const parsed = NOTE_DRAFT_SCHEMA.safeParse(draft);
    if (!parsed.success) return Promise.resolve({ ok: false, message: 'That note cannot be left.' });
    return this.hostNoteChange(key, (s, store) => this.addNoteTo(s, store, parsed.data, { name: 'Host', role: 'host' }));
  }

  resolveNote(key: unknown, id: unknown, resolved: unknown): Promise<LiveNoteResult> {
    if (typeof id !== 'string' || !NOTE_ID_RE.test(id) || typeof resolved !== 'boolean') return Promise.resolve({ ok: false, message: 'That note cannot be found.' });
    return this.hostNoteChange(key, (_s, store) => store.resolve(id, resolved));
  }

  deleteNote(key: unknown, id: unknown): Promise<LiveNoteResult> {
    if (typeof id !== 'string' || !NOTE_ID_RE.test(id)) return Promise.resolve({ ok: false, message: 'That note cannot be found.' });
    return this.hostNoteChange(key, (_s, store) => store.delete(id));
  }

  /** A note on its page, checked against the project as it is now, then kept. */
  private addNoteTo(s: ProjectSession, store: NotesStore, draft: NoteDraft, author: { name: string; role: NoteAuthorRole }, authorize?: () => string | null): Promise<NotesChange> {
    const place = notePlace(s.state, draft);
    if (typeof place === 'string') return Promise.resolve({ ok: false, message: place });
    const note = makeNote(draft, place, author);
    if (typeof note === 'string') return Promise.resolve({ ok: false, message: note });
    return store.add(note, authorize);
  }

  /** Make a change to the notes of the opening `key`; once it is kept, the editor and the session's guests are told. */
  private async noteChange(key: string, change: (s: ProjectSession, store: NotesStore, authorize?: () => string | null) => Promise<NotesChange>, authorize?: () => string | null): Promise<NotesChange> {
    const held = this.notesIn(key);
    if (!held) return { ok: false, message: 'The project is not open.', unavailable: true };
    if (held.session.readOnly) return { ok: false, message: READ_ONLY_NOTES };
    const result = await change(held.session, held.store, authorize);
    if (result.ok && this.notesHeld(key, held)) this.notesChanged(result.notes);
    return result;
  }

  private async hostNoteChange(key: unknown, change: (s: ProjectSession, store: NotesStore) => Promise<NotesChange>): Promise<LiveNoteResult> {
    if (typeof key !== 'string') return { ok: false, message: 'The project is not open.' };
    const result = await this.noteChange(key, change);
    return result.ok ? { ok: true, notes: { notes: [...result.notes], guestNotes: this.live.guestNotes } } : result;
  }

  /** A guest's change, as the live session checked it; asked again (`check`) as its turn comes and before it is written. */
  private async guestNoteChange(key: string, check: () => RpcError | null, change: (s: ProjectSession, store: NotesStore, authorize: () => string | null) => Promise<NotesChange>): Promise<LiveNotesAnswer> {
    let refusal: RpcError | null = null;
    const authorize = () => {
      refusal = check();
      return refusal?.message ?? null;
    };
    const dir = this.session?.dir;
    const result = await this.noteChange(key, (s, store, a) => change(s, store, a!), authorize);
    if (result.ok) return { ok: true, notes: { notes: [...result.notes], guestNotes: this.live.guestNotes } };
    // What went wrong, in the words a guest acts on: its access, the project, a moment's trouble, or the note itself.
    const failed: RpcError =
      refusal ??
      (result.message === READ_ONLY_NOTES
        ? { code: 'READ_ONLY', message: result.message, recoverable: false }
        : result.unavailable
          ? { code: 'UNAVAILABLE', message: result.message, recoverable: true }
          : { code: 'INVALID_ARGUMENT', message: result.message, recoverable: false });
    // Whatever a guest is told names nothing of this computer.
    return { ok: false, error: { ...failed, message: scrubHostPaths(failed.message, dir ? [dir, homedir()] : [homedir()]).slice(0, MAX_MESSAGE_LENGTH) } };
  }

  /** History's pending note moves (#2000), made in order, one drain at a time (NoteMoves). */
  private readonly noteMoves = new NoteMoves();

  /** Make the note changes History moves over AI steps carry (#2000), for the project open in `session`. */
  private notesFollow(session: ProjectSession): Promise<void> {
    const key = this.workspaceKey;
    return this.noteMoves.drain(session, (move) => (key ? this.noteChange(key, (_s, store) => store.applyChanges(move.changes, move.direction)) : Promise.resolve({ ok: false, message: '', unavailable: true })), () => this.session === session && !!key && this.workspaceKey === key && !session.readOnly);
  }

  /** The open project's notes as an AI request reads them (#2000), newest first; null when they cannot be read. */
  async notesForAi(): Promise<LiveNote[] | null> {
    return this.workspaceKey ? ((await this.listNotes(this.workspaceKey))?.notes ?? null) : null;
  }

  /**
   * A note an AI request pins for the host (#2000), checked against the project as it is now; it is kept only with
   * the request's History step. Why not, when it cannot be one.
   */
  noteForAi(draft: { pageId: string; target: ElementRef | null; text: string }): LiveNote | string {
    const s = this.session;
    if (!s || s.readOnly) return s ? READ_ONLY_NOTES : 'The project is not open.';
    const place = notePlace(s.state, draft);
    return typeof place === 'string' ? place : makeNote(draft, place, { name: 'AI', role: 'host' });
  }

  /** The notes changed: the editor is sent them, and the live session's guests are told. */
  private notesChanged(notes: readonly LiveNote[]): void {
    this.send('notes:changed', { notes: [...notes], guestNotes: this.live.guestNotes } satisfies LiveNotes);
    this.live.notesChanged();
  }

  /** What the preview is doing; a project this app cannot generate never has one. */
  private runtimeStatus(): RuntimeState {
    const s = this.session;
    if (s && previewUnavailable(s)) return { state: 'unavailable', message: s.readOnly?.preview ?? PREVIEW_UNAVAILABLE };
    // A preview at rest starting again for a window that has just come up is starting, not paused, until a server of
    // its own speaks for it: never the one its rest is still stopping.
    if (this.resuming > 0 && !this.pendingStatus && (!this.dev || this.dev === this.stoppingDev)) return { state: 'starting' };
    return (this.dev?.status ?? this.pendingStatus ?? { state: 'idle' }) as RuntimeState;
  }

  /** Report the preview's state while no preview process speaks for it. */
  private status(s: RuntimeState) {
    this.pendingStatus = s;
    this.send('runtime:status', s);
    this.live.editorChanged();
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  private progress(p: ProgressEvent) {
    this.send('create:progress', p);
  }

  async create(opts: CreateProjectOptions): Promise<{ ok: boolean; message?: string }> {
    // Sent by the editor window: a request without a name, a folder and a starter this app offers makes nothing, and
    // changes nothing open.
    if (!createOptions(opts)) return { ok: false, message: 'The project could not be created: no name, folder or starter was given.' };
    // A project pointed at on Welcome is not the one being made: its preview stops.
    void this.dropWarm();
    // Cancel is offered from the moment Create is pressed, so it works from then on, up to the switch. A later creation
    // (the window was closed and opened again meanwhile) has its own, which this one never clears.
    const abort = new AbortController();
    this.createAbort = abort;
    const run = timed('controller.create', () => this.createProject(opts, abort), (r) => ({ ok: r?.ok ?? false }))();
    this.creations.set(run, abort);
    try {
      return await run;
    } finally {
      this.creations.delete(run);
      if (this.createAbort === abort) this.createAbort = null;
    }
  }

  get isCreating(): boolean {
    return this.creations.size > 0;
  }

  /** Call off every new project being made and wait until each has gone (quitting): nothing half made is left. */
  async stopCreating(): Promise<void> {
    for (const abort of this.creations.values()) abort.abort();
    await Promise.all([...this.creations.keys()].map((run) => run.catch(() => undefined)));
  }

  private async createProject(opts: CreateProjectOptions, abort: AbortController): Promise<{ ok: boolean; message?: string }> {
    const signal = abort.signal;
    const progress = (p: ProgressEvent) => this.progress({ ...p, attempt: opts.attempt });
    const name = opts.name.trim();
    if (!name) return { ok: false, message: 'Enter a project name.' };
    // A theme chosen in the dialog must be one this app offers, with every section the starter places, before anything is
    // written: the project would otherwise open on another theme, or stop half made.
    if (opts.themeId !== undefined && findTheme(opts.themeId)?.devOnly) return { ok: false, message: `The theme "${opts.themeId}" is a development fixture, which cannot start a project. Choose another theme.` };
    const starterOption = startersFor(opts.themeId).find((s) => s.id === opts.starter);
    // A redesign reads the project open now, as it is at this moment: it is closed when the new one opens.
    const redesignFrom = opts.redesign ? (this.session ? { state: structuredClone(this.session.state), dir: this.session.dir } : null) : null;
    if (opts.redesign && !redesignFrom) return { ok: false, message: 'Open the project to redesign first.' };
    if (app.isPackaged && starterOption?.devOnly) return { ok: false, message: `The ${starterOption.name} starter is a development fixture, which cannot start a project. Choose another starter.` };
    const themeProblem = starterProblem(opts.starter, opts.themeId);
    if (themeProblem) return { ok: false, message: themeProblem };
    const { folder, fallback } = projectFolder(name);
    let dir = join(opts.parentDir, folder);
    // A folder whose path the preview cannot run under (#1366) is refused before anything is made there: judged where
    // the project would really be, so an empty folder of its name that links elsewhere is judged by where it leads.
    const unservable = unservableLocation(dir);
    if (unservable) return { ok: false, message: unservable };
    // Told the same way whenever the folder turns out to be taken. A name with nothing a folder can keep ("🌸🌸") always
    // leads to the same folder, so then the name is what to change, and the message says how.
    const taken = () =>
      new FolderTakenError(
        fallback
          ? `“${name}” has no letters or numbers to name its folder, so it would go in ${dir}, which already exists and is not empty. Add a letter or number to the name, or choose another folder.`
          : `${dir} already exists and is not empty. Choose another name or folder.`
      );
    if (await occupied(dir)) return { ok: false, message: taken().message };
    // Asked before the new project is made, so keeping editing costs no setup, and again at the switch, for anything
    // typed meanwhile (on macOS a window reopened during setup shows the open project without this dialog).
    if (!(await this.mayLeave())) return { ok: false };
    // Cancelled before anything happened: the open project stays open.
    if (signal.aborted) return { ok: false, message: 'Canceled.' };
    // Set only once this attempt has created the folder itself: only then may it remove the folder on failure.
    let createdDir = false;
    // The top-level entries this attempt created, each named just before it is written and only if nothing else had put
    // it there: only these are its own to remove if it stops. Nothing is written before the attempt has claimed the
    // empty folder.
    const wrote = new Set<string>();
    const own = (...names: string[]) => {
      for (const n of names) if (!wrote.has(n) && !existsSync(join(dir, n))) wrote.add(n);
    };
    // The new project is built beside the one open now, which closes only once the new one is ready to show: a
    // creation that is cancelled or fails leaves the author in the project they were working on.
    let session: ProjectSession | null = null;
    // Set once this attempt starts writing the project's own documents, and once it holds the new project's lock.
    let sessionStarted = false;
    let locked = false;
    const since = this.closings;
    // Why the switch did not happen, when the new project was ready but the open one stayed (Keep editing, quitting).
    let refused: { message?: string } | null = null;
    // Set when another app took the new project over while it was set up.
    let takenOver = false;
    // Set once the open project closed for this one, and once this one was handed to the editor.
    let committed = false;
    let attached = false;
    // The website tools, when they are installed beside the project while its sample photos are encoded (below).
    let tools: StagedDependencies | null = null;
    try {
      if (signal.aborted) throw new Error('Canceled');
      progress({ step: 'files', message: 'Preparing project files…' });
      const filing = perf.span('create.files');
      await fs.mkdir(dirname(dir), { recursive: true });
      try {
        await fs.mkdir(dir);
        createdDir = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        // Another app may have made it meanwhile: never write into a folder that is no longer empty.
        if (await occupied(dir)) throw taken();
      }
      // Claim the folder before writing to it. Only one creation, in this app or another, can make its local folder,
      // so two creating into the same empty folder never write over, or clean up, each other's files.
      try {
        await fs.mkdir(join(dir, LOCAL_DIR));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw taken();
        throw e;
      }
      wrote.add(LOCAL_DIR);
      // Anything that arrived before the claim makes the folder no longer empty after all: give the claim up and leave
      // the rest untouched.
      if ((await fs.readdir(dir)).some((n) => n !== LOCAL_DIR)) throw taken();
      // One name for the folder from here on: the build tools resolve links and must agree with the session.
      dir = canonicalDir(dir);
      own(...(await fs.readdir(templateFiles())));
      await fs.cp(templateFiles(), dir, { recursive: true });
      // The package files are the template's, named for this project, made from the app's own copies and never read back
      // from the folder: what npm installs from (stageDependencies, below) is what the app wrote there.
      const pkgPath = join(dir, 'package.json');
      const pkg = JSON.parse(await fs.readFile(join(templateFiles(), 'package.json'), 'utf8'));
      pkg.name = packageNameFor(name);
      const pkgText = JSON.stringify(pkg, null, '\t') + '\n';
      await fs.writeFile(pkgPath, pkgText);
      const lockPath = join(dir, 'package-lock.json');
      const lock = JSON.parse(await fs.readFile(join(templateFiles(), 'package-lock.json'), 'utf8'));
      lock.name = pkg.name;
      if (lock.packages?.['']) lock.packages[''].name = pkg.name;
      const lockText = JSON.stringify(lock, null, '\t') + '\n';
      await fs.writeFile(lockPath, lockText);
      own('README.md');
      await fs.writeFile(join(dir, 'README.md'), projectReadme(name));
      filing();
      let settingUp: (() => void) | null = null;
      // While the sample photos are encoded, a second or more of the processor's work with the disk mostly idle, npm
      // installs the website tools from these package files outside the project; they are moved in once it is locked
      // and trusted, below. Beside durable writes alone (photos from the cache, or none) npm slows them about as much as
      // it saves, so then it runs in the project after them, as it always has.
      const stage = () => {
        // Cancelled meanwhile: nothing more is started.
        if (signal.aborted) return;
        settingUp = perf.span('create.dependencies');
        tools = stageDependencies(dir, { 'package.json': pkgText, 'package-lock.json': lockText }, signal);
      };
      const notice = starterNotice();
      const withImages = starterTakesSamples(opts.starter, opts.themeId) && opts.sampleImages;
      const state = createStarterState(opts.starter, name, withImages, opts.themeId, opts.variation);
      // The theme's sample pictures the new site shows: their records were made with it, for the files to fill in.
      const samplePack = findTheme(state.site.themeId);
      const samples = (samplePack?.media ?? []).flatMap((m) => {
        const id = sampleAssetId(samplePack!.id, m.id);
        const file = packFileInfo(samplePack!.id, m.file);
        return Object.hasOwn(state.assets.assets, id) && file ? [{ asset: { id, name: m.name, alt: m.alt }, path: file.abs }] : [];
      });
      // The package name written above is the app's: an editable export renames it after the site (#2755).
      state.manifest.generatedPackageName = pkg.name;
      // Its website's icons are drawn while the rest of it is made.
      const draft = ProjectSession.starting(dir, state);
      if (withImages) {
        const importing = perf.span('create.images');
        own('static');
        for (const { asset: a, record } of await importSamples(dir, samples, sampleCache(), stage)) {
          record.id = a.id;
          record.name = a.name;
          // A bundled sample is no file of the author's.
          delete record.originalName;
          record.altSuggestion = a.alt;
          record.description = `Sample picture from the ${samplePack?.name ?? 'theme'} theme. Replace it with your own.`;
          state.assets.assets[a.id] = record;
        }
        // A picture that could not be imported leaves no record without a file.
        for (const { asset } of samples) if (!state.assets.assets[asset.id]?.hash) delete state.assets.assets[asset.id];
        if (existsSync(notice)) {
          own('NOTICE.md');
          await fs.copyFile(notice, join(dir, 'NOTICE.md'));
        }
        importing({ images: Object.keys(state.assets.assets).length });
      }
      // A redesign: the open project's site details, collections and library carried into the new theme's site.
      if (redesignFrom) {
        const carried = carryOver(state, redesignFrom.state);
        // The carried records' own files, each a plain file of the old project's library: nothing else in its folder.
        if (carried.files.length) own('static');
        for (const rel of carried.files) {
          let from: string;
          try {
            const looked = safeJoinLooking(redesignFrom.dir, rel);
            if (!looked.st) continue;
            from = looked.abs;
          } catch {
            continue;
          }
          const to = join(dir, rel);
          await fs.mkdir(dirname(to), { recursive: true });
          await fs.copyFile(from, to, fsConstants.COPYFILE_EXCL).catch(() => undefined);
        }
        state.site.name = name;
      }
      if (signal.aborted) throw new Error('Canceled');
      own(...SESSION_ENTRIES);
      sessionStarted = true;
      session = await draft.writeNew();
      const locking = perf.span('create.lock');
      const lockErr = await session.acquireLock(INSTANCE_ID);
      locking();
      if (lockErr) {
        // Another app opened the new project first: it is that app's now, so nothing here may remove it.
        wrote.clear();
        createdDir = false;
        throw lockErr;
      }
      locked = true;
      const staged = session;
      // Taken over by another app while it is set up: the install into its folder stops at once.
      const stop = () => {
        takenOver = true;
        abort.abort();
      };
      staged.on('lock-lost', stop);
      await timed('create.trust', async () => trust(dir, await configHash(dir)))();
      progress({ step: 'dependencies', message: 'Setting up website tools…', detail: 'Installing the tools that build and preview your site.' });
      own('node_modules');
      let toolsMissing: RuntimeState | null = null;
      try {
        const setUp = (line: string) => progress({ step: 'dependencies', message: 'Setting up website tools…', detail: line.slice(0, 160) });
        const installed = tools as StagedDependencies | null;
        if (installed) await installed.adopt(setUp, { mayWrite: () => staged.stillOwner(), whileOwner: (fn) => staged.whileOwner(fn) }).finally(() => settingUp?.());
        else await timed('create.dependencies', () => prepareDependencies(dir, setUp, signal, () => staged.stillOwner(), async () => isTrusted(dir, await configHash(dir))))();
      } catch (e) {
        // The tools needed a download and the registry could not be reached (offline, say). The project itself is
        // complete and this app's, so it opens for editing, its preview saying what is missing, with Try again. A
        // cancel, a takeover or any other failure removes it as before.
        if (!(e instanceof ToolsDownloadError) || signal.aborted || takenOver || !(await staged.stillOwner()) || signal.aborted) throw e;
        toolsMissing = { state: 'error', message: friendlyError(e.message), detail: e.message };
      }
      if (signal.aborted) throw new Error('Canceled');
      // From the moment the open project starts closing, the new one is replacing it: there is nothing left to cancel.
      const way = await timed('create.makeWay', () =>
        this.makeWay(since, signal, () =>
          progress(toolsMissing ? { step: 'preview', message: 'Opening the project…', detail: 'The website tools could not be downloaded, so the preview waits until you are back online.' } : { step: 'preview', message: 'Starting preview…' })
        )
      )();
      if (!way.ok) {
        refused = way;
        throw new Error(way.message ?? 'The open project was kept.');
      }
      // Before the switch and its ownership check, so a New project opened at once already proposes this folder and the
      // write cannot outlast the lock check.
      await Promise.resolve().then(() => rememberProjectParent(opts.parentDir)).catch(() => undefined);
      committed = true;
      staged.off('lock-lost', stop);
      // Opened without its preview, nothing reads its lock again before the editor has it: read it now, since another
      // app may have taken it while the open project was closing, before the heartbeat noticed.
      if (toolsMissing && !takenOver && !(await staged.stillOwner())) takenOver = true;
      // Its lock lost while the open project was closing for it: it is not shown, but rolled back. A Cancel or a quit
      // arriving now is too late to undo the switch, which finishes.
      if (takenOver) throw new Error('Canceled');
      // The preview writes its own output into the folder.
      if (!toolsMissing) own('.svelte-kit');
      attached = true;
      // A new Business site opens with its Get started list, measured against the site as the starter made it. Once the
      // author has hidden the list it starts hidden, and Show Get started (the command menu) brings it back.
      const seed = !!starterOption?.kit;
      const hidden = seed && !!(await loadSettings().catch(() => null))?.getStartedHidden;
      const colorIds = (findTheme(staged.state.site.themeId)?.tokens ?? []).filter((t) => t.group === 'color').map((t) => t.id);
      const firstSteps = seed ? { firstSteps: { start: firstStepsStart(staged.state, colorIds), ...(hidden ? { hidden: true } : {}) } } : {};
      // The showcase's sections show their designs' defaults and the sample photos on purpose: Project health names
      // only what the author adds to it.
      const fixtures = opts.starter === 'showcase' ? { sampleFixtures: sampleFixtures(staged.state) } : {};
      await this.attach(staged, { ...firstSteps, ...fixtures }, toolsMissing);
      if (seed || opts.starter === 'showcase') {
        this.localDirty = true;
        void this.flushLocalState();
      }
      // The project is open and working: a recent-projects list that cannot be saved must not undo it.
      // Under the name it has by now: the editor shows it from the moment it is attached, and may have renamed it.
      await addRecent(dir, projectDisplayName(staged.state), staged.state.manifest.projectId).catch(() => undefined);
      progress({ step: 'done', message: 'Ready' });
      return { ok: true };
    } catch (e) {
      // An install still running beside the project stops, and its folder goes.
      await (tools as StagedDependencies | null)?.discard();
      // Keeping editing (or quitting) at the switch is no failure to explain: the dialog just makes way.
      // A handover that never reached the editor ends here, so later switches are not held up by it.
      if (committed && !attached) this.handingOver = false;
      let msg = refused ? (refused.message ?? '') : takenOver ? 'The new project’s lock was taken or removed while it was being set up, so it was not opened.' : e instanceof FolderTakenError ? e.message : friendlyError((e as Error).message);
      const note = (more: string) => (msg = msg ? `${msg} ${more}` : more);
      // Once the project's own documents are being written it may be another app's: it opened the project before this
      // attempt had the lock (a lock file this attempt never made), or took it over since (Unlock in another window).
      // Then nothing here may remove it. Otherwise the manifest goes first, so no other app can open what is left as a
      // project: under the lock when this attempt holds it, so no takeover can land between the check and the removal.
      const manifestPath = join(dir, MANIFEST_FILE);
      const dropped: { manifest: Buffer | null } = { manifest: null };
      const dropManifest = async () => {
        if (!wrote.has(MANIFEST_FILE)) return;
        dropped.manifest = await fs.readFile(manifestPath).catch(() => null);
        await fs.rm(manifestPath, { force: true });
      };
      let ours = true;
      if (sessionStarted && locked) ours = await session!.whileOwner(dropManifest).catch(() => false);
      else if (sessionStarted && (ours = !existsSync(join(dir, LOCAL_DIR, 'lock.json')))) await dropManifest().catch(() => undefined);
      // The new project closes, if it was shown; one still open from before stays open, and a new one that was never
      // shown is closed with its files below. A project that could not be closed is still open in the editor: it gets
      // its manifest back, and none of it goes.
      const closed =
        !session || this.session !== session
          ? true
          : await this.close().then(
              () => true,
              () => false
            );
      const kept = dropped.manifest;
      if (!closed && kept) await session!.whileOwner(() => atomicWrite(manifestPath, kept)).catch(() => false);
      if (!ours || !closed) {
        if (wrote.size) note(`The new project’s files were left in ${dir}.`);
        wrote.clear();
        createdDir = false;
      }
      if (!(await removeCreatedProject(dir, closed ? session : null, wrote, createdDir))) note(`Some of the new project’s files could not be removed from ${dir}.`);
      progress({ step: 'error', message: msg === 'Canceled' ? 'Project creation was canceled.' : 'The project could not be created.', detail: msg });
      return msg ? { ok: false, message: msg } : { ok: false };
    }
  }

  cancelCreate() {
    this.createAbort?.abort();
  }

  /** Whether creating a project downloads website tools, decided by the same check setup makes. */
  websiteTools(): Promise<WebsiteTools> {
    return timed('controller.websiteTools', () => starterTools(templateFiles()), (t) => ({ tools: t ?? null }))();
  }

  /**
   * Open a project folder, or a project ZIP file (#263). With no path, the author chooses one (`folder`: a folder).
   * `replaces` is the missing recent entry the author is finding this project for (#217): see addRecent.
   */
  open(dirArg?: string, opts: { folder?: boolean; replaces?: string; dropped?: boolean } = {}): Promise<OpenResult> {
    return timed('controller.open', () => this.openNow(dirArg, opts), (r) => ({ ok: r?.ok ?? false }))();
  }

  private async openNow(dirArg: string | undefined, opts: { folder?: boolean; replaces?: string; dropped?: boolean }): Promise<OpenResult> {
    // Called off from the start, so a window that goes while its picker is up never gets a ZIP file unpacked for it.
    const abort = new AbortController();
    this.openAborts.add(abort);
    // The preview started for the project pointed at on Welcome is this open's when it opens that project, and stops
    // now when it opens anything else; taken in this same turn, so no other open, and no later pointing, can have it.
    const warm = this.takeWarm(dirArg, opts);
    // Every exit is a structured result: a thrown error would reject the IPC call and leave the Welcome screen busy.
    try {
      return await this.openChosen(dirArg, opts.folder === true, abort, opts.replaces, warm, opts.dropped === true);
    } catch (e) {
      return { ok: false, message: openFailure(e, dirArg) ?? `Could not open the project: ${(e as Error).message}` };
    } finally {
      this.openAborts.delete(abort);
      // Not taken over (the open failed, asked for trust first, opened read-only, or its preview started afresh): it stops.
      if (warm && !warm.adopted) void this.endWarm(warm);
    }
  }

  private async openChosen(dirArg: string | undefined, folder: boolean, abort: AbortController, replaces?: string, warm?: WarmRuntime | null, dropped = false): Promise<OpenResult> {
    let dir = dirArg;
    if (!dir) {
      const win = this.getWindow();
      const finding = replaces === undefined ? undefined : (await loadSettings()).recents.find((r) => r.dir === replaces)?.name;
      const r = await dialog.showOpenDialog(win!, replaces === undefined ? openProjectDialog(folder) : findFolderDialog(finding));
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      dir = r.filePaths[0];
      if (basename(dir) === MANIFEST_FILE) dir = join(dir, '..');
    }
    if (await isZipFile(dir)) {
      if (replaces !== undefined) return { ok: false, message: 'Choose the folder the project is in now. A ZIP file would make a new copy of it.' };
      return this.openZip(dir, abort);
    }
    if (!existsSync(join(dir, MANIFEST_FILE))) {
      // A chosen folder that is not a project is most often one beside it: the project is named and offered (#1433).
      // A folder or file dropped on Welcome (#2406) was chosen too, by hand rather than in the picker.
      if (dirArg === undefined || dropped) return { ok: false, ...(await notAProject(dir)) };
      return { ok: false, message: projectNotFound(dir) };
    }
    // A project reached through a link (macOS: /var is /private/var) is opened by its real path. Trust is never
    // carried over from the linked name: that link could since have been pointed at a different folder.
    dir = canonicalDir(dir);
    trace('open', `asked to open ${dir}`);
    // Before anything of the project is read: its configuration is, next.
    const offloaded = await this.downloadOffloaded(dir, abort);
    if (offloaded) return offloaded;
    if (!(await isTrusted(dir, await configHash(dir)))) {
      // The trust prompt names the project, so a manifest that cannot be read (a truncated copy, say) stops here.
      const manifest = await readManifestSummary(dir);
      trace('open', `not trusted: ${manifest.ok ? 'asking to trust it' : manifest.message}`);
      if (!manifest.ok) return manifest.damaged ? this.damagedProject(dir, manifest.damaged, manifest.message) : { ok: false, message: manifest.message };
      // What it holds is said beside the warning (#2406), read without running anything.
      const [reason, summary] = await Promise.all([wasTrusted(dir).then((was): TrustRequest['reason'] => (was ? 'changed' : 'new')), trustSummary(dir)]);
      return { ok: false, needsTrust: { dir, name: manifest.name, reason, summary } };
    }
    return this.openTrusted(dir, { replaces, warm });
  }

  /**
   * Open a project ZIP file (#263). A website export, or any other ZIP file, is explained instead. For an editable
   * project the author chooses where the working copy goes; it is unpacked into a new folder there (never into one that
   * exists) and then asks for trust like any project from another computer. The ZIP file is only read, and calling
   * off the folder picker or the unpacking leaves nothing behind. One is opened at a time: another waits until it is
   * done, so the unpacking dialog only ever describes one.
   */
  private openZip(file: string, abort: AbortController): Promise<OpenResult> {
    const run = this.zipOpens.then(() => this.openZipNow(file, abort));
    this.zipOpens = run.catch(() => undefined);
    return run;
  }

  private async openZipNow(file: string, abort: AbortController): Promise<OpenResult> {
    if (abort.signal.aborted) return { ok: false };
    let project: Awaited<ReturnType<typeof readProjectZip>>;
    try {
      project = await readProjectZip(file);
    } catch (e) {
      if (e instanceof ZipError) return { ok: false, message: e.message };
      if (actionable(e) === 'denied') return { ok: false, message: `SiteOrigin Builder does not have permission to read ${basename(file)}. Copy it into your projects folder (${defaultProjectsFolder()}), then open the copy.` };
      return { ok: false, message: `Could not read the ZIP file: ${(e as Error).message}` };
    }
    // Its window went while the ZIP file was read: no picker is shown over whatever replaced it.
    if (abort.signal.aborted) return { ok: false };
    if (project.kind === 'website') return { ok: false, message: WEBSITE_ZIP };
    if (project.kind !== 'project') return { ok: false, message: NOT_A_PROJECT_ZIP };
    const name = project.name || basename(file).replace(/\.zip$/i, '');
    const r = await dialog.showOpenDialog(this.getWindow()!, {
      title: `Choose where to save ${name}`,
      message: `A new folder for ${name} is made in the folder you choose. The ZIP file is not changed.`,
      defaultPath: existsSync(defaultProjectsFolder()) ? defaultProjectsFolder() : app.getPath('home'),
      buttonLabel: 'Save here',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0] || this.quitting || abort.signal.aborted) return { ok: false };
    // Resolved first: a link or shortcut chosen as the folder must not lead into the open project (whose preview runs).
    const parent = canonicalDir(r.filePaths[0]);
    if (this.session && isInside(this.session.dir, parent)) return { ok: false, message: 'Choose a location outside the open project’s folder.' };
    // Nothing is unpacked where the preview could not run (#1366).
    const unservable = unservableLocation(parent);
    if (unservable) return { ok: false, message: unservable };
    // A trust given to an earlier folder of the same name (since deleted) never carries over to this one.
    const slug = slugify(name) || 'website';
    // The dialog names the folder it will be in, a number added already when a folder by its name is there.
    const folder = expectedFolder(parent, slug);
    // The dialog counts the files as they are written, a few times a second at most.
    let sent = 0;
    const progress = (done: number, total: number) => {
      const now = Date.now();
      if (done !== 0 && done !== total && now - sent < 150) return;
      sent = now;
      this.send('projects:unpacking', { name, dir: parent, folder, done, total } satisfies Unpacking);
    };
    const run = unpackProject(file, project, parent, slug, { signal: abort.signal, beforePublish: (dir) => untrust(canonicalDir(dir)), onProgress: progress, handover: true });
    // Quitting calls it off and waits for it, as for a new project being made.
    this.creations.set(run, abort);
    this.unpacking = abort;
    progress(0, filesToWrite(project.entries, project.root));
    let dir: string;
    try {
      dir = await run;
    } catch (e) {
      // A damaged file, or files a cancelled unpacking could not remove, are explained; a cancel alone is not.
      if (e instanceof ZipError) return { ok: false, message: e.message };
      if (abort.signal.aborted) return { ok: false };
      const cause = actionable(e);
      if (cause === 'full') return { ok: false, message: `There is not enough space to unpack ${name} in ${parent}. Free up some space, or open the ZIP file again and choose a folder on another drive.` };
      if (cause === 'denied') return { ok: false, message: `SiteOrigin Builder does not have permission to write to ${parent}. Open the ZIP file again and choose another folder, such as your projects folder (${defaultProjectsFolder()}).` };
      return { ok: false, message: `Could not unpack ${name} into ${parent}: ${(e as Error).message}` };
    } finally {
      this.creations.delete(run);
      if (this.unpacking === abort) this.unpacking = null;
      this.send('projects:unpacking', null);
    }
    const unpacked = canonicalDir(dir);
    return { ok: false, needsTrust: { dir: unpacked, name, reason: 'unpacked', summary: await trustSummary(unpacked) } };
  }

  /** The unpacking dialog's Cancel: call off the ZIP file being unpacked (any other open waiting goes on). */
  cancelUnpacking() {
    this.unpacking?.abort();
  }

  /** The downloading dialog's Cancel: call off the open whose files download `id` is (#3413), if it still is. */
  cancelDownload(id: number) {
    if (this.downloading?.id === id) this.downloading.abort.abort();
  }

  /**
   * Download the files of the project in `dir` a cloud drive left in the cloud only (#3413), before anything of it is
   * read: many at once, in seconds, where the open's reads would download them one after another, for minutes. The
   * dialog counts them (`projects:downloading`), and its Cancel calls the open off. Null when the open goes on, with
   * nothing to download or all of it down; otherwise what the open answers.
   */
  private async downloadOffloaded(dir: string, abort: AbortController): Promise<OpenResult | null> {
    const began = Date.now();
    // The dialog is this download's from its first count; one that began since takes it over, and only the download
    // it shows ever takes it away. Counts are sent a few times a second at most, as unpacking's are, but a change in
    // the total (more found by a second look) and the last of a look always go.
    const mine = { id: ++this.downloads, abort };
    let sent = 0;
    let found = 0;
    const progress = (done: number, total: number) => {
      const more = total !== found;
      if (more) trace('open', `${total - found} ${total - found === 1 ? 'file is' : 'files are'} in the cloud only: downloading ${found ? 'them too' : 'them first'}`);
      if (!found) this.downloading = mine;
      found = total;
      const now = Date.now();
      if (this.downloading !== mine || (!more && done !== total && now - sent < 150)) return;
      sent = now;
      this.send('projects:downloading', { id: mine.id, name: basename(dir), dir, done, total } satisfies Downloading);
    };
    let r: Awaited<ReturnType<typeof downloadCloudOnly>>;
    try {
      r = await downloadCloudOnly(dir, { signal: abort.signal, onProgress: progress });
    } finally {
      if (this.downloading === mine) {
        this.downloading = null;
        this.send('projects:downloading', null);
      }
    }
    if (r.state === 'none') return null;
    if (r.state === 'unanswered') {
      trace('open', `the look for files in the cloud only stopped answering after ${Date.now() - began}ms`);
      return { ok: false, message: inFolder('SiteOrigin Builder couldn’t check whether this project’s files are on this Mac: its folder stopped responding, as it does when a cloud drive can’t be reached. Check that this Mac is connected to the internet, then open the project again', dir) };
    }
    if (r.state === 'cancelled') {
      trace('open', `downloading called off after ${Date.now() - began}ms`);
      return { ok: false };
    }
    if (r.state === 'failed') {
      trace('open', `downloading failed after ${Date.now() - began}ms, ${r.done} of ${r.total} down: ${relative(dir, r.file)} could not be downloaded`);
      return { ok: false, message: inFolder('Some of this project’s files are stored only in the cloud, and they could not be downloaded. Check that this Mac is connected to the internet, then open the project again', dir) };
    }
    trace('open', `downloaded ${r.total} ${r.total === 1 ? 'file' : 'files'} in ${Date.now() - began}ms`);
    return null;
  }

  /** Its window went: call off every project ZIP file being opened. Before a copy is in place, what it wrote is removed. */
  cancelOpen() {
    for (const abort of this.openAborts) abort.abort();
  }

  /** A project one of whose files could not be read: `message`, and what the author can do about it (DamagedProject). */
  private async damagedProject(dir: string, damaged: DamagedFile, message: string): Promise<OpenResult> {
    // The file is revealed where it is the project's own; one that is missing, or a link leading out, shows the manifest.
    let reveal = join(dir, MANIFEST_FILE);
    try {
      const file = safeJoin(dir, damaged.file);
      if (existsSync(file)) reveal = file;
    } catch {
      /* The manifest stands for the folder. */
    }
    this.damagedReveals.set(reveal, canonicalDir(dir));
    const recents = await loadSettings().then((s) => s.recents, () => []);
    // The entry as it is listed: by this folder, or by a link that leads to it.
    const listed = recents.find((r) => r.dir === dir) ?? recents.find((r) => existsSync(r.dir) && canonicalDir(r.dir) === dir);
    return { ok: false, message, damaged: { dir, reason: damaged.reason, reveal, ...(listed ? { recent: listed.dir } : {}) } };
  }

  async trustAndOpen(opened: string, opts: { replaces?: string } = {}): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    // Its window going calls off a download of the project's files, as for any open.
    const abort = new AbortController();
    this.openAborts.add(abort);
    try {
      const dir = canonicalDir(opened);
      trace('open', `trusted and opening ${dir}`);
      // Again: a cloud drive may have left files in the cloud only while the trust prompt was up (or it was never asked).
      const offloaded = await this.downloadOffloaded(dir, abort);
      if (offloaded) return offloaded;
      await trust(dir, await configHash(dir));
      return await this.openTrusted(dir, { replaces: opts.replaces });
    } catch (e) {
      return { ok: false, message: openFailure(e, opened) ?? `Could not open the project: ${(e as Error).message}` };
    } finally {
      this.openAborts.delete(abort);
    }
  }

  private async openTrusted(dir: string, opts: { force?: boolean | string; replaces?: string; warm?: WarmRuntime | null } = {}): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    // Opening the folder that is open now (an unlock, say) reopens it: this app holds a folder's lock only once, so it
    // is left (what is being typed in it saved first) and closed before it opens again.
    if (this.session?.dir === dir) {
      // Its manifest is read first, so a damaged one is explained with the project still open.
      const manifest = await readManifestSummary(dir);
      if (!manifest.ok) return manifest.damaged ? this.damagedProject(dir, manifest.damaged, manifest.message) : { ok: false, message: manifest.message };
      if (!(await this.mayLeave())) return { ok: false };
      await this.close();
    }
    // Any other project opens beside the one open now, which stays open, locked and previewing until the replacement
    // has opened: one that cannot be read leaves the author where they were.
    const since = this.closings;
    // Opened from Welcome, the editor is given the project as soon as its documents are read and sound (attach, `shown`),
    // and its publication waits for that: generating and checking the website's files holds the main process for a
    // while. A project replacing another one (or another computer's shown as a guest) opens whole first, as before: its
    // handover (what is being typed saved, Keep editing, the close) comes after, and the new preview's start before it.
    let shown: () => void = () => {};
    const gate = new Promise<void>((r) => (shown = r));
    let ready!: (s: ProjectSession) => void;
    const readied = new Promise<{ session: ProjectSession; shownEarly: boolean }>((r) => (ready = (session) => r({ session, shownEarly: true })));
    const early = !this.session && !this.remote.active;
    const began = Date.now();
    trace('open', `reading ${dir}${this.session ? ` (beside ${this.session.dir}, which stays open until it has opened)` : ''}`);
    // The picture kept from the project's last opening is checked against its files while they are read (#1766), and
    // the editor decodes it meanwhile, however the opening was asked for (a card fetched it already).
    if (this.kept && !this.remote.active) {
      void this.kept.check(dir, 3000);
      this.send('projects:opening', dir);
    }
    // A lock being taken in this folder for a warm start called off meanwhile is let go first, so this open never finds
    // it half written (and takes it for another app's).
    await this.leasings.get(dir);
    // A preview started for this project when it was pointed at is opened with the session holding its lock, so the lock
    // stays this app's from then until the project closes, and the opening's preview takes its server over.
    const warm = opts.warm && !opts.warm.ended && opts.warm.dir === dir && opts.warm.lease?.dir === dir ? opts.warm : null;
    if (warm) warm.handed = true;
    const preview = {
      start: (s: ProjectSession) => this.prepareRuntime(s, warm),
      // An opening that fails stops whatever preview it had, the one started when it was pointed at too, before its lock goes.
      stop: async (s: ProjectSession) => {
        await this.dropEarly(s);
        if (warm && !warm.adopted && warm.lease === s) await this.endWarm(warm);
      }
    };
    const opening = ProjectSession.open(dir, INSTANCE_ID, { force: opts.force, preview, sweepLater: true, ...(warm?.lease ? { lease: warm.lease } : {}), ...(early ? { shown: (s: ProjectSession) => (ready(s), gate) } : {}) });
    let session: ProjectSession;
    try {
      const first = await Promise.race([readied, opening.then((s) => ({ session: s, shownEarly: false }))]);
      session = first.session;
      trace('open', `read in ${Date.now() - began}ms: revision ${typeof session.revision === 'number' ? session.revision : '?'}${session.readOnly ? ', read-only' : ''}, ${first.shownEarly ? 'shown before its publication' : 'opened whole'}`);
      if (first.shownEarly)
        void opening.then(
          () => trace('open', `publication done ${Date.now() - began}ms after the open began`),
          (e: unknown) => trace('open', `publication failed after ${Date.now() - began}ms: ${traced(e)}`)
        );
      // Shown before its publication: the preview waits for it (startRuntimeWork), the editor is told what it found.
      if (first.shownEarly) {
        this.publications.set(session, opening.then(() => undefined, () => undefined));
        void this.afterPublication(session, opening).catch(() => undefined);
      }
    } catch (e) {
      trace('open', `could not be read after ${Date.now() - began}ms: ${(e as Error)?.constructor?.name ?? 'Error'}: ${traced(e)}`);
      // A project another app is editing, or whose theme is not here, opens for inspection instead (spec 16.6, 18.1).
      const locked = e instanceof ProjectLockedError;
      if (locked || e instanceof ThemeUnavailableError) {
        try {
          session = await ProjectSession.openReadOnly(dir, {
            reason: locked
              ? `${e.message} It is open read-only here. If that app is no longer running, unlock the project to edit it.`
              : `${e.message} It is open read-only.`,
            canUnlock: locked,
            lockToken: locked ? e.owner.token : undefined,
            ...(e instanceof ThemeUnavailableError ? { preview: `${e.message} The preview needs it too.` } : {})
          });
        } catch (again) {
          // Behind another app's lock, a damaged file is what really stops the project opening.
          if (locked && again instanceof ProjectFormatError && again.damaged) return this.damagedProject(dir, again.damaged, inFolder(again.message, dir));
          return { ok: false, message: inFolder(e.message, dir) };
        }
      } else if (e instanceof ProjectFormatError) return e.damaged ? this.damagedProject(dir, e.damaged, inFolder(e.message, dir)) : { ok: false, message: inFolder(e.message, dir) };
      else return { ok: false, message: openFailure(e, dir) ?? inFolder(`Could not open the project: ${(e as Error).message}`, dir) };
    }
    // Until attach takes it over, anything that ends this opening lets its publication go on (it waits under the lock).
    let handed = false;
    try {
      // Workspace layout and recents are conveniences: a broken file or a failed save never blocks opening.
      let workspace: LocalWorkspaceState = {};
      try {
        // Only an object is saved state: anything else in the file (`null`, a list) is read as none.
        const saved: unknown = JSON.parse((await readIfExists(session.local('workspace.json'))) ?? '{}');
        if (saved && typeof saved === 'object' && !Array.isArray(saved)) workspace = saved as LocalWorkspaceState;
      } catch {
        workspace = {};
      }
      // How its sources last synced (#1859), read now so its first snapshot says so.
      const read = await readSourceSyncStatus(session.local(SOURCE_SYNC_FILE));
      if (read.unread) this.syncStatusUnread.add(session);
      const syncStatus = read.statuses;
      // And its exports from this computer (#2137), so its first snapshot lists them and says what changed since.
      const kept = await readExportHistory(session.local(EXPORT_HISTORY_FILE));
      if (kept.unread) this.exportHistoryUnread.add(session);
      const way = await this.makeWay(since).catch((e: Error) => ({ ok: false, message: `The open project could not be closed: ${e.message}` }));
      trace('open', way.ok ? 'attaching' : `not attached: ${way.message ?? 'the project open now stays'}`);
      if (!way.ok) {
        shown();
        await this.dropEarly(session);
        await session.close().catch(() => undefined);
        return way;
      }
      handed = true;
      this.attachOpened(session, workspace, shown, syncStatus, kept.history);
    } finally {
      if (!handed) shown();
    }
    // Only an opening that is listed takes over a missing entry: one open read-only leaves the list as it was.
    if (!session.readOnly) await addRecent(dir, projectDisplayName(session.state), session.state.manifest.projectId, opts.replaces).catch(() => undefined);
    trace('open', `answered ok ${Date.now() - began}ms after the open began`);
    return { ok: true };
  }

  /** Attach a session opened by openTrusted, closing it again, and saying so, should that fail. */
  private attachOpened(session: ProjectSession, workspace: LocalWorkspaceState, shown: () => void, syncStatus: Record<string, SourceSyncStatus>, history?: ExportHistory) {
    // Attached in the same turn as the switch (attach makes it the open project before it waits on anything), so no
    // other switch can come between the two.
    void this.attach(session, workspace, null, shown, syncStatus, history).catch(async (e) => {
      trace('open', `attaching failed: ${traced(e)}`);
      await this.dropEarly(session);
      if (this.session === session) await this.close();
      else await session.close();
      this.send('runtime:status', { state: 'error', message: `The project could not be opened: ${(e as Error).message}` });
    });
  }

  /** Take over a project another app holds (the user confirmed it is not running) and reopen it for editing. */
  async unlock(): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    const s = this.session;
    if (!s?.readOnly?.canUnlock) return { ok: false, message: 'This project is not locked.' };
    // Reopening closes this read-only session: a page being added in it is settled (or kept) first (see openTrusted).
    // Only the owner the user was shown is displaced: if another app took the project since, it is shown instead.
    return this.openTrusted(s.dir, { force: s.readOnly.lockToken ?? NO_LOCK });
  }

  /**
   * Turn Content mode (#2403) on or off for the project `opening` names, never another opened since. A guardrail the
   * author can always take off: unlocking needs no more than asking.
   */
  async setEditingMode(opening: unknown, mode: unknown): Promise<{ ok: boolean; message?: string }> {
    const s = this.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey) return { ok: false, message: 'The project was closed, so nothing was changed.' };
    if (mode !== 'full' && mode !== 'content') return { ok: false, message: 'That editing mode is not one a project can have.' };
    const r = await s.setEditingMode(mode);
    return r.ok ? { ok: true } : { ok: false, message: r.error?.message ?? 'Content mode could not be changed.' };
  }

  /** Turn on or off updating the live site when publishing posts (#3069) for the project `opening` names, never another opened since. */
  async setPublishPostsLive(opening: unknown, on: unknown): Promise<{ ok: boolean; message?: string }> {
    const s = this.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey) return { ok: false, message: 'The project was closed, so nothing was changed.' };
    if (typeof on !== 'boolean') return { ok: false, message: 'That setting can only be on or off.' };
    const r = await s.setPublishPostsLive(on);
    return r.ok ? { ok: true } : { ok: false, message: r.error?.message ?? 'The setting could not be changed.' };
  }

  /** Both versions of a file in conflict, for the author to compare before choosing. */
  async compareConflict(path: string): Promise<{ ok: boolean; builder?: FileText; disk?: FileText; attempted?: FileText; message?: string }> {
    const s = this.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    return s.compareConflict(path);
  }

  /** What a saved copy of a conflict version holds. */
  async readSavedCopy(id: string): Promise<{ ok: boolean; content?: FileText; message?: string }> {
    const s = this.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    return s.readSavedCopy(id);
  }

  /** Take a saved copy off the list; its file stays in the recovery folder. */
  async dismissSavedCopy(id: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    const r = await s.dismissSavedCopy(id);
    if (r.ok && this.session === s) this.broadcast();
    return r;
  }

  /** Put a saved copy taken off the list back on it (Undo). */
  async restoreSavedCopy(id: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    const r = await s.restoreSavedCopy(id);
    if (r.ok && this.session === s) this.broadcast();
    return r;
  }

  /** Read the project documents from disk now, as the file watcher does (an edit was refused because its file changed). */
  async reloadFromDisk(): Promise<{ ok: boolean; message?: string }> {
    const s = this.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    // As the watcher does: the AI's changes are on their way, and its request reads the files when it ends.
    if (this.aiBusy()) return { ok: false, message: 'Busy' };
    return s.reloadFromDisk();
  }

  /**
   * Settle a file conflict: keep the version changed outside the app, restore SiteOrigin Builder's version, (a design's
   * own file) convert the edited file into a code component, which needs Developer mode as all code does, or (a code
   * component's file deleted outside the app) remove the component with its placements.
   */
  async resolveConflict(path: string, choice: ConflictChoice, opts?: { expect?: unknown; opening?: unknown }): Promise<{ ok: boolean; message?: string; definitionId?: string; saved?: SavedCopy['side'][] }> {
    const s = this.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    // Which versions settling it kept under Saved copies, so the dialog says only what is there.
    const listed = new Set(s.savedCopies.map((c) => c.id));
    const r = await this.resolveConflictIn(s, path, choice, opts);
    return r.ok ? { ...r, saved: s.savedCopies.filter((c) => !listed.has(c.id) && c.path === path).map((c) => c.side) } : r;
  }

  private async resolveConflictIn(s: ProjectSession, path: string, choice: ConflictChoice, opts?: { expect?: unknown; opening?: unknown }): Promise<{ ok: boolean; message?: string; definitionId?: string }> {
    if (this.aiBusy()) return { ok: false, message: 'Wait for the AI to finish first.' };
    // Only an exact choice is acted on: a missing or mistyped one must never overwrite a file.
    if (typeof path !== 'string' || (choice !== 'keep' && choice !== 'restore' && choice !== 'convert' && choice !== 'remove')) return { ok: false, message: 'Choose which version to keep.' };
    // A removal is made in the opening of the project it was asked in, never another one opened at the same folder since.
    if (choice === 'remove' && opts?.opening !== undefined && opts.opening !== this.workspaceKey) return { ok: false, message: 'The project was closed before this could be settled.' };
    if (choice !== 'convert') return s.resolveConflict(path, choice);
    const expect = opts?.expect;
    if (expect !== undefined && (typeof expect !== 'string' || !/^[0-9a-f]{64}$/.test(expect))) return { ok: false, message: 'Choose which version to keep.' };
    // Made in the opening of the project it was asked in, never another one opened at the same folder since.
    const closed = { ok: false, message: 'The project was closed before this could be settled.' };
    if (opts?.opening !== undefined && opts.opening !== this.workspaceKey) return closed;
    const codeAllowed = (await loadSettings()).settings.developerMode === true;
    if (this.session !== s || this.closing || (opts?.opening !== undefined && opts.opening !== this.workspaceKey)) return closed;
    return s.resolveConflict(path, 'convert', { expect, codeAllowed });
  }

  /**
   * Make `session` the open project, with its own workspace state installed in the same step. With `runtimeError` the
   * preview is not started: the project opens showing that error, and Try again starts it.
   */
  private async attach(session: ProjectSession, workspace: LocalWorkspaceState, runtimeError: RuntimeState | null = null, shown?: () => void, syncStatus: Record<string, SourceSyncStatus> = {}, history?: ExportHistory) {
    const attaching = perf.span('controller.attach');
    try {
      await this.attachShown(session, workspace, runtimeError, syncStatus, history);
    } finally {
      // The opening's publication goes on once the editor has the project, or once attaching has failed.
      shown?.();
    }
    attaching({ revision: session.revision });
    trace('open', `attached as ${this.workspaceKey}${runtimeError ? `, with the preview's error: ${runtimeError.state}` : ', starting the preview'}`);
    try {
      if (runtimeError) this.send('runtime:status', runtimeError);
      else await this.startRuntime();
    } finally {
      // A cloud drive's conflict copies of what the app generates (#3438), removed once the preview has started (or
      // could not), so neither the open nor the start waits on the disk for them. Never in a project only inspected, and
      // none once it is closed or taken over.
      const editing = () => this.session === session && !session.readOnly;
      if (editing()) void removeConflictCopies(session.dir, { stillOpen: editing });
    }
  }

  /** attach, up to the editor's first snapshot of the project. */
  private async attachShown(session: ProjectSession, workspace: LocalWorkspaceState, runtimeError: RuntimeState | null, syncStatus: Record<string, SourceSyncStatus> = {}, history?: ExportHistory) {
    // The handover that closed the open project for this one ends here, as this one becomes the open project.
    this.handingOver = false;
    // A new opening lists only its own exports, even if an earlier one was never closed.
    this.endExports();
    this.copiesFailed.clear();
    this.session = session;
    this.sourceSyncStatus = syncStatus;
    // Its exports from this computer, kept by earlier openings: their folders and ZIP files can be shown again.
    this.recentExports = history?.exports ?? [];
    this.websiteBaseline = history?.website ?? null;
    for (const e of this.recentExports) this.exportPaths.add(e.path);
    if (this.websiteBaseline) this.exportPaths.add(this.websiteBaseline.path);
    void this.readEndpoints(session);
    // Where it publishes to, read beside the opening: the editor is sent it once known.
    void this.refreshPublishing(session);
    this.syncStatusOf = { session: new WeakRef(session), statuses: syncStatus };
    this.keptPage = null;
    // In place before the first snapshot, so the editor opens with it.
    if (runtimeError) this.pendingStatus = runtimeError;
    this.localState = workspace;
    this.locatedChecks.clear();
    this.localDirty = false;
    session.keepSamples(workspace.keptSampleContent, workspace.sampleFixtures);
    // A live session belongs to the opening it was started in, never the next one (closing has already ended it).
    if (this.live.running) void this.live.end();
    // A project of this computer's is open now: the editor shows it, not another computer's (#766).
    this.remote.leave();
    this.workspaceKey = `${session.dir}#${++this.openings}`;
    // Another opening: the editor is sent it whole, never as a change from the project before.
    this.forgetEditorCopy();
    // Its preview is its own: one the project before left at rest is never started for it.
    this.previewRest = 'none';
    this.onOpeningChange?.();
    // Another app took the project over and edits its folder now: stop the preview running there at once (and any
    // install into it), then start it again from a private copy.
    session.on('lock-lost', () => {
      if (this.session !== session) return;
      // The project's tests ran in its folder, which is another app's now.
      void this.stopProjectChecks();
      this.prepareAbort?.abort();
      // Its publication is another app's to publish now.
      this.gitPublishRun?.abort();
      // A private copy's preview goes on only where there is still a project to copy.
      if (!this.stage || previewUnavailable(session)) void this.dev?.stop();
      void this.startRuntime().catch(() => undefined);
    });
    // A save's files reach the preview as one update (#735). A preview of a private copy holds while the copy is
    // brought up to date instead (syncStage). Until the server started while the project opened is taken over or
    // stopped, what lands counts against it, as the opening's own publication does (usableEarly).
    const opened = this.early?.session === session ? session.previewHold : null;
    // Every save is counted until its files have landed, whichever server holds its updates, or none (the preview at
    // rest, failed or stopped, or the one holding it stopped since): a server started meanwhile waits for it rather
    // than read it part way through (startRuntimeChecked).
    session.previewHold = async () => {
      this.savesLanding++;
      let done = false;
      const landed = () => {
        if (done) return;
        done = true;
        if (--this.savesLanding === 0) for (const wake of this.landingIdle.splice(0)) wake();
      };
      let release: ((files: string[]) => void) | null;
      try {
        if (opened && this.early?.session === session) release = await opened();
        else {
          const dev = this.session === session && !this.stage ? this.dev : null;
          release = dev ? await dev.hold() : null;
        }
      } catch (e) {
        landed();
        throw e;
      }
      return (files) => {
        try {
          release?.(files);
        } finally {
          landed();
        }
      };
    };
    // The Recent projects entry follows a rename as soon as it is made, and an undo of one, or one made outside. A
    // working copy keeps its own name through them (#176).
    let listedName = projectDisplayName(session.state);
    this.settled.set(session, { state: session.state, revision: session.revision });
    session.on('changed', (ev) => {
      this.settled.set(session, { state: session.state, revision: session.revision });
      // The page kept from the last opening is not the page once anything it is made from has changed (#1766): an
      // edit, or files alone (a restored version's pictures, a change made outside the app).
      if (this.keptPage && (session.revision !== this.keptRevision || ev.changedDocs.length || ev.changedFiles.length)) this.keptPage = null;
      // An export's record of the addresses it delivered changes nothing the website downloads.
      if (!(ev.changedDocs.length === 1 && ev.changedDocs[0] === PUBLISHED_FILE && !ev.changedFiles.length)) this.changeEpochs.set(session, (this.changeEpochs.get(session) ?? 0) + 1);
      if (!session.readOnly && projectDisplayName(session.state) !== listedName) {
        listedName = projectDisplayName(session.state);
        void renameRecent(session.dir, listedName).catch(() => undefined);
      }
      this.filesChangedAt = Date.now();
      if (this.stage) this.syncStage(session);
      else this.notifyPreview(ev.revision);
      this.broadcast();
      // An import, a relink, an undo or an outside edit of the library may name files that are, or are not, there.
      if (ev.changedDocs.includes('siteorigin/assets.json')) void this.checkAssetFiles(session);
      // Images still waiting for their copies are made once the project can take them (after a conflict is settled, say).
      this.copyPending(session);
    });
    // The pinned notes AI turns changed follow their History steps (#2000); a move a crash cut short is finished now.
    session.on('notes', () => void this.notesFollow(session));
    if (!session.readOnly && (session.notesPending().length || session.notesPendingUnreadable().length)) void this.notesFollow(session);
    // An AI turn that changed components has them pictured before and after it (#3466), in the opening it was made in.
    session.on('ai-turn', (turn: AiTurnCommitted) => {
      if (this.session === session && this.workspaceKey) this.turnCaptures.add(this.workspaceKey, turn);
    });
    session.on('history', () => {
      this.broadcast();
      // An AI request that ended lets the copies it held off be given (ProjectSession.fillCopies waits for it).
      this.copyPending(session);
    });
    // A save that failed shows in the editor's save indicator at once, though the project's revision did not move.
    session.on('save-failed', () => {
      if (this.session === session) this.broadcast();
    });
    // An outside edit of a code component refused for its errors, or one no longer refused, is told at once (#1533).
    session.on('refused-sources', () => {
      if (this.session === session) this.broadcast();
    });
    // An AI request's endpoint files taken back or put back with its step (#1974): the preview's server reads changed
    // variable declarations only as it starts. The endpoints themselves reach it as any edit does.
    session.on('run-files', (paths: string[]) => {
      if (this.session === session && paths.some((p) => p === ENV_NAMES_FILE || p === ENV_DECLARATIONS_FILE)) this.restartForEnvironment(session);
    });
    await this.onSessionOpened?.(session);
    // Watching starts before the first look, so a file removed while it runs is seen too.
    this.watchExternalChanges(session);
    // Icons a save stopped waiting for before this app held the project's lock (a new project's) are published now.
    void session.refreshSiteIcons().catch(() => null);
    // Copies a quit or a crash left unmade (#979).
    this.copyPending(session);
    // A project that has never had a version saved gets its starting version (#1156): queued now, ahead of any edit the
    // editor can send once it has this snapshot, and after the opening's own publication, which holds the queue.
    if (!session.readOnly) this.startingVersion = session.recordStartingVersion().catch(() => false);
    // The page kept from the project's last opening stands in for its first page while the preview starts (#1766): only
    // when its check is done by now and found the files it was made from, the project is held as they are, and a
    // preview is coming.
    const [revision, epoch] = [session.revision, this.changeEpochs.get(session) ?? 0];
    const kept = this.kept ? await this.kept.taken(session.dir, this.hashesOf(session), session.heldDocs) : null;
    if (this.session === session) {
      // Nothing changed while it was taken (a document read in meanwhile): it is the page of the revision it was taken at.
      const still = session.revision === revision && (this.changeEpochs.get(session) ?? 0) === epoch;
      this.keptPage = kept && still && !runtimeError && !session.readOnly && session.heldAsOnDisk ? kept : null;
      this.keptRevision = revision;
      // Its files looked at once more, now the project is open: one changed since the check (a moment ago) takes the
      // picture away again before the page has a chance to arrive.
      const shown = this.keptPage;
      if (shown && this.kept)
        void this.kept.confirm(session.dir, shown.token, session.settleMs).then((still) => {
          if (still || this.keptPage !== shown || this.session !== session) return;
          this.keptPage = null;
          this.broadcast();
        });
    }
    this.broadcast();
    // Project health lists missing image files a moment after the project shows: the look at every original and copy
    // in the library is not waited for.
    void this.firstAssetCheck(session);
  }

  /** The open project's starting version being saved, if one is (see attachShown): whether it was. */
  startingVersion: Promise<boolean> | null = null;

  /** The opening's look for missing image files, shown once it finds any. */
  private async firstAssetCheck(session: ProjectSession): Promise<void> {
    const assetCheck = perf.span('controller.assetCheck');
    const changed = await session.refreshAssetFiles().catch(() => false);
    assetCheck();
    if (changed && this.session === session) this.broadcast();
  }

  /** The publications of openings shown before them (openTrusted), each settled once it is done, never rejected. */
  private publications = new WeakMap<ProjectSession, Promise<void>>();

  /**
   * Once the publication of an opening shown before it is done: what it found in the generated files (conflicts) shown,
   * or, should the opening itself fail after all, the project closed.
   */
  private async afterPublication(session: ProjectSession, opening: Promise<ProjectSession>): Promise<void> {
    const before = JSON.stringify(session.shownConflicts);
    try {
      await opening;
    } catch (e) {
      await this.dropEarly(session);
      if (this.session === session) await this.close().catch(() => undefined);
      else await session.close().catch(() => undefined);
      this.send('runtime:status', { state: 'error', message: `The project could not be opened: ${(e as Error).message}` });
      return;
    }
    if (this.session !== session || this.closing) return;
    if (JSON.stringify(session.shownConflicts) !== before) this.broadcast();
    // A folder the watch could not be put on when the project was attached (src/lib/siteorigin, static/), made since by
    // the publication: watched now, with a full look taken soon (what the watches being replaced were about to look at
    // goes with them), and the library's files looked at again.
    if ([...this.unwatched].some((rel) => existsSync(join(session.dir, rel)))) {
      this.watchExternalChanges(session, { owed: true, look: true });
      void this.checkAssetFiles(session);
    }
  }

  private runtimeQueue: Promise<unknown> = Promise.resolve();

  /** Start (or restart) the preview. Calls run one at a time, so overlapping retries never leave a second worker running. */
  startRuntime(): Promise<void> {
    return this.enqueue(() => this.startRuntimeNow());
  }

  /**
   * Start the preview again (Try again), or, given the `attempt` a start under way reported, restart that start now
   * (a slow start's Restart, #3264): it is ended at once rather than waited for, its replacement queued first so nothing
   * runs between them, and the canvas is told the preview is starting throughout, never paused in between. A click
   * meant for a start since ended or replaced, or one being restarted already, changes nothing.
   */
  retryPreview(attempt?: unknown): Promise<void> {
    if (attempt === undefined) return this.startRuntime();
    const dev = this.dev;
    const session = this.session;
    const s = dev?.status;
    if (!dev || !session || s?.state !== 'starting' || s.attempt === undefined || s.attempt !== attempt || dev === this.stoppingDev) return Promise.resolve();
    trace('preview', `restarting start ${s.attempt} at the author's request`);
    this.resuming++;
    this.stoppingDev = dev;
    // The card leaves the start being ended at once: its steps, and its Restart.
    this.send('runtime:status', this.runtimeStatus());
    // Preview work queued before the click (a reinstall, say) runs first; one that has replaced the server already
    // leaves that server be.
    const next = this.enqueue(async () => {
      if (this.session !== session || (this.dev && this.dev !== dev)) return;
      await this.startRuntimeNow();
    });
    void dev.stop();
    return next.finally(() => {
      if (this.stoppingDev === dev && this.dev !== dev) this.stoppingDev = null;
      // A restart that ended without a server (another project opened, nobody to see it) says where the preview is.
      if (--this.resuming === 0 && !this.dev && this.session === session) this.send('runtime:status', this.runtimeStatus());
    });
  }

  /** Preview work runs one task at a time; closing waits for the task under way. */
  private enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.runtimeQueue.then(fn);
    this.runtimeQueue = run.catch(() => undefined);
    return run;
  }

  private startRuntimeNow(): Promise<void> {
    const session = this.session;
    // A server started early for this opening that the start did not take over (a check failed, it was closed) goes.
    return timed('controller.startRuntime', () => this.startRuntimeWork(), () => ({ state: this.dev?.status.state ?? 'none' }))().finally(() => (session ? this.dropEarly(session) : undefined));
  }

  /**
   * Start the preview of a project that is still opening, once its lock is held and its documents are read and sound,
   * so its server comes up while the generated files are published (#960). It starts only after the checks a start
   * makes (the configuration is the one trusted, the website tools are set up, the lock is still this app's, old
   * component previews are gone), and startRuntime makes them all again before taking it over (takeEarly).
   *
   * A server started for this project when it was pointed at on Welcome (`warm`, #1767), whose lock this session holds,
   * is that server: it made the same checks before it was forked, and is judged the same way once the publication is done.
   */
  private prepareRuntime(session: ProjectSession, warm?: WarmRuntime | null) {
    void this.dropEarly();
    const dir = session.dir;
    const taken = warm && !warm.ended && warm.lease === session && warm.dev ? warm : null;
    const early: EarlyRuntime = { session, dev: taken?.dev ?? null, started: taken?.started ?? Promise.resolve(), held: false, landed: 0, holding: 0, idle: [], inputs: taken?.inputs ?? null };
    this.early = early;
    if (taken) {
      taken.adopted = true;
      this.reserved.delete(taken);
      if (taken.expiry) clearTimeout(taken.expiry);
      if (taken.watch) clearInterval(taken.watch);
      session.off('lock-lost', taken.lost);
    } else if (warm) void this.endWarm(warm);
    // What the opening's publication changes in the project: a server that read the files before then is not taken.
    session.previewHold = async () => {
      early.held = true;
      early.holding++;
      return (files) => {
        early.landed += files.length;
        if (--early.holding === 0) for (const wake of early.idle.splice(0)) wake();
      };
    };
    // Taken over by another app before it is attached (a switch waiting on Keep editing, say): its preview goes at once.
    session.once('lock-lost', () => void this.dropEarly(session));
    if (taken) {
      trace('preview', 'early start: taking the server started when the project was pointed at');
      // Nobody to see it (the window closed while the project opened): it goes, and starts once a window shows the project.
      if (this.previewUnseen()) void this.dropEarly(session);
      return;
    }
    const mine = async () => this.early === early && (await session.stillOwner()) && this.early === early;
    early.started = (async () => {
      // No preview can run from this folder (#1366): the start says why, with no server forked.
      if (unservableProject(dir)) return void trace('preview', 'early start skipped: the folder cannot be served');
      // macOS's security check was stuck on one of its native binaries (#3439): the start the open makes tries it, once.
      if (nativeCheckStuck(dir)) return void trace('preview', 'early start skipped: macOS’s check of its native binaries was stuck');
      if (!(await isTrusted(dir, await configHash(dir)))) return void trace('preview', 'early start skipped: not trusted');
      if (this.early !== early) return;
      if (!(await dependenciesReady(dir))) return void trace('preview', 'early start skipped: the website tools need setting up');
      if (!(await mine())) return void trace('preview', 'early start skipped: the lock is not this app\'s');
      // One started for this folder by an earlier opening and stopped since has exited first.
      await this.earlyExits.get(dir);
      await clearComponentPreviews(dir).catch(() => undefined);
      // Its output folder made, marked never to be synced while it is empty (#3437), ahead of the last look below.
      await previewOutputReady(dir);
      // Nobody to see it (the window closed while the project opened): it starts once a window shows the project.
      if (!(await mine()) || this.previewUnseen()) return void trace('preview', 'early start skipped: no window, or the lock went');
      trace('preview', 'early start: forking the preview server while the project opens');
      const dev: DevServer = new DevServer(dir, async (): Promise<boolean> => this.dev === dev && (await session.stillOwner()));
      early.dev = dev;
      await dev.start();
    })().catch((e: unknown) => trace('preview', `early start failed: ${traced(e)}`));
  }

  /**
   * Stop the server started early for an opening (`session`'s, or any) that is not taking it. Settles once its process
   * has exited, so the lock it ran under, or a fresh server in its folder, comes only after it.
   */
  private async dropEarly(session?: ProjectSession): Promise<void> {
    const early = this.early;
    // Another opening's now, or none: one of this session's stopped earlier (by another opening) may still be exiting.
    if (!early || (session && early.session !== session)) return session ? this.earlyExits.get(session.dir) : undefined;
    this.early = null;
    const dir = early.session.dir;
    // Never forked (its checks were still running): an earlier one stopped in that folder may still be exiting.
    if (!early.dev) return this.earlyExits.get(dir);
    const exited = early.dev.stop();
    // Whoever starts a server in that folder next, or lets its lock go, waits for this one to have exited.
    this.earlyExits.set(dir, exited);
    void exited.then(() => {
      if (this.earlyExits.get(dir) === exited) this.earlyExits.delete(dir);
    });
    await exited;
  }

  /**
   * The server started early for `session`'s opening, when its start may take it over: it has not failed or stopped,
   * and the opening's publication landed no file in the project. What a starting server reads at once (its
   * configuration, the routes there are) is then what was published; every other file it serves is read when a page
   * is first asked for, which is after this. It stays where a lost lock, a close or quitting stops it until the start
   * takes it. Any other is stopped, and its process has exited, before this returns.
   */
  private async usableEarly(session: ProjectSession): Promise<EarlyRuntime | null> {
    const early = this.early;
    if (!early || early.session !== session) return null;
    if (earlyTakeable({ forked: !!early.dev, state: early.dev?.status.state, held: early.held, landed: early.landed, readOnly: !!session.readOnly })) {
      // One started when the project was pointed at read its configuration and environment files then: changed since
      // (an edit to .env.local while the pointer rested), a server of its own reads them as they are now.
      if (!early.inputs || (await warmInputs(session.dir)) === early.inputs) return this.early === early ? early : null;
      trace('preview', 'the server started when the project was pointed at read files that have changed since');
    }
    await this.dropEarly(session);
    return null;
  }

  /**
   * Welcome's pointer or keyboard focus came to rest on a recent project's card (#1767), or (null) left the cards: that
   * project's preview starts now, so that opening it takes over a server already starting or ready. One at a time: a
   * project pointed at next replaces it. Only a project whose open would start its preview without asking anything:
   * trusted, its website tools set up, its folder there and servable, of the current format, nothing to recover, and
   * no lock on it. Nothing of the project is changed for it (no recovery, publication or install); its lock is taken
   * only while the server runs, and let go once the server's process has exited.
   */
  warm(asked: string | null): void {
    const prior = this.warmed;
    if (prior && asked === prior.asked) return;
    this.warmed = null;
    if (prior) void this.endWarm(prior);
    if (asked === null || !this.mayWarm()) return;
    const warm: WarmRuntime = { asked, dir: asked, lease: null, dev: null, started: Promise.resolve(), inputs: null, handed: false, adopted: false, ended: false, ending: null, expiry: null, watch: null, lost: () => undefined };
    warm.lost = () => {
      if (warm.adopted) return;
      trace('preview', 'warm start stopped: its lock went');
      if (this.warmed === warm) this.warmed = null;
      void this.endWarm(warm);
    };
    warm.expiry = setTimeout(() => {
      if (this.warmed !== warm) return;
      this.warmed = null;
      void this.endWarm(warm);
    }, WARM_LIMIT_MS);
    warm.expiry.unref?.();
    this.warmed = warm;
    // Counted as ending until its checks are done, so a quit waits for a lock it was taking to go again.
    this.warmEnding(
      this.startWarm(warm).catch((e: unknown) => {
        trace('preview', `warm start failed: ${traced(e)}`);
        if (this.warmed === warm) this.warmed = null;
        void this.endWarm(warm);
      })
    );
  }

  /** Whether a project pointed at may have its preview started: Welcome is shown, with nothing else under way. */
  private mayWarm(): boolean {
    return !this.quitting && !this.session && !this.remote.active && !this.closing && !this.handingOver && this.openAborts.size === 0 && this.creations.size === 0 && this.duplicates.size === 0 && !this.previewUnseen();
  }

  /** warm's checks and fork, each check looked at again after every wait: one called off meanwhile goes no further. */
  private async startWarm(warm: WarmRuntime) {
    const live = () => this.warmed === warm && !warm.ended && this.mayWarm();
    const skip = (why: string) => {
      trace('preview', `warm start skipped: ${why}`);
      if (this.warmed === warm) this.warmed = null;
      void this.endWarm(warm);
    };
    // Only a project listed in Recent projects, by the folder it is listed under.
    if (!(await loadSettings()).recents.some((r) => r.dir === warm.asked)) return skip('not a recent project');
    if (!live()) return;
    const dir = canonicalDir(warm.asked);
    warm.dir = dir;
    if (!existsSync(join(dir, MANIFEST_FILE))) return skip('its folder is not there');
    if (unservableProject(dir)) return skip('the folder cannot be served');
    // macOS's security check was stuck on one of its native binaries (#3439): an open tries it, not a card pointed at.
    if (nativeCheckStuck(dir)) return skip('macOS’s check of its native binaries was stuck');
    // Files a cloud drive left in the cloud only are downloaded by the open, many at once and with the author told
    // (#3413): never by reading them here, one after another, for a card only pointed at.
    const offloaded = await cloudFiles().cloudOnlyFiles(dir, { first: true });
    if (offloaded?.length !== 0) return skip(offloaded ? 'files are in the cloud only' : 'its files could not be looked at');
    if (!live()) return;
    if (!(await isTrusted(dir, await configHash(dir)))) return skip('not trusted');
    if (!live()) return;
    if (!(await dependenciesReady(dir))) return skip('the website tools need setting up');
    if (!live()) return;
    // Clearing them is the open's to do, once the project is this app's to edit.
    if (await componentPreviewsLeft(dir)) return skip('component previews an earlier run left are there');
    const why = await ProjectSession.previewBeforeOpen(dir);
    if (why) return skip(why);
    if (!live()) return;
    // Every one it replaced (however many) has exited, and any server stopped in this folder has, and let its lock go,
    // first: only one runs at a time.
    while (this.warmStops.size > 0) {
      await Promise.all([...this.warmStops]);
      if (!live()) return;
    }
    await this.earlyExits.get(dir);
    // A lock still being taken here by one called off (pointed at again since) is taken or let go first: one at a time.
    await this.leasings.get(dir);
    if (!live()) return;
    // Called off while the lock is taken, it lets it go again before anything else looks: an open of the folder waits
    // for this (leasings), so it never finds a lock still being written.
    const leasing = ProjectSession.lease(dir, INSTANCE_ID).then(async (lease) => {
      if (!lease || live()) return { lease, calledOff: false };
      await lease.releaseLock().catch(() => undefined);
      return { lease: null, calledOff: true };
    });
    const settled = leasing.then(
      () => undefined,
      () => undefined
    );
    this.leasings.set(dir, settled);
    void settled.then(() => {
      if (this.leasings.get(dir) === settled) this.leasings.delete(dir);
    });
    const { lease, calledOff } = await leasing;
    if (calledOff) return;
    if (!lease) return skip('it has a lock (it is open in another app, or one was left behind)');
    warm.lease = lease;
    lease.once('lock-lost', warm.lost);
    // An unlock from another app is noticed within a moment, not at the lease's next heartbeat.
    warm.watch = setInterval(() => void lease.lockReadsMine().then((mine) => !mine && warm.lost()), WARM_WATCH_MS);
    warm.watch.unref?.();
    // Its output folder made, marked never to be synced while it is empty (#3437), ahead of the looks below.
    await previewOutputReady(dir);
    // Looked at again under the lock, after the waits above: the configuration it is about to run is still the one
    // trusted (an editor may have saved it meanwhile), and what it reads as it starts is noted for the takeover.
    const inputs = await warmInputs(dir);
    if (!(await isTrusted(dir, inputs.split('\0')[0]))) return skip('its configuration changed since it was trusted');
    // The lock read once more, under its claim, as before any fork: another app's Unlock meanwhile gets no server here.
    if (!(await lease.stillOwner())) return skip('its lock went');
    // Called off meanwhile: it goes, with nothing started, and its lock with it.
    if (!live()) {
      if (this.warmed === warm) this.warmed = null;
      return void this.endWarm(warm);
    }
    warm.inputs = inputs;
    // Forked with nothing waited for since the last look. It never restarts on its own: only once a start has taken it.
    trace('preview', 'warm start: forking the preview server of the project pointed at');
    const dev: DevServer = new DevServer(dir, async (): Promise<boolean> => this.dev === dev && (await lease.stillOwner()));
    warm.dev = dev;
    warm.started = dev.start().catch((e: unknown) => trace('preview', `warm start failed: ${traced(e)}`));
  }

  /**
   * At an open's start: the preview started for the project pointed at, when the open is of that project (warmForOpen).
   * Any other is stopped (one still taking its lock lets it go again, and an open of its folder waits for that).
   */
  private takeWarm(dirArg: string | undefined, opts: { folder?: boolean; replaces?: string }): WarmRuntime | null {
    const warm = this.warmed;
    if (!warm) return null;
    this.warmed = null;
    if (warmForOpen({ asked: warm.asked, forked: !!warm.dev, ended: warm.ended }, { dir: dirArg, folder: opts.folder === true, replaces: opts.replaces }) === 'reserve') {
      if (warm.expiry) clearTimeout(warm.expiry);
      this.reserved.add(warm);
      trace('preview', 'opening the project pointed at: its preview is the opening\'s to take');
      return warm;
    }
    void this.endWarm(warm);
    return null;
  }

  /**
   * End a preview started for a project pointed at that is not being taken over: its server stops, and once its process
   * has exited its lock goes (unless an open has it, which lets it go itself). Settles when both have.
   */
  private endWarm(warm: WarmRuntime): Promise<void> {
    if (warm.adopted) return Promise.resolve();
    if (warm.ending) return warm.ending;
    warm.ended = true;
    this.reserved.delete(warm);
    if (warm.expiry) clearTimeout(warm.expiry);
    if (warm.watch) clearInterval(warm.watch);
    warm.lease?.off('lock-lost', warm.lost);
    const dev = warm.dev;
    const lease = warm.lease;
    const ending = (async () => {
      // Exited for real: a stop gives up waiting after a while, the process may still be going.
      if (dev) await dev.stop().then(() => dev.exited);
      if (lease && !warm.handed) await lease.releaseLock().catch(() => undefined);
    })();
    warm.ending = ending;
    if (dev) {
      this.warmStops.add(ending);
      void ending.finally(() => this.warmStops.delete(ending));
    }
    return this.warmEnding(ending, dev || lease ? warm.dir : undefined);
  }

  /**
   * Count `ending` among the warm previews still ending, and (with `dir`) make whoever starts a server in that folder
   * next, or takes its lock, wait for it first.
   */
  private warmEnding(ending: Promise<void>, dir?: string): Promise<void> {
    this.warmEnds.add(ending);
    void ending.finally(() => this.warmEnds.delete(ending));
    if (dir !== undefined) {
      this.earlyExits.set(dir, ending);
      void ending.then(() => {
        if (this.earlyExits.get(dir) === ending) this.earlyExits.delete(dir);
      });
    }
    return ending;
  }

  /** Let go of the preview started for a project pointed at (its window went, the app is quitting), and wait for it. */
  async dropWarm(): Promise<void> {
    const warm = this.warmed;
    this.warmed = null;
    if (warm) void this.endWarm(warm);
    // One an open has taken but not yet given its server to: its server stops too (the open keeps its lock).
    for (const taken of [...this.reserved]) void this.endWarm(taken);
    await Promise.all([...this.warmEnds]);
  }

  /** A preview started for a project pointed at is running (an open may have taken it, not yet its server), or ending. */
  get isWarm(): boolean {
    return !!this.warmed || this.reserved.size > 0 || this.warmEnds.size > 0;
  }

  private async startRuntimeWork() {
    const session = this.session;
    if (!session) return;
    // The server started while it opened is judged only once the opening's publication is done (usableEarly).
    if (this.publications.has(session)) trace('preview', 'start waits for the opening\'s publication');
    await this.publications.get(session);
    if (this.session !== session) return void trace('preview', 'start dropped: another project is open now');
    await this.stopPreview();
    if (this.session !== session) return void trace('preview', 'start dropped: another project is open now');
    // Nobody can see it (a restart asked for with no window open, a takeover's copy): it starts, with every check
    // below, once a window shows the project again. At rest from now, before the wait below, so a window brought up
    // meanwhile starts it.
    if (this.previewUnseen()) {
      this.previewRest = 'stopped';
      await this.dropEarly(session);
      return;
    }
    // A server started while the project opened is looked at now, and stopped and waited for when it cannot be taken,
    // before the checks below: so they run, as always, with no wait between them and anything running in the folder.
    // One that can be is taken only after them (startRuntimeNow stops it if the start ends without it).
    const early = await this.usableEarly(session);
    trace('preview', early ? 'taking over the server started while the project opened' : 'starting a server of its own');
    if (!early) await this.earlyExits.get(session.dir);
    await this.startRuntimeChecked(session, early);
  }

  /** startRuntimeWork's checks and start, with the server started early for this opening to take over, if any. */
  private async startRuntimeChecked(session: ProjectSession, usable: EarlyRuntime | null) {
    if (this.session !== session) return;
    // Nothing to start and nothing to retry: no worker is ever forked for it.
    if (previewUnavailable(session)) {
      this.send('runtime:status', this.runtimeStatus());
      return;
    }
    // Executable configuration must still be what the user trusted.
    if (!(await isTrusted(session.dir, await configHash(session.dir)))) {
      this.status({ state: 'error', message: TRUST_CHANGED });
      return;
    }
    const ready = await dependenciesReady(session.dir);
    trace('preview', ready ? 'website tools are set up' : 'website tools need setting up');
    // A project in a folder the preview cannot run from (#1366) still gets its tools (an export copies them), but a
    // setup that fails there says what would stop the preview anyway, not that the tools need reinstalling.
    const unservableHere = session.readOnly ? null : unservableProject(session.dir);
    // Closed or taken over meanwhile: never start an install into a folder that may be someone else's.
    if (this.session !== session) return;
    // Found set up; tools that are not are looked at once the install below has ended, and until then are being set up.
    if (ready) this.toolsLooked.add(session);
    if (!ready) {
      if (session.readOnly) {
        this.status({ state: 'error', message: 'The preview is not available while this project is read-only, because its website tools are not set up.' });
        return;
      }
      // The lock is read again first: a takeover the heartbeat has not seen yet must not get an install.
      if (!(await session.stillOwner()) || this.session !== session) return;
      this.status({ state: 'preparing', message: 'Setting up website tools…' });
      // Without a lock, npm writes one from the trusted package.json: that lock is the install's own, not an edit.
      const unlocked = existsSync(join(session.dir, 'package-lock.json')) ? null : await readConfig(session.dir);
      const abort = (this.prepareAbort = new AbortController());
      const done = this.changingTools();
      try {
        await prepareDependencies(
          session.dir,
          (line) => this.status({ state: 'preparing', message: line.slice(0, 120) }),
          abort.signal,
          async () => this.session === session && (await session.stillOwner()),
          // Their native modules are loaded once in the background (which runs their code) only while the package
          // files are the ones trusted: a change while npm ran is looked at below, before anything else runs.
          async () => isTrusted(session.dir, await configHash(session.dir))
        );
      } catch (e) {
        // Taken over by another app or closed: a restart already queued previews it from a copy instead.
        if (abort.signal.aborted) return;
        this.status(unservableHere ? { state: 'unavailable', message: unservableHere } : { state: 'error', message: friendlyError((e as Error).message), detail: (e as Error).message });
        this.broadcast();
        return;
      } finally {
        if (!abort.signal.aborted) this.toolsLooked.add(session);
        done();
        if (this.prepareAbort === abort) this.prepareAbort = null;
      }
      // Setting the tools up takes a while: the configuration the preview is about to run must still be the one trusted.
      // A lock npm wrote for a project with none is trusted with it, when nothing else changed from what was trusted.
      const now = await readConfig(session.dir);
      if (unlocked && CONFIG_FILES.every((f) => f === 'package-lock.json' || now[f] === unlocked[f]) && (await isTrusted(session.dir, hashConfig(unlocked)))) await trust(session.dir, hashConfig(now));
      else if (!(await isTrusted(session.dir, hashConfig(now)))) {
        if (this.session === session) this.status({ state: 'error', message: TRUST_CHANGED });
        return;
      }
    }
    // Previews an earlier run left behind (it crashed, or the app did not close) are never shown again: cleared while
    // the project is this app's to write, ahead of the last look at the lock below, so nothing waits after it.
    // So is the preview's output folder made, marked never to be synced while it is empty (#3437).
    if (!session.readOnly && (await session.stillOwner())) {
      await clearComponentPreviews(session.dir).catch(() => undefined);
      await previewOutputReady(session.dir);
    }
    // Read the lock again right before running anything in the folder: a takeover the heartbeat has not seen yet would
    // otherwise get a live preview. A takeover found here has already queued a preview from a copy.
    if (!session.readOnly && !(await session.stillOwner())) return;
    if (this.session !== session) return;
    // A project this app may not write to runs from a private copy, so its tools write nothing into the folder.
    // Decided with no wait before the fork: a takeover after this point stops the worker and queues a staged restart.
    const stage = session.readOnly ? await this.stagePreview(session) : null;
    if (session.readOnly && !stage) return;
    // Judged where it would run, after the tools are set up (an export copies them): a project in a folder whose path
    // the preview cannot run under is told how to move it, not offered a reinstall of tools that are fine (#1366).
    const unservable = unservableProject(stage ?? session.dir);
    if (unservable) {
      if (stage) await removePreviewStage(stage).catch(() => undefined);
      await this.dropEarly(session);
      if (this.session === session) this.status({ state: 'unavailable', message: unservable });
      return;
    }
    // A save landing files since the server was judged usable (usableEarly) is waited for, so what it changed is known.
    if (usable && !stage) while (usable.holding > 0) await new Promise<void>((wake) => usable.idle.push(wake));
    if (this.session !== session) return;
    // The server started while the project opened, when it could be taken over; otherwise a new one. A preview that
    // crashes is started again in the same folder only while that is still this app's to use; a copy is.
    // Stopped during the checks (a lost lock, another opening): a start of its own replaces it, making every check
    // again; one the lock went with is already queued (lock-lost).
    if (usable && !stage && this.early !== usable) {
      if (!session.readOnly) void this.startRuntime().catch(() => undefined);
      return;
    }
    let early = stage ? null : usable;
    // Judged usable before these checks: one a save has landed files under since may have read them part way, so a
    // server of its own is started instead, as it is for one that failed or exited meanwhile. Decided with no wait
    // before the takeover.
    const state = early?.dev?.status.state;
    if (early && (early.landed > 0 || (state !== 'starting' && state !== 'ready'))) {
      await this.dropEarly(session);
      // Read the lock again before running anything in the folder (a takeover found here has queued its own start).
      if (this.session !== session || !(await session.stillOwner()) || this.session !== session) return;
      early = null;
    }
    // Last, with nothing waited for between these looks and the fork: nobody to see it any more (the window closed
    // during the checks), and it starts when a window shows the project; and a fresh server in the project's folder
    // waits for every save under way to land its files (one it read part way through would show half of it), then reads
    // the lock again, as before any fork, and again if another save began meanwhile.
    for (;;) {
      if (this.previewUnseen()) {
        this.previewRest = 'stopped';
        if (stage) await removePreviewStage(stage).catch(() => undefined);
        // One started while the project opened, not taken, goes with the start (startRuntimeNow).
        return;
      }
      if (early || stage || this.savesLanding === 0) break;
      while (this.savesLanding > 0) await new Promise<void>((wake) => this.landingIdle.push(wake));
      // Waited for: the configuration is still the one trusted, and the project still this app's.
      if (!(await isTrusted(session.dir, await configHash(session.dir)))) {
        if (this.session === session) this.status({ state: 'error', message: TRUST_CHANGED });
        return;
      }
      if (this.session !== session || !(await session.stillOwner()) || this.session !== session) return;
    }
    if (early) this.early = null;
    const dev: DevServer = early?.dev ?? new DevServer(stage ?? session.dir, async (): Promise<boolean> => this.dev === dev && (!!stage || (await session.stillOwner())), session.dir);
    this.dev = dev;
    // A new preview server has published nothing yet.
    this.publishedRevision = null;
    this.noticeTicket = 0;
    this.publishedTicket = 0;
    this.stage = stage;
    this.stagedRevision = -1;
    this.pendingStatus = null;
    if (stage) this.watchStageSources(session);
    const onStatus = (s: RuntimeStatus) => {
      // A preview that was stopped or replaced no longer speaks for the project, nor one being stopped while a window
      // waits for the server starting after it (it says it is idle as it goes: that window is told it is starting).
      if (this.dev !== dev || (dev === this.stoppingDev && this.resuming > 0)) return;
      // A server that has just come up serves the files as they are now: the project's own folder at the session's
      // revision, or the private copy at the revision it was brought to. Changes saved while none ran were published
      // to nothing, so this is the revision a page loaded from it shows (#766).
      if (s.state === 'ready' && this.session) {
        const serves = this.stage ? this.stagedRevision : this.session.revision;
        if (serves >= 0) this.publishedRevision = Math.max(this.publishedRevision ?? 0, serves);
        // Notified before it could publish anything: it serves the files as they are now.
        this.publishedTicket = this.noticeTicket;
      }
      this.publishMoved();
      this.send('runtime:status', s);
      this.live.previewChanged();
      this.broadcast();
    };
    dev.onStatus(onStatus);
    // A live session's guests reload once a change has reached the preview: its files are in Vite's hands, so what
    // they load is the new revision (the project's own folder, or the private copy once it has the change).
    dev.onPublished((revision, ticket) => {
      if (this.dev !== dev) return;
      this.publishedRevision = Math.max(this.publishedRevision ?? 0, revision);
      this.publishedTicket = Math.max(this.publishedTicket, ticket);
      this.publishMoved();
      this.live.projectChanged(revision);
    });
    // Guests' requests to a server stopping or gone are stopped at once, and the relay told why.
    dev.onGone(() => {
      if (this.dev === dev) this.live.previewChanged();
    });
    if (early) {
      // Taken over where it is now (starting, or already listening); what it does next is reported as it happens.
      onStatus(dev.status);
      await early.started;
    } else await dev.start();
    // Anything the other app wrote between the copy and the watches.
    if (stage) this.syncStage(session);
  }

  /** Copy a project this app may not write to into a private folder to preview it from, or say why it cannot be. */
  private async stagePreview(session: ProjectSession): Promise<string | null> {
    const fail = (message: string, detail?: string) => {
      if (this.session === session) this.status({ state: 'error', message, detail });
      return null;
    };
    const root = join(app.getPath('userData'), 'preview-staging');
    // The copies are made, cleared and swept inside this folder, so it must not be (or lead to) the project itself.
    if (isInside(session.dir, root) || isInside(session.dir, canonicalDir(root)))
      return fail('The preview is not available while this project is read-only, because SiteOrigin Builder keeps its own data inside the project folder.');
    // Clearing old copies there must never reach a project that lives inside that folder.
    if (isInside(canonicalDir(root), session.dir)) return fail('The preview is not available for a project kept inside SiteOrigin Builder’s own data folder.');
    this.status({ state: 'preparing', message: 'Copying the project to preview it without changing it…' });
    let stage: string;
    try {
      await sweepPreviewStages(root);
      stage = await createPreviewStage(session.dir, root, nativeStore(app.getPath('userData')));
    } catch (e) {
      return fail('The read-only preview could not be prepared.', (e as Error).message);
    }
    // The copy runs the project's build settings, which the app editing it may have changed since they were trusted.
    const trusted = await isTrusted(session.dir, await configHash(stage)).catch(() => false);
    if (this.session !== session || !trusted) {
      await removePreviewStage(stage).catch(() => undefined);
      return trusted ? null : fail(TRUST_CHANGED);
    }
    return stage;
  }

  /**
   * The project revision the running preview serves, once any copy under way has finished, or null without a preview.
   * The preview runs from the project's own folder, whose generated files are written before a change is announced,
   * or from a private copy brought up to a revision at a time.
   */
  async previewRevision(): Promise<number | null> {
    const session = this.session;
    if (!this.dev || !session) return null;
    if (!this.stage) return session.revision;
    await this.stageSync.catch(() => undefined);
    return this.stage && this.session === session ? this.stagedRevision : null;
  }

  /**
   * Keep pictures of the project's pages for their next opening (#1766), in `store`, taken by `shoot`; `build` names
   * the app's build and theme packs, which make the page from the project's files.
   */
  keepPages(setup: { store: KeptPageStore; shoot: (server: string, route: string, frame: KeptFrame, signal: AbortSignal) => Promise<KeptShot>; build: () => string }) {
    let build: string | null = null;
    this.kept = new KeptPages(
      {
        current: () => {
          const s = this.session;
          // The opening open now, or the one closing, whose last picture is still being taken (closeNow).
          const opening = this.workspaceKey ?? this.keptClosing;
          // Only a project of this computer's, written to here and previewed from its own folder, held as its files are.
          if (!s || !opening || s.readOnly || this.stage || this.remote.active || !s.heldAsOnDisk) return null;
          return { dir: s.dir, opening, revision: s.revision, state: s.state, settleMs: s.settleMs, hashes: this.hashesOf(s), docs: s.heldDocs };
        },
        previewServer: () => (this.dev?.status.state === 'ready' ? (this.dev.status as { url: string }).url : null),
        settle: async () => {
          const session = this.session;
          if (!session) return false;
          await session.exclusive(async () => undefined);
          return this.session === session && (await this.previewPublished(session.revision, 10_000));
        },
        shoot: setup.shoot,
        inputs: (dir, hashes, settleMs) => takeInputs(dir, { cache: hashes, settleMs }),
        build: () => (build ??= setup.build()),
        trace: (message) => trace('kept-page', message)
      },
      setup.store
    );
  }

  /** The editor's frame shows the page `frame` describes in `opening`, settled: it is pictured for the next opening (#1766). */
  keepPage(opening: unknown, frame: unknown) {
    const f = readKeptFrame(frame);
    if (typeof opening === 'string' && f) this.kept?.want(opening, f);
  }

  /** The page `frame` shows in `opening` has `place` as its remembered element now, as the next opening selects it (#1766). */
  keepPlace(opening: unknown, frame: unknown, place: unknown) {
    const f = readKeptFrame(frame);
    const p = readKeptPlace(place);
    if (typeof opening === 'string' && f && p) this.kept?.place(opening, f, p);
  }

  /**
   * The picture kept of the page of the project at `dir`, as it is on disk, for the editor to have ready while the
   * project opens (#1766). It is shown only if the opening's snapshot says it is still the page (`keptPage`).
   */
  async keptPicture(dir: unknown): Promise<{ token: string; type: string; bytes: Uint8Array } | null> {
    if (typeof dir !== 'string' || !this.kept || this.remote.active) return null;
    const at = canonicalDir(dir);
    const settleMs = this.session?.settleMs ?? 3000;
    const kept = this.kept;
    const found = await kept.peek(at, settleMs, { check: false }).catch(() => null);
    // Its check begins too, unless a cloud drive left some of the project's files in the cloud only (#3413): each read
    // would then wait on a download of its own, holding one of the few threads every file read here shares. The open
    // downloads them first, many at once, and begins the check itself.
    if (found)
      void cloudFiles()
        .cloudOnlyFiles(at, { first: true })
        .then(
          (offloaded) => {
            if (offloaded?.length === 0) void kept.check(at, settleMs);
          },
          () => undefined
        );
    return found ? { token: found.token, type: found.format === 'png' ? 'image/png' : 'image/jpeg', bytes: new Uint8Array(found.bytes) } : null;
  }

  /** The file hashes the open project's last pass over its files took (projectInventory), shared by its exports and kept pictures. */
  private hashesOf(s: ProjectSession): ExportHashes {
    let hashes = this.exportHashes.get(s);
    if (!hashes) this.exportHashes.set(s, (hashes = new Map()));
    return hashes;
  }

  /**
   * Resolves once the running preview has published `revision` and every change it was told of before now, so a page
   * loaded from it shows them (their files are in Vite's hands: see onPublished): true at once when it already has, or
   * when no preview is up and running (a page check then says so, as it would have); false when `capMs` pass first, and
   * a page loaded then could show the project from before. A page measured for the assistant waits for this, rather
   * than a fixed time, before it is loaded.
   */
  previewPublished(revision: number, capMs: number): Promise<boolean> {
    const ticket = this.noticeTicket;
    const done = () => !this.dev || this.dev.status.state !== 'ready' || (this.publishedRevision !== null && this.publishedRevision >= revision && this.publishedTicket >= ticket);
    if (done()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const look = () => {
        if (done()) finish(true);
      };
      const finish = (published: boolean) => {
        clearTimeout(timer);
        this.publishWaits.delete(look);
        resolve(published);
      };
      const timer = setTimeout(() => finish(false), capMs);
      this.publishWaits.add(look);
    });
  }

  /** The running preview's address, or null while none is up and running. */
  previewServerUrl(): string | null {
    return this.dev?.status.state === 'ready' ? (this.dev.status as { url: string }).url : null;
  }

  /** A newly generated route can briefly return 404 while Vite takes the latest files. */
  async previewRouteReady(route: string, revision: number): Promise<boolean | null> {
    if (!route.startsWith('/') || route.startsWith('//') || !Number.isSafeInteger(revision)) return false;
    const dev = this.dev;
    if (!dev || dev.status.state !== 'ready') return null;
    // Timed in two parts, the wait for the revision's publication and the page served (scripts/perf: pageSwitch), with
    // the requests the second made.
    const published = perf.span('preview.routePublished');
    const ok = await this.previewPublished(revision, 10_000);
    published({ ok });
    if (!ok || this.dev !== dev || !dev.url) return false;
    let requests = 0;
    const request: typeof fetch = perf.on ? (input, init) => (requests++, fetch(input, init)) : fetch;
    const served = perf.span('preview.routeServed');
    try {
      await waitForPreviewPage(dev.url, route, request, 10_000);
      served({ ok: true, requests });
      return this.dev === dev;
    } catch {
      served({ ok: false, requests });
      return false;
    }
  }

  /**
   * Compile the modules of the page at `route` in the running preview ahead of it being opened (src/runtime/worker.ts
   * warmRoute): what the canvas's check and the page's load then ask for is already transformed. Nothing of the page
   * runs, and Vite keeps each result only until its file changes, as a request's.
   */
  warmPreviewRoute(route: string): void {
    if (!route.startsWith('/') || route.startsWith('//') || route.length > 2048) return;
    this.dev?.warmRoute(route);
  }

  /** Tell the running preview server of a revision, numbered so its publication can be told apart (previewPublished). */
  private notifyPreview(revision: number) {
    if (this.dev) this.dev.notifyRevision(revision, ++this.noticeTicket);
  }

  /** The preview published a revision, or started or stopped: waits for one look again. */
  private publishMoved() {
    for (const look of [...this.publishWaits]) look();
  }

  /**
   * Project health's entries for library files missing from the project folder, from a look at the folder now. Nothing
   * is kept or published: Project health keeps its own look, which the folder watch refreshes.
   */
  async fileDiagnostics(): Promise<Diagnostic[]> {
    const session = this.session;
    if (!session) return [];
    const state = session.state;
    try {
      return missingFileDiagnostics(state, await findMissingAssetFiles(session.dir, state.assets.assets));
    } catch {
      return [];
    }
  }

  /**
   * Mirror the project into the private copy, then tell the preview which revision it shows. Requests made while one
   * runs collapse into the latest. A copy that cannot be brought up to date is replaced by a fresh one, which reports
   * any problem.
   */
  private syncStage(session: ProjectSession) {
    const stage = this.stage;
    const ticket = ++this.stageTicket;
    this.stageSync = this.stageSync
      .then(async () => {
        if (!stage || this.stage !== stage || this.session !== session || this.stageTicket !== ticket) return;
        const revision = session.revision;
        // The copy's files reach its preview as one update, as a save's do.
        const dev = this.dev;
        const release = dev ? await dev.hold() : null;
        let copied: string[] = [];
        try {
          copied = await syncPreviewStage(session.dir, stage);
        } finally {
          release?.(copied);
        }
        this.filesChangedAt = Date.now();
        if (this.stage === stage) {
          this.stagedRevision = revision;
          this.notifyPreview(revision);
        }
      })
      .catch(() => {
        if (this.stage !== stage || this.session !== session || this.restaged.has(session)) return;
        this.restaged.add(session);
        void this.startRuntime().catch(() => undefined);
      });
  }

  /**
   * Watch a folder of the open project. A watch that fails (its folder went, too many files) just stops: unhandled, its
   * error would be thrown. Whatever a watch reports may be the project folder going, so that is looked at too.
   */
  private watchFolder(session: ProjectSession, dir: string, listener: (event: string, file: string | null) => void, tree = false): FolderWatch {
    const w = watchTree(dir, (event, file) => {
      this.checkFolderSoon(session);
      listener(event, file);
    }, { tree: tree || !(process.platform === 'darwin' || process.platform === 'win32') });
    w.on('error', () => {
      w.close();
      this.checkFolderSoon(session);
    });
    return w;
  }

  /** Once things settle, report the open project as gone if its folder was moved, renamed or deleted. */
  private checkFolderSoon(session: ProjectSession) {
    if (this.folderTimer) clearTimeout(this.folderTimer);
    this.folderTimer = setTimeout(() => {
      this.folderTimer = null;
      if (this.session === session) void session.checkFolder().catch(() => false);
    }, 300);
  }

  /** Follow the files the copy is made from (generated pages, public files, the editor's variants), read-only. */
  private watchStageSources(session: ProjectSession) {
    const onChange = () => {
      if (this.stageTimer) clearTimeout(this.stageTimer);
      this.stageTimer = setTimeout(() => this.syncStage(session), 300);
    };
    for (const rel of ['src', 'static', join(LOCAL_DIR, 'cache', 'dev')]) {
      try {
        const dir = join(session.dir, rel);
        if (!existsSync(dir)) continue;
        // If a watch stops, accepted document changes still sync.
        // An external app may rewrite a file in place while a macOS recursive watch stays silent. The explicit tree
        // watch polls file metadata as a fallback for this read-only copy's source files.
        this.stageWatchers.push(this.watchFolder(session, dir, onChange, process.platform === 'darwin'));
      } catch {
        /* watching is best-effort: accepted document changes still bring the copy up to date */
      }
    }
  }

  /**
   * Nobody can see or use the preview: no editor window is open, and no live session's guests are being shown it. (The
   * assistant measures pages in the editor's own frames: with no window it has none to measure in.) The project stays
   * open, its lock held and its folder watched.
   */
  private previewUnseen(): boolean {
    return this.windowless && !this.live.running;
  }

  /** The last editor window closed with the project still open: its preview stops until a window shows it again. */
  windowClosed() {
    this.windowless = true;
    // Welcome went with it: a preview started for a project pointed at there stops.
    void this.dropWarm();
    this.settlePreview();
  }

  /**
   * An editor window is being made: a preview at rest starts again now, while the editor loads, and the new window's
   * canvas waits for it as an opening's does.
   */
  windowOpened() {
    this.windowless = false;
    this.settlePreview();
  }

  /**
   * Bring the preview in line with whether anybody can see it, whenever that may have changed: a window closed or came
   * up, a live session began or ended. With nobody, a preview that runs, is starting or is about to stops, its
   * server's process with it; one that failed keeps its error for the window that comes back. With somebody again, a
   * preview at rest starts, with every check a start makes. Each decision is recorded at once and carried out in turn
   * on the preview queue, so a window brought up while a stop is under way gets its start after it.
   */
  settlePreview() {
    const session = this.session;
    if (!session) return;
    if (this.previewUnseen()) {
      if (this.previewRest !== 'none') return;
      const state = this.runtimeStatus().state;
      if (state === 'unavailable') return;
      // A preview that failed is put away now; any other (running, starting, about to) is stopped in its turn, and
      // looked at again then: one that failed meanwhile is put away as one that failed.
      if (state === 'error') return this.putAwayFailed(session);
      this.previewRest = 'pending';
      void this.enqueue(async () => {
        // Called off (a window came back first), or another opening's.
        if (this.session !== session || this.previewRest !== 'pending') return;
        if (this.runtimeStatus().state === 'error') {
          this.previewRest = 'none';
          return this.putAwayFailed(session);
        }
        this.previewRest = 'stopped';
        await this.stopPreview();
        await this.dropEarly(session);
      }).catch(() => undefined);
      return;
    }
    if (this.previewRest === 'pending') this.previewRest = 'none';
    if (this.previewRest !== 'stopped') return;
    this.previewRest = 'none';
    this.resuming++;
    void this.startRuntime()
      .catch(() => undefined)
      .finally(() => {
        // A start that ended without a server (taken over, closed, or nobody to see it again) says where the preview
        // is now, so a window it told "starting" is never left waiting.
        if (--this.resuming === 0 && !this.dev && this.session === session) this.send('runtime:status', this.runtimeStatus());
      });
  }

  /**
   * With nobody to see it, a preview that failed keeps its error for the window that comes back, and starts again only
   * when the author asks; a server process it left running (a start that threw, or timed out) is stopped meanwhile.
   */
  private putAwayFailed(session: ProjectSession) {
    const failed = this.dev;
    if (!failed) return;
    const said = this.runtimeStatus();
    void this.enqueue(async () => {
      // Kept as it is once its details are whole: what a process that has just exited still had to say comes after.
      await failed.diagnosed;
      if (this.session !== session || this.dev !== failed || !this.previewUnseen()) return;
      // Its failure with those details, or as it was said if the server has been stopped meanwhile (a lost lock).
      const now = this.runtimeStatus();
      const shown = now.state === 'error' ? now : said;
      await this.stopPreview();
      // Told to a window that has come up meanwhile too: the server's own word as it stopped was that it was idle.
      if (this.session === session && !this.dev && !this.pendingStatus) this.status(shown);
    }).catch(() => undefined);
  }

  /** Stop the preview, then remove the private copy it ran from (again once its process has really gone). */
  /** Remove the files of every component preview prepared for the preview server running now. */
  private async dropComponentPreviews() {
    const previews = [...this.componentPreviews];
    this.componentPreviews.clear();
    await Promise.all(previews.map(([key, root]) => removeComponentPreview(root, key).catch(() => undefined)));
  }

  private async stopPreview() {
    const dev = this.dev;
    const stage = this.stage;
    // Prepared for this preview server alone: a frame showing one fails to load once the server is gone anyway.
    await this.dropComponentPreviews();
    for (const w of this.stageWatchers) w.close();
    this.stageWatchers = [];
    if (this.stageTimer) clearTimeout(this.stageTimer);
    this.stageTimer = null;
    this.pendingStatus = null;
    if (dev) this.stoppingDev = dev;
    await dev?.stop();
    if (this.stoppingDev === dev) this.stoppingDev = null;
    if (this.dev === dev) this.dev = null;
    if (this.stage === stage) this.stage = null;
    this.publishMoved();
    this.live.previewChanged();
    // One prepared while the server stopped is gone with it too.
    await this.dropComponentPreviews();
    if (!stage) return;
    await this.stageSync;
    await removePreviewStage(stage).catch(() => undefined);
    if (dev) void dev.exited.then(() => removePreviewStage(stage)).catch(() => undefined);
  }

  /**
   * Prepare an isolated preview of one component (see @shared/component-preview) for the preview server running now:
   * its files are written under a new key, and the address the server shows it at is returned. Release it with
   * releaseComponentPreview once it is no longer shown.
   */
  async prepareComponentPreview(request: unknown): Promise<{ ok: true; key: string; path: string; definitionId: string } | { ok: false; message: string }> {
    if (!perf.on) return this.preparedComponentPreview(request);
    // The whole preparation, as the editor waits for it (scripts/perf: the studioEdit scenario).
    const end = perf.span('componentPreview.prepare');
    const r = await this.preparedComponentPreview(request);
    end({ ok: r.ok });
    return r;
  }

  /**
   * A component preview's files written for the preview server running now. `at`: a revision of the project other
   * than the one open now (a picture of how a component looked before an AI turn, #3466), whose own stylesheets and
   * theme fonts the preview then carries, so the files the project has now change nothing of it.
   */
  private async preparedComponentPreview(request: unknown, at?: ProjectState): Promise<{ ok: true; key: string; path: string; definitionId: string } | { ok: false; message: string }> {
    const session = this.session;
    const dev = this.dev;
    if (!session || !dev || dev.status.state !== 'ready') return { ok: false, message: 'The preview is not running.' };
    // A project another app took over is previewed from a copy once its preview restarts: nothing is written into its
    // folder meanwhile.
    if (!this.stage && session.readOnly) return { ok: false, message: 'The preview is not running.' };
    const spec = previewSpec(request);
    if (!spec) return { ok: false, message: 'That is not a component preview request.' };
    // What one preview costs the main process to make, and what it is made of (scripts/perf: the thumbs scenario).
    const endGenerate = perf.span('componentPreview.generate');
    let made = generateComponentPreview(at ?? session.state, spec, at ? { ownStyles: true } : {});
    endGenerate({ files: 'error' in made ? 0 : made.files.size });
    if (at && !('error' in made)) {
      const inlined = await inlinePackFonts(made.files, at, readPackFile);
      made = 'error' in inlined ? inlined : { ...made, files: inlined.files };
    }
    if (perf.on && !('error' in made)) {
      let bytes = 0;
      for (const content of made.files.values()) bytes += Buffer.byteLength(content);
      perf.count('componentPreview.files', made.files.size);
      perf.count('componentPreview.bytes', bytes);
    }
    if ('error' in made) return { ok: false, message: made.error };
    const root = this.stage ?? session.dir;
    // The lock is read again before writing into the project: a takeover the heartbeat has not seen yet gets nothing.
    if (!this.stage && !(await session.stillOwner())) return { ok: false, message: 'The preview is not running.' };
    let written: { key: string; path: string };
    const endWrite = perf.span('componentPreview.write');
    try {
      written = await writeComponentPreview(root, made.files);
    } catch (e) {
      endWrite();
      return { ok: false, message: `The component preview could not be prepared: ${(e as Error).message}` };
    }
    endWrite();
    // The preview server it was made for stopped (or started stopping) meanwhile: its files go with it.
    if (this.dev !== dev || dev.status.state !== 'ready' || this.session !== session || (this.stage ?? session.dir) !== root) {
      await removeComponentPreview(root, written.key).catch(() => undefined);
      return { ok: false, message: 'The preview is not running.' };
    }
    this.componentPreviews.set(written.key, root);
    return { ok: true, ...written, definitionId: made.definitionId };
  }

  /**
   * The thumbnail of a project component for Insert, in the opening `opening`, showing the variant options `variants`
   * chooses (see @shared/component-thumbs).
   */
  componentThumb(definitionId: unknown, opening: unknown, have?: unknown, variants?: unknown): Promise<ComponentThumb> {
    if (!perf.on) return this.thumbs.get(definitionId, opening, have, variants);
    // Each request the editor makes, and its answer as IPC serializes it (scripts/perf: the thumbs scenario).
    perf.count('thumbs.requests');
    perf.mark('thumbs.asked', { definitionId: typeof definitionId === 'string' ? definitionId : null });
    const end = perf.span('thumbs.answered', { definitionId: typeof definitionId === 'string' ? definitionId : null });
    return this.thumbs.get(definitionId, opening, have, variants).then(
      (r) => {
        const bytes = serializedSize(r);
        if (bytes !== null) perf.count('thumbs.bytes', bytes);
        end({ state: r.state, picture: r.state === 'ready' && !!r.url, bytes });
        return r;
      },
      (e: unknown) => {
        end({ state: 'error', bytes: null });
        throw e;
      }
    );
  }

  /** Remove a prepared component preview's files. */
  async releaseComponentPreview(key: unknown): Promise<void> {
    if (typeof key !== 'string') return;
    const root = this.componentPreviews.get(key);
    if (!root) return;
    this.componentPreviews.delete(key);
    await removeComponentPreview(root, key).catch(() => undefined);
  }

  /** Look for the library's image files again, and tell the window when what is missing changed. */
  private async checkAssetFiles(session: ProjectSession): Promise<void> {
    // A folder that is gone is reported as that, not as every picture missing, and nothing is made at its old address.
    if (await session.checkFolder()) return;
    const changed = await session.refreshAssetFiles().catch(() => false);
    if (changed && this.session === session) this.broadcast();
    // The website's icons follow a favicon file put back or replaced in the folder.
    await session.refreshSiteIcons().catch(() => null);
  }

  /**
   * Accept valid external edits to canonical documents and authored code components, and notice image files being
   * moved out of (or back into) static/assets/.
   */
  private watchExternalChanges(session: ProjectSession, opts: { owed?: boolean; look?: boolean } = {}) {
    for (const w of this.watchers) w.close();
    this.watchers = [];
    this.unwatched.clear();
    // A folder moved with a parent of it may tell no watch, and the lock heartbeat (none while read-only) is slow: the
    // folder is looked for every second, one look at a time, whatever the watches are reporting.
    if (this.folderPoll) clearInterval(this.folderPoll);
    let lookingForFolder = false;
    this.folderPoll = setInterval(() => {
      if (lookingForFolder || this.session !== session) return;
      lookingForFolder = true;
      void session
        .checkFolder()
        .catch(() => false)
        .finally(() => (lookingForFolder = false));
    }, FOLDER_POLL_MS);
    this.folderPoll.unref?.();
    if (this.assetTimer) clearTimeout(this.assetTimer);
    this.assetTimer = null;
    const onAssetChange = () => {
      if (this.assetTimer) clearTimeout(this.assetTimer);
      this.assetTimer = setTimeout(() => {
        this.assetTimer = null;
        if (this.session === session) void this.checkAssetFiles(session);
      }, 300);
    };
    // A platform watch can stay silent for a freshly created project folder. Directory metadata is cheap to check
    // and changes when an asset is added or removed, so it can wake the same full asset check as the watch.
    if (this.assetPoll) clearInterval(this.assetPoll);
    const assetsDir = join(session.dir, 'static', 'assets');
    const assetStamp = () => {
      try {
        const s = statSync(assetsDir);
        return `${s.dev}:${s.ino}:${s.mtimeMs}:${s.ctimeMs}`;
      } catch {
        return '';
      }
    };
    let lastAssetStamp = assetStamp();
    this.assetPoll = setInterval(() => {
      if (this.session !== session) return;
      const next = assetStamp();
      if (next === lastAssetStamp) return;
      lastAssetStamp = next;
      onAssetChange();
    }, FOLDER_POLL_MS);
    this.assetPoll.unref?.();
    // static/ rather than static/assets/, so the assets folder itself being removed or put back is seen too.
    try {
      const dir = join(session.dir, 'static');
      if (existsSync(dir)) {
        // An event without a file name may be about anything in static/, so it is looked at too.
        this.watchers.push(
          this.watchFolder(session, dir, (_e, f) => {
            this.publishingSoon();
            if (!f || /^assets([\\/]|$)/.test(f)) onAssetChange();
          })
        );
      } else this.unwatched.add('static');
    } catch {
      /* watching is best-effort: the check still runs when the library changes and before every export */
    }
    // The files the watch has named since the last look. The look is owed in full (as every look was before the app
    // could tell its own saves) when the one before it was refused or failed, when a watch told of a change without
    // naming it, and for good once a watch has ended: the app's own saves name only files that hold what it wrote, and a
    // change named nowhere could be anywhere. Watches put back after a close that failed owe one too: what they had
    // been told went with the old ones, and so does a watch that could not be made. Looks run one after another, each
    // deciding once the one before has finished, and only while these watches are the ones in place.
    const generation = ++this.watchGeneration;
    const current = () => this.watchGeneration === generation && this.session === session;
    let named = new Set<string>();
    let owed = !!opts.owed;
    let blind = false;
    let looking: Promise<void> = Promise.resolve();
    // The generated files (src/routes/, src/lib/siteorigin/generated/) the watch has named since the last look, and
    // whether every one the app claims is owed a look (#2237): an edit made to one outside the app is named in Project
    // health as soon as it is saved, or the editor window is focused again, never only at the next save.
    let generatedNamed = new Set<string>();
    // Watches put back owe a look at every one too: what the ones they replace had been told went with them.
    let generatedOwed = !!opts.owed;
    let generatedBlind = false;
    const look = async () => {
      if (!current() || this.aiBusy()) return;
      const paths = named;
      const whole = owed || blind;
      named = new Set();
      owed = false;
      if (paths.size || whole) {
        const r = await (whole ? session.reloadFromDisk() : session.reloadChanged(paths)).catch((e: Error) => ({ ok: false, message: e.message }));
        if (!r.ok) owed = true;
        if (!r.ok && r.message && r.message !== 'Busy') this.send('runtime:status', this.runtimeStatus());
      }
      // Looked at whatever became of the documents' look: generated files are the app's to compare, never to read in.
      // An AI request asked for meanwhile has the project first; what was named waits for the look after it.
      if (!current() || this.aiBusy()) return;
      const files = generatedNamed;
      const all = generatedOwed || generatedBlind;
      generatedNamed = new Set();
      generatedOwed = false;
      if (!files.size && !all) return;
      const g = await session.checkGeneratedFiles(all ? undefined : files).catch(() => 'checked' as const);
      // An AI request took the project first: what was named waits for the look after it.
      if (g === 'busy') {
        if (all) generatedOwed = true;
        for (const f of files) generatedNamed.add(f);
      }
    };
    const onChange = (path: string | null) => {
      this.publishingSoon();
      if (path === null) owed = true;
      else named.add(path);
      lookSoon();
    };
    const onGeneratedChange = (path: string | null) => {
      this.publishingSoon();
      if (path === null) generatedOwed = true;
      else generatedNamed.add(path);
      lookSoon();
    };
    // A change told while an AI request held the project waited for it, with no later one to bring it to a look.
    this.lookAfterAi = () => {
      if (current() && (named.size || owed || generatedNamed.size || generatedOwed)) lookSoon();
    };
    this.lookAtGenerated = () => {
      if (!current()) return;
      // A watch that ended, or a folder that was not there to watch, is put back once it can be: the full look that
      // owes covers the generated files too.
      if ([...this.unwatched].some((rel) => existsSync(join(session.dir, rel)))) this.watchExternalChanges(session, { owed: true, look: true });
      else onGeneratedChange(null);
    };
    const lookSoon = () => {
      if (this.watchTimer) clearTimeout(this.watchTimer);
      this.watchTimer = setTimeout(async () => {
        // The watch has seen the documents change and gone quiet: what follows is the look at them.
        perf.mark('controller.watchFired');
        // Not now: what was named waits for the next look.
        if (!current() || this.aiBusy()) return;
        if (await session.checkFolder()) return;
        looking = looking.then(look).catch(() => undefined);
        await looking;
      }, 400);
    };
    // Watch src/lib/siteorigin (not just custom/) so a custom folder created later is still seen; its generated/ folder
    // and src/routes/ hold generated files, which are only compared with what the app wrote there.
    for (const [rel, accept, documents] of [
      // Only the generated manifest itself is left out: a collection or entry may have any name.
      ['siteorigin', (f: string) => f !== 'generated-manifest.json', true],
      ['src/lib/siteorigin', (f: string) => f.startsWith('custom'), true],
      ['src/routes', () => false, false]
    ] as const) {
      const dir = join(session.dir, rel);
      const generated = rel !== 'siteorigin';
      // What a watch of the documents could not tell of could be anywhere in them; one of generated files alone costs
      // a look at every generated file instead.
      const unseen = () => {
        if (documents) blind = true;
        if (generated) generatedBlind = true;
      };
      try {
        if (!existsSync(dir)) {
          unseen();
          this.unwatched.add(rel);
          continue;
        }
        // A file rewritten in place by another program can leave the macOS watch of a whole tree silent: generated
        // files are followed as the preview's copy follows them (watchStageSources), by the tree watch, which also
        // looks at each file's stat every few seconds.
        const w = this.watchFolder(session, dir, (_e, f) => {
          // Told of a change without its name: the folder itself (which ends the watch, or comes under its own name),
          // or anything in it.
          if (!f || f === basename(dir)) {
            if (f === '') {
              unseen();
              this.unwatched.add(rel);
            }
            if (generated) onGeneratedChange(null);
            if (documents) onChange(null);
            return;
          }
          const name = f.split(sep).join('/');
          if (name.endsWith('.tmp')) return;
          if (accept(name)) onChange(`${rel}/${name}`);
          // Anything else is compared only when the app claims it; a folder named stands for every file in it.
          else if (generated) onGeneratedChange(`${rel}/${name}`);
        }, generated && process.platform === 'darwin');
        // What it would have told of from now on is not known: looked at in full soon, and at every look after.
        w.on('error', () => {
          unseen();
          this.unwatched.add(rel);
          if (generated) onGeneratedChange(null);
          if (documents) onChange(null);
        });
        this.watchers.push(w);
      } catch {
        /* watching is best-effort, and a folder not watched could hold anything */
        unseen();
      }
    }
    if (opts.look) onChange(null);
  }

  /**
   * Reinstall the website's tools from scratch (the dependency manager's repair action). It runs with the other preview
   * work, so closing waits for it, and stops at each step once the project is closed or taken over.
   */
  repairDependencies(): Promise<void> {
    return this.enqueue(async () => {
      const s = this.session;
      if (!s || s.readOnly) return;
      await this.stopPreview();
      // The tools belong to whoever holds the project now.
      const owned = async () => this.session === s && (await s.stillOwner());
      if (!(await owned())) return;
      this.status({ state: 'preparing', message: 'Reinstalling website tools…' });
      // While the files go, a website build copies none of the tools. They are unmarked first (the marker, npm's own record
      // and the app's note of it), so tools left part removed are never taken for set up, nor kept by the setup that
      // follows, which installs them all from nothing; it is
      // tracked as every install is (startRuntimeChecked).
      const done = this.changingTools();
      const stillOwned = async () => {
        if (!(await owned())) throw new Error('Canceled');
      };
      try {
        await unmarkTools(s.dir, stillOwned);
        await stillOwned();
        await fs.rm(join(s.dir, 'node_modules'), { recursive: true, force: true });
      } catch (e) {
        // Taken over or closed meanwhile: the tools are someone else's now.
        if ((e as Error).message === 'Canceled') return;
        this.status({ state: 'error', message: friendlyError((e as Error).message), detail: (e as Error).message });
        return;
      } finally {
        // The tools are about to be set up again, not missing, until the preview has looked at them once more.
        this.toolsLooked.delete(s);
        done();
      }
      await this.startRuntimeNow();
    });
  }

  /** Why the open project's npm packages can't be changed now (#1480), or null when they can. */
  private async packagesLocked(s: ProjectSession): Promise<string | null> {
    if (s.readOnly) return s.readOnly.reason;
    if (!(await loadSettings()).settings.developerMode) return 'Turn on Developer mode in Settings to change the project’s packages.';
    // The package files are part of what the author trusted: changed outside the app, they are reviewed first.
    if (!(await isTrusted(s.dir, await configHash(s.dir)))) return TRUST_CHANGED;
    return null;
  }

  /** The open project's npm packages (#1480), as Project health lists them, and why they can't be changed now. */
  async projectPackages(): Promise<ProjectPackages> {
    const s = this.session;
    if (!s) return { packages: [], locked: 'No project is open.' };
    // A package.json that is there but can't be read is said so, never listed as one with no packages.
    const pkg = await fs.readFile(join(s.dir, 'package.json'), 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(new Error(`package.json can’t be read: ${e.message}`))));
    const packages = await listPackages(s.dir, pkg);
    return { packages, locked: await this.packagesLocked(s) };
  }

  /**
   * Add or update (`{ add }`) or remove (`{ remove }`) one npm package of the project open as `opening` (#1480). npm
   * works out the new package files in a private folder first, while the preview runs on, so a change it refuses leaves
   * the project as it was. Then the preview stops, and the two files are written as every write into the project is
   * (writeFence): only when the build settings are still the ones npm started from, and a package being removed is
   * still imported by no code component. They are trusted as written, the author having made the change here, with the
   * rest of the build settings as they were trusted, so one changed meanwhile outside the app is still reviewed. The
   * preview then sets the website tools up for the new files, as for any changed lock, and starts again.
   */
  async changeProjectPackage(change: unknown, opening: unknown): Promise<{ ok: boolean; message?: string }> {
    const s = this.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey) return { ok: false, message: PACKAGES_CLOSED };
    let result: { ok: boolean; message?: string } = { ok: false, message: PACKAGES_CLOSED };
    await this.enqueue(async () => {
      result = await this.changePackageNow(s, opening, change);
    });
    return result;
  }

  private async changePackageNow(s: ProjectSession, opening: string, change: unknown): Promise<{ ok: boolean; message?: string }> {
    const closed = { ok: false, message: PACKAGES_CLOSED };
    // Registered before anything is waited for: a close or takeover from here on stops npm (prepareAbort), as it stops
    // an install, and one that came while something was read is seen before npm starts.
    const abort = new AbortController();
    this.prepareAbort = abort;
    const gone = () => this.session !== s || this.workspaceKey !== opening || !!this.closing;
    const stopped = () => (gone() ? closed : abort.signal.aborted ? { ok: false, message: s.readOnly?.reason ?? READ_ONLY } : null);
    let req: Extract<ReturnType<typeof packageRequest>, { ok: true }>;
    let before: ConfigFiles;
    let npmrc: string | null;
    let files: PackageFiles;
    try {
      if (gone()) return closed;
      const locked = await this.packagesLocked(s);
      if (locked) return stopped() ?? { ok: false, message: locked };
      before = await readConfig(s.dir);
      // What npm starts from is what was trusted, byte for byte.
      if (!(await isTrusted(s.dir, hashConfig(before)))) return stopped() ?? { ok: false, message: TRUST_CHANGED };
      const asked = packageRequest(change, before['package.json']);
      if (!asked.ok) return asked;
      req = asked;
      const users = req.verb === 'remove' ? await s.packageUsers(req.name) : [];
      if (users.length) return stopped() ?? { ok: false, message: packageInUse(req.name, users) };
      if (before['package.json'] === null) return { ok: false, message: 'The project has no package.json, so it has no packages to change.' };
      // The project's own npm settings (its registry) decide what npm finds: settings it can't read are never taken for none.
      try {
        npmrc = await readNpmrc(s.dir);
      } catch (e) {
        return { ok: false, message: `The project’s npm settings (.npmrc) can’t be read: ${(e as Error).message}` };
      }
      const halt = stopped();
      if (halt) return halt;
      try {
        files = await resolvePackageFiles({ 'package.json': before['package.json'], 'package-lock.json': before['package-lock.json'] ?? '', '.npmrc': npmrc }, req.command, req.options, req.spec, abort.signal);
      } catch (e) {
        return stopped() ?? { ok: false, message: packageFailure(req, e) };
      }
    } finally {
      if (this.prepareAbort === abort) this.prepareAbort = null;
    }
    const halt = stopped();
    if (halt) return halt;
    // npm says it succeeded: what it wrote must say so too (an `.npmrc` of the author's can tell it to change nothing).
    const declared = declaredVersion(files['package.json'], req.name);
    if ((req.verb === 'remove') !== (declared === null)) return { ok: false, message: `npm didn’t change the project’s package files for “${req.name}”, so nothing was changed. Check the project’s npm settings (.npmrc).` };
    // An update keeps the package where package.json had it (npm settings can move one: `save-prod` turns a peer into a dependency).
    if (req.verb === 'update' && placeOf(files['package.json'], req.name) !== placeOf(before['package.json'], req.name)) return { ok: false, message: `npm would move “${req.name}” to another part of package.json (the project’s npm settings ask for that), so nothing was changed. Check the project’s .npmrc.` };
    if (files['package.json'] === before['package.json'] && files['package-lock.json'] === before['package-lock.json']) return { ok: true, message: `The project already has that version of “${req.name}”.` };
    await this.stopPreview();
    // Set in the write, which TypeScript does not follow into.
    let result = null as { ok: boolean; message?: string } | null;
    let done: (() => void) | null = null;
    try {
      const wrote = await this.writeFence(s)(async () => {
        if (gone()) return void (result = closed);
        // Settings changed meanwhile: what was asked with Developer mode on lands only while it still is.
        if (!(await loadSettings()).settings.developerMode) return void (result = { ok: false, message: 'Developer mode was turned off, so the project’s packages were not changed.' });
        const using = req.verb === 'remove' ? await s.packageUsers(req.name) : [];
        if (using.length) return void (result = { ok: false, message: packageInUse(req.name, using) });
        const changedMeanwhile = { ok: false, message: 'The project’s build settings changed while the package was being worked out, so nothing was changed. Try again.' };
        // The website tools are changing from here: a website build copying them meanwhile is called off (toolsWork).
        done = this.changingTools();
        // Right before the files are replaced, the build settings and npm settings are still what npm started from. The
        // tools' marker stays: it is for the files as they were, so it says nothing of the new ones, and the tools are
        // still set up for the old ones should the change not land.
        const ready = async () => {
          const now = await readConfig(s.dir);
          return !CONFIG_FILES.some((f) => now[f] !== before[f]) && (await readNpmrc(s.dir).catch(() => undefined)) === npmrc;
        };
        if (!(await writePackageFiles(s.dir, files, before, ready))) return void (result = changedMeanwhile);
        // Set up again for the new files, not missing, until the preview has looked at them once more.
        this.toolsLooked.delete(s);
        try {
          // Trusted as written, with the rest of the build settings as they were trusted.
          await trust(s.dir, hashConfig({ ...before, ...files }));
        } catch (e) {
          return void (result = { ok: false, message: `The package files changed, but saving them as trusted failed (${(e as Error).message}). They are used until SiteOrigin Builder restarts, which then asks to review them.` });
        }
        result = { ok: true };
      });
      if (!wrote) result ??= gone() ? closed : { ok: false, message: s.readOnly?.reason ?? READ_ONLY };
    } catch (e) {
      result = { ok: false, message: `The project’s package files couldn’t be written: ${friendlyError((e as Error).message)}` };
    } finally {
      (done as (() => void) | null)?.();
    }
    // The preview starts again either way: on the new files, setting the website tools up for them first, or as it was.
    if (!gone()) await this.startRuntimeNow();
    if (!result?.ok) return result ?? closed;
    const what = req.verb === 'remove' ? `Removed “${req.name}”.` : `${req.verb === 'add' ? 'Added' : 'Updated'} “${req.name}” ${declared}.`;
    if (gone()) return { ok: true, message: what };
    return (await dependenciesReady(s.dir)) ? { ok: true, message: what } : { ok: true, message: `${what} The website tools couldn’t be set up for it yet: Project health says why.` };
  }

  /** The website tools in the project's folder are being changed until the function returned is called (toolsWork). */
  private changingTools(): () => void {
    this.toolsWork.running++;
    this.toolsWork.begun++;
    let ended = false;
    return () => {
      if (!ended) this.toolsWork.running--;
      ended = true;
    };
  }

  /**
   * Why the website cannot be built with the open project's tools now, or null (#1395): they are being set up or
   * reinstalled, or they are not set up, because setting them up failed or has not begun yet. A build copies them first,
   * so one started meanwhile would build from a half-installed copy and fail in ways that name nothing of the project.
   */
  private async toolsUnready(s: ProjectSession): Promise<string | null> {
    if (this.toolsWork.running > 0) return TOOLS_SETTING_UP;
    if (await dependenciesReady(s.dir)) return null;
    if (this.toolsWork.running > 0) return TOOLS_SETTING_UP;
    // Not set up, and nothing setting them up. The preview stopped before setting them up (it says why, and Project
    // health shows it), or has not looked at them yet for this opening, which it is about to; or it found them set up
    // and they have changed since, which only a reinstall puts right.
    const runtime = this.session === s ? this.runtimeStatus() : null;
    if (runtime?.state === 'error' && runtime.message === TRUST_CHANGED) return TRUST_CHANGED;
    // The package files are part of what the author trusted: changed outside the app, they are reviewed before any
    // reinstall removes the tools they replace.
    if (!(await isTrusted(s.dir, await configHash(s.dir)))) return TRUST_CHANGED;
    if (runtime?.state === 'error') return TOOLS_FAILED;
    return this.toolsLooked.has(s) ? TOOLS_MISSING : TOOLS_SETTING_UP;
  }

  /**
   * The switch to a project opened or created beside the open one: what is being typed in the open project is saved,
   * then it closes. Not ok, with the open project still open, when the author keeps editing, when its close fails, or
   * when it was closed meanwhile by something else (quitting, say), which the replacement must not undo.
   */
  private async makeWay(since: number, signal?: AbortSignal, committing?: () => void): Promise<{ ok: boolean; message?: string }> {
    if (!(await this.mayLeave())) return { ok: false };
    if (signal?.aborted) return { ok: false, message: friendlyError('Canceled') };
    // An ordinary close already under way when this switch began is joined below; one since then, or quitting, wins.
    if (this.quitting || this.closings !== since) return { ok: false };
    // One handover at a time: from the close until the replacement is attached, no other switch may close anything.
    if (this.handingOver) return { ok: false, message: 'Another project is opening. Try again once it is open.' };
    committing?.();
    this.handingOver = true;
    try {
      await this.close();
    } catch (e) {
      // A close that failed part way, with the project already gone, leaves nothing to go back to.
      if (this.session) {
        this.handingOver = false;
        return { ok: false, message: `The open project could not be closed: ${(e as Error).message}` };
      }
    }
    return { ok: true };
  }

  /** Whether the open project may be unloaded: the editor saves what is still being typed first, or the author
   *  chooses to keep editing a change that cannot be saved. */
  async mayLeave(): Promise<boolean> {
    // Already closing: leaving was settled when that close was allowed.
    // Another computer's project shown as a guest (#766) has typing to settle too: it is sent to the host first.
    if ((!this.session && !this.remote.active) || this.closing || !this.beforeLeave) return true;
    return this.beforeLeave();
  }

  /** Close the project when the author asks to (Close Project, a new project): pending edits are saved first. */
  async closeProject(): Promise<{ ok: boolean }> {
    if (!(await this.mayLeave())) return { ok: false };
    await this.close();
    return { ok: true };
  }

  /** Close the project. A close already under way is joined, so quitting waits for its preview copy to go too. */
  close(): Promise<void> {
    const [key, session] = [this.workspaceKey, this.session];
    // A close that fails leaves the project open and editable under the same opening, and tells the editor.
    this.closing ??= timed('controller.close', () => this.closeNow())().catch((e) => { if (session && this.session === session && !this.workspaceKey) (this.workspaceKey = key), this.watchExternalChanges(session, { owed: true }), this.onOpeningChange?.(), this.broadcast(); throw e; }).finally(() => (this.closing = null));
    return this.closing;
  }

  get isClosing(): boolean {
    return !!this.closing;
  }

  private async closeNow() {
    // A publish to a Git repository goes no further once the close begins: nothing is sent for a project going away.
    this.gitPublishRun?.abort();
    // Nor does a web server's Test and connect (#3161): nothing more is made or written on the server.
    for (const b of this.webServerSaves) b.abort();
    // Nor a change to its app's variables (#3342): one sent already is left to the server.
    for (const b of this.webServerEnvRuns) b.abort();
    // The opening a picture of its page under way belongs to (#1766), until the close lets it go below.
    this.keptClosing = this.workspaceKey;
    for (const w of this.watchers) w.close();
    this.watchers = [];
    this.unwatched.clear();
    this.watchGeneration++;
    // Its watches' look holds the closed session: let it go with them.
    this.lookAfterAi = () => undefined;
    this.lookAtGenerated = () => undefined;
    if (this.watchTimer) clearTimeout(this.watchTimer);
    this.watchTimer = null;
    if (this.assetTimer) clearTimeout(this.assetTimer);
    this.assetTimer = null;
    if (this.assetPoll) clearInterval(this.assetPoll);
    this.assetPoll = null;
    if (this.folderTimer) clearTimeout(this.folderTimer);
    this.folderTimer = null;
    if (this.folderPoll) clearInterval(this.folderPoll);
    this.folderPoll = null;
    // Quitting: a project still opening never gets to take over the preview started for it, nor one pointed at on
    // Welcome; each has exited, and let its lock go, before the app does.
    if (this.quitting) {
      await this.dropEarly();
      await this.dropWarm();
    }
    const s = this.session;
    if (!s) {
      this.keptClosing = null;
      return this.endExports();
    }
    this.closings++;
    // A posts import being read or reviewed belongs to this project, and so does its plan on disk (waited for below,
    // once nothing more of the project is taken in). One still being read or kept is no one's now.
    this.postReviews++;
    this.setPostImport(null);
    stopPostReads();
    // So does a source being synced: its worker is ended, and a reply already in nothing lands.
    for (const sync of this.sourceSyncs) sync.abort();
    this.sourceSyncs.clear();
    // And a Shopify store being tested or read (#3218); a demo website allowed was for this opening alone.
    for (const run of this.shopifyRuns) run.abort();
    this.shopifyRuns.clear();
    this.shopifyDemoFor = null;
    stopSourceSyncs();
    // Workspace state belongs to the project it was saved in: accept no more of it, and write it before the lock goes.
    this.workspaceKey = null;
    this.onOpeningChange?.();
    // The code workspace's checks belong to it too: a test run's processes are ended before the lock goes (waited below).
    const checksEnded = this.stopProjectChecks();
    await this.settleReviews();
    // A live session ends with its project: guests lose the preview now, and the relay is told (waited for below).
    const liveEnded = this.live.end();
    await this.onSessionClosing?.();
    // Written while this is still the open project, and only while it is still this app's: the lock is read again
    // first, so a takeover the heartbeat has not seen yet makes it read-only, which writes nothing.
    await s.stillOwner().catch(() => false);
    await this.flushLocalState();
    // One more try if that write failed: this is the last chance before the lock goes.
    if (this.localDirty) await this.flushLocalState();
    // A picture of the page under way, or asked for, gets a moment to be kept for the next opening (#1766), while the
    // project and its preview are still as the editor left them and the editor's saves to it are no longer taken.
    if (this.kept?.busy) await this.kept.flush(s.dir);
    // From here preview work still under way finds the project gone and starts nothing; an install into the folder is
    // cancelled. Close waits for that work (a copy being made, a removal) before letting the lock go.
    if (this.session === s) this.session = null;
    if (this.formerOffer?.s === s) this.formerOffer = null;
    // Its notes go with it: a change to them still being made ends as it would, but tells nobody (noteChange).
    if (this.notesStore?.session === s) this.notesStore = null;
    // From here the project is gone, whatever fails while it is put away, so the editor is always told: a project
    // opened next must never be shown over what is left of this one.
    try {
      // The exported websites' previews belong to the project that exported them. A close that failed before this
      // point leaves the project open, and its previews with it.
      this.endExports();
      this.prepareAbort?.abort();
      // Nothing the project kept running waits out its idle time at Welcome: the media workers end once the work
      // already asked of them is done, the thumbnails' hidden window closes (before the preview server it shows
      // stops), and the thumbnails kept in memory go. Each starts again when the next project needs it.
      releaseMediaWorkers();
      this.thumbs.forget();
      this.turnCaptures.forget();
      this.onSessionClosed?.();
      // The editor lets go of the preview before its server stops, so a page still loading there never finds it gone.
      this.send('runtime:status', { state: 'idle' });
      await this.stopPreview();
      await this.runtimeQueue;
      await this.stopPreview();
      // Closed before its start took over the server started while it opened (Close Project during attach).
      await this.dropEarly(s);
      await liveEnded;
      await checksEnded;
      // Its export history is written in full while this app still holds the folder (#2137).
      await this.exportHistoryWrites;
      await s.close();
      // Its entry in Recent projects leaves with the name it has now, whichever way it was left: back to Welcome or
      // for another project. A list that cannot be saved never stops the close.
      if (!s.readOnly) await renameRecent(s.dir, projectDisplayName(s.state)).catch(() => undefined);
    } finally {
      // The next project loads its own workspace state, or starts empty. Nothing of this one is kept for guests (the
      // live session has ended, which let go of it too).
      this.localState = {};
      this.sourceSyncStatus = {};
      this.locatedChecks.clear();
      this.keptPage = null;
      this.keptClosing = null;
      this.kept?.stop(s.dir);
      // A preview at rest went with the project.
      this.previewRest = 'none';
      this.shared = null;
      // The editor's copy is let go of before the editor is told, so a send that fails cannot keep it.
      this.forgetEditorCopy();
      this.send('project:closed');
    }
  }

  /**
   * Copy the open project to a new folder named after `opts.name` in `opts.parentDir` (#176), as the opening it was
   * chosen in left it. The copy gets its own project ID and keeps the name it is given in Recent projects and the
   * toolbar (`workingCopyName`), whatever its site is called; the site's visitor-facing name and every page are copied
   * as they are. A fresh site (`mode: 'fresh'`, #2133) is the same copy started over for another client: named `name`,
   * with none of the original's client details, brief or to-do list (engine/fresh-site.ts). The new folder is claimed first, so a folder already there (empty or not, another copy's or an
   * export's) is never taken over, and the copy is built in a private folder beside it and moved into place in one
   * step, so a copy that fails leaves nothing behind. The open project stays open, and nothing in its folder is
   * written. Quitting waits for a copy under way. While the folder does not hold every change yet (the AI is still
   * making changes, or a save failed or did not finish), nothing is copied and the reason is given (#1373).
   */
  async duplicate(opts: DuplicateProjectOptions): Promise<DuplicateProjectResult> {
    if (this.quitting) return { ok: false, field: 'form', message: 'SiteOrigin Builder is quitting, so the project was not copied.' };
    const run = this.duplicateProject(opts);
    this.duplicates.add(run);
    try {
      return await run;
    } finally {
      this.duplicates.delete(run);
    }
  }

  /** Wait for every copy under way (quitting): each finishes, or removes what it made. */
  async settleDuplicates(): Promise<void> {
    while (this.duplicates.size) await Promise.all([...this.duplicates].map((run) => run.catch(() => undefined)));
  }

  get isDuplicating(): boolean {
    return this.duplicates.size > 0;
  }

  /**
   * Why the project's folder does not hold every change made to it yet, as Export asks (#753): the AI is still making
   * changes (Stop would take them back), a save did not finish, or a change failed to save. Null when it does.
   */
  private duplicateBlocked(s: ProjectSession): string | null {
    if (this.aiBusy()) return 'Wait for the AI to finish before duplicating the project.';
    if (s.saveUnfinished) return 'A save did not finish, so the project’s files may be out of date. Close and reopen the project, then duplicate it.';
    if (s.saveFailure) return 'A change could not be saved, so the copy would leave it out. Make the change again (Project health says what went wrong), then duplicate the project.';
    return null;
  }

  private async duplicateProject(opts: DuplicateProjectOptions): Promise<DuplicateProjectResult> {
    const s = this.session;
    const stale = { ok: false as const, field: 'form' as const, message: 'The project was closed or opened again before it was copied. Choose Duplicate project again.' };
    const current = () => this.session === s && this.workspaceKey === opts.opening;
    if (!s || !opts || !current()) return stale;
    const name = typeof opts.name === 'string' ? opts.name.replace(/\s+/g, ' ').trim() : '';
    if (!name) return { ok: false, field: 'name', message: 'Enter a name for the copy.' };
    if (name.length > MAX_COPY_NAME) return { ok: false, field: 'name', message: `Use a name of up to ${MAX_COPY_NAME} characters.` };
    if (typeof opts.parentDir !== 'string' || !isAbsolute(opts.parentDir)) return { ok: false, field: 'location', message: 'Choose a folder for the copy.' };
    const dest = join(opts.parentDir, projectFolderName(name));
    // The copy would land inside the folder it copies, and write into a project that may be read-only here. Named after
    // the project's own folder, beside it, it is that folder: a folder by that name is already there, which another
    // name answers, as for any other.
    const original = existsSync(dest) && canonicalDir(dest) === s.dir;
    if (!original && isInside(s.dir, dest)) return { ok: false, field: 'location', message: 'Choose a folder outside the project folder.' };
    // Judged by where the copy goes, not the project's own folder: a copy made elsewhere is the way out of one (#1366).
    const unservable = unservableLocation(opts.parentDir);
    if (unservable) return { ok: false, field: 'location', message: unservable };
    // A folder by the copy's name: another name answers it as well as another folder does.
    const taken = { ok: false as const, field: 'name' as const, message: `A folder named “${basename(dest)}” is already there. Choose another name or folder.` };
    // A change the project does not hold yet would be left out of the copy without a word (#1373): no folder is made.
    const unsaved = this.duplicateBlocked(s);
    if (unsaved) return { ok: false, field: 'form', message: unsaved };
    // Claimed in the folder the author chose, which must still be there: a folder renamed or removed meanwhile is not
    // made again under its old name.
    try {
      await fs.mkdir(dest);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return taken;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, field: 'location', message: `${opts.parentDir} is no longer there. Choose another folder.` };
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return { ok: false, field: 'location', message: `SiteOrigin Builder does not have permission to write to ${opts.parentDir}. Choose another folder.` };
      if (code === 'ENOSPC') return { ok: false, field: 'form', message: 'Your disk is full. Free up some space and try again.' };
      return { ok: false, field: 'location', message: `The copy could not be made in ${opts.parentDir}: ${(e as Error).message}` };
    }
    const tmp = `${dest}.${randomUUID()}.tmp`;
    // The claim is this attempt's to remove until the move begins: Windows lets go of it then, and a folder made in
    // its place meanwhile is someone else's.
    let claimed = true;
    // The copy is its own project, under its own ID.
    const projectId = newId('p', 12);
    try {
      // Made beside the claim, never with folders above it: a parent moved meanwhile is not made again.
      await fs.mkdir(tmp);
      // Read in turn with the project's own writes, so a save never lands halfway through the copy, and only while the
      // opening it was asked in is still the open one.
      await s.exclusive(async () => {
        if (!current()) throw Object.assign(new Error('stale'), { code: 'STALE_OPENING' });
        // Asked again once the writes queued ahead of the copy have run: one of them may have failed, or the AI started.
        const unsaved = this.duplicateBlocked(s);
        if (unsaved) throw Object.assign(new Error(unsaved), { code: 'UNSAVED' });
        // The copy is the project itself, brief and to-do list and all, with its sources' settings as the project holds them, and as
        // the folder holds them too, so they match the collections copied beside them. A fresh site leaves out the
        // brief and to-do list, and rewrites the documents its client's details were in.
        const sources = await this.sourcesCopyProblem(s);
        if (sources) throw Object.assign(new Error(sources), { code: 'SOURCES' });
        const freshSite = opts.mode === 'fresh';
        await copyProjectSource(s.dir, tmp, { keepPrivate: !freshSite });
        await writeExportedSources(tmp, s.state, { keep: true });
        let kept = s.state;
        if (freshSite) {
          // Started over from the documents the copy holds, which a project open read-only here may hold newer than
          // it shows: nothing of the first client's in them is left behind.
          // The addresses an export delivered go unread: they are the first site's, whatever state their file is in.
          await fs.rm(join(tmp, PUBLISHED_FILE), { force: true });
          const staged = await readState(tmp);
          const fresh = structuredClone(staged);
          const problem = startFreshSite(fresh, name);
          if (problem) throw Object.assign(new Error(problem), { code: 'FRESH' });
          await writeChangedDocs(tmp, staged, fresh);
          kept = fresh;
        }
        // Not the files kept only for the original's undo and saved versions, which the copy doesn't take (#1378): by
        // everything the copy holds, its sources' settings and converters too.
        await leaveOutRetiredAssets(tmp, kept);
      });
      const manifestPath = join(tmp, MANIFEST_FILE);
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      manifest.projectId = projectId;
      manifest.name = name;
      manifest.workingCopyName = name;
      // Whether the writer's Publish updates the live site (#3069) was the first client's choice: a fresh site's host,
      // once one is connected, publishes from the writer only when its author turns that on.
      if (opts.mode === 'fresh') delete manifest.publishPostsLive;
      manifest.createdAt = new Date().toISOString();
      await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      await replaceEmptyFolder(tmp, dest, () => {
        if (process.platform === 'win32') claimed = false;
      });
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      // Only while it is still the empty folder claimed above.
      if (claimed) await fs.rmdir(dest).catch(() => undefined);
      const err = e as NodeJS.ErrnoException;
      if (err.code === 'STALE_OPENING') return stale;
      if (err.code === 'UNSAVED') return { ok: false, field: 'form', message: err.message };
      if (err.code === 'FRESH') return { ok: false, field: 'form', message: err.message };
      if (err.code === 'ENOENT' && !existsSync(opts.parentDir)) return { ok: false, field: 'location', message: `${opts.parentDir} is no longer there. Choose another folder.` };
      if (err.code === 'EEXIST') return taken;
      if (err.code === 'ENOSPC') return { ok: false, field: 'form', message: 'Your disk is full. Free up some space and try again.' };
      return { ok: false, field: 'form', message: `The project could not be copied: ${err.message}` };
    }
    const dir = canonicalDir(dest);
    // The copy is trusted only as the original is: setup files changed since it was trusted are asked about when the
    // copy is opened. Being trusted, and listed, are conveniences: the copy is made either way.
    await configHash(dir)
      .then(async (hash) => {
        if (await isTrusted(s.dir, hash)) await trust(dir, hash);
      })
      .catch(() => undefined);
    await addRecent(dir, name, projectId).catch(() => undefined);
    return { ok: true, dir, name };
  }

  /**
   * Remember workspace state (open page, tabs, unsent AI drafts) for the opening of the project the editor meant
   * (`key`, from its snapshot). A save for an opening that has started closing is dropped: it must never reach the
   * next project, or a later opening of the same one. The file is written shortly after the last change, and always
   * before the project closes.
   */
  saveLocalState(state: LocalWorkspaceState, key: string) {
    if (!this.session || !key || this.workspaceKey !== key) return;
    // Hiding Get started (or undoing that) is also the author's choice for the projects made after this one.
    const hidden = state.firstSteps?.hidden;
    if (hidden !== undefined && hidden !== !!this.localState.firstSteps?.hidden) void rememberGetStartedHidden(hidden).catch(() => undefined);
    if (Array.isArray(state.altReviews)) {
      for (const r of state.altReviews) if (typeof r?.entryId === 'string') this.locatedChecks.delete(r.entryId);
      if (this.locatedChecks.size) state = { ...state, altReviews: [...state.altReviews, ...this.locatedChecks.values()] };
    }
    this.localState = { ...this.localState, ...state };
    this.localDirty = true;
    if (this.localTimer) clearTimeout(this.localTimer);
    this.localTimer = setTimeout(() => void this.flushLocalState(), 300);
    // Sample content kept as it is leaves Project health (and what the AI is told) at once.
    if (state.keptSampleContent !== undefined || state.sampleFixtures !== undefined) {
      this.session.keepSamples(this.localState.keptSampleContent, this.localState.sampleFixtures);
      this.sendSnapshot();
      this.live.editorChanged();
    }
  }

  /**
   * A conversation being deleted in the opening `key` takes its unsent message and images with it, and is no longer
   * the one to reopen. Dropped from the workspace state before the delete starts, while the opening is sure to be
   * current, so a close during the delete can't keep them. Answers a function that puts them back, for a delete that
   * fails.
   */
  forgetConversation(id: string, key: string): () => void {
    if (!this.session || !key || this.workspaceKey !== key) return () => undefined;
    const { chatDrafts, chatImages, chatTextFiles, chatConversation, chatSiteGrants } = this.localState;
    const patch: LocalWorkspaceState = {};
    const back: LocalWorkspaceState = {};
    if (chatDrafts && Object.hasOwn(chatDrafts, id)) {
      patch.chatDrafts = Object.fromEntries(Object.entries(chatDrafts).filter(([k]) => k !== id));
      back.chatDrafts = { [id]: chatDrafts[id] };
    }
    if (chatImages && Object.hasOwn(chatImages, id)) {
      patch.chatImages = Object.fromEntries(Object.entries(chatImages).filter(([k]) => k !== id));
      back.chatImages = { [id]: chatImages[id] };
    }
    if (chatTextFiles && Object.hasOwn(chatTextFiles, id)) {
      patch.chatTextFiles = Object.fromEntries(Object.entries(chatTextFiles).filter(([k]) => k !== id));
      back.chatTextFiles = { [id]: chatTextFiles[id] };
    }
    if (chatSiteGrants && Object.hasOwn(chatSiteGrants, id)) {
      patch.chatSiteGrants = Object.fromEntries(Object.entries(chatSiteGrants).filter(([k]) => k !== id)) as Record<string, true>;
      back.chatSiteGrants = { [id]: true };
    }
    // Left out of the file when it is written: the project reopens on the conversation main shows first.
    if (chatConversation === id) (patch.chatConversation = undefined), (back.chatConversation = id);
    if (!Object.keys(patch).length) return () => undefined;
    this.saveLocalState(patch, key);
    return () => {
      if (this.workspaceKey !== key) return;
      const now = this.localState;
      this.saveLocalState(
        {
          ...(back.chatDrafts ? { chatDrafts: { ...now.chatDrafts, ...back.chatDrafts } } : {}),
          ...(back.chatImages ? { chatImages: { ...now.chatImages, ...back.chatImages } } : {}),
          ...(back.chatTextFiles ? { chatTextFiles: { ...now.chatTextFiles, ...back.chatTextFiles } } : {}),
          ...(back.chatSiteGrants ? { chatSiteGrants: { ...now.chatSiteGrants, ...back.chatSiteGrants } } : {}),
          // Only while no other conversation has been opened since.
          ...(back.chatConversation && now.chatConversation === undefined ? { chatConversation: back.chatConversation } : {})
        },
        key
      );
    };
  }

  /** The opening of the project that is open now (see saveLocalState), or null. */
  get openingKey(): string | null {
    return this.workspaceKey;
  }

  /**
   * Resolves once every write already queued for the open project has finished (Save waits on this), saying whether
   * they all reached the disk in the opening Save was pressed in (`opening`, from its snapshot; any, when not given):
   * false when that opening has started closing, a save did not finish, or the AI is still making changes (Stop takes
   * them back). It joins the end of the session's queue without taking the writer lock, so a later write never waits
   * on it.
   */
  async flush(opening?: string): Promise<boolean> {
    const s = this.session;
    const current = () => this.session === s && this.workspaceKey !== null && (opening === undefined || opening === this.workspaceKey);
    if (!s || !current()) return false;
    await s.exclusive(async () => undefined);
    return current() && !s.saveUnfinished && !this.aiBusy();
  }

  /** Write pending workspace state now. Writes run one at a time, in order, so an older state never lands last. */
  flushLocalState(): Promise<void> {
    if (this.localTimer) clearTimeout(this.localTimer);
    this.localTimer = null;
    const s = this.session;
    if (this.localDirty && s && !s.readOnly) {
      const file = s.local('workspace.json');
      const bytes = JSON.stringify(this.localState);
      // A failed write (a full disk) is tried again with the next change, or when the project closes. Each write
      // checks the lock first, so a project another app has taken over never gets this app's layout.
      this.localWrites = this.localWrites
        .then(async () => {
          if (await s.stillOwner()) await atomicWrite(file, bytes, { durable: false });
          // Not confirmed but not taken over either: kept for the next try.
          else if (this.session === s && !s.readOnly) this.localDirty = true;
        })
        .catch(() => {
          if (this.session === s) this.localDirty = true;
        });
    }
    this.localDirty = false;
    return this.localWrites;
  }

  // -------------------------------------------------------------------------
  // Editing
  // -------------------------------------------------------------------------

  apply(batch: EditBatch, opts: { label?: string; coalesceKey?: string; steps?: string[]; opening?: string } = {}): Promise<ApplyResult> {
    if (!editBatch(batch)) return Promise.resolve(badBatch(this.session));
    const checked = editOptions(opts);
    if (!checked) return Promise.resolve(otherOpening(this.session));
    // An edit's whole time in the main process, from the editor's request to its answer (src/shared/perf.ts).
    return timed('controller.apply', () => this.applyNow(batch, checked), (r) => ({ operations: Array.isArray(batch?.operations) ? batch.operations.length : 0, ok: r?.ok ?? false, revision: r?.revision ?? null }))();
  }

  private async applyNow(batch: EditBatch, opts: { label?: string; coalesceKey?: string; steps?: string[]; opening?: string }): Promise<ApplyResult> {
    const session = this.session;
    if (!session) return { ok: false, revision: 0, error: { code: 'INVALID_ARGUMENT', message: 'No project is open.', recoverable: false } };
    // Made in an opening of a project that has since started closing, closed or been switched away from (even
    // one reopened at the same folder): never applied to this one.
    if (opts.opening !== undefined && opts.opening !== this.workspaceKey) return { ok: false, revision: session.revision, error: { code: 'CONFLICT', message: 'The project was closed before this change could be saved.', recoverable: false } };
    // The AI owns the project from the moment it starts, before its run takes the session's write lock.
    if (this.aiBusy()) return { ok: false, revision: session.revision, error: { code: 'BUSY', message: 'The AI is making changes. Stop it before editing.', recoverable: true } };
    // Code, and copies that would make new code, need Developer mode: the session checks the batch as it applies it.
    const codeAllowed = (await loadSettings()).settings.developerMode;
    // A source's settings are saved only once they have been tested against what the source has (saveSource).
    if (batch.operations.some((o) => (o as { type?: unknown })?.type === 'source.upsert'))
      return { ok: false, revision: session.revision, error: { code: 'INVALID_ARGUMENT', message: 'A source’s settings are saved from Connect external source, which tests them first.', recoverable: true } };
    // So is the site's Shopify connection, and a product or collection chosen again from its store (#3218).
    if (batch.operations.some((o) => !!o && typeof o === 'object' && isShopifyOp(o as EditOperation)))
      return { ok: false, revision: session.revision, error: { code: 'INVALID_ARGUMENT', message: 'The site’s Shopify connection is changed in Site settings > Shopify, which tests the store first.', recoverable: true } };
    // An edit belongs to the project it was made in: one closing, closed or switched meanwhile never receives it.
    if (this.session !== session || this.closing) return { ok: false, revision: session.revision, error: { code: 'CONFLICT', message: 'The project was closed before this change could be saved.', recoverable: false } };
    return written(session, session.apply(batch, { label: opts.label ?? batchLabel(batch) ?? 'Edit', coalesceKey: opts.coalesceKey, ...(opts.steps ? { steps: opts.steps } : {}), source: 'user', codeAllowed }));
  }

  /**
   * Save the author's held edit while AI request `runId` waits for their answer, without stopping it (#1281): see
   * ProjectSession.apply's `asking`. Admitted before anything is awaited, so an answer given after this waits for the
   * save, and the request hears what it changed with the answer; one given before it refuses the save.
   */
  async saveWhileAsking(batch: EditBatch, opts: { runId?: unknown; base?: unknown; label?: string; opening?: string } = {}): Promise<ApplyResult> {
    if (!editBatch(batch)) return badBatch(this.session);
    const checked = editOptions(opts);
    if (!checked) return otherOpening(this.session);
    opts = { ...checked, runId: (opts as { runId?: unknown } | null)?.runId, base: (opts as { base?: unknown } | null)?.base };
    const session = this.session;
    if (!session) return { ok: false, revision: 0, error: { code: 'INVALID_ARGUMENT', message: 'No project is open.', recoverable: false } };
    const closed: ApplyResult = { ok: false, revision: session.revision, error: { code: 'CONFLICT', message: 'The project was closed before this change could be saved.', recoverable: false } };
    if (opts.opening !== undefined && opts.opening !== this.workspaceKey) return closed;
    const { runId, base } = opts;
    if (typeof runId !== 'string' || !Array.isArray(base) || !Array.isArray(batch?.operations))
      return { ok: false, revision: session.revision, error: { code: 'INVALID_ARGUMENT', message: 'A held edit is saved with the request it waits on and what its fields held.', recoverable: false } };
    const admitted = this.admitSave(runId);
    if (!admitted) return { ok: false, revision: session.revision, error: { code: 'BUSY', message: 'The AI is no longer waiting for your answer.', recoverable: true } };
    let saved: AuthorSave | null = null;
    try {
      const codeAllowed = (await loadSettings()).settings.developerMode;
      if (this.session !== session || this.closing) return closed;
      const label = opts.label || (batchLabel(batch) ?? 'Edit');
      const before = session.state;
      const r = await written(session, session.apply({ operations: batch.operations }, { label, source: 'user', codeAllowed, asking: { runId, base } }));
      // Saved, or its documents in place with only the rest of the save left: the request hears of the edit either way.
      const landed = r.ok || (r.error?.code === 'SAVE_FAILED' && (r.error.details as { save?: unknown } | undefined)?.save === 'landed');
      if (landed) saved = { summary: heldSummary(before, batch.operations, label), operations: batch.operations, before, after: session.state };
      return r;
    } finally {
      admitted.done(saved);
    }
  }

  /**
   * Undo one history entry for the notification that offered it. `key` is the opening of the project the change was
   * made in (from its snapshot): an Undo left over from a project that has since closed never reaches another one.
   */
  /**
   * Undo the latest History step (see ProjectSession.undo). A live-session guest's step is taken back only as the
   * author confirmed it (`confirmed`, in the opening `confirmed.workspaceKey`), and the guest is told (#2192).
   */
  undo(confirmed?: { workspaceKey: string; entryId: string; revision: number }): Promise<ApplyResult> | undefined {
    const session = this.session;
    if (!session) return undefined;
    if (confirmed && this.workspaceKey !== confirmed.workspaceKey)
      return Promise.resolve({ ok: false, revision: session.revision, error: { code: 'CONFLICT', message: 'That change was made in a project that is no longer open.', recoverable: false } });
    return session.undo(confirmed && { entryId: confirmed.entryId, revision: confirmed.revision }, (entry) => {
      // Named for the guest without the name History adds for the host: it is their own change.
      const suffix = ` (${entry.guestName})`;
      const label = entry.label.endsWith(suffix) ? entry.label.slice(0, -suffix.length) : entry.label;
      if (entry.guestGrant && this.session === session) this.live.historyUndone(entry.guestGrant, label);
    });
  }

  undoEntry(entryId: string, key: string): Promise<ApplyResult> {
    if (!this.session || !key || this.workspaceKey !== key)
      return Promise.resolve({ ok: false, revision: this.session?.revision ?? 0, error: { code: 'CONFLICT', message: 'That change was made in a project that is no longer open.', recoverable: false } });
    // A request still running holds History, even once its changes are kept while it captures a review edition (#1984).
    if (this.aiBusy()) return Promise.resolve({ ok: false, revision: this.session.revision, error: { code: 'BUSY', message: 'Stop the AI before undoing.', recoverable: true } });
    return this.session.undoEntry(entryId);
  }

  /** What an AI turn's History step changed and what came after it (see ProjectSession.reviewAiEntry), in the opening `key`. */
  async reviewAiTurn(entryId: string, key: string): Promise<{ ok: boolean; message?: string; review?: AiTurnReview }> {
    const s = this.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.reviewAiEntry(entryId);
  }

  /**
   * The pictures of the components AI turn `entryId` changed, before and after it (#3466), in the opening `key` only.
   * Asking starts none: they are taken as the turn is kept.
   */
  async aiTurnCaptures(entryId: string, key: string): Promise<AiTurnCaptures> {
    const s = this.openedAs(key);
    if (!s) return { state: 'unavailable', message: 'That project is no longer open.' };
    const turn = s.aiTurnComponents(entryId);
    if (!turn) return { state: 'gone' };
    const captures = await this.turnCaptures.read(s.dir, key, turn);
    if (this.openedAs(key) !== s) return { state: 'unavailable', message: 'That project is no longer open.' };
    return { state: 'found', entryId: turn.entryId, runId: turn.runId, captures };
  }

  /** Take an AI turn back on its own as reviewed (see ProjectSession.revertAiEntry), in the opening `key` only. */
  revertAiTurn(entryId: string, expected: { revision: number; history: string }, key: string): Promise<ApplyResult> {
    if (!this.session || !key || this.workspaceKey !== key)
      return Promise.resolve({ ok: false, revision: this.session?.revision ?? 0, error: { code: 'CONFLICT', message: 'That change was made in a project that is no longer open.', recoverable: false } });
    // The AI owns the project from the moment it starts, before its run takes the session's write lock.
    if (this.aiBusy()) return Promise.resolve({ ok: false, revision: this.session.revision, error: { code: 'BUSY', message: 'Stop the AI before undoing.', recoverable: true } });
    return this.session.revertAiEntry(entryId, expected);
  }

  /**
   * Step History to the entry chosen in it (see ProjectSession.stepTo), as it was shown (`expected`). `key` is the
   * opening of the project History was shown for: a choice left over from a project that has since closed never
   * reaches another one.
   */
  stepHistory(entryId: string, direction: 'undo' | 'redo', expected: { revision?: number; count?: number }, key: string): Promise<ApplyResult> {
    if (!this.session || !key || this.workspaceKey !== key)
      return Promise.resolve({ ok: false, revision: this.session?.revision ?? 0, error: { code: 'CONFLICT', message: 'That change was made in a project that is no longer open.', recoverable: false } });
    // The AI owns the project from the moment it starts, before its run takes the session's write lock.
    if (this.aiBusy()) return Promise.resolve({ ok: false, revision: this.session.revision, error: { code: 'BUSY', message: `Stop the AI before ${direction === 'undo' ? 'undoing' : 'redoing'}.`, recoverable: true } });
    return this.session.stepTo(entryId, direction, expected);
  }

  /** What the open project's media and undo history take on disk, and what freeing up space would do. */
  async storageInfo(key: string): Promise<StorageInfo | null> {
    const s = this.session;
    if (!s || !key || this.workspaceKey !== key) return null;
    const info = await s.storageInfo();
    if (this.session !== s || this.workspaceKey !== key) return null;
    return !info.blocked && this.aiBusy() ? { ...info, blocked: 'Wait for the AI to finish, then try again.' } : info;
  }

  /**
   * Free the space `plan` (from storageInfo) offered in the opening `key` of the project. Undo steps the plan named
   * are dropped for good, so only a plan the author confirmed is carried out, and only in the project it was made for.
   */
  async reclaimStorage(plan: string, key: string): Promise<{ ok: boolean; message?: string; freed?: number }> {
    const s = this.session;
    if (!s || !key || this.workspaceKey !== key || this.closing) return { ok: false, message: 'That project is no longer open.' };
    if (this.aiBusy()) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    return s.reclaimStorage(plan);
  }

  /** The open project in the opening `key`, while it is not closing; otherwise why not. */
  private openedAs(key: string): ProjectSession | null {
    const s = this.session;
    return s && key && this.workspaceKey === key && !this.closing ? s : null;
  }

  /**
   * Copy page content for the editor's Paste, in the opening `key` only (#240): a Copy pressed in one project never
   * reads another that opened meanwhile, which may be a duplicate holding the same page and element IDs.
   */
  copy(pageId: string, nodeId: string | readonly string[], expectedRevision: number, key: string): Promise<{ ok: boolean; clipboardId?: string; message?: string }> {
    const s = this.openedAs(key);
    if (!s) return Promise.resolve({ ok: false, message: 'That project is no longer open.' });
    return s.copy(pageId, nodeId, expectedRevision);
  }

  /** The project open in the opening `key`, as the app's clipboard names it (shared/api HeldCopy), or null. */
  copiedFrom(key: string): { dir: string; projectId: string } | null {
    const s = this.openedAs(key);
    return s ? { dir: s.dir, projectId: s.state.manifest.projectId } : null;
  }

  /**
   * The component `definitionId` of the opening `key`, as the app's clipboard holds it (#3467; see componentCopy). One
   * of the project's own is captured as it is now, for a Paste into another project once this one has closed (#3475):
   * what can't travel is no refusal of the copy, which still pastes here, and is said by a Paste elsewhere.
   */
  async copyComponent(definitionId: string, key: string): Promise<{ ok: true; copy: ComponentCopy; capture?: ComponentCapture } | { ok: false; message: string }> {
    const s = this.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    const state = s.state;
    const r = componentCopy(state, s.dir, definitionId);
    // A theme's component, installed or not (#3473), travels as the theme's: nothing of it is captured.
    if (!r.ok || r.copy.theme || !Object.hasOwn(state.components, definitionId) || state.components[definitionId].owner !== 'project') return r;
    // Taken from the project as it was when Copy was pressed, which may close meanwhile: the copy is the author's still.
    const capture = await this.captureComponent(s.dir, state, definitionId);
    // One that can't travel still pastes in its own project; the editor is told why it goes no further.
    return { ok: true, copy: capture.ok ? r.copy : { ...r.copy, stays: capture.message }, capture };
  }

  /** The package of the component `definitionId` as `state` has it, read from the project in `dir` (#3475), or why not. */
  private async captureComponent(dir: string, state: ProjectState, definitionId: string): Promise<ComponentCapture> {
    try {
      const { text, links } = await packComponent(dir, state, definitionId, `SiteOrigin Builder ${app.getVersion()}`);
      // Held as an import reads a package file: what lands is what a file of it would land.
      const pkg = decodeComponentPackage(text);
      return { ok: true, pkg, links, collections: collectionsRead(state, pkg.definitions, pkg.rootId) };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  /**
   * Paste a copied component into the project open as `opening`, still at `revision` (#3475): another project than the
   * one it was copied in, which may have closed since. What was captured when it was copied is landed as a saved
   * component's package is (#3468): a component here that matches it is used, one that differs is kept beside it under
   * a numbered name, and nothing here is replaced. Its placement goes at `place`, by the role it had where it was
   * copied, in the same change, so one Undo takes it all back, or at `again.place` when it lands as the component
   * `again.definitionId` this project has: another placement of the one selected goes beside it, as Insert puts it.
   * Code it brings asks first, as an import does.
   */
  async pasteComponent(held: { copy: ComponentCopy; capture?: ComponentCapture }, place: SavedInsertPlace, opening: string, revision: number, again?: { definitionId: string; place: SavedInsertPlace }): Promise<SavedInsertResult & LandingFailure> {
    const s = this.openedAs(opening);
    const closed = { ok: false, message: 'The project was closed before the component could be pasted.' };
    if (!s) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (this.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before pasting a component.' };
    const { copy, capture } = held;
    // Where it was copied, a paste places the component itself (the editor's own Paste), never a copy of it.
    if (copy.dir === s.dir && copy.projectId === s.state.manifest.projectId) return { ok: false, message: `${copy.label} was copied in this project. Paste it again to add another.` };
    if (copy.stays) return { ok: false, message: `Nothing was pasted. ${copy.label} can’t go into another project: ${copy.stays}` };
    if (copy.theme) return this.pasteThemeComponent(s, copy, copy.theme, place, revision);
    if (!capture) return { ok: false, message: `Nothing was pasted. ${copy.label} could not be copied for another project. Copy it again.` };
    if (!capture.ok) return { ok: false, message: `Nothing was pasted. ${copy.label} can’t go into another project: ${capture.message}` };
    // A design that lists a collection's entries needs that collection where it goes, which this project's own checks
    // then hold its query to: one this project doesn't have is said by the name it had where it was copied.
    const missing = capture.collections.filter((c) => !Object.hasOwn(s.state.collections, c.id));
    if (missing.length) {
      const names = missing.map((c) => `“${c.name}”`);
      const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
      return { ok: false, message: `Nothing was pasted. ${missing[0].by} shows the entries of ${list}, ${names.length === 1 ? 'a collection' : 'collections'} of the site it was copied from that this project doesn’t have.` };
    }
    const pkg = capture.pkg;
    const name = pkg.definitions.find((d) => d.id === pkg.rootId)?.name ?? copy.label;
    const r = await this.landPackage(s, pkg, { ask: true, closed, opening, revision, place: { ...place, role: copy.role }, ...(again ? { again: { definitionId: again.definitionId, place: { ...again.place, role: copy.role } } } : {}), label: `Paste ${name}`, pasting: true });
    if (!r.ok || !capture.links) return r;
    // Said where it lands: the links it had to its own site's pages went nowhere here.
    const n = capture.links;
    return { ...r, notes: [`${n === 1 ? 'A link' : `${n} links`} to pages or documents of the site it was copied from ${n === 1 ? 'was' : 'were'} left out.`, ...(r.notes ?? [])] };
  }

  /**
   * Paste a theme's component copied in another project (#3480) into `s`, which must use that theme: it places this
   * project's own version of it, the one installed here or, on first use, the version the theme here has, installed in
   * the same change, so it stays the theme's original and keeps receiving the theme's updates. Never a copy of the
   * definition it was copied with. Placed at `place`, worked out for this project's version of it, as Insert places one;
   * a note says when that version differs from the one copied. One this project has changed outside the theme is no
   * longer the theme's original, and is not placed.
   */
  private async pasteThemeComponent(s: ProjectSession, copy: ComponentCopy, theme: ThemeOrigin, place: SavedInsertPlace, revision: number): Promise<SavedInsertResult & LandingFailure> {
    const state = s.state;
    const refusal = themeCopyRefusal(state, copy);
    if (refusal) return { ok: false, message: refusal };
    // The one this project has is placed, whatever the theme in this app has now; the theme's only on first use.
    const here = Object.hasOwn(state.components, copy.definitionId) ? state.components[copy.definitionId] : undefined;
    const lock = here && Object.hasOwn(state.themeLock.components, here.id) ? state.themeLock.components[here.id] : undefined;
    if (here && (!themeCopyHere(state, copy) || here.owner !== 'theme' || lock?.hash !== definitionHash(here))) return { ok: false, message: `Nothing was pasted. This project’s ${here.name} was changed outside the ${theme.packName} theme, so it is no longer the theme’s own ${copy.label}.` };
    const source = here ? undefined : findTheme(theme.packId)?.components.find((c) => c.componentId === theme.componentId);
    const def = here ?? source;
    if (!def) return { ok: false, message: `Nothing was pasted. The ${theme.packName} theme in this app has no ${copy.label}.` };
    const nodeId = newId('n');
    const what = here ? { definitionId: here.id } : { componentId: theme.componentId };
    // An element going straight onto a page goes in a new section of its own, as Insert puts one (renderer insertOps).
    const role = here ? definitionRole(state, here.id) : def.insertAs === 'element' ? 'element' : 'section';
    const loose = role === 'element' && place.owner.kind === 'page' && !place.parentId;
    const sectionId = newId('n');
    const operations: EditOperation[] = loose
      ? [
          { type: 'node.insert', newNodeId: sectionId, owner: place.owner, parentId: null, index: place.index, componentId: 'layout.section' },
          { type: 'node.insert', newNodeId: nodeId, owner: place.owner, parentId: sectionId, slot: 'content', ...what }
        ]
      : [{ type: 'node.insert', newNodeId: nodeId, owner: place.owner, parentId: place.parentId, ...(place.slot !== undefined ? { slot: place.slot } : {}), ...(place.index !== undefined ? { index: place.index } : {}), ...what }];
    const r = await s.apply({ operations, expectedRevision: revision }, { label: `Paste ${def.name}`, source: 'user' });
    if (!r.ok) {
      if (r.error?.code === 'STALE_REVISION') return { ok: false, stale: true, message: STALE_PASTE };
      return { ok: false, message: `“${def.name}” was not pasted: ${(r.error?.message ?? 'it could not be added.').replace(/^Operation \d+ \([\w.]+\): /, '')}` };
    }
    // The version placed is this project's; what differs from the one copied is said, as it may look different.
    const version = lock?.version ?? def.provenance?.packVersion ?? '';
    const versions = version && theme.version && version !== theme.version ? `, from ${theme.packName} ${version}. The copy was from ${theme.packName} ${theme.version}.` : ', which differs from the one copied.';
    const notes = definitionHash(def) === theme.hash ? [] : [`Placed this project’s version of ${def.name}${versions}`];
    return { ok: true, definitionId: def.id, name: def.name, nodeId, entryId: r.entryId, revision: r.revision, ...(notes.length ? { notes } : {}) };
  }

  /** Save the site as it is now as a named version (issue 260), in the opening `key` only. */
  async saveVersion(name: string, key: string): Promise<{ ok: boolean; message?: string; id?: string; missing?: string[] }> {
    const s = this.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    if (this.aiBusy()) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    return s.saveVersion(name);
  }

  /** What restoring saved version `id` would change in the opening `key`. */
  async reviewVersion(id: string, key: string): Promise<{ ok: boolean; message?: string; review?: VersionReview }> {
    const s = this.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.reviewVersion(id);
  }

  /** Restore saved version `id` as reviewed at `revision` with the `reviewed` files to put back, in the opening `key` only. */
  async restoreVersion(id: string, revision: number, reviewed: { files: string[]; replaced: string[]; others?: string[] }, key: string): Promise<RestoreVersionResult> {
    const s = this.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    if (this.aiBusy()) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    return s.restoreVersion(id, revision, reviewed);
  }

  /** Rename saved version `id` in the opening `key` only. */
  async renameVersion(id: string, name: string, key: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.renameVersion(id, name);
  }

  /** Pin or unpin saved version `id` in the opening `key` only (#2405). */
  async pinVersion(id: string, pinned: boolean, key: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.pinVersion(id, pinned);
  }

  /** Delete saved version `id` in the opening `key` only. */
  async deleteVersion(id: string, key: string): Promise<{ ok: boolean; message?: string; freed?: number }> {
    const s = this.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    return s.deleteVersion(id);
  }

  /** What private metadata an image asset's original carries. Only a library file inside the project is read. */
  photoMetadata(assetId: string): Promise<{ location: boolean; device: boolean } | null> {
    return timed('controller.photoMetadata', () => this.photoMetadataNow(assetId), (r) => ({ answered: !!r, location: r?.location ?? false, device: r?.device ?? false }))();
  }

  private async photoMetadataNow(assetId: string): Promise<{ location: boolean; device: boolean } | null> {
    const s = this.session;
    const a = s?.state.assets.assets[assetId];
    return (s && a && (await this.libraryImages.facts(s.dir, a))?.metadata) || null;
  }

  /** The file chooser for importing: images (HEIC photos included), fonts, documents, videos, audio, or all of them. Null when it was closed. */
  private async chooseImportFiles(only?: AssetRecord['kind'], single = false): Promise<string[] | null> {
    const groups = {
      image: { name: 'Images', extensions: IMPORT_IMAGE_EXTENSIONS },
      font: { name: 'Fonts', extensions: FONT_EXTENSIONS },
      document: { name: 'Documents', extensions: DOCUMENT_EXTENSIONS },
      video: { name: 'Videos', extensions: VIDEO_EXTENSIONS },
      audio: { name: 'Audio', extensions: AUDIO_EXTENSIONS }
    };
    const r = await dialog.showOpenDialog(this.getWindow()!, {
      title: only === 'audio' ? 'Import audio' : only ? `Import ${only}s` : 'Import images, fonts, documents, videos or audio',
      properties: single ? ['openFile'] : ['openFile', 'multiSelections'],
      filters: only
        ? [groups[only]]
        : [{ name: 'Images, fonts, documents, videos and audio', extensions: [...IMPORT_IMAGE_EXTENSIONS, ...FONT_EXTENSIONS, ...DOCUMENT_EXTENSIONS, ...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS] }, groups.image, groups.font, groups.document, groups.video, groups.audio]
    });
    return r.canceled ? null : r.filePaths;
  }

  /** The platform's HEIC decoder (sips on macOS), or null where there is none. */
  photoDecoder: PhotoDecoder | null = heicDecoder();

  /**
   * Imports into the project one at a time: each batch finds the pictures the one before it added, so the same
   * photo imported twice at once is still one asset. The slow work of a batch happens inside, so a second batch
   * waits for the first.
   */
  private importQueue: Promise<unknown> = Promise.resolve();
  private serialImport<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.importQueue.then(fn, fn);
    this.importQueue = p.catch(() => undefined);
    return p;
  }

  /**
   * As serialImport, but `fn` answers before all its work is done: the caller has `answer` at once, and the next import
   * waits for `rest` too (the copies of the pictures an import added, #979).
   */
  private serialImportAnswering<T>(fn: () => Promise<{ answer: T; rest?: Promise<unknown> }>): Promise<T> {
    const p = this.importQueue.then(fn, fn);
    this.importQueue = p.then((r) => r.rest, () => undefined).catch(() => undefined);
    return p.then((r) => r.answer);
  }

  /**
   * Library images whose copies an opening of a project is making now (#979), by ID: by the import that added them, or
   * by copyPending. An opening's own: one that closed while its copies were made never holds up the next one's.
   */
  private copying = new WeakMap<ProjectSession, Set<string>>();
  private copyingIn(s: ProjectSession) {
    let ids = this.copying.get(s);
    if (!ids) this.copying.set(s, (ids = new Set()));
    return ids;
  }
  /** The copy runs under way or waiting their turn, which an export waits for, so the site it builds has every copy. */
  private copyRuns = new Set<Promise<unknown>>();
  /**
   * Images whose copies could not be made because their file is missing or is not the picture recorded (`id:hash`), in
   * this opening: not tried again until the file is located.
   */
  private copiesFailed = new Set<string>();

  /**
   * Make the copies of library images added before them (copiesPending, #979), a few at a time, and give the records the
   * copies written: once every COPIES_FILL_MS while they are made, so a long batch keeps what it has made if the app
   * stops, and once at the end. Each is one change (ProjectSession.fillCopies), no step of History. Runs in an import's
   * turn, holding off the asset sweep. Resolves once every copy is made or the project closed. An image still waiting at
   * the end (undone and redone meanwhile, or its copies refused while an AI request ran) is made again, unless the
   * project could not be written; one whose file is missing or another picture waits until it is located.
   */
  private makeCopies(s: ProjectSession, records: readonly AssetRecord[]): Promise<void> {
    const todo = [...records];
    const fence = this.writeFence(s);
    const fills: Array<{ assetId: string; file: string; hash: string; variants: Array<{ width: number; file: string }> }> = [];
    let lastFill = Date.now();
    // Whether the project refused a fill or a write for a reason that holds (it cannot be written now): nothing is made again.
    let stuck = false;
    let filling: Promise<void> | null = null;
    const fill = () => {
      if (filling || !fills.length) return;
      // One batch at a time: copies made while it is saved wait for the next (or the last).
      filling = (async () => {
        const batch = fills.splice(0);
        const r = await s.fillCopies(batch).catch(() => null);
        // Copies refused while an AI request runs are given at the end, when it may have finished.
        if (r?.busy) fills.unshift(...batch);
        else if (!r?.ok) stuck = true;
        filling = null;
      })();
    };
    const lane = async () => {
      for (let r = todo.shift(); r; r = todo.shift()) {
        if (this.session !== s || this.closing) return;
        let variants: Array<{ width: number; file: string }> | null;
        try {
          variants = await makePendingCopies(s.dir, r, fence);
        } catch {
          // A write that failed (a full disk): tried again when the library next changes or the project opens.
          stuck = true;
          continue;
        }
        if (!variants) {
          // Copies the project closed before (or a quit) are made when it opens again.
          if (this.session === s && !this.closing) this.copiesFailed.add(`${r.id}:${r.hash}`);
          continue;
        }
        fills.push({ assetId: r.id, file: r.file, hash: r.hash, variants });
        // Each change sends the editor the project and writes the library again: copies wait to be given together.
        if (Date.now() - lastFill >= COPIES_FILL_MS) {
          lastFill = Date.now();
          fill();
        }
      }
    };
    const claimed = this.copyingIn(s);
    const run = s
      .withImport(async () => {
        await Promise.all(Array.from({ length: Math.max(1, Math.min(MEDIA_PARALLEL, todo.length)) }, lane));
        while (filling) await filling;
        fill();
        while (filling) await filling;
      })
      .finally(() => {
        for (const r of records) claimed.delete(r.id);
        this.copyRuns.delete(run);
        if (!stuck && this.session === s && !this.closing && records.some((r) => s.state.assets.assets[r.id]?.copiesPending === true)) this.copyPending(s);
      });
    this.copyRuns.add(run);
    return run;
  }

  /**
   * Make the copies of every library image still waiting for them that no import is making (#979): ones a quit or a
   * crash left unmade, and ones Undo, Redo, a restored version or an outside edit brought back still waiting. In an
   * import's turn, after any import before it; an export waits for it from now.
   */
  private copyPending(s: ProjectSession) {
    // Never while the project closes: its runs stop at once, and the next opening makes what is left.
    if (s.readOnly || this.session !== s || this.closing || s.activeRun) return;
    const claimed = this.copyingIn(s);
    const waiting = Object.values(s.state.assets.assets).filter((a) => a.copiesPending === true && !claimed.has(a.id) && !this.copiesFailed.has(`${a.id}:${a.hash}`));
    if (!waiting.length) return;
    for (const a of waiting) claimed.add(a.id);
    const queued: Promise<unknown> = this.serialImport(() => (this.session === s ? this.makeCopies(s, waiting) : Promise.resolve(waiting.forEach((a) => claimed.delete(a.id)))))
      .catch(() => undefined)
      .finally(() => this.copyRuns.delete(queued));
    this.copyRuns.add(queued);
  }

  /** Until the copies being made now, or waiting their turn, are made: a site exported after it has every copy. */
  async copiesMade(): Promise<void> {
    while (this.copyRuns.size) await Promise.all([...this.copyRuns]).catch(() => undefined);
  }

  /**
   * Choose files to import (the chooser, unless `paths` are given) and say what each would become, writing nothing:
   * which HEIC photos are converted, which large photos could be added as web-sized copies, which can't be added.
   */
  async reviewImport(paths?: string[], only?: AssetRecord['kind'], single = false): Promise<ImportReview | null> {
    return timed('controller.reviewImport', () => this.reviewImportNow(paths, only, single), (r) => ({ rows: r?.rows.length ?? 0 }))();
  }

  private async reviewImportNow(paths?: string[], only?: AssetRecord['kind'], single = false): Promise<ImportReview | null> {
    const s = this.session;
    if (!s) return null;
    // A read-only project imports nothing: the import that follows says why.
    if (s.readOnly) return { paths: paths ?? [], rows: [] };
    const files = paths ?? (await this.chooseImportFiles(only, single));
    if (!files || this.session !== s) return null;
    const rows: ImportReviewRow[] = [];
    for (const f of files) {
      const name = basename(f);
      if ((!only || only === 'image') && isAssetOfKind(f, 'image')) rows.push(await reviewImportFile(f, { converter: !!this.photoDecoder, opaque: isOpaquePicture }));
      // A recording the import would refuse is named now, with the import's reason.
      else if ((!only || only === 'audio') && isAssetOfKind(f, 'audio')) rows.push(await reviewAudioFile(f));
      else if (only ? isAssetOfKind(f, only) : isAssetOfKind(f, 'font') || isAssetOfKind(f, 'document') || isAssetOfKind(f, 'video')) rows.push({ path: f, name, bytes: 0, action: 'import' });
      // What the import would skip or refuse, the review names, so it is never counted among the files added.
      else
        rows.push({
          path: f,
          name,
          bytes: 0,
          action: 'refuse',
          reason: only ? `it is not ${KIND_NOUN[only]}.` : 'only JPEG, PNG, WebP, GIF, AVIF, SVG and HEIC images, WOFF2, WOFF, TTF or OTF fonts, PDF, Word, Excel, PowerPoint, OpenDocument, text, CSV or ZIP documents, MP4 or WebM videos, and MP3, M4A, Ogg, Opus or WAV audio can be added.'
        });
    }
    return { paths: files, rows };
  }

  /**
   * Import files. `only` limits a picker that can only use one kind, before anything is written to the project.
   * `choices` is what the author confirmed in a review (see reviewImport): it holds for the opening it was made in.
   */
  async importAssets(
    paths?: string[],
    only?: AssetRecord['kind'],
    choices?: ImportChoices,
    library?: LibraryImport
  ): Promise<{ ok: boolean; assetIds: string[]; restoredAssetIds?: string[]; message?: string; note?: string; ops?: EditOperation[] }> {
    const s = this.session;
    if (!s) return { ok: false, assetIds: [] };
    if (library && library.session !== s) return { ok: false, assetIds: [], message: 'The project was closed before the font could be added.' };
    if (s.readOnly) return { ok: false, assetIds: [], message: s.readOnly.reason };
    if (choices && choices.opening !== this.workspaceKey) return { ok: false, assetIds: [], message: 'The project was closed before the files could be added.' };
    // Only no paths at all opens the chooser: an empty list (a review that left nothing to add) adds nothing.
    const files = paths ?? (await this.chooseImportFiles(only));
    if (!files) return { ok: false, assetIds: [] };
    if (this.session !== s) return { ok: false, assetIds: [], message: 'The project was closed before the files could be added.' };
    const picked = only ? files.filter((f) => isAssetOfKind(f, only)) : files;
    const refused = files.length - picked.length;
    const reviewed = new Map((choices?.files ?? []).map((f) => [f.path, f]));
    // One image given as the answer to the question an AI request waits on (#1968): admitted now, so an answer given
    // meanwhile waits for it, and refused unless that question still waits. An edit request holding the project has it
    // saved beside it, as an edit saved while it asks is (#1281); otherwise (an Ask) it is an ordinary import.
    const answering = choices?.answering;
    if (answering) {
      if (only !== 'image' || picked.length !== 1 || refused) return { ok: false, assetIds: [], message: 'One image answers the AI’s question. Add just one.' };
      const admitted = this.admitAnswerImage(answering.runId, answering.questionId);
      if (!admitted) return { ok: false, assetIds: [], message: 'The AI is no longer waiting for that answer, so the image was not added.' };
      try {
        return await this.importAssetsNow(s, picked, refused, reviewed, only, admitted.edit && s.activeRun?.id === answering.runId ? answering.runId : null, library);
      } finally {
        admitted.done();
      }
    }
    return this.importAssetsNow(s, picked, refused, reviewed, only, null, library);
  }

  private importAssetsNow(
    s: ProjectSession,
    picked: string[],
    refused: number,
    reviewed: Map<string, ImportChoices['files'][number]>,
    only: AssetRecord['kind'] | undefined,
    askingRun: string | null,
    library?: LibraryImport
  ): Promise<{ ok: boolean; assetIds: string[]; restoredAssetIds?: string[]; message?: string; note?: string; ops?: EditOperation[] }> {
    // Files are written before their asset records exist, so the session holds off sweeping assets meanwhile. The editor
    // has its answer once the pictures have landed; their copies follow in the same turn (#979), which the span covers.
    return this.serialImportAnswering(async () => {
      const span = perf.span('controller.importAssets');
      let added = 0;
      try {
        const { answer, rest } = await s.withImport(async (): Promise<{ answer: { ok: boolean; assetIds: string[]; restoredAssetIds?: string[]; message?: string; note?: string; ops?: EditOperation[] }; rest?: Promise<void> }> => {
          const ids: string[] = [];
          // Fonts already in the library whose missing file this import put back (#1425).
          const restored: string[] = [];
          const errors: string[] = refused ? [`${refused} file${refused === 1 ? ' was' : 's were'} skipped because ${refused === 1 ? 'it is' : 'they are'} not ${KIND_NOUN[only ?? 'image']}.`] : [];
          const notes: string[] = [];
          const ops: Array<{ type: 'asset.add'; asset: AssetRecord }> = [];
          const backfills = [];
          // Files imported earlier in this batch count as existing too: the same picture dropped twice is one asset.
          const known = Object.values(s.state.assets.assets);
          // One time for the whole import, so the images it adds are listed together and by name.
          const createdAt = new Date().toISOString();
          // A few at a time, as many as the media worker makes at once; what each did is told in the files' order.
          // Written only while the project is still open and this app's; the decoding and converting are done before.
          // A picture lands as soon as its own file is stored, its copies made after (#979).
          const outcomes = await importAssetBatch(
            s.dir,
            picked.map((f) => {
              const r = reviewed.get(f);
              return { path: f, opts: { decoder: this.photoDecoder, createdAt, copiesLater: true, ...(r ? { webCopy: r.webCopy, fingerprint: r.fingerprint } : {}) } };
            }),
            known,
            this.writeFence(s),
            // A project closed or taken over meanwhile gets nothing more: the rest of the batch is not converted for nothing.
            // A font's missing file is put back only while its record still names that file.
            { parallel: MEDIA_PARALLEL, go: () => this.session === s && !this.closing, repair: (record) => this.restoreFence(s, record) }
          );
          const started = outcomes.findIndex((o) => !o);
          // The files that came to each record, by name: those that matched are one record, and the author is told which.
          const matched = new Map<string, { record: AssetRecord; names: string[] }>();
          // A library family is one family: the name of a file of it the project already has (kept as the author
          // named it), else the name its package gives it.
          const kept = library ? outcomes.find((o) => !!o && !('error' in o) && o.existing && Object.hasOwn(s.state.assets.assets, o.record.id) && typeof o.record.font?.family === 'string') : undefined;
          const libraryFamily = kept && !('error' in kept) ? kept.record.font!.family : library && FONT_FAMILY_RE.test(library.family) ? library.family : undefined;
          for (const [i, o] of (started < 0 ? outcomes : outcomes.slice(0, started)).entries()) {
            if (!o) continue;
            if ('error' in o) {
              errors.push(o.error.message);
              continue;
            }
            const { record, existing, restored: back, font, note } = o;
            const name = originalNameOf(picked[i]);
            if (back && !restored.includes(record.id)) restored.push(record.id);
            const same = matched.get(record.id);
            if (same) same.names.push(name);
            else {
              matched.set(record.id, { record, names: [name] });
              ids.push(record.id);
              // A later match is not added, so nothing about it says it was.
              if (note) notes.push(note);
            }
            // A library font's file says where it came from, and the same file already imported by hand learns it.
            const fontSource = library?.sources.get(picked[i]);
            if (fontSource && !existing) {
              record.fontSource = fontSource;
              if (record.font && libraryFamily) {
                record.font = { ...record.font, family: libraryFamily, ...(library!.category ? { category: library!.category } : {}) };
                record.name = fontName(record.font);
              }
            }
            if (font || (fontSource && existing && !sameFontSource(record.fontSource, fontSource))) backfills.push({ type: 'asset.update' as const, assetId: record.id, ...(font ? { font } : {}), ...(fontSource && existing ? { fontSource } : {}) });
            if (!existing) ops.push({ type: 'asset.add' as const, asset: record });
          }
          for (const { record, names } of matched.values()) {
            if (names.length > 1) notes.push(`${listNames(names)} match, so Assets keeps only one file for them: ${record.originalName ?? record.name}.`);
          }
          if (started >= 0) errors.push(`${picked.length - started === 1 ? `${basename(picked[started])} was` : `${picked.length - started} files were`} not added because the project was closed.`);
          // A library family lands whole or not at all: never upright without its italic, or without a subset.
          if (library && errors.length) return { answer: { ok: false, assetIds: [], message: errors.join(' ') } };
          if (library) {
            if (restored.length) await this.checkAssetFiles(s);
            // Its new files and what the files it already had learn of their origin are one change, to undo as one.
            // A file matching another of this same family (the same bytes under two names) is the record being added.
            const adding = new Set(ops.map((o) => o.asset.id));
            const changes = [...ops, ...backfills.filter((b) => !adding.has(b.assetId))];
            // An AI run's family is one of its own changes, which the run's one History step takes back (#2284), landing only
            // while that run still holds the project; the library's word on where the files came from is trusted.
            const run = library.run;
            const as = run
              ? { source: 'ai' as const, runId: run.id, history: false, fontLibrary: true, guard: () => (run.signal.aborted || this.aiRunId() !== run.id ? { code: 'CANCELLED' as const, message: 'Canceled', recoverable: false } : null) }
              : { source: 'user' as const };
            const r = changes.length ? await s.apply({ operations: changes }, { label: library.label, ...as }) : null;
            if (r && !r.ok) return { answer: { ok: false, assetIds: [], ...(restored.length ? { restoredAssetIds: restored } : {}), message: r.error?.message ?? 'The font could not be added.' } };
            return { answer: { ok: true, assetIds: ids, ...(restored.length ? { restoredAssetIds: restored } : {}), ...(notes.length ? { note: notes.join(' ') } : {}), ...(run ? { ops: r ? changes : [] } : {}) } };
          }
          // Project health and Assets stop saying a restored font is missing as soon as the answer arrives.
          if (restored.length) await this.checkAssetFiles(s);
          if (backfills.length) {
            const r = await s.apply({ operations: backfills }, { label: 'Update font details', source: 'user' });
            if (!r.ok) errors.push(r.error?.message ?? 'The font details could not be updated.');
          }
          // The pictures still to be given their copies, claimed before they land so nothing else starts on them.
          const waiting = ops.map((o) => o.asset).filter((a) => a.copiesPending);
          const claimed = this.copyingIn(s);
          for (const a of waiting) claimed.add(a.id);
          if (ops.length) {
            const kinds = ['font', 'image', 'document', 'video', 'audio'] as const;
            const one = kinds.find((k) => ops.every((o) => o.asset.kind === k));
            const noun = one === 'audio' ? ['recording', 'recordings'] : one ? [one, `${one}s`] : ['file', 'files'];
            const r = await s.apply({ operations: ops }, { label: ops.length === 1 ? `Import ${noun[0]}` : `Import ${ops.length} ${noun[1]}`, source: 'user', ...(askingRun ? { asking: { runId: askingRun, imports: true as const } } : {}) });
            if (!r.ok) {
              for (const a of waiting) claimed.delete(a.id);
              // A font's file already put back stays back, and is said so.
              return { answer: { ok: false, assetIds: [...restored], ...(restored.length ? { restoredAssetIds: restored } : {}), message: r.error?.message } };
            }
          }
          const answer = { ok: errors.length === 0, assetIds: ids, ...(restored.length ? { restoredAssetIds: restored } : {}), message: errors.join(' ') || undefined, ...(notes.length ? { note: notes.join(' ') } : {}) };
          // Started inside this import's hold on the asset sweep, so there is no moment between them for a sweep.
          return { answer, rest: waiting.length ? this.makeCopies(s, waiting) : undefined };
        });
        added = answer.assetIds.length;
        return { answer, rest: (rest ?? Promise.resolve()).finally(() => span({ files: picked.length, added })) };
      } catch (e) {
        span({ files: picked.length, added });
        throw e;
      }
    });
  }

  /**
   * Add a family from the font library (#1916) to the project in the opening `key`: one the app ships, or a variable
   * family downloaded from Fontsource. Its files are imported as the project's own fonts, each recording the package
   * and licence it came from, all of them or none, and only into the project that asked: a project closed meanwhile
   * (or a duplicate opened in its place, which may hold the same IDs) gets nothing. A family the project already has
   * from these very files is the same family, with no new history entry. Answers with the family and its stack, for
   * the picker that asked to choose.
   */
  async addLibraryFont(ref: LibraryFontRef, key: string, run?: LandingRun): Promise<LibraryFontResult> {
    const s = this.openedAs(key);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // The editor's own picker waits for the assistant; an AI run's family (#2284) is that run's, while it still holds the project.
    const held = () => (run ? (run.signal.aborted || this.aiRunId() !== run.id ? { ok: false, message: 'Canceled' } : null) : null);
    if (held()) return held()!;
    if ((ref.source !== 'bundled' && ref.source !== 'fontsource') || typeof ref.id !== 'string' || !FONTSOURCE_ID_RE.test(ref.id) || (ref.source === 'bundled' && !libraryFamily(ref.id)))
      return { ok: false, message: 'That font is not in the font library.' };
    let got: Awaited<ReturnType<typeof acquireFamily>>;
    try {
      got = await acquireFamily(ref, { resources: resourcesDir() });
    } catch (e) {
      return { ok: false, message: e instanceof FontLibraryError ? e.message : `The font could not be added: ${(e as Error).message}` };
    }
    // One family from two releases would mix their files, an older one winning wherever their characters overlap.
    const pkg = got.files[0]?.fontSource.package;
    const other = Object.values(s.state.assets.assets).find((a) => a?.kind === 'font' && a.font?.family.toLowerCase() === got.family.toLowerCase() && typeof a.fontSource?.package === 'string' && a.fontSource.package !== pkg);
    if (other) return { ok: false, message: `${got.family} is already in your fonts from ${other.fontSource!.package}. Remove its files in Assets first to add ${pkg}.` };
    // Every file is read as a font before any is written, so a family with one damaged file changes nothing.
    for (const f of got.files) {
      const problem = await fontInfo(f.bytes).then(
        () => null,
        (e: Error) => e.message
      );
      if (problem) return { ok: false, message: `${got.family} was not added because ${f.name} is not a font the site can use (${problem}). Try again later.` };
    }
    if (this.openedAs(key) !== s) return { ok: false, message: 'The project was closed before the font could be added.' };
    if (held()) return held()!;
    // The importer reads files: the family is written to a folder of its own, gone once the import has answered.
    const dir = await fs.mkdtemp(join(tmpdir(), 'siteorigin-font-'));
    try {
      const sources = new Map<string, FontSource>();
      for (const f of got.files) {
        const path = join(dir, f.name);
        await fs.writeFile(path, f.bytes);
        sources.set(path, f.fontSource);
      }
      const r = await this.importAssets([...sources.keys()], 'font', undefined, { session: s, sources, label: `Add ${got.family}`, family: got.family, ...(got.category ? { category: got.category } : {}), ...(run ? { run } : {}) });
      if (!r.ok) return { ok: false, message: r.message ?? `${got.family} could not be added.` };
      // The family as the project names it now: one already there keeps its name.
      const fonts = s.state.assets.assets;
      const family = r.assetIds.map((id) => (Object.hasOwn(fonts, id) ? fonts[id]?.font?.family : undefined)).find((f): f is string => !!f);
      if (!family) return { ok: false, message: `${got.family} could not be added.` };
      return { ok: true, family, stack: projectFontStack(s.state, family), assetIds: r.assetIds, ...(r.note ? { note: r.note } : {}), ...(run ? { ops: r.ops ?? [] } : {}) };
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * The families the app ships, as an AI request on the project open now reaches them (#2284): one it chose is added as
   * one of run `runId`'s own changes, as the picker adds it (`signal`: aborted when the run is stopped). Null with no
   * project open.
   */
  agentFontLibrary(): AgentFontLibrary | null {
    const opening = this.workspaceKey;
    if (!opening || !this.openedAs(opening)) return null;
    return { add: (runId, id, signal) => this.addLibraryFont({ source: 'bundled', id }, opening, { id: runId, signal }) };
  }

  /** How a picture the assistant imports from the web is fetched (#3272): the platform's, or a test's. */
  remoteImageFetch?: ImageFetcher;

  /**
   * The asset library, as an AI request on the project open now adds a picture from the web to it (#3272): downloaded,
   * then imported as a file the author chose is, with its copies made, as one of run `runId`'s own changes, while that
   * run still holds the project. A picture the library already has is that one, with nothing new. Null with no project open.
   */
  agentImages(): AgentImages | null {
    const opening = this.workspaceKey;
    const s = opening ? this.openedAs(opening) : null;
    if (!opening || !s) return null;
    const closed = { ok: false as const, message: 'the project was closed' };
    return {
      problem: remoteImageAddressProblem,
      add: async (runId, image, signal) => {
        const held = () => (signal.aborted || this.aiRunId() !== runId ? { ok: false as const, message: 'Canceled' } : this.openedAs(opening) !== s ? closed : s.readOnly ? { ok: false as const, message: s.readOnly.reason } : null);
        const before = held();
        if (before) return before;
        const got = await downloadRemoteImage(image.url, { signal, ...(image.fileName ? { fileName: image.fileName } : {}), ...(this.remoteImageFetch ? { fetchImage: this.remoteImageFetch } : {}) });
        if (!got.ok) return got;
        // Its file is written before its record exists, so the session holds off sweeping meanwhile.
        return this.serialImport(() =>
          s.withImport(async (): Promise<Awaited<ReturnType<AgentImages['add']>>> => {
            const now = held();
            if (now) return now;
            let made: Awaited<ReturnType<typeof importImageBytes>>;
            try {
              // Asked again as its turn to write comes: a run stopped meanwhile writes nothing.
              const wanted = () => {
                if (held()) throw new Error('Canceled');
              };
              made = await importImageBytes(s.dir, `${got.stem}${got.ext}`, got.bytes, Object.values(s.state.assets.assets), this.writeFence(s, wanted), wanted);
            } catch (e) {
              // Its reason alone: the importer's messages begin "{its name} was not imported because …".
              return held() ?? { ok: false, message: (e as Error).message.replace(/^.*? was not imported(?::| because)\s*/, '') };
            }
            if (made.restored) await this.checkAssetFiles(s);
            if (made.existing) return Object.hasOwn(s.state.assets.assets, made.record.id) ? { ok: true, asset: s.state.assets.assets[made.record.id], existing: true, ops: [] } : { ok: false, message: 'the library changed while it was being added' };
            const asset: AssetRecord = { ...made.record, ...(image.alt ? { altSuggestion: image.alt } : {}) };
            const ops: EditOperation[] = [{ type: 'asset.add', asset }];
            const r = await s.apply({ operations: ops }, { label: 'Import image', source: 'ai', runId, history: false, guard: () => (held() ? { code: 'CANCELLED', message: 'Canceled', recoverable: false } : null) });
            return r.ok ? { ok: true, asset, existing: false, ops } : { ok: false, message: r.error?.message ?? 'the library could not be saved' };
          })
        );
      }
    };
  }

  /** The theme the open project uses, if a project is open. */
  openThemeId(): string | null {
    return this.session?.state.site.themeId ?? null;
  }

  /**
   * Import a theme's sample pictures into the open project's library, under the IDs its content names them by
   * (sampleAssetId), before one of its page layouts or patterns is placed: the content then shows them. Pictures
   * already there are left as they are.
   */
  async importThemeSamples(packId: string, mediaIds: string[]): Promise<{ ok: true; imported: number; revision?: { from: number; to: number } } | { ok: false; message: string }> {
    const s = this.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const pack = findTheme(packId);
    if (!pack) return { ok: false, message: `The theme "${packId}" is not installed.` };
    const wanted = [...new Set(mediaIds)].flatMap((id) => pack.media?.filter((m) => m.id === id) ?? []).filter((m) => !Object.hasOwn(s.state.assets.assets, sampleAssetId(pack.id, m.id)));
    if (!wanted.length) return { ok: true, imported: 0 };
    return this.serialImport(() =>
      s.withImport(async () => {
        const ops: EditOperation[] = [];
        for (const m of wanted) {
          if (!packFileInfo(pack.id, m.file)) continue;
          const bytes = await readPackFile(pack.id, m.file);
          const made = await importImageBytes(s.dir, `${m.id}.webp`, bytes, Object.values(s.state.assets.assets), this.writeFence(s));
          if (made.restored) await this.checkAssetFiles(s);
          const id = sampleAssetId(pack.id, m.id);
          const { originalName: _o, ...record } = made.record;
          void _o;
          ops.push({ type: 'asset.add', asset: { ...record, id, name: m.name, altSuggestion: m.alt, description: `Sample picture from the ${pack.name} theme. Replace it with your own.` } });
        }
        if (!ops.length) return { ok: true as const, imported: 0 };
        const from = s.revision;
        const r = await s.apply({ operations: ops }, { label: 'Add sample pictures', source: 'user', history: false });
        // The revision the pictures moved the project from and to: an edit the caller worked out at `from` follows on.
        return r.ok ? { ok: true as const, imported: ops.length, revision: { from, to: s.revision } } : { ok: false as const, message: r.error?.message ?? 'The library could not be saved.' };
      })
    );
  }

  /** The files of a font library family to preview it with, and the words to show (#1916). */
  async fontLibraryPreview(ref: LibraryFontRef, text = ''): Promise<{ ok: true; files: Array<{ file: string; bytes: Uint8Array; unicodeRange?: string; weight: string }>; sample: string; facts: { weights: string; steps?: number[]; italic: boolean; license: string }; missing: string; partial: boolean } | { ok: false; message: string }> {
    if ((ref.source !== 'bundled' && ref.source !== 'fontsource') || typeof ref.id !== 'string' || !FONTSOURCE_ID_RE.test(ref.id)) return { ok: false, message: 'That font is not in the font library.' };
    try {
      const { files, sample, facts, missing, partial } = await previewFamily(ref, { resources: resourcesDir(), text });
      return { ok: true, files: files.map((f) => ({ file: f.file, bytes: new Uint8Array(f.bytes), weight: f.weight, ...(f.unicodeRange ? { unicodeRange: f.unicodeRange } : {}) })), sample, facts, missing, partial };
    } catch (e) {
      return { ok: false, message: e instanceof FontLibraryError ? e.message : 'The preview could not be loaded.' };
    }
  }

  /** Fontsource's variable families under a licence the font library takes, for its search (#1916). */
  async fontsourceFamilies(): Promise<{ ok: true; families: FontsourceListing[] } | { ok: false; message: string }> {
    try {
      return { ok: true, families: await fontsourceListing() };
    } catch (e) {
      return { ok: false, message: e instanceof FontLibraryError ? e.message : 'Fontsource could not be reached. Check your internet connection and try again.' };
    }
  }

  /**
   * Save a project component as a package file another project can import (#371): the chooser offers a place unless
   * `dest` is given. `notes` says what the package leaves out (links to this site's pages, say).
   */
  async exportComponent(definitionId: string, dest?: string): Promise<ComponentExportResult> {
    const s = this.session;
    if (!s) return { ok: false };
    const state = s.state;
    const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
    if (!def) return { ok: false, message: 'That component is no longer in this project.' };
    // One that can't travel says so before a chooser opens.
    try {
      planComponentPackage(state, definitionId);
    } catch (e) {
      return { ok: false, message: `“${def.name}” can’t be exported: ${(e as Error).message}` };
    }
    let file = dest;
    if (!file) {
      const r = await dialog.showSaveDialog(this.getWindow()!, {
        title: `Export ${def.name}`,
        defaultPath: join(app.getPath('documents'), packageFileName(def.name)),
        filters: [{ name: 'SiteOrigin component', extensions: ['json'] }],
        buttonLabel: 'Export',
        properties: ['showOverwriteConfirmation', 'createDirectory']
      });
      if (r.canceled || !r.filePath) return { ok: false };
      file = r.filePath;
    }
    // A package written into the project would replace one of its own files, outside its history.
    if (isInside(s.dir, file)) return { ok: false, message: 'Choose a location outside the project folder.' };
    try {
      const { text, notes } = await buildComponentPackage(s.dir, state, definitionId, `SiteOrigin Builder ${app.getVersion()}`);
      await atomicWrite(file, text);
      return { ok: true, path: file, notes };
    } catch (e) {
      return { ok: false, message: `“${def.name}” was not exported: ${(e as Error).message}` };
    }
  }

  /**
   * Import a component package (#371): the chooser offers one unless `path` is given. Its images are stored and its
   * components, site styles and image records land together as one change, or nothing lands. Returns the imported
   * component and the history entry to undo it with. A test's own `path` asks nothing: `update` says whether a component
   * of the project's that it matches is updated in place (#2204) rather than joined by a copy.
   */
  async importComponent(path?: string, update = false): Promise<ComponentImportResult> {
    const s = this.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const closed = { ok: false, message: 'The project was closed before the component could be imported.' };
    let file = path;
    if (!file) {
      const r = await dialog.showOpenDialog(this.getWindow()!, { title: 'Import a component', properties: ['openFile'], filters: [{ name: 'SiteOrigin component', extensions: ['json'] }] });
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      file = r.filePaths[0];
    }
    if (this.session !== s || this.closing) return closed;
    if (this.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before importing a component.' };
    let pkg: ComponentPackage;
    try {
      pkg = await readComponentPackage(file);
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    // A path given directly is a test's, which has no one to ask about code (see landPackage).
    return this.landPackage(s, pkg, { ask: !path, closed, update: path ? update : undefined });
  }

  /**
   * Land a package read and checked in this process in the open project `s`, as one change: its images are stored, and
   * its components, site styles and image records (and, with `place`, its placement, at `revision`) land together, or
   * nothing does. Code from a package runs on this computer whenever the site is previewed or built: whoever brings it
   * in decides, knowing that, before anything is written (`ask`; only a test's own path goes without).
   */
  private async landPackage(
    s: ProjectSession,
    pkg: ComponentPackage,
    opts: { ask: boolean; closed: ComponentImportResult; opening?: string; place?: Omit<ImportPlacement, 'nodeId'>; again?: { definitionId: string; place: Omit<ImportPlacement, 'nodeId'> }; revision?: number; label?: string; run?: LandingRun; update?: boolean; pasting?: boolean }
  ): Promise<ComponentImportResult & LandingFailure & { nodeId?: string; ops?: EditOperation[]; results?: unknown[] }> {
    const { closed, run } = opts;
    const current = () => this.session === s && !this.closing && (opts.opening === undefined || this.workspaceKey === opts.opening);
    // The editor's own import waits for the assistant; an AI run's insert (#1970) is that run's, while it still holds the project.
    const held = () => (run ? (run.signal.aborted || this.aiRunId() !== run.id ? { ok: false, message: 'Canceled' } : null) : this.aiBusy() ? { ok: false, message: 'The AI is making changes. Stop it before importing a component.' } : null);
    const name = pkg.definitions.find((d) => d.id === pkg.rootId)?.name ?? 'the component';
    const verb = opts.pasting ? 'pasted' : opts.place ? 'inserted' : 'imported';
    const stale = { ok: false, stale: true, message: opts.pasting ? STALE_PASTE : opts.place ? STALE_INSERT : `The project changed while “${name}” was being imported. Import it again.` };
    // The code it brings, worked out for the project as the place to put it was: the revision named must be this one.
    if (opts.revision !== undefined && s.revision !== opts.revision) return stale;
    // A file of a component this project has already, the same on either side (#3468), adds nothing: the one here is it,
    // and nothing is asked or written. Inserting one places it, in the change that lands it. Helper files it carries
    // are checked against the project's own as an import checks them, which writes one that has gone.
    const reusable = () => (opts.place || run || pkg.files?.length || held() ? undefined : reusedComponent(s.state, pkg));
    const same = reusable();
    if (same) {
      if (!current()) return closed;
      const fonts = await this.packageFontNote(s, pkg, same.name);
      if (!current()) return closed;
      // Changed while the fonts were looked up: what was found may be another now.
      if (reusable()?.id !== same.id) return stale;
      return { ok: true, definitionId: same.id, name: s.state.components[same.id].name, reused: true, ...(fonts ? { notes: [fonts] } : {}) };
    }
    // Worked out for where it goes, as it lands: a component placed inside one it renders lands as a copy (#3468).
    const code = importedCode(s.state, { id: '', pkg, images: {}, ...(opts.place ? { place: { ...opts.place, nodeId: '' } } : {}) });
    // A component of the project's own it matches (#2204) may be updated in place, keeping its placements, rather than
    // joined by a copy of the same name: only the editor's own import of a file asks, before anything is written.
    let replace: { id: string; name: string; revision: number } | undefined;
    const match = opts.place || run ? undefined : updatableComponent(s.state, pkg);
    if (match) {
      let update = opts.update === true;
      // The project as the author was asked about it is the one the update lands on.
      const askedAt = s.revision;
      if (opts.ask) {
        const uses = instancesOf(s.state, match.id).length;
        const r = await dialog.showMessageBox(this.getWindow()!, {
          type: 'question',
          buttons: ['Cancel', 'Import as a separate copy', 'Update existing component'],
          defaultId: 2,
          cancelId: 0,
          message: `Update “${match.name}”?`,
          detail: `This project already has “${match.name}”${uses ? `, used ${uses === 1 ? 'once' : `${uses} times`}` : ''}. Updating it brings in the new version everywhere it is used, keeping the content its placements hold wherever the new version still takes it. A separate copy leaves it as it is.`
        });
        if (r.response === 0) return { ok: false };
        if (!current()) return closed;
        update = r.response === 2;
        if (update && s.revision !== askedAt) return stale;
      }
      if (update) replace = { id: match.id, name: match.name, revision: askedAt };
    }
    // Helper files of a developer's own (#2233) are brought in only by the editor, as a developer's code is checked.
    if (run && pkg.files?.length) return { ok: false, message: `“${name}” brings code files of the project’s own, which only the author can bring in. Ask them to insert it from Insert, where their saved components are listed.` };
    if ((code.length || pkg.files?.length) && opts.ask) {
      // A run stopped while the package was read asks nothing.
      const before = held();
      if (run && before) return before;
      if (!(await loadSettings()).settings.developerMode) return { ok: false, message: `“${name}” includes code components, which need Developer mode. Turn on Developer mode in Settings to import it.` };
      const names = [...code.map((d) => `“${d.name}”`), ...(pkg.files ?? []).map((f) => f.path)].join(', ');
      const r = await dialog.showMessageBox(this.getWindow()!, {
        type: 'warning',
        buttons: ['Cancel', 'Import code'],
        defaultId: 0,
        cancelId: 0,
        // Stopping the AI request that asked closes the question, as Cancel.
        ...(run ? { signal: run.signal } : {}),
        message: `“${name}” includes code`,
        detail: `This package brings code (${names}). Its code runs on this computer whenever the site is previewed or built, and the checks it passes can't make code from someone else safe. Import it only from someone you trust.`
      });
      if (run?.signal.aborted) return { ok: false, message: 'Canceled' };
      if (r.response !== 1) return run ? { ok: false, message: `The author chose not to let the code of “${name}” in, so nothing was inserted.` } : { ok: false };
      if (!current()) return closed;
    }
    // Its images are written before their records exist, so the session holds off sweeping meanwhile.
    return this.serialImport(() =>
      s.withImport(async () => {
        if (!current()) return closed;
        const busy = held();
        if (busy) return busy;
        if (s.readOnly) return { ok: false, message: s.readOnly.reason };
        // Waiting its turn behind another import, the project may have moved on from the place it was to go.
        if (opts.revision !== undefined && s.revision !== opts.revision) return stale;
        let prepared: PreparedImport;
        try {
          prepared = await preparePackageImport(s.dir, s.state, pkg, { codeAllowed: (await loadSettings()).settings.developerMode, fence: this.writeFence(s) });
        } catch (e) {
          return { ok: false, message: (e as Error).message };
        }
        // The helper files it brought (#2233) stay unless the import was refused before anything of it was saved.
        let landed = false;
        try {
          const result = await (async (): Promise<ComponentImportResult & LandingFailure & { nodeId?: string; ops?: EditOperation[]; results?: unknown[] }> => {
          // Asked again now the images are in: Developer mode or the assistant may have changed meanwhile.
          if (!current()) return closed;
          const busyNow = held();
          if (busyNow) return busyNow;
          const nodeId = opts.place ? newId('n') : undefined;
          // Landing as the component a place was planned beside (#3475), on the project as it is now: it goes there. Both
          // places are in one owner, which is all of a place that reuse reads.
          const inside = opts.place?.owner.kind === 'component' ? opts.place.owner.id : undefined;
          const place = opts.again && reusedDefinitions(s.state, prepared.input.pkg, undefined, inside).fromProject.get(prepared.input.pkg.rootId) === opts.again.definitionId ? opts.again.place : opts.place;
          if (place) prepared.input.place = { ...place, nodeId: nodeId! };
          // What the author chose to update must be what is updated: a change to the project since asks them again.
          if (replace) {
            if (s.revision !== replace.revision) return stale;
            prepared.input.replace = replace.id;
          }
          const codeAllowed = (await loadSettings()).settings.developerMode;
          // The code asked about is the code that lands: the project may have changed (another theme, say) while this
          // waited, so code the author wasn't asked about stops it, and the change lands on the project as checked here.
          const asked = new Set(code.map((d) => d.id));
          if (opts.ask && importedCode(s.state, prepared.input).some((d) => !asked.has(d.id))) return stale;
          const operations: EditOperation[] = [...prepared.assets, { type: 'component.import', importId: prepared.input.id }];
          // An AI run's batch is one of its own changes, which the run's one History step takes back; it lands only while
          // that run still holds the project, asked again as the batch gets its turn.
          const asRun = run ? { source: 'ai' as const, runId: run.id, history: false, guard: () => (run.signal.aborted || this.aiRunId() !== run.id ? { code: 'CANCELLED' as const, message: 'Canceled', recoverable: false } : null) } : { source: 'user' as const };
          let r: Awaited<ReturnType<ProjectSession['apply']>>;
          try {
            r = await s.apply(
              // A placement lands only on the revision its place was worked out on; a file, on the project as just checked.
              { operations, expectedRevision: opts.revision ?? replace?.revision ?? s.revision },
              { label: opts.label ?? (replace ? `Update ${replace.name}` : `Import ${name}`), ...asRun, codeAllowed, componentImport: prepared.input }
            );
          } catch (e) {
            landed = true;
            throw e;
          }
          landed = !importRefusedUnsaved(r.error);
          if (!r.ok) {
            if (r.error?.code === 'STALE_REVISION') return stale;
            if (r.error?.code === 'CANCELLED') return { ok: false, message: r.error.message };
            // Where a contact form sends its messages is the author's to decide: an AI run's insert never decides it.
            if (run && formRoutingReview(r.error)) return { ok: false, message: `“${name}” would change where a contact form sends its messages, which only the author decides. Ask them to insert it from Insert, where their saved components are listed.` };
            // Refused for what it is or where it goes; a conflict with the files on disk is no fault of the place.
            const rejected = r.error?.code === 'VALIDATION_FAILED' || r.error?.code === 'INVALID_ARGUMENT';
            return { ok: false, ...(rejected ? { rejected: true } : {}), message: `${replace ? `“${replace.name}” was not updated` : `“${name}” was not ${verb}`}: ${(r.error?.message ?? 'it could not be added.').replace(/^Operation \d+ \([\w.]+\): /, '')}` };
          }
          const last = r.results?.at(-1);
          const definitionId = last?.definitionId;
          const notes = Array.isArray(last?.notes) ? last.notes.filter((n): n is string => typeof n === 'string') : [];
          // The name it has here: an update's keeps its own, and a copy landing beside one of the same name takes its own (#3468).
          const landedName = (typeof definitionId === 'string' && Object.hasOwn(s.state.components, definitionId) ? s.state.components[definitionId].name : undefined) ?? replace?.name ?? name;
          const fonts = await this.packageFontNote(s, pkg, landedName);
          if (fonts) notes.push(fonts);
          return {
            ok: true,
            definitionId: typeof definitionId === 'string' ? definitionId : undefined,
            name: landedName,
            ...(last?.reused === true ? { reused: true } : {}),
            ...(replace ? { updated: true } : {}),
            entryId: r.entryId,
            revision: r.revision,
            ...(notes.length ? { notes } : {}),
            ...(nodeId && last?.nodeId === nodeId ? { nodeId } : {}),
            // What a run landed, for its report of the change.
            ...(run ? { ops: operations, results: r.results ?? [] } : {})
          };
          })();
          return result;
        } finally {
          if (!landed) await prepared.discard();
        }
      })
    );
  }

  /** What a package's components use of the fonts of the project it came from that `s` lacks (#1418), said for the author. */
  private async packageFontNote(s: ProjectSession, pkg: ComponentPackage, name: string): Promise<string | undefined> {
    const fontAssets = Object.fromEntries(Object.entries(s.state.assets.assets).filter(([, a]) => a?.kind === 'font'));
    const gone = new Set((await findMissingAssetFiles(s.dir, fontAssets).catch(() => [])).map((m) => m.assetId));
    return missingFontNote(s.state, pkg, name, gone);
  }

  /** The personal component library's folder (#372): on this computer, for every project. */
  private libraryRoot(): string {
    return join(app.getPath('userData'), 'saved-components');
  }

  /**
   * The personal component library, for the project open as `opening`: each saved component says whether it would bring
   * code into this project, so Insert lists it only in Developer mode.
   */
  async savedComponents(opening: string): Promise<SavedComponent[]> {
    const s = this.openedAs(opening);
    return s ? this.savedFor(s.state) : [];
  }

  /**
   * The personal library as `state` would take each saved component: whether it brings code is worked out for it, and
   * which of its components it was saved from, when that is in it still (#2205).
   */
  private async savedFor(state: ProjectState): Promise<SavedComponent[]> {
    const root = this.libraryRoot();
    return Promise.all(
      (await listSaved(root)).map(async (c) => {
        // Named whenever this is the project it came from: the panel checks, as its menu opens, that the project has the
        // component now (an Undo can bring it back while the list stays as it was).
        const source = c.origin.projectId === state.manifest.projectId ? c.origin.definitionId : undefined;
        return {
          id: c.id,
          digest: c.digest,
          name: c.name,
          ...(c.description ? { description: c.description } : {}),
          role: c.role,
          ...(c.category ? { category: c.category } : {}),
          ...(c.tags?.length ? { tags: c.tags } : {}),
          // The component saved is the package's root: the one with the ID it had in the project it was saved from.
          kind: c.definitions.find((d) => d.id === c.origin.definitionId)!.kind,
          ...(c.lineage ? { lineage: c.lineage } : {}),
          code: codeBrought(state, c.definitions).length > 0,
          savedAt: c.savedAt,
          ...(c.from ? { from: c.from } : {}),
          ...(c.thumb && (await hasSavedThumb(root, c)) ? { thumb: c.thumb } : {}),
          ...(source ? { source } : {})
        };
      })
    );
  }

  /**
   * Save a project component to the personal library (#372), as the package Export writes, so any project can insert
   * it. Saving it again replaces the earlier copy. `notes` says what the saved copy leaves out.
   */
  async saveComponentToLibrary(definitionId: string, opening: string, stillWanted?: () => boolean, replaces?: string): Promise<SaveToLibraryResult> {
    const s = this.openedAs(opening);
    if (!s) return { ok: false, message: 'That project is no longer open.' };
    const state = s.state;
    const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
    if (!def || def.owner !== 'project' || def.category === 'shell') return { ok: false, message: 'That component is no longer in this project.' };
    try {
      const { text, notes, pkg } = await buildComponentPackage(s.dir, state, definitionId, `SiteOrigin Builder ${app.getVersion()}`);
      // An AI request stopped while the package was made or the save waited its turn, or its project closed, saves
      // nothing: the copy saved before stays.
      const wanted = stillWanted ? () => stillWanted() && !!this.openedAs(opening) : undefined;
      const { card, replaced } = await saveToLibrary(this.libraryRoot(), {
        text,
        name: def.name,
        ...(def.description ? { description: def.description } : {}),
        role: definitionRole(state, definitionId),
        category: def.category,
        tags: def.tags,
        definitions: packagedDefinitions(pkg.definitions),
        from: projectDisplayName(state),
        origin: { projectId: state.manifest.projectId, definitionId },
        lineage: lineageOf(state.components, def),
        ...(replaces !== undefined ? { replaces } : {})
      }, wanted);
      // Its picture is photographed once the save has landed, and only of the component as it was saved: a project
      // changed meanwhile could show something else, so it is left without one.
      if (card.thumb) void this.keepSavedPicture(card.id, card.thumb, definitionId, opening, () => this.openedAs(opening) === s && s.state === state);
      return { ok: true, id: card.id, name: card.name, replaced, notes };
    } catch (e) {
      if (e instanceof SaveCanceled) return { ok: false, message: 'Canceled' };
      if (e instanceof SaveStale) return { ok: false, changed: true, message: `“${def.name}” was removed from your library or saved again since Insert listed it, so it was not updated.` };
      return { ok: false, message: `“${def.name}” was not saved to your library: ${(e as Error).message}` };
    }
  }

  /**
   * The picture of a component just saved to the library (#2205), as its project's thumbnail shows it now, kept beside
   * its card while the card still names picture `thumb`. An Insert panel open lists it again once it is there. Nothing
   * happens when the component can't be pictured now: its row shows the library's mark.
   */
  private async keepSavedPicture(id: string, thumb: string, definitionId: string, opening: string, asSaved: () => boolean): Promise<void> {
    try {
      // Asked once, and only while the project is as it was saved. Not asked again on failure: Insert's own tile spends
      // the thumbnails' retry of a picture that failed by chance, and must keep it.
      if (!asSaved()) return;
      const got = await this.thumbs.get(definitionId, opening);
      const url = got.state === 'ready' ? got.url : undefined;
      const png = url?.startsWith('data:image/png;base64,') ? Buffer.from(url.slice('data:image/png;base64,'.length), 'base64') : null;
      if (png && (await keepSavedThumb(this.libraryRoot(), id, thumb, png))) this.send('library:changed');
    } catch {
      // A picture is never more than a nicety: the saved component is there without one.
    }
  }

  /** The picture `thumb` of a saved component for Insert, as a data URL, or null when there is none. */
  async savedComponentThumb(id: string, thumb: string): Promise<string | null> {
    const png = await readSavedThumb(this.libraryRoot(), id, thumb).catch(() => null);
    return png ? `data:image/png;base64,${png.toString('base64')}` : null;
  }

  /**
   * Rename generation `digest` of a saved component in the personal library (#2205). Inserting it from then on names
   * the component that way, as does Export, and saving it again from its project keeps the name.
   */
  async renameSavedComponent(id: string, digest: string, name: string): Promise<SavedRenameResult> {
    try {
      const r = await renameSaved(this.libraryRoot(), id, digest, name);
      if (r.result === 'renamed') return { ok: true, name: r.card.name };
      return { ok: false, changed: true, message: r.result === 'gone' ? 'That component is no longer in your library.' : 'It was saved again since Insert listed it. Rename it again to rename the newer copy.' };
    } catch (e) {
      return { ok: false, message: `It couldn’t be renamed: ${(e as Error).message}` };
    }
  }

  /**
   * Save generation `digest` of a saved component as a package file another project can import (#2205): the file the
   * library keeps for it, written where the chooser says unless `dest` is given.
   */
  async exportSavedComponent(id: string, digest: string, dest?: string): Promise<ComponentExportResult> {
    const root = this.libraryRoot();
    const listed = await findSaved(root, id);
    const changed = { ok: false, changed: true, message: 'That component was removed from your library or saved again since Insert listed it. Export it again from the list as it is now.' };
    if (!listed || listed.digest !== digest) return changed;
    let file = dest;
    if (!file) {
      const r = await dialog.showSaveDialog(this.getWindow()!, {
        title: `Export ${listed.name}`,
        defaultPath: join(app.getPath('documents'), packageFileName(listed.name)),
        filters: [{ name: 'SiteOrigin component', extensions: ['json'] }],
        buttonLabel: 'Export',
        properties: ['showOverwriteConfirmation', 'createDirectory']
      });
      if (r.canceled || !r.filePath) return { ok: false };
      file = r.filePath;
    }
    // Never into the open project, outside its history, nor over the library's own files.
    if (this.session && isInside(this.session.dir, file)) return { ok: false, message: 'Choose a location outside the project folder.' };
    if (isInside(root, file)) return { ok: false, message: 'Choose a location outside your library’s folder.' };
    try {
      // The generation listed, still the library's and read as it is now: one saved again, renamed or removed while the
      // chooser was open is not written, even while its old package waits to be tidied away.
      if ((await findSaved(root, id))?.digest !== digest) return changed;
      const bytes = await readRegularFile(savedPackagePath(root, listed), MAX_PACKAGE_BYTES).catch(() => null);
      if (!bytes || sha(bytes).slice(0, 24) !== digest) return changed;
      await atomicWrite(file, bytes);
      return { ok: true, path: file };
    } catch (e) {
      return { ok: false, message: `“${listed.name}” was not exported: ${(e as Error).message}` };
    }
  }

  /** Take generation `digest` of a component out of the personal library; a newer save of it stays (`changed`). */
  async removeSavedComponent(id: string, digest: string): Promise<'removed' | 'changed' | 'gone'> {
    return removeSaved(this.libraryRoot(), id, digest);
  }

  /**
   * Insert a saved component (#372) into the project open as `opening`, still at `revision`: its package is read from
   * the library and imported, with the component placed at `place` as its role says, as one change, so one Undo takes
   * both back. A saved file may have been changed by anything on this computer since it was saved, so code it would
   * bring always needs Developer mode and the author's say-so, as a file chosen to import does.
   */
  async insertSavedComponent(id: string, digest: string, place: SavedInsertPlace, opening: string, revision: number, run?: LandingRun): Promise<SavedInsertResult & LandingFailure & { ops?: EditOperation[]; results?: unknown[] }> {
    const s = this.openedAs(opening);
    const closed = { ok: false, message: 'The project was closed before the component could be inserted.' };
    if (!s) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (run ? run.signal.aborted || this.aiRunId() !== run.id : this.aiBusy()) return { ok: false, message: run ? 'Canceled' : 'The AI is making changes. Stop it before inserting a component.' };
    const root = this.libraryRoot();
    const gone = { ok: false, gone: true, message: 'That component is no longer in your library.' };
    const card = await findSaved(root, id);
    if (!card) return gone;
    // Saved again since the list was shown: the author picked the copy they saw, so the list is shown afresh first.
    if (card.digest !== digest) return { ok: false, gone: true, message: `“${card.name}” was saved again since Insert listed it. Choose it again to insert the newer copy.` };
    let pkg: ComponentPackage;
    try {
      pkg = await readComponentPackage(savedPackagePath(root, card));
    } catch (e) {
      // Removed or saved again while it was being read.
      if ((await findSaved(root, id))?.digest !== digest) return gone;
      return { ok: false, message: `“${card.name}” could not be read from your library. ${(e as Error).message}` };
    }
    if (!this.openedAs(opening)) return closed;
    const name = pkg.definitions.find((d) => d.id === pkg.rootId)?.name ?? card.name;
    return this.landPackage(s, pkg, { ask: true, closed, opening, revision, place: { ...place, role: card.role }, label: `Insert ${name}`, ...(run ? { run } : {}) });
  }

  /**
   * The personal library as an AI request on the project open now reaches it (#1970): listed for the project as the
   * request reads it, a project component saved to it, and a saved component inserted as one of the run's own changes,
   * which the run's History step takes back. Code a saved component brings asks the author first, as Insert does.
   * Null with no project open.
   */
  agentLibrary(): AgentLibrary | null {
    const opening = this.workspaceKey;
    if (!opening || !this.openedAs(opening)) return null;
    return {
      list: (state) => (this.openedAs(opening) ? this.savedFor(state) : Promise.resolve([])),
      save: async (definitionId, stillWanted) => {
        const r = await this.saveComponentToLibrary(definitionId, opening, stillWanted);
        // An Insert panel already open lists the copy saved.
        if (r.ok) this.send('library:changed');
        return r;
      },
      insert: (runId, id, digest, place, revision, signal) => this.insertSavedComponent(id, digest, place, opening, revision, { id: runId, signal })
    };
  }

  /**
   * The posts import under review (#399): the plan shown to the author, bound to the project and the revision it was
   * made against. Importing takes it, once; anything else that changes the project makes it stale. The plan itself
   * waits on disk while the review is open (review-store.ts), or, when something stops it, only the reason does: for
   * each way of importing the posts already in the project (#1519), which is chosen when importing.
   */
  private postImport: PendingPostImport | null = null;
  /** How the pictures an author asks to download are fetched (#2131): the platform's, or a test's. */
  postMediaFetch?: ImageFetcher;
  /** Reviews begun (and projects closed): a review that ends after a later one began, or its project closed, is no one's. */
  private postReviews = 0;
  /** Plans being kept or removed on disk: a close waits for them, so none outlives its project. */
  private reviewWork = new Set<Promise<unknown>>();
  /** What earlier runs left in the reviews' folder, swept once, before this run keeps its first plan there. */
  private reviewsSwept: Promise<void> | null = null;

  /** Where the plans of reviews are kept (review-store.ts). */
  private postReviewRoot(): string {
    return join(app.getPath('userData'), 'post-reviews');
  }

  private trackReview<T>(work: Promise<T>): Promise<T> {
    this.reviewWork.add(work);
    const done = () => void this.reviewWork.delete(work);
    work.then(done, done);
    return work;
  }

  /** Remove a review's plan on disk, as part of the work a close waits for. */
  private dropReview(stored: StoredPlan | null | undefined): void {
    if (stored) void this.trackReview(dropPlan(stored));
  }

  /** Every plan being kept or removed, settled (a plan kept meanwhile is removed by the review that kept it). */
  private async settleReviews(): Promise<void> {
    while (this.reviewWork.size) await Promise.allSettled([...this.reviewWork]);
  }

  /**
   * Put `next` under review, letting go of the one it replaces and its plan on disk, and stopping any download of its
   * pictures: those it downloaded go too, once the download has ended, unless `next` (read again from it) keeps them.
   */
  private setPostImport(next: Controller['postImport']): void {
    const old = this.postImport;
    this.postImport = next;
    if (old && old !== next) {
      this.dropReview(old.stored);
      this.letGoOfDownloads(old, next);
    }
  }

  /** Stop `old`'s download, and remove its downloaded pictures once it has ended, unless `next` keeps them. */
  private letGoOfDownloads(old: PendingPostImport, next: PendingPostImport | null): void {
    old.downloading?.abort.abort();
    const store = old.downloads;
    if (!store || next?.downloads === store) return;
    const ended = old.downloading?.done ?? Promise.resolve();
    void this.trackReview(ended.catch(() => undefined).then(() => dropDownloads(store)));
  }

  /**
   * Choose a WordPress export or a folder of Markdown posts (the chooser, unless `path` is given), read it in the
   * import reader, and plan the import into collection `collectionId` (null: Posts, made when the project has none),
   * writing nothing. The review replaces any earlier one.
   */
  async reviewPostImport(kind: PostImportKind, opening: string, collectionId: string | null, path?: string): Promise<PostImportReviewResult> {
    const s = this.session;
    const closed = { ok: false as const, message: 'The project was closed before the posts could be read.' };
    if (!s || opening !== this.workspaceKey || this.closing) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // A collection posts can't go into says so before a chooser opens. An import into Posts brings a WordPress export's
    // pages too (#1847), which need nothing of Posts: one of pages alone still comes in, and the review says why the
    // posts of any other can't.
    const target = postImportTargetProblem(s.state, collectionId);
    const pagesMayCome = kind === 'wordpress' && (collectionId === null || collectionId === POSTS_COLLECTION_ID) && Object.hasOwn(s.state.collections, POSTS_COLLECTION_ID);
    if (target && !pagesMayCome) return { ok: false, message: target };
    this.setPostImport(null);
    const generation = ++this.postReviews;
    let file = path;
    if (!file) {
      // The chooser names the collection the posts go into, when it is there already.
      const into = collectionId !== null && Object.hasOwn(s.state.collections, collectionId) ? ` into ${s.state.collections[collectionId].settings.name}` : '';
      const r =
        kind === 'wordpress'
          ? await dialog.showOpenDialog(this.getWindow()!, { title: collectionId === null || collectionId === POSTS_COLLECTION_ID ? 'Import posts and pages from WordPress' : `Import posts${into} from WordPress`, buttonLabel: 'Read', properties: ['openFile'], filters: [{ name: 'WordPress export', extensions: ['xml'] }] })
          : await dialog.showOpenDialog(this.getWindow()!, { title: `Import a folder of Markdown posts${into}`, buttonLabel: 'Read', properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      file = r.filePaths[0];
    }
    if (this.session !== s || opening !== this.workspaceKey || this.closing) return closed;
    return this.planReview(s, opening, { kind, file, collectionId }, undefined, () => generation === this.postReviews);
  }

  /**
   * Read review `id`'s WordPress export again with the post types `postTypes` chosen (#2132), into the same collection,
   * and put the new review in its place once it is ready. Until then review `id` is still the one under review: one
   * that can't be read leaves it so, and one canceled or replaced meanwhile is no one's.
   */
  async refreshPostImport(id: string, opening: string, postTypes: string[], download?: PostImportExisting, intoHome = false, replaceStarter: string[] = []): Promise<PostImportReviewResult> {
    const s = this.session;
    const pending = this.postImport;
    if (!pending || pending.id !== id) return { ok: false, message: 'This import was already finished or canceled. Choose Import posts again.' };
    if (!s || pending.session !== s || opening !== pending.opening || opening !== this.workspaceKey || this.closing) return { ok: false, message: 'The project was closed before the posts could be read.' };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // One read again at a time: the first decides what the review becomes.
    if (pending.refreshing) return { ok: false, message: 'The export is already being read again.' };
    const offered = new Set(pending.read.postTypes);
    if (pending.read.kind !== 'wordpress' || postTypes.some((t) => !offered.has(t))) return { ok: false, message: 'Those post types can’t be imported.' };
    // Only the addresses this review showed the author, for the way of importing they chose (#2131).
    const urls = download ? pending.offer[download] : undefined;
    if (urls && !urls.length) return { ok: false, message: 'There are no pictures to download from the old site.' };
    const target = postImportTargetProblem(s.state, pending.read.collectionId);
    const pagesMayCome = (pending.read.collectionId === null || pending.read.collectionId === POSTS_COLLECTION_ID) && Object.hasOwn(s.state.collections, POSTS_COLLECTION_ID);
    if (target && !pagesMayCome) return { ok: false, message: target };
    const generation = this.postReviews;
    // Read again, it is never imported as it was: the author is choosing other types (#2132).
    pending.refreshing = true;
    try {
      return await this.planReview(s, opening, pending.read, postTypes, () => generation === this.postReviews && this.postImport === pending, { from: pending, ...(urls ? { download: urls } : {}) }, intoHome, replaceStarter);
    } finally {
      pending.refreshing = false;
    }
  }

  /**
   * Read `read.file` in the import reader and plan its import into `read.collectionId`, writing nothing, then put the
   * review in place of any other while `current()` says it is still wanted. `postTypes`: the WordPress post types read
   * as posts, the reader's default without.
   */
  private async planReview(
    s: ProjectSession,
    opening: string,
    { kind, file, collectionId }: Omit<PostReviewRead, 'postTypes'>,
    postTypes: string[] | undefined,
    current: () => boolean,
    /** A review read again: the one it replaces, whose downloaded pictures it keeps, and the addresses to download first. */
    again?: { from: PendingPostImport; download?: string[] },
    /** The old site's front page goes on the Home page (#2155). */
    intoHome = false,
    /** The starter pages imported pages take the place of (#3097), by the keys the review offered them by. */
    replaceStarter: string[] = []
  ): Promise<PostImportReviewResult> {
    const closed = { ok: false as const, message: 'The project was closed before the posts could be read.' };
    const review = perf.span('posts.review', { kind });
    try {
      // The pages the reader links to and the project the plan is made against are the same revision of it.
      const revision = s.revision;
      const pages = readerPages(s.state);
      let source: ParsedSource;
      const read = perf.span('posts.read', { kind });
      try {
        // The posts imported before, so a link to one this export leaves out still goes to its entry (#1519). An import
        // into Posts brings a WordPress export's pages too (#1847); one into another collection brings its posts alone.
        const withPages = kind === 'wordpress' && (collectionId === null || collectionId === POSTS_COLLECTION_ID);
        source = await postReader.read(kind, file, pages, kind === 'wordpress' ? knownPosts(s.state, collectionId) : undefined, withPages, postTypes);
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      } finally {
        read();
      }
      if (this.session !== s || opening !== this.workspaceKey || this.closing) return closed;
      // Another review began meanwhile: this one is no one's, so it is not planned.
      if (!current()) return { ok: false };
      if (s.revision !== revision) return { ok: false, message: 'The project changed while the posts were being read. Choose Import posts again.' };
      // The pictures the author asked to download (#2131), only those still missing from the posts read now, then what
      // came of every download so far. Nothing asks the web otherwise.
      let downloads = again?.from.downloads ?? null;
      if (again?.download) {
        const asked = new Set(again.download);
        const urls = [...new Set(source.media.flatMap((m) => (m.download && !m.path && asked.has(m.download) ? [m.download] : [])))];
        if (urls.length) {
          const from = again.from;
          try {
            await (this.reviewsSwept ??= sweepPlans(this.postReviewRoot()));
            downloads = from.downloads ??= await this.trackReview(createDownloadStore(this.postReviewRoot()));
          } catch {
            return { ok: false, message: 'The pictures could not be downloaded: there was no room for them on this computer. Check that there is space on the disk, then try again.' };
          }
          // Let go of meanwhile: its folder goes with it (setPostImport), and nothing is fetched.
          if (!current()) {
            if (this.postImport !== from) void this.trackReview(dropDownloads(downloads));
            return { ok: false };
          }
          const abort = new AbortController();
          const done = downloadPictures(downloads, urls, { signal: abort.signal, ...(this.postMediaFetch ? { fetchImage: this.postMediaFetch } : {}) });
          from.downloading = { abort, done };
          try {
            await this.trackReview(done);
          } finally {
            if (from.downloading?.done === done) from.downloading = undefined;
          }
          if (this.session !== s || opening !== this.workspaceKey || this.closing) return closed;
          if (!current()) return { ok: false };
          if (s.revision !== revision) return { ok: false, message: 'The project changed while the pictures were being downloaded. Choose Import posts again.' };
        }
      }
      applyDownloads(source.media, downloads);
      // The read is this review's alone: its posts' text goes as the plan takes it in. A plan that can be imported
      // waits on disk, not in memory, and is put there before the engine checks it, so the copy kept and the engine's
      // copies of every post are never in memory at once; one that can't needs only its reason.
      const plan = planPostImport(s.state, source, undefined, { consume: true, check: false, collectionId, ...(intoHome ? { frontPage: 'home' as const } : {}), ...(replaceStarter.length ? { replaceStarter } : {}) });
      const id = randomUUID();
      let stored: StoredPlan | null = null;
      if (!plan.problems.length) {
        try {
          const root = this.postReviewRoot();
          await (this.reviewsSwept ??= sweepPlans(root));
          stored = await this.trackReview(storePlan(plan, root));
        } catch {
          return { ok: false, message: 'The posts were read, but their review could not be kept on this computer. Check that there is space on the disk, then choose Import posts again.' };
        }
        // Still this project's latest review, and checked against the very revision it was made for.
        const gone = this.session !== s || opening !== this.workspaceKey || this.closing;
        if (gone || !current() || s.revision !== revision) {
          this.dropReview(stored);
          return gone ? closed : !current() ? { ok: false } : { ok: false, message: 'The project changed while the posts were being read. Choose Import posts again.' };
        }
      }
      // What the review shows, then the engine's check, which spends the plan's posts: only its problems are read after.
      // With posts or pages already in the project, skipping them and updating them are each checked, the second spending them.
      const preview = postImportPreview(id, plan);
      const skip = selectPlan(plan, 'skip');
      const update = preview.update ? selectPlan(plan, 'update') : null;
      // The addresses the review offers to download for each way of importing, and only those (#2131).
      const offer = { skip: offeredDownloads(skip), update: offeredDownloads(update ?? skip) };
      if (stored) {
        if (update) checkPlan(s.state, skip);
        checkPlan(s.state, update ?? skip, { spend: true });
        preview.problems = [...skip.problems];
        if (update && preview.update) preview.update.problems = [...update.problems];
        if (skip.problems.length && (!update || update.problems.length)) {
          this.dropReview(stored);
          stored = null;
        }
      }
      const problems = { skip: skip.problems[0] ?? null, update: (update ?? skip).problems[0] ?? null };
      // Kept while the project closed or another review began: it is no one's.
      if (!current() || this.session !== s || opening !== this.workspaceKey || this.closing) {
        this.dropReview(stored);
        return !current() ? { ok: false } : closed;
      }
      // Pictures are read later from where the reader found them (the very folder it checked them in, never one moved
      // into its place), each only when it is the very file found.
      this.setPostImport({ id, session: s, opening, revision, stored, problems, pictures: source.pictures, read: { kind, file, collectionId, postTypes: (source.postTypes ?? []).map((t) => t.type) }, downloads, offer });
      return { ok: true, preview };
    } finally {
      review();
    }
  }

  /** Forget review `id`. */
  cancelPostImport(id: string): void {
    if (this.postImport?.id === id) this.setPostImport(null);
  }

  /**
   * Import the posts of review `id`: their pictures become library images (checked, with their responsive copies),
   * then the collection, its categories and tags, the entries and their old addresses land as one change, or nothing
   * does. The posts already in the project are skipped, or with `update` each takes its source's details. Refused once
   * the project has changed since the review.
   */
  commitPostImport(id: string, opening: string, addToNavigation: boolean, existing: PostImportExisting = 'skip'): Promise<PostImportResult> {
    return timed('controller.commitPostImport', () => this.commitPostImportNow(id, opening, addToNavigation, existing), (r) => ({ ok: !!r?.ok, imported: r?.imported ?? 0, updated: r?.updated ?? 0 }))();
  }

  private async commitPostImportNow(id: string, opening: string, addToNavigation: boolean, existing: PostImportExisting): Promise<PostImportResult> {
    const pending = this.postImport;
    if (!pending || pending.id !== id) return { ok: false, message: 'This import was already finished or canceled. Choose Import posts again.' };
    if (pending.refreshing) return { ok: false, message: 'The export is being read again with the post types chosen. Import once its review shows.' };
    // Taken, once: its plan on disk and its downloaded pictures go whatever comes of it.
    this.postImport = null;
    try {
      return await this.commitPending(pending, opening, addToNavigation, existing);
    } finally {
      this.dropReview(pending.stored);
      this.letGoOfDownloads(pending, null);
    }
  }

  private async commitPending(pending: NonNullable<Controller['postImport']>, opening: string, addToNavigation: boolean, existing: PostImportExisting): Promise<PostImportResult> {
    const s = this.session;
    const closed = { ok: false, message: 'The project was closed before the posts could be imported.' };
    const stale = { ok: false, message: 'The project changed while the import was being reviewed, so nothing was imported. Choose Import posts again to see what it would do now.' };
    const busy = { ok: false, message: 'The AI is making changes. Stop it before importing posts.' };
    const open = () => !!s && this.session === s && s === pending.session && opening === pending.opening && opening === this.workspaceKey && !this.closing;
    if (!s || !open()) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const problem = pending.problems[existing];
    if (problem || !pending.stored) return { ok: false, message: problem ?? 'These posts can’t be imported.' };
    if (this.aiBusy()) return busy;
    if (s.revision !== pending.revision) return stale;
    let plan: PostImportPlan;
    try {
      plan = selectPlan(await loadPlan<PostImportPlan>(pending.stored), existing);
    } catch {
      return { ok: false, message: 'The review could not be read back, so nothing was imported. Choose Import posts again.' };
    }
    // Every post and page was already in the project, and they are skipped: there is nothing to do, still for the review it was.
    const newPages = plan.pages.filter((p) => !p.existing).length;
    const updatedPages = plan.pages.length - newPages;
    if (!plan.posts.length && !plan.pages.length) return !open() ? closed : s.revision !== pending.revision ? stale : { ok: true, imported: 0, updated: 0, importedPages: 0, updatedPages: 0 };
    // The pictures are written before their records exist, so the session holds off sweeping meanwhile. A close waits
    // for the import once it has begun (never while it only waits its turn), so its pictures' source is closed first.
    return this.serialImport(() =>
      s.withImport((): Promise<PostImportResult> =>
        this.trackReview(
          (async (): Promise<PostImportResult> => {
            if (!open()) return closed;
            if (s.revision !== pending.revision) return stale;
            const known = Object.values(s.state.assets.assets);
            const createdAt = new Date().toISOString();
            const assetIds = new Map<string, string>();
            const byFile = new Map<string, string>();
            /** The note of each file that could not be added and the keys that name it, so it is said once. */
            const refused = new Map<string, { note: NonNullable<PostImportResult['notes']>[number]; keys: Set<string> }>();
            const added: AssetRecord[] = [];
            const notes: NonNullable<PostImportResult['notes']> = [];
            // The posts and pages each picture is shown in, so a picture that can't be added says where it is missing.
            const shownIn = (keys: Set<string>) => {
              const is = (key: string | undefined) => key !== undefined && keys.has(key);
              return [
                ...plan.posts.filter((p) => is(p.featured) || is(p.socialImage) || p.body.some((b) => isImageBlock(b) && is(b.assetId))).map((p) => p.title),
                ...plan.pages.filter((p) => !p.existing && (is(p.socialImage) || p.sections.some((x) => x.some((b) => isImageBlock(b) && is(b.assetId))) || widgetPictures(p).some(is))).map((p) => p.title)
              ];
            };
            // The import's pictures, opened when the first is read and closed once the last is (#3692); the review's own
            // downloads (#2131) are read from their folder.
            let opened: Promise<PictureReader> | undefined;
            const downloads = pending.downloads ? folderReader(pending.downloads.realDir) : null;
            const readerOf = (m: SourceMedia): Promise<PictureReader> => {
              if (!m.downloaded) return (opened ??= openPictures(pending.pictures));
              return downloads ? Promise.resolve(downloads) : Promise.reject(new Error('its download is gone.'));
            };
            try {
              for (const m of plan.media) {
                if (!open()) return closed;
                // The same file as the review found it: two references that found it changed between them are two.
                const at = m.path === undefined ? undefined : `${pictureFile(m)}\n${m.stamp ?? ''}`;
                if (!m.path || !at) continue;
                const already = byFile.get(at);
                if (already) {
                  assetIds.set(m.key, already);
                  continue;
                }
                const failed = refused.get(at);
                if (failed) {
                  failed.keys.add(m.key);
                  continue;
                }
                const ext = extname(m.path).toLowerCase();
                const shown = basename(m.path);
                try {
                  const mime = pictureMime(ext);
                  if (!mime) throw new Error(`${shown} was not imported: it is not a picture the library takes.`);
                  // Read from the very file the review found where the import's pictures are, or in its own downloads.
                  const got = await readerOf(m)
                    .then((r) => r.read(m.path!, m.stamp, MAX_PICTURE_BYTES))
                    .catch((e: Error) => {
                      throw new Error(`${shown} was not imported: ${e.message}`);
                    });
                  // The project began closing while it was read: nothing more of it is taken in.
                  if (!open()) return closed;
                  const name = shown.slice(0, -ext.length).replace(/[-_]+/g, ' ').trim() || 'Image';
                  const { record, existing } = await importPackageImage(s.dir, { name, mime, ext, bytes: got.bytes }, known, this.writeFence(s), createdAt);
                  if (!existing) {
                    // As the source spells it: a post can name loaf.jpg and find Loaf.JPG where names ignore case.
                    record.originalName = originalNameOf(got.name);
                    // Named from the same spelling, so a new file given later knows the name as this one's own (#2261).
                    record.name = defaultAssetName(record);
                    added.push(record);
                    known.push(record);
                  }
                  assetIds.set(m.key, record.id);
                  byFile.set(at, record.id);
                } catch (e) {
                  // Its reason alone: the result names the file and its posts beside it.
                  const file = basename(m.path);
                  const message = (e as Error).message;
                  // The library's messages begin "{its name} was not imported because …" (or ": …"), the name as it spelled it.
                  const said = /^.*? was not imported(?::| because)\s*/.exec(message);
                  const reason = said ? message.slice(said[0].length) : message;
                  // Where it goes is filled in once every reference naming the file is known.
                  const note = { file, posts: [] as string[], reason };
                  refused.set(at, { note, keys: new Set([m.key]) });
                  notes.push(note);
                }
              }
            } finally {
              if (opened) await opened.then((r) => r.close()).catch(() => undefined);
            }
            // One pass over the plan for each file, however many references name it.
            for (const { note, keys } of refused.values()) note.posts = shownIn(keys);
            if (!open()) return closed;
            if (this.aiBusy()) return busy;
            const updated = plan.posts.filter((p) => p.existing).length;
            const n = plan.posts.length - updated;
            // As the review's button says it: "Import 3 posts and update 2", "Update a post", "Import 2 posts and 3 pages".
            const brings = [n ? (n === 1 ? 'a post' : `${n} posts`) : '', newPages ? (newPages === 1 ? 'a page' : `${newPages} pages`) : ''].filter(Boolean).join(' and ');
            const updates = [updated ? (updated === 1 ? 'a post' : `${updated} posts`) : '', updatedPages ? (updatedPages === 1 ? 'a page' : `${updatedPages} pages`) : ''].filter(Boolean).join(' and ');
            const label = !updates ? `Import ${brings}` : !brings ? `Update ${updates}` : newPages || updatedPages ? `Import ${brings}, and update ${updates}` : `Import ${brings} and update ${updated}`;
            const operations = planOperations(plan, assetIds, added, { addToNavigation });
            const r = await s.apply({ operations, expectedRevision: pending.revision }, { label, source: 'user' });
            if (!r.ok) {
              if (r.error?.code === 'STALE_REVISION') return stale;
              return { ok: false, message: `The posts were not imported: ${(r.error?.message ?? 'they could not be added.').replace(/^Operation \d+ \([\w.]+\): /, '')}` };
            }
            // Whether the blog's link joined the header menu, when one was asked for.
            const made = r.results?.[operations.findIndex((o) => o.type === 'collection.create')];
            const joined = made?.addedToNavigation;
            const footer = made?.addedToFooter;
            const first = plan.posts.find((p) => !p.existing) ?? plan.posts[0];
            return { ok: true, imported: n, updated, importedPages: newPages, updatedPages, entryId: r.entryId, revision: r.revision, firstEntryId: first?.entryId, ...(typeof joined === 'boolean' ? { addedToNavigation: joined } : {}), ...(typeof footer === 'boolean' ? { addedToFooter: footer } : {}), ...(notes.length ? { notes } : {}) };
          })()
        )
      )
    );
  }

  /**
   * Keep how a sync of source `sourceId` ended (#1859), in the project's local state and the next snapshot, while the
   * source is still the one it synced (`binding`: its settings as the sync began, never a replacement saved meanwhile).
   * A sync that landed is kept even when the project began closing since, while this app still holds the folder; a
   * failure only while the sync is still wanted (`current`), as the closing or a stop may be what ended it. A status
   * that cannot be written is still shown in this opening.
   */
  private async keepSyncStatus(s: ProjectSession, sourceId: string, binding: SourceDoc | undefined, r: SourceSyncResult, current: () => boolean): Promise<void> {
    if (!binding || !keptSyncResult(r) || (!r.ok && !current()) || s.readOnly || s.state.sources?.[sourceId] !== binding) return;
    const statuses = this.session === s ? this.sourceSyncStatus : this.closedSyncStatus(s);
    if (!statuses) return;
    const next = withSyncResult(statuses, new Set(Object.keys(s.state.sources ?? {})), sourceId, r, new Date().toISOString());
    if (this.session === s) this.sourceSyncStatus = next;
    await this.writeSyncStatus(s, next);
    if (this.session === s && !this.closing) this.sendSnapshot();
  }

  /** The statuses of a project that has closed since its sync began: those it had, kept until the next opening. */
  private closedSyncStatus(s: ProjectSession): Record<string, SourceSyncStatus> | null {
    return this.syncStatusOf?.session.deref() === s ? this.syncStatusOf.statuses : null;
  }

  /**
   * The project and statuses the editor last showed, so a sync that ends as its project closes still has them. The
   * project is held weakly: once closed, only its own syncs still running keep it (#1039).
   */
  private syncStatusOf: { session: WeakRef<ProjectSession>; statuses: Record<string, SourceSyncStatus> } | null = null;

  /** Statuses are written one at a time, in the order they were made, so the file always ends as the last one left it. */
  private syncStatusWrites: Promise<unknown> = Promise.resolve();

  /** Write `statuses` as project `s`'s, after any write before it, while this app still owns the project. */
  private writeSyncStatus(s: ProjectSession, statuses: Record<string, SourceSyncStatus>): Promise<void> {
    if (this.session === s) this.syncStatusOf = { session: new WeakRef(s), statuses };
    // An opening whose file could not be read writes none over it: it may hold other sources' statuses.
    if (this.syncStatusUnread.has(s)) return Promise.resolve();
    const write = this.syncStatusWrites.then(() => s.whileOwner(() => writeSourceSyncStatus(s.local(SOURCE_SYNC_FILE), statuses)).catch(() => false));
    this.syncStatusWrites = write;
    return write.then(() => undefined);
  }

  /** Openings whose sync status file was there but could not be read. */
  private syncStatusUnread = new WeakSet<ProjectSession>();

  /**
   * Source `sourceId`'s status once its settings are saved (`was`: as they were before, null for a new connection):
   * new or changed settings start with no syncs, whatever the source synced under that ID or those settings before; the
   * same settings saved again keep their last success, and drop a failure, as the save tested them first. Made in the
   * same turn as the save, so no sync of the new settings can end before it.
   */
  private syncStatusAfterSave(s: ProjectSession, sourceId: string, was: SourceDoc | null): Promise<void> {
    // Also for a project that began closing as the save landed, while this app still holds its folder.
    const statuses = this.session === s ? this.sourceSyncStatus : this.closedSyncStatus(s);
    if (!statuses || !Object.hasOwn(statuses, sourceId)) return Promise.resolve();
    const saved = s.state.sources?.[sourceId];
    const { [sourceId]: status, ...rest } = statuses;
    const same = !!was && !!saved && sourceFingerprint(was) === sourceFingerprint(saved);
    const next = same && status.lastSuccessAt ? { ...rest, [sourceId]: { lastSuccessAt: status.lastSuccessAt, ...(status.lastCounts ? { lastCounts: status.lastCounts } : {}) } } : rest;
    if (this.session === s) this.sourceSyncStatus = next;
    const written = this.writeSyncStatus(s, next);
    if (this.session === s && !this.closing) this.sendSnapshot();
    return written;
  }

  /**
   * Choose a spreadsheet (.csv) or JSON file of records to import into collection `collectionId` of the project open as
   * `opening` (the chooser, unless `path` is given) and read it as a table, writing nothing (#1917). The editor maps its
   * columns, reviews the import and commits it as one change.
   */
  async readRecordFile(opening: string, collectionId: string, path?: string): Promise<RecordFileResult> {
    const s = this.session;
    const closed = { ok: false as const, message: 'The project was closed before the file could be read.' };
    if (!s || opening !== this.workspaceKey || this.closing) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // A collection the file can't go into says so before a chooser opens.
    const target = recordImportTargetProblem(s.state, collectionId);
    if (target) return { ok: false, message: target };
    let file = path;
    if (!file) {
      const r = await dialog.showOpenDialog(this.getWindow()!, {
        title: `Import into ${s.state.collections[collectionId].settings.name} from a file`,
        buttonLabel: 'Read',
        properties: ['openFile'],
        filters: [{ name: 'Spreadsheet (CSV) or JSON', extensions: ['csv', 'tsv', 'json'] }]
      });
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      file = r.filePaths[0];
    }
    if (this.session !== s || opening !== this.workspaceKey || this.closing) return closed;
    const name = basename(file);
    const read = await readTextFile(file, MAX_RECORD_FILE_BYTES);
    if (!read.ok) {
      if (read.problem === 'unreadable') return { ok: false, message: `${name} can’t be read: ${read.why}.` };
      if (read.problem === 'large') return { ok: false, message: `${name} is larger than ${MAX_RECORD_FILE_BYTES / 1024 / 1024} MB, the most a collection imports at a time. Split it into smaller files.` };
      return { ok: false, message: `${name} isn’t saved as UTF-8 text. In the spreadsheet, save it as “CSV UTF-8”, then import again.` };
    }
    const text = read.text;
    if (this.session !== s || opening !== this.workspaceKey || this.closing) return closed;
    try {
      return { ok: true, table: readRecordTable(name, text) };
    } catch (e) {
      return { ok: false, message: e instanceof RecordFileError ? e.message : `${name} can’t be read: ${(e as Error).message}` };
    }
  }

  /**
   * Save collection `collectionId` of the project open as `opening` as a spreadsheet (.csv) outside the project (the
   * chooser, unless `dest` is given): a row for each entry, with its slug, title, excerpt and every field a file can
   * fill, which imports back as it is (#1917).
   */
  async exportCollectionCsv(opening: string, collectionId: string, dest?: string): Promise<CollectionCsvResult> {
    const s = this.session;
    const closed = { ok: false, message: 'The project was closed before the collection was exported.' };
    const gone = { ok: false, message: 'That collection is no longer in the project.' };
    if (!s || opening !== this.workspaceKey || this.closing) return closed;
    if (!Object.hasOwn(s.state.collections, collectionId)) return gone;
    let file = dest;
    if (!file) {
      const name = s.state.collections[collectionId].settings.name;
      const r = await dialog.showSaveDialog(this.getWindow()!, {
        title: `Export ${name} as a spreadsheet`,
        defaultPath: join(app.getPath('documents'), `${exportBaseName(name, collectionId)}.csv`),
        filters: [{ name: 'Spreadsheet (CSV)', extensions: ['csv'] }],
        buttonLabel: 'Export',
        properties: ['showOverwriteConfirmation', 'createDirectory']
      });
      if (r.canceled || !r.filePath) return { ok: false };
      file = r.filePath;
    }
    if (this.session !== s || opening !== this.workspaceKey || this.closing) return closed;
    // A file written into the project would be one of its own, outside its history.
    if (isInside(s.dir, file)) return { ok: false, message: 'Choose a location outside the project folder.' };
    // The collection as it is once the chooser closed.
    const sheet = collectionSheet(s.state, collectionId);
    if (!sheet.length) return gone;
    try {
      await atomicWrite(file, csvText(sheet));
    } catch (e) {
      return { ok: false, message: `The collection was not exported: ${(e as Error).message}` };
    }
    return { ok: true, path: file, entries: sheet.length - 1 };
  }

  /** The source syncs in progress: each is ended when its project closes. */
  private sourceSyncs = new Set<AbortController>();

  /**
   * Sync external source `sourceId` of the open project into its collection (#676): its records are read in the sync
   * worker, signed in with the secrets the source names, and land as one change against the revision the sync began
   * from, or nothing does.
   */
  async syncSource(sourceId: string, opening: string, run?: LandingRun): Promise<SourceSyncResult> {
    const s = this.session;
    const closed = { ok: false as const, message: 'The project was closed before the source was synced.' };
    if (!s || opening !== this.workspaceKey || this.closing) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // The editor's Sync now waits for the assistant; an AI run's sync (#1964) is that run's, while it still holds the project.
    if (run ? run.signal.aborted || this.aiRunId() !== run.id : this.aiBusy()) return { ok: false, message: run ? 'Canceled' : 'The AI is making changes. Stop it before syncing a source.' };
    const abort = new AbortController();
    this.sourceSyncs.add(abort);
    const stop = () => abort.abort();
    if (run) run.signal.addEventListener('abort', stop, { once: true });
    const current = () => !abort.signal.aborted && this.session === s && opening === this.workspaceKey && !this.closing && (!run || this.aiRunId() === run.id);
    const timing = perf.span('source.sync');
    let result: SourceSyncResult = closed;
    try {
      return (result = await this.serialImport(async () => {
        if (!current()) return closed;
        // The source as this sync reads it: its status is kept only while that is still the source.
        const binding = Object.hasOwn(s.state.sources ?? {}, sourceId) ? s.state.sources![sourceId] : undefined;
        const at = s.revision;
        const r = await syncSource(
          {
            session: s,
            runner: sourceSyncRunner,
            ...sourceStores(s),
            current,
            signal: abort.signal,
            importImage: (img, known, createdAt) => importPackageImage(s.dir, img, known, this.writeFence(s), createdAt),
            spoolRoot: sourceSpoolRoot(),
            ...(run ? { runId: run.id } : {})
          },
          sourceId
        );
        // A run's sync is kept with the run, in order with its other changes to its sources (settleRunStatuses); the
        // editor's is kept now, before the next import's turn, so two syncs one after another are kept in the order they ended.
        if (run) {
          // The source as it is when the run ends, if its settings are still those this sync read (a save of the same
          // settings since makes a new copy of them).
          const read = binding ? sourceFingerprint(binding) : null;
          const still = () => {
            const now = s.state.sources?.[sourceId];
            return now && read !== null && sourceFingerprint(now) === read ? now : binding;
          };
          this.stagedRunStatus.push({ runId: run.id, session: s, landed: r.ok && r.revision !== at, failed: !r.ok, keep: () => this.keepSyncStatus(s, sourceId, still(), r, () => this.session === s && !this.closing) });
        }
        else await this.keepSyncStatus(s, sourceId, binding, r, current);
        return r;
      }));
    } finally {
      run?.signal.removeEventListener('abort', stop);
      this.sourceSyncs.delete(abort);
      timing({ ok: result.ok, images: result.ok ? result.images : 0 });
    }
  }

  /**
   * Why the project's external sources' settings cannot go into a copy of it, or null: the folder holds them otherwise
   * than the project does, or they hold one of the user's saved secrets. Secrets that cannot be read stop a copy of a
   * project that has sources, since nothing then says they are not there.
   */
  private async sourcesCopyProblem(s: ProjectSession): Promise<string | null> {
    const has = Object.keys(s.state.sources ?? {}).length > 0;
    let values: string[] = [];
    try {
      values = await sourceStores(s).secrets.values(s.state.manifest.projectId);
    } catch (e) {
      if (has) return `${(e as Error).message} The project's external sources cannot be checked for them.`;
    }
    return exportedSourcesProblem(s.dir, s.state, values);
  }

  /**
   * The open project with source settings `draft` saved in it, as `source.upsert` saves them, or why they cannot be:
   * the engine's own reasons, a converter that may not run (each problem by its line), or one of the user's saved
   * secrets written into them.
   */
  private sourceDraft(s: ProjectSession, draft: SourceSettingsDraft): Promise<{ state: ProjectState; source: SourceDoc } | { message: string }> {
    return sourceDraftState(s.state, draft, sourceStores(s).secrets);
  }

  /**
   * Test source settings `draft` against what the source has now (#678): every record read and put in shape in the
   * sync worker, and checked as a sync would write it, with nothing written. The first few come back, as the source
   * sent them and as entries.
   */
  async testSource(draft: SourceSettingsDraft, opening: string): Promise<SourceSampleResult> {
    const s = this.session;
    const closed = { ok: false as const, message: 'The project was closed before the source was tested.' };
    if (!s || opening !== this.workspaceKey || this.closing) return closed;
    // Ended with the project from the start, so no source is asked anything once it has closed.
    const abort = new AbortController();
    this.sourceSyncs.add(abort);
    try {
      const made = await this.sourceDraft(s, draft);
      if ('message' in made) return { ok: false, message: made.message };
      if (abort.signal.aborted || this.session !== s || opening !== this.workspaceKey || this.closing) return closed;
      const r = await sampleSource({ runner: sourceSyncRunner, secrets: sourceStores(s).secrets, signal: abort.signal }, made.state, made.source);
      if (this.session !== s || opening !== this.workspaceKey) return { ok: false, message: 'The project was closed before the source was tested.' };
      return r;
    } finally {
      this.sourceSyncs.delete(abort);
    }
  }

  /**
   * Save source settings `draft`, once a Test of them now passes: a source is never saved that its next sync would
   * refuse, so a bad converter or mapping never claims its collection. Saved against the project as it was tested.
   */
  async saveSource(draft: SourceSettingsDraft, opening: string, base: string | null = null): Promise<{ ok: true; revision: number } | { ok: false; message: string; raw?: unknown[]; reply?: SourceReply }> {
    const s = this.session;
    if (!s || opening !== this.workspaceKey || this.closing) return { ok: false, message: 'The project was closed before the source was saved.' };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (this.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before changing a source.' };
    // Saved over the source's settings as the dialog was opened on them, never over a later change (its converter.mjs
    // edited outside the app, say).
    const now = Object.hasOwn(s.state.sources ?? {}, draft.sourceId) ? s.state.sources![draft.sourceId] : null;
    if (sourceFingerprint(now) !== (base ?? sourceFingerprint(null))) return { ok: false, message: 'The source’s settings changed since they were opened here. Close this and open them again.' };
    const revision = s.revision;
    const tested = await this.testSource(draft, opening);
    if (!tested.ok) return tested;
    if (this.session !== s || opening !== this.workspaceKey || this.closing) return { ok: false, message: 'The project was closed before the source was saved.' };
    if (this.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before changing a source.' };
    const r = await s.apply({ operations: [{ ...draft, type: 'source.upsert' } as EditOperation], expectedRevision: revision }, { label: `Save “${draft.name.trim()}”`, source: 'user' });
    if (!r.ok) return { ok: false, message: r.error?.code === 'STALE_REVISION' ? 'The project changed while the source was being tested. Save it again.' : (r.error?.message ?? 'The source could not be saved.') };
    const kept = this.syncStatusAfterSave(s, draft.sourceId, now);
    // Tested and saved here: these settings may sign in with the user's secrets.
    const saved = s.state.sources?.[draft.sourceId];
    if (saved) await sourceStores(s).approvals.approve(s.state.manifest.projectId, saved).catch(() => undefined);
    await kept;
    return { ok: true, revision: r.revision };
  }

  // ---------------------------------------------------------------------------
  // The site's Shopify connection (#3218)
  // ---------------------------------------------------------------------------

  /** The store tests and catalogue reads under way: each is ended when its project closes. */
  private shopifyRuns = new Set<AbortController>();
  /** The test Site settings > Shopify asked for last: a newer one ends it, as does Cancel. */
  private shopifyTestRun: AbortController | null = null;
  /** The demo website the author allowed: for one opening of the project and one connection, never kept. */
  private shopifyDemoFor: { opening: string; connectionId: string } | null = null;
  /** The Shopify changes asked for, one at a time: a Disconnect's cleanup and its edit are never split by another. */
  private shopifyQueue: Promise<unknown> = Promise.resolve();

  /** Run `task` once every Shopify change asked for before it has ended. */
  private shopifySerial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.shopifyQueue.then(task, task);
    this.shopifyQueue = run.catch(() => undefined);
    return run;
  }

  /** The connection a demo website may be delivered for now, or null. */
  private shopifyDemoAllowed(): string | null {
    const d = this.shopifyDemoFor;
    return d && d.opening === this.workspaceKey ? d.connectionId : null;
  }

  /** Why the open project's website is not delivered now (a demo store's, not allowed), or null: see shopifyDeliveryStop. */
  private shopifyStop(s: ProjectSession): string | null {
    return shopifyDeliveryStop(s.state.site.shopify, this.shopifyDemoAllowed());
  }

  /** The open project, while it is still the opening asked about; for a change, one this app may write now. */
  private shopifySession(opening: unknown, opts: { write?: boolean } = {}): { s: ProjectSession } | { message: string } {
    const s = this.session;
    if (!s || this.closing || typeof opening !== 'string' || opening !== this.workspaceKey) return { message: 'No project is open.' };
    if (opts.write && s.readOnly) return { message: s.readOnly.reason };
    if (opts.write && this.aiBusy()) return { message: 'The AI is making changes. Stop it before changing the Shopify connection.' };
    return { s };
  }

  /** Whether `s` is still the open project, at the same opening. */
  private stillOpen(s: ProjectSession, opening: unknown): boolean {
    return this.session === s && !this.closing && opening === this.workspaceKey;
  }

  /** The connection a draft from the editor makes beside the site's own, or why it cannot make one: draftShopifyConnection. */
  private draftConnection(s: ProjectSession, draft: unknown): { connection: ShopifyConnection } | { message: string } {
    return draftShopifyConnection(s.state.site.shopify, draft);
  }

  /** Test `connection` (with `privateToken` too, when given), ended with the project, or by `signal`. */
  private async testShopify(s: ProjectSession, connection: ShopifyConnection, opts: { privateToken?: string; signal?: AbortSignal } = {}): Promise<ShopifyTestOutcome> {
    const abort = new AbortController();
    const off = () => abort.abort();
    opts.signal?.addEventListener('abort', off, { once: true });
    this.shopifyRuns.add(abort);
    try {
      const r = await testShopifyConnection(connection, { signal: abort.signal, ...(opts.privateToken !== undefined ? { privateToken: opts.privateToken } : {}) });
      return this.session === s ? r : { ok: false, message: 'The project was closed before the store was tested.' };
    } finally {
      this.shopifyRuns.delete(abort);
      opts.signal?.removeEventListener('abort', off);
    }
  }

  /**
   * The private token the site's endpoints sign in with on this computer, when .env gives one for `connection`'s store:
   * one kept beside another store's address (a switch undone, say) is never sent to this one. Never sent to the editor.
   */
  private async localShopifyToken(s: ProjectSession, connection: ShopifyConnection): Promise<string | undefined> {
    try {
      // Both from one reading of .env, so a write between two readings can't pair one store's address with another's token.
      const env = await readLocalEnvValues(s.dir, [SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV]);
      return env[SHOPIFY_DOMAIN_ENV] === connection.shopDomain ? env[SHOPIFY_PRIVATE_TOKEN_ENV] || undefined : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * A write fence for `s` that writes only while the site is still connected to `connection` as it was (the same ID
   * and store), no AI run is making changes, and, for the endpoints (`server`), the site still runs on a server.
   */
  private shopifyFence(s: ProjectSession, connection: ShopifyConnection, opts: { server?: boolean } = {}) {
    return this.writeFence(s, () => {
      const now = s.state.site.shopify;
      if (!now || now.connectionId !== connection.connectionId || now.shopDomain !== connection.shopDomain) throw new Error('The site’s Shopify store changed meanwhile, so nothing was written. Try again.');
      if (this.aiBusy()) throw new Error('The AI is making changes. Stop it, then try again.');
      if (opts.server && !runsOnNode(s.state.site)) throw new Error('The site is no longer a site with a server, so nothing was written.');
    });
  }

  /** The site's connection, while it is still the one with ID `expected` the editor showed. */
  private shownConnection(s: ProjectSession, expected: unknown): { connection: ShopifyConnection } | { message: string } {
    const c = s.state.site.shopify;
    if (!isShopifyConnection(c)) return { message: 'The site is not connected to a Shopify store.' };
    if (typeof expected !== 'string' || expected !== c.connectionId) return { message: 'The site’s Shopify store changed since this was shown. Look again, then try again.' };
    return { connection: c };
  }

  /** What Site settings > Shopify shows beside the connection: the endpoints on disk, and whether a demo is allowed. */
  async shopifyStatus(opening: unknown): Promise<{ ok: true; status: ShopifyStatus } | { ok: false; message: string }> {
    const at = this.shopifySession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    // Looked at in any mode, so Disconnect says what goes with the store; only Developer mode installs them.
    const onDisk = await shopifyEndpointsState(at.s.dir).catch(() => null);
    // A site with a server shows them; any other still says what is on disk, which Disconnect takes away with the store.
    const endpoints = onDisk && (runsOnNode(at.s.state.site) || onDisk.installed.length || onDisk.changed.length) ? onDisk : null;
    if (!this.stillOpen(at.s, opening)) return { ok: false, message: 'No project is open.' };
    const id = at.s.state.site.shopify?.connectionId;
    return { ok: true, status: { endpoints, demoAllowed: !!id && this.shopifyDemoAllowed() === id } };
  }

  /**
   * Test a store: a draft the author is setting up, or (`draft` absent) the connection the site has, with the private
   * token its endpoints have in .env for that store. A newer test, or Cancel, ends this one, from the moment it is asked.
   */
  async shopifyTest(request: unknown, opening: unknown): Promise<ShopifyTestOutcome> {
    const at = this.shopifySession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    this.shopifyTestRun?.abort();
    const run = new AbortController();
    this.shopifyTestRun = run;
    try {
      const r = (request && typeof request === 'object' ? request : {}) as { draft?: unknown };
      let connection: ShopifyConnection;
      let privateToken: string | undefined;
      if (r.draft !== undefined) {
        const made = this.draftConnection(at.s, r.draft);
        if ('message' in made) return { ok: false, message: made.message };
        connection = made.connection;
      } else {
        const saved = at.s.state.site.shopify;
        if (!isShopifyConnection(saved)) return { ok: false, message: 'The site is not connected to a Shopify store.' };
        connection = saved;
        if (saved.mode === 'live') privateToken = await this.localShopifyToken(at.s, saved);
      }
      if (run.signal.aborted) return { ok: false, message: 'Stopped.', canceled: true };
      const tested = await this.testShopify(at.s, connection, { signal: run.signal, ...(privateToken ? { privateToken } : {}) });
      return this.stillOpen(at.s, opening) ? tested : { ok: false, message: 'The project was closed before the store was tested.' };
    } finally {
      if (this.shopifyTestRun === run) this.shopifyTestRun = null;
    }
  }

  /** End the test Site settings > Shopify asked for last. */
  shopifyCancel() {
    this.shopifyTestRun?.abort();
  }

  /**
   * Connect the site to the store `draft` names, once a test of it passes now: a store that answered with its catalogue,
   * or with an empty one (its credentials work). Saved against the project as it was when the test began; a store with
   * another address or mode takes a new connection ID, so every product a component chose before waits to be chosen
   * again, and its endpoints' address follows it in .env (a private token for the other store is removed first).
   */
  shopifySave(request: unknown, opening: unknown): Promise<ShopifySaved> {
    return this.shopifySerial(() => this.shopifySaveNow(request, opening));
  }

  private async shopifySaveNow(request: unknown, opening: unknown): Promise<ShopifySaved> {
    const at = this.shopifySession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    const made = this.draftConnection(s, (request as { draft?: unknown } | null)?.draft);
    if ('message' in made) return { ok: false, message: made.message };
    const { connection } = made;
    const before = s.state.site.shopify;
    const revision = s.revision;
    const tested = await this.testShopify(s, connection);
    if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the store was saved.' };
    if (!tested.ok) return tested;
    if (tested.check.state !== 'connected-demo' && tested.check.state !== 'connected-live' && tested.check.state !== 'empty-catalog') return { ok: false, message: tested.check.message, check: tested.check };
    if (this.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before changing the Shopify connection.', check: tested.check };
    const switching = !!before && before.connectionId !== connection.connectionId;
    const label = !before ? 'Connect a Shopify store' : switching ? (before.mode === 'mock' && connection.mode === 'live' ? 'Switch the demo store to a live store' : 'Connect another Shopify store') : 'Update the Shopify connection';
    const r = await s.apply({ operations: [{ type: 'shopify.connect', connection } as unknown as EditOperation], expectedRevision: revision }, { label, source: 'user' });
    if (!r.ok) return { ok: false, message: r.error?.code === 'STALE_REVISION' ? 'The project changed while the store was being tested, so it was not saved. Save it again.' : (r.error?.message ?? 'The connection could not be saved.'), check: tested.check };
    // A demo allowed for the store before is not allowed for another.
    if (switching) this.shopifyDemoFor = null;
    let message: string | undefined;
    if (before && before.shopDomain !== connection.shopDomain) {
      const env = await setShopifyEndpointsStore(s.dir, { domain: connection.shopDomain }, this.shopifyFence(s, connection));
      if (!env.ok) message = `The site’s endpoints still name the other store: ${env.message} Install them again in Shopify to point them at this one.`;
      else if (env.tokenRemoved) message = 'The private token for the other store was removed from .env: give the endpoints this store’s in Server endpoints.';
      if (env.ok && this.session === s) this.restartForEnvironment(s);
    }
    return { ok: true, revision: r.revision, check: tested.check, connection, ...(message ? { message } : {}) };
  }

  /**
   * Disconnect the site from the store the editor showed (`connectionId`). The endpoints installed for it, unchanged, go
   * first, with the variables they read and their values in .env, while the site is still connected to it; only then
   * does the site stop selling from it, so no endpoint is ever left importing what the site no longer makes. One the
   * developer changed stops the disconnection until it is removed or put back.
   */
  shopifyDisconnect(request: unknown, opening: unknown): Promise<ShopifyChange> {
    return this.shopifySerial(() => this.shopifyDisconnectNow(request, opening));
  }

  private async shopifyDisconnectNow(request: unknown, opening: unknown): Promise<ShopifyChange> {
    const at = this.shopifySession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    const c = s.state.site.shopify;
    if (!c) return { ok: true, revision: s.revision };
    const req = (request && typeof request === 'object' ? request : {}) as { connectionId?: unknown; endpoints?: unknown };
    if (req.connectionId !== c.connectionId) return { ok: false, message: 'The site’s Shopify store changed since this was shown. Look again, then try again.' };
    // Confirmed without endpoints to remove: none installed since may go unasked.
    if (req.endpoints !== true && (await shopifyEndpointsState(s.dir).catch(() => null))?.installed.length) return { ok: false, message: 'The store’s endpoints were installed since this was shown. Look again, then disconnect.' };
    const removed = await removeShopifyEndpoints(
      s.dir,
      this.writeFence(s, () => {
        if (s.state.site.shopify?.connectionId !== c.connectionId) throw new Error('The site’s Shopify store changed meanwhile, so nothing was removed. Look again, then try again.');
        if (this.aiBusy()) throw new Error('The AI is making changes. Stop it before changing the Shopify connection.');
        // Nothing goes while the disconnection itself would be refused.
        const blocked = s.documentsBlocked;
        if (blocked) throw new Error(blocked);
      })
    );
    if (!removed.ok) return { ok: false, message: removed.message };
    if (removed.files.length && this.session === s) {
      await this.readEndpoints(s);
      this.restartForEnvironment(s);
    }
    if (!this.stillOpen(s, opening)) return { ok: false, message: 'No project is open.' };
    if (s.state.site.shopify?.connectionId !== c.connectionId) return { ok: false, message: 'The site’s Shopify store changed meanwhile. Look again, then try again.' };
    const r = await s.apply({ operations: [{ type: 'shopify.disconnect' } as EditOperation], expectedRevision: s.revision }, { label: 'Disconnect the Shopify store', source: 'user' });
    if (!r.ok) return { ok: false, message: `${removed.files.length ? 'The store’s endpoints were removed, but the' : 'The'} store could not be disconnected: ${r.error?.message ?? 'try again.'}` };
    this.shopifyDemoFor = null;
    return { ok: true, revision: r.revision };
  }

  /**
   * Install the site's Shopify endpoints (a site with a server, in Developer mode), with the store's address and, when
   * given, its private token in .env, once a test of the store with that token passes. Installing again finishes an
   * install that stopped partway, and points endpoints that name another store at this one.
   */
  shopifyInstallEndpoints(request: unknown, opening: unknown): Promise<ShopifyEndpointsChange> {
    return this.shopifySerial(() => this.shopifyInstallEndpointsNow(request, opening));
  }

  private async shopifyInstallEndpointsNow(request: unknown, opening: unknown): Promise<ShopifyEndpointsChange> {
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    if (this.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before installing endpoints.' };
    const req = (request && typeof request === 'object' ? request : {}) as { connectionId?: unknown; privateToken?: unknown };
    const shown = this.shownConnection(s, req.connectionId);
    if ('message' in shown) return { ok: false, message: shown.message };
    const { connection } = shown;
    if (!runsOnNode(s.state.site)) return { ok: false, message: 'The endpoints run on a server: set Site type to Site with server in Site settings > Deployment first.' };
    const privateToken = typeof req.privateToken === 'string' && req.privateToken.trim() ? req.privateToken.trim() : undefined;
    if (privateToken && connection.mode !== 'live') return { ok: false, message: 'A demo store takes no private token.' };
    let check: ShopifyCheck | undefined;
    if (privateToken) {
      const tested = await this.testShopify(s, connection, { privateToken });
      if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the endpoints were installed.' };
      if (!tested.ok) return tested;
      check = tested.check;
      if (check.state !== 'connected-live' && check.state !== 'empty-catalog') return { ok: false, message: check.message, check };
    }
    const r = await installShopifyEndpoints(s.dir, { domain: connection.shopDomain, ...(privateToken ? { privateToken } : {}) }, this.shopifyFence(s, connection, { server: true }));
    if (!r.ok) return { ...r, ...(check ? { check } : {}) };
    if (this.session === s) {
      await this.readEndpoints(s);
      this.restartForEnvironment(s);
    }
    return { ok: true, files: r.files, ...(check ? { check } : {}) };
  }

  /** Replace the private token the endpoints sign in with, once a test with it passes; null removes it. */
  shopifySetPrivateToken(request: unknown, opening: unknown): Promise<ShopifyEndpointsChange> {
    return this.shopifySerial(() => this.shopifySetPrivateTokenNow(request, opening));
  }

  private async shopifySetPrivateTokenNow(request: unknown, opening: unknown): Promise<ShopifyEndpointsChange> {
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    if (this.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before changing the token.' };
    const req = (request && typeof request === 'object' ? request : {}) as { connectionId?: unknown; privateToken?: unknown };
    const shown = this.shownConnection(s, req.connectionId);
    if ('message' in shown) return { ok: false, message: shown.message };
    const { connection } = shown;
    if (connection.mode !== 'live') return { ok: false, message: 'Only a live store takes a private token.' };
    const privateToken = typeof req.privateToken === 'string' ? req.privateToken.trim() : null;
    if (req.privateToken !== null && !privateToken) return { ok: false, message: 'Paste the private token.' };
    let check: ShopifyCheck | undefined;
    if (privateToken) {
      const tested = await this.testShopify(s, connection, { privateToken });
      if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the token was saved.' };
      if (!tested.ok) return tested;
      check = tested.check;
      if (check.state !== 'connected-live' && check.state !== 'empty-catalog') return { ok: false, message: check.message, check };
    }
    const r = await setShopifyPrivateToken(s.dir, { domain: connection.shopDomain, token: privateToken }, this.shopifyFence(s, connection, { server: true }));
    if (!r.ok) return { ...r, ...(check ? { check } : {}) };
    if (r.changed && this.session === s) this.restartForEnvironment(s);
    return { ok: true, ...(check ? { check } : {}) };
  }

  /**
   * Allow, or stop allowing, a demo website of the site's demo store to be delivered (exported, published, pushed) in this
   * opening of the project. Every page of it says it is a demo. Never kept: the project opened again asks again.
   */
  shopifyAllowDemo(allow: unknown, opening: unknown): { ok: true; demoAllowed: boolean } | { ok: false; message: string } {
    const at = this.shopifySession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    const c = at.s.state.site.shopify;
    if (allow === true) {
      if (!isShopifyConnection(c) || c.mode !== 'mock') return { ok: false, message: 'Only a site connected to a demo store has a demo website.' };
      this.shopifyDemoFor = { opening: opening as string, connectionId: c.connectionId };
      return { ok: true, demoAllowed: true };
    }
    this.shopifyDemoFor = null;
    return { ok: true, demoAllowed: false };
  }

  /** The store listings under way, by the ID each was asked for with: each is in shopifyRuns too, so it ends with its project. */
  private shopifyListings = new Map<string, AbortController>();

  /**
   * A page of the open project's own Shopify store's products or collections, to choose one from by name (the
   * Inspector's picker, #3220, and Site settings > Shopify's, #3218), read with the connection the project holds. Its
   * answer is given only while the project, and its connection, are still the ones it was asked of. `id` names it to stop.
   */
  async shopifyCatalogue(request: unknown, opening: unknown, id?: unknown): Promise<ShopifyCatalogueResult> {
    const at = this.shopifySession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    const connection = s.state.site.shopify;
    if (!isShopifyConnection(connection)) return { ok: false, message: 'The site is not connected to a Shopify store. Connect one first.' };
    const job = new AbortController();
    const named = typeof id === 'string' && id ? id : newId('shopify');
    this.shopifyListings.get(named)?.abort();
    this.shopifyListings.set(named, job);
    this.shopifyRuns.add(job);
    try {
      const answer = await listShopifyCatalogue(connection, request, { signal: job.signal });
      if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the store answered.', stopped: true };
      if (!sameValue(s.state.site.shopify, connection)) return { ok: false, message: 'The site’s store connection changed before the store answered. Try again.' };
      return answer;
    } finally {
      this.shopifyRuns.delete(job);
      if (this.shopifyListings.get(named) === job) this.shopifyListings.delete(named);
    }
  }

  /**
   * How many of the open project's store's products and collections a static website's build would make pages of, for
   * the Export dialog's summary (#3605), counted with the connection the project holds. Its answer is given only while
   * the project, and its connection, are still the ones it was asked of; a store that takes longer than
   * CATALOGUE_COUNT_MS leaves the summary uncounted. `id` names it to stop with stopShopifyCatalogue.
   */
  async shopifyCatalogueCount(opening: unknown, id?: unknown): Promise<ShopifyCatalogueCount> {
    const at = this.shopifySession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    const connection = s.state.site.shopify;
    if (!isShopifyConnection(connection)) return { ok: false, message: 'The site is not connected to a Shopify store.' };
    const job = new AbortController();
    const named = typeof id === 'string' && id ? id : newId('shopify');
    this.shopifyListings.get(named)?.abort();
    this.shopifyListings.set(named, job);
    this.shopifyRuns.add(job);
    const timer = setTimeout(() => job.abort(), CATALOGUE_COUNT_MS);
    try {
      const answer = await countShopifyCatalogue(connection, { signal: job.signal });
      if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the store answered.', stopped: true };
      if (!sameValue(s.state.site.shopify, connection)) return { ok: false, message: 'The site’s store connection changed before the store answered.' };
      return answer;
    } finally {
      clearTimeout(timer);
      this.shopifyRuns.delete(job);
      if (this.shopifyListings.get(named) === job) this.shopifyListings.delete(named);
    }
  }

  /** Call off the store's listing asked for with `id`. */
  stopShopifyCatalogue(id: unknown) {
    if (typeof id === 'string') this.shopifyListings.get(id)?.abort();
  }

  /**
   * Choose again the product or collection a component names from another store (engine/shopify-bindings.ts): the one
   * with ID `id` in the connected store the choice was read from (`connectionId`), looked up exactly (never by its
   * handle or title), put in place of `from` at `place` while that is still there.
   */
  shopifyRemap(request: unknown, opening: unknown): Promise<ShopifyChange> {
    return this.shopifySerial(() => this.shopifyRemapNow(request, opening));
  }

  private async shopifyRemapNow(request: unknown, opening: unknown): Promise<ShopifyChange> {
    const at = this.shopifySession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const s = at.s;
    const r = (request && typeof request === 'object' ? request : {}) as { connectionId?: unknown; place?: unknown; from?: unknown; id?: unknown };
    const shown = this.shownConnection(s, r.connectionId);
    if ('message' in shown) return { ok: false, message: shown.message };
    const { connection } = shown;
    if (!isShopifyBinding(r.from)) return { ok: false, message: 'That is not a product or collection a component shows.' };
    const from = r.from;
    const type = from.kind === 'product' ? 'Product' : 'Collection';
    if (!isShopifyGid(r.id, type)) return { ok: false, message: `Choose a ${from.kind} of the store.` };
    const revision = s.revision;
    const abort = new AbortController();
    this.shopifyRuns.add(abort);
    let found: { id: string; handle: string } | null;
    try {
      const client = createStorefrontClient(connection);
      found = from.kind === 'product' ? await client.getProduct({ id: r.id, signal: abort.signal }) : await client.getCollection({ id: r.id, first: 1, signal: abort.signal });
    } catch (e) {
      const kind = e instanceof StorefrontError ? e.kind : 'unknown';
      return { ok: false, message: failureCheck(kind, connection.mode)?.message ?? 'The store could not be read.' };
    } finally {
      this.shopifyRuns.delete(abort);
    }
    if (!this.stillOpen(s, opening)) return { ok: false, message: 'The project was closed before the choice was saved.' };
    if (!found) return { ok: false, message: `The store has no such ${from.kind} on its storefront now.` };
    if (this.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before changing what a component shows.' };
    const to = { kind: from.kind, connectionId: connection.connectionId, id: found.id, handle: found.handle };
    const applied = await s.apply({ operations: [{ type: 'shopify.remapBinding', place: r.place, from, to } as unknown as EditOperation], expectedRevision: revision }, { label: `Choose the ${from.kind} “${found.handle}”`, source: 'user' });
    if (!applied.ok) return { ok: false, message: applied.error?.code === 'STALE_REVISION' ? 'The project changed while the store was being read. Choose it again.' : (applied.error?.message ?? 'The choice could not be saved.') };
    return { ok: true, revision: applied.revision };
  }

  /** The assistant's side of the open project's external sources (#680), each run's ended with its signal and the project. */
  private agentSourceHost = createAgentSources({
    project: () => (this.session && !this.closing ? this.session : null),
    runner: sourceSyncRunner,
    stores: sourceStores,
    track: (abort) => {
      this.sourceSyncs.add(abort);
      return () => this.sourceSyncs.delete(abort);
    },
    // As Save does, with the run (settleRunStatuses): settings it changed say nothing of how earlier ones synced.
    landed: (project, sourceId, was, runId) => {
      const s = this.session;
      if (s !== project) return;
      // The same settings saved again change nothing a rollback could take back.
      const same = !!was && sourceFingerprint(was) === sourceFingerprint(s.state.sources?.[sourceId] ?? null);
      if (runId) this.stagedRunStatus.push({ runId, session: s, landed: !same, failed: false, keep: () => this.syncStatusAfterSave(s, sourceId, was) });
      else void this.syncStatusAfterSave(s, sourceId, was);
    },
    // Only in the opening the run's project is open as: a project switched meanwhile is synced by no one's run.
    sync: (project, sourceId, runId, signal) => (this.session === project && this.workspaceKey ? this.syncSource(sourceId, this.workspaceKey, { id: runId, signal }) : Promise.resolve({ ok: false, message: 'The project was closed before the source was synced.' }))
  });

  /** The source tools' host for one run (#680), ended with `signal`; a sync it makes lands as a change of run `runId` (#1964). */
  agentSources(signal: AbortSignal, runId?: string): SourceToolHost {
    return this.agentSourceHost(signal, runId);
  }

  /**
   * The assistant's endpoint tools (#1974) for run `runId` in `session`, the project it started in, ended with `signal`:
   * null when that is no longer the open project. Each call asks again that it still is, in the same opening, and that
   * Developer mode is still on (turning it off ends the code checks' epoch too).
   */
  agentEndpoints(session: unknown, runId: string, signal: AbortSignal): EndpointToolHost | null {
    const s = this.session;
    if (!s || s !== session || this.closing) return null;
    const opening = this.workspaceKey;
    const epoch = this.codeEpoch;
    const current = () => this.session === s && !this.closing && this.workspaceKey === opening && this.codeEpoch === epoch;
    return createAgentEndpoints({
      session: s,
      runId,
      signal,
      blocked: async (write) => {
        if (signal.aborted) return 'Canceled';
        if (!current()) return 'The project was closed.';
        if (!(await loadSettings()).settings.developerMode) return 'API endpoints are custom code, which needs Developer mode, and it was turned off. Tell the author.';
        if (!current()) return 'The project was closed.';
        if (write && s.readOnly) return s.readOnly.reason;
        return null;
      },
      preview: () => {
        const p = current() ? loopbackPreview(this.dev?.url) : null;
        return p ? `http://127.0.0.1:${p.port}` : null;
      },
      stillAllowed: () => current() && !signal.aborted,
      restartPreview: () => this.restartForEnvironment(s)
    });
  }

  /**
   * The assistant's Shopify tools (#3222) for run `runId` in `session`, the project it started in, ended with `signal`:
   * null when that is no longer the open project. Each call asks again that it still is, in the same opening; the
   * endpoints' install also that Developer mode is still on, as it was when the run started. A store test or catalogue
   * read under way is ended with the project, as Site settings' own are.
   */
  agentShopify(session: unknown, runId: string, signal: AbortSignal): ShopifyToolHost | null {
    const s = this.session;
    if (!s || s !== session || this.closing) return null;
    const opening = this.workspaceKey;
    const epoch = this.codeEpoch;
    const current = () => this.session === s && !this.closing && this.workspaceKey === opening;
    return createAgentShopify({
      session: s,
      runId,
      signal,
      blocked: async (opts = {}) => {
        if (signal.aborted) return 'Canceled';
        if (!current()) return 'The project was closed.';
        if (opts.code) {
          if (this.codeEpoch !== epoch || !(await loadSettings()).settings.developerMode) return 'The Shopify endpoints are server code, which needs Developer mode, and it was turned off. Tell the author.';
          if (!current() || this.codeEpoch !== epoch) return 'The project was closed.';
        }
        if (opts.write && s.readOnly) return s.readOnly.reason;
        return null;
      },
      stillAllowed: () => current() && this.codeEpoch === epoch && !signal.aborted,
      track: (abort) => {
        this.shopifyRuns.add(abort);
        return () => this.shopifyRuns.delete(abort);
      },
      restartPreview: () => this.restartForEnvironment(s)
    });
  }

  /** The names of the secrets the open project's sources can sign in with, never their values. */
  async sourceSecretNames(opening: string): Promise<string[]> {
    const s = this.session;
    return s && opening === this.workspaceKey ? sourceStores(s).secrets.names(s.state.manifest.projectId) : [];
  }

  /**
   * Keep `value` as the open project's source secret `name`, in the user's own source-secrets.json, or forget it (null):
   * for the project in its own folder only, so a copy of it elsewhere keeps the secrets it has (#1543).
   */
  async setSourceSecret(name: string, value: string | null, opening: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.session;
    if (!s || opening !== this.workspaceKey || this.closing) return { ok: false, message: 'No project is open.' };
    // A project open only to look at changes nothing it signs in with, as it saves and syncs no source.
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    try {
      const secrets = sourceStores(s).secrets;
      // A secret linked to an endpoint variable has its value there (#3045): a new one changes the variable, so the
      // source and the endpoints keep signing in with the same credential.
      const env = typeof value === 'string' ? (await secrets.entries(s.state.manifest.projectId)).find((e) => e.name === name)?.env : undefined;
      if (env !== undefined && typeof value === 'string') {
        const v = value.trim();
        if (v.length < MIN_SECRET_LENGTH) return { ok: false, message: `A secret is at least ${MIN_SECRET_LENGTH} characters.` };
        const over = await this.envOverrideProblem(s, env, name, false);
        if (over) return { ok: false, message: over };
        const r = await this.changeEndpointVariable({ name: env, value: v }, opening);
        return r.ok ? { ok: true } : { ok: false, message: r.message };
      }
      await secrets.set(s.state.manifest.projectId, name, value);
      return { ok: true };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  /**
   * The open project's source secrets linked to an endpoint variable (#3045), each with why it cannot sign in now, if
   * it cannot; and the variables a secret can be linked to: those .env gives a value, while Developer mode is on and the
   * project can be changed (null otherwise). Never a value.
   */
  async sourceSecretLinks(opening: string): Promise<{ links: Array<{ name: string; env: string; problem: string | null }>; variables: string[] | null }> {
    const s = this.session;
    if (!s || opening !== this.workspaceKey || this.closing) return { links: [], variables: null };
    const entries = await sourceStores(s)
      .secrets.entries(s.state.manifest.projectId)
      .catch(() => []);
    const links = entries.flatMap((e) => (e.env === undefined ? [] : [{ name: e.name, env: e.env, problem: e.problem }]));
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { links, variables: null };
    const environment = await readEndpointEnvironment(at.s.dir).catch(() => null);
    return { links, variables: environment ? environment.variables.filter((v) => v.local).map((v) => v.name) : [] };
  }

  /**
   * Link the open project's source secret `name` to endpoint variable `env` (#3045): it then signs in with the value
   * the project's .env gives the variable, kept once, there, so changing it for the endpoints changes it for the source
   * too. Any value of its own is forgotten. With `env` null, the secret keeps a copy of the variable's value as its own
   * instead, from then on apart from the variable; or none, when the variable has no value it can sign in with. Linking
   * needs Developer mode, as the variable's value is changed in the Endpoints panel; keeping a copy does not.
   */
  async linkSourceSecret(name: string, env: string | null, opening: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.session;
    if (!s || opening !== this.workspaceKey || this.closing) return { ok: false, message: 'No project is open.' };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (!isSecretName(name)) return { ok: false, message: 'That secret cannot be linked.' };
    const projectId = s.state.manifest.projectId;
    const secrets = sourceStores(s).secrets;
    try {
      if (env === null) {
        const kept = (await secrets.entries(projectId)).find((e) => e.name === name);
        if (kept?.env === undefined) return { ok: true };
        // A .env that cannot be read now leaves the link as it is: once it can be, the secret signs in with it again.
        const linked = await linkedValue(s.dir, name, kept.env);
        if (linked.value === null && 'unreadable' in linked) return { ok: false, message: linked.problem };
        if (this.session !== s || this.closing) return { ok: false, message: 'No project is open.' };
        // With no value to copy, the link goes and the secret is not saved: a value of its own can then be given.
        await secrets.set(projectId, name, linked.value);
        return { ok: true };
      }
      const problem = typeof env === 'string' ? envLinkProblem(env) : 'Name the endpoint variable.';
      if (problem) return { ok: false, message: problem };
      const at = await this.endpointsSession(opening, { write: true });
      if ('message' in at) return { ok: false, message: at.message };
      // Only to a variable whose value it can sign in with now: one it could not would leave the source unable to sync.
      const linked = await linkedValue(s.dir, name, env);
      if (linked.problem !== null) return { ok: false, message: linked.problem };
      if (this.session !== s || this.closing) return { ok: false, message: 'No project is open.' };
      await secrets.set(projectId, name, { env });
      return { ok: true };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  // -------------------------------------------------------------------------
  // API endpoints (#1481): the project's own +server.js and +server.ts files, tested against its preview, and the
  // environment variables they read. The developer's code, so only with Developer mode, and only in the opening the
  // editor asked in.
  // -------------------------------------------------------------------------

  /**
   * The test request under way, called off by the next, by stopEndpointRequest, and when the project closes; and each
   * request sent with an id, by that id, from the moment it is sent (its project still being checked) until it is
   * answered, so stopping it by its id stops it before it starts as well as under way (#3056).
   */
  private endpointRequest: AbortController | null = null;
  private endpointRequestsNamed = new Map<string, AbortController>();

  /** The open project, when the Endpoints panel may use it in the opening `opening`; else why not. */
  private async endpointsSession(opening: unknown, opts: { write?: boolean } = {}): Promise<{ s: ProjectSession } | { message: string }> {
    const s = this.session;
    const current = () => this.session === s && !this.closing && typeof opening === 'string' && opening === this.workspaceKey;
    if (!s || !current()) return { message: 'No project is open.' };
    if (!(await loadSettings()).settings.developerMode) return { message: 'API endpoints are custom code, which needs Developer mode. Turn it on in Settings.' };
    if (!current()) return { message: 'No project is open.' };
    if (opts.write && s.readOnly) return { message: s.readOnly.reason };
    return { s };
  }

  /**
   * The routes of the project's own endpoints a static website's build would stop at (#2141), for the Export dialog to
   * warn of before it builds: asked with Developer mode off too, as it says no endpoint's code, and only in the opening
   * the dialog was shown in. Named whichever way the site is set to build, since the Publish dialog says why Static site
   * is unavailable for a site set to run as a server too (#2525). With them, `hook`: the project's own server hook, when
   * it has one (#2798), the other server code the Publish dialog picks a site with a server for. The generated hook every
   * site has is not one.
   */
  async staticExportEndpoints(opening: unknown): Promise<{ ok: true; routes: string[]; complete: boolean; hook?: string } | { ok: false; message: string }> {
    const s = this.session;
    if (!s || this.closing || typeof opening !== 'string' || opening !== this.workspaceKey) return { ok: false, message: 'No project is open.' };
    try {
      const found = await staticExportEndpoints(s.dir);
      if (this.session !== s || this.closing || opening !== this.workspaceKey) return { ok: false, message: 'No project is open.' };
      const hook = s.ownServerHook();
      return { ok: true, ...found, ...(hook ? { hook } : {}) };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  /**
   * The public variables the open project declares (#3041), and whether .env on this computer gives each a value, for
   * the Publish dialog's review of a static website, which has them built in from there: asked with Developer mode off
   * too, and only in the opening the dialog was shown in. Never a value, and never a private variable's name.
   */
  async publicEnv(opening: unknown): Promise<PublicEnvResult> {
    const s = this.session;
    if (!s || this.closing || typeof opening !== 'string' || opening !== this.workspaceKey) return { ok: false, message: 'No project is open.' };
    // Held (Coming soon or Maintenance, #2616), the website is its holding page alone, built with none of them.
    if (holdingMode(s.state.site) !== null) return { ok: true, variables: [] };
    try {
      const names = (await readDeclaredEnvNames(s.dir)).filter(isPublicEnvName);
      const { missing } = await readPublicEnvValues(s.dir, names);
      if (this.session !== s || this.closing || opening !== this.workspaceKey) return { ok: false, message: 'No project is open.' };
      return { ok: true, variables: names.map((name) => ({ name, local: !missing.includes(name) })) };
    } catch (e) {
      return { ok: false, message: `The site’s public variables could not be read. ${e instanceof Error ? e.message : ''}`.trim() };
    }
  }

  /** The project's own API endpoints, by route. */
  async listEndpoints(opening: unknown): Promise<{ ok: true; endpoints: EndpointFile[] } | { ok: false; message: string }> {
    const at = await this.endpointsSession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    try {
      return { ok: true, endpoints: await listEndpoints(at.s.dir) };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  /** One endpoint's text, with the hash its save names. */
  async readEndpoint(file: unknown, opening: unknown): Promise<{ ok: true; text: string; hash: string } | { ok: false; message: string }> {
    const at = await this.endpointsSession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    if (typeof file !== 'string') return { ok: false, message: 'Choose an endpoint.' };
    return readEndpoint(at.s.dir, file);
  }

  /** Save an endpoint's text, while it still holds what was read (`hash`). The preview picks it up as any edit. */
  async saveEndpoint(file: unknown, text: unknown, hash: unknown, opening: unknown): Promise<EndpointWrite> {
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    if (typeof file !== 'string' || typeof text !== 'string' || typeof hash !== 'string') return { ok: false, message: 'Nothing to save.' };
    return this.landEndpoint(at.s, [file], (fence) => saveEndpoint(at.s.dir, file, text, hash, fence));
  }

  /** Make a new endpoint under /api/, with a starter handler. */
  async createEndpoint(route: unknown, language: unknown, opening: unknown): Promise<EndpointWrite> {
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    if (typeof route !== 'string' || (language !== 'ts' && language !== 'js')) return { ok: false, message: 'Give the endpoint an address and a language.' };
    const probe = newEndpointParams(route).length ? endpointProbe(route, await listEndpoints(at.s.dir).catch(() => null)) : route;
    return this.landEndpoint(at.s, [endpointFileFor(route, language)], (fence) => createEndpoint(at.s.dir, route, language, fence), probe);
  }

  /**
   * Delete an endpoint the author has open, while it still holds what was read (`hash`), and the folders it leaves
   * empty. The preview stops answering it as it would after any deletion.
   */
  async deleteEndpoint(file: unknown, hash: unknown, opening: unknown): Promise<EndpointDelete> {
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    if (typeof file !== 'string' || typeof hash !== 'string') return { ok: false, message: 'Choose an endpoint.' };
    return this.landEndpoint(at.s, [file], (fence) => deleteEndpoint(at.s.dir, file, hash, fence));
  }

  /**
   * Run an endpoint write (`write`, given the fence to write through) so the preview runs what it wrote before this
   * resolves (#2234): its files land with the preview's hot updates held and are then handed to it, as a save's are,
   * so Vite takes them at once (a file made in a folder made just now is otherwise missed by the watcher, and a test
   * request answers 404). A preview of a private copy brings the copy up to date instead. A new endpoint's `route` is
   * waited for too, as SvelteKit adds a route to its list a moment after Vite has the file.
   */
  private async landEndpoint<T extends EndpointWrite | EndpointDelete>(s: ProjectSession, files: string[], write: (fence: (write: () => Promise<void>) => Promise<boolean>) => Promise<T>, route?: string): Promise<T> {
    const fence = this.writeFence(s);
    let release: ((files: string[]) => void) | null = null;
    let r: T | null = null;
    let broke = false;
    try {
      r = await write((change) =>
        fence(async () => {
          release = this.stage ? null : ((await s.previewHold?.().catch(() => null)) ?? null);
          try {
            await change();
          } catch (e) {
            // Stopped part way: what it left on disk is handed over too (a file that was there already is not its).
            broke = (e as NodeJS.ErrnoException).code !== 'EEXIST';
            throw e;
          }
        })
      );
    } finally {
      // Only what was written is handed over: a refused save or a route already taken changed nothing.
      (release as ((files: string[]) => void) | null)?.(r?.ok || broke ? files : []);
    }
    if (!r.ok || this.session !== s) return r;
    await this.readEndpoints(s);
    if (this.session !== s || this.closing) return r;
    if (this.stage) {
      this.syncStage(s);
      await this.stageSync.catch(() => undefined);
    } else this.notifyPreview(s.revision);
    const dev = this.dev;
    if (!(await this.previewPublished(s.revision, 10_000)) || !route || !('endpoint' in r) || this.session !== s || this.dev !== dev || dev?.status.state !== 'ready') return r;
    const at = dev.url;
    const preview = loopbackPreview(at);
    if (preview) await waitForEndpointRoute(`http://127.0.0.1:${preview.port}`, route, r.endpoint.methods, { live: () => this.session === s && this.dev === dev && dev.url === at && !this.closing });
    return r;
  }

  /**
   * Send one test request to the project's preview server, calling off any still under way. Its answer is given only
   * while the project is still the one it was sent in.
   */
  async sendEndpointRequest(req: unknown, opening: unknown, id?: unknown): Promise<EndpointResponse> {
    const named = typeof id === 'string' && id ? id : null;
    const job = new AbortController();
    if (named) this.endpointRequestsNamed.set(named, job);
    try {
      const at = await this.endpointsSession(opening);
      if ('message' in at) return { ok: false, message: at.message };
      if (job.signal.aborted) return { ok: false, message: 'The request was stopped.' };
      const preview = loopbackPreview(this.dev?.url);
      if (!preview) return { ok: false, message: 'The preview is not running yet. Wait for it to start, then send the request again.' };
      this.endpointRequest?.abort();
      this.endpointRequest = job;
      try {
        const answer = await sendEndpointRequest(`http://127.0.0.1:${preview.port}`, req as EndpointRequest, { signal: job.signal });
        return this.session === at.s && opening === this.workspaceKey ? answer : { ok: false, message: 'The project was closed before the answer came.' };
      } finally {
        if (this.endpointRequest === job) this.endpointRequest = null;
      }
    } finally {
      if (named && this.endpointRequestsNamed.get(named) === job) this.endpointRequestsNamed.delete(named);
    }
  }

  /**
   * Call off the test request under way: the one sent with `id` only, when given, so a tester never stops another's
   * request; one not under way yet is stopped before it starts.
   */
  stopEndpointRequest(id?: unknown) {
    const named = typeof id === 'string' && id ? id : null;
    if (named) this.endpointRequestsNamed.get(named)?.abort();
    else this.endpointRequest?.abort();
  }

  /** The endpoints' environment variables: names, and whether each has a local value. Never a value. */
  async endpointEnvironment(opening: unknown): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }> {
    const at = await this.endpointsSession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    try {
      return { ok: true, environment: await this.withSourceSecrets(at.s, await readEndpointEnvironment(at.s.dir)) };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  /**
   * Why source secret `secret`'s value cannot go into endpoint variable `env` in `s`'s folder, or null: a local
   * environment file the preview reads in place of .env sets it too, so the source and the endpoints would sign in with
   * two different values; or a public variable is made from it, which would send the source's credential to browsers.
   */
  private async envOverrideProblem(s: ProjectSession, env: string, secret: string, copied: boolean): Promise<string | null> {
    try {
      // The project's own declarations decide which variables are public, which nothing here can tell: a saved value is
      // not copied there. A new one typed for a shared secret goes there as one typed in the Endpoints panel would.
      if (copied && (await readEndpointEnvironment(s.dir)).declarations === 'own')
        return `This project declares its variables itself (in its own src/env.js or src/env.ts), which decides whether ${env}’s value is sent to browsers, so "${secret}" is not given to ${env} from here. Give ${env} its value in the Endpoints panel.`;
      const over = await localEnvOverride(s.dir, env);
      if (over) return `${over} sets ${env} too, and the preview reads that value in place of the one in .env, so "${secret}" cannot share it. Remove ${env} from ${over} first.`;
      const alias = await publicEnvAlias(s.dir, env);
      return alias ? `${alias} is made from ${env}, and a public variable’s value is sent to browsers, so "${secret}" is not given to ${env}.` : null;
    } catch (e) {
      return `The files that could set ${env} could not be read, so "${secret}" cannot share it: ${(e as Error).message}`;
    }
  }

  /**
   * `environment` with the project's source secrets beside it (#3045): those with values of their own, which a variable
   * can be given, and those linked to a variable. Without them when they cannot be read: the variables are still shown.
   */
  private async withSourceSecrets(s: ProjectSession, environment: EndpointEnvironment): Promise<EndpointEnvironment> {
    const entries = await sourceStores(s)
      .secrets.entries(s.state.manifest.projectId)
      .catch(() => null);
    if (!entries) return environment;
    return { ...environment, sourceSecrets: { own: entries.filter((e) => e.env === undefined).map((e) => e.name), linked: entries.flatMap((e) => (e.env === undefined ? [] : [{ name: e.name, env: e.env }])) } };
  }

  /**
   * Declare a variable, or take its declaration away, and set or remove its local value in .env. The preview starts
   * again after a change, since the server reads its environment only as it starts. With `fromSourceSecret`, the value
   * is that source secret's own (#3045), never sent through the editor, and the secret is then linked to the variable,
   * so the credential is kept once, in .env, and changing it here changes what the source signs in with too.
   */
  async changeEndpointVariable(change: unknown, opening: unknown): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }> {
    const at = await this.endpointsSession(opening, { write: true });
    if ('message' in at) return { ok: false, message: at.message };
    const { fromSourceSecret: from, ...rest } = (change && typeof change === 'object' ? change : {}) as EndpointVariableChange;
    if (from === undefined) {
      const r = await changeEndpointVariable(at.s.dir, change as EnvChange, this.writeFence(at.s));
      if (!r.ok) return r;
      if (r.changed) this.restartForEnvironment(at.s);
      return { ok: true, environment: await this.withSourceSecrets(at.s, r.environment) };
    }
    if (!isSecretName(from) || rest.value !== undefined) return { ok: false, message: 'That source secret cannot be used here.' };
    // Never into a public variable, whose value goes to every visitor (#3041): refused before the value is copied.
    const linkProblem = typeof rest.name === 'string' ? envLinkProblem(rest.name) : null;
    if (linkProblem) return { ok: false, message: linkProblem };
    const projectId = at.s.state.manifest.projectId;
    const secrets = sourceStores(at.s).secrets;
    let value: string;
    try {
      const kept = (await secrets.entries(projectId)).find((e) => e.name === from);
      if (!kept) return { ok: false, message: `The source secret "${from}" is not saved for this project’s folder.` };
      if (kept.env !== undefined) return { ok: false, message: `The source secret "${from}" already takes its value from ${kept.env}.` };
      value = (await secrets.resolve(projectId, [from]))[from];
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
    // Refused before anything is written: shared with a variable the preview reads from elsewhere, the secret could
    // not sign in with it, and its own value would be gone.
    const over = typeof rest.name === 'string' && !envNameProblem(rest.name) ? await this.envOverrideProblem(at.s, rest.name, from, true) : null;
    if (over) return { ok: false, message: over };
    // Added as a new variable, it never replaces the value of one already there, which the panel may not have shown yet:
    // checked as .env is written, so two added at once cannot both.
    const r = await changeEndpointVariable(at.s.dir, { ...rest, value }, this.writeFence(at.s), rest.declare === true ? { ifUnset: `${rest.name} already has a value here: give it ${from}’s value with its Change value instead.` } : {});
    if (!r.ok) return r;
    if (r.changed) this.restartForEnvironment(at.s);
    const partly = (why: string) => ({ ok: false as const, message: `${rest.name} has the value of "${from}" now, but "${from}" was not linked to it, so it keeps its own copy: ${why}` });
    try {
      // Linked only while it still holds the value copied and the project is still open, both checked as the link is
      // written: a value saved meanwhile is kept, and a project closed meanwhile is left as it was.
      await secrets.set(projectId, from, { env: rest.name }, { expected: value, still: () => this.session === at.s && !this.closing });
    } catch (e) {
      return partly((e as Error).message);
    }
    return { ok: true, environment: await this.withSourceSecrets(at.s, r.environment) };
  }

  /**
   * Start the preview again so its server reads the environment as it is now: after .env was changed outside the app,
   * which the dev server does not watch. Says what the panel shows of it.
   */
  async reloadEndpointEnvironment(opening: unknown): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }> {
    const at = await this.endpointsSession(opening);
    if ('message' in at) return { ok: false, message: at.message };
    this.restartForEnvironment(at.s);
    return this.endpointEnvironment(opening);
  }

  /** A preview restart asked for by an environment change, and not yet begun: later changes share it. */
  private environmentRestart: ProjectSession | null = null;

  /**
   * Start `s`'s preview again once the preview work under way is done, for the environment its server reads as it
   * starts. Changes made before that restart begins are read by it, so they ask for no other; one made after asks again.
   */
  private restartForEnvironment(s: ProjectSession) {
    if (this.session !== s || this.environmentRestart === s) return;
    this.environmentRestart = s;
    void this.runtimeQueue.then(() => {
      if (this.environmentRestart === s) this.environmentRestart = null;
      if (this.session === s && !this.closing) return this.startRuntime();
    });
  }

  /**
   * An imported font file's bytes, for the editor to draw its samples in the file itself, and the alphabets it covers.
   * Null when the project has moved on (`opening`), the record is not a sound font, or the file can't be read.
   */
  async fontFile(assetId: string, opening: string): Promise<FontFileData | null> {
    const s = this.session;
    if (!s || opening !== this.workspaceKey) return null;
    const a = s.state.assets.assets[assetId];
    if (!a || a.id !== assetId || !isValidFontAsset(a)) return null;
    try {
      // Only a file really inside the project, wherever a link in its path leads, and no larger than it was checked.
      const [root, path] = await Promise.all([fs.realpath(s.dir), fs.realpath(join(s.dir, a.file))]);
      const rel = relative(root, path);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
      // Opened without waiting, so a pipe at the path can never hold the read up; it is no file and is refused.
      const fh = await fs.open(path, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
      try {
        const st = await fh.stat();
        if (!st.isFile() || st.size > MAX_FONT_FILE) return null;
        const bytes = await fh.readFile();
        return { bytes, coverage: await fontCoverage(bytes) };
      } finally {
        await fh.close();
      }
    } catch {
      return null;
    }
  }

  /** What a web-sized copy of a large library image would be (see libraryWebCopyPlan). */
  webCopyPlan(assetId: string): Promise<WebCopyPlan> {
    return timed('controller.webCopyPlan', () => this.webCopyPlanNow(assetId), (r) => ({ plan: !r ? 'none' : 'format' in r ? 'offer' : 'lighter' }))();
  }

  private async webCopyPlanNow(assetId: string): Promise<WebCopyPlan> {
    const s = this.session;
    const a = s?.state.assets.assets[assetId];
    if (!s || !a) return null;
    // A plan for these very bytes, while the file is as it was read: nothing is read again.
    const known = await this.libraryImages.remembered(s.dir, a);
    if (known && known.hash !== a.hash) return null;
    const plan = known && measuredWebCopyPlan(a, known.hash);
    if (plan) return plan;
    // Otherwise read (with the metadata question about the same picture, asked with this one) and measured: a large
    // photo in the media worker, which never sends it here.
    if (this.libraryImages.viaWorker(a)) {
      const looked = await (await this.libraryImages.look(s.dir, a)).done;
      if (looked) return looked.facts.hash === a.hash ? looked.plan : null;
      // A worker that failed: read here, where a copy already weighed for the same bytes still answers.
    }
    const r = await this.libraryImages.read(s.dir, a);
    return r && r.facts.hash === a.hash ? libraryWebCopyPlan(a, r.bytes, r.facts) : null;
  }

  /**
   * Add a web-sized copy of a large library image to Assets, and with `replace` show it wherever the image is
   * used, in one change that can be undone. The original stays in Assets, so nothing is lost.
   */
  async makeWebCopy(assetId: string, opts: { replace: boolean; opening: string }): Promise<{ ok: boolean; assetId?: string; entryId?: string; revision?: number; message?: string }> {
    const s = this.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (opts.opening !== this.workspaceKey) return { ok: false, message: 'The project was closed before the copy could be made.' };
    const record = s.state.assets.assets[assetId];
    if (record?.kind !== 'image') return { ok: false, message: 'That image is no longer in the library.' };
    const name = record.name.trim() || 'The image';
    const buf = await readLibraryImage(s.dir, record);
    if (!buf) return { ok: false, message: `The original file of ${name} is missing. Locate it first.` };
    return this.serialImport(() =>
      s.withImport(async () => {
        try {
          const at = { revision: -1 };
          const made = await storeLibraryWebCopy(s.dir, record, buf, Object.values(s.state.assets.assets), this.assetFence(s, record, at));
          if ('lighter' in made) return { ok: false, message: `A web-sized copy of ${name} would be less than a third lighter, so it was left as it is.` };
          const ops = [
            ...(made.existing ? [] : [{ type: 'asset.add' as const, asset: made.record }]),
            // The copy is the same picture: every use keeps its alt text, whatever the copy's own suggestion says.
            ...(opts.replace ? [{ type: 'asset.replace' as const, assetId, withAssetId: made.record.id, keepAlt: true }] : [])
          ];
          const label = opts.replace ? `Use a web-sized copy of ${name}` : `Make a web-sized copy of ${name}`;
          // The image, and a library copy reused for it, must still be the pictures they were: a relink meanwhile would
          // otherwise show some other picture in every place the image is used.
          const fresh = () => {
            const now = s.state.assets.assets[assetId];
            const copy = s.state.assets.assets[made.record.id];
            return now?.file === record.file && now.hash === record.hash && (!made.existing || (copy?.file === made.record.file && copy.hash === made.record.hash));
          };
          const changed = { ok: false, message: `${name} changed while its copy was being made, so nothing was changed. Try again.` };
          if (!fresh()) return changed;
          if (!ops.length) return { ok: true, assetId: made.record.id, message: `${made.record.name} is already in Assets.` };
          // Only on top of the project as it was when the copy was written (or now, when nothing was written); an
          // unrelated change meanwhile is no reason to fail, as long as both pictures are as they were.
          const apply = (expectedRevision: number) => s.apply({ operations: ops, expectedRevision }, { label, source: 'user' });
          let r = await apply(at.revision >= 0 ? at.revision : s.revision);
          if (r.error?.code === 'STALE_REVISION' && fresh()) r = await apply(s.revision);
          if (r.error?.code === 'STALE_REVISION') return changed;
          if (!r.ok) return { ok: false, message: r.error?.message ?? `The web-sized copy of ${name} could not be added.` };
          return { ok: true, assetId: made.record.id, entryId: r.entryId, revision: r.revision };
        } catch (e) {
          if (e instanceof AssetChanged) return { ok: false, message: `${name} changed while its copy was being made. Look at it again in Assets.` };
          return { ok: false, message: (e as Error).message };
        }
      })
    );
  }

  /**
   * Crop and turn a library image (#1932), or with `edit` null show it as it was: one step that can be undone, which
   * every use of the image follows, with its alt text. The picture is made from the image's source (its own file
   * before any edit), never from an earlier edit's result. `expected` is the image as the editor showed it when the crop
   * was chosen, its picture and its edit: one that has changed since (relinked, edited again, undone) is left as it is,
   * so a crop is never made of a picture it was not chosen on.
   */
  async editImage(assetId: string, opts: { edit: ImageEdit | null; expected: { hash: string; edit: ImageEdit | null; source: string }; opening: string }): Promise<{ ok: boolean; entryId?: string; revision?: number; message?: string }> {
    const s = this.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (opts.opening !== this.workspaceKey) return { ok: false, message: 'The project was closed before the picture could be changed.' };
    const before = s.state.assets.assets[assetId];
    if (before?.kind !== 'image') return { ok: false, message: 'That image is no longer in the library.' };
    const name = before.name.trim() || 'The image';
    // Its picture, its edit and the source the edit is made from: two sources can crop to the very same picture.
    const asShown = (a: AssetRecord | undefined): a is AssetRecord => a?.kind === 'image' && a.hash === opts.expected.hash && sameEdit(a.edit, opts.expected.edit) && editSourceOf(a).hash === opts.expected.source;
    const changed = { ok: false, message: `${name} changed while it was being cropped, so it was left as it is. Open Crop and rotate again.` };
    if (!asShown(before)) return changed;
    const settled = opts.edit && settleEdit(opts.edit, editSourceOf(before));
    // Already the picture asked for, its file there: no step, nothing made. One whose file has gone is made again.
    if (sameEdit(settled, before.edit) && (!settled || (await Promise.resolve().then(() => fs.lstat(safeJoin(s.dir, before.file))).then((st) => st.isFile(), () => false)))) return { ok: true };
    // The picture is written before the record names it, so the session holds off sweeping assets meanwhile, and waits
    // for imports in progress.
    return this.serialImport(() =>
      s.withImport(async () => {
        const record = s.state.assets.assets[assetId];
        if (!asShown(record)) return changed;
        try {
          const at = { revision: -1 };
          const fence = this.writeFence(s, () => {
            if (!asShown(s.state.assets.assets[assetId])) throw new AssetChanged();
            // What the record change that follows the write expects to build on: anything landing between is a conflict.
            at.revision = s.revision;
          });
          const stored = await storeImageEdit(s.dir, record, settled, fence);
          // Copies that could not be made of these bytes before (their file went missing) are made of the file written now.
          this.copiesFailed.delete(`${assetId}:${stored.hash}`);
          const label = settled ? `Crop and rotate ${name}` : `Show ${name} as it was`;
          const apply = (expectedRevision: number) => s.apply({ operations: [{ type: 'asset.edit', assetId, edit: settled, ...stored }], expectedRevision }, { label, source: 'user' });
          // Only on top of the project as it was when the picture was written (or now, when going back wrote nothing); an
          // unrelated change meanwhile is no reason to fail, as long as the image is as it was shown.
          let r = await apply(at.revision >= 0 ? at.revision : s.revision);
          if (r.error?.code === 'STALE_REVISION' && asShown(s.state.assets.assets[assetId])) r = await apply(s.revision);
          if (r.error?.code === 'STALE_REVISION') return changed;
          if (!r.ok) return { ok: false, message: r.error?.message ?? `${name} could not be changed.` };
          this.copyPending(s);
          return { ok: true, entryId: r.entryId, revision: r.revision };
        } catch (e) {
          if (e instanceof AssetChanged) return changed;
          return { ok: false, message: (e as Error).message };
        }
      })
    );
  }

  /**
   * Put back the original of a cropped or turned image (#1932) that has left the project folder, from the file the
   * author locates: only its very bytes are taken, and the project itself does not change. `path` skips the dialog.
   */
  async locateEditSource(assetId: string, expected: { file: string; hash: string }, path?: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const before = s.state.assets.assets[assetId];
    if (before?.kind !== 'image' || !before.edit) return { ok: false, message: 'That image has no original to locate.' };
    const name = before.name.trim() || 'the image';
    // The original the author is looking for: one the image no longer has is not put back.
    const same = () => {
      const source = s.state.assets.assets[assetId]?.edit?.source;
      return !!source && source.file === expected.file && source.hash === expected.hash;
    };
    const changed = { ok: false, message: `${before.name.trim() || 'The image'} changed while the file was being chosen. Look at it again in Assets.` };
    if (!same()) return changed;
    let file = path;
    if (!file) {
      const r = await dialog.showOpenDialog(this.getWindow()!, { title: `Locate the original of ${name}`, buttonLabel: 'Use this file', properties: ['openFile'], filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }] });
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      file = r.filePaths[0];
    }
    if (this.session !== s) return { ok: false, message: 'The project was closed before the original could be put back.' };
    // The file is written while no sweep can find it unnamed, after any import in progress.
    return this.serialImport(() =>
      s.withImport(async () => {
        if (!same()) return changed;
        try {
          const written = await restoreEditSource(s.dir, s.state.assets.assets[assetId], file, this.writeFence(s, () => {
            if (!same()) throw new AssetChanged();
          }));
          return { ok: true, message: written ? `The original of ${name} is back in the project folder.` : `The original of ${name} is already in the project folder.` };
        } catch (e) {
          if (e instanceof AssetChanged) return changed;
          return { ok: false, message: (e as Error).message };
        }
      })
    );
  }

  /**
   * Find the file of a library image whose original is missing. The same picture is put back where the library
   * expects it, with its smaller copies, and the project itself does not change. A different picture becomes the
   * image's file (one step that can be undone), so every use, with its alt text, shows it. A font takes only its very
   * file, put back the same way (#1425). `path` skips the dialog.
   */
  async locateAsset(assetId: string, path?: string): Promise<{ ok: boolean; message?: string; entryId?: string; revision?: number; altReview?: AltReview[]; hash?: string }> {
    const s = this.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const before = s.state.assets.assets[assetId];
    // A document's, a video's or a recording's file can be swapped for a new version whenever the author likes: its uses follow.
    const audio = before?.kind === 'audio';
    const document = before?.kind === 'document' || before?.kind === 'video' || audio;
    const font = before?.kind === 'font';
    const what = before?.kind === 'video' ? 'video' : audio ? 'recording' : document ? 'document' : font ? 'font' : 'image';
    const gone = { ok: false, message: `That ${what} is no longer in the library.` };
    if (before?.kind !== 'image' && !document && !font) return gone;
    let file = path;
    if (!file) {
      const r = await dialog.showOpenDialog(this.getWindow()!, {
        title: document ? `Choose a file for ${before.name || `the ${what}`}` : `Locate ${before.name || `the ${what}`}`,
        buttonLabel: 'Use this file',
        properties: ['openFile'],
        filters: [
          what === 'video' ? { name: 'Videos', extensions: VIDEO_EXTENSIONS } : audio ? { name: 'Audio', extensions: AUDIO_EXTENSIONS } : document ? { name: 'Documents', extensions: DOCUMENT_EXTENSIONS } : font ? { name: 'Fonts', extensions: FONT_EXTENSIONS } : { name: 'Images', extensions: IMAGE_EXTENSIONS }
        ]
      });
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      file = r.filePaths[0];
    }
    const closed = { ok: false, message: `The project was closed, or another app took it over, before the ${what} could be ${document ? 'given its file' : 'located'}.` };
    if (this.session !== s) return closed;
    // A new file is written before the record names it, so the session holds off sweeping assets meanwhile. It waits
    // for imports in progress too, so a batch's duplicate check never meets a record whose file changed under it.
    return this.serialImport(() => s.withImport(async () => {
      // The dialog gave the library time to change: a file chosen for what the image was then is not used for what it is now.
      const record = s.state.assets.assets[assetId];
      if (record?.kind !== before.kind) return gone;
      const name = record.name.trim() || `The ${what}`;
      if (record.file !== before.file || record.hash !== before.hash) return { ok: false, message: `${name} changed while the file was being chosen. Look at it again in Assets.` };
      try {
        const at = { revision: -1 };
        const found = await locateAssetFile(s.dir, record, file, this.assetFence(s, record, at), Object.values(s.state.assets.assets));
        if (found.same) {
          await this.checkAssetFiles(s);
          // An image waiting for copies its missing file kept from being made has them made now.
          if (this.copiesFailed.delete(`${record.id}:${record.hash}`)) this.copyPending(s);
          if (document || font) return { ok: true, message: found.written.length ? `${name} is back in the project folder.` : `${name} already has that file.` };
          if (found.failed.length) return { ok: false, message: `${name} is back, but ${missingParts({ original: false, variants: found.failed })} could not be made again. Make the copies again in Assets.` };
          return { ok: true, message: `${name} is back in the project folder.` };
        }
        // Only on top of the project as it was when the files were written: a relink that landed meanwhile wins.
        const relink = (expectedRevision: number) => s.apply({ operations: [{ type: 'asset.relink', assetId, ...found.stored }], expectedRevision }, { label: document ? `Replace the file of ${name}` : `Relink ${name}`, source: 'user' });
        let r = await relink(at.revision);
        // An unrelated change that landed meanwhile is no reason to fail, as long as the image itself is as it was.
        const still = s.state.assets.assets[assetId];
        if (r.error?.code === 'STALE_REVISION' && still?.file === record.file && still.hash === record.hash) r = await relink(s.revision);
        if (r.error?.code === 'STALE_REVISION') return { ok: false, message: `The project changed while ${basename(file)} was being stored, so ${name} was left as it is. Locate the file again.` };
        if (!r.ok) return { ok: false, message: r.error?.message ?? `${name} could not be given the new file.` };
        // What the record is called now: a name that came from the old file follows the new one (#2261).
        const named = s.state.assets.assets[assetId]?.name.trim() || name;
        if (what === 'video') return { ok: true, message: `${basename(file)} now plays wherever ${named} is used.` };
        if (audio) return { ok: true, message: `Every player of ${named} now plays ${basename(file)}.` };
        if (document) return { ok: true, message: `Every link to ${named} now downloads ${basename(file)}.` };
        // Every use now shows the new picture with the alt text it had: those are listed for the author to check.
        const altReview = (r.results?.[0]?.altReview ?? []) as AltReview[];
        // Kept with the workspace as soon as the picture is, so a project closed before the editor hears of it still
        // offers the check when it reopens (#1864); the editor's own save of it follows (renderer store keepAltReview).
        if (altReview.length && r.entryId && this.session === s) {
          const check: SavedAltReview = { entryId: r.entryId, assetId, withId: assetId, review: altReview, picture: found.stored.hash };
          this.locatedChecks.set(check.entryId, check);
          // Those the editor hasn't named yet, this one among them, are added back by saveLocalState.
          const was = Array.isArray(this.localState.altReviews) ? this.localState.altReviews.filter((x) => !this.locatedChecks.has(x?.entryId)) : [];
          if (this.workspaceKey) this.saveLocalState({ altReviews: was }, this.workspaceKey);
          // Closing has begun but not yet written the workspace: it writes this with it.
          else if (!s.readOnly) {
            this.localState = { ...this.localState, altReviews: [...was, ...this.locatedChecks.values()] };
            this.localDirty = true;
          }
        }
        return { ok: true, message: `${basename(file)} now shows wherever ${named} is used.`, entryId: r.entryId, revision: r.revision, altReview, hash: found.stored.hash };
      } catch (e) {
        if (e instanceof AssetChanged) return { ok: false, message: `${name} changed while the file was being chosen. Look at it again in Assets.` };
        return { ok: false, message: (e as Error).message };
      }
    }));
  }

  /**
   * A font's missing file is put back (restoreFontFile) only while the project is still this one, open and owned by
   * this app, and the font's record still names that file: one removed or relinked meanwhile is not written for.
   */
  private restoreFence(s: ProjectSession, record: AssetRecord) {
    return this.writeFence(s, () => {
      const now = s.state.assets.assets[record.id];
      if (now?.file !== record.file || now.hash !== record.hash) throw new Error(`${record.name.trim() || 'The font'} changed while its file was being put back. Look at it again in Assets.`);
    });
  }

  /**
   * Writes for one library image happen only while the project is still this one, open and owned by this app, and
   * the image still has the file they were made for; the slow part (decoding, resizing) is done before.
   */
  private assetFence(s: ProjectSession, record: AssetRecord, at?: { revision: number }) {
    return this.writeFence(s, () => {
      const now = s.state.assets.assets[record.id];
      if (now?.file !== record.file || now.hash !== record.hash) throw new AssetChanged();
      // What the record change that follows the writes expects to build on: anything landing between is a conflict.
      if (at) at.revision = s.revision;
    });
  }

  /**
   * Writes into the project run in its queue, only while it is still the open project, not closing, and owned by this
   * app, all checked when the writes are about to happen. `check` may refuse by throwing.
   */
  private writeFence(s: ProjectSession, check?: () => void) {
    return async (write: () => Promise<void>): Promise<boolean> => {
      let wrote = false;
      const open = () => this.session === s && !this.closing;
      if (!open()) return false;
      await s.whileOwner(async () => {
        if (!open()) return;
        check?.();
        await write();
        wrote = true;
      });
      return wrote;
    };
  }

  /** Make again the smaller copies a library image lists that are missing from the project folder. */
  async regenerateAssetCopies(assetId: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.session;
    if (!s) return { ok: false };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const record = s.state.assets.assets[assetId];
    if (record?.kind !== 'image') return { ok: false, message: 'That image is no longer in the library.' };
    const name = record.name.trim() || 'The image';
    try {
      const r = await restoreAssetFiles(s.dir, record, undefined, this.assetFence(s, record));
      await this.checkAssetFiles(s);
      if (r.failed.length) return { ok: false, message: `${name} still needs ${missingParts({ original: false, variants: r.failed })}, which could not be made again. Import the picture again, or choose another image.` };
      return { ok: true, message: r.written.length ? `Made ${missingParts({ original: false, variants: r.written })} of ${name} again.` : `${name} has all its copies.` };
    } catch (e) {
      if (e instanceof AssetChanged) return { ok: false, message: `${name} changed while its copies were being made. Look at it again in Assets.` };
      return { ok: false, message: (e as Error).message };
    }
  }

  /** A component's source. The id comes from the renderer, so a stale or prototype-only name is refused. */
  readSource(definitionId: unknown) {
    const s = this.session;
    if (!s) throw new Error('No project is open.');
    const def = typeof definitionId === 'string' && Object.hasOwn(s.state.components, definitionId) ? s.state.components[definitionId] : undefined;
    if (!def) throw new Error('Unknown component.');
    if (def.kind === 'code') return { source: def.source ?? '', hash: sourceHash(def.source ?? ''), path: defFile(def), editable: def.owner === 'project' };
    const src = generateManagedComponent(s.state, def, {});
    return { source: src, hash: sourceHash(src), path: defFile(def), editable: false };
  }

  generatedSource(kind: unknown, id: unknown): string {
    const s = this.session;
    if (!s) throw new Error('No project is open.');
    if (kind === 'component') return this.readSource(id).source;
    if (kind !== 'page') throw new Error('Unknown source kind.');
    const page = typeof id === 'string' && Object.hasOwn(s.state.pages, id) ? s.state.pages[id] : undefined;
    if (!page) throw new Error('Unknown page.');
    return generatePage(s.state, page, {});
  }

  /** Put a generated file back as SiteOrigin Builder makes it, discarding the edit made to it outside the app. */
  async restoreGenerated(path: unknown): Promise<void> {
    const s = this.session;
    if (!s) throw new Error('No project is open.');
    if (typeof path !== 'string') throw new Error('That file is no longer generated.');
    return s.restoreGeneratedFile(path);
  }

  // -------------------------------------------------------------------------
  // Code workspace (#1483)
  // -------------------------------------------------------------------------

  /**
   * The open project, for a code workspace call made in `opening`: only in Developer mode, and only while that opening
   * is the open project's and it is not closing. Otherwise why not.
   */
  private async codeSession(opening: unknown): Promise<{ ok: true; session: ProjectSession } | { ok: false; reason: 'closed' | 'read-only'; message: string }> {
    const s = this.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey || this.closing) return { ok: false, reason: 'closed', message: 'The project was closed, so its code can’t be reached from here.' };
    if (!(await loadSettings()).settings.developerMode) return { ok: false, reason: 'read-only', message: 'The code workspace needs Developer mode. Turn it on in Settings.' };
    if (this.session !== s || opening !== this.workspaceKey || this.closing) return { ok: false, reason: 'closed', message: 'The project was closed, so its code can’t be reached from here.' };
    return { ok: true, session: s };
  }

  /** Why nothing of `s` can be saved, started or opened from the workspace, or null when it can. */
  private codeReadOnly(s: ProjectSession): string | null {
    return s.readOnly ? s.readOnly.reason : null;
  }

  async codeFiles(opening: unknown): Promise<CodeFileList> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, message: at.message };
    const { files, truncated } = await listCodeFiles(at.session.dir, at.session.appWrites());
    return { ok: true, files, truncated, readOnly: this.codeReadOnly(at.session) };
  }

  async readCodeFile(opening: unknown, path: unknown): Promise<CodeFileRead> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, reason: at.reason, message: at.message };
    const read = await readCodeFile(at.session.dir, path, at.session.appWrites());
    return read.ok ? { ...read, readOnly: this.codeReadOnly(at.session) } : read;
  }

  async saveCodeFile(opening: unknown, path: unknown, text: unknown, expectedHash: unknown): Promise<CodeFileSave> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, reason: at.reason, message: at.message };
    const s = at.session;
    const readOnly = this.codeReadOnly(s);
    if (readOnly) return { ok: false, reason: 'read-only', message: readOnly };
    const epoch = this.codeEpoch;
    // What the app writes is asked again at each check, as of the project then: a page added meanwhile takes its route.
    return saveCodeFile(s.dir, path, text, expectedHash, {
      appWrites: (p) => s.appWrites()(p),
      fence: this.writeFence(s),
      open: () => this.session === s && this.workspaceKey === opening && !this.closing && !s.readOnly && this.codeEpoch === epoch
    }).finally(() => this.publishingSoon());
  }

  /**
   * The checks a creation, rename or delete of the project's own code files at `paths` makes, as a save's (above), in
   * the opening `opening` of `s`. One that changes which files the app generates (a server hook, a route file) brings
   * them up to date in the same turn of the project; `warning` then says when that could not be done.
   */
  private codeChange(s: ProjectSession, opening: unknown, paths: unknown[]): { opts: CodeChangeOptions; finish: (r: { ok: true; path?: string } | CodeFileRefused) => CodeFileChange } {
    const epoch = this.codeEpoch;
    const fence = this.writeFence(s);
    const shaping = paths.some((p) => typeof p === 'string' && shapesGeneration(p));
    let warning: string | null = null;
    let landed = false;
    return {
      opts: {
        appWrites: (p) => s.appWrites()(p),
        fence: (write) => fence(shaping ? async () => void (warning = await s.codeFilesChangedLocked(paths as string[], write, () => landed)) : write),
        open: () => this.session === s && this.workspaceKey === opening && !this.closing && !s.readOnly && this.codeEpoch === epoch,
        trash: (abs) => shell.trashItem(abs),
        landed: () => void (landed = true)
      },
      // The change landed, perhaps with the generated files left behind; or it was refused, perhaps by the session.
      finish: (r) => {
        this.publishingSoon();
        return r.ok ? { ok: true, ...(r.path ? { path: r.path } : {}), ...(warning ? { warning } : {}) } : !landed && warning ? { ok: false, reason: 'read-only', message: warning } : r;
      }
    };
  }

  /** Make a new code file of the project's own (see code-files' createCodeFile). */
  async createCodeFile(opening: unknown, path: unknown): Promise<CodeFileChange> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, reason: at.reason, message: at.message };
    const readOnly = this.codeReadOnly(at.session);
    if (readOnly) return { ok: false, reason: 'read-only', message: readOnly };
    const change = this.codeChange(at.session, opening, [path]);
    return change.finish(await createCodeFile(at.session.dir, path, change.opts));
  }

  /** Rename one of the project's own code files, only while it holds what was read (see code-files' renameCodeFile). */
  async renameCodeFile(opening: unknown, from: unknown, to: unknown, expectedHash: unknown): Promise<CodeFileChange> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, reason: at.reason, message: at.message };
    const readOnly = this.codeReadOnly(at.session);
    if (readOnly) return { ok: false, reason: 'read-only', message: readOnly };
    const change = this.codeChange(at.session, opening, [from, to]);
    return change.finish(await renameCodeFile(at.session.dir, from, to, expectedHash, change.opts));
  }

  /** Move one of the project's own code files to the Trash, only while it holds what was read (see code-files' deleteCodeFile). */
  async deleteCodeFile(opening: unknown, path: unknown, expectedHash: unknown): Promise<CodeFileChange> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, reason: at.reason, message: at.message };
    const readOnly = this.codeReadOnly(at.session);
    if (readOnly) return { ok: false, reason: 'read-only', message: readOnly };
    const change = this.codeChange(at.session, opening, [path]);
    return change.finish(await deleteCodeFile(at.session.dir, path, expectedHash, change.opts));
  }

  /** Hand a file, a code component's file or the project's folder to the code editor chosen in Settings. */
  async openInEditor(opening: unknown, target: unknown): Promise<EditorOpenResult> {
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, message: at.message };
    const s = at.session;
    const readOnly = this.codeReadOnly(s);
    if (readOnly) return { ok: false, message: readOnly };
    const t = target as Partial<EditorTarget> | null;
    // Taken before anything is awaited: a change while the target is looked for (Developer mode off, a crash) counts.
    const epoch = this.codeEpoch;
    let abs: string;
    if (t?.kind === 'project') abs = s.dir;
    else if (t?.kind === 'file') {
      const found = await codeFilePath(s.dir, t.path, s.appWrites());
      if (!found.ok) return { ok: false, message: found.message };
      abs = found.abs;
    } else if (t?.kind === 'component' && typeof t.definitionId === 'string' && Object.hasOwn(s.state.components, t.definitionId)) {
      const def = s.state.components[t.definitionId];
      if (def.kind !== 'code' || def.owner !== 'project') return { ok: false, message: `${def.name} is made from its settings, so it has no file of its own to edit.` };
      const found = await projectFile(s.dir, defFile(def));
      if (!found.ok) return { ok: false, message: found.message };
      abs = found.abs;
    } else return { ok: false, message: 'There is nothing to open.' };
    const { externalEditor: editor, developerMode } = (await loadSettings()).settings;
    // Read again last: the project still this opening's and this app's, Developer mode still on.
    if (!developerMode || !(await s.stillOwner()) || this.session !== s || opening !== this.workspaceKey || this.closing || this.codeEpoch !== epoch) return { ok: false, message: 'The project was closed, so nothing was opened.' };
    return openInEditor(editor, abs, desktopHandOff((p) => shell.openPath(p), (p) => shell.showItemInFolder(p)));
  }

  /** Choose the code editor from the system's chooser (Settings), checked to be an application that can be started. */
  async chooseExternalEditor(): Promise<{ ok: true; settings: AppSettings } | { ok: false; message: string } | null> {
    const win = this.getWindow();
    const platform = process.platform;
    const options: OpenDialogOptions = {
      title: 'Choose your code editor',
      ...(platform === 'darwin' ? { defaultPath: '/Applications', filters: [{ name: 'Applications', extensions: ['app'] }] } : platform === 'win32' ? { filters: [{ name: 'Programs', extensions: ['exe'] }] } : {}),
      properties: ['openFile']
    };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (r.canceled || !r.filePaths[0]) return null;
    const checked = checkEditorApp(r.filePaths[0]);
    if (!checked.ok) return checked;
    return { ok: true, settings: await setExternalEditor(checked.editor) };
  }

  /** The workspace's checks of this opening, newest first. */
  async projectChecks(opening: unknown): Promise<ProjectCheckRun[]> {
    if (typeof opening !== 'string' || opening !== this.workspaceKey) return [];
    return [...this.codeChecks.values()].map((c) => c.run).filter((r) => r.opening === opening).sort((a, b) => b.startedAt - a.startedAt);
  }

  /** Start a check of the project, or give back the one of the same kind still running. */
  async runProjectCheck(opening: unknown, task: unknown): Promise<{ ok: true; run: ProjectCheckRun } | { ok: false; message: string }> {
    if (task !== 'svelte' && task !== 'test') return { ok: false, message: 'That is not a check the workspace runs.' };
    const at = await this.codeSession(opening);
    if (!at.ok) return { ok: false, message: at.message };
    const s = at.session;
    const key = opening as string;
    for (const c of this.codeChecks.values()) if (c.run.opening === key && c.run.task === task && c.run.status === 'running') return { ok: true, run: c.run };
    if (task === 'test' && this.codeReadOnly(s)) return { ok: false, message: `${this.codeReadOnly(s)} Its tests can’t be run while it is.` };
    // One run of each kind is kept: a new one replaces the last.
    for (const [id, c] of this.codeChecks) if (c.run.task === task) this.codeChecks.delete(id);
    const run: ProjectCheckRun = { runId: randomUUID(), task, opening: key, status: 'running', lines: [], problems: [], startedAt: Date.now() };
    const abort = new AbortController();
    const update = (patch: Partial<ProjectCheckRun>) => {
      Object.assign(run, patch);
      // A run stopped (and forgotten), or of an opening since closed, tells nobody.
      if (this.workspaceKey === key && this.codeChecks.get(run.runId)?.run === run) this.send('project-check:update', { ...run });
    };
    const done = (task === 'svelte' ? this.checkSvelte(s, abort.signal, update) : this.runTests(s, abort.signal, update)).catch((e: unknown) =>
      update({ status: 'failed', summary: `The check could not finish: ${e instanceof Error ? e.message : String(e)}`, endedAt: Date.now() })
    );
    this.codeChecks.set(run.runId, { run, abort, done });
    return { ok: true, run: { ...run } };
  }

  /** Stop a check still running. */
  async stopProjectCheck(opening: unknown, runId: unknown): Promise<void> {
    const c = typeof runId === 'string' ? this.codeChecks.get(runId) : undefined;
    if (c && c.run.opening === opening) c.abort.abort();
  }

  /**
   * Stop every check still running and wait (a few seconds at most) for its processes to end: the project closing,
   * Developer mode turned off, or the editor that asked for them gone. What they found is forgotten.
   */
  async stopProjectChecks(): Promise<void> {
    this.codeEpoch++;
    const running = [...this.codeChecks.values()];
    this.codeChecks.clear();
    for (const c of running) {
      // Said stopped now, while the opening is still shown (a takeover leaves it open): the run itself tells nobody more.
      if (c.run.status === 'running') {
        Object.assign(c.run, { status: 'cancelled', summary: 'Stopped.', endedAt: Date.now() });
        if (this.workspaceKey === c.run.opening) this.send('project-check:update', { ...c.run });
      }
      c.abort.abort();
      this.checksEnding.add(c.done);
      void c.done.finally(() => this.checksEnding.delete(c.done));
    }
    // Each run ends within moments of being stopped (runProjectTests kills what is left); one stuck past that (a read
    // the system never answers) is not let hold a close for ever.
    let cap: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all([...this.checksEnding]), new Promise<void>((r) => (cap = setTimeout(r, CHECKS_END_MS)))]);
    clearTimeout(cap);
  }

  /** Compile every Svelte file of the website and of the project's own code, as its build would, and list what fails. */
  private async checkSvelte(s: ProjectSession, signal: AbortSignal, update: (patch: Partial<ProjectCheckRun>) => void): Promise<void> {
    const stopped = () => update({ status: 'cancelled', summary: 'Stopped.', endedAt: Date.now() });
    const files = new Map<string, string>();
    for (const [path, source] of s.websiteFiles()) if (path.endsWith('.svelte')) files.set(path, source);
    const own = await listCodeFiles(s.dir, s.appWrites());
    const unread: string[] = [];
    for (const f of own.files) {
      if (signal.aborted) return stopped();
      if (!f.path.endsWith('.svelte')) continue;
      const read = await readCodeFile(s.dir, f.path, s.appWrites());
      if (read.ok) files.set(f.path, read.text);
      else unread.push(f.path);
    }
    if (signal.aborted) return stopped();
    const list = [...files];
    const aborted = new Promise<null>((r) => signal.addEventListener('abort', () => r(null), { once: true }));
    const batch = this.compileSvelte ? await Promise.race([this.compileSvelte(list), aborted]) : { outcomes: list.map(() => undefined), runs: 0 };
    if (!batch || signal.aborted) return stopped();
    let compile: Compile | null = null;
    const problems: ProjectCheckProblem[] = [];
    for (let i = 0; i < list.length; i++) {
      if (signal.aborted) return stopped();
      let outcome = batch.outcomes[i];
      // What no worker answered for is compiled here.
      if (outcome === undefined) {
        compile ??= svelteCompiler().compile;
        outcome = compileFile(compile, list[i][0], list[i][1]);
      }
      if (outcome) problems.push({ file: list[i][0], ...(outcome.start ? { line: outcome.start.line } : {}), message: outcome.message.split('\n')[0] });
    }
    // A file that could not be read, or one past what a listing holds, was not checked: the check says so, and does not pass.
    for (const path of unread) problems.push({ file: path, message: 'Could not be read, so it was not checked.' });
    if (own.truncated) problems.push({ message: `The project has more files than one check reads (${MAX_CODE_FILES}): those past it were not checked.` });
    const counted = `${list.length} Svelte file${list.length === 1 ? '' : 's'}`;
    const failed = problems.length - unread.length - (own.truncated ? 1 : 0);
    const incomplete = unread.length || own.truncated ? ' Some files were not checked.' : '';
    update({
      status: problems.length ? 'failed' : 'passed',
      problems,
      files: list.length,
      lines: problems.map((p) => `${p.file ?? ''}${p.line ? `:${p.line}` : ''}${p.file ? ': ' : ''}${p.message}`),
      summary: failed ? `${failed} of ${counted} did not compile.${incomplete}` : `All ${counted} compiled.${incomplete}`,
      endedAt: Date.now()
    });
  }

  /** Run the project's own `npm test`, once its setup is still what its author trusted and its tools are set up. */
  private async runTests(s: ProjectSession, signal: AbortSignal, update: (patch: Partial<ProjectCheckRun>) => void): Promise<void> {
    const notStarted = (summary: string) => update({ status: 'not-started', summary, endedAt: Date.now() });
    const stopped = () => update({ status: 'cancelled', summary: 'Stopped before the tests started.', endedAt: Date.now() });
    // Only a plain file is read: anything else (a pipe) could hold the check, and the close waiting on it, for ever.
    const manifest = await projectFile(s.dir, 'package.json');
    if (!manifest.ok) return notStarted('This project has no package.json, so it has no tests to run.');
    if (!declaredTestScript(await readIfExists(manifest.abs))) return notStarted('This project’s package.json has no test script. Add one, such as "test": "vitest run", to run its tests here.');
    if (signal.aborted) return stopped();
    if (!(await isTrusted(s.dir, await configHash(s.dir)))) return notStarted(TRUST_CHANGED);
    if (!(await dependenciesReady(s.dir))) return notStarted('The website tools are not set up yet. Wait for the preview to start, then run the tests again.');
    // Read last, just before anything runs: still this app's project, still open, still asked for.
    if (signal.aborted || this.session !== s || s.readOnly || !(await s.stillOwner()) || signal.aborted) return stopped();
    const outcome = await this.projectTestRunner({ dir: s.dir, npmCli: npmCliPath(), execPath: process.execPath, env: projectEnv(), signal, timeoutMs: PROJECT_TEST_TIMEOUT_MS, onOutput: (lines) => update({ lines }) });
    update({ status: outcome.status, exitCode: outcome.exitCode, summary: outcome.summary, endedAt: Date.now() });
  }

  /** What the preview's server logged after line `since`, secrets masked, for the workspace's Preview log. */
  async previewLog(opening: unknown, since: unknown): Promise<PreviewLogLine[]> {
    const at = await this.codeSession(opening);
    if (!at.ok || !this.dev) return [];
    const after = typeof since === 'number' && Number.isFinite(since) ? since : 0;
    return this.dev.logs
      .filter((l) => l.seq > after && l.message.trim())
      .map((l) => ({ seq: l.seq, level: l.level === 'error' ? 'error' : l.level === 'warn' || l.level === 'warning' ? 'warn' : 'info', message: maskSecrets(l.message).trimEnd().slice(0, 4000), time: l.time }));
  }

  // -------------------------------------------------------------------------
  // Export
  // -------------------------------------------------------------------------

  /**
   * Export the editable project, choosing where. `notes`: its author asked for the brief or to-do list to go too
   * (#2194); asked of an opening since closed, it never sends another's. With `publishedOnly`, only what the website
   * publishes (#2140).
   */
  async exportSource(format: ExportFormat = 'folder', notes?: ExportNotesConsent, options: SourceExportOptions = {}): Promise<ExportResult> {
    const blocked = this.exportBlocked();
    if (blocked) return blocked;
    const s = this.session;
    if (notes && notes.workspaceKey !== this.openingKey) return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    // Before asking where to save it: files kept aside by an earlier export stop this one until the author decides.
    const leftover = await heldDraftAssetFiles(s!.dir);
    if (leftover.length) return { ok: false, message: heldDraftAssetsStop(leftover), warnings: [] };
    // Published content only (#2140) leaves the drafts out, so links to them stop it before anything is asked.
    const draftStop = options.publishedOnly ? draftLinksStop(s!.state) : null;
    if (draftStop) return { ok: false, ...draftStop };
    const dest = await this.chooseExportTarget('source', format);
    if (!dest) return { ok: false, message: '', warnings: [] };
    if (typeof dest !== 'string') return { ok: false, message: dest.refused, warnings: [] };
    if (this.session !== s) return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    return this.exportSourceTo(dest, format, notes, options);
  }

  /**
   * Export the website, choosing where; with `id`, its stages are said and the author can call it off (#1891). With
   * `options.cloudflarePages`, a Password protected static website carries the check Cloudflare Pages runs (#3101).
   */
  exportStatic(format: ExportFormat = 'folder', published?: string[], id?: string, options: StaticExportOptions = {}): Promise<ExportResult> {
    return timed('controller.exportStatic', () => this.siteExport(id, (job) => this.exportStaticNow(format, published, job, options)), (r) => ({ ok: r?.ok ?? false, format, ...(r?.cancelled ? { cancelled: true } : {}) }))();
  }

  private async exportStaticNow(format: ExportFormat, published: string[] | undefined, job: SiteExportJob, options: StaticExportOptions): Promise<ExportResult> {
    const blocked = this.exportBlocked();
    if (blocked) return blocked;
    const s = this.session;
    // A demo store's website goes out only as a demo the author chose, labelled so on every page (#3218).
    const demo = this.shopifyStop(s!);
    if (demo) return { ok: false, message: demo, warnings: [] };
    // Published pages that link to a draft would send visitors to a page the website leaves out. Held (#2616), the
    // website is the holding page alone: buildFromStaging looks at the mode again in the snapshot it builds.
    const drafts = holdingMode(s!.state.site) ? null : (draftLinksStop(s!.state) ?? publishedChanged(s!.state, published));
    if (drafts) return { ok: false, ...drafts };
    // Password protected (#2618): a Node.js server, or a static website exported for Cloudflare Pages, checks the
    // password once one is set; another static website leaves it to its host (#2620). Said before a folder is chosen;
    // the build looks again at the snapshot it builds.
    const locked = runsOnNode(s!.state.site) ? passwordDeliveryStop(s!.state.site, 'node') : options.cloudflarePages ? passwordDeliveryStop(s!.state.site, 'static') : null;
    if (locked) return { ok: false, message: locked, warnings: [] };
    // Said before a folder is chosen when it is already known; the build checks again when it copies the tools.
    const tools = await this.toolsUnready(s!);
    if (tools) return { ok: false, message: tools, warnings: [] };
    if (this.session !== s) return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    // Called off before the folder is chosen (#1891): no chooser opens.
    if (job.signal.aborted) return this.calledOff(job.signal);
    const dest = await this.chooseExportTarget('site', format);
    if (this.session !== s) return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    // Called off while the folder was being chosen: nothing is built, whatever the chooser answered.
    if (job.signal.aborted) return this.calledOff(job.signal);
    if (!dest) return { ok: false, message: '', warnings: [] };
    if (typeof dest !== 'string') return { ok: false, message: dest.refused, warnings: [] };
    return this.buildStaticNow(dest, format, published, job, options);
  }

  /**
   * The website exports under way (#1891), each known by the ID its editor asked with ('' when none: only its project
   * closing calls it off), and whether its files are being put in place, past calling off.
   */
  private siteExports = new Set<{ id: string; abort: AbortController; committed: boolean }>();

  /** Run a website export as one the author can call off by `id` until it is saved, saying each stage it reaches. */
  private async siteExport<T>(id: string | undefined, run: (job: SiteExportJob) => Promise<T>): Promise<T> {
    const entry = { id: typeof id === 'string' ? id.slice(0, 64) : '', abort: new AbortController(), committed: false };
    this.siteExports.add(entry);
    const s = this.session;
    const job: SiteExportJob = {
      signal: entry.abort.signal,
      // Said only to the editor of the project it is exporting, and never once it was called off.
      stage: (stage) => {
        if (entry.id && this.siteExports.has(entry) && this.session === s && !entry.abort.signal.aborted) this.send('export:progress', { id: entry.id, ...stage });
      },
      commit: () => {
        entry.committed = true;
        job.stage({ phase: 'save' });
      }
    };
    try {
      return await run(job);
    } finally {
      this.siteExports.delete(entry);
    }
  }

  /**
   * Call off the website export asked for with `id`, at the author's word (#1891): unless its files are already being
   * put in place, it stops where it is, delivers nothing and records nothing. Never another export.
   */
  stopExport(id?: unknown) {
    if (typeof id !== 'string' || !id) return;
    for (const e of this.siteExports) if (e.id === id.slice(0, 64) && !e.committed) e.abort.abort(STOPPED);
  }

  /** Call off every website export not yet being saved, and a publish to a host: its project is closing, or its editor went away. */
  cancelSiteExports() {
    for (const e of this.siteExports) if (!e.committed) e.abort.abort();
    this.hostingRun?.abort.abort();
    this.hostingRun?.closed.abort();
    this.gitPublishRun?.abort();
    for (const b of this.webServerBrowses) b.abort();
    for (const b of this.webServerSaves) b.abort();
    for (const b of this.webServerEnvRuns) b.abort();
    // What browsing was shown and accepted belongs to the project going away: nothing of it is kept, nor its session.
    this.webServerBrowseShown.clear();
    this.webServerBrowseTrust.clear();
  }

  /** What a website export says once it was called off: by the author (#1891), or by its project going away. */
  private calledOff(signal: AbortSignal): ExportResult {
    return signal.reason === STOPPED ? { ok: false, cancelled: true, message: EXPORT_CANCELLED, warnings: [] } : { ok: false, message: EXPORT_CLOSED, warnings: [] };
  }

  /**
   * Why the open project cannot be exported now, if it cannot. `aiRun`: the AI request a review edition is captured for
   * (#1984), once its changes are kept: while it is still the request running, it does not wait for itself to finish.
   */
  private exportBlocked(aiRun?: string): ExportResult | null {
    const s = this.session;
    if (!s) return { ok: false, message: 'No project open.', warnings: [] };
    // Export builds from the project folder and needs the writer lock (spec 20).
    if (s.readOnly) return { ok: false, message: s.readOnly.reason, warnings: [] };
    if (this.aiBusy() && !(aiRun && this.aiRunId() === aiRun)) return { ok: false, message: 'Wait for the AI to finish before exporting.', warnings: [] };
    // A code component whose file is gone is named (#1540): the build would only name the page that imports it.
    const owned = (c: (typeof s.conflicts)[number]) => (c.deletedCode && Object.hasOwn(s.state.components, c.deletedCode.definitionId) && s.state.components[c.deletedCode.definitionId].sourcePath === c.path ? s.state.components[c.deletedCode.definitionId] : undefined);
    const deleted = s.conflicts.find((c) => owned(c));
    const gone = deleted && owned(deleted);
    if (deleted && gone) return { ok: false, message: `The file of the code component “${gone.name}” (${deleted.path}) was deleted outside SiteOrigin Builder. Put it back or remove the component in Project health, then export.`, warnings: [] };
    if (s.conflicts.length) return { ok: false, message: 'Resolve file conflicts before exporting.', warnings: [] };
    const missing = s.missingCode()[0];
    if (missing) return { ok: false, message: `${missing.message} Then export.`, warnings: [] };
    // The generated files may still say what the project said before (a page since made a draft, in llms-full.txt).
    if (s.saveUnfinished) return { ok: false, message: 'A save did not finish, so the project’s files may be out of date. Close and reopen the project, then export again.', warnings: [] };
    // A change that failed to save (#753), perhaps just as the Export button was pressed, would be left out without a word.
    if (s.saveFailure) return { ok: false, message: 'A change could not be saved, so the export would leave it out. Make the change again (Project health says what went wrong), then export.', warnings: [] };
    // An entry's text never decides where a contact form sends (#1127). Edits refuse it; a project written by hand that
    // does is not published until it is undone.
    const routed = formDestinationProblems(s.state)[0];
    if (routed) return { ok: false, message: `${routed.label}: ${displayName(s.state, routed.node)} ${routed.message} Change that before exporting: Project health lists it.`, warnings: [] };
    return null;
  }

  /**
   * Folders: pick a parent folder and export into a new folder inside it (my-site-site, my-site-site-2, …), so
   * there is no "Replace?" prompt that the export would then refuse. A website folder this project exported before,
   * picked itself, is the folder: the export updates it (#2300). ZIP files: a normal save dialog, which asks
   * before replacing; a name typed without ".zip" never lands on an existing file unasked.
   */
  private async chooseExportTarget(kind: 'site' | 'source', format: ExportFormat): Promise<string | { refused: string } | null> {
    const s = this.session!;
    const base = `${exportBaseName(s.state.site.name)}-${kind}`;
    const docs = app.getPath('documents');
    const what = kind === 'site' ? 'website' : 'source project';
    if (format === 'zip') {
      const r = await dialog.showSaveDialog(this.getWindow()!, { title: `Export ${what} as a ZIP file`, defaultPath: join(docs, `${base}.zip`), filters: [{ name: 'ZIP archive', extensions: ['zip'] }], buttonLabel: 'Export', properties: ['showOverwriteConfirmation', 'createDirectory'] });
      if (r.canceled || !r.filePath) return null;
      if (/\.zip$/i.test(r.filePath)) return r.filePath;
      let zip = `${r.filePath}.zip`;
      for (let i = 2; existsSync(zip); i++) zip = `${r.filePath}-${i}.zip`;
      return zip;
    }
    const r = await dialog.showOpenDialog(this.getWindow()!, { title: `Choose where to save the ${what} folder`, defaultPath: docs, buttonLabel: 'Export here', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const picked = r.filePaths[0];
    if (kind === 'site') {
      // An earlier website export of this project, chosen again, is updated where it is (#2300) rather than given a
      // second copy of itself inside it.
      const userData = app.getPath('userData');
      const recorded = await recordedFolder(userData, picked);
      if (recorded?.projectId === s.state.manifest.projectId) return picked;
      if (recorded) return { refused: `“${basename(picked)}” holds the website of another project. Choose the folder that holds it to export beside it, or another folder.` };
      const around = await enclosingSiteFolder(userData, picked);
      if (around)
        return {
          refused:
            around.record.projectId === s.state.manifest.projectId
              ? `“${basename(picked)}” is inside the website folder “${basename(around.root)}” (${around.root}). Choose “${basename(around.root)}” itself to update it, or a folder outside it.`
              : `“${basename(picked)}” is inside “${basename(around.root)}” (${around.root}), which holds the website of another project. Choose a folder outside it.`
        };
      // Named like an earlier export this computer has no record of (exported elsewhere, or moved here): nothing in it
      // can be told apart from the author's own files, so it is never written into, and nothing is nested inside it.
      if (exportFolderName(basename(picked), base))
        return { refused: `“${basename(picked)}” looks like an earlier website export, but SiteOrigin Builder has no record of exporting it, so it can’t tell its files from yours and won’t update it. Choose the folder that holds it to export a new copy beside it.` };
    }
    return uniqueChild(picked, base);
  }

  /** Why `dest` cannot receive an export, or null. */
  private badExportTarget(s: ProjectSession, dest: string, format: ExportFormat): string | null {
    if (format === 'folder' && existsSync(dest)) return 'Choose a new folder; the export never overwrites an existing location.';
    if (isInside(s.dir, dest)) return 'Choose a location outside the project folder.';
    return null;
  }

  /**
   * Put a finished folder or ZIP file in place, unless the project was taken over or closed meanwhile (only the lock's
   * owner exports, spec 20). A folder that appeared in the meantime is reported instead of merged into.
   */
  private async publish(s: ProjectSession, from: string, dest: string, format: ExportFormat, zipFolder = '', job?: SiteExportJob): Promise<string | null> {
    const stillOwned = async () => {
      const closed = () => new ExportStopped(EXPORT_CLOSED);
      if (this.session !== s) throw closed();
      if (!(await s.stillOwner())) throw new ExportStopped(s.readOnly?.reason ?? READ_ONLY);
      if (this.session !== s) throw closed();
      // A ZIP file is renamed into place straight after (its retries on Windows are the same delivery); a folder is
      // looked at again just before its move (gate), after Windows has let go of the folder it claimed.
      if (format === 'zip') gate();
      else stop();
    };
    // Called off (#1891), the export stops where it is: what was there before stays as it was.
    const stop = () => {
      if (job?.signal.aborted) throw new ExportStopped(this.calledOff(job.signal).message);
    };
    // The last moment a website export can be called off, with nothing awaited between it and the move that puts the
    // files in place. From here on, a stop is too late.
    const gate = () => {
      stop();
      job?.commit();
    };
    try {
      // A ZIP file of a large site takes a while to write: called off meanwhile, it stops at the next file (#1891).
      if (format === 'zip') await zipDirectory(from, dest, zipFolder, stillOwned, stop);
      // The staged export is thrown away once it is in place: it is moved there rather than copied when it can be. A
      // copy to another disk called off meanwhile copies nothing more.
      else await publishFolder(from, dest, stillOwned, { move: true, ...(job ? { stopped: () => job.signal.aborted, beforeMove: gate } : {}) });
      return null;
    } catch (e) {
      if (e instanceof ExportStopped) return e.message;
      const code = (e as NodeJS.ErrnoException).code;
      if (format === 'folder' && code === 'EEXIST') return 'Choose a new folder; the export never overwrites an existing location.';
      // Asking again cannot help: the chosen location is the problem.
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return `SiteOrigin Builder cannot write to ${dirname(dest)}. Choose another location for the export.`;
      throw e;
    }
  }

  /** The website folders being updated now (#2300), by identity, so two exports never update one at once. */
  private updatingFolders = new Set<string>();

  /**
   * Put a finished website build into the website folder `dest` this project exported before (#2300), in place of the
   * files that export delivered, leaving every other file there as it is. A file it did not deliver, or one edited
   * since, where the website puts a file stops it with nothing changed. Like `publish`, it checks the project is still
   * this app's and the export not called off just before the first change, and is past calling off from there.
   */
  private async publishUpdate(s: ProjectSession, from: string, dest: string, next: ReadonlyMap<string, string>, job?: SiteExportJob): Promise<{ problem: string | null; kept: string[]; unrecorded?: true }> {
    const refused = (problem: string) => ({ problem, kept: [] });
    const name = basename(dest);
    const id = await folderIdentity(dest);
    if (!id) return refused('Choose a new folder; the export never overwrites an existing location.');
    if (this.updatingFolders.has(id)) return refused(`${name} is already being updated by another export. Export again once it has finished.`);
    this.updatingFolders.add(id);
    const userData = app.getPath('userData');
    const projectId = s.state.manifest.projectId;
    let begun = false;
    try {
      const record = await recordedSiteFolder(userData, dest, projectId);
      if (!record || (await folderIdentity(dest)) !== id) return refused('Choose a new folder; the export never overwrites an existing location.');
      const plan = await planSiteFolderUpdate(dest, record, next);
      if (plan.conflicts.length) {
        const one = plan.conflicts.length === 1;
        return refused(`${name} has ${one ? 'something' : 'things'} SiteOrigin Builder didn’t export, or that changed since it did, where the website puts its own files: ${namesList(plan.conflicts)}. Move or delete ${one ? 'it' : 'them'}, then export again; nothing in the folder was changed.`);
      }
      // The only _worker.js an export delivers is the password check for Cloudflare Pages, which holds the password's
      // hash and the session key: one changed since, which an update for any host would keep, could go out to a host
      // that serves it as a public file (#3101).
      if (plan.kept.includes(PAGES_GATE_FILE)) return refused(`${name} still holds the password check exported for Cloudflare Pages (${PAGES_GATE_FILE}), changed since, with the password’s hash in it. Delete it, or export for Cloudflare Pages again; nothing in the folder was changed.`);
      // The folder's earlier proofs (by identity, whatever the path was spelled as), found before the last check.
      const earlier: RecentExport[] = [];
      for (const old of this.recentExports) if (old.format === 'folder' && (await folderIdentity(old.path)) === id) earlier.push(old);
      // Recorded as pending before the last check, so nothing is awaited between it and the first change.
      await prepareSiteFolderUpdate(userData, projectId, dest, id, record, next, plan);
      // Called off or taken over now, the folder is as it was: so is its record.
      const undo = async (problem: string) => {
        await recordSiteFolder(userData, dest, projectId, record.files, id).catch(() => undefined);
        return refused(problem);
      };
      // Awaited here, so the folder is not let go until its record is as it was.
      if (this.session !== s) return await undo(EXPORT_CLOSED);
      if (!(await s.stillOwner())) return await undo(s.readOnly?.reason ?? READ_ONLY);
      if (this.session !== s) return await undo(EXPORT_CLOSED);
      if (job?.signal.aborted) return await undo(this.calledOff(job.signal).message);
      job?.commit();
      begun = true;
      // The folder's earlier proof would serve the files as they change: it is no longer this export's.
      for (const old of earlier) {
        if (old.previewUrl) this.previews.stop(old.previewUrl);
        if (old.browserCheck && this.recheck?.id === old.browserCheck.id) this.recheck.job.abort();
      }
      const recorded = await applySiteFolderUpdate(userData, projectId, from, dest, id, record, next, plan);
      return { problem: null, kept: plan.kept, ...(recorded ? {} : { unrecorded: true as const }) };
    } catch (e) {
      const partly = begun ? ' The update stopped part way: export again to finish it.' : ' Nothing in the folder was changed.';
      if (e instanceof SiteFolderChanged) return refused(`${e.changedPath} in ${name} changed while the export was updating the folder, so it was left as it is.${partly}`);
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return refused(`SiteOrigin Builder cannot write to ${dest}.${partly}`);
      if (code === 'ENOSPC') return refused(`There is not enough disk space to update ${dest}.${partly}`);
      throw e;
    } finally {
      this.updatingFolders.delete(id);
    }
  }

  /**
   * Export the editable project to `dest` (a new folder, or a ZIP file). Used by export and tests. Its brief and to-do
   * list stay behind unless `privateNotes` asks for them (#2194). With `publishedOnly` (#2140), the project handed over
   * holds only what the website publishes (projectPublishedOnly), and the notes asked for besides.
   */
  async exportSourceTo(dest: string, format: ExportFormat = 'folder', privateNotes?: ExportNotesChoice, options: SourceExportOptions = {}): Promise<ExportResult> {
    const blocked = this.exportBlocked();
    if (blocked) return blocked;
    const s = this.session!;
    const bad = this.badExportTarget(s, dest, format) ?? (format === 'folder' ? unservableLocation(dest) : null);
    if (bad) return { ok: false, message: bad, warnings: [] };
    // Images just added carry the copies being made of them (#979).
    await this.copiesMade();
    if (this.session !== s) return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    // What the export says about what it delivered, in order, with where to fix what the editor can fix.
    const notes: ExportNote[] = [];
    const warn = (...messages: string[]) => void notes.push(...messages.map((message) => ({ message })));
    const held: Array<() => void> = [];
    return this.withStaging(async (staging) => {
      const folder = join(staging, 'project');
      const snap = await this.snapshotSource(s, folder, { milestone: EXPORTED_SOURCE, held, privateNotes });
      if (!snap.ok) return { ok: false, message: snap.message, warnings: [] };
      // Files an earlier export kept aside that the project still has (an opening left them where they were): the
      // author decides what becomes of them, before this export keeps others aside in their place.
      const leftover = await heldDraftAssetFiles(folder);
      if (leftover.length) return { ok: false, message: heldDraftAssetsStop(leftover), warnings: [] };
      if (snap.unsaved) warn(snap.unsaved);
      // Password protected (#2618): the project itself checks no password; only the website SiteOrigin Builder exports
      // as a Node.js server does.
      if (passwordProtected(snap.state.site)) warn(`Password protected is on, but the editable project doesn’t check the password itself: a website built from it opens for anyone. Export it from SiteOrigin Builder for Cloudflare Pages or as a Node.js server, or publish it to Cloudflare, to keep visitors out.${options.publishedOnly ? ' Published content only leaves the password out: set it again under Site visibility before exporting the website.' : ''}`);
      // Anyone who edits the handoff in SiteOrigin Builder needs the installed theme it uses (#1477).
      const theme = installedThemeRequirement(snap.state);
      if (theme) warn(installedThemeNote(theme));
      await settleServerHook(folder);
      await settlePageModules(folder);
      // Published content only (#2140): no draft, no file the website leaves out, no photo that says where it was taken.
      const clean = options.publishedOnly ? await timed('export.publishedOnly', () => projectPublishedOnly(folder, snap.state))() : null;
      if (clean && !clean.ok) return { ok: false, message: clean.message, warnings: clean.warnings };
      // The published-only copy rewrote the project's documents: where the site is published is said in its note again (#2655).
      if (clean) await writeHandoverPublication(folder, await this.handoverPublication(s));
      // The state the handed-over project's documents hold.
      const handed = clean?.state ?? snap.state;
      // Named after the site as it is called now, however it began (#2755).
      await nameExportedProject(folder, handed);
      // The exported source is the published site; its drafts are kept to edit but not built.
      const live = publishedState(snap.state);
      // The project handed over knows the addresses this export publishes, as this one does once it records them: added
      // to the record the copied folder holds, which is the project's as it is on disk. A published-only copy starts a
      // record of its own, naming no draft: the addresses earlier exports delivered are its redirects already.
      const record = clean ? withPublished(undefined, handed, deliveredEntries(handed), deliveredArchives(handed)) : withPublished(await copiedRecord(folder, snap.state.published), live, deliveredEntries(live), deliveredArchives(live));
      if (record) await fs.writeFile(join(folder, PUBLISHED_FILE), toJson(record));
      // Its README and notices say what it has now: no drafts, no originals, no sources to sync.
      if (clean) await finishExportedSource(folder, handed, starterNotice(), null, await this.handoverHost(s));
      // The forms the published site shows that visitors cannot send, each leading to its settings.
      notes.push(...websiteFormNotes(snap.state));
      // A Site search the published site shows that would ask SearchSocket with no address that works (#1903).
      const searchFails = searchSocketNote(snap.state);
      if (searchFails) notes.push(searchFails);
      warn(...hostRuleMessages(live));
      warn(...(clean ? [] : draftSourceNotes(snap.state)), ...sectionLinkWarnings(live), ...blankPageWarnings(live), ...unlinkedButtonWarnings(live), ...unlinkedMenuLinkWarnings(live), ...emptySectionWarnings(live), ...formNameWarnings(live), ...runtimeFontWarnings(live));
      // The library files only drafts use, which a build of the handoff would publish from static/ (#1450): held apart
      // just before it is delivered, once everything said about the copy's files has looked at them where they are.
      // A published-only copy has none of them: they went with its drafts and its library's unused files.
      const draftOnly = clean ? [] : await timed('export.draftAssets', () => draftOnlyAssetFiles(folder, snap.state, snap.drafts ?? new Map()))();
      const heldNote = heldDraftAssetsNote(snap.state, draftOnly);
      if (heldNote) warn(heldNote);
      // And the pictures cropped or turned images were made from (#1932), which a build would serve uncropped: held with
      // them, for an opening to put back. One only a draft uses is held as a draft's file already.
      const sources = clean ? [] : (await timed('export.editSources', () => editSourceFiles(folder, snap.state))()).filter((f) => !draftOnly.includes(f));
      const sourcesNote = heldEditSourcesNote(snap.state, sources);
      if (sourcesNote) warn(sourcesNote);
      if (!clean) warn(...(await missingEditSourceWarnings(folder, snap.state)));
      for (const { file, route, draft, markdown } of clean ? [] : withheldStaticFiles(folder, snap.state))
        warn(
          markdown
            ? `${file} is served at ${route} as the Markdown copy of the draft ${draft}, so a build of the exported project publishes it there. Remove or move the file before building.`
            : `${file} is served at ${route}, the address of the draft ${draft}, so a build of the exported project publishes it there. Remove or move the file before building.`
        );
      const kept = clean ? locationRemovedNote(clean.located, 'The exported project') : locationKeptNote(await locatedPhotos(folder, snap.state));
      if (kept) warn(kept);
      const keptMedia = clean ? mediaLocationRemovedNote(clean.mediaLocated, 'The exported project') : mediaLocationKeptNote(await locatedMedia(folder, snap.state));
      if (keptMedia) warn(keptMedia);
      warn(...missingSourceWarnings(handed, await findMissingAssetFiles(folder, handed.assets.assets)));
      const ownNotFound = ownNotFoundFileNote(folder);
      if (ownNotFound) warn(ownNotFound);
      // The handoff is never built here: a server hook of its own that leaves the site's out is only seen in a build.
      const ownHook = await ownServerHookNote(folder);
      if (ownHook) warn(ownHook);
      if (!clean) await holdDraftAssets(folder, [...draftOnly, ...sources]);
      // Whoever receives it keeps it as it was delivered (#2405).
      await markHandover(folder);
      // Written once everything has looked over the copy: what was asked for goes out as the snapshot holds it.
      const included = privateNotes ? await writeExportedNotes(folder, snap.state, privateNotes) : null;
      const problem = await this.publish(s, folder, dest, format, `${slugify(snap.state.site.name) || 'website'}-source`);
      if (problem) return { ok: false, message: problem, warnings: [] };
      this.exportPaths.add(dest);
      await this.notePublished(s, live, warn);
      await this.listExported(s, snap.milestone, warn);
      this.recordExport(s, { kind: 'source', format, path: dest, revision: snap.revision, exportedAt: new Date().toISOString(), notes, ...(included ? { privateNotes: true as const } : {}) });
      return { ok: true, path: dest, message: [format === 'zip' ? 'Source project exported as a ZIP file.' : 'Source project exported.', clean ? PUBLISHED_ONLY_LEFT_OUT : null, PRIVATE_FILES_LEFT_OUT, included].filter(Boolean).join(' '), warnings: notes.map((n) => n.message), notes, revision: snap.revision };
    }).finally(() => held.forEach((release) => release()));
  }

  /**
   * Once an export is delivered, list the version of the project it was staged from as its milestone (#1156). The export
   * is done whatever happens here: a milestone that can't be listed is said among its notes.
   */
  private async listExported(s: ProjectSession, milestone: ExportedVersion | undefined, warn: (...messages: string[]) => void) {
    if (!milestone) return;
    try {
      if (this.session !== s) throw new Error('The project was closed.');
      await s.listExported(milestone.version);
    } catch (e) {
      warn(`The export is complete, but it couldn’t be added to Saved versions as “${milestone.version.name}”: ${(e as Error).message}`);
    }
  }

  /**
   * Build the production site and copy it to `dest` (a new folder, or a ZIP file). Used by export and tests. With
   * `published`, the pages the author was shown as published, a snapshot that would publish others stops.
   */
  buildStaticTo(dest: string, format: ExportFormat = 'folder', published?: string[], id?: string, options: StaticExportOptions = {}): Promise<ExportResult> {
    return this.siteExport(id, (job) => this.buildStaticNow(dest, format, published, job, options));
  }

  private async buildStaticNow(dest: string, format: ExportFormat, published: string[] | undefined, job: SiteExportJob, options: StaticExportOptions = {}): Promise<ExportResult> {
    const blocked = this.exportBlocked();
    if (blocked) return blocked;
    const s = this.session!;
    // A demo store's website goes out only as a demo the author chose, labelled so on every page (#3218).
    const demo = this.shopifyStop(s);
    if (demo) return { ok: false, message: demo, warnings: [] };
    // A website folder this project exported before is updated in place (#2300); any other existing folder is refused.
    const update = format === 'folder' && existsSync(dest) ? await recordedSiteFolder(app.getPath('userData'), dest, s.state.manifest.projectId) : null;
    const bad = update ? (isInside(s.dir, dest) ? 'Choose a location outside the project folder.' : null) : this.badExportTarget(s, dest, format);
    if (bad) return { ok: false, message: bad, warnings: [] };
    job.stage({ phase: 'prepare' });
    // The site offers every copy of the images just added (#979): it waits for the ones being made, unless it is called
    // off meanwhile (#1891), and they go on being made all the same.
    await untilCalledOff(this.copiesMade(), job.signal);
    if (this.session !== s) return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    if (job.signal.aborted) return this.calledOff(job.signal);
    // Build an isolated snapshot so the running preview and later edits cannot mix into the output.
    const held: Array<() => void> = [];
    return this.withStaging((staging) => this.buildFromStaging(s, staging, dest, format, published, { held, job, ...(update ? { update: true } : {}), ...(options.cloudflarePages ? { cloudflarePages: true } : {}) })).finally(() => held.forEach((release) => release()));
  }

  /**
   * Build the website a client review is captured from (#1132) into the new folder `dest`: the same isolated snapshot,
   * asset preparation and checks as the website export, with none of what an export records. A review delivers no
   * address to visitors, so the project's record of published addresses, its redirects, revision, saved versions and
   * History stay exactly as they were, and the folder is neither listed among the exports nor previewed.
   */
  async stageReviewBuild(dest: string, signal?: AbortSignal, aiRun?: string, drafts?: ReviewDraftRoutes): Promise<ExportResult> {
    const blocked = this.exportBlocked(aiRun);
    if (blocked) return blocked;
    const s = this.session!;
    const bad = this.badExportTarget(s, dest, 'folder');
    if (bad) return { ok: false, message: bad, warnings: [] };
    // The review shows every copy of the images just added, as the website export does (#979); a review stopped while
    // they are made waits no longer for them (#1413), and they go on being made all the same.
    await untilCalledOff(this.copiesMade(), signal);
    if (this.session !== s) return { ok: false, message: 'The project was closed before the review was built.', warnings: [] };
    if (signal?.aborted) return { ok: false, message: BUILD_CALLED_OFF, warnings: [] };
    // A review says no stages of its own here: its capture says them (review:progress).
    const job: SiteExportJob | undefined = signal && { signal, stage: () => undefined, commit: () => undefined };
    return this.withStaging((staging) => this.buildFromStaging(s, staging, dest, 'folder', undefined, { review: true, ...(job ? { job } : {}), ...(aiRun ? { aiRun } : {}), ...(draftCount(drafts) ? { reviewDrafts: drafts } : {}) }));
  }

  /** Photographs one page of a served review build at one width; set by the app (main/review-capture). */
  reviewShoot: ((url: string, width: number, signal: AbortSignal) => Promise<ReviewShot>) | null = null;
  /**
   * Opens one page of a served website build as a visitor's browser does, to see that it still shows its content once
   * started; set by the app (main/page-check-window). Without it, exports open no page.
   */
  pageCheck: ((url: string, signal: AbortSignal, measureUntil?: number, status?: number, cookie?: PageCheckCookie) => Promise<PageCheck>) | null = null;
  /** The website exports opening their pages, called off when their project closes. */
  private pageChecks = new Set<AbortController>();
  /** How long a website export spends opening its pages, at most (tests shorten it). */
  pageChecksMs = PAGE_CHECKS_MS;
  /** The delivered website whose pages are being checked again (recheckExportPages), and how to call that off. */
  private recheck: { id: string; job: AbortController } | null = null;
  /** The review edition being captured, called off when its project closes, and the ID it was asked with (#1413). */
  private reviewCapture: AbortController | null = null;
  private reviewCaptureId = '';

  /**
   * Capture a review edition (#1133): build the site for review (stageReviewBuild), serve it over loopback, photograph
   * each of `request.routes` at each of `request.widths` (a desktop and a phone width when none are given), and keep
   * the pictures and their manifest as a new edition in the project's private reviews folder. A page that could not
   * be pictured faithfully at a width is recorded as unavailable there; the edition is kept all the same. The
   * author's `round` name and `note` to the reviewer, when given, are kept with it. Nothing is
   * kept when the build fails, the project closes or changes hands, or the edition cannot be written.
   */
  async captureReviewEdition(request: { routes: unknown; widths?: unknown; id?: unknown; drafts?: unknown; draftEntries?: unknown; round?: unknown; note?: unknown }, run?: { runId: string; signal: AbortSignal }): Promise<ReviewEditionResult> {
    const shoot = this.reviewShoot;
    if (!shoot) return { ok: false, message: 'Review pages cannot be captured here.' };
    // The AI request it is captured for (#1984): only while that request is the one running.
    const aiRun = run && this.aiRunId() === run.runId ? run.runId : undefined;
    if (run && !aiRun) return { ok: false, message: 'The AI request that asked for the review edition has ended.' };
    if (run?.signal.aborted) return { ok: false, stopped: true, message: REVIEW_STOPPED };
    const blocked = this.exportBlocked(aiRun);
    if (blocked) return { ok: false, message: blocked.message };
    const s = this.session!;
    const widths = reviewWidths(request.widths);
    if ('error' in widths) return { ok: false, message: widths.error };
    const routes = reviewRoutes(request.routes);
    if ('error' in routes) return { ok: false, message: routes.error };
    const words = reviewRoundWords(request.round, request.note);
    if ('error' in words) return { ok: false, message: words.error };
    // The draft pages and draft entries the author chose to show the client (#1848, #2327), by ID, each one of the
    // pages asked for.
    const drafts = reviewDraftsAsked(request.drafts, request.draftEntries);
    if ('error' in drafts) return { ok: false, message: drafts.error };
    // Asked for against the project as it is now, so a mistake is said before the build; and again against the build.
    const review = reviewState(s.state, publishedState(s.state), drafts);
    const draftsStale = reviewDraftsStale(s.state, review.shown, drafts, routes);
    if (draftsStale) return { ok: false, message: draftsStale };
    const asked = pickReviewPages(reviewPages(publishedState(review.state), review.shown), routes);
    if ('error' in asked) return { ok: false, message: asked.error };
    // Each draft is shown at the address it is asked for at now, and nowhere else: one moved by the time the snapshot is
    // taken (two drafts that swapped addresses, say) is not shown, and its capture is refused after the build.
    const draftRoutes: ReviewDraftRoutes = {
      pages: new Map([...review.shown.pages].map((id) => [id, review.state.pages[id].route])),
      entries: new Map([...review.shown.entries].map((id) => [id, entryAddress(review.state, id)!]))
    };
    // One capture at a time; one called off (its project closed) is on its way out and holds nothing up. One the author
    // stopped (#1413) may still be building in this project, and holds the next until it has ended.
    if (this.reviewCapture?.signal.reason === STOPPED) return { ok: false, message: 'The review edition stopped a moment ago is still ending. Capture again in a moment.' };
    if (this.reviewCapture && !this.reviewCapture.signal.aborted) return { ok: false, message: 'A review edition is already being captured. Wait for it to finish.' };
    const job = new AbortController();
    this.reviewCapture = job;
    // The request's Stop stops this capture, as the dialog's Stop does (#1413); this one alone.
    const stopForRun = () => job.abort(STOPPED);
    run?.signal.addEventListener('abort', stopForRun, { once: true });
    const id = typeof request.id === 'string' ? request.id.slice(0, 64) : '';
    this.reviewCaptureId = id;
    const siteName = s.state.site.name;
    const closedMessage = 'The project was closed before the review edition was captured.';
    const gone = () => job.signal.aborted || this.session !== s;
    // Stopped by the author (stopReviewCapture), with the project still open: said as such, not as a failure (#1413).
    const stopped = () => job.signal.reason === STOPPED && this.session === s;
    const closed = (): ReviewEditionResult => (stopped() ? { ok: false, stopped: true, message: REVIEW_STOPPED } : { ok: false, message: closedMessage });
    // Where it has got to, for the dialog to say (#1413); only this capture's, while it is the one being captured, and
    // named with the ID it was asked with.
    const progress = (p: ReviewCaptureStep) => {
      if (this.reviewCapture === job && !gone()) this.send('review:progress', { id, ...p });
    };
    try {
      return await this.withStaging(async (staging): Promise<ReviewEditionResult> => {
        // The staging folder took a moment: the build is of this project, or of nothing.
        if (gone()) return closed();
        progress({ phase: 'build' });
        const site = join(staging, 'site');
        const built = await this.stageReviewBuild(site, job.signal, aiRun, draftRoutes);
        if (gone()) return closed();
        if (!built.ok) return { ok: false, message: built.message, ...(built.details ? { details: built.details } : {}) };
        const pages = pickReviewPages(built.pages ?? [], routes);
        // A draft asked for and not shown (moved meanwhile) has no page in the build: said as the pages having changed.
        if ('error' in pages) return { ok: false, message: draftCount(draftRoutes) ? REVIEW_DRAFTS_CHANGED : pages.error };
        // A page asked for as a draft is built as one, and a published page as published: a draft published, or a page
        // made a draft, while the build was being prepared is not captured as something it no longer is.
        if (pages.some((p, i) => !!p.draft !== !!asked[i].draft)) return { ok: false, message: REVIEW_DRAFTS_CHANGED };
        const base = built.basePath ?? '';
        let served: ServedBuild;
        try {
          served = await this.serveBuild(site, base, built.nodeServer === true, job.signal);
        } catch {
          return gone() ? closed() : { ok: false, message: 'The review build could not be served to be captured.' };
        }
        const server = served.url;
        try {
          const { manifest, dir } = await writeReviewEdition({
            projectDir: s.dir,
            site,
            server,
            siteName,
            words,
            basePath: base,
            revision: built.revision ?? s.revision,
            pages,
            widths,
            shoot: (url, width) => shoot(url, width, job.signal),
            work: join(staging, 'edition'),
            signal: job.signal,
            onProgress: (p) => progress(p.step === 'shot' ? { phase: 'capture', done: p.done, total: p.total, route: p.page.route, title: p.page.title, label: p.width.label } : { phase: 'saving', done: p.done, total: p.total }),
            // Written as every write into the project is (writeFence): in its queue, only while it is the open project,
            // not closing, and owned by this app, holding its claim throughout; and looked at again just before the move.
            commit: async (publish) => {
              if (!(await this.writeFence(s)(publish))) throw new Error(gone() || this.closing ? closedMessage : (s.readOnly?.reason ?? READ_ONLY));
            },
            beforeCommit: () => {
              if (gone() || this.closing) throw new Error(closedMessage);
            }
          });
          const missing = manifest.captures.filter((c) => c.status !== 'captured').length;
          const shots = manifest.captures.length;
          return { ok: true, edition: manifest, path: dir, message: missing ? `Captured ${shots - missing} of ${shots} pictures; ${missing} could not be taken.` : `Captured ${shots} ${shots === 1 ? 'picture' : 'pictures'}.` };
        } finally {
          // Gone before the staging folder is: a Node.js server runs from the build in it.
          await served.stop();
        }
      });
    } catch (e) {
      if (gone()) return closed();
      return { ok: false, message: `The review edition could not be saved: ${e instanceof Error ? e.message : String(e)}` };
    } finally {
      run?.signal.removeEventListener('abort', stopForRun);
      if (this.reviewCapture === job) this.reviewCapture = null;
    }
  }

  /** Call off the review edition being captured, if any: nothing of it is kept (the editor closed, so nobody waits for it). */
  cancelReviewCapture() {
    this.reviewCapture?.abort();
  }

  /**
   * Stop the review edition being captured with ID `id`, if it is the one being captured, at the author's word
   * (#1413); never another (one an editor since reloaded left running, say). No more pages are pictured and
   * nothing of it is kept, so the editions captured before stay as they were. A capture stopped while its website
   * builds stops the build too (#1891). An edition already being put in place when the word comes is kept whole, and
   * its capture says so.
   */
  stopReviewCapture(id?: unknown) {
    if (this.reviewCapture && !this.reviewCapture.signal.aborted && typeof id === 'string' && !!id && id.slice(0, 64) === this.reviewCaptureId) this.reviewCapture.abort(STOPPED);
  }

  /** The open project's review editions, newest first. */
  async reviewEditions(): Promise<ReviewEditionManifest[]> {
    return this.session ? listReviewEditions(this.session.dir) : [];
  }

  /**
   * Delete review edition `editionId` of the open project, at the author's word: its pictures and manifest leave the
   * project's private reviews folder for good. A file already saved from it stays where it was saved. Written as every
   * write into the project is (writeFence), so never while the project is read-only or another app's. `opening` names
   * the opening of the project the author was asked in: nothing is deleted from another.
   */
  async deleteReviewEdition(editionId: unknown, opening: unknown): Promise<ReviewDeleteResult> {
    const s = this.session;
    const closed = 'The project was closed before the review edition was deleted.';
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey) return { ok: false, message: closed };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const gone = 'That review edition is no longer in this project.';
    if (typeof editionId !== 'string') return { ok: false, message: gone };
    const open = () => this.session === s && !this.closing;
    try {
      let removed: { held: boolean } | null = null as { held: boolean } | null;
      const wrote = await this.writeFence(s)(async () => {
        removed = await removeReviewEdition(s.dir, editionId, open);
      });
      // Refused with the project still open: it was taken over meanwhile.
      if (!wrote) return { ok: false, message: open() ? (this.session?.readOnly?.reason ?? READ_ONLY) : closed };
      if (!removed) return { ok: false, message: gone };
      return { ok: true, message: removed.held ? `Deleted the review edition. Some of its files could not be removed from ${REVIEWS_DIR} yet.` : 'Deleted the review edition.' };
    } catch (e) {
      return { ok: false, message: open() ? `The review edition was not deleted: ${e instanceof Error ? e.message : String(e)}` : closed };
    }
  }

  /** The versions repository of the project in a folder (#1152): the Git worker's. Tests give one of their own. */
  repository: (root: string) => GitRepository = (root) => gitClient.repository(root);

  /** The publication being prepared or checked, so one waits for the other (#1154). */
  private publishing: Promise<unknown> = Promise.resolve();

  private onePublication<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.publishing.then(fn, fn);
    this.publishing = run.catch(() => undefined);
    return run;
  }

  /**
   * The open project's website as it would be published, staged in `staging` (#1154): the website build's isolated
   * copy, its root files held still too, turned into the publication (projectPublication).
   */
  /** `publishing`: the publish it is staged for, which keeps what it sends (#2649). */
  private async stagePublication(s: ProjectSession, staging: string, publishing?: { held: Array<() => void>; sent?: PublishCapture; live?: ProjectState; warnings: string[] }, deliver = false): Promise<Projection> {
    const project = join(staging, 'project');
    const snap = await this.snapshotSource(s, project, { forBuild: true, roots: SNAPSHOT_ROOT_FILES, ...(publishing ? { milestone: PUBLISHED_VERSION, held: publishing.held, publishing: true } : {}) });
    if (!snap.ok) return { ok: false, message: snap.message, warnings: [] };
    // A publication to deliver goes as its snapshot is (#3218): a demo store connected since the request was checked stops it.
    const demo = deliver ? shopifyDeliveryStop(snap.state.site.shopify, this.shopifyDemoAllowed()) : null;
    if (demo) return { ok: false, message: demo, warnings: [] };
    if (publishing) {
      publishing.sent = { print: websitePrint(snap.state), authored: snap.authored ?? null, ...(snap.milestone ? { milestone: snap.milestone } : {}) };
      // The website the push delivers, whose addresses it records once it lands (#3093): none while it is held.
      publishing.live = holdingMode(snap.state.site) ? undefined : publishedState(snap.state);
      if (snap.unsaved) publishing.warnings.push(snap.unsaved);
    }
    return projectPublication(project, snap.state);
  }

  /**
   * Prepare the open project's publication (#1154): its published website alone, committed onto the publication's own
   * history in the project's versions repository (made now if the project has none), after the last one prepared.
   * Stops, moving nothing, when the website holds one of the user's secrets or keys, an address with a password in it,
   * or is missing a file it uses. A website the same as the last publication's makes no commit.
   */
  preparePublication(): Promise<PreparedPublication> {
    // The project asked for is the one prepared: one opened meanwhile, while an earlier publication finished, is not it.
    const s = this.session;
    return this.onePublication(() =>
      timed(
        'controller.preparePublication',
        // By the person publishing when they said who they are (#2662), and by the app otherwise.
        async () => this.preparePublicationNow(s, undefined, undefined, await this.publicationAuthors.saved().catch(() => null)),
        (r) => ({ ok: r?.ok ?? false })
      )()
    );
  }

  /** The user's secrets and keys, to search the publication for and to keep out of what it says, or why they cannot be read. */
  private async publicationSecrets(s: ProjectSession): Promise<{ values: string[] } | { failed: string }> {
    try {
      return { values: [...(await sourceStores(s).secrets.values(s.state.manifest.projectId)), ...(await keyValues()), ...(await this.remoteCredentials.values()), ...(await this.hostingCredentials.values()), ...(await this.webServerCredentials.values())] };
    } catch (e) {
      return { failed: `${(e as Error).message} The website could not be checked for your secrets, so it was not prepared.` };
    }
  }

  /**
   * `signal`: the publish it is prepared for (gitRemotePublish), stopped with it. `follows`: the publication the host
   * holds, which this one follows in place of the last prepared here (commitPublication's `after`). `author`: who it
   * is by (#2662; null: the app).
   */
  private async preparePublicationNow(s: ProjectSession | null, signal?: AbortSignal, follows?: { commit: Oid; tree: Oid } | null, author?: GitPublicationAuthor | null, publishing?: { held: Array<() => void>; sent?: PublishCapture; live?: ProjectState; warnings: string[] }): Promise<PreparedPublication> {
    const closed = { ok: false as const, message: 'The project was closed before the publication was prepared.', warnings: [] };
    if (s && this.session !== s) return closed;
    const blocked = this.exportBlocked();
    if (blocked || !s) return { ok: false, message: blocked?.message ?? 'No project open.', warnings: [] };
    // A demo store's website goes out only as a demo the author chose, labelled so on every page (#3218).
    const demo = this.shopifyStop(s);
    if (demo) return { ok: false, message: demo, warnings: [] };
    await this.copiesMade();
    if (this.session !== s) return closed;
    const repo = this.repository(s.dir);
    // The publication goes after the last one as it was before the project was read: one made meanwhile is never built on unseen.
    let last: Awaited<ReturnType<typeof publishedTree>>;
    try {
      last = await publishedTree(repo);
    } catch (e) {
      return publicationFailed(e);
    }
    // Read before the website is and again after, so a key replaced meanwhile is searched for as it was and as it is.
    const before = await this.publicationSecrets(s);
    if ('failed' in before) return { ok: false, message: before.failed, warnings: [] };
    return this.withStaging(async (staging) => {
      const made = await this.stagePublication(s, staging, publishing, true);
      const after = await this.publicationSecrets(s);
      if ('failed' in after) return { ok: false, message: after.failed, warnings: [] };
      const secrets = { values: [...new Set([...before.values, ...after.values])] };
      // What a stop says names files and pictures, any of which may be named with a secret.
      const told = <T extends { ok: false; message: string; warnings: string[] }>(r: T): T => ({ ...r, message: redactSecrets(r.message, secrets.values), warnings: r.warnings.map((w) => redactSecrets(w, secrets.values)) });
      if (!made.ok) return told(made);
      const problem = await credentialProblem(made.files, secrets.values);
      if (problem) return { ok: false, message: problem, warnings: [] };
      if (this.session !== s) return closed;
      let prepared: Awaited<ReturnType<typeof commitPublication>>;
      try {
        prepared = await commitPublication(repo, made.files, last, { ...(signal ? { signal } : {}), ...(follows !== undefined ? { after: follows } : {}), ...(author ? { author } : {}) });
      } catch (e) {
        return told(publicationFailed(e));
      }
      // What was just prepared is the website as it is.
      await this.recordRemote(s, null, (st) => ({ ...st, content: { prepared: prepared.commit, changed: false, at: new Date().toISOString() } }));
      return { ok: true, ...prepared };
    });
  }

  /**
   * Whether the open project's website differs from its last publication (#1154): its publication made again and
   * compared file by file, so an edit to what the website does not carry (the brief, a draft), or one undone, is no
   * change, and a picture replaced on disk is one. Writes nothing in the project's files and makes no repository; a
   * project connected to a host keeps the answer with its remote state (#1157).
   */
  publicationStatus(): Promise<PublicationStatus> {
    const s = this.session;
    return this.onePublication(() => timed('controller.publicationStatus', () => this.publicationStatusNow(s), (r) => ({ ok: r?.ok ?? false }))());
  }

  private async publicationStatusNow(s: ProjectSession | null): Promise<PublicationStatus> {
    const closed = { ok: false as const, message: 'The project was closed before its publication was checked.', warnings: [] };
    if (s && this.session !== s) return closed;
    const blocked = this.exportBlocked();
    if (blocked || !s) return { ok: false, message: blocked?.message ?? 'No project open.', warnings: [] };
    await this.copiesMade();
    if (this.session !== s) return closed;
    return this.withStaging(async (staging) => {
      const made = await this.stagePublication(s, staging);
      if (!made.ok) {
        const secrets = await this.publicationSecrets(s);
        const values = 'values' in secrets ? secrets.values : [];
        return { ...made, message: redactSecrets(made.message, values), warnings: made.warnings.map((w) => redactSecrets(w, values)) };
      }
      // The last publication as it is now that the website has been read, so the answer is about the branch as it stands.
      let status: { ok: true; prepared: Oid | null; changed: boolean };
      try {
        const last = await publishedTree(this.repository(s.dir));
        status = { ok: true, prepared: last?.commit ?? null, changed: last?.tree !== treeOid(made.files) };
      } catch (e) {
        return publicationFailed(e);
      }
      // A project published to a host keeps what was found, for whatever shows its state later (#1157).
      await this.recordRemote(s, null, (st) => ({ ...st, content: { prepared: status.prepared, changed: status.changed, at: new Date().toISOString() } }));
      return status;
    });
  }

  // -------------------------------------------------------------------------
  // Pushing the publication to a host (#1157)
  // -------------------------------------------------------------------------

  /** How publications are pushed to hosts: HTTPS Git, through the push worker. Tests give one of their own. */
  remoteTransport: RemotePushTransport = httpsGitTransport(remoteGitClient);

  /**
   * Who publications are by (#2662): the author the user saved, kept in the app's settings for every project, and what
   * to suggest before they have, from their own Git settings. Tests give their own.
   */
  publicationAuthors: { saved(): Promise<GitPublicationAuthor | null>; save(author: unknown): Promise<GitPublicationAuthor>; suggested(): Promise<Partial<GitPublicationAuthor>> } = {
    // Read when called, not when the controller is made, so settings mocked without them (in tests) still load.
    saved: () => publicationAuthor(),
    save: (author) => setPublicationAuthor(author),
    suggested: () => gitConfigAuthor()
  };

  /** The credentials pushes sign in with: the user's own file in the app's data folder, never the project. */
  remoteCredentials: RemoteCredentialStore = createRemoteCredentialStore(() => join(app.getPath('userData'), REMOTE_CREDENTIALS_FILE));

  /** Who a credential for the open project is kept for: the project, its folder as it is now, and the repository address and branch. */
  private credentialOwner(s: ProjectSession, binding: Pick<RemoteBinding, 'url' | 'branch'>): CredentialOwner {
    return { projectId: s.state.manifest.projectId, dir: canonicalDir(s.dir), url: binding.url, branch: binding.branch };
  }

  /** Why where `s` is published to cannot be changed now (it is not the open project, or is open read-only), or null. */
  private async remoteBlocked(s: ProjectSession | null): Promise<RemoteFailure | null> {
    if (!s || this.session !== s || this.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (s.readOnly || !(await s.stillOwner())) return { ok: false, code: 'read-only', message: s.readOnly?.reason ?? READ_ONLY };
    return null;
  }

  /**
   * Change the remote state of `s` with `f`: only while it is the open project, writable and the app's, and only when
   * it is connected through `binding` still, to the same address and branch (null: through any). Says whether it was
   * written; a failure to write is no failure of what it records, which the next push or status finds again.
   */
  private async recordRemote(s: ProjectSession, binding: RemoteBinding | null, f: (state: RemoteState) => RemoteState): Promise<boolean> {
    if (s.readOnly) return false;
    let wrote = false;
    try {
      // Read and written while this app holds the project, so another that took it over meanwhile is never written over.
      await this.writeFence(s)(async () => {
        const state = await readRemoteState(s.dir);
        if (!state || (binding !== null && !sameBinding(state.binding, binding))) return;
        await writeRemoteState(s.dir, f(state));
        wrote = true;
      });
    } catch {
      return false;
    }
    return wrote;
  }

  /** Where the open project is published to and what is known of it, never a credential: null when it is not connected. */
  remoteStatus(): Promise<RemoteResult> {
    const s = this.session;
    return this.onePublication(async () => {
      if (!s || this.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
      try {
        return { ok: true, state: await readRemoteState(s.dir) };
      } catch (e) {
        return remoteFailed(e);
      }
    });
  }

  /**
   * Connect the open project to a host: its repository at `url` (HTTPS, approved), published to on `branch` there
   * (`siteorigin-publish` when none is named; #2289), signed in to with `username` and `token`, which are kept in the
   * user's own credential file under a new binding, never in the project. A binding it had goes, with its credential
   * and what was known of it. The editor sends the token only here (gitRemoteConnect), and is never sent it back.
   *
   * `branch` null has the host asked which (#2662): for an empty repository, the branch its HEAD names (`main` when
   * it names none), so the publication lands where hosts deploy from; for one with history, `siteorigin-publish`, so
   * nothing of its own is in the way. The host is told nothing but the request for its branches.
   */
  bindRemote(opts: { url: string; username: string; token: string; branch?: string | null; site?: string | null }): Promise<RemoteResult> {
    const s = this.session;
    return this.onePublication(async (): Promise<RemoteResult> => {
      const blocked = await this.remoteBlocked(s);
      if (blocked || !s) return blocked!;
      let url: string;
      try {
        url = approveEndpoint(opts.url);
      } catch (e) {
        return remoteFailed(e);
      }
      const site = opts.site ?? null;
      if (site !== null && !opaqueOk(site)) return { ok: false, code: 'invalid', message: 'That is not a site name the app can keep.' };
      // The project keeps the address, the branch and the site's name: none may carry the token, as it is or as an address spells it.
      const token = typeof opts.token === 'string' ? opts.token.trim() : '';
      const holdsToken = (values: string[]) => token.length >= MIN_REMOTE_TOKEN && values.some((v) => redactSecrets(v, [token]) !== v || decodeURIComponentSafe(v).includes(token));
      const tokenMessage = 'The repository address, branch or site name holds the token. Give the token on its own.';
      if (opts.branch !== null) {
        const problem = publishBranchProblem(opts.branch ?? DEFAULT_PUBLISH_BRANCH);
        if (problem) return { ok: false, code: 'invalid', message: problem };
      }
      // Checked before the host is asked anything, so a token in the address is never sent there.
      if (holdsToken([url, opts.branch ?? '', site ?? ''])) return { ok: false, code: 'invalid', message: tokenMessage };
      let branch = opts.branch ?? DEFAULT_PUBLISH_BRANCH;
      if (opts.branch === null) {
        // The credential as it is kept (trimmed, as the credential store keeps it), so the host is asked with what publishes.
        const credential = { username: typeof opts.username === 'string' ? opts.username.trim() : '', token };
        try {
          const head = await this.remoteTransport.head({ endpoint: url, binding: '', credentials: async (u) => (u === url ? credential : null) });
          branch = head.empty ? (head.head ?? EMPTY_REPOSITORY_BRANCH) : DEFAULT_PUBLISH_BRANCH;
        } catch (e) {
          return remoteFailed(e, [token, opts.token]);
        }
        // The project closed or was taken over while the host was asked: nothing is connected.
        const after = await this.remoteBlocked(s);
        if (after) return after;
        const problem = publishBranchProblem(branch);
        if (problem) return { ok: false, code: 'invalid', message: problem };
        if (holdsToken([branch])) return { ok: false, code: 'invalid', message: tokenMessage };
      }
      const state: RemoteState = { binding: { id: `rb_${randomBytes(12).toString('hex')}`, provider: 'https-git', url, branch, site }, content: null, acknowledged: null, receipt: null };
      const owner = this.credentialOwner(s, state.binding);
      try {
        await this.remoteCredentials.set(state.binding.id, owner, { username: opts.username, token: opts.token });
      } catch (e) {
        return remoteFailed(e);
      }
      let old: RemoteState | null = null;
      let failed = false;
      const wrote = await this.writeFence(s)(async () => {
        old = await readRemoteState(s.dir).catch(() => null);
        await writeRemoteState(s.dir, state);
      }).catch(() => ((failed = true), false));
      if (!wrote) {
        await this.remoteCredentials.forget(state.binding.id, owner).catch(() => undefined);
        return failed ? { ok: false, code: 'failed', message: 'Where the project is published to could not be saved.' } : { ok: false, code: 'read-only', message: READ_ONLY };
      }
      const replaced = old as RemoteState | null;
      if (replaced) await this.remoteCredentials.forget(replaced.binding.id, this.credentialOwner(s, replaced.binding)).catch(() => undefined);
      await this.refreshPublishing(s);
      return { ok: true, state };
    });
  }

  /** Disconnect the open project from its host: its binding goes, and the credential kept for it. */
  unbindRemote(): Promise<RemoteResult> {
    const s = this.session;
    return this.onePublication(async (): Promise<RemoteResult> => {
      const blocked = await this.remoteBlocked(s);
      if (blocked || !s) return blocked!;
      let old: RemoteState | null = null;
      let failed = false;
      const wrote = await this.writeFence(s)(async () => {
        old = await readRemoteState(s.dir).catch(() => null);
        await writeRemoteState(s.dir, null);
      }).catch(() => ((failed = true), false));
      if (!wrote) return failed ? { ok: false, code: 'failed', message: 'Where the project is published to could not be forgotten.' } : { ok: false, code: 'read-only', message: READ_ONLY };
      const removed = old as RemoteState | null;
      // Only this project's, in this folder: a copy of it made outside the app leaves the original's credential alone.
      if (removed) await this.remoteCredentials.forget(removed.binding.id, this.credentialOwner(s, removed.binding)).catch(() => undefined);
      await this.refreshPublishing(s);
      return { ok: true, state: null };
    });
  }

  /**
   * Push the open project's prepared publication to its host: `commit` (by default the publication last prepared),
   * which must be the publication branch's commit, sent to the branch the project is connected to, fast-forward only. A host
   * already holding it is sent nothing; a reply lost once the push was sent is settled by the host's branch; a host
   * whose branch went its own way is left as it is (`diverged`, with the commit it has). Once the host holds the
   * commit, the project's remote state says so.
   */
  pushPublication(opts: { commit?: Oid; signal?: AbortSignal } = {}): Promise<PushPublicationResult> {
    const s = this.session;
    return this.onePublication(() => timed('controller.pushPublication', () => this.pushPublicationNow(s, opts), (r) => ({ ok: r?.ok ?? false }))());
  }

  /**
   * `binding`: the binding the push was asked for: one changed since pushes nothing. `sending`: told that the push is
   * about to be sent, before the last check that it still may be.
   */
  private async pushPublicationNow(s: ProjectSession | null, opts: { commit?: Oid; signal?: AbortSignal; binding?: string; sending?: () => Promise<void> }): Promise<PushPublicationResult> {
    const blocked = await this.remoteBlocked(s);
    if (blocked || !s) return blocked!;
    let state: RemoteState | null;
    let tip: Oid | null;
    try {
      state = await readRemoteState(s.dir);
      if (!state) return { ok: false, code: 'not-bound', message: 'This project is not connected to a host yet.' };
      if (opts.binding !== undefined && state.binding.id !== opts.binding) return { ok: false, code: 'not-bound', message: BINDING_CHANGED };
      tip = (await publishedTree(this.repository(s.dir)))?.commit ?? null;
    } catch (e) {
      return remoteFailed(e);
    }
    if (!tip) return { ok: false, code: 'not-prepared', message: 'Prepare the publication first, then push it.' };
    // Password protected (#2618): one prepared before the site was protected would still put it live with no password.
    const locked = passwordDeliveryStop(s.state.site, 'git');
    if (locked) return { ok: false, code: 'failed', message: locked };
    const commit = opts.commit ?? tip;
    if (commit !== tip) return { ok: false, code: 'conflict', message: 'That is not the publication last prepared, so it was not pushed. Prepare the publication again, then push it.', actual: tip };
    const { binding } = state;
    // The credential kept for this binding of this project, in this folder, at this address, is what approved the
    // address: without one (a copy of the folder, an address changed outside the app) the host is never contacted.
    let credential: Awaited<ReturnType<RemoteCredentialStore['resolve']>>;
    try {
      credential = await this.remoteCredentials.resolve(binding.id, this.credentialOwner(s, binding));
    } catch (e) {
      return remoteFailed(e);
    }
    if (!credential) return { ok: false, code: 'auth-rejected', message: 'No credential is saved for this project here, so nothing was sent to the host. Connect the project to its host again.' };
    // Looked for in everything sent: a publication was searched only for those saved when it was prepared.
    const secrets = await this.publicationSecrets(s);
    if ('failed' in secrets) return { ok: false, code: 'failed', message: secrets.failed.replace('so it was not prepared', 'so it was not pushed') };
    const tokens = [credential.token, ...secrets.values];
    await opts.sending?.();
    // The project closed, or another app took it over, while the credential and secrets were read: nothing is sent.
    if (this.session !== s || this.closing || s.readOnly || opts.signal?.aborted || !(await s.stillOwner())) return { ok: false, code: 'closed', message: 'The project was closed before it was published, so nothing was sent.' };
    try {
      const outcome = await this.remoteTransport.push(s.dir, {
        endpoint: binding.url,
        binding: binding.id,
        ref: publishBranchRef(binding.branch),
        commit,
        // Only for the binding's own address.
        credentials: async (url) => (url === binding.url ? credential : null),
        secrets: secrets.values,
        ...(opts.signal ? { signal: opts.signal } : {})
      });
      const at = new Date().toISOString();
      await this.recordRemote(s, binding, (st) => ({ ...st, acknowledged: { commit, at }, receipt: outcome.receipt ?? st.receipt }));
      // A publish from the editor records what it sent first (gitRemotePublish), then reads.
      if (opts.binding === undefined) await this.refreshPublishing(s);
      return { ok: true, commit, uploaded: outcome.uploaded, reconciled: outcome.reconciled };
    } catch (e) {
      return remoteFailed(e, tokens);
    }
  }

  /**
   * Keep what the open project's provider said of the commit its host took going live (building, live, or failed),
   * apart from the upload, which stands whatever the build does. Only for the commit the host last acknowledged.
   */
  recordDeploymentReceipt(receipt: { commit: Oid; status: DeploymentStatus; id?: string | null }): Promise<RemoteResult> {
    const s = this.session;
    return this.onePublication(async (): Promise<RemoteResult> => {
      const blocked = await this.remoteBlocked(s);
      if (blocked || !s) return blocked!;
      const r = { commit: receipt.commit, status: receipt.status, id: receipt.id ?? null, at: new Date().toISOString() };
      if (!receiptOk(r)) return { ok: false, code: 'invalid', message: 'That is not a deployment receipt the app can keep.' };
      let state: RemoteState | null;
      try {
        state = await readRemoteState(s.dir);
      } catch (e) {
        return remoteFailed(e);
      }
      if (!state) return { ok: false, code: 'not-bound', message: 'This project is not connected to a host yet.' };
      if (state.acknowledged?.commit !== r.commit) return { ok: false, code: 'conflict', message: 'A deployment is only kept for the commit the host last took.', actual: state.acknowledged?.commit ?? null };
      const next = { ...state, receipt: r };
      if (!(await this.recordRemote(s, state.binding, () => next))) return { ok: false, code: 'failed', message: 'The deployment could not be kept.' };
      return { ok: true, state: next };
    });
  }

  // -------------------------------------------------------------------------
  // The editor's way to publish to a Git repository (#2289)
  // -------------------------------------------------------------------------

  /** The publish to a Git repository under way: called off when its project closes, is taken over, or its editor goes away, or at the author's word (gitRemoteCancel). */
  private gitPublishRun: AbortController | null = null;

  /** Stop the publish to a Git repository under way, at the author's word: a push the host already took is said as unknown, never as stopped. */
  gitRemoteCancel(): void {
    this.gitPublishRun?.abort(STOPPED);
  }

  /** The Git repository the open project publishes to, and what the host last acknowledged, or null: never a credential. */
  async gitRemoteStatus(): Promise<GitRemoteResult> {
    const s = this.session;
    const r = await this.remoteStatus();
    if (!r.ok) return shownRemoteFailure(r);
    // Connected from the folder the project was in before (#2654), and not kept for this one: not connected here, so a
    // repository can be chosen for it, until its author keeps that one (publishingAdopt).
    if (r.state && s && this.session === s) {
      const owner = this.credentialOwner(s, r.state.binding);
      const here = await this.remoteCredentials.resolve(r.state.binding.id, owner).catch(() => null);
      if (!here && (await this.remoteCredentials.former(r.state.binding.id, owner).catch(() => null))) return { ok: true, remote: null };
    }
    return { ok: true, remote: shownRemote(r.state) };
  }

  /**
   * Connect the open project to the Git repository the editor names (bindRemote): `url`, `branch` there, and the
   * `username` and `token` to sign in with. With a branch named, nothing is sent to the host until the project is
   * checked or published; with none (#2662), the host is asked for its branches, to choose one.
   */
  async gitRemoteConnect(request: unknown): Promise<GitRemoteResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (typeof r.url !== 'string' || typeof r.username !== 'string' || typeof r.token !== 'string' || (r.branch !== undefined && typeof r.branch !== 'string'))
      return { ok: false, code: 'invalid', message: 'Give the repository’s address, a username and an access token.' };
    const bound = await this.bindRemote({ url: r.url, username: r.username, token: r.token, branch: r.branch === undefined ? null : r.branch });
    return bound.ok ? { ok: true, remote: shownRemote(bound.state) } : shownRemoteFailure(bound);
  }

  /**
   * Who the user's publications are by (#2662): the author saved for every project (null: not asked yet), and what to
   * suggest, from their own Git settings. Reads nothing of the project, so it answers with none open.
   */
  async gitPublicationAuthor(): Promise<GitPublicationAuthorResult> {
    const [saved, suggested] = await Promise.all([this.publicationAuthors.saved().catch(() => null), this.publicationAuthors.suggested().catch(() => ({}))]);
    return { ok: true, saved, suggested };
  }

  /** Keep who the user's publications are by, for every project (checkedAuthor): each one prepared from now on names them as its author. */
  async gitSetPublicationAuthor(author: unknown): Promise<GitSetPublicationAuthorResult> {
    const checked = checkedAuthor(author);
    if (!checked) {
      const a = (author && typeof author === 'object' ? author : {}) as Record<string, unknown>;
      return { ok: false, code: 'invalid', message: authorNameProblem(a.name) ?? authorEmailProblem(a.email) ?? 'Give a name and one email address to push as.' };
    }
    try {
      return { ok: true, author: await this.publicationAuthors.save(checked) };
    } catch (e) {
      return (e as { code?: string })?.code === 'invalid' ? { ok: false, code: 'invalid', message: (e as Error).message } : { ok: false, code: 'failed', message: 'Who you push as could not be saved.' };
    }
  }

  /** Disconnect the open project from its Git repository (unbindRemote), forgetting the credential kept for it. */
  async gitRemoteDisconnect(): Promise<GitRemoteResult> {
    const r = await this.unbindRemote();
    return r.ok ? { ok: true, remote: null } : shownRemoteFailure(r);
  }

  /**
   * Ask the host where the branch of connection `bindingId` stands against the project's publications (RemoteComparison):
   * whether publishing would make it, move it forward, or find history of its own there and leave it. Sends nothing
   * and writes nothing, so a project open read-only can be checked too.
   */
  gitRemoteCheck(bindingId: unknown): Promise<GitRemoteCheckResult> {
    const s = this.session;
    return this.onePublication(async (): Promise<GitRemoteCheckResult> => {
      if (!s || this.session !== s || this.closing) return { ok: false, code: 'closed', message: 'No project open.' };
      let state: RemoteState | null;
      try {
        state = await readRemoteState(s.dir);
      } catch (e) {
        return shownRemoteFailure(remoteFailed(e));
      }
      if (!state) return { ok: false, code: 'not-bound', message: 'This project is not connected to a Git repository.' };
      if (state.binding.id !== bindingId) return { ok: false, code: 'not-bound', message: BINDING_CHANGED };
      const { binding } = state;
      let credential: Awaited<ReturnType<RemoteCredentialStore['resolve']>>;
      try {
        credential = await this.remoteCredentials.resolve(binding.id, this.credentialOwner(s, binding));
      } catch (e) {
        return shownRemoteFailure(remoteFailed(e));
      }
      if (!credential) return { ok: false, code: 'auth-rejected', message: 'No credential is saved for this project here, so the host was not asked. Connect the project to its repository again.' };
      try {
        const c = await this.remoteTransport.compare(s.dir, { endpoint: binding.url, binding: binding.id, ref: publishBranchRef(binding.branch), credentials: async (url) => (url === binding.url ? credential : null) });
        return { ok: true, relation: c.relation, tip: c.tip };
      } catch (e) {
        return shownRemoteFailure(remoteFailed(e, [credential.token]));
      }
    });
  }

  /**
   * Publish the open project to its Git repository, at the editor's word, through connection `bindingId` (#2289): its
   * publication prepared from the website as it is now (preparePublication) and that very commit pushed to the branch
   * (pushPublication), in one turn of the publication queue, so no other publication or connection comes between them.
   */
  gitRemotePublish(request: unknown): Promise<GitRemotePublishResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (typeof r.bindingId !== 'string' || !r.bindingId) return Promise.resolve({ ok: false, code: 'invalid', message: 'Choose the repository to push to.' });
    const bindingId = r.bindingId;
    const closed: GitRemoteFailure = { ok: false, code: 'closed', message: 'The project was closed before it was pushed.' };
    // Asked of the opening the author saw: a request that arrives once that project was closed (and opened again) is not its.
    if (typeof r.opening !== 'string' || !this.workspaceKey || r.opening !== this.workspaceKey) return Promise.resolve(closed);
    if (this.gitPublishRun) return Promise.resolve({ ok: false, code: 'busy', message: 'The website is already being pushed.' });
    const s = this.session;
    const run = new AbortController();
    this.gitPublishRun = run;
    const stopped = (): GitRemoteFailure => (run.signal.reason === STOPPED ? { ok: false, code: 'cancelled', message: 'Pushing was stopped, so nothing was sent.' } : closed);
    // What it sends is captured as it is staged, and kept until it is recorded or given up.
    const publishing: { held: Array<() => void>; sent?: PublishCapture; live?: ProjectState; warnings: string[] } = { held: [], warnings: [] };
    const publish = async (): Promise<GitRemotePublishResult> => {
      if (run.signal.aborted) return stopped();
      const blocked = await this.remoteBlocked(s);
      if (blocked || !s) return shownRemoteFailure(blocked!);
      let state: RemoteState | null;
      try {
        state = await readRemoteState(s.dir);
      } catch (e) {
        return shownRemoteFailure(remoteFailed(e));
      }
      if (!state) return { ok: false, code: 'not-bound', message: 'This project is not connected to a Git repository.' };
      if (state.binding.id !== bindingId) return { ok: false, code: 'not-bound', message: BINDING_CHANGED };
      // Who it is by (#2662): the person publishing, asked once before the first publish, read once for this one.
      const author = await this.publicationAuthors.saved().catch(() => null);
      if (!author) return { ok: false, code: 'no-author', message: 'Say who you push as (your name and email) first, so the host credits the push to you.' };
      // What the host's branch holds first: a branch with history of its own stops it before anything is prepared, and
      // the publication follows the one the host holds, so one prepared here and never sent is never sent with it.
      const { binding } = state;
      let after: { commit: Oid; tree: Oid } | null;
      let credential: Awaited<ReturnType<RemoteCredentialStore['resolve']>> = null;
      try {
        credential = await this.remoteCredentials.resolve(binding.id, this.credentialOwner(s, binding));
        if (!credential) return { ok: false, code: 'auth-rejected', message: 'No credential is saved for this project here, so nothing was sent to the host. Connect the project to its repository again.' };
        const held = credential;
        const c = await this.remoteTransport.compare(s.dir, { endpoint: binding.url, binding: binding.id, ref: publishBranchRef(binding.branch), credentials: async (url) => (url === binding.url ? held : null), signal: run.signal });
        if (c.relation === 'diverged') return { ok: false, code: 'diverged', message: 'The branch at the host holds history of its own, which this project did not push, so nothing was sent and the branch was left as it is. Push to a branch that is empty or holds only this project’s publications.', actual: c.tip };
        after = c.tip ? { commit: c.tip, tree: (await this.repository(s.dir).readCommit(c.tip)).tree } : null;
      } catch (e) {
        if (run.signal.aborted) return stopped();
        return shownRemoteFailure(remoteFailed(e, credential ? [credential.token] : []));
      }
      if (run.signal.aborted) return stopped();
      const prepared = await this.preparePublicationNow(s, run.signal, after, author, publishing);
      if (run.signal.aborted) return stopped();
      if (!prepared.ok) return { ok: false, code: 'not-prepared', message: prepared.message };
      let notSent: (() => Promise<void>) | null = null;
      const sending = async () => void (notSent = s ? await this.publishSending(s, 'git', bindingId) : null);
      const pushed = await this.pushPublicationNow(s, { commit: prepared.commit, signal: run.signal, binding: bindingId, sending });
      if (!pushed.ok) {
        if (pushed.code !== 'outcome-unknown') await (notSent as (() => Promise<void>) | null)?.();
        if (s) await this.refreshPublishing(s);
        // Stopped before anything was sent; a push stopped once sent stays unknown (outcome-unknown), for Check to settle.
        return run.signal.aborted && (pushed.code === 'cancelled' || pushed.code === 'closed') ? stopped() : shownRemoteFailure(pushed);
      }
      const warnings = publishing.warnings;
      if (publishing.sent) {
        const delivered = { bindingId, url: binding.url, delivery: pushed.commit, publishedAt: new Date().toISOString() };
        await this.recordPublished(s, 'git', 'Git', delivered, publishing.sent, (...said) => warnings.push(...said));
        // The addresses it delivered, so a page, post or archive that moves from one keeps it working (#890, #3093).
        if (publishing.live) await this.notePublished(s, publishing.live, (...said) => warnings.push(...said));
      }
      await this.refreshPublishing(s);
      return { ok: true, commit: pushed.commit, uploaded: pushed.uploaded, reconciled: pushed.reconciled, ...(warnings.length ? { warnings } : {}) };
    };
    return this.onePublication(() => timed('controller.gitRemotePublish', publish, (x) => ({ ok: x?.ok ?? false, ...(x && !x.ok ? { code: x.code } : {}) }))()).finally(() => {
      publishing.held.forEach((release) => release());
      if (this.gitPublishRun === run) this.gitPublishRun = null;
    });
  }

  // -------------------------------------------------------------------------
  // Publishing straight to a hosting provider (#2492)
  // -------------------------------------------------------------------------

  /** The providers' adapters (main/hosting/provider.ts), one for each provider the app can publish to; tests give fakes. */
  hostingProviders: HostingProviders = { vercel: createVercelAdapter(), netlify: createNetlifyAdapter(), cloudflare: createCloudflareAdapter() };

  /**
   * What builds a full site with the host's own SvelteKit adapter (#2523): the project's own build with
   * SITEORIGIN_ADAPTER set. Its output is then found and checked as every published website is (#2524). A host is
   * offered a full site only while there is one, and its adapter can deploy one. A web server has no adapter of its own:
   * its site is a Node.js server that holds the packages it imports (#3338), as nothing may be installed there. Tests
   * give a fixture builder.
   */
  hostingServerBuilder: HostingServerBuilder | null = ({ projectDir, provider, signal }) => buildProject(projectDir, signal, provider === 'web-server' ? { bundlePackages: true } : { host: provider });

  /** How a full site is checked at the host once it went live (hosting/smoke.ts): tests give their own fetch and timings. */
  hostingSmoke: Pick<SmokeOptions, 'fetch' | 'budgetMs' | 'attemptMs' | 'backoffMs' | 'releaseBudgetMs'> = {};
  /** Who runs a domain's DNS (hosting/dns-manager.ts): asked of DNS unless a test says, and never by an automated run. */
  hostingDns: { managerOf: (names: readonly string[]) => Promise<DnsManager | null> } = { managerOf: (names) => dnsManagerOf(names) };
  /** How long a publish waits for the host to say whether the token still reaches the target (#2652): tests shorten it. */
  hostingTargetCheckMs = TARGET_CHECK_MS;

  /**
   * The connections to hosting providers, pasted tokens and sign-ins: the user's own file in the app's data folder,
   * never a project. A sign-in is renewed through its provider's adapter.
   */
  hostingCredentials: HostingCredentialStore = createHostingCredentialStore(() => join(app.getPath('userData'), HOSTING_CREDENTIALS_FILE), {
    renew: (provider, refreshToken, signal) => {
      const adapter = this.hostingProviders[provider];
      if (!adapter?.renew) return Promise.reject(new Error('This host’s sign-in cannot be renewed in this version.'));
      return adapter.renew(refreshToken, signal);
    }
  });

  /** How long signing out waits for the host to revoke a sign-in before saying it could not. */
  hostingRevokeTimeoutMs = 5000;
  /**
   * How a sign-in's page is opened in the system browser (#2632), never in a window of the app's own: looked up as it
   * is called, so an automated run's stand-in (headless-desktop.ts) records it instead. Tests give their own.
   */
  hostingOpenBrowser: (url: string) => Promise<void> = (url) => shell.openExternal(url);
  /** How long a sign-in through the browser waits for the browser to come back: tests shorten it. */
  hostingSignInTimeoutMs = LOOPBACK_TIMEOUT_MS;
  /** The sign-in through the browser under way, one at a time: how to call it off, and whether it is being kept. */
  private hostingSigningIn: { provider: HostingProviderId; abort: AbortController; saving: boolean } | null = null;
  /** The passwords and keys of the author's own web servers (#2659), each kept for one target: the user's own file too. */
  webServerCredentials: WebServerCredentialStore = createWebServerCredentialStore(() => join(app.getPath('userData'), WEB_SERVER_CREDENTIALS_FILE));
  /** How a web server is reached over SFTP or FTPS (hosting/web-server-connect.ts): tests may give their own. */
  webServerConnect: WebServerConnector = connectWebServer;
  /** Where what is done at a web server is logged (#3334): the main process's log, given as the app starts, or nowhere. */
  webServerLog: WebServerLogWrite | null = null;
  /** Where the files a publish to a web server replaces are backed up first (#2659): outside every project. */
  webServerBackups: () => string = () => join(app.getPath('userData'), WEB_SERVER_BACKUPS_DIR);
  /**
   * The identity a web server last showed for a target, which the author is asked to accept (#2659), by the target's
   * binding: only that very identity, for the project it was shown in, is kept when the author accepts it.
   */
  private webServerSeen = new Map<string, { s: ProjectSession; endpoint: string; identity: WebServerIdentityShown }>();
  /**
   * The identity the author accepted while browsing a server's folders (#2660), by the server (its protocol, host and
   * port), for the project it was browsed from: saving a target on that server keeps it, so publishing doesn't ask again.
   */
  private webServerBrowseTrust = new Map<string, { s: ProjectSession; fingerprint: string }>();
  /**
   * The identity a server last showed a browse of its folders (#2660), by the server, for the project browsing: the only
   * fingerprint a browse may then sign in with, once the author accepts it.
   */
  private webServerBrowseShown = new Map<string, { s: ProjectSession; fingerprint: string }>();
  /** The browses of a web server's folders under way: called off when their project closes. */
  private webServerBrowses = new Set<AbortController>();
  /** The web server saves waiting or testing the connection (#3161): called off when their project closes. */
  private webServerSaves = new Set<AbortController>();
  /** A web server's Node.js app's variables being read or changed (#3342): called off when their project closes. */
  private webServerEnvRuns = new Set<AbortController>();

  /** The server a target's identity belongs to: its protocol, host and port. */
  private static webServerEndpoint(f: Pick<WebServerFolder, 'protocol' | 'host' | 'port'>): string {
    return `${f.protocol}://${f.host}:${f.port}`;
  }

  /** Every hosting token and web server credential the user saved: what no target's name or address may hold. */
  private async hostingSecretValues(): Promise<string[]> {
    return [...(await this.hostingCredentials.values()), ...(await this.webServerCredentials.values())];
  }

  /** The publish to a host under way, one at a time: its ID, how to call it off, and whether it is being recorded. */
  private hostingRun: { id: string; abort: AbortController; closed: AbortController; provider: HostingProviderId | null; finalizing: boolean } | null = null;
  /**
   * The variables being set on a host (#2522), by the project they were set from (its ID, in its folder): no publish
   * of that project starts, and no target is chosen for it, meanwhile, even once it is closed and opened again. Another
   * project is not held up by one still under way.
   */
  private hostingEnvWrites = new Set<{ owner: DeployOwner }>();
  /**
   * What a .env value that looks like one for development is confirmed by (#3203): an HMAC under this key, known to
   * this process alone, of the project, target, name and value. The editor gets it with the question and sends it back
   * with Send anyway, so only the value asked about is sent: one changed in .env since is asked about again. It says
   * nothing of the value to anything without the key, which is replaced once a confirmation is used, so none is used twice.
   */
  private envConfirmKey = randomBytes(32);
  /** Each opening of a project's own part in those confirmations: one given before it was closed is none once reopened. */
  private envConfirmOpenings = new WeakMap<object, string>();
  /** The domains being added, checked or removed at a host (#2645), held the same way. */
  private hostingDomainWrites = new Set<{ owner: DeployOwner }>();
  /**
   * Signs what the author is asked about a domain's DNS records (#3327): the records in its way they agree to replace,
   * and what was kept to put back as they choose whether to. Nothing outside the app can make one.
   */
  private domainConfirmKey = randomBytes(32);
  /** The projects whose web server target is being kept as it was saved (hostingSetWebServer): no publish starts meanwhile. */
  private webServerSaving = new Set<ProjectSession>();
  /**
   * The projects testing a web server for the site with a server, by how many tests (#3343): no full site's publish starts
   * meanwhile, as a test can find the account runs no Node.js apps, which stops that publish before it sends anything.
   */
  private webServerTestingFull = new Map<ProjectSession, number>();
  /**
   * Where each web server target last found a website in its folder (#2659): replacing it is agreed to there alone
   * (#3294). `app`: the Node.js app in the folder as it was found, when the question was whether to change it (#3341).
   */
  private webServerFound = new Map<string, { s: ProjectSession; endpoint: string; app?: string }>();
  private settingEnv(s: ProjectSession | null): boolean {
    if (!s) return false;
    const owner = this.deployOwner(s);
    return [...this.hostingEnvWrites, ...this.hostingDomainWrites].some((w) => w.owner.projectId === owner.projectId && w.owner.dir === owner.dir);
  }
  /**
   * Targets made from this app since it started (#2656), by provider, account, kind and ID: the project they were made
   * from, and what the target served just after it was made (a Cloudflare Worker's placeholder, or nothing). Chosen for
   * that project while it still serves just that, it asks nothing; anything deployed to it since is asked about.
   */
  private hostingMade = new Map<string, { projectId: string; deployId: string | null }>();
  /**
   * The publish whose upload ended with its outcome unknown (#2656), by the site it went to (whichever way it is chosen
   * for since): the deployment the host
   * named for it (when it named one), the revision and state it was built from, the deployment live before it, and
   * whether Check what's live has looked since. Check records it when the target serves that deployment; no publish
   * starts there until it has looked, and one after goes over that deployment without asking.
   */
  private hostingUnknown = new Map<string, { owner: DeployOwner; deployId: string | null; revision: number; before: string | null; live: ProjectState; checked: boolean; mode: HostingPublishMode }>();
  /** Connecting and disconnecting go one after another, so a token checked is the token kept. */
  private hostingQueue: Promise<unknown> = Promise.resolve();

  private hostingOne<T>(f: () => Promise<T>): Promise<T> {
    const run = this.hostingQueue.then(f);
    this.hostingQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * Where the project publishes its website, as a handover note names it (#2655): the host, the account's and the site's
   * names, the live address, and the deployments the project put live there (#3070). Null without a target, or when the
   * file holds a token, which is never handed on.
   */
  private async handoverPublication(s: ProjectSession): Promise<HandoverPublication | null> {
    try {
      // The way the site goes out now, else the other way's target: each read alone, so one damaged file hides nothing of the other.
      const owner = this.deployOwner(s);
      const now: HostingPublishMode = runsOnNode(s.state.site) ? 'full' : 'static';
      const read = (m: HostingPublishMode) => readDeployBinding(s.dir, owner, m).catch(() => null);
      const [first, second] = [await read(now), await read(now === 'full' ? 'static' : 'full')];
      const b = first ?? second;
      if (!b) return null;
      // The address a publish of the same site left, whichever way it went out, and every deployment either way put live
      // there (a publish, or its redeploy as a variable was set): whichever the site serves now is this project's.
      const same = [first, second].filter((x): x is HostingBinding => !!x && x.provider === b.provider && x.kind === b.kind && x.siteId === b.siteId && x.accountId === b.accountId);
      const url = (first?.receipt ?? null)?.url ?? same.find((x) => x.receipt)?.receipt?.url;
      const ids = same.flatMap((x) => receiptDeployIds(x.receipt));
      // Chosen as the site a handover names, and not published to since: what that note handed on is handed on again.
      const handed = handoverPublicationOf(s.state.handover?.published);
      if (!ids.length && b.replaces && handed?.provider === b.provider && handed.kind === b.kind && handed.siteName === b.siteName && handed.deployIds?.includes(b.replaces)) ids.push(...handed.deployIds);
      const deployIds = [...new Set(ids)].slice(0, 8);
      if (holdsSecretValue([b.accountName ?? '', b.siteName, url ?? '', ...deployIds].join('\n'), await this.hostingCredentials.values())) return null;
      return { provider: b.provider, kind: b.kind, siteName: b.siteName, ...(b.accountName && b.accountName !== b.accountId ? { accountName: b.accountName } : {}), ...(url ? { url } : {}), ...(deployIds.length ? { deployIds } : {}) };
    } catch {
      return null;
    }
  }

  /** Who the open project's deployment target is kept for: the project, in its folder as it is now. */
  private deployOwner(s: ProjectSession): DeployOwner {
    return { projectId: s.state.manifest.projectId, dir: canonicalDir(s.dir) };
  }

  /** The host the project publishes to, which an editable export's handover names (#2642): none when it has none, or it can't be read. */
  private async handoverHost(s: ProjectSession): Promise<HandoverHost | null> {
    // The target of the way Site settings › Deployment publishes the website: a static site's or a full site's.
    const bound = await readDeployBinding(s.dir, this.deployOwner(s), runsOnNode(s.state.site) ? 'full' : 'static').catch(() => null);
    if (!bound) return null;
    // The file can be edited by hand: a site name that is a token, or one that can't be checked, never goes into the
    // README (hostingBinding); the host is still named.
    const tokens = await this.hostingSecretValues().catch(() => null);
    const named = tokens !== null && !holdsSecretValue(bound.siteName, tokens);
    return { provider: bound.provider, kind: bound.kind, ...(named ? { siteName: bound.siteName } : {}) };
  }

  /** What went wrong at a provider, said without any of `secrets`. */
  private hostingFailed(e: unknown, secrets: readonly string[]): HostingFailure {
    if (e instanceof HostingPermissionRequired) return Controller.permissionFailure(e.need, redactSecrets(e.message, secrets));
    if (e instanceof HostingError) return { ok: false, code: e.code, message: redactSecrets(e.message, secrets) };
    return { ok: false, code: 'failed', message: redactSecrets(`The host could not be reached: ${e instanceof Error ? e.message : String(e)}`, secrets) };
  }

  /**
   * A sign-in that does not allow what was asked (#2637), as the editor is told it: what to sign in again and allow, on
   * which connection. One that names no connection the editor could sign in again to is told as a refusal.
   */
  private static permissionFailure(need: HostingPermissionNeed, message: string): HostingFailure {
    const ok = isHostingSignInFeature(need.feature) && HOSTING_CONNECTION_ID_RE.test(need.connectionId) && Array.isArray(need.permissions) && need.permissions.length > 0 && need.permissions.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 80);
    return ok ? { ok: false, code: 'permission-required', message, permission: { feature: need.feature, permissions: [...need.permissions], connectionId: need.connectionId } } : { ok: false, code: 'auth-rejected', message };
  }

  /** That `provider`'s sign-in does not allow `feature`, lacking `permissions` (#2637), in the app's words. */
  private static permissionMessage(provider: HostingProviderId, feature: HostingSignInFeature, permissions: readonly string[]): string {
    return `The ${HOSTING_PROVIDER_LABELS[provider]} sign-in doesn’t allow SiteOrigin Builder to ${HOSTING_SIGNIN_FEATURE_DOING[feature]}. Sign in again and allow ${namesInWords(permissions)}.`;
  }

  /** What publishing to a kind of target asks of a sign-in with scopes (#2637): nothing, for a kind no feature names. */
  private static kindFeature(kind: HostingTargetKind): HostingSignInFeature | undefined {
    return kind === 'pages' ? 'pages' : kind === 'worker' ? 'workers' : undefined;
  }

  /** `provider` as the editor is told of it: each account connected to it, by the name the host gives it, and how. Never a secret. */
  private hostingConnection(provider: HostingProviderId, connections: readonly HostingConnectionInfo[]): HostingConnection {
    // A web server has no account to connect: each folder is signed in to with the credential kept for it (#2659).
    if (provider === 'web-server') return { provider, available: true, connected: true, accounts: [], capabilities: this.hostingCapabilities(provider) };
    const accounts = connections.filter((c) => c.provider === provider).map((c) => ({ id: c.id, name: c.accountName, method: c.method }));
    const adapter = this.hostingProviders[provider];
    // Netlify's sign-in has no scopes: the author is told it reaches their whole account before the browser opens (#2633).
    const notice = provider === 'netlify' ? { browserSignInNotice: NETLIFY_SIGNIN_NOTICE } : {};
    return { provider, available: !!adapter, connected: accounts.length > 0, accounts, capabilities: this.hostingCapabilities(provider), ...(adapter?.signIn ? { browserSignIn: true as const, ...notice } : {}) };
  }

  /**
   * Every team ID a host named, sorted: what a Netlify sign-in's grant is a digest of (#2633). All of them, not only
   * those that can be shown, so the same grant gives the same digest whatever the teams are called.
   */
  private static teamIds(accounts: unknown): string[] {
    return (Array.isArray(accounts) ? accounts : []).map((a) => (a as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string').sort();
  }

  /** Whether `v` is a connection ID as a call may name one: left out, or one the credential file could hold. */
  private static connectionIdOk(v: unknown): v is string | undefined {
    return v === undefined || (typeof v === 'string' && HOSTING_CONNECTION_ID_RE.test(v));
  }

  /**
   * What the app can publish to at `provider`, by kind of target: what its adapter claims, less what the provider's
   * targets cannot take (a full site in a Pages project), a full site its adapter has no deployServer for or the app no
   * builder for yet, variables it has no listEnv, setEnv and removeEnv for, and domains it has not all four domain methods for
   * (#2644). Variables are a full site's alone; domains are any target's.
   */
  private hostingCapabilities(provider: HostingProviderId): HostingCapabilities {
    // A web server's adapter is made for each publish (webServerHostFor): a full site's Node.js app only once the app has a builder for one.
    if (provider === 'web-server') {
      const { app: nodeApp, ...targets } = WEB_SERVER_CAPABILITIES.targets;
      return { targets: { ...targets, ...(nodeApp && this.hostingServerBuilder ? { app: nodeApp } : {}) } };
    }
    const adapter = this.hostingProviders[provider];
    const targets: HostingCapabilities['targets'] = {};
    const claimed = adapter?.capabilities?.targets;
    if (!adapter || !claimed || typeof claimed !== 'object') return { targets };
    for (const kind of HOSTING_PROVIDER_KINDS[provider]) {
      const c = claimed[kind];
      if (!c || !Array.isArray(c.modes)) continue;
      const modes = HOSTING_PUBLISH_MODES.filter((m) => c.modes.includes(m) && HOSTING_KIND_MODES[kind].includes(m) && (m === 'static' || (typeof adapter.deployServer === 'function' && !!this.hostingServerBuilder)));
      if (!modes.length) continue;
      targets[kind] = {
        modes,
        env: modes.includes('full') && c.env === true && typeof adapter.listEnv === 'function' && typeof adapter.setEnv === 'function' && typeof adapter.removeEnv === 'function',
        domains: c.domains === true && DOMAIN_METHODS.every((m) => typeof adapter[m] === 'function')
      };
    }
    return { targets };
  }

  /**
   * A provider's accounts as the editor is sent them: only those it can show, never with a secret in them, and with
   * the kinds of target the token may not use there (#2530), only kinds the provider has.
   */
  private shownAccounts(provider: HostingProviderId, accounts: unknown, secrets: readonly string[]): HostingAccount[] {
    const clean = (v: unknown) => opaqueOk(v) && !holdsSecretValue(v, secrets);
    return (Array.isArray(accounts) ? accounts : [])
      .filter((a): a is HostingAccount => !!a && clean(a.id) && clean(a.name))
      .map((a) => {
        const denied = HOSTING_PROVIDER_KINDS[provider].filter((k) => Array.isArray(a.denied) && a.denied.includes(k));
        return { id: a.id, name: a.name, ...(denied.length ? { denied } : {}) };
      });
  }

  /** Who a token belongs to as the editor is sent it: nothing when the provider's adapter does not say, or it holds a secret. */
  private shownUser(user: unknown, secrets: readonly string[]): { user?: string } {
    return opaqueOk(user) && !holdsSecretValue(user, secrets) ? { user } : {};
  }

  /** A site as the editor is sent it: of a kind `provider` has, and never with a secret in it. */
  private shownSite(provider: HostingProviderId, site: unknown, secrets: readonly string[]): HostingSite | null {
    const clean = (v: unknown) => opaqueOk(v) && !holdsSecretValue(v, secrets);
    const v = site as HostingSite;
    if (!v || !clean(v.id) || !clean(v.name) || !clean(v.accountId) || !isHostingTargetKind(v.kind) || !HOSTING_PROVIDER_KINDS[provider].includes(v.kind)) return null;
    return { id: v.id, name: v.name, accountId: v.accountId, kind: v.kind, url: publicHttpsUrl(v.url) && clean(v.url) ? v.url : null };
  }

  /** Every hosting provider: whether the app can publish to it yet, and whether a token is saved for it. Never a token. */
  async hostingStatus(): Promise<HostingStatusResult> {
    try {
      const connections = await this.hostingCredentials.list();
      return { ok: true, connections: HOSTING_PROVIDERS.map((p) => this.hostingConnection(p, connections)) };
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
  }

  /**
   * Connect `provider` with the API token the author gave: checked with the provider first, and kept only once it
   * accepts it, as a connection for the account it is for, which becomes the provider's latest. Another token is another
   * account's connection, beside those already connected (#2653); the same token again keeps its connection, and one
   * given to `replace` a connection (its ID) takes its place, for the same account only, so the projects bound to it
   * publish with the new token. The only call a token is sent with, and none sends it back.
   */
  hostingConnect(provider: unknown, token: unknown, replace?: unknown): Promise<HostingConnectResult> {
    // The sign-in through the browser under way as the token was given: only it gives way to the token, once accepted.
    const pending = this.hostingSigningIn;
    return this.hostingOne(async (): Promise<HostingConnectResult> => {
      if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
      const adapter = this.hostingProviders[provider];
      if (!adapter) return { ok: false, code: 'unavailable', message: 'Publishing to that host is not available yet.' };
      const typed = typeof token === 'string' ? token.trim() : '';
      if (!hostingTokenOk(typed)) return { ok: false, code: 'invalid', message: 'That is not an API token: a token is one line of letters, numbers and symbols, with no spaces.' };
      if (!Controller.connectionIdOk(replace)) return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
      return this.hostingKeep(provider, adapter, { kind: 'token', token: typed }, { ...(replace !== undefined ? { replace } : {}), beforeKeep: () => (this.hostingSignInSuperseded(provider, pending), true) });
    });
  }

  /**
   * Check `auth` with `provider` and keep it as a connection for the account the host names, in the hosting queue: the
   * same for a pasted token and a sign-in through the browser. `beforeKeep`, when given, says at the last moment
   * whether to keep it after all (a sign-in called off while it was checked): false ends it `cancelled`. `replace`, when
   * given, is the connection it takes the place of, for the same account only (#2653): any other is kept beside those
   * connected, as another account's.
   */
  /*
   * `upgrade` (#2637): the connection a Cloudflare sign-in was asked to allow more on, which it takes the place of under
   * the same ID, for exactly the accounts that one reaches, and only once it allows everything `wanted` (what that one
   * allowed, and what `features` need): else that connection is kept as it was, and the author is told what to allow.
   */
  private async hostingKeep(
    provider: HostingProviderId,
    adapter: HostingProviderAdapter,
    auth: HostingAuth,
    o: { signal?: AbortSignal; beforeKeep?: () => boolean; replace?: string; upgrade?: string; wanted?: readonly string[]; features?: readonly HostingSignInFeature[] } = {}
  ): Promise<HostingConnectResult> {
    const busy: HostingFailure = { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then connect again.' };
    if (this.hostingRun?.provider === provider) return busy;
    const token = auth.kind === 'token' ? auth.token : auth.accessToken;
    const own = auth.kind === 'cloudflare-oauth' ? [auth.accessToken, auth.refreshToken] : [token];
    // Kept out of what the host's answer carries: this connection's secrets, and every one saved before them.
    let secrets = own;
    try {
      secrets = [...own, ...(await this.hostingCredentials.values())];
      // A sign-in with scopes is checked with its grant (#2637): the accounts it lists are all it needs to be kept.
      const grant = auth.kind === 'cloudflare-oauth' && adapter.grants ? grantOf(adapter.grants, o.upgrade ?? '', auth.grantedScopes) : undefined;
      // A sign-in's token the host refuses at once asks the author to sign in again, as it does later (signedInAdapter).
      const checked = await (auth.kind === 'token' ? adapter : signedInAdapter(adapter, grant)).verifyToken(token, o.signal);
      const accounts = this.shownAccounts(provider, checked.accounts, secrets);
      // A publish to this provider that began while the token was checked keeps the token it started with.
      if (this.hostingRun?.provider === provider) return busy;
      // The connection is for the account the host names: who the token belongs to, or else the first account it reaches.
      const user = this.shownUser(checked.user, secrets);
      const accountName = user.user ?? accounts[0]?.name;
      if (!accountName) return { ok: false, code: 'invalid', message: auth.kind === 'token' ? 'That token reaches no account at the host, so it was not kept.' : `The sign-in reaches no account at ${HOSTING_PROVIDER_LABELS[provider]}, so it was not kept.` };
      if (o.replace !== undefined) {
        // Only the account it was connected for: another account's token is connected beside it, never in its place.
        const old = (await this.hostingCredentials.list()).find((c) => c.id === o.replace && c.provider === provider);
        if (!old) return { ok: false, code: 'not-connected', message: 'That account is no longer connected. Connect the token as another account.' };
        if (old.accountName !== accountName) return { ok: false, code: 'invalid', message: `That token is for ${accountName}, not ${old.accountName}, so ${old.accountName}’s token was kept. Connect it as another account instead.` };
        // A browser sign-in is signed out (and revoked at the host) before another way takes its place, never dropped unrevoked.
        if (old.method === 'oauth') return { ok: false, code: 'invalid', message: `${old.accountName} was connected by signing in through the browser. Disconnect it, then connect the token.` };
      }
      // A Cloudflare sign-in (#2637) is kept with the accounts it reaches, by ID: what another sign-in in its place must reach.
      let replace = o.replace;
      let accountIds: string[] | undefined;
      if (auth.kind === 'cloudflare-oauth') {
        accountIds = [...new Set((Array.isArray(checked.accounts) ? checked.accounts : []).map((a) => (a as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string' && opaqueOk(id)))].sort();
        const ids = JSON.stringify(accountIds);
        const signedIn = (await this.hostingCredentials.list()).filter((c) => c.provider === provider && c.method === 'oauth');
        const label = HOSTING_PROVIDER_LABELS[provider];
        if (o.upgrade !== undefined) {
          const old = signedIn.find((c) => c.id === o.upgrade);
          if (!old) return { ok: false, code: 'not-connected', message: `That ${label} account is no longer connected. Sign in to connect it again.` };
          // Never in place of another account's: the projects bound to it publish to sites there.
          if (JSON.stringify(old.accounts ?? []) !== ids) return { ok: false, code: 'invalid', message: `That sign-in reaches other ${label} accounts than ${old.accountName}, so the sign-in you had was kept. Sign in again, choosing the same account as before.` };
          // Declined again, or a permission it had turned off: the sign-in that works is kept, and the author told what to allow.
          const missing = (o.wanted ?? []).filter((id) => !auth.grantedScopes.includes(id));
          if (missing.length && grant) {
            const names = grant.names(missing);
            const feature = (o.features ?? []).find((f) => grant.lacking(f).length) ?? o.features?.[0] ?? 'pages';
            return Controller.permissionFailure({ feature, permissions: names, connectionId: old.id }, `${label} didn’t allow ${namesInWords(names)}, so the sign-in you had was kept. Sign in again and allow ${names.length > 1 ? 'them' : 'it'}.`);
          }
          replace = old.id;
        } else {
          // Signed in again to exactly the accounts a sign-in reaches already: in its place, once it allows all that one did.
          const same = signedIn.find((c) => JSON.stringify(c.accounts ?? []) === ids && (c.grantedScopes ?? []).every((id) => auth.grantedScopes.includes(id)));
          if (same) replace = same.id;
        }
      }
      if (o.beforeKeep && !o.beforeKeep()) return { ok: false, code: 'cancelled', message: 'The sign-in was called off.' };
      // What a Netlify sign-in grants (#2633): the user, as Netlify identifies them for good, and the teams the token
      // reaches (one SSO team per token). Signing in again to the same grant replaces it; another grant of the same
      // user's (another SSO team) is another connection. Kept as a digest, never the IDs themselves.
      const netlifyGrant =
        auth.kind === 'netlify-oauth' && opaqueOk(checked.userId) && !holdsSecretValue(checked.userId, secrets)
          ? { grant: createHash('sha256').update(JSON.stringify([checked.userId, Controller.teamIds(checked.accounts)])).digest('hex') }
          : {};
      const kept = await this.hostingCredentials.connect(provider, accountName, auth, { ...(replace !== undefined ? { replace } : {}), ...netlifyGrant, ...(accountIds ? { accounts: accountIds } : {}) });
      // The sign-in it took the place of is ended at the host (#2637), once this one is kept: never waited on, nor said.
      if (kept.superseded) void this.hostingRevoke(provider, kept.superseded);
      return { ok: true, connection: this.hostingConnection(provider, await this.hostingCredentials.list()), connectionId: kept.id, accounts, ...user };
    } catch (e) {
      if (o.signal?.aborted) return { ok: false, code: 'cancelled', message: 'The sign-in was called off.' };
      if (e instanceof HostingCredentialError) return { ok: false, code: 'invalid', message: redactSecrets(e.message, secrets) };
      return this.hostingFailed(e, secrets);
    }
  }

  /**
   * Sign in to `provider` through the system browser (#2632): a loopback listener on the first free registered port,
   * the host's sign-in page opened with it as the redirect, and the code the browser brings back traded for the
   * sign-in, which is checked and kept as a pasted token is (hostingKeep). One at a time. It ends when the browser
   * comes back, it is called off (hostingSignInCancel, or the app quitting), or no answer came in time, and leaves
   * nothing listening either way. Where it cannot be done (switched off, every port taken) the result carries the
   * host's page for making a token to paste instead. Never a secret in what it returns.
   *
   * `request` (#2637), for a host whose sign-in has scopes: the features to allow (the host's scopes for them are the
   * main process's to choose), and an existing sign-in's connection to allow them on, which the new sign-in replaces.
   * A sign-in that is not kept is ended at the host.
   */
  async hostingSignIn(provider: unknown, request?: unknown): Promise<HostingSignInResult> {
    if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
    const adapter = this.hostingProviders[provider];
    if (!adapter) return { ok: false, code: 'unavailable', message: 'Publishing to that host is not available yet.' };
    const asked = Controller.signInAsked(request);
    if (!asked) return { ok: false, code: 'invalid', message: 'That is not a sign-in the app can ask for.' };
    const label = HOSTING_PROVIDER_LABELS[provider];
    const fallbackUrl = provider === 'cloudflare' ? CLOUDFLARE_TOKEN_TEMPLATE_URL : provider === 'netlify' ? NETLIFY_TOKEN_URL : undefined;
    const fallback = (message: string): HostingSignInResult => ({ ok: false, code: 'unavailable', message, ...(fallbackUrl ? { fallbackUrl } : {}) });
    const signIn = adapter.signIn;
    if (!signIn) return fallback(`Signing in to ${label} through the browser isn’t available yet. Connect with an API token instead.`);
    if (this.hostingSigningIn) return { ok: false, code: 'busy', message: 'A sign-in is already waiting for the browser. Finish or cancel it first.' };
    if (this.hostingRun?.provider === provider) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then connect again.' };
    // Taken before anything is awaited: two sign-ins (two upgrades of one connection, say) never overlap.
    const attempt = { provider, abort: new AbortController(), saving: false };
    this.hostingSigningIn = attempt;
    const signal = attempt.abort.signal;
    const cancelled: HostingFailure = { ok: false, code: 'cancelled', message: 'The sign-in was called off.' };
    let loopback: Loopback | null = null;
    // Whether the browser was sent to the host's page: a failure before that offers the host's other way of connecting.
    let sent = false;
    try {
      // What to ask the host for (#2637): what the features need, and on an upgrade what the sign-in allows already, so
      // allowing more never takes away what it had.
      const grants = adapter.grants;
      let scopes: string[] = [];
      let upgrade: string | undefined;
      if (grants) {
        let held: readonly string[] = [];
        if (asked.connectionId !== undefined) {
          let connections: HostingConnectionInfo[];
          try {
            connections = await this.hostingCredentials.list();
          } catch (e) {
            return { ok: false, code: 'failed', message: (e as Error).message };
          }
          if (signal.aborted) return cancelled;
          const old = connections.find((c) => c.id === asked.connectionId && c.provider === provider);
          if (!old) return { ok: false, code: 'not-connected', message: `That ${label} account is no longer connected. Sign in to connect it again.` };
          if (old.method !== 'oauth') return { ok: false, code: 'invalid', message: `${old.accountName} is connected with an API token. Edit the token in ${label} to give it the permission, then try again.` };
          held = (old.grantedScopes ?? []).filter((id) => grants.known.has(id) && !grants.base.includes(id));
          upgrade = old.id;
        }
        scopes = [...new Set([...held, ...grants.scopesFor(asked.features)])];
      }
      try {
        loopback = await startLoopback({ ports: signIn.ports, path: signIn.callbackPath, hostLabel: label, timeoutMs: this.hostingSignInTimeoutMs, signal });
      } catch (e) {
        if (e instanceof LoopbackError && e.reason === 'ports-busy') return fallback(`Other programs are using every port the ${label} sign-in can come back to. Connect with an API token instead.`);
        throw e;
      }
      // Begun while the listener waits: should it end first (called off, timed out), so does the sign-in, and the
      // browser is never sent to a redirect no one is listening on. No callback is taken before its state is set.
      const listener = loopback;
      const begun = await Promise.race([signIn.begin(listener.redirectUri, signal, grants ? { scopes } : undefined), listener.code.then(() => new Promise<never>(() => undefined))]);
      listener.expectState(begun.state);
      if (signal.aborted) return cancelled;
      // The browser may fail to open, or never say: the listener's own timeout still ends the sign-in.
      const opened = this.hostingOpenBrowser(begun.url).then(
        () => {
          sent = true;
          return new Promise<never>(() => undefined);
        },
        () => Promise.reject(new HostingError('failed', `The browser could not be opened to sign in to ${label}. Connect with an API token instead.`))
      );
      const code = await Promise.race([loopback.code, opened]);
      // The browser came back from the host: whatever happens next, it was sent there.
      sent = true;
      loopback.close();
      const auth = await begun.finish(code, signal);
      let kept: Promise<HostingConnectResult> = Promise.resolve(cancelled);
      let result: HostingSignInResult = cancelled;
      try {
        if (signal.aborted) return cancelled;
        // Checked and kept in the hosting queue, as a pasted token is: called off up to the moment it is kept, even while
        // it waits its turn behind another connection (which then finds it called off, and keeps nothing).
        const whenCancelled = new Promise<HostingFailure>((resolve) => signal.addEventListener('abort', () => resolve(cancelled), { once: true }));
        kept = this.hostingOne(() =>
          signal.aborted
            ? Promise.resolve(cancelled)
            : this.hostingKeep(provider, adapter, auth, {
                signal,
                beforeKeep: () => {
                  if (signal.aborted) return false;
                  attempt.saving = true;
                  return true;
                },
                ...(upgrade !== undefined ? { upgrade, wanted: scopes } : {}),
                features: asked.features
              })
        );
        result = await Promise.race([kept, whenCancelled]);
        return result;
      } finally {
        // A sign-in that was not kept is ended at the host (#2637), once nothing can keep it any more: never waited on.
        if (!result.ok && auth.kind === 'cloudflare-oauth') void this.hostingDiscard(provider, auth, kept, () => attempt.saving);
      }
    } catch (e) {
      if (signal.aborted || (e instanceof LoopbackError && e.reason === 'cancelled')) return cancelled;
      if (e instanceof LoopbackError) return { ok: false, code: e.reason === 'denied' ? 'auth-rejected' : 'failed', message: e.message };
      const failed = this.hostingFailed(e, []);
      // Ended before the browser went anywhere (a sign-in service unreachable or refusing, the browser not opening).
      return !sent && fallbackUrl ? { ...failed, fallbackUrl } : failed;
    } finally {
      loopback?.close();
      // Ended either way: anything the provider still has under way for it (its setup, a request) is called off too.
      // Nothing is: a sign-in being kept has been kept by now, or was called off before it could be.
      if (!attempt.saving) attempt.abort.abort();
      if (this.hostingSigningIn === attempt) this.hostingSigningIn = null;
    }
  }

  /** What a sign-in through the browser was asked for (#2637): the features, each once, and a connection to upgrade; null when it is not one. */
  private static signInAsked(request: unknown): { features: HostingSignInFeature[]; connectionId?: string } | null {
    if (request === undefined || request === null) return { features: [] };
    if (typeof request !== 'object' || Array.isArray(request)) return null;
    const r = request as Record<string, unknown>;
    if (Object.keys(r).some((k) => k !== 'features' && k !== 'connectionId')) return null;
    if (r.features !== undefined && (!Array.isArray(r.features) || r.features.length > 8 || !r.features.every(isHostingSignInFeature))) return null;
    if (r.connectionId !== undefined && (typeof r.connectionId !== 'string' || !HOSTING_CONNECTION_ID_RE.test(r.connectionId))) return null;
    const features = [...new Set((r.features as HostingSignInFeature[] | undefined) ?? [])];
    return { features, ...(r.connectionId !== undefined ? { connectionId: r.connectionId as string } : {}) };
  }

  /**
   * End a sign-in through the browser that was not kept (#2637), once `kept` has settled and the credential file holds
   * none of it: one kept after all is never revoked, and one that can't be told is left.
   */
  private async hostingDiscard(provider: HostingProviderId, auth: HostingAuth, kept: Promise<unknown>, saved: () => boolean): Promise<void> {
    await kept.catch(() => undefined);
    if (auth.kind !== 'cloudflare-oauth') return;
    // Never written (refused, called off or failed before it was saved): nothing holds it, whatever the file says now.
    if (saved()) {
      const held = await this.hostingCredentials.values().catch(() => null);
      if (!held || held.includes(auth.refreshToken) || held.includes(auth.accessToken)) return;
    }
    await this.hostingRevoke(provider, auth);
  }

  /**
   * Call off a sign-in through the browser to `provider` not yet being kept, as another change to its connections is
   * made (a token accepted, a sign-out), when it was the one under way as the change was asked for (`pending`): the
   * latest thing the author did wins, and a sign-in finishing later never brings back a connection they just removed.
   * In the hosting queue, so one being kept is kept first.
   */
  private hostingSignInSuperseded(provider: HostingProviderId, pending: { provider: HostingProviderId; abort: AbortController; saving: boolean } | null) {
    // Only the one under way when the change was asked for: one started since is newer than the change.
    const attempt = this.hostingSigningIn;
    if (attempt && attempt === pending && attempt.provider === provider && !attempt.saving) attempt.abort.abort();
  }

  /** Call off the sign-in through the browser under way, unless it is already being kept. */
  async hostingSignInCancel(): Promise<HostingCancelResult> {
    const attempt = this.hostingSigningIn;
    if (!attempt) return 'not-found';
    if (attempt.saving) return 'too-late';
    attempt.abort.abort();
    return 'requested';
  }

  /**
   * Forget the connection `connectionId` names at `provider` (left out: its latest), leaving its other accounts'
   * connections as they are (#2653). Each project keeps the site it publishes to, and the connection it names, for when
   * it is connected again; one bound to another account publishes as before. A sign-in is forgotten here first, then
   * revoked at the host: one the host could not revoke, or did not in time, is still forgotten, and the result's
   * `warning` says so.
   */
  hostingDisconnect(provider: unknown, connectionId?: unknown): Promise<HostingConnectResult> {
    const pending = this.hostingSigningIn;
    return this.hostingOne(async (): Promise<HostingConnectResult> => {
      if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
      if (!Controller.connectionIdOk(connectionId)) return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
      if (this.hostingRun?.provider === provider) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then disconnect.' };
      this.hostingSignInSuperseded(provider, pending);
      let forgotten: HostingAuth | null = null;
      let gone: string | undefined;
      try {
        const connections = (await this.hostingCredentials.list()).filter((c) => c.provider === provider);
        // None named, with several accounts connected: which one is never guessed (#2653).
        if (connectionId === undefined && connections.length > 1) return { ok: false, code: 'invalid', message: `Choose which ${HOSTING_PROVIDER_LABELS[provider]} account to disconnect.` };
        // Only this provider's: an ID of another's forgets nothing.
        gone = connectionId === undefined ? connections[0]?.id : connections.find((c) => c.id === connectionId)?.id;
        if (gone) forgotten = await this.hostingCredentials.forget(gone);
      } catch (e) {
        return { ok: false, code: 'failed', message: (e as Error).message };
      }
      // A Netlify sign-in can't be revoked by the app (Netlify has no endpoint for it, #2633): forgotten here, and the
      // author is sent to their authorized applications in Netlify to end it there.
      const netlifySignIn = forgotten?.kind === 'netlify-oauth';
      const revoked = !forgotten || forgotten.kind === 'token' || (!netlifySignIn && (await this.hostingRevoke(provider, forgotten)));
      let connections: HostingConnectionInfo[] = [];
      try {
        connections = await this.hostingCredentials.list();
      } catch {
        // Forgotten all the same: the connection is said as it would be read next.
      }
      const connection = this.hostingConnection(provider, connections);
      const forgottenId = gone ? { connectionId: gone } : {};
      if (netlifySignIn)
        return { ok: true, connection, ...forgottenId, accounts: [], warning: 'Signed out of Netlify here, but the access is still live at Netlify, which doesn’t let an app end its own. To end it, remove SiteOrigin Builder from your authorized applications in Netlify.', revokeUrl: NETLIFY_AUTHORIZED_APPS_URL };
      return { ok: true, connection, ...forgottenId, accounts: [], ...(revoked ? {} : { warning: `Signed out of ${HOSTING_PROVIDER_LABELS[provider]} here, but ${HOSTING_PROVIDER_LABELS[provider]} could not confirm the sign-in was revoked. Revoke the app’s access in your ${HOSTING_PROVIDER_LABELS[provider]} account settings.` }) };
    });
  }

  /**
   * The recent projects that publish, either way, with the connection `connectionId` names at `provider` (#3080), by
   * name, for Disconnect to name before it forgets the connection. Only what the recent projects list knows: a project
   * not opened lately is not looked for. Never a token, and never more than their names.
   */
  async hostingConnectionUsers(provider: unknown, connectionId: unknown): Promise<string[]> {
    if (!isHostingProvider(provider) || typeof connectionId !== 'string' || !HOSTING_CONNECTION_ID_RE.test(connectionId)) return [];
    const recents = await loadSettings().then((s) => s.recents, () => []);
    // Each folder resolved without blocking the main process (a recent project may be on a share that stopped
    // answering), as deployOwner resolves the open project's.
    const found = await Promise.all(
      recents.map(async (r) => {
        if (typeof r.dir !== 'string' || typeof r.name !== 'string' || !r.name) return false;
        const dir = await fs.realpath(r.dir).catch(() => null);
        // Only a folder that answers, with its deployment file in it and not a link elsewhere (a link to a share that
        // stopped answering would be followed), is read further: that read checks the path synchronously.
        const local = async (path: string, dirOk: boolean) => fs.lstat(path).then((st) => (dirOk ? st.isDirectory() : st.isFile()), () => false);
        if (!dir || !(await local(join(dir, dirname(DEPLOY_STATE_FILE)), true)) || !(await local(join(dir, DEPLOY_STATE_FILE), false))) return false;
        return publishesWith(dir, provider, connectionId, typeof r.projectId === 'string' ? r.projectId : undefined);
      })
    );
    // In the recent list's order, each name once.
    return [...new Set(recents.filter((_, i) => found[i]).map((r) => r.name))];
  }

  /** Ask `provider` to revoke the sign-in `auth`, waiting no longer than hostingRevokeTimeoutMs: whether it did. */
  private async hostingRevoke(provider: HostingProviderId, auth: HostingAuth): Promise<boolean> {
    const revoke = this.hostingProviders[provider]?.revoke;
    if (!revoke) return false;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(() => {
          abort.abort();
          resolve(false);
        }, this.hostingRevokeTimeoutMs);
      });
      return await Promise.race([revoke.call(this.hostingProviders[provider], auth, abort.signal).then(() => true), timeout]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Everything a binding names that is kept or shown, for a search for the user's tokens in it. */
  private static bindingText(b: HostingBinding): string {
    const smoke = b.receipt?.smoke?.checks.flatMap((c) => [c.path ?? '', c.answer ?? '']) ?? [];
    return [b.accountId, b.accountName ?? '', b.siteId, b.siteName, b.replaces ?? '', b.receipt?.url ?? '', b.receipt?.deployId ?? '', b.receipt?.envDeployId ?? '', ...smoke, ...(b.server ? [b.server.host, b.server.username, b.server.folder, b.server.publicUrl] : []), ...(b.app ? [b.app.root, b.app.startupFile] : []), ...Object.values(b.replacedDns ?? {}).flatMap((e) => e.records.map((r) => r.content))].join('\n');
  }

  /** A target's key among those made from this app. */
  private static targetKey(t: { provider: HostingProviderId; accountId: string; kind: HostingTargetKind; siteId: string }): string {
    return JSON.stringify([t.provider, t.accountId, t.kind, t.siteId]);
  }

  /**
   * What `target` serves now, as its host says (#2656), with only what is safe to keep and show: a deployment name with
   * none of `secrets` in it, a time, and a public HTTPS address (without a query or fragment). A failure when the host
   * could not say: nothing is published, or chosen, over a deployment that could not be seen.
   */
  private async hostingLive(adapter: HostingProviderAdapter, token: string, target: EnvTarget, secrets: readonly string[], signal?: AbortSignal): Promise<{ ok: true; live: HostingLiveDeployment | null } | HostingFailure> {
    const unread: HostingFailure = { ok: false, code: 'failed', message: 'The host did not say what the site serves now, so nothing was changed. Try again.' };
    if (typeof adapter.liveDeployment !== 'function') return unread;
    let got: HostingLiveDeployment | null;
    try {
      got = await adapter.liveDeployment(token, target, signal);
    } catch (e) {
      const failed = this.hostingFailed(e, secrets);
      return failed.code === 'failed' && !(e instanceof HostingError) ? unread : failed;
    }
    if (got === null) return { ok: true, live: null };
    if (!got || typeof got !== 'object' || !opaqueOk(got.deployId)) return unread;
    const at = typeof got.deployedAt === 'string' && got.deployedAt.length <= 40 && !Number.isNaN(Date.parse(got.deployedAt)) ? new Date(got.deployedAt).toISOString() : null;
    let url: string | null = null;
    if (typeof got.url === 'string') {
      try {
        const u = new URL(got.url);
        u.search = '';
        u.hash = '';
        url = publicHttpsUrl(u.href) ? u.href : null;
      } catch {
        url = null;
      }
    }
    if (holdsSecretValue(`${got.deployId}\n${url ?? ''}`, secrets)) return unread;
    return { ok: true, live: { deployId: got.deployId, deployedAt: at, url } };
  }

  /** The author asked about a target serving a deployment this project did not put there (#2656), in the app's words. */
  private static liveAsked(code: HostingLiveFailure['code'], siteName: string, live: HostingLiveDeployment): HostingLiveFailure {
    const where = live.url ? ` at ${live.url}` : '';
    const when = live.deployedAt ? `, last deployed ${live.deployedAt.slice(0, 10)} at ${live.deployedAt.slice(11, 16)} UTC` : '';
    const message =
      code === 'live-elsewhere'
        ? `${siteName} already has a live site${where}${when}, which wasn’t published from this project. Publishing from here will replace it.`
        : `${siteName} has changed at the host since this project last published it: it now serves a version${where}${when} that wasn’t published from here, from another publish or a rollback at the host. Publishing will replace it.`;
    return { ok: false, code, message, siteName, live };
  }

  /**
   * The adapter, and a token good for `minValidMs` more (renewed first when it would expire sooner), of the connection
   * `connectionId` names at `provider`, or with none named, the provider's latest; or why there is none.
   */
  private async hostingAccess(provider: unknown, opts: { connectionId?: string; minValidMs?: number; chosen?: boolean; need?: HostingSignInFeature } = {}): Promise<{ adapter: NonNullable<HostingProviders[HostingProviderId]>; token: string; connectionId: string; secrets: string[]; lacks(feature: HostingSignInFeature): HostingFailure | null } | HostingFailure> {
    if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
    const adapter = this.hostingProviders[provider];
    if (!adapter) return { ok: false, code: 'unavailable', message: 'Publishing to that host is not available yet.' };
    try {
      const mine = opts.connectionId === undefined ? (await this.hostingCredentials.list()).filter((c) => c.provider === provider) : [];
      // None named, with several accounts connected: which one is never guessed (#2653).
      if (mine.length > 1) return { ok: false, code: 'invalid', message: `Choose which ${HOSTING_PROVIDER_LABELS[provider]} account first.` };
      const connectionId = opts.connectionId ?? mine[0]?.id;
      if (!connectionId) return { ok: false, code: 'not-connected', message: 'Connect to the host first.' };
      const access = await this.hostingCredentials.access(connectionId, { provider, ...(opts.minValidMs !== undefined ? { minValidMs: opts.minValidMs } : {}) });
      // `chosen`: the account chosen in the host's controls, rather than the one a project's target names.
      if (!access.ok)
        return access.code === 'not-connected' && opts.connectionId
          ? { ok: false, code: 'not-connected', message: opts.chosen ? `That ${HOSTING_PROVIDER_LABELS[provider]} account is no longer connected. Choose another, or connect it again.` : `The ${HOSTING_PROVIDER_LABELS[provider]} account this project publishes with is no longer connected. Choose a connected account, then choose the site again.` }
          : access;
      // A sign-in with scopes (#2637): its calls run with its grant, so what it lacks is said in its terms; what `need`
      // asks of it is checked first, so nothing is asked of the host that the sign-in does not allow.
      const grant = access.method === 'oauth' && adapter.grants ? grantOf(adapter.grants, connectionId, access.scopes ?? []) : undefined;
      /** What the sign-in lacks for `feature`, as the editor is told it: null when it allows it, or is no sign-in with scopes. */
      const lacks = (feature: HostingSignInFeature): HostingFailure | null => {
        const lacking = grant?.lacking(feature) ?? [];
        return grant && lacking.length ? Controller.permissionFailure({ feature, permissions: grant.names(lacking), connectionId }, Controller.permissionMessage(provider, feature, grant.names(lacking))) : null;
      };
      const lacking = opts.need ? lacks(opts.need) : null;
      if (lacking) return lacking;
      // Every saved secret, not only this token, is kept out of what the host's answers carry to the editor. A sign-in's
      // token the host refuses asks the author to sign in again, not for a new token (#2633).
      return { adapter: access.method === 'oauth' ? signedInAdapter(adapter, grant) : adapter, token: access.token, connectionId, secrets: [...new Set([access.token, ...(await this.hostingCredentials.values())])], lacks };
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
  }

  /** The accounts the connection `connectionId` names at `provider` (left out: its latest) reaches, every one of them, and their sites. */
  async hostingListSites(provider: unknown, connectionId?: unknown): Promise<HostingSitesResult> {
    if (!Controller.connectionIdOk(connectionId)) return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
    const access = await this.hostingAccess(provider, connectionId === undefined ? {} : { connectionId, chosen: true });
    if ('ok' in access) return access;
    try {
      const listed = await access.adapter.listSites(access.token);
      const sites = (Array.isArray(listed?.sites) ? listed.sites : []).map((site) => this.shownSite(access.adapter.id, site, access.secrets)).filter((site): site is HostingSite => !!site);
      // What the sign-in lacks for each kind (#2637), so a kind it may not use is told from one the account's role refuses.
      const permissions = HOSTING_PROVIDER_KINDS[access.adapter.id].flatMap((k) => {
        const feature = Controller.kindFeature(k);
        const need = feature ? access.lacks(feature)?.permission : undefined;
        return need ? [need] : [];
      });
      return { ok: true, connectionId: access.connectionId, accounts: this.shownAccounts(access.adapter.id, listed?.accounts, access.secrets), sites, ...this.shownUser(listed?.user, access.secrets), ...(listed?.partial === true ? { partial: true as const } : {}), ...(permissions.length ? { permissions } : {}) };
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
  }

  /**
   * Make a target of `kind` named `name` in account `accountId` at `provider`, or with no name (empty or left out), one
   * the provider names itself; a kind need not be named at a provider with one kind alone, Netlify's and Vercel's
   * sites. Made with the connection `connectionId` names (left out: the provider's latest). It becomes no project's
   * target until one chooses it.
   */
  async hostingCreateSite(provider: unknown, accountId: unknown, name: unknown, kind?: unknown, connectionId?: unknown): Promise<HostingSiteResult> {
    if (!Controller.connectionIdOk(connectionId)) return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
    const access = await this.hostingAccess(provider, connectionId === undefined ? {} : { connectionId, chosen: true });
    if ('ok' in access) return access;
    const p = provider as HostingProviderId;
    const siteName = typeof name === 'string' ? name.trim() : '';
    if (!opaqueOk(accountId) || (name !== undefined && typeof name !== 'string') || (siteName !== '' && !opaqueOk(siteName)) || siteName.length > 100)
      return { ok: false, code: 'invalid', message: 'Give the site a name of up to 100 characters, on one line.' };
    // Named, unless the provider has one kind of target alone: a Cloudflare Pages project and a Worker are not interchangeable.
    const k = kind === undefined && HOSTING_PROVIDER_KINDS[p].length === 1 ? HOSTING_PROVIDER_KINDS[p][0] : kind;
    if (!isHostingTargetKind(k) || !HOSTING_PROVIDER_KINDS[p].includes(k)) return { ok: false, code: 'invalid', message: 'That is not a kind of site this host has.' };
    if (!this.hostingCapabilities(p).targets[k]) return { ok: false, code: 'unsupported-target', message: `The app cannot publish to a ${hostingKindNoun(k)} at this host yet.` };
    // A sign-in that does not allow this kind (#2637) makes nothing: the author is told what to allow.
    const feature = Controller.kindFeature(k);
    const lacking = feature ? access.lacks(feature) : null;
    if (lacking) return lacking;
    // The project it is made from, as it was asked: one opened meanwhile is not given it.
    const asking = this.session;
    try {
      const site = this.shownSite(p, await access.adapter.createSite(access.token, siteName ? { accountId, name: siteName, kind: k } : { accountId, kind: k }), access.secrets);
      if (!site || site.kind !== k) return { ok: false, code: 'failed', message: 'The host made the site, but its reply could not be read. Choose it from the host’s sites.' };
      // What it serves as it is made (a Worker's placeholder) is the app's own: choosing it asks nothing while it still
      // serves just that (#2656). Not known, it is asked about as any site is.
      const made = asking;
      if (made && this.session === made) {
        const read = await this.hostingLive(access.adapter, access.token, { accountId: site.accountId, kind: site.kind, siteId: site.id }, access.secrets);
        if (!('code' in read)) this.hostingMade.set(Controller.targetKey({ provider: p, accountId: site.accountId, kind: site.kind, siteId: site.id }), { projectId: made.state.manifest.projectId, deployId: read.live?.deployId ?? null });
      }
      return { ok: true, connectionId: access.connectionId, site };
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
  }

  /**
   * Where the open project publishes its website straight to a host the way `mode` says (left out: the way Site
   * settings › Deployment has it), and the last receipt there: null when it has no target for that way here. A static
   * site's target and a full site's are kept apart (#2530).
   */
  async hostingBinding(mode?: unknown): Promise<{ ok: true; binding: HostingBinding | null } | HostingFailure> {
    const s = this.session;
    if (!s) return { ok: false, code: 'closed', message: 'No project open.' };
    if (mode !== undefined && !isHostingPublishMode(mode)) return { ok: false, code: 'invalid', message: 'Choose whether to publish a static site or a site with a server.' };
    try {
      const binding = await readDeployBinding(s.dir, this.deployOwner(s), mode ?? (runsOnNode(s.state.site) ? 'full' : 'static'));
      // The file can be edited by hand: a target naming a token is never sent to the editor.
      if (binding && holdsSecretValue(Controller.bindingText(binding), await this.hostingSecretValues()))
        return { ok: false, code: 'failed', message: 'Where this project publishes to holds an API token, so it was not used. Choose its site again.' };
      return { ok: true, binding };
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
  }

  /**
   * The address visitors reach the open project's bound target at (#2640), read from the host without building or
   * publishing: its custom domain when one is verified and serving HTTPS, else its subdomain at the host; null when the
   * host has no address for it yet. A host that does not say is a failure, never an absent address.
   */
  async hostingProductionUrl(signal?: AbortSignal, bindingId?: unknown): Promise<HostingProductionUrlResult> {
    const s = this.session;
    const bound = await this.hostingBinding();
    if (!bound.ok) return bound;
    const binding = bound.binding;
    if (!s || !binding) return { ok: false, code: 'not-bound', message: 'Choose the site this project publishes to first.' };
    // Asked about a target the editor shows (#2641): one changed under it is not answered for.
    if (bindingId !== undefined && binding.id !== bindingId) return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    // Never hand back a stale live address while a domain is being added or removed at the host.
    const owner = this.deployOwner(s);
    if ([...this.hostingDomainWrites].some((w) => w.owner.projectId === owner.projectId && w.owner.dir === owner.dir)) {
      return { ok: false, code: 'busy', message: 'A domain is being changed at the host. Try again once it is done.' };
    }
    // A web server folder is reached at the Public URL the author gave for it (#2659).
    if (binding.server) return { ok: true, url: siteAddress(binding.server.publicUrl) };
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId });
    if ('ok' in access) return access;
    if (!access.adapter.readProductionUrl) return { ok: false, code: 'unavailable', message: 'The app cannot ask this host for the site’s address yet.' };
    let url: string | null;
    try {
      url = await this.readHostAddress(access.adapter, access.token, binding, access.secrets, signal);
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
    // Answered for the target as it was asked: another project, or another site chosen meanwhile, is not given it.
    const now = await this.hostingBinding();
    if (this.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    if (!now.ok) return now;
    if (!now.binding || now.binding.id !== binding.id || !sameHostingTarget(now.binding, binding)) return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    return { ok: true, url };
  }

  /**
   * Who the live address of the open project's target is open to (#2815), for the way `mode` publishes, asked about
   * the target `bindingId` the editor shows. A host that cannot say is `unknown`.
   */
  async hostingVisitorAccess(mode: unknown, bindingId: unknown): Promise<HostingVisitorAccessResult> {
    if (!isHostingPublishMode(mode) || typeof bindingId !== 'string') return { ok: false, code: 'invalid', message: 'That is not a site this project publishes to.' };
    const bound = await this.hostingBinding(mode);
    if (!bound.ok) return bound;
    const binding = bound.binding;
    if (!binding || binding.id !== bindingId) return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    // A web server folder is open to whoever the author's server lets in (#2659).
    if (binding.server || !this.hostingProviders[binding.provider]?.visitorAccess) return { ok: true, access: 'unknown' };
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId });
    if ('ok' in access) return access;
    if (!access.adapter.visitorAccess) return { ok: true, access: 'unknown' };
    try {
      // Read only: who can see it is changed at the host (the dialog links to where), never from here. The adapter's
      // own time limit says it ran out rather than that it was called off.
      return { ok: true, access: visitorAccessOf(await access.adapter.visitorAccess(access.token, { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId })) };
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
  }

  /**
   * What `adapter` says `binding`'s target is served at, as a public address holding none of `secrets`, or null when it
   * has none. Throws when the host does not say, within ADDRESS_MS.
   */
  private async readHostAddress(adapter: NonNullable<HostingProviders[HostingProviderId]>, token: string, binding: Pick<HostingBinding, 'accountId' | 'kind' | 'siteId'>, secrets: readonly string[], signal?: AbortSignal): Promise<string | null> {
    const limit = AbortSignal.timeout(ADDRESS_MS);
    let said: string | null | undefined;
    try {
      said = await adapter.readProductionUrl?.(token, { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId }, signal ? AbortSignal.any([signal, limit]) : limit);
    } catch (e) {
      // Out of time is the host not answering, not something called off.
      if (!limit.aborted || signal?.aborted) throw e;
      const slow = new HostingError('failed', 'The host took too long to say where the site is served. Try again in a few minutes.');
      throw e instanceof UnconfirmedAddressError ? new UnconfirmedAddressError(slow, e.hostUrl) : slow;
    }
    if (said === null || said === undefined) return null;
    const url = siteAddress(said);
    if (!url || holdsSecretValue(url, secrets)) throw new HostingError('failed', 'The host’s answer about the site’s address could not be read. Try again.');
    return url;
  }

  /**
   * Choose the site the open project publishes to the way it names, and with which connection (null: none, for either
   * way): the one the sites were listed with (`connectionId`), or with none named, the provider's latest. Only that way's
   * target changes: the other way's is kept as it is (#2530), so a Cloudflare Pages project chosen for the static site
   * and a Worker chosen for the full site are both there when the author switches between them. The same site again,
   * the same kind, way and connection, keeps what is known of it, its name refreshed; another, the same site for the
   * other way of publishing, or the same site with another account's connection, starts afresh, under a new binding, so
   * a publish under way never records onto it and a full site never goes to a target the author chose for a static one.
   */
  async hostingSetBinding(target: unknown, options?: unknown): Promise<HostingBindingResult> {
    const s = this.session;
    const o = (options && typeof options === 'object' ? options : {}) as { replaceLive?: unknown };
    if (o.replaceLive !== undefined && !opaqueOk(o.replaceLive)) return { ok: false, code: 'invalid', message: 'That is not a deployment at the host.' };
    const blocked = await this.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (this.hostingRun || this.settingEnv(s)) return { ok: false, code: 'busy', message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.' };
    const t = target as Partial<HostingBinding> | null;
    if (t !== null && (!t || !isHostingProvider(t.provider) || !opaqueOk(t.accountId) || (t.accountName !== undefined && !opaqueOk(t.accountName)) || !opaqueOk(t.siteId) || !opaqueOk(t.siteName) || !isHostingTargetKind(t.kind) || !isHostingPublishMode(t.mode) || (t.connectionId !== undefined && (typeof t.connectionId !== 'string' || !HOSTING_CONNECTION_ID_RE.test(t.connectionId)))))
      return { ok: false, code: 'invalid', message: 'That is not a site the project can publish to.' };
    if (t && !HOSTING_PROVIDER_KINDS[t.provider!].includes(t.kind!)) return { ok: false, code: 'invalid', message: 'That is not a kind of site this host has.' };
    // A web server folder is chosen with its server, folder and password (hostingSetWebServer, #2659).
    if (t?.provider === 'web-server') return { ok: false, code: 'invalid', message: 'Enter the web server’s address, folder and password to publish there.' };
    if (t && !HOSTING_KIND_MODES[t.kind!].includes(t.mode!))
      return { ok: false, code: 'unsupported-target', message: t.mode === 'full' ? `A ${hostingKindNoun(t.kind!)} takes a static site only. Choose a target for the site with a server.` : `A ${hostingKindNoun(t.kind!)} takes a site with a server only. Choose a target for the static site.` };
    // The project keeps the target: none of it may be a token, as it is or as an address spells it.
    let tokens: string[];
    let connectionId: string | undefined;
    try {
      tokens = await this.hostingSecretValues();
      // The connection it publishes with: one of this provider's, as connected now.
      if (t) {
        const connections = (await this.hostingCredentials.list()).filter((c) => c.provider === t.provider);
        // Left out only while the provider has one connection: with several, the one the sites were listed with is named.
        if (t.connectionId === undefined && connections.length > 1) return { ok: false, code: 'invalid', message: 'Choose the site again from the host’s list.' };
        connectionId = t.connectionId === undefined ? latestConnection(t.provider!, connections)?.id : connections.find((c) => c.id === t.connectionId)?.id;
      }
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (t && !connectionId) return { ok: false, code: 'not-connected', message: t.connectionId === undefined ? 'Connect to the host first.' : 'That account is no longer connected to the host. Choose the site again from the host’s list.' };
    if (t && holdsSecretValue(`${t.accountId}\n${t.accountName ?? ''}\n${t.siteId}\n${t.siteName}`, tokens)) return { ok: false, code: 'invalid', message: 'The site’s name or ID holds an API token. Choose the site from the host’s list.' };
    const owner = this.deployOwner(s);
    // The same target as now, the same way and connection: kept as it is, and asked about at the next publish, if it changed.
    const sameAs = (b: HostingBinding | null): boolean => !!b && !!t && b.provider === t.provider && b.connectionId === connectionId && b.accountId === t.accountId && b.kind === t.kind && b.siteId === t.siteId && b.mode === t.mode;
    /** What a new target serves, which the author agreed to replace (or is this project's own): null when nothing. */
    let replaces: string | null = null;
    /** Whether what it serves was asked of its host: a target chosen again as it is asks nothing. */
    let looked = false;
    /** The handover note's record of where the site is published, when that made the target this project's own (#3070). */
    let handedOverAs: string | null = null;
    if (t) {
      // Both ways of publishing's targets (#2530): the same site may be the other way's, published to from here.
      const both = await readDeployBindingsToReplace(s.dir, owner).catch((): HostingBindings => ({ static: null, full: null }));
      const before = both[t.mode!];
      if (!sameAs(before)) {
        looked = true;
        // What it serves now, asked of its host before it is chosen (#2656): a site that holds something this project
        // did not put there is chosen only once the author agrees to replace it.
        const access = await this.hostingAccess(t.provider, { connectionId });
        if ('ok' in access) return access;
        const read = await this.hostingLive(access.adapter, access.token, { accountId: t.accountId!, kind: t.kind!, siteId: t.siteId! }, access.secrets);
        if ('code' in read) return read;
        if (this.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
        const live = read.live;
        // Its own: what this project last published there (the same site, chosen again or the other way), or agreed to
        // replace as it chose it, or what the site was made with from this app.
        const here = [both.static, both.full].filter((b): b is HostingBinding => !!b && b.provider === t.provider && b.accountId === t.accountId && b.kind === t.kind && b.siteId === t.siteId);
        const made = this.hostingMade.get(Controller.targetKey({ provider: t.provider!, accountId: t.accountId!, kind: t.kind!, siteId: t.siteId! }));
        const own = !live || here.some((b) => ownDeployIds(b).includes(live.deployId)) || (made?.projectId === owner.projectId && made.deployId === live.deployId);
        if (!own && o.replaceLive !== live.deployId) {
          // Or what the handover note says the project last published there (#3070): this website, handed on without
          // the deploy record, which stays with the folder it was written in. Chosen without asking.
          handedOverAs = Controller.handedOverLive(s, t as HostingBinding, live.deployId);
          if (handedOverAs === null) return Controller.liveAsked('live-elsewhere', t.siteName!, live);
        }
        replaces = live?.deployId ?? null;
      }
    }
    let next: HostingBinding | null = null;
    let failed = false;
    let busy = false;
    /** The web server targets this change lets go of, whose credentials go with them (#2659). */
    let dropped: HostingBinding[] = [];
    const wrote = await this.writeFence(s)(async () => {
      // A publish that began meanwhile keeps the target it was started for, and a variable being set the target it is set on.
      if (this.hostingRun || this.settingEnv(s)) return void (busy = true);
      // Read once, and written back with only this way's target changed: the other way's stays as it is.
      const all = t ? await readDeployBindingsToReplace(s.dir, owner) : null;
      const before = all ?? (await readDeployBindingsToReplace(s.dir, owner).catch((): HostingBindings => ({ static: null, full: null })));
      const old = t && all ? all[t.mode!] : null;
      if (t) {
        const same = old && sameAs(old) ? old : null;
        // Changed meanwhile from the target it was chosen again as, so never looked at: chosen again, it is asked about.
        if (!same && !looked) return void (busy = true);
        // Chosen as the site the handover note names, which changed meanwhile: chosen again, it is asked about afresh.
        if (handedOverAs !== null && JSON.stringify(handoverPublicationOf(s.state.handover?.published)) !== handedOverAs) return void (busy = true);
        // A receipt edited by hand to name a token is not kept, nor sent.
        const receipt = same?.receipt && holdsSecretValue(`${same.receipt.url}\n${same.receipt.deployId}\n${same.receipt.envDeployId ?? ''}`, tokens) ? null : (old?.receipt ?? null);
        next = same
          ? { ...withoutAccountName(same), siteName: t.siteName!, ...(t.accountName && t.accountName !== t.accountId ? { accountName: t.accountName } : same.accountName && !holdsSecretValue(same.accountName, tokens) ? { accountName: same.accountName } : {}), receipt, replaces: same.replaces !== null && holdsSecretValue(same.replaces, tokens) ? null : same.replaces }
          : { id: `hb_${randomBytes(12).toString('hex')}`, connectionId: connectionId!, provider: t.provider!, accountId: t.accountId!, ...(t.accountName && t.accountName !== t.accountId ? { accountName: t.accountName } : {}), kind: t.kind!, siteId: t.siteId!, siteName: t.siteName!, mode: t.mode!, receipt: null, replaces };
      }
      const written: HostingBindings = t && all ? { ...all, [t.mode!]: next } : { static: null, full: null };
      await writeDeployBindings(s.dir, owner, written);
      dropped = [before.static, before.full].filter((b): b is HostingBinding => !!b?.server && b.id !== written.static?.id && b.id !== written.full?.id);
    }).catch(() => ((failed = true), false));
    if (!wrote) return failed ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' } : { ok: false, code: 'read-only', message: READ_ONLY };
    if (busy) return { ok: false, code: 'busy', message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.' };
    for (const b of dropped) await this.webServerCredentials.forget(b.id, owner).catch(() => undefined);
    await this.refreshPublishing(s);
    return { ok: true, binding: next };
  }

  /**
   * Whether `t`, serving `deployId`, is where the open project's handover note says it was published (#2655), still
   * serving a deployment the project put live there (#3070): the host's own ID for it, which no other site serves. The note's record as it is (to check it is unchanged when the target is saved), or null: another site, or
   * one published to since, is asked about as any is.
   */
  private static handedOverLive(s: ProjectSession, t: Pick<HostingBinding, 'provider' | 'kind' | 'siteName'>, deployId: string): string | null {
    const published = handoverPublicationOf(s.state.handover?.published);
    if (!published?.deployIds || published.provider !== t.provider || published.kind !== t.kind || published.siteName !== t.siteName || !published.deployIds.includes(deployId)) return null;
    return JSON.stringify(published);
  }

  /** Whether two web server folders sign in as the same user on the same server, whatever the protocol, port or way of signing in (#3294). */
  private static webServerSameLogin(a: Pick<WebServerFolder, 'host' | 'username'>, b: Pick<WebServerFolder, 'host' | 'username'>): boolean {
    return a.host === b.host && a.username === b.username;
  }

  /**
   * The password or key kept for signing in as `server` says, when none is given: the one kept for `own` (this way of
   * publishing's target) for the same user signing in the same way, at any protocol or port (#3294); else the one kept
   * for `other` (the other way's, #3339), for the very same sign-in alone: its protocol, host, port, user and how. With
   * the target it is kept for.
   */
  private async webServerKeptCredential(
    s: ProjectSession,
    own: HostingBinding | null,
    other: HostingBinding | null,
    server: Pick<WebServerFolder, 'protocol' | 'host' | 'port' | 'username' | 'auth'>
  ): Promise<{ credential: WebServerCredential; from: HostingBinding } | null> {
    for (const b of [own, other]) {
      if (!b?.server || !Controller.webServerSameLogin(b.server, server) || b.server.auth !== server.auth) continue;
      if (b === other && Controller.webServerEndpoint(b.server) !== Controller.webServerEndpoint(server)) continue;
      const credential = await this.webServerCredentials.resolve(b.id, this.webServerOwner(s, b.server)).catch(() => null);
      if (credential) return { credential, from: b };
    }
    return null;
  }

  /** Who a web server folder's credential is kept for: the project in its folder, and the server account and folder. */
  private webServerOwner(s: ProjectSession, server: WebServerFolder): WebServerCredentialOwner {
    const owner = this.deployOwner(s);
    return { projectId: owner.projectId, dir: owner.dir, account: webServerAccountId(server), folder: server.folder };
  }

  /**
   * Choose a folder on the author's own web server as where the open project's static site is published (#2659), or a
   * Node.js app already set up there in cPanel's Setup Node.js App as where its full site is (#3339): its server, how it
   * is reached, the folder (an app's, as the connection sees it, and as cPanel names it), and the Public URL visitors
   * reach it at, with the password or private key to sign in with. Each way of publishing keeps its own target. The credential is kept for this target alone, in the user's own file, and never sent back. The same
   * server, user, folder and address again keeps the target as it is, with its receipt, and takes a new password only
   * when one is given: over SFTP or FTPS, at any port, with a password or a key, since those change only how Builder
   * signs in (#3294). The identity the author accepted is kept only on the same protocol and port. Another folder on
   * the same server keeps that identity, and, given no password, the one kept for the target it replaces. Test and connect (#3161): nothing is saved until
   * it signs in, finds the folder (made only when `makeFolder` says so) and puts a file there and deletes it again
   * (testWebServer). A server whose identity the author hasn't accepted answers `untrusted-server` first, before the
   * password is sent: saving again with that very fingerprint accepts it. A website already in the folder is saved
   * with, and asked about at the first publish.
   */
  hostingSetWebServer(request: unknown): Promise<WebServerBindingResult> {
    // One save at a time, so a save that fails puts back only the password it replaced, never a later save's. For the
    // project open as it was asked: one opened while it waited is never given another project's server.
    const asked = this.session;
    const abort = new AbortController();
    this.webServerSaves.add(abort);
    const closed: HostingFailure = { ok: false, code: 'closed', message: 'No project open.' };
    return this.hostingOne(() => (this.session === asked && !abort.signal.aborted ? this.hostingSetWebServerNow(request, abort.signal) : Promise.resolve<WebServerBindingResult>(closed))).finally(() => this.webServerSaves.delete(abort));
  }

  private async hostingSetWebServerNow(request: unknown, signal: AbortSignal): Promise<WebServerBindingResult> {
    const s = this.session;
    const blocked = await this.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (this.hostingRun || this.settingEnv(s)) return { ok: false, code: 'busy', message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.' };
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof WebServerBindingRequest, unknown>>;
    const invalid = (message: string): HostingFailure => ({ ok: false, code: 'invalid', message });
    if (!isHostingPublishMode(r.mode)) return invalid('Choose whether the web server takes the static site or the site with a server.');
    const mode = r.mode;
    const otherMode: HostingPublishMode = mode === 'full' ? 'static' : 'full';
    // A full site goes to a Node.js app the author already set up in cPanel's Setup Node.js App (#3339).
    const full = mode === 'full';
    const conn = Controller.webServerConnection(r);
    if (!conn.ok) return conn;
    const { protocol, host, port, username, auth, given } = conn;
    const folder = webServerFolder(r.folder);
    if (!folder) return invalid(full ? 'Enter the app’s folder, such as apps/mysite, without “..”.' : 'Enter the folder the website is served from, such as public_html, without “..”.');
    // The app's folder as cPanel names it, which an FTP account limited to it may see as another (shared/web-server-app.ts).
    const appRoot = full ? webServerAppRoot(r.appRoot) : null;
    if (full && !appRoot) return invalid('Enter the app’s folder as cPanel’s Setup Node.js App names it (its Application root), such as apps/mysite: a folder inside your home folder, without “..”.');
    // cPanel makes an app's folder as it sets the app up: one that isn't there is no app.
    if (full && r.makeFolder === true) return invalid('Set the app up in cPanel’s Setup Node.js App first: it makes the app’s folder.');
    const address = webServerPublicUrl(r.publicUrl);
    if (!address) return invalid(full ? 'Enter the address visitors reach the app at, starting with https://.' : 'Enter the address visitors reach that folder at, starting with https://.');
    if (full && !webServerAppAddress(address)) return invalid('Enter the address the app is reached at as cPanel’s Setup Node.js App shows it: https://, its domain and the path it is mounted at, with no port.');
    const server: WebServerFolder = { protocol, host, port, username, folder, publicUrl: address, auth, trustedFingerprint: null };
    // What a full site's target keeps of its app: Builder's build always starts from the same file, and needs the same Node.js.
    // Who sets it up is what Test and connect finds the server can run (#3343).
    const nodeApp: WebServerNodeApp | null = appRoot ? { root: appRoot, startupFile: WEB_SERVER_STARTUP_FILE, minNode: NODE_SERVER_MIN_VERSION, manualSetup: null, nodeUnavailable: null } : null;
    const target = { provider: 'web-server' as const, accountId: webServerAccountId(server), kind: nodeApp ? ('app' as const) : ('folder' as const), siteId: nodeApp?.root ?? folder, siteName: webServerSiteName(server), mode };
    if (!opaqueOk(target.accountId) || !opaqueOk(target.siteId) || !opaqueOk(target.siteName)) return invalid('The server’s address, user name or folder is too long.');
    let secrets: string[];
    try {
      secrets = await this.hostingSecretValues();
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    // The project keeps the target: none of it may be a saved token or password, nor this one.
    const shown = `${host}\n${username}\n${folder}\n${appRoot ?? ''}\n${address}`;
    if (holdsSecretValue(shown, [...secrets, ...(given ? Object.values(given) : [])])) return invalid('The server’s address, user name, folder or Public URL holds a password or token. Check what was typed in each box.');
    const owner = this.deployOwner(s);
    const credOwner = this.webServerOwner(s, server);
    const before = await readDeployBindingsToReplace(s.dir, owner).catch((): HostingBindings => ({ static: null, full: null }));
    // This way of publishing's web server target, which the save replaces.
    const was = before[mode]?.server ? before[mode] : null;
    // The other way's, on the same server: its password and the identity accepted there are offered to this one too.
    const kin = before[otherMode]?.server ? before[otherMode] : null;
    // The same user on the same server (#3294): over SFTP or FTPS, at any port, it is the account its password is for.
    const sameLogin = !!was && Controller.webServerSameLogin(was.server!, server);
    // The same site: that account's folder (an app's, by its folder as cPanel names it too), at the same address. How
    // Builder signs in to it (protocol, port, password or key) is not the site, so changing it keeps the target, and the
    // receipt of what is live there.
    const same = sameLogin && was!.siteId === target.siteId && was!.server!.folder === folder && was!.server!.publicUrl === address;
    // The same server (protocol, host and port): the identity the author accepted there holds for any folder on it.
    const onServer = (b: HostingBinding | null) => !!b && b.server!.protocol === protocol && b.server!.host === host && b.server!.port === port;
    const id = same ? was!.id : `hb_${randomBytes(12).toString('hex')}`;
    const wasOwner = was ? this.webServerOwner(s, was.server!) : null;
    // Given none, the password or key kept for this way's target, else the other way's for the very same sign-in.
    const kept = given ? null : await this.webServerKeptCredential(s, was, kin, server);
    const credential = given ?? kept?.credential ?? null;
    // Kept for another target than this one: kept for this one too once it is saved.
    const borrowed = !!kept && kept.from !== was;
    if (!credential) return invalid(r.auth === 'key' ? 'Paste the private key to sign in with.' : 'Enter the password to sign in with.');
    // The identity to sign in with: one this very server showed a browse or a save from this project, which the author
    // then accepted (#2660, #3161), else the one accepted for a target on the same server. Any other fingerprint is
    // not taken: the server is asked again, and what it shows is what the author accepts.
    const endpoint = Controller.webServerEndpoint(server);
    const pinned = onServer(was) ? was!.server!.trustedFingerprint : onServer(kin) ? kin!.server!.trustedFingerprint : null;
    const asked = typeof r.trustedFingerprint === 'string' && WEB_SERVER_FINGERPRINT_RE.test(r.trustedFingerprint) ? r.trustedFingerprint : null;
    const shownHere = [this.webServerBrowseShown.get(endpoint), this.webServerBrowseTrust.get(endpoint)].some((x) => x?.s === s && x.fingerprint === asked);
    const browsed = asked && asked !== pinned && shownHere ? asked : null;
    const fingerprint = browsed ?? pinned;
    // Test and connect (#3161): signed in, the folder found and a file put there and taken away, before anything is kept.
    const tested = webServerTarget({ ...server, trustedFingerprint: fingerprint }, credential);
    const testSecrets = [...secrets, ...credentialSecrets(tested)];
    const closed: HostingFailure = { ok: false, code: 'closed', message: 'No project open.' };
    if (signal.aborted || this.closing || this.session !== s) return closed;
    let found: string[];
    let hostReport: WebServerHostReport;
    // Until what it found is kept (#3343): a full site's publish started meanwhile could go to a server found to run no apps.
    if (full) this.webServerTestingFull.set(s, (this.webServerTestingFull.get(s) ?? 0) + 1);
    try {
      try {
        ({ found, host: hostReport } = await testWebServer(tested, this.webServerConnect, signal, {
          owner: s.state.manifest.projectId,
          makeFolder: !full && r.makeFolder === true,
          app: full,
          // An app's folder that isn't there yet is the first publish's to make, where the server can set the app up (#3341).
          ...(nodeApp ? { nodeApp: nodeAppWanted(nodeApp.root, address) ?? undefined } : {}),
          log: openWebServerLog(this.webServerLog, 'Test and connect', tested),
          builder: app.getVersion()
        }));
      } catch (e) {
        if (signal.aborted || this.closing || this.session !== s) return closed;
        // No app's folder, on a server found to run no Node.js apps: said as that, which is why there is none (#3343).
        if (e instanceof NodeAppsUnavailableError) return await this.webServerNodeRefused(s, owner, server, e.host, signal);
        if (e instanceof WebServerError && e.code === 'untrusted-server' && e.identity) {
          const identity: WebServerIdentityShown = { kind: e.identity.kind, fingerprint: e.identity.fingerprint, changed: e.identity.changed, ...(e.identity.reason ? { reason: e.identity.reason.slice(0, 80) } : {}) };
          // What the server shows now is what may be accepted; an identity accepted before for it no longer holds.
          this.webServerBrowseShown.set(endpoint, { s, fingerprint: identity.fingerprint });
          if (this.webServerBrowseTrust.get(endpoint)?.fingerprint !== identity.fingerprint) this.webServerBrowseTrust.delete(endpoint);
          return { ok: false, code: 'untrusted-server', message: reasonOf(e, testSecrets), identity };
        }
        // A message of the app's own, with the server's reply last and already cut short: room for a long folder's name too.
        const message = reasonOf(e, testSecrets, 2500);
        if (e instanceof MissingFolderError) return { ok: false, code: 'not-found', message, canMakeFolder: true };
        if (e instanceof HostingError) return { ok: false, code: e.code, message };
        return { ok: false, code: 'failed', message: 'The web server could not be reached.' };
      }
      if (signal.aborted || this.closing || this.session !== s) return closed;
      // A site with a server never goes to a server found to run no Node.js apps (#3343): said with why.
      if (full && hostReport.status === 'unavailable') return await this.webServerNodeRefused(s, owner, server, hostReport, signal);
    } finally {
      if (full) {
        const left = (this.webServerTestingFull.get(s) ?? 0) - 1;
        if (left > 0) this.webServerTestingFull.set(s, left);
        else this.webServerTestingFull.delete(s);
      }
    }
    if (this.hostingRun || this.settingEnv(s)) return { ok: false, code: 'busy', message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.' };
    // No publish starts while the credential and the target change together (#3294): the credential is kept for how the
    // target signs in, so a publish started in between could find none for the target it read.
    this.webServerSaving.add(s);
    try {
      const next: HostingBinding = {
        id,
        ...target,
        // A web server has no hosting connection: its credential is kept for the target itself (web-server-credentials.ts).
        // The binding still names a connection of its own, which no token is ever kept under.
        connectionId: same ? was!.connectionId : `hc_${randomBytes(12).toString('hex')}`,
        replaces: null,
        receipt: same ? was!.receipt : null,
        // The identity it just signed in with.
        server: { ...server, trustedFingerprint: fingerprint },
        // Set up by the author in cPanel where Builder can't see the server's Node.js apps (#3343), until they say it is.
        ...(nodeApp ? { app: { ...nodeApp, manualSetup: hostReport.status === 'available' ? null : { confirmed: false } } } : {})
      };
      // The credential first, so the target is never kept without one; taken back when the target can't be, or put back
      // as it was when the same target was saved with a new password, or now signs in to the account another way (it is
      // kept for the account it signs in to, which names the protocol and port).
      const credentialChanged = !same || !!given || borrowed || was!.accountId !== target.accountId;
      // What the same target keeps now, to put back: the credential it was just tested with when none was given, else
      // read first. One that can't be read stops the save before anything changes, rather than being forgotten later.
      let previous: WebServerCredential | null = null;
      if (same && credentialChanged) {
        try {
          previous = given || borrowed ? await this.webServerCredentials.resolve(id, wasOwner!) : credential;
        } catch (e) {
          return { ok: false, code: 'failed', message: (e as Error).message };
        }
      }
      /**
       * Put the same target's credential back as it was, unless the target written landed signing in another way
       * (#3294): the credential is kept for the way it signs in, and one put back for the way before is found by nothing.
       */
      const putBack = async () => {
        const now = await readDeployBinding(s.dir, owner, mode).catch(() => undefined);
        const how = (f: WebServerFolder) => `${f.protocol}:${f.port}:${f.auth}`;
        if (now?.id === id && now.server && how(now.server) === how(server) && how(server) !== how(was!.server!)) return;
        await (previous ? this.webServerCredentials.set(id, wasOwner!, previous) : this.webServerCredentials.forget(id, owner)).catch(() => undefined);
      };
      if (credentialChanged) {
        try {
          await this.webServerCredentials.set(id, credOwner, credential);
        } catch (e) {
          // It may have failed once the file was replaced.
          if (same) await putBack();
          return { ok: false, code: 'failed', message: (e as Error).message };
        }
      }
      let busy = false;
      let failed = false;
      let calledOff = false;
      /** What is written: `next`, with the receipt of a publish that finished while the server was tested. */
      let written = next;
      const wrote = await this.writeFence(s)(async () => {
        if (this.hostingRun || this.settingEnv(s)) return void (busy = true);
        const all = await readDeployBindingsToReplace(s.dir, owner);
        // Called off (the project closing, its editor gone) while the credential was kept or the target read: nothing is saved.
        if (signal.aborted || this.closing || this.session !== s) return void (calledOff = true);
        // Changed meanwhile: chosen again from what it is now. So is an identity accepted for it at a publish while the
        // server was tested: the save signed in with the one before.
        if ((all[mode]?.id ?? null) !== (before[mode]?.id ?? null)) return void (busy = true);
        if ((all[mode]?.server?.trustedFingerprint ?? null) !== (before[mode]?.server?.trustedFingerprint ?? null)) return void (busy = true);
        if (same && all[mode]) written = { ...next, receipt: all[mode]!.receipt };
        // The author's word that the app is set up holds for the very same app, reached the same way (#3343).
        const prior = same ? all[mode] : null;
        // Not once its server was found to run no Node.js apps: a test that can't tell since asks for their word again.
        if (written.app?.manualSetup && prior?.app?.manualSetup?.confirmed && !prior.app.nodeUnavailable && webServerAppSetupKey(prior) === webServerAppSetupKey(written)) written = { ...written, app: { ...written.app, manualSetup: { confirmed: true } } };
        // What a static site's test found its server runs is the full site's target's too, on the same account.
        await writeDeployBindings(s.dir, owner, { ...all, [mode]: written, ...(mode === 'static' ? { full: Controller.nodeAppsFound(all.full, server, hostReport) } : {}) });
      }).catch(() => ((failed = true), false));
      if (!wrote || busy || calledOff) {
        if (!same) {
          // Only when the target written is not this one: a write that landed but could not be confirmed keeps its credential.
          const landed = await readDeployBinding(s.dir, owner, mode).catch(() => undefined);
          if (landed !== undefined && landed?.id !== id) await this.webServerCredentials.forget(id, owner).catch(() => undefined);
        } else if (credentialChanged) await putBack();
        if (calledOff || signal.aborted || this.closing) return closed;
        if (busy) return { ok: false, code: 'busy', message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.' };
        return failed ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' } : { ok: false, code: 'read-only', message: READ_ONLY };
      }
      // The web server target it replaces lets go of its credential.
      if (was && was.id !== id) await this.webServerCredentials.forget(was.id, owner).catch(() => undefined);
      this.webServerSeen.delete(id);
      if (browsed) this.webServerBrowseTrust.delete(endpoint);
      await this.refreshPublishing(s);
      return { ok: true, binding: written, existingSite: found.length > 0, hostReport };
    } finally {
      this.webServerSaving.delete(s);
    }
  }

  /**
   * A site with a server refused for a server Test and connect found to run no Node.js apps (#3343): said with why, and
   * with the host report. The full site's target already on the same account (the same user on the same server, over
   * SFTP or FTPS) keeps why, so nothing more is published to it until it is saved again where it can run.
   */
  private async webServerNodeRefused(s: ProjectSession, owner: DeployOwner, server: WebServerFolder, hostReport: WebServerHostReport & { status: 'unavailable' }, signal: AbortSignal): Promise<WebServerBindingResult> {
    let changed = false;
    // Kept while a publish runs too: its receipt is written back onto the target as it is then, keeping this.
    await this.writeFence(s)(async () => {
      const all = await readDeployBindingsToReplace(s.dir, owner);
      // Called off (the project closing, its editor gone) meanwhile: nothing is kept.
      if (signal.aborted || this.closing || this.session !== s) return;
      const full = Controller.nodeAppsFound(all.full, server, hostReport);
      if (full === all.full) return;
      await writeDeployBindings(s.dir, owner, { ...all, full });
      changed = true;
    }).catch(() => false);
    if (changed) await this.refreshPublishing(s);
    return { ok: false, code: 'unsupported-target', message: webServerNodeUnavailableMessage(hostReport.reason), hostReport };
  }

  /**
   * The full site's target `full` with what a test of `server` found of the account's Node.js apps (#3343): that they
   * are unavailable, and why, or that they run after all. The very same `full` when it is no Node.js app on the same
   * account (webServerSameNodeAccount), when the test couldn't tell, or nothing changes.
   */
  private static nodeAppsFound(full: HostingBinding | null, server: WebServerFolder, report: WebServerHostReport): HostingBinding | null {
    if (report.status === 'unknown' || full?.provider !== 'web-server' || !full.server || !full.app || !webServerSameNodeAccount(full.server, server)) return full;
    const nodeUnavailable = report.status === 'unavailable' ? report.reason : null;
    return full.app.nodeUnavailable === nodeUnavailable ? full : { ...full, app: { ...full.app, nodeUnavailable } };
  }

  /**
   * The server and sign-in of a web server request, as the form sent them (#2659): its protocol, host, port, user name
   * and how it signs in, with the password or key given (null when left empty), or why they can't be used.
   */
  private static webServerConnection(
    r: Partial<Record<keyof WebServerBindingRequest, unknown>>
  ): { ok: true; protocol: WebServerFolder['protocol']; host: string; port: number; username: string; auth: WebServerFolder['auth']; given: WebServerCredential | null } | HostingFailure {
    const invalid = (message: string): HostingFailure => ({ ok: false, code: 'invalid', message });
    if (!WEB_SERVER_PROTOCOLS.includes(r.protocol as never)) return invalid('Choose SFTP or FTPS. Plain FTP sends the password unencrypted, so Builder doesn’t use it.');
    const protocol = r.protocol as WebServerFolder['protocol'];
    const host = webServerHost(r.host);
    if (!host) return invalid('Enter the server’s host name (such as ftp.example.com) or IP address.');
    const port = r.port === undefined || r.port === null ? WEB_SERVER_DEFAULT_PORTS[protocol] : r.port;
    if (typeof port !== 'number' || !Number.isSafeInteger(port) || port < 1 || port > 65535) return invalid('Enter a port number from 1 to 65535.');
    if (!webServerUsernameOk(r.username)) return invalid('Enter the user name you sign in to the server with.');
    if (r.auth !== 'password' && r.auth !== 'key') return invalid('Choose whether to sign in with a password or a private key.');
    if (r.auth === 'key' && protocol !== 'sftp') return invalid('A private key signs in over SFTP only. Choose SFTP, or sign in with a password.');
    const given: WebServerCredential | null =
      r.auth === 'key'
        ? r.privateKey === undefined || r.privateKey === ''
          ? null
          : { privateKey: r.privateKey as string, ...(typeof r.passphrase === 'string' && r.passphrase ? { passphrase: r.passphrase } : {}) }
        : r.password === undefined || r.password === ''
          ? null
          : { password: r.password as string };
    if (given && !webServerCredentialOk(given)) return invalid(r.auth === 'key' ? 'That private key or passphrase can’t be used.' : 'Enter a password of one line.');
    return { ok: true, protocol, host, port, username: r.username as string, auth: r.auth, given };
  }

  /**
   * The folders in a folder on the author's own web server (#2660), for choosing where the open project's website goes:
   * signed in with the password or key the form holds, or, given none, the one kept for the project's target on the
   * same account. The account's home folder when no folder is named. A server new to Builder (or showing another
   * identity) asks for the author's word first, before anything is sent; once a browse signs in with the identity the
   * author accepted, saving the target keeps it (hostingSetWebServer). Nothing on the server changes.
   */
  async hostingBrowseWebServer(request: unknown): Promise<WebServerBrowseResult> {
    const s = this.session;
    // One browse at a time: a new one calls off the one before (the author moved on), so connections never pile up.
    for (const b of this.webServerBrowses) b.abort();
    const abort = new AbortController();
    this.webServerBrowses.add(abort);
    const closed: HostingFailure = { ok: false, code: 'closed', message: 'No project open.' };
    try {
      const blocked = await this.remoteBlocked(s);
      if (blocked || !s) return blocked as HostingFailure;
      const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof WebServerBrowseRequest, unknown>>;
      const conn = Controller.webServerConnection(r);
      if (!conn.ok) return conn;
      const { protocol, host, port, username, auth, given } = conn;
      const directory = webServerFolder(r.directory === undefined ? '.' : r.directory);
      if (!directory) return { ok: false, code: 'invalid', message: 'That is not a folder on the server.' };
      const endpoint = Controller.webServerEndpoint({ protocol, host, port });
      // The targets the open project publishes to now on a web server, the way asked for first (#3339): for the same user
      // on the server, its credential, and the identity accepted there.
      const mode: HostingPublishMode = r.mode === 'full' ? 'full' : 'static';
      const [own, other] = await Promise.all(([mode, mode === 'full' ? 'static' : 'full'] as const).map((m) => readDeployBinding(s.dir, this.deployOwner(s), m).then((b) => (b?.server ? b : null), () => null)));
      // As saving it would find it (hostingSetWebServer).
      const credential = given ?? (await this.webServerKeptCredential(s, own, other, { protocol, host, port, username, auth }))?.credential ?? null;
      if (!credential) return { ok: false, code: 'invalid', message: auth === 'key' ? 'Paste the private key to sign in with.' : 'Enter the password to sign in with.' };
      const pinned = [own, other].find((b) => !!b && Controller.webServerEndpoint(b.server!) === endpoint)?.server!.trustedFingerprint ?? null;
      // The identity to sign in with: the one accepted for the target, or one this server showed a browse from this
      // project and the author then accepted. Any other fingerprint is not taken: the server is asked again, and its
      // answer (an identity to show) is what the author accepts. So nothing the server never showed is ever trusted.
      const asked = typeof r.trustedFingerprint === 'string' && WEB_SERVER_FINGERPRINT_RE.test(r.trustedFingerprint) ? r.trustedFingerprint : null;
      const shownHere = this.webServerBrowseShown.get(endpoint);
      const fingerprint = asked && asked !== pinned && shownHere?.s === s && shownHere.fingerprint === asked ? asked : null;
      const server: WebServerFolder = { protocol, host, port, username, folder: directory, publicUrl: '', auth, trustedFingerprint: fingerprint ?? pinned };
      const target = webServerTarget(server, credential);
      const secrets = [...(await this.hostingSecretValues()), ...credentialSecrets(target)];
      // Called off (another browse, the project closing) while the credential was read: nothing is sent.
      if (abort.signal.aborted || this.closing || this.session !== s) return closed;
      try {
        const folders = await listWebServerFolders(target, this.webServerConnect, directory, abort.signal, undefined, openWebServerLog(this.webServerLog, 'browse folders', target));
        if (this.session !== s) return closed;
        if (!folders) return { ok: false, code: 'not-found', message: `The server has no folder ${directory === '.' ? 'home' : directory}, or won’t list it.` };
        // Signed in with the identity the author accepted here: saving this server keeps it.
        if (fingerprint) this.webServerBrowseTrust.set(endpoint, { s, fingerprint });
        const own = credentialSecrets(target).filter((v): v is string => !!v && v.length >= 3);
        const listed = folders.filter((name) => !holdsSecretValue(name, secrets) && !own.some((v) => name.includes(v)));
        // At the account's home, public_html is kept in a list cut short: it is the folder suggested.
        let cut = listed.slice(0, WEB_SERVER_BROWSE_MAX);
        if (directory === '.' && listed.length > WEB_SERVER_BROWSE_MAX && listed.includes('public_html') && !cut.includes('public_html')) cut = [...cut.slice(0, -1), 'public_html'];
        return { ok: true, directory, folders: cut, truncated: listed.length > WEB_SERVER_BROWSE_MAX };
      } catch (e) {
        if (this.session !== s) return closed;
        if (e instanceof WebServerError && e.code === 'untrusted-server' && e.identity) {
          const identity: WebServerIdentityShown = { kind: e.identity.kind, fingerprint: e.identity.fingerprint, changed: e.identity.changed, ...(e.identity.reason ? { reason: e.identity.reason.slice(0, 80) } : {}) };
          // What the server shows now is what may be accepted; an identity accepted before for it no longer holds.
          this.webServerBrowseShown.set(endpoint, { s, fingerprint: identity.fingerprint });
          if (this.webServerBrowseTrust.get(endpoint)?.fingerprint !== identity.fingerprint) this.webServerBrowseTrust.delete(endpoint);
          return { ok: false, code: 'untrusted-server', message: reasonOf(e, secrets), identity };
        }
        if (e instanceof HostingError) return { ok: false, code: e.code, message: reasonOf(e, secrets) };
        return { ok: false, code: 'failed', message: 'The web server could not be reached.' };
      }
    } catch (e) {
      return { ok: false, code: 'failed', message: e instanceof Error ? e.message : 'The web server could not be reached.' };
    } finally {
      this.webServerBrowses.delete(abort);
    }
  }

  /**
   * Accept the identity a web server showed for the open project's target (#2659): its SSH host key, or a certificate
   * that does not verify. Only the very fingerprint its last connection from this project showed, for that target, is
   * kept; anything else asks the server again by publishing again.
   */
  async hostingTrustServer(bindingId: unknown, fingerprint: unknown): Promise<HostingBindingResult> {
    const s = this.session;
    const blocked = await this.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId) || typeof fingerprint !== 'string') return { ok: false, code: 'invalid', message: 'That is not a server to trust.' };
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish.' };
    // Nor while the app's variables are being changed on the server (#3342): that change signs in as accepted before.
    if (this.settingEnv(s)) return { ok: false, code: 'busy', message: 'Wait for the change being made at the host to finish.' };
    const seen = this.webServerSeen.get(bindingId);
    const changed: HostingFailure = { ok: false, code: 'not-bound', message: 'The server’s identity changed since it was shown. Publish again to see it.' };
    if (!seen || seen.s !== s || seen.identity.fingerprint !== fingerprint) return changed;
    const owner = this.deployOwner(s);
    let next: HostingBinding | null = null;
    let failed = false;
    const wrote = await this.writeFence(s)(async () => {
      const all = await readDeployBindingsToReplace(s.dir, owner);
      // The static site's target or the full site's (#3339), whichever it is.
      const mode = HOSTING_PUBLISH_MODES.find((m) => all[m]?.id === bindingId);
      const now = mode ? all[mode] : null;
      // Still the very server it was shown for: a target whose server changed meanwhile (on disk, under the same ID) asks again.
      if (!mode || !now?.server || Controller.webServerEndpoint(now.server) !== seen.endpoint) return;
      next = { ...now, server: { ...now.server, trustedFingerprint: fingerprint } };
      // An identity accepted before that changed may be another server behind the same name (#3343): the Node.js app
      // the author set up in cPanel is asked about again for it.
      if (next.app?.manualSetup?.confirmed && now.server.trustedFingerprint !== null && now.server.trustedFingerprint !== fingerprint) next = { ...next, app: { ...next.app, manualSetup: { confirmed: false } } };
      await writeDeployBindings(s.dir, owner, { ...all, [mode]: next });
    }).catch(() => ((failed = true), false));
    if (!wrote) return failed ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' } : { ok: false, code: 'read-only', message: READ_ONLY };
    if (!next) return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    this.webServerSeen.delete(bindingId);
    await this.refreshPublishing(s);
    return { ok: true, binding: next };
  }

  /**
   * The author's word that the Node.js app of the open project's full site target on a web server is set up in cPanel's
   * Setup Node.js App (#3343), with the values that were shown for `setup` (webServerAppSetupKey): kept with the target,
   * and the next publish goes ahead. Given for a target that has changed since (another server, identity, folder,
   * address or app, on disk under the same ID), it is not taken.
   */
  async hostingConfirmWebServerApp(bindingId: unknown, setup: unknown): Promise<HostingBindingResult> {
    const s = this.session;
    const blocked = await this.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId) || typeof setup !== 'string') return { ok: false, code: 'invalid', message: 'That is not a Node.js app to confirm.' };
    if (this.hostingRun || this.webServerSaving.has(s)) return { ok: false, code: 'busy', message: 'Wait for the publish, or the web server being saved, to finish.' };
    const owner = this.deployOwner(s);
    let next: HostingBinding | null = null;
    let failed = false;
    const wrote = await this.writeFence(s)(async () => {
      const all = await readDeployBindingsToReplace(s.dir, owner);
      const now = all.full;
      // Still the very app the values were shown for, set up by the author.
      if (!now || now.id !== bindingId || !now.app?.manualSetup || webServerAppSetupKey(now) !== setup) return;
      next = now.app.manualSetup.confirmed ? now : { ...now, app: { ...now.app, manualSetup: { confirmed: true } } };
      if (next !== now) await writeDeployBindings(s.dir, owner, { ...all, full: next });
    }).catch(() => ((failed = true), false));
    if (!wrote) return failed ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' } : { ok: false, code: 'read-only', message: READ_ONLY };
    if (!next) return { ok: false, code: 'not-bound', message: 'The web server’s Node.js app has changed since its values were shown. Check them, then confirm again.' };
    await this.refreshPublishing(s);
    return { ok: true, binding: next };
  }

  /**
   * The targets the open project published to from another folder (#2654): its deployment target, and its Git
   * repository's credential, kept for the folder it was in. `copy` when either folder is still there (or can't be
   * told to be gone): the original still publishes there. Null when there are none, or the project is open read-only.
   */
  private async formerPublishing(s: ProjectSession): Promise<{ copy: boolean; host: { bindings: HostingBindings; binding: HostingBinding; dir: string } | null; git: { state: RemoteState; dir: string } | null } | null> {
    if (s.readOnly) return null;
    const owner = this.deployOwner(s);
    const kept = await readFormerDeployBindings(s.dir, owner).catch(() => null);
    let host: { bindings: HostingBindings; binding: HostingBinding; dir: string } | null = null;
    // A target edited by hand to name a token is never offered, as hostingBinding never shows one. Each way of
    // publishing's target is kept (#2530); the one named to the author is Site settings › Deployment's, else the other.
    if (kept) {
      const tokens = await this.hostingSecretValues().catch(() => null);
      const clean = (b: HostingBinding | null) => (b && tokens && !holdsSecretValue(Controller.bindingText(b), tokens) ? b : null);
      const bindings: HostingBindings = { static: clean(kept.bindings.static), full: clean(kept.bindings.full) };
      const mode: HostingPublishMode = runsOnNode(s.state.site) ? 'full' : 'static';
      const binding = bindings[mode] ?? bindings[mode === 'full' ? 'static' : 'full'];
      if (binding) host = { bindings, binding, dir: kept.dir };
    }
    let git: { state: RemoteState; dir: string } | null = null;
    const state = await readRemoteState(s.dir).catch(() => null);
    if (state) {
      const credOwner = this.credentialOwner(s, state.binding);
      // Signed in here already: nothing to offer.
      const here = await this.remoteCredentials.resolve(state.binding.id, credOwner).catch(() => null);
      const dir = here ? null : await this.remoteCredentials.former(state.binding.id, credOwner).catch(() => null);
      if (dir) git = { state, dir };
    }
    if (!host && !git) return null;
    const there = async (dir: string) => {
      try {
        await fs.stat(dir);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        // Gone: moved or renamed. Anything else (no access, say) may be the original, so it counts as there.
        if (code === 'ENOENT' || code === 'ENOTDIR') return false;
        return true;
      }
      // The same folder by another way to it: not a copy.
      return canonicalDir(dir) !== owner.dir;
    };
    const copy = (!!host && (await there(host.dir))) || (!!git && (await there(git.dir)));
    return { copy, host, git };
  }

  /** What the author was last shown of the targets the open project published to from another folder: exactly what a yes keeps. */
  private formerOffer: { s: ProjectSession; opening: string; seen: string } | null = null;

  /** Everything an offer of former targets rests on: whether it is a copy, the targets, and the folders they were kept for. */
  private static formerSeen(f: NonNullable<Awaited<ReturnType<Controller['formerPublishing']>>>): string {
    return JSON.stringify({ copy: f.copy, host: f.host && { dir: f.host.dir, bindings: f.host.bindings }, git: f.git && { dir: f.git.dir, binding: f.git.state.binding } });
  }

  /** Where the open project published to from the folder it was in before, for its author to confirm (#2654), or null. */
  async publishingFormer(): Promise<FormerPublishingResult> {
    const s = this.session;
    const opening = this.workspaceKey;
    if (!s || !opening || this.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    const former = await this.formerPublishing(s);
    if (this.session !== s || this.workspaceKey !== opening) return { ok: false, code: 'closed', message: 'No project open.' };
    this.formerOffer = former ? { s, opening, seen: Controller.formerSeen(former) } : null;
    if (!former) return { ok: true, former: null };
    const { host, git } = former;
    return {
      ok: true,
      former: {
        copy: former.copy,
        host: host && { bindingId: host.binding.id, provider: host.binding.provider, siteName: host.binding.siteName },
        git: git && { bindingId: git.state.binding.id, url: git.state.binding.url, branch: git.state.binding.branch }
      }
    };
  }

  /**
   * Keep publishing where the open project published to from the folder it was in before (#2654), at its author's
   * word: only the targets they were last shown (publishingFormer), as they were shown, in the opening they were shown
   * in, and only as the move or copy they were told of; anything changed since asks again. Moved or renamed, the
   * targets are kept for this folder as they were, receipts and all. A copy gets targets of its own, the same site and
   * repository under new bindings with nothing known of them yet, and the original's are left as they are, so it
   * still publishes there too. All of it is checked and written while this app holds the project, with no publish or
   * variable being set under way.
   */
  publishingAdopt(request: unknown): Promise<AdoptPublishingResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Partial<AdoptPublishingRequest>;
    if (typeof r.opening !== 'string' || typeof r.copy !== 'boolean' || (r.host !== null && typeof r.host !== 'string') || (r.git !== null && typeof r.git !== 'string') || (r.host === null && r.git === null))
      return Promise.resolve({ ok: false, code: 'invalid', message: 'Say which targets to keep publishing to.' });
    const s = this.session;
    if (!s || r.opening !== this.workspaceKey) return Promise.resolve({ ok: false, code: 'closed', message: 'No project open.' });
    const changed: HostingFailure = { ok: false, code: 'not-bound', message: 'Where this project published to changed before it was kept, so nothing was changed. Check it again.' };
    const busyNow: HostingFailure = { ok: false, code: 'busy', message: 'Wait for the publish, or the change being made at the host, to finish, then try again.' };
    return this.onePublication(async (): Promise<AdoptPublishingResult> => {
      const blocked = await this.remoteBlocked(s);
      if (blocked) return blocked as HostingFailure;
      if (this.hostingRun || this.settingEnv(s)) return busyNow;
      // Read again, the old folders looked for again: a move whose old folder is back (a copy now), or targets or
      // folders other than those shown, keep nothing. Looked for outside the project's writes, so an old folder on a
      // volume that stopped answering never holds up its saves. Whatever this says, the old folder's credential stays.
      const former = await this.formerPublishing(s);
      const offer = this.formerOffer;
      if (!former || !offer || offer.s !== s || offer.opening !== r.opening || offer.seen !== Controller.formerSeen(former)) return changed;
      if ((former.host?.binding.id ?? null) !== r.host || (former.git?.state.binding.id ?? null) !== r.git || former.copy !== r.copy) return changed;
      const { copy } = former;
      let out: AdoptPublishingResult = changed;
      const wrote = await this.writeFence(s)(async () => {
        if (this.hostingRun || this.settingEnv(s)) return void (out = busyNow);
        let git = false;
        if (former.git) {
          const { state, dir } = former.git;
          const credOwner = this.credentialOwner(s, state.binding);
          const failed: HostingFailure = { ok: false, code: 'failed', message: 'The Git repository’s credential could not be kept for this folder, so nothing was changed. Try again.' };
          // A binding of its own for this folder, signed in with the credential kept for the old one, which stays: a
          // folder that looked moved may be the original on a volume that is offline. Moved or renamed, what is known
          // of the repository still holds; a copy starts with nothing known of it.
          const id = `rb_${randomBytes(12).toString('hex')}`;
          const kept = await this.remoteCredentials.adopt(state.binding.id, dir, id, credOwner).catch(() => null);
          if (kept === null) return void (out = failed);
          if (!kept) return;
          // Read again just before it is written, so a change made meanwhile (a sync of the folder, say) is never undone.
          const now = await readRemoteState(s.dir).catch(() => null);
          if (!now || !sameBinding(now.binding, state.binding)) {
            await this.remoteCredentials.forget(id, credOwner).catch(() => undefined);
            return;
          }
          try {
            await writeRemoteState(s.dir, copy ? { binding: { ...now.binding, id }, content: null, acknowledged: null, receipt: null } : { ...now, binding: { ...now.binding, id } });
          } catch {
            // Written, though not confirmed on disk: the project may name the new binding, so its credential goes only
            // when the project is read back naming another.
            const back = await readRemoteState(s.dir).then(
              (r) => ({ id: r?.binding.id ?? null }),
              () => null
            );
            // A file not there (its volume gone a moment) says nothing either way.
            if (back && back.id !== null && back.id !== id) await this.remoteCredentials.forget(id, credOwner).catch(() => undefined);
            if (back?.id !== id) return void (out = failed);
          }
          git = true;
        }
        let host = false;
        if (former.host) {
          // Only the target the author was shown (the way Site settings › Deployment publishes, else the other): the
          // other way's is chosen again here, never kept unseen. A copy gets its own, under a new binding with nothing
          // known of it yet.
          const was = former.host.binding;
          const kept: HostingBinding = copy ? { ...was, id: `hb_${randomBytes(12).toString('hex')}`, receipt: null } : was;
          const next: HostingBindings = { static: null, full: null, [kept.mode]: kept };
          // Read again just before it is written, so a target changed or added meanwhile (a sync of the folder, say) is
          // never undone: anything other than what was offered keeps nothing.
          const now = await readFormerDeployBindings(s.dir, this.deployOwner(s)).catch(() => null);
          if (!now || now.dir !== former.host.dir || JSON.stringify(now.bindings) !== JSON.stringify(former.host.bindings)) {
            out = git ? { ok: false, code: 'failed', message: 'This project now publishes to its Git repository here, but the site it published to changed meanwhile. Choose its site again.' } : changed;
            return;
          }
          try {
            await writeDeployBindings(s.dir, this.deployOwner(s), next);
            host = true;
          } catch {
            out = { ok: false, code: 'failed', message: git ? 'This project now publishes to its Git repository here, but the site it publishes to could not be saved. Choose its site again.' : 'Where the project publishes to could not be saved.' };
            return;
          }
        }
        this.formerOffer = null;
        out = { ok: true, host, git };
      }).catch(() => null);
      if (wrote === null) return { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' };
      if (!wrote) return { ok: false, code: 'read-only', message: READ_ONLY };
      return out;
    });
  }

  /**
   * Publish the open project's website straight to the site it is bound to (#2492): built and checked as the website
   * export does it, searched for the user's secrets, uploaded through the provider's adapter, and, once the provider
   * confirms it went live, recorded as the target's receipt. Only to the target the author confirmed (`bindingId`):
   * one changed meanwhile is never published to. Only the way the author chose (`mode`, #2522), when it is Site
   * settings › Deployment's and the target's, and the host can take it: a full site is built by hostingServerBuilder
   * with the host's adapter and handed over with its server code. `published` is as exportStatic's. With `id`, its
   * stages are sent as `hosting:progress` events carrying it, and hostingCancel(id) calls it off until it is being
   * recorded.
   */
  hostingPublish(request: unknown): Promise<HostingPublishResult> {
    const logged: { log?: WebServerLog } = {};
    const publish = async () => {
      const r = await this.hostingPublishNow(request, logged);
      // A receipt means the server has it, whatever its check there said.
      if (r.ok) logged.log?.note(`done: ${r.upToDate ? 'up to date, so nothing was sent' : 'published'}`);
      // An unknown outcome is always said in the app's own words, so they are never left out.
      else if (r.code === 'outcome-unknown') logged.log?.note(`not published (${r.code}): ${r.message}`);
      else logged.log?.note(`${'receipt' in r ? 'published, but' : 'not published'} (${r.code})`, r.message);
      return r;
    };
    return timed('controller.hostingPublish', publish, (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  /** `logged` gets the publish's log once it is known to go to a web server (#3334). */
  private async hostingPublishNow(request: unknown, logged: { log?: WebServerLog }): Promise<HostingPublishResult> {
    const fail = (code: HostingFailure['code'], message: string, extra: { warnings?: string[]; details?: string; backup?: WebServerBackup; permission?: HostingPermissionNeed } = {}): HostingPublishResult => ({
      ok: false,
      code,
      message,
      warnings: extra.warnings ?? [],
      ...(extra.details ? { details: extra.details } : {}),
      ...(extra.backup ? { backup: extra.backup } : {}),
      // What a sign-in lacks (#2637), only with the code that says it.
      ...(code === 'permission-required' && extra.permission ? { permission: extra.permission } : {})
    });
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof HostingPublishRequest, unknown>>;
    if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId)) return fail('invalid', 'Choose the site to publish to.');
    if (!isHostingPublishMode(r.mode)) return fail('invalid', 'Choose whether to publish a static site or a site with a server.');
    const mode = r.mode;
    if (r.id !== undefined && !(typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 64)) return fail('invalid', 'That is not a publish ID.');
    if (r.published !== undefined && !(Array.isArray(r.published) && r.published.every((p) => typeof p === 'string'))) return fail('invalid', 'That is not a list of published pages.');
    if (r.checked !== undefined && !(typeof r.checked === 'number' && Number.isSafeInteger(r.checked) && r.checked >= 0)) return fail('invalid', 'That is not a revision of the project.');
    const checked = r.checked as number | undefined;
    if (r.replaceLive !== undefined && !opaqueOk(r.replaceLive)) return fail('invalid', 'That is not a deployment at the host.');
    if (r.replaceSite !== undefined && r.replaceSite !== true) return fail('invalid', 'Say whether to replace the website on the server.');
    const published = r.published as string[] | undefined;
    if (r.publicUrl !== undefined && typeof r.publicUrl !== 'string') return fail('invalid', 'That is not a Public URL.');
    const publicUrl = r.publicUrl;
    if (r.force !== undefined && typeof r.force !== 'boolean') return fail('invalid', 'That is not a way to publish.');
    const force = r.force === true;
    if (r.hostProtected !== undefined && typeof r.hostProtected !== 'boolean') return fail('invalid', 'That is not a confirmation of the host’s password protection.');
    const hostProtected = r.hostProtected === true;
    if (this.hostingRun) return fail('busy', 'A publish is already under way.');
    const s = this.session;
    if (s && this.webServerSaving.has(s)) return fail('busy', 'The web server is being saved. Publish once it is done.');
    if (s && mode === 'full' && this.webServerTestingFull.has(s)) return fail('busy', 'The web server is being tested for the site with a server. Publish once it is done.');
    if (this.settingEnv(s)) return fail('busy', 'A variable or a domain is being changed at the host. Publish once it is done.');
    if (!s || this.closing) return fail('closed', 'No project open.');
    // Registered before anything is waited for, so calling it off, or the project closing, stops it at any point.
    // `closed` ends what is still done once the host has the deployment (its check there): only the project closing does.
    const run: { id: string; abort: AbortController; closed: AbortController; provider: HostingProviderId | null; finalizing: boolean } = { id: (r.id as string | undefined) ?? '', abort: new AbortController(), closed: new AbortController(), provider: null, finalizing: false };
    this.hostingRun = run;
    const { signal } = run.abort;
    // Every value it must never say: the user's secrets, the provider's token among them, once they are read.
    const secretValues: string[] = [];
    const redact = (text: string) => redactSecrets(text, secretValues);
    const clean = (notes: ExportNote[]): ExportNote[] => notes.map((n) => ({ ...n, message: redact(n.message) }));
    const stopped = () => (signal.reason === STOPPED ? fail('cancelled', HOSTING_CANCELLED) : fail('closed', 'The project was closed before it was published.'));
    let lastStage: HostingStage | null = null;
    const say = (stage: HostingStage, done?: number, total?: number) => {
      if (stage !== lastStage) logged.log?.note(`publish stage: ${stage}`);
      lastStage = stage;
      // Said only to the editor of the project it is publishing, and never once it was called off.
      if (run.id && this.hostingRun === run && this.session === s && (!signal.aborted || run.finalizing)) this.send('hosting:progress', { id: run.id, stage, ...(done !== undefined && total !== undefined ? { done, total } : {}) });
    };
    try {
      const blocked = this.exportBlocked();
      if (blocked) return fail(s.readOnly ? 'read-only' : 'failed', blocked.message);
      // A demo store's website goes out only as a demo the author chose, labelled so on every page (#3218).
      const demo = this.shopifyStop(s);
      if (demo) return fail('failed', demo);
      // The way the author chose is Site settings › Deployment's: a website set to run as a server goes out as a full site.
      if ((runsOnNode(s.state.site) ? 'full' : 'static') !== mode) return fail('unsupported-target', hostingModeMismatch(mode));
      // A server hook of the author's own that came after the editor last looked (#2798): a static site would go out
      // without it running, so it goes nowhere until Publish to web has followed the pick and said so.
      if (mode === 'static') {
        const hook = s.ownServerHook();
        if (hook && publishDeployTarget(s.state.site, { routes: [], hook }, (await loadSettings()).settings.developerMode === true) === 'node') return fail('unsupported-target', hostingHookNeedsServer(hook));
      }
      const owner = this.deployOwner(s);
      let binding: HostingBinding | null;
      try {
        binding = await readDeployBinding(s.dir, owner, mode);
      } catch (e) {
        return fail('failed', (e as Error).message);
      }
      if (!binding) return fail('not-bound', mode === 'full' ? 'Choose where this project publishes with a server first.' : 'Choose the site this project publishes its static site to first.');
      if (binding.id !== r.bindingId) return fail('not-bound', 'The site this project publishes to has changed. Check it, then publish again.');
      // Password protected (#2618): nothing is built or sent but to Cloudflare, which checks the password built into the
      // website (#2619), or to a host whose own protection the author confirmed is on (#2620).
      const provider = binding.provider;
      const passwordStop = (site: ProjectState['site']) => passwordPublishStop(site, provider, HOSTING_PROVIDER_LABELS[provider], hostProtected);
      const locked = passwordStop(s.state.site);
      if (locked) return fail('unsupported-target', locked);
      // A target chosen for the other way of publishing is never published to this way: the author chooses one again.
      if (binding.mode !== mode) return fail('unsupported-target', `The site this project publishes to was chosen for a ${binding.mode === 'full' ? 'site with a server' : 'static site'}. Choose a site for the ${mode === 'full' ? 'site with a server' : 'static site'}, then publish again.`);
      // A web server's Node.js app (#3343): never one whose server was found since to run no Node.js apps, nor one the
      // author sets up in cPanel before they say it is set up. Nothing is signed in to or built.
      if (binding.app?.nodeUnavailable) return fail('unsupported-target', webServerNodeUnavailableMessage(binding.app.nodeUnavailable, binding.app.minNode));
      if (webServerAppAwaitsSetup(binding)) return fail('invalid', WEB_SERVER_APP_SETUP_NEEDED);
      run.provider = binding.provider;
      // Every secret saved as the publish starts, before a renewal can replace any: one retired since is still searched for.
      try {
        secretValues.push(...(await this.hostingSecretValues()));
      } catch (e) {
        return fail('failed', (e as Error).message);
      }
      // A folder on the author's own web server (#2659): signed in to with the credential kept for this target alone.
      let web: WebServerHostAdapter | null = null;
      if (binding.server) {
        // Replacing the website found in the folder is agreed to for the server it was found on: a target saved to sign
        // in another way since (#3294) is asked again, as that server's folder may hold another website.
        const found = this.webServerFound.get(binding.id);
        const replaceSite = r.replaceSite === true && found?.s === s && found.endpoint === Controller.webServerEndpoint(binding.server);
        const ready = await this.webServerHostFor(s, binding, replaceSite, logged, replaceSite ? (found?.app ?? null) : null);
        if ('ok' in ready) return { ...ready, warnings: [] };
        web = ready;
      }
      // Only with the connection the target was chosen with: another account's never publishes to it.
      const access = web ? { adapter: web as HostingProviderAdapter, token: '', connectionId: binding.connectionId, secrets: web.secrets } : await this.hostingAccess(binding.provider, { connectionId: binding.connectionId, need: Controller.kindFeature(binding.kind) });
      if ('ok' in access) return { ...access, warnings: [] };
      // The app builds a full site only once it has a builder for one (#2523, #2524).
      if (mode === 'full' && !this.hostingServerBuilder) return fail('unavailable', 'Publishing a site with a server is not available yet. Publish it as a static site, or export it to deploy by hand.');
      // The host, and the app, can take this way of publishing to this kind of target: else nothing is built.
      if (!hostingCan(this.hostingCapabilities(binding.provider), binding.kind, mode))
        return fail('unsupported-target', mode === 'full' ? `This host cannot publish a site with a server to a ${hostingKindNoun(binding.kind)} from the app yet, so nothing was published. Publish it as a static site, or export it to deploy by hand.` : `This host cannot take a static site in a ${hostingKindNoun(binding.kind)} from the app yet, so nothing was published.`);
      const server = mode === 'full' ? this.hostingServerBuilder : null;
      if (access.token) secretValues.push(access.token);
      if (web) secretValues.push(...web.secrets);
      let uploadedWith = access.token;
      const secrets = await this.publicationSecrets(s);
      if ('failed' in secrets) return fail('failed', secrets.failed.replace('so it was not prepared', 'so it was not published'));
      secretValues.push(...secrets.values);
      if (signal.aborted || this.session !== s) return stopped();
      const bound = binding;
      // The same target, by its binding and by what it names: an ID kept with another site (edited by hand) is not it.
      const sameTarget = (b: HostingBinding | null) => !!b && b.id === bound.id && sameHostingTarget(b, bound);
      // What the target may serve as it is published over (#2656): what this project last published there, what the
      // author agreed to replace (as they chose it, or just now), and a publish of its own whose outcome was unknown.
      // Anything else live there is asked about first, before the build and again just before it can go live.
      const pending = this.hostingUnknown.get(`${owner.projectId}:${Controller.targetKey(bound)}`);
      const unknownHere = pending && pending.owner.projectId === owner.projectId && pending.owner.dir === owner.dir ? pending : undefined;
      // What the author agreed to replace as they chose the target counts only until this project first publishes there.
      // The same site chosen for the other way of publishing (#2530) serves this project's own when that way last published.
      const other = await readDeployBinding(s.dir, owner, mode === 'full' ? 'static' : 'full').catch(() => null);
      const otherHere = other && sameHostingTarget({ ...other, mode: bound.mode, connectionId: bound.connectionId }, bound) ? receiptDeployIds(other.receipt) : [];
      const expected = new Set([...ownDeployIds(bound), ...otherHere, r.replaceLive as string | undefined, unknownHere?.deployId].filter((v): v is string => typeof v === 'string'));
      const target: EnvTarget = { accountId: bound.accountId, kind: bound.kind, siteId: bound.siteId };
      /**
       * `observed`: the deployment the target served when it was last looked at. `stop`: what else it served just before
       * the upload or the deployment, which the author is asked about.
       */
      const seen: { observed: string | null; stop: HostingLiveFailure | null } = { observed: null, stop: null };
      const liveGuard = async (): Promise<HostingFailure | HostingLiveFailure | null> => {
        // With the token the upload goes with, once a sign-in was renewed for it.
        const read = await this.hostingLive(access.adapter, uploadedWith, target, secretValues, signal);
        if (signal.aborted) return { ok: false, code: 'cancelled', message: HOSTING_CANCELLED };
        if ('code' in read) return read;
        seen.observed = read.live?.deployId ?? null;
        return !read.live || expected.has(read.live.deployId) ? null : Controller.liveAsked('live-changed', bound.siteName, read.live);
      };
      // The last publish here ended with its outcome unknown, and nobody has looked since: it may be live, so it is
      // looked at first, never repeated blindly.
      if (unknownHere && !unknownHere.checked) return fail('outcome-unknown', 'The last publish stopped during its upload, so the host may already have it. Check what’s live before publishing again.');
      const job: SiteExportJob = {
        signal,
        stage: (stage) => {
          const said = hostingStageOf(stage);
          if (said) say(said.stage, said.done, said.total);
        },
        commit: () => undefined
      };
      const outcome: { result?: HostingPublishResult } = {};
      let notSent: (() => Promise<void>) | null = null;
      const deploy: DeployHandoff = async ({ out, server: built, live, state, revision, notes, warn, browserCheck: checkedBuilt, checkPages, sent, netlifyForms }) => {
        let browserCheck = checkedBuilt;
        // A page that showed the site's error page once opened (#1534): said as a build that failed is.
        let brokenPages: BrokenPagesStop | null = null;
        // A full site in Maintenance whose host answers it with HTTP 503 (#2617), as its build was set up to.
        const unavailable = !!built && isHoldingWebsite(live) && answersUnavailable(live.site, holdingServerOf(bound.provider, bound.mode));
        // Password protected, left to the host's own protection (#2620): checked there once it is live, static or full.
        const behindHost = passwordProtected(live.site) && isPasswordHost(bound.provider) ? bound.provider : undefined;
        // Password protected otherwise (#2619): built with the host's password check, which must go live with it, and is
        // checked where it runs, as a full site is, for the lock page.
        const locked = passwordProtected(live.site) && !behindHost;
        // A static site on Netlify has its page asked for as a visitor would (#2815): a team's default Project visibility
        // can make it private to the team, and visitors then get Netlify's sign-in page.
        const visitorCheck = !built && !locked && !behindHost && bound.provider === 'netlify';
        const checkAtHost = !!built || locked || !!behindHost || visitorCheck;
        // Listed from the build before anything is sent: once the host has it, its receipt is kept without a wait (#3340).
        const endpoints = checkAtHost && built ? await listEndpoints(built.within).catch(() => []) : [];
        // Read again as the files are handed over: a secret saved while the website was built is searched for too.
        const fresh = await this.publicationSecrets(s);
        if ('failed' in fresh) {
          outcome.result = fail('failed', fresh.failed.replace('so it was not prepared', 'so it was not published'), { warnings: clean(notes).map((n) => n.message) });
          return { ok: false, message: '', warnings: [] };
        }
        secretValues.push(...fresh.values.filter((v) => !secretValues.includes(v)));
        // The last publish to the target, which the website is compared with (#2651): one whose full site was not seen
        // to answer as it should at the host is no publish to stand on, nor one kept for another target meanwhile.
        const compared: { receipt: HostingReceipt | null; recorded: boolean } = { receipt: null, recorded: false };
        // A web server folder is reached at the Public URL its author gave, which the website was built for (#2659).
        if (web && bound.server) {
          const urlStop = Controller.webServerUrlStop(live.site, bound.server);
          if (urlStop) {
            outcome.result = fail('invalid', urlStop, { warnings: clean(notes).map((n) => n.message) });
            return { ok: false, message: '', warnings: [] };
          }
        }
        const d = await deployBuilt({
          root: out,
          adapter: access.adapter,
          token: access.token,
          accountId: bound.accountId,
          siteId: bound.siteId,
          ...(built ? { server: { build: built.build, within: built.within, kind: bound.kind } } : {}),
          secrets: secretValues,
          signal,
          stage: say,
          // A Worker's settings are read against the day (UTC) it is deployed on (cloudflare-workers.ts, settingsOf): the
          // same build on a later day may run with others, so it is compared only within the day.
          packaging: bound.kind === 'worker' ? `${app.getVersion()}\0${new Date().toISOString().slice(0, 10)}` : app.getVersion(),
          force,
          ...(locked ? { passwordGate: true } : {}),
          // A page with a form for Netlify Forms (#2991): Netlify's adapter turns the site's form detection on before the
          // deployment, and says so only when it could not.
          ...(netlifyForms ? { netlifyForms: true, warn: (message: string) => warn(message) } : {}),
          unchanged: {
            kind: bound.kind,
            last: async () => {
              // Behind the host's password, each publish is sent and checked there, whatever was live before.
              if (behindHost) return null;
              const now = await readDeployBinding(s.dir, owner, bound.mode).catch(() => null);
              const receipt = now && sameTarget(now) ? now.receipt : null;
              // Nor while a publish of its own whose outcome was unknown may yet go live there (#2656): the website is sent.
              // One with no digest (recorded by Check what's live) says nothing of what it was built from.
              // Nor one checked behind the host's password: that check says nothing of how an open website answers. A static
              // site's is, whatever its visitors got: they are asked again without sending it again (#2815).
              const last = receipt?.digest && !receipt.hostProtected && !unknownHere && (receipt.mode === 'static' || receipt.smoke?.status === 'passed') ? { receipt, digest: receipt.digest } : null;
              if (!last) return null;
              compared.receipt = last.receipt;
              // A publish since that was never heard to finish may still go live in its place: the website is sent.
              await this.publishingWrites;
              const record = (await readPublishRecords(s.local(PUBLISH_HISTORY_FILE)).catch(() => null))?.records.host;
              if (record?.unconfirmed && record.bindingId === bound.id) return (compared.receipt = null);
              compared.recorded = record?.bindingId === bound.id && record.delivery === last.receipt.deployId;
              return { digest: last.digest, deployId: last.receipt.deployId };
            }
          },
          // Its pages opened once it is to be sent, then the secrets read again: one saved meanwhile is searched for too.
          ...(checkPages
            ? {
                checkPages: async () => {
                  const opened = await checkPages();
                  // Called off, or the project closed, while they were opened: said as either is before anything is built.
                  if (signal.aborted || this.session !== s) {
                    return signal.reason === STOPPED ? { ok: false as const, code: 'cancelled' as const, message: HOSTING_CANCELLED } : { ok: false as const, code: 'closed' as const, message: 'The project was closed before it was published.' };
                  }
                  if ('stop' in opened) {
                    brokenPages = opened.stop;
                    return { ok: false as const, code: 'build-failed' as const, message: opened.stop.message };
                  }
                  browserCheck = opened.browserCheck;
                  const again = await this.publicationSecrets(s);
                  if ('failed' in again) return { ok: false as const, code: 'failed' as const, message: again.failed.replace('so it was not prepared', 'so it was not published') };
                  secretValues.push(...again.values.filter((v) => !secretValues.includes(v)));
                  return { ok: true as const, secrets: again.values };
                }
              }
            : {}),
          // Still this app's open project, still bound to the same site, just before anything is sent.
          beforeUpload: async () => {
            const gone = () => this.session !== s || this.closing;
            if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
            // Marked before the checks below, which are the last things waited for before anything is sent.
            notSent = await this.publishSending(s, publishSlot('host', bound.mode), bound.id);
            if (!(await s.stillOwner())) return { ok: false, code: 'read-only', message: s.readOnly?.reason ?? READ_ONLY };
            const now = await readDeployBinding(s.dir, owner, bound.mode).catch(() => null);
            if (!sameTarget(now)) return { ok: false, code: 'not-bound', message: 'The site this project publishes to changed while it was built, so nothing was uploaded. Publish again.' };
            // Its server found since to run no Node.js apps (#3343): nothing is sent to it.
            if (now?.app?.nodeUnavailable) return { ok: false, code: 'unsupported-target', message: webServerNodeUnavailableMessage(now.app.nodeUnavailable, now.app.minNode) };
            // Still serving what it served before the build: one published or rolled back meanwhile is asked about.
            const changed = await liveGuard();
            if (changed) {
              if ('live' in changed) seen.stop = changed;
              return { ok: false, code: 'failed', message: changed.message };
            }
            // Looked at last, after every wait: a project closing meanwhile sends nothing.
            if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
            // Turned Password protected since it was asked for: what was built before then doesn't go live either.
            const unconfirmed = passwordStop(s.state.site);
            if (unconfirmed) return { ok: false, code: 'unsupported-target', message: unconfirmed };
            return null;
          },
          // A sign-in that would expire before the upload, the host's polling and the cleanup are done is renewed first.
          // A web server signs in with its own password or key, which never expires (#2659).
          ...(web
            ? {}
            : {
                uploadToken: async () => {
                  // What the renewed sign-in allows is checked again (#2637): a renewal may bring fewer scopes.
                  const fresh = await this.hostingAccess(bound.provider, { connectionId: bound.connectionId, minValidMs: HOSTING_UPLOAD_WINDOW_MS, need: Controller.kindFeature(bound.kind) });
                  if ('ok' in fresh) return fresh;
                  secretValues.push(...fresh.secrets.filter((v) => !secretValues.includes(v)));
                  uploadedWith = fresh.token;
                  return { ok: true as const, token: fresh.token, secrets: fresh.secrets };
                }
              }),
          // Asked by the adapter again just before the request that can put it live, once the files are up.
          beforeLive: async () => {
            const changed = await liveGuard();
            // Looked at after that wait, as the last thing before the request that can put it live.
            const unconfirmed = passwordStop(s.state.site);
            if (unconfirmed) throw new HostingError('failed', unconfirmed);
            // Password protected (#2619): a password changed or taken off since the build (one given to the wrong person,
            // say) never goes live with the one it replaced. Read last, once nothing else is awaited before the deployment.
            if (!changed && locked && (this.session !== s || sitePassword(s.state.site)?.hash !== sitePassword(state.site)?.hash))
              throw new HostingError('failed', 'The site’s password changed while it was being published, so the website wasn’t put live with the old one. Publish again.');
            if (!changed) return;
            if ('live' in changed) seen.stop = changed;
            throw new HostingError(changed.code === 'cancelled' ? 'cancelled' : 'failed', changed.message);
          },
          // Nor is it sent again, after the host's limit or a lost answer, once the site was protected meanwhile.
          beforeRetry: () => {
            const unconfirmed = passwordStop(s.state.site);
            if (unconfirmed) throw new HostingError('failed', unconfirmed);
          }
        });
        // A backup made of what a web server's upload replaced can be shown in the file manager (#2659), whatever came of it.
        if (web?.backup) this.exportPaths.add(web.backup.path);
        if (!d.ok) {
          const warnings = clean(notes).map((n) => n.message);
          if (d.code !== 'outcome-unknown' && !d.mayBeLive) await (notSent as (() => Promise<void>) | null)?.();
          await this.refreshPublishing(s);
          const broken = d.code === 'build-failed' ? (brokenPages as BrokenPagesStop | null) : null;
          if (broken) outcome.result = fail('build-failed', redact(broken.message), { warnings: broken.warnings.map(redact), ...(broken.details ? { details: redact(broken.details) } : {}) });
          else if (seen.stop) outcome.result = { ...seen.stop, siteName: redact(seen.stop.siteName), message: redact(seen.stop.message), warnings };
          else if (web?.question) outcome.result = this.webServerAsked(s, bound, web, redact, warnings);
          else {
            // Kept until Check what's live finds it, or a publish goes over it: the host may have it (#2656). A web
            // server's upload picks up from its own record in the folder instead, so it is simply published again.
            if (d.code === 'outcome-unknown' && !web) this.hostingUnknown.set(`${owner.projectId}:${Controller.targetKey(bound)}`, { owner, deployId: d.deployId ?? null, revision, before: seen.observed, live, checked: false, mode: bound.mode });
            // A web server's failure once the files were in place (a Node.js app not asked to restart, #3339) is said as its
            // own: the new version is there, so nothing says the live site hasn't changed.
            outcome.result = fail(web && d.mayBeLive ? 'outcome-unknown' : d.code, web && d.code === 'outcome-unknown' ? WEB_SERVER_OUTCOME_UNKNOWN : d.message, { warnings, ...(web?.backup ? { backup: web.backup } : {}), ...(d.permission ? { permission: d.permission } : {}) });
          }
          return { ok: false, message: '', warnings: [] };
        }
        const shownCheck = browserCheck && { ...browserCheck, unchecked: browserCheck.unchecked.map((p) => ({ ...p, title: redact(p.title), detail: redact(p.detail) })), failed: browserCheck.failed.map((p) => ({ ...p, title: redact(p.title), detail: redact(p.detail) })) };
        // Built the same as what the host serves: nothing was sent, and the last publish's receipt still says what is live.
        // (Only ever found against the receipt compared with, which is kept in `compared`.)
        if ('upToDate' in d) {
          let kept = compared.receipt!;
          // What visitors get is asked again (#2815), at the address they use now: the site may have been made private at
          // the host since, with nothing of the website changed. Asked before the publish settles, so Cancel publish still
          // calls it off; one called off or closed is not known, and the receipt stays as it was.
          // Nothing was sent, whatever the check says: marked so first, so a check cut short by a crash leaves no upload
          // that never happened waiting to be heard of.
          await (notSent as (() => Promise<void>) | null)?.();
          notSent = null;
          let smoke: HostingSmoke | null = null;
          if (visitorCheck) {
            say('smoke');
            const stop = AbortSignal.any([run.closed.signal, signal]);
            const address = await this.readHostAddress(access.adapter, uploadedWith, bound, secretValues, stop).catch((e: unknown) => {
              const own = e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null;
              return own && !holdsSecretValue(own, secretValues) ? own : null;
            });
            const url = address ?? kept.url;
            const asked = await timed('hosting.smoke', () => smokeCheck({ ...this.hostingSmoke, url, live, endpoints: [], pageOnly: true, signal: stop }), (r) => ({ status: r?.status ?? 'failed' }))();
            if (asked.status !== 'interrupted') {
              smoke = asked;
              kept = { ...kept, url };
            } else if (signal.aborted) {
              // Called off while visitors were asked: nothing was sent, and what they get is not known, so nothing is
              // said to be up to date.
              outcome.result = fail('cancelled', HOSTING_CANCELLED);
              return { ok: false, message: '', warnings: [] };
            }
            say('finalize');
          }
          // Settled: nothing is left to call off.
          run.finalizing = true;
          // The target holds what it did; and that is what this build is, as the record of that delivery now says. One
          // with no record of it lists no version of its own: it delivered nothing.
          if (compared.recorded) await this.recordPublished(s, 'host', HOSTING_PROVIDER_LABELS[bound.provider], { bindingId: bound.id, url: kept.url, delivery: kept.deployId, publishedAt: kept.publishedAt }, sent, warn);
          await this.refreshPublishing(s);
          const shown = clean(notes);
          // The receipt keeps what visitors got, whatever it was: one turned away is said, with Publish anyway still
          // offered, as the website is up to date there.
          let receiptSaved = true;
          if (smoke) {
            kept = { ...kept, smoke };
            receiptSaved = await this.recordHostingReceipt(s, owner, sameTarget, kept);
          }
          outcome.result =
            smoke?.status === 'failed'
              ? { ok: false, code: 'smoke-failed', upToDate: true, message: Controller.smokeSaid(bound, smoke, false, false, undefined), receipt: kept, receiptSaved, firstPublish: false, form: websiteForm(live), formTests: [], warnings: shown.map((n) => n.message), notes: shown, ...this.laterEdits(s, state) }
              : { ok: true, upToDate: true, receipt: kept, receiptSaved, firstPublish: false, form: websiteForm(live), formTests: [], warnings: shown.map((n) => n.message), notes: shown, ...(shownCheck ? { browserCheck: shownCheck } : {}), ...this.laterEdits(s, state) };
          return { ok: true, message: '', warnings: [] };
        }
        this.hostingUnknown.delete(`${owner.projectId}:${Controller.targetKey(bound)}`);
        // Confirmed by the provider: from here on it is recorded, whatever is asked of it since.
        run.finalizing = true;
        // The forms that went live, each by a fingerprint of its settings: those new or changed since the last publish
        // there (all of them on the first) are the ones to send a test inquiry from (#2657).
        const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
        const forms = websiteForms(live).map((form) => ({ form: { ...form, key: digest(form.key) }, print: digest(formPrint(form)) }));
        const formTests = formTestPages(forms, bound.receipt?.forms ?? null, bound.provider, live.site);
        let confirmed: HostingReceipt = { url: d.outcome.url, revision, publishedAt: new Date().toISOString(), deployId: d.outcome.deployId, digest: d.digest, kind: bound.kind, mode: bound.mode, ...(behindHost ? { hostProtected: true as const } : {}), forms: Object.fromEntries(forms.slice(0, HOSTING_RECEIPT_FORMS).map((f) => [f.form.key, f.print])) };
        let receiptSaved: boolean;
        // A full site is checked where it now runs (#2524): how the host routes requests to its files and its server
        // code shows only there. A check that fails never takes the deployment back; its receipt says so. Its receipt
        // is kept as soon as the host confirms it, as not checked yet (interrupted), so a project closed during the
        // check, which calls the check off, still knows what went live; it is kept again with the check's answer.
        let smoke: HostingSmoke | undefined;
        // A Node.js app on a web server (#3340) is checked once it answers as the release just put there: what is still to
        // ask is kept from the start, so a project closed while the app restarts can still restart it and check it again.
        const release = checkAtHost ? web?.release : undefined;
        const pendingAsks = release ? smokeAsks(live, endpoints, { unavailable, locked, ...(behindHost ? { hostProtected: behindHost } : {}) }) : null;
        const interrupted: HostingSmoke = { status: 'interrupted', checks: [], ...(pendingAsks ? { asks: pendingAsks } : {}) };
        say(checkAtHost ? 'smoke' : 'finalize');
        receiptSaved = await this.recordHostingReceipt(s, owner, sameTarget, checkAtHost ? { ...confirmed, smoke: interrupted } : confirmed);
        // The receipt shows the address visitors use (#2640), which a host's deployment may not say: a custom domain the
        // deploy did not name, or one it named that is not serving yet. A host that does not say it now, or a project
        // closed meanwhile, keeps the address the deployment was confirmed at, kept above; one that cannot check a custom
        // domain gives its own address, as the deployment's may be that domain, not serving yet.
        // Asked with the token the upload went with: the one read before the build may have expired since.
        const address = await this.readHostAddress(access.adapter, uploadedWith, bound, secretValues, run.closed.signal).catch((e: unknown) => {
          const own = e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null;
          return own && !holdsSecretValue(own, secretValues) ? own : null;
        });
        // Kept before the check, so a project closed during it keeps this address too.
        if (address && address !== confirmed.url && !run.closed.signal.aborted) {
          confirmed = { ...confirmed, url: address };
          receiptSaved = await this.recordHostingReceipt(s, owner, sameTarget, checkAtHost ? { ...confirmed, smoke: interrupted } : confirmed);
        }
        // The host has it from here on, whatever its check says: what was sent is recorded, with a version of it and the
        // address visitors use (#2649).
        await this.recordPublished(s, 'host', HOSTING_PROVIDER_LABELS[bound.provider], { bindingId: bound.id, url: confirmed.url, delivery: confirmed.deployId, publishedAt: confirmed.publishedAt }, sent, warn, publishSlot('host', bound.mode));
        await this.refreshPublishing(s);
        let receipt = confirmed;
        if (checkAtHost) {
          smoke = await timed('hosting.smoke', () => smokeCheck({ ...this.hostingSmoke, url: confirmed.url, live, endpoints, unavailable, locked, ...(behindHost ? { hostProtected: behindHost } : {}), ...(visitorCheck ? { pageOnly: true } : {}), ...(release ? { release } : {}), signal: run.closed.signal }), (r) => ({ status: r?.status ?? 'failed' }))();
          // Kept with what it expected, so it is said the same way when the project is opened again.
          receipt = { ...confirmed, smoke: { ...smoke, ...(unavailable ? { expect: 'unavailable' as const } : locked ? { expect: 'locked' as const } : {}) } };
          say('finalize');
          // A project closed during the check keeps the receipt kept as the host confirmed it, which says just that; any
          // other answer that could not be kept is said, as a receipt that could not be.
          receiptSaved = (await this.recordHostingReceipt(s, owner, sameTarget, receipt)) || (receiptSaved && smoke.status === 'interrupted');
          // What the check found, for the toolbar's state: a check that failed says so there until the next publish.
          await this.refreshPublishing(s);
        }
        if (!receiptSaved) warn('The host has the new version, but the project could not record it. It shows the last publish it recorded until the next one.');
        // The addresses visitors now reach are the project's published ones, as a website export records them. A holding
        // website (#2616) answers at none of them but Home: they are kept for the whole site's return.
        if (!isHoldingWebsite(live)) await this.notePublished(s, live, warn, (n) => void notes.push(n));
        const shown = clean(notes);
        const next = { firstPublish: !bound.receipt, form: websiteForm(live), formTests, formPage: formTestPage(forms, bound.receipt?.forms ?? null, bound.provider, live.site, receipt.url) };
        outcome.result =
          smoke && smoke.status !== 'passed'
            ? { ok: false, code: 'smoke-failed', message: Controller.smokeSaid(bound, smoke, unavailable, locked, behindHost), receipt, receiptSaved, ...next, warnings: shown.map((n) => n.message), notes: shown, ...this.laterEdits(s, state) }
            : { ok: true, receipt, receiptSaved, ...next, warnings: shown.map((n) => n.message), notes: shown, ...(shownCheck ? { browserCheck: shownCheck } : {}), ...this.laterEdits(s, state), ...(web?.backup ? { backup: web.backup } : {}) };
        return { ok: true, message: '', warnings: [] };
      };
      say('prepare');
      // A web server is signed in to and its folder looked at before anything is built (#2659): an identity to accept,
      // a refused password, or a website already in the folder is said at once.
      if (web && bound.server) {
        const urlStop = Controller.webServerUrlStop(s.state.site, bound.server);
        if (urlStop) return fail('invalid', urlStop);
        const looked = await web.inspect(signal);
        if (signal.aborted || this.session !== s) return stopped();
        if (looked && !(looked instanceof HostingError)) return this.webServerAsked(s, bound, web, redact, []);
        if (looked) return fail(looked.code, redact(looked.message));
      }
      // The host is asked first whether the token still reaches the target (#2652), so being offline, a revoked token
      // or a deleted site is said at once, not after the build. A host slow to answer holds the build a few seconds at
      // most: then it goes ahead, and the upload says what it finds.
      const refused = web ? null : await checkTarget(access.adapter, access.token, { accountId: bound.accountId, kind: bound.kind, siteId: bound.siteId }, signal, this.hostingTargetCheckMs);
      if (signal.aborted || this.session !== s) return stopped();
      if (refused) {
        const said = redact(refused.code === 'not-found' ? `${HOSTING_PROVIDER_LABELS[bound.provider]} no longer has ${bound.siteName}, or the saved token can’t reach it, so nothing was built. Choose the site again, then publish.` : refused.message);
        // A sign-in that does not allow publishing here (#2637) says what to allow.
        return refused instanceof HostingPermissionRequired ? { ...Controller.permissionFailure(refused.need, said), warnings: [] } : fail(refused.code, said);
      }
      // What the target serves now, against what this project last put there (#2656), before anything is built.
      const first = await liveGuard();
      if (first) return 'live' in first ? { ...first, siteName: redact(first.siteName), message: redact(first.message), warnings: [] } : fail(first.code, first.message);
      if (signal.aborted || this.session !== s) return stopped();
      // The website offers every copy of the images just added, as the website export does (#979).
      await untilCalledOff(this.copiesMade(), signal);
      if (signal.aborted || this.session !== s) return stopped();
      // The version of what is sent, captured as it is staged and listed once the host has it.
      const held: Array<() => void> = [];
      const built = await this.withStaging((staging) => this.buildFromStaging(s, staging, '', 'folder', published, { job, held, deploy: { mode, provider: bound.provider, server, handoff: deploy, publicUrl, hostProtected, ...(checked !== undefined ? { checked } : {}) } })).finally(() => held.forEach((release) => release()));
      if (outcome.result) return outcome.result;
      if (signal.aborted) return stopped();
      if (built.message === HOSTING_WANTS_FULL || built.message === HOSTING_WANTS_STATIC) return fail('unsupported-target', built.message);
      if (built.message === HOSTING_CHANGED_SINCE_CHECKS) return fail('busy', built.message);
      return fail('build-failed', redact(built.message), { warnings: built.warnings.map(redact), ...(built.details ? { details: redact(built.details) } : {}) });
    } catch (e) {
      return fail('failed', redact(`The website could not be published: ${e instanceof Error ? e.message : String(e)}`));
    } finally {
      if (this.hostingRun === run) this.hostingRun = null;
    }
  }

  /**
   * The adapter a publish to `binding`'s web server folder goes through (#2659), signed in to with the credential kept
   * for it; or why there is none (none kept for this target, in this folder: a copy of the project, say). The publish's
   * log is opened with it, as `logged.log`. `operation`: what the log names it (#3334), a publish unless it is the
   * app's restart (#3340).
   */
  private async webServerHostFor(
    s: ProjectSession,
    binding: HostingBinding,
    replaceSite: boolean,
    logged: { log?: WebServerLog },
    replaceApp: string | null = null,
    operation = 'publish'
  ): Promise<WebServerHostAdapter | HostingFailure> {
    if (!binding.server) return { ok: false, code: 'invalid', message: 'That is not a web server folder.' };
    let credential: WebServerCredential | null;
    try {
      credential = await this.webServerCredentials.resolve(binding.id, this.webServerOwner(s, binding.server));
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (!credential) return { ok: false, code: 'not-connected', message: `No password is saved for ${binding.siteName} on this computer. Enter it again under Web server, then publish.` };
    logged.log = openWebServerLog(this.webServerLog, operation, webServerTarget(binding.server, credential));
    return createWebServerHost({
      server: binding.server,
      credential,
      connect: this.webServerConnect,
      replaceSite,
      backupRoot: this.webServerBackups(),
      owner: s.state.manifest.projectId,
      app: binding.kind === 'app',
      // Where the server's Node.js selector can set the app up, the publish does (#3341).
      ...(binding.kind === 'app' && binding.app ? { appRoot: binding.app.root, replaceApp } : {}),
      ...(logged.log ? { log: logged.log } : {})
    });
  }

  /** Why a site can't be published to `server` as it is: its Public URL (Site details) is not the address the folder is reached at. */
  private static webServerUrlStop(site: Parameters<typeof publicUrl>[0], server: WebServerFolder): string | null {
    const own = publicUrl(site) ?? '';
    if (own === server.publicUrl) return null;
    // A folder set alone (#2916) is a Public URL with no address in it.
    const folder = own ? '' : siteMount(site);
    if (folder)
      return `This website is built for the folder ${folder} with no address (Site details › Public URL), and the web server folder is reached at ${server.publicUrl}, so nothing was published. Set the Public URL to ${server.publicUrl}, then publish again.`;
    return own
      ? `This website is built for ${own} (Site details › Public URL), but the web server folder is reached at ${server.publicUrl}, so nothing was published. Make them the same, then publish again.`
      : `This website has no Public URL (Site details), and the web server folder is reached at ${server.publicUrl}, so nothing was published. Set the Public URL to it, then publish again.`;
  }

  /**
   * What a full site's check at its host found (#2524, smokeMessage); for a Node.js app the author set up in cPanel that
   * didn't answer there, the step to check (#3343).
   */
  private static smokeSaid(b: Pick<HostingBinding, 'provider' | 'app'>, smoke: HostingSmoke, unavailable: boolean, locked: boolean, hostProtected: PasswordHost | undefined): string {
    // A site in Maintenance or behind its password is checked for that instead, and said as that.
    if (!unavailable && !locked && !hostProtected && b.app?.manualSetup && webServerAppNotAnswering(smoke)) return webServerAppNotAnsweringMessage(smoke);
    return smokeMessage(smoke, unavailable, locked, hostProtected, HOSTING_PROVIDER_LABELS[b.provider]);
  }

  /** What a web server asked of the author, said for the publish (#2659): an identity to accept is kept to accept by its fingerprint. */
  private webServerAsked(s: ProjectSession, bound: HostingBinding, web: WebServerHostAdapter, redact: (text: string) => string, warnings: string[]): HostingPublishResult {
    const q = web.question!;
    // A backup made before the connection asked (a reconnect that met a changed identity) is still said, where it is.
    const backup = web.backup ? { backup: web.backup } : {};
    if (q.code === 'untrusted-server') {
      this.webServerSeen.set(bound.id, { s, endpoint: Controller.webServerEndpoint(bound.server!), identity: q.identity });
      return { ok: false, code: 'untrusted-server', message: redact(q.message), identity: q.identity, warnings, ...backup };
    }
    this.webServerFound.set(bound.id, { s, endpoint: Controller.webServerEndpoint(bound.server!), ...(q.app ? { app: q.app } : {}) });
    return { ok: false, code: 'existing-site', message: redact(q.message), found: q.found, warnings, ...backup };
  }

  /**
   * Keep `receipt` as the open project's last publish to the target of its way of publishing, only while that is still
   * the target `same` names: the other way's target is left as it is. Says whether it was written.
   */
  private async recordHostingReceipt(s: ProjectSession, owner: DeployOwner, same: (b: HostingBinding | null) => boolean, receipt: HostingReceipt): Promise<boolean> {
    if (s.readOnly) return false;
    let wrote = false;
    try {
      await this.writeFence(s)(async () => {
        // Read once, and written back with only this target's receipt changed. The other way's target is written back
        // as it is (left out if it is damaged: it is chosen again anyway), less its receipt when it is the same site (a
        // Netlify site chosen both ways), which no longer serves what that receipt says.
        const all = await readDeployBindingsToReplace(s.dir, owner);
        const now = all[receipt.mode];
        if (!now || !same(now)) return;
        const otherMode: HostingPublishMode = receipt.mode === 'full' ? 'static' : 'full';
        const other = all[otherMode];
        // What the author agreed to replace there as they chose it the other way (#2656) is replaced now too.
        const replaced = other && (other.receipt || other.replaces) && other.provider === now.provider && other.accountId === now.accountId && other.kind === now.kind && other.siteId === now.siteId ? { ...other, receipt: null, replaces: null } : other;
        // A receipt of its own now: what was agreed to as the target was chosen is spent.
        await writeDeployBindings(s.dir, owner, { ...all, [receipt.mode]: { ...now, receipt, replaces: null }, [otherMode]: replaced });
        wrote = true;
      });
    } catch {
      return false;
    }
    return wrote;
  }

  /**
   * What the open project's target serves now (#2656), for the target the author confirmed (`bindingId`): after an
   * upload whose outcome was unknown, the deployment the host named for it is recorded as the target's receipt once the
   * target serves it, so publishing again never repeats a publish that went live. Anything else it serves is said, and
   * a publish over it asks first. Not while a publish is under way.
   */
  hostingCheckLive(bindingId: unknown): Promise<HostingCheckLiveResult> {
    return timed('controller.hostingCheckLive', () => this.hostingCheckLiveNow(bindingId), (r) => ({ ok: r?.ok ?? false, ...(r?.ok ? { status: r.status } : r ? { code: r.code } : {}) }))();
  }

  private async hostingCheckLiveNow(bindingId: unknown): Promise<HostingCheckLiveResult> {
    const s = this.session;
    if (!s || this.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId)) return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then check the site.' };
    const owner = this.deployOwner(s);
    // The target confirmed, whichever way of publishing it is for (#2530), and the other way's.
    let all: HostingBindings;
    try {
      all = await readDeployBindings(s.dir, owner);
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (!all.static && !all.full) return { ok: false, code: 'not-bound', message: 'Choose the site this project publishes to first.' };
    const binding = [all.static, all.full].find((b): b is HostingBinding => b?.id === bindingId);
    if (!binding) return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    // The same site chosen for the other way serves this project's own when that way last published there.
    const other = all[binding.mode === 'full' ? 'static' : 'full'];
    const otherHere = other && sameHostingTarget({ ...other, mode: binding.mode, connectionId: binding.connectionId }, binding) ? receiptDeployIds(other.receipt) : [];
    // A web server keeps no deployments to look at: its upload picks up from its record in the folder (#2659).
    if (binding.server) return { ok: false, code: 'unavailable', message: 'A web server keeps no record of deployments to check. Publish again: the upload picks up where it stopped.' };
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId });
    if ('ok' in access) return access;
    let tokens: string[];
    try {
      tokens = await this.hostingCredentials.values();
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    // The file can be edited by hand: a target naming a token is never used, nor sent to the editor.
    if (holdsSecretValue(Controller.bindingText(binding), [access.token, ...tokens])) return { ok: false, code: 'failed', message: 'Where this project publishes to holds an API token, so it was not used. Choose its site again.' };
    const lookedFor = this.hostingUnknown.get(`${owner.projectId}:${Controller.targetKey(binding)}`);
    const read = await this.hostingLive(access.adapter, access.token, { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId }, [access.token, ...tokens]);
    if ('code' in read) return read;
    if (this.session !== s || this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then check the site.' };
    const live = read.live;
    const bound = binding;
    // The publish whose outcome was unknown as the host was asked: one that began and ended unknown since is not what
    // this answer looked at.
    const pending = this.hostingUnknown.get(`${owner.projectId}:${Controller.targetKey(bound)}`);
    if (pending !== lookedFor) return { ok: false, code: 'busy', message: 'Another publish ended meanwhile. Check what’s live again.' };
    const unknown = pending && pending.owner.projectId === owner.projectId && pending.owner.dir === owner.dir ? pending : undefined;
    const label = HOSTING_PROVIDER_LABELS[bound.provider];
    // Looked at: a publish may start again, and goes over that publish's own deployment without asking.
    if (unknown) unknown.checked = true;
    if (!live) return { ok: true, status: 'none', message: `${bound.siteName} has nothing live at ${label}. Publish to put the website there.`, live: null, binding: bound };
    // The publish whose outcome was unknown went live after all: recorded as it would have been, once its address is known.
    // The address visitors use, as a publish records it (#2640): what the host says now, else what the deployment is at.
    const address = unknown?.deployId && live.deployId === unknown.deployId ? await this.readHostAddress(access.adapter, access.token, bound, [access.token, ...tokens]).catch((e: unknown) => (e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null)) : null;
    const url = (address && !holdsSecretValue(address, [access.token, ...tokens]) ? address : null) ?? live.url ?? bound.receipt?.url ?? null;
    if (unknown?.deployId && live.deployId === unknown.deployId && unknown.mode === bound.mode && url) {
      // The forms that went with it, by the same fingerprints a publish keeps (#2657).
      const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
      const forms = Object.fromEntries(websiteForms(unknown.live).slice(0, HOSTING_RECEIPT_FORMS).map((f) => [digest(f.key), digest(formPrint(f))]));
      // One left to the host's own protection (#2620) was never checked there: its receipt says so, and so does this.
      // So does one built while the site was open, when it has been protected since: what went live may be open.
      const behindHost = (passwordProtected(unknown.live.site) || passwordProtected(s.state.site)) && isPasswordHost(bound.provider);
      // One behind the check built for Cloudflare (#2619) is checked there too, for its lock page.
      const receipt: HostingReceipt = { url, revision: unknown.revision, publishedAt: live.deployedAt ?? new Date().toISOString(), deployId: live.deployId, kind: bound.kind, mode: bound.mode, forms, ...(behindHost ? { hostProtected: true as const } : {}), ...(behindHost || bound.mode === 'full' || passwordProtected(unknown.live.site) ? { smoke: { status: 'interrupted' as const, checks: [] } } : {}) };
      const same = (b: HostingBinding | null) => !!b && b.id === bound.id && b.provider === bound.provider && b.accountId === bound.accountId && b.kind === bound.kind && b.siteId === bound.siteId && b.mode === bound.mode;
      if (!(await this.recordHostingReceipt(s, owner, same, receipt))) return { ok: false, code: s.readOnly ? 'read-only' : 'failed', message: `The publish is live on ${label}, but the project could not record it. Publishing again will ask before replacing it.` };
      this.hostingUnknown.delete(`${owner.projectId}:${Controller.targetKey(bound)}`);
      // The toolbar's live status reads the receipt just kept (#2649).
      await this.refreshPublishing(s);
      // The addresses visitors now reach are the project's published ones, as a publish that was answered records them.
      const said: string[] = [];
      await this.notePublished(s, unknown.live, (...m) => void said.push(...m.map((x) => redactSecrets(x, [access.token, ...tokens]))));
      const recorded = behindHost
        ? `The publish went live on ${label} after all, and is recorded as the last publish. Whether ${label} asks for a password there wasn’t checked: open the site in a private window to check that it does, or publish again to have it checked.`
        : `The publish went live on ${label} after all. It is recorded as the last publish, so there is no need to publish again.`;
      return { ok: true, status: 'recorded', message: [recorded, ...said].join(' '), live, binding: { ...bound, receipt, replaces: null } };
    }
    if (ownDeployIds(bound).includes(live.deployId) || otherHere.includes(live.deployId) || (unknown && live.deployId === unknown.before))
      return {
        ok: true,
        status: 'unchanged',
        message: unknown ? `${label} still serves the version from before that publish, so it hasn’t gone live. The host may still be finishing it: check again in a minute, or publish again.` : `${label} serves the last version published from this project.`,
        live,
        binding: bound
      };
    const asked = Controller.liveAsked('live-changed', bound.siteName, live);
    const where = live.url ? ` at ${live.url}` : '';
    return {
      ok: true,
      status: 'other',
      message: unknown ? `${bound.siteName} now serves a version${where} that ${label} didn’t name as this publish. It may be that publish, or one from somewhere else: open the site to check. Publishing again will ask before replacing it.` : asked.message,
      live,
      binding: bound
    };
  }

  /**
   * The open project's target for its variables (#2522): bound as the author confirmed it (`bindingId`), for a full
   * site, at a host that can read and set them there, with the token saved for it; or a web server's Node.js app
   * (#3342), with the password or key kept for its target.
   */
  private async hostingEnvTarget(bindingId: unknown): Promise<HostEnvAt | WebEnvAt | HostingFailure> {
    const s = this.session;
    if (!s || this.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId)) return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    let binding: HostingBinding | null;
    try {
      // Variables are a full site's: only its target is read, never the static site's.
      binding = await readDeployBinding(s.dir, this.deployOwner(s), 'full');
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (!binding) return { ok: false, code: 'not-bound', message: 'Choose where this project publishes with a server first.' };
    if (binding.id !== bindingId) return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    if (binding.mode !== 'full') return { ok: false, code: 'unsupported-target', message: 'Variables are set on the host for a site with a server only: this project publishes a static site there.' };
    if (binding.provider === 'web-server') {
      if (binding.kind !== 'app' || !binding.server || !binding.app || !this.hostingCapabilities(binding.provider).targets.app?.env) return { ok: false, code: 'unsupported-target', message: 'The app cannot read or set variables on this host yet.' };
      // FTPS signs in for nothing here: its app's variables are set in cPanel.
      let credential: WebServerCredential | null = {};
      if (binding.server.protocol !== 'ftps') {
        try {
          credential = await this.webServerCredentials.resolve(binding.id, this.webServerOwner(s, binding.server));
        } catch (e) {
          return { ok: false, code: 'failed', message: (e as Error).message };
        }
        if (!credential) return { ok: false, code: 'not-connected', message: `No password is saved for ${binding.siteName} on this computer. Enter it again under Web server, then try again.` };
      }
      if (this.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
      return { s, binding, web: { target: webServerTarget(binding.server, credential), root: binding.app.root, publicUrl: binding.server.publicUrl } };
    }
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId, need: Controller.kindFeature(binding.kind) });
    if ('ok' in access) return access;
    if (!this.hostingCapabilities(binding.provider).targets[binding.kind]?.env) return { ok: false, code: 'unsupported-target', message: 'The app cannot read or set variables on this host yet.' };
    if (this.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    return { s, binding, target: { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId }, adapter: access.adapter, token: access.token };
  }

  /**
   * What went wrong reading, setting or removing (`op`) a variable on a host, in the app's own words: a host's message
   * could carry the value it was sent, so none is passed on. Anything but the host's definite answer, while setting or
   * removing one, leaves it open whether the host took the change.
   */
  private hostingEnvFailed(e: unknown, name: string | null, secrets: readonly string[] = [], op: 'set' | 'remove' = 'set'): HostingFailure {
    // An adapter's own remedy for a write the host refused, which names no value: said as it is (#2526), unless it holds
    // what it was sent all the same. Every other failure keeps the app's own words below.
    if (name && e instanceof HostingError && e.remedy && e.code === 'failed' && !holdsSecretValue(e.message, secrets)) return { ok: false, code: e.code, message: e.message };
    const code = e instanceof HostingError ? e.code : name ? 'outcome-unknown' : 'failed';
    const removing = op === 'remove';
    switch (code) {
      case 'auth-rejected':
        // A sign-in the host no longer accepts says so in the app's own words (signedInAdapter).
        if (e instanceof HostingSignInRefused) return { ok: false, code, message: e.message };
        return { ok: false, code, message: 'The host refused the saved API token. Connect to it again.' };
      case 'not-found':
        return { ok: false, code, message: 'The site this project publishes to is not at the host any more. Choose its site again.' };
      case 'unsupported-target':
        // The host keeps the variable for the live site together with other environments: a change would reach them.
        if (name && removing) return { ok: false, code, message: `The host has ${name} for the live site together with other environments, so removing it would take it from them too. Remove it in the host’s settings instead.` };
        return { ok: false, code, message: name ? `The host has ${name} for the live site together with other environments, so a new value would reach them too. Give the live site its own ${name} in the host’s settings, then set it here.` : 'The host could not say which variables are set on the site. Try again.' };
      case 'cancelled':
        return { ok: false, code, message: name ? `${name} was not ${removing ? 'removed from' : 'set on'} the host.` : 'The host was not asked.' };
      case 'invalid':
        // The host keeps the variable where the site's server code cannot read it: setting it again would change nothing.
        if (name && removing) return { ok: false, code, message: `The host keeps ${name} where the site’s server code cannot read it, so it is left as it is. Remove it in the site’s settings at the host.` };
        if (name) return { ok: false, code, message: `The host keeps ${name} where the site’s server code cannot read it. Let its functions use it in the site’s settings at the host, then set it again.` };
        return { ok: false, code: 'failed', message: 'The host could not say which variables are set on the site. Try again.' };
      case 'outcome-unknown':
        if (name && removing) return { ok: false, code, message: `The host stopped answering while ${name} was removed, so it may or may not still have it. Check it at the host, or remove it again.` };
        return { ok: false, code, message: name ? `The host stopped answering while ${name} was set, so it may or may not have the new value. Check it at the host, or set it again.` : 'The host could not say which variables are set on the site. Try again.' };
      default:
        return { ok: false, code: 'failed', message: name ? `The host did not ${removing ? 'remove' : 'set'} ${name}. Try again.` : 'The host could not say which variables are set on the site. Try again.' };
    }
  }

  /**
   * Read or change a web server's Node.js app's variables (#3342) with `run`, signed in as its target is: called off when
   * the project closes, and logged as an operation of its own, in words that never hold a value.
   */
  private async webServerEnvRun<T>(s: ProjectSession, web: WebEnvAt['web'], run: (at: WebServerEnvAt) => Promise<T>): Promise<T> {
    const abort = new AbortController();
    this.webServerEnvRuns.add(abort);
    const log = openWebServerLog(this.webServerLog, 'variables', web.target);
    try {
      if (this.session !== s || this.closing) throw new HostingError('cancelled', 'No project open.');
      return await run({ ...web, owner: s.state.manifest.projectId, connect: this.webServerConnect, signal: abort.signal, ...(log ? { log } : {}) });
    } catch (e) {
      log?.stopped(e instanceof HostingError ? `${e.code}: ${e.message}` : 'failed');
      throw e;
    } finally {
      this.webServerEnvRuns.delete(abort);
    }
  }

  /** What a web server's app's variables came to when Builder can't change them there (#3342): where the author does. */
  private static webServerEnvSetupSaid(setup: HostingEnvSetup, name: string, op: 'set' | 'remove'): HostingError {
    return new HostingError(
      'failed',
      setup === 'cpanel'
        ? `SiteOrigin Builder can’t ${op} ${name} on this web server. ${op === 'set' ? 'Add' : 'Remove'} it under the app in cPanel’s Setup Node.js App, then restart the app.`
        : `SiteOrigin Builder changes the app’s variables once it has published the site to it. Publish the site, then ${op} ${name}.`,
      { remedy: true }
    );
  }

  /**
   * Set `name` on a web server's app to `value`, or remove it (null), and restart the app (#3342): what to tell the
   * author once it is done but the app wasn't restarted, or undefined when it was.
   */
  private async webServerEnvChange(at: WebEnvAt, name: string, value: string | null): Promise<string | undefined> {
    const done = await this.webServerEnvRun(at.s, at.web, (op) => changeWebServerEnv(op, name, value));
    const removing = value === null;
    if ('setup' in done) throw Controller.webServerEnvSetupSaid(done.setup, name, removing ? 'remove' : 'set');
    if (done.othersChanged)
      return `${name} is ${removing ? 'removed from' : 'set on'} the server, but the app’s other variables aren’t as SiteOrigin Builder sent them, so it didn’t restart the app. Check them under the app in cPanel’s Setup Node.js App, then restart the app there.`;
    if (done.restarted) return undefined;
    return removing
      ? `${name} is removed from the server, but SiteOrigin Builder couldn’t confirm the app restarted, so the live site may still use it. Restart the app in cPanel’s Setup Node.js App.`
      : `${name} is set on the server, but SiteOrigin Builder couldn’t confirm the app restarted, so the live site may not use it yet. Restart the app in cPanel’s Setup Node.js App.`;
  }

  /**
   * The variables the open project's endpoints read (src/env-names.json), and whether each is set on the target the
   * author confirmed (`bindingId`) and in the project's .env (#2522, #2526). Never a value: the host is asked only which
   * of the names it has. Where a web server's app can't be asked (#3342), the names alone, with where to set them.
   */
  hostingEnv(bindingId: unknown): Promise<HostingEnvResult> {
    return timed('controller.hostingEnv', () => this.hostingEnvNow(bindingId), (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  private async hostingEnvNow(bindingId: unknown): Promise<HostingEnvResult> {
    try {
      const at = await this.hostingEnvTarget(bindingId);
      if ('ok' in at) return at;
      const names = await readDeclaredEnvNames(at.s.dir);
      // Whether .env sets each is this computer's alone: a .env that cannot be read says none, and the host is still asked.
      const local = await readEndpointEnvironment(at.s.dir).then((e) => new Set(e.variables.filter((v) => v.local).map((v) => v.name)), () => new Set<string>());
      let listed: unknown;
      if (at.web) {
        const web = at.web;
        try {
          const read = names.length ? await this.webServerEnvRun(at.s, web, (op) => listWebServerEnv(op, names)) : { set: [] };
          if ('setup' in read) return { ok: true, setup: read.setup, names };
          listed = read.set;
        } catch (e) {
          // Its own words, which name no value, as they are: where it can't be asked otherwise says what to do.
          const secrets = credentialSecrets(web.target);
          if (e instanceof HostingError && e.remedy && !holdsSecretValue(e.message, secrets)) return { ok: false, code: e.code, message: e.message };
          return this.hostingEnvFailed(e, null, secrets);
        }
      } else {
        try {
          listed = names.length ? await at.adapter.listEnv!(at.token, at.target, names) : [];
        } catch (e) {
          return this.hostingEnvFailed(e, null, [at.token]);
        }
      }
      // Only names it was asked about, whatever else the host says it has.
      const set = new Set(Array.isArray(listed) ? listed.filter((n): n is string => typeof n === 'string' && names.includes(n)) : []);
      return { ok: true, variables: names.map((name): HostingEnvVariable => ({ name, host: set.has(name), local: local.has(name) })) };
    } catch {
      return { ok: false, code: 'failed', message: 'The site’s variables could not be read.' };
    }
  }

  /**
   * Set or replace one variable on the target the author confirmed (#2522, #2526): to the value they entered, or to
   * the one the project's .env holds (`source: 'local'`), read here and never sent to the editor. Only a name
   * src/env-names.json declares, and not while a publish is under way. The value reaches the host's adapter and
   * nothing else: never a result, a log or an error's message.
   */
  hostingSetEnv(request: unknown): Promise<HostingSetEnvResult> {
    return timed('controller.hostingSetEnv', () => this.hostingSetEnvNow(request), (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  private async hostingSetEnvNow(request: unknown): Promise<HostingSetEnvResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (typeof r.name !== 'string' || envNameProblem(r.name)) return { ok: false, code: 'invalid', message: 'That is not a variable’s name.' };
    const name = r.name;
    if (r.source !== 'entered' && r.source !== 'local') return { ok: false, code: 'invalid', message: 'Say where the value comes from.' };
    if (r.source === 'local' && r.allow !== undefined && !(typeof r.allow === 'string' && /^[A-Za-z0-9_-]{43}$/.test(r.allow))) return { ok: false, code: 'invalid', message: 'That is not a confirmation to send the value.' };
    if (r.source === 'entered') {
      if (typeof r.value !== 'string') return { ok: false, code: 'invalid', message: 'A value must be text.' };
      if (r.value === '') return { ok: false, code: 'invalid', message: `Enter a value for ${name}.` };
      const problem = envValueProblem(r.value);
      if (problem) return { ok: false, code: 'invalid', message: problem };
    }
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then set the variable.' };
    try {
      const at = await this.hostingEnvTarget(r.bindingId);
      if ('ok' in at) return at;
      if (!(await readDeclaredEnvNames(at.s.dir)).includes(name)) return { ok: false, code: 'invalid', message: `${name} is not a variable the site’s endpoints read. Add it in the Endpoints panel first.` };
      let value: string | null;
      if (r.source === 'local') {
        try {
          value = await readLocalEnvValue(at.s.dir, name);
        } catch (e) {
          if (e instanceof LocalEnvReferenceError) return { ok: false, code: 'invalid', message: `${name} in this project’s .env is made from another variable, which the host would not read the same way. Enter its value instead.` };
          return { ok: false, code: 'failed', message: 'The project’s .env could not be read.' };
        }
        if (value === null) return { ok: false, code: 'invalid', message: `${name} has no value in this project’s .env.` };
        if (value === '') return { ok: false, code: 'invalid', message: `${name} is empty in this project’s .env. Enter a value for it instead.` };
        if (envValueProblem(value)) return { ok: false, code: 'invalid', message: `${name}’s value in this project’s .env cannot be sent. Enter a value for it instead.` };
        // One for development rather than the live site goes only once the author confirms that kind (#3203): what the
        // editor is told is the kind alone, never the value or any part of it.
        const warning = envValueWarning(value);
        if (warning) {
          let opening = this.envConfirmOpenings.get(at.s);
          if (!opening) this.envConfirmOpenings.set(at.s, (opening = randomUUID()));
          const confirm = createHmac('sha256', this.envConfirmKey).update(JSON.stringify([opening, at.s.dir, at.binding.id, name, value])).digest('base64url');
          if (r.allow !== confirm) return { ok: false, code: 'dev-value', warning, confirm, message: `${name} in this project’s .env ${ENV_VALUE_WARNING_TEXT[warning]}.` };
          this.envConfirmKey = randomBytes(32);
        } else if (r.allow !== undefined) {
          // Sent anyway, but .env holds another value now: the author sends that one themselves, knowing it changed.
          return { ok: false, code: 'invalid', message: `${name} changed in this project’s .env since you were asked about it. Send it again to send the value it holds now.` };
        }
      } else value = r.value as string;
      const local = await readEndpointEnvironment(at.s.dir).then((e) => e.variables.some((v) => v.name === name && v.local), () => r.source === 'local');
      const sent: string = value;
      // A web server's app is restarted to use it (#3342): one that wasn't has it all the same, and the author is told.
      let notice: string | undefined;
      const refused = at.web
        ? await this.hostingEnvWrite(at, 'set', () => this.webServerEnvChange(at, name, sent).then((r) => void (notice = r)), name, [sent, ...credentialSecrets(at.web.target)])
        : await this.hostingEnvWrite(at, 'set', (owned) => at.adapter.setEnv!(at.token, at.target, name, sent, undefined, owned), name, [sent, at.token]);
      if (refused) return refused;
      return { ok: true, variable: { name, host: true, local }, ...(notice ? { notice } : {}) };
    } catch {
      return { ok: false, code: 'failed', message: `${name} could not be set on the host.` };
    }
  }

  /**
   * One variable's change on the target the author confirmed, made by `write` (#2522, #3202): counted from here until
   * the host answers, so no publish starts and no target is chosen meanwhile, and sent only while the project and its
   * target are still as they were. The deployment a host makes to change it is counted as the project's own (#2868).
   * A failure in the app's own words, or null once the host took it.
   */
  private async hostingEnvWrite(at: { s: ProjectSession; binding: HostingBinding }, op: 'set' | 'remove', write: (owned: string[]) => Promise<unknown>, name: string, secrets: readonly string[]): Promise<HostingFailure | null> {
    // A web server's app has its whole set sent for each change (#3342): one change at a time, so none sends another's set as it was.
    const web = at.binding.provider === 'web-server';
    if (web && this.settingEnv(at.s)) return { ok: false, code: 'busy', message: `Wait for the change being made at the host to finish, then ${op} the variable.` };
    // Counted from here until the host answers: no publish starts and no target is chosen meanwhile.
    const writing = { owner: this.deployOwner(at.s) };
    this.hostingEnvWrites.add(writing);
    try {
      // Looked at last under the project's write lock, so a target chosen meanwhile is seen, and the project is still
      // this app's: the same project and target, and no publish begun.
      let refused = null as HostingFailure | null;
      const sameTarget = (now: HostingBinding | null): now is HostingBinding =>
        !!now &&
        now.id === at.binding.id &&
        now.connectionId === at.binding.connectionId &&
        now.provider === at.binding.provider &&
        now.accountId === at.binding.accountId &&
        now.kind === at.binding.kind &&
        now.siteId === at.binding.siteId &&
        now.mode === at.binding.mode &&
        // A web server's sign-in, the identity accepted for it and the app (#3342) as they were too.
        JSON.stringify(now.server ?? null) === JSON.stringify(at.binding.server ?? null) &&
        JSON.stringify(now.app ?? null) === JSON.stringify(at.binding.app ?? null);
      // What the project counts as its own at the target now: a host that deploys it again to set the value says so.
      let owned: string[] = [];
      const fenced = await this.writeFence(at.s)(async () => {
        if (this.hostingRun) return void (refused = { ok: false, code: 'busy', message: `Wait for the publish under way to finish, then ${op} the variable.` });
        if (web && this.webServerSaving.has(at.s)) return void (refused = { ok: false, code: 'busy', message: `Wait for the web server to be saved, then ${op} the variable.` });
        const now = await readDeployBinding(at.s.dir, this.deployOwner(at.s), at.binding.mode).catch(() => null);
        if (!sameTarget(now)) refused = { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
        else owned = ownDeployIds(now);
      }).catch(() => false);
      if (refused) return refused;
      if (!fenced || this.session !== at.s || this.closing) return this.session !== at.s || this.closing ? { ok: false, code: 'closed', message: 'No project open.' } : { ok: false, code: 'read-only', message: at.s.readOnly?.reason ?? READ_ONLY };
      let said: unknown;
      try {
        said = await write(owned);
      } catch (e) {
        return this.hostingEnvFailed(e, name, secrets, op);
      }
      // The deployment the host made to set it is the project's own too (#2868), so the next publish and Check what's
      // live don't ask about it. Kept only while the target and what it counts as its own are as they were.
      const told = said && typeof said === 'object' ? (said as { redeployed?: unknown }).redeployed : null;
      const redeployed = opaqueOk(told) && !holdsSecretValue(told, secrets) ? told : null;
      if (redeployed && owned.length && !at.s.readOnly)
        await this.writeFence(at.s)(async () => {
          const owner = this.deployOwner(at.s);
          const all = await readDeployBindingsToReplace(at.s.dir, owner);
          const now = all[at.binding.mode];
          if (!sameTarget(now) || ownDeployIds(now).join('\n') !== owned.join('\n')) return;
          const next: HostingBinding = now.receipt ? { ...now, receipt: { ...now.receipt, envDeployId: redeployed } } : { ...now, replaces: redeployed };
          await writeDeployBindings(at.s.dir, owner, { ...all, [at.binding.mode]: next });
        }).catch(() => undefined);
    } finally {
      this.hostingEnvWrites.delete(writing);
    }
    return null;
  }

  /**
   * Remove one variable from the target the author confirmed (#3202), after they confirmed it in the dialog: only a name
   * src/env-names.json declares, and not while a publish is under way. Whatever the project's .env holds stays as it is.
   */
  hostingRemoveEnv(request: unknown): Promise<HostingRemoveEnvResult> {
    return timed('controller.hostingRemoveEnv', () => this.hostingRemoveEnvNow(request), (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  private async hostingRemoveEnvNow(request: unknown): Promise<HostingRemoveEnvResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (typeof r.name !== 'string' || envNameProblem(r.name)) return { ok: false, code: 'invalid', message: 'That is not a variable’s name.' };
    const name = r.name;
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then remove the variable.' };
    try {
      const at = await this.hostingEnvTarget(r.bindingId);
      if ('ok' in at) return at;
      if (!(await readDeclaredEnvNames(at.s.dir)).includes(name)) return { ok: false, code: 'invalid', message: `${name} is not a variable the site’s endpoints read.` };
      const local = await readEndpointEnvironment(at.s.dir).then((e) => e.variables.some((v) => v.name === name && v.local), () => false);
      let notice: string | undefined;
      const refused = at.web
        ? await this.hostingEnvWrite(at, 'remove', () => this.webServerEnvChange(at, name, null).then((r) => void (notice = r)), name, credentialSecrets(at.web.target))
        : await this.hostingEnvWrite(at, 'remove', (owned) => at.adapter.removeEnv!(at.token, at.target, name, undefined, owned), name, [at.token]);
      if (refused) return refused;
      return { ok: true, variable: { name, host: false, local }, ...(notice ? { notice } : {}) };
    } catch {
      return { ok: false, code: 'failed', message: `${name} could not be removed from the host.` };
    }
  }

  /**
   * The open project's target for the author's own domains (#2645): bound for the way the website goes out now, as the
   * author confirmed it (`bindingId`), at a host that can attach domains to that kind of target, with its token.
   */
  private async hostingDomainTarget(bindingId: unknown, write = false): Promise<{ s: ProjectSession; binding: HostingBinding; target: EnvTarget; adapter: NonNullable<HostingProviders[HostingProviderId]>; token: string; secrets: string[]; dns: HostingDnsTokens } | HostingFailure> {
    const s = this.session;
    if (!s || this.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId)) return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    const bound = await this.hostingBinding();
    if (!bound.ok) return bound;
    const binding = bound.binding;
    if (!binding) return { ok: false, code: 'not-bound', message: 'Choose the site this project publishes to first.' };
    if (binding.id !== bindingId) return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    // A web server of the author's own has no host to add a domain at: it is reached at their domain already.
    if (!isCloudHostingProvider(binding.provider)) return { ok: false, code: 'unsupported-target', message: 'A web server of your own is reached at your domain already: there is no host to add it at.' };
    // A sign-in with scopes is asked first for what the call needs (#2637): a Worker's domains are attached and detached
    // with Workers Routes; a Pages project's DNS records are asked of it as they are found to be needed.
    const need = write && binding.kind === 'worker' ? 'worker-domains' : Controller.kindFeature(binding.kind);
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId, ...(need ? { need } : {}) });
    if ('ok' in access) return access;
    const label = HOSTING_PROVIDER_LABELS[binding.provider];
    if (!this.hostingCapabilities(binding.provider).targets[binding.kind]?.domains) return { ok: false, code: 'unsupported-target', message: `SiteOrigin Builder can’t add domains at ${label} yet. Add yours in ${label}’s own settings.` };
    if (this.session !== s || this.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    const secrets = [...new Set([...access.secrets, ...(await this.hostingSecretValues())])];
    // The host's other connections (#3352), for a domain whose DNS is kept in an account this one's token does not
    // reach: their tokens are read once, only when the adapter asks, one at a time (the store renews a sign-in under its
    // own lock, and other callers wait their turn between them), and each is kept out of what the host's answers carry,
    // as a sign-in's may be renewed meanwhile. One that can't be used now is left out; the adapter stops waiting for
    // them when its call is.
    let others: Promise<string[]> | null = null;
    const dns: HostingDnsTokens = () =>
      (others ??= (async () => {
        const out: string[] = [];
        const grants = this.hostingProviders[binding.provider]?.grants;
        for (const c of (await this.hostingCredentials.list().catch(() => [])).filter((c) => c.provider === binding.provider && c.id !== binding.connectionId)) {
          // A sign-in that does not allow DNS changes (#2637) can't make them for this one: never asked.
          if (grants && c.method === 'oauth' && grantOf(grants, c.id, c.grantedScopes ?? []).lacking('pages-dns').length) continue;
          const got = await this.hostingCredentials.access(c.id, { provider: binding.provider }).catch(() => null);
          if (!got?.ok) continue;
          out.push(got.token);
          if (!secrets.includes(got.token)) secrets.push(got.token);
        }
        return out;
      })());
    return { s, binding, target: { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId }, adapter: access.adapter, token: access.token, secrets, dns };
  }

  /** The domain the editor asks about, as the host names it: null when it isn't one an author can attach. `www` only when asked with `true` (#3328). */
  private static domainAsked(request: unknown): { bindingId: unknown; name: string; www: boolean } | null {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    const name = hostingDomainName(r.name);
    return name ? { bindingId: r.bindingId, name, www: r.www === true } : null;
  }

  /** What a host said about sending a domain's www to it (#3328), as the editor is told it: never with a saved secret, and nothing when it said nothing. */
  private static wwwShown(said: unknown, secrets: readonly string[]): HostingWwwRedirect | undefined {
    if (!said || typeof said !== 'object') return undefined;
    const x = said as Record<string, unknown>;
    if (x.status === 'made') return { status: 'made' };
    if (x.status !== 'skipped') return undefined;
    const reason = typeof x.reason === 'string' ? redactSecrets(x.reason, secrets).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 1200) : '';
    // What a sign-in lacks for it (#2637), for the editor to offer to sign in again: only one that reads as one.
    const need = x.permission && typeof x.permission === 'object' ? Controller.permissionFailure(x.permission as HostingPermissionNeed, '').permission : undefined;
    return { status: 'skipped', reason: reason || 'The host did not say why.', ...(need ? { permission: need } : {}) };
  }

  /** Where an add made the domain's DNS record (#3352), in the author's words: nothing when it made none, or what it said can't be read. */
  private static addedShown(said: unknown, secrets: readonly string[]): string | undefined {
    const added = said && typeof said === 'object' ? (said as { added?: unknown }).added : undefined;
    if (!added || typeof added !== 'object') return undefined;
    const { zone, account } = added as Record<string, unknown>;
    if (typeof zone !== 'string' || hostingDomainName(zone) !== zone || typeof account !== 'string') return undefined;
    const who = account.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200);
    const words = `Added the record in the Cloudflare DNS of ${zone}${who ? ` (${who})` : ''}.`;
    return holdsSecretValue(words, secrets) ? undefined : words;
  }

  /** What a host's answer about a domain says to the editor: the domain itself, or why it can't be shown. */
  private static domainShown(said: unknown, name: string, secrets: readonly string[]): HostingDomainResult {
    const domain = shownDomain(said, secrets);
    if (!domain || domain.name !== name) return { ok: false, code: 'failed', message: `The host’s answer about ${name} could not be read. Check again in a moment.` };
    return { ok: true, domain };
  }

  /** What a host's refusal about a domain says: its own words, without a saved secret, or that it took too long. */
  private domainFailed(e: unknown, secrets: readonly string[]): HostingFailure {
    if (e instanceof HostingError && e.code === 'cancelled') return { ok: false, code: 'failed', message: 'The host took too long to answer. Check the domains again in a moment.' };
    return this.hostingFailed(e, secrets);
  }

  /**
   * A host's call about the target's domains, given `ms` (DOMAIN_MS when not said) to answer: a host still working past it (an adapter
   * confirming a lost answer, say) is said to have taken too long, and the dialog is free again. `settled` runs once the
   * call itself is over, whatever was said meanwhile.
   */
  private static async domainBounded<T>(call: (signal: AbortSignal) => Promise<T>, settled?: () => void, ms = DOMAIN_MS): Promise<T | 'late'> {
    const going = call(AbortSignal.timeout(ms));
    // Its end is heard here too, so an answer that comes after the dialog was told is never an unhandled rejection.
    void going.then(
      () => settled?.(),
      () => settled?.()
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), ms + DOMAIN_GRACE_MS)));
    try {
      return await Promise.race([going, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Change the target's domains at its host with `write` (#2645): adding or removing one, or checking one, as Netlify
   * adds a domain again when it is asked after one waiting for its TXT record. Looked at under the project's write lock
   * first, as setting a variable is, so it goes to the target the author sees and no other: the same target for the way
   * the website goes out now, and no publish begun. An add or a removal (`hold`) is counted until the host's call is
   * over, so no publish starts and no target is chosen meanwhile; a check, of a domain the target already has, holds
   * nothing up.
   */
  private async hostingDomainWrite<T extends { ok: boolean }>(at: { s: ProjectSession; binding: HostingBinding; secrets: string[] }, hold: boolean, write: (signal: AbortSignal, binding: HostingBinding) => Promise<T>): Promise<T | HostingFailure> {
    const busy: HostingFailure = { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then try again.' };
    const changed: HostingFailure = { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    const unread: HostingFailure = { ok: false, code: 'failed', message: 'The site this project publishes to could not be checked. Try again.' };
    if (this.hostingRun) return busy;
    const writing = { owner: this.deployOwner(at.s) };
    // One add or removal at a time (#3327): another, from the dialog opened again meanwhile, would change the records
    // at a name the first is changing, or ask about what it is about to keep.
    if (hold && [...this.hostingDomainWrites].some((w) => w.owner.projectId === writing.owner.projectId && w.owner.dir === writing.owner.dir))
      return { ok: false, code: 'busy', message: 'Another change to the website’s domains is under way. Try again once it is done.' };
    if (hold) this.hostingDomainWrites.add(writing);
    let handed = false;
    const release = () => void this.hostingDomainWrites.delete(writing);
    try {
      let refused = null as HostingFailure | null;
      // The target as it is once this change holds the others off (#3327): what `write` acts on, rather than what was
      // read before, when another add or removal may still have been changing it.
      let fresh = null as HostingBinding | null;
      const fenced = await this.writeFence(at.s)(async () => {
        if (this.hostingRun) return void (refused = busy);
        const mode: HostingPublishMode = runsOnNode(at.s.state.site) ? 'full' : 'static';
        if (mode !== at.binding.mode) return void (refused = changed);
        let now: HostingBinding | null;
        try {
          now = await readDeployBinding(at.s.dir, this.deployOwner(at.s), mode);
        } catch {
          return void (refused = unread);
        }
        if (!now || now.id !== at.binding.id || now.connectionId !== at.binding.connectionId || !sameHostingTarget(now, at.binding)) refused = changed;
        else fresh = now;
      }).then(
        (ok) => ok,
        () => 'failed' as const
      );
      if (refused) return refused;
      if (this.session !== at.s || this.closing) return { ok: false, code: 'closed', message: 'No project open.' };
      if (fenced === 'failed') return unread;
      if (!fenced) return { ok: false, code: 'read-only', message: at.s.readOnly?.reason ?? READ_ONLY };
      const binding = fresh;
      if (!binding) return unread;
      handed = true;
      try {
        const r = await Controller.domainBounded((signal) => write(signal, binding), release);
        return r === 'late' ? this.domainFailed(new HostingError('cancelled', 'Took too long.'), at.secrets) : r;
      } catch (e) {
        return this.domainFailed(e, at.secrets);
      }
    } finally {
      // Before the host was asked: nothing is under way. Once it was asked, the call's own end releases it.
      if (!handed) release();
    }
  }

  /** The author's own domains on the target the author confirmed (`bindingId`), as its host has them now (#2645). */
  hostingDomains(bindingId: unknown): Promise<HostingDomainsResult> {
    return timed('controller.hostingDomains', () => this.hostingDomainsNow(bindingId), (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  private async hostingDomainsNow(bindingId: unknown): Promise<HostingDomainsResult> {
    try {
      const at = await this.hostingDomainTarget(bindingId);
      if ('ok' in at) return at;
      let listed: unknown;
      try {
        listed = await Controller.domainBounded((signal) => at.adapter.listDomains!(at.token, at.target, signal, at.dns));
      } catch (e) {
        return this.domainFailed(e, at.secrets);
      }
      if (listed === 'late') return this.domainFailed(new HostingError('cancelled', 'Took too long.'), at.secrets);
      if (!Array.isArray(listed)) return { ok: false, code: 'failed', message: 'The host’s list of domains could not be read. Try again.' };
      const domains = listed.map((d) => shownDomain(d, at.secrets)).filter((d): d is HostingDomain => !!d);
      // None of them readable: said, rather than shown as a target with no domains.
      if (listed.length && !domains.length) return { ok: false, code: 'failed', message: 'The host’s answer about the site’s domains could not be read. Check again in a moment.' };
      // Each once, in the order the host gave them.
      return { ok: true, domains: domains.filter((d, i) => domains.findIndex((o) => o.name === d.name) === i) };
    } catch {
      return { ok: false, code: 'failed', message: 'The host’s list of domains could not be read. Try again.' };
    }
  }

  /**
   * Attach the domain the author typed to the target they confirmed (#2645), or report it again when the target has
   * it already. The host says which records it needs; the app never changes the domain's DNS or nameservers.
   */
  hostingAddDomain(request: unknown): Promise<HostingDomainResult> {
    return timed('controller.hostingAddDomain', () => this.hostingDomainCall(request, 'add'), (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  /** One domain on the target the author confirmed, as its host has it now: checked again on demand (#2645). */
  hostingCheckDomain(request: unknown): Promise<HostingDomainResult> {
    return timed('controller.hostingCheckDomain', () => this.hostingDomainCall(request, 'check'), (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  private async hostingDomainCall(request: unknown, doing: 'add' | 'check'): Promise<HostingDomainResult> {
    const asked = Controller.domainAsked(request);
    if (!asked) return { ok: false, code: 'invalid', message: 'That isn’t a domain name. Enter one like example.com or www.example.com, without https:// or a path.' };
    const { name } = asked;
    const replace = doing === 'add' ? Controller.domainConfirmAsked(request, 'replace') : undefined;
    if (replace === null) return { ok: false, code: 'invalid', message: 'That is not a confirmation to replace DNS records.' };
    try {
      const at = await this.hostingDomainTarget(asked.bindingId, doing === 'add');
      if ('ok' in at) return at;
      // A saved secret typed as a domain is never sent to the host, nor said back.
      if (holdsSecretValue(name, at.secrets)) return { ok: false, code: 'invalid', message: 'That isn’t a domain name. Enter one like example.com or www.example.com, without https:// or a path.' };
      return await this.hostingDomainWrite(at, doing === 'add', async (signal): Promise<HostingDomainResult> => {
        // When the call's time runs out (DOMAIN_MS, from about now): a redirect of its www stops short of it.
        const deadline = performance.now() + DOMAIN_MS - DOMAIN_WWW_SPARE_MS;
        let said: unknown;
        try {
          // Records in the name's way are replaced only when they are the very ones the author agreed to (#3327).
          said =
            doing === 'add'
              ? await at.adapter.addDomain!(
                  at.token,
                  at.target,
                  name,
                  signal,
                  replace
                    ? async (found) => {
                        if (found.domain !== name || this.domainConfirm(at, Controller.replaceAsked(name, found)) !== replace) return false;
                        // Never replaced unless they can be kept with the target, to put back: refused before anything changes.
                        const refusal = await this.replacedDnsRefusal(at, name, found);
                        if (refusal) throw new HostingError('failed', refusal);
                        return true;
                      }
                    : undefined,
                  at.dns
                )
              : await at.adapter.getDomain!(at.token, at.target, name, signal, at.dns);
        } catch (e) {
          if (e instanceof HostingDnsConflict && e.domain === name) return this.domainConflict(at, name, e);
          throw e;
        }
        const shown = await (async (): Promise<HostingDomainResult> => {
          const shownNow = Controller.domainShown(said, name, at.secrets);
          // Where the add made the domain's record (#3352), said once with its answer.
          const added = doing === 'add' && shownNow.ok ? Controller.addedShown(said, at.secrets) : undefined;
          const got = added && shownNow.ok ? { ...shownNow, added } : shownNow;
          const replaced = doing === 'add' && got.ok && said && typeof said === 'object' ? (said as { replaced?: HostingReplacedDns }).replaced : undefined;
          if (!got.ok || !replaced) return got;
          const it = replaced.records.length === 1 ? 'it' : 'them';
          // One holding a saved secret (as Cloudflare said it deleted it) is never kept, nor said.
          if (holdsSecretValue(replaced.records.map((r) => r.content).join('\n'), at.secrets))
            return { ...got, note: `Adding ${name} replaced its DNS records in Cloudflare, but SiteOrigin Builder could not keep ${it} with this project, so removing ${name} can’t put ${it} back.` };
          // Kept with the target, so removing the domain can offer to put them back; never lost unsaid when they can't be.
          if (await this.keepReplacedDns(at, name, replaced)) return got;
          const words = dnsRecordsInWords(replaced.records.map((r) => ({ type: r.type, value: r.content, proxied: r.proxied })));
          return { ...got, note: redactSecrets(`Adding ${name} replaced ${words}, but SiteOrigin Builder could not keep ${it} with this project, so removing ${name} can’t put ${it} back. Note ${it} down if you may need ${it} again.`, at.secrets) };
        })();
        if (!shown.ok || doing !== 'add' || !asked.www || !at.adapter.redirectWww) return shown;
        // Its www, once the domain is on, in what is left of the call's time: whatever comes of it, the domain was added
        // (#3328), and said so before the call's own deadline could take that answer away.
        const late: HostingWwwRedirect = { status: 'skipped', reason: `www.${name} is not sent to ${name}: the host did not answer in time. Add ${name} again to try once more.` };
        const left = deadline - performance.now();
        if (left <= 0) return { ...shown, www: late };
        const stop = new AbortController();
        const stopping = setTimeout(() => stop.abort(), left);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let www: HostingWwwRedirect | undefined;
        try {
          const ran = at.adapter.redirectWww(at.token, at.target, name, AbortSignal.any([signal, stop.signal]), at.dns);
          // A redirect still being made once the add is answered holds publishing and the choice of target, as the add's
          // own call does, until it is over; its end is heard here too, never an unhandled rejection.
          const writing = { owner: this.deployOwner(at.s) };
          this.hostingDomainWrites.add(writing);
          void ran.then(
            () => this.hostingDomainWrites.delete(writing),
            () => this.hostingDomainWrites.delete(writing)
          );
          const said = await Promise.race([ran, new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), left + DOMAIN_WWW_GRACE_MS)))]);
          www = said === 'late' ? late : Controller.wwwShown(said, at.secrets);
        } catch {
          www = late;
        } finally {
          clearTimeout(timer);
          clearTimeout(stopping);
        }
        return www ? { ...shown, www } : shown;
      });
    } catch {
      return { ok: false, code: 'failed', message: doing === 'add' ? `${name} could not be added. Try again.` : `${name} could not be checked. Try again.` };
    }
  }

  /** A confirmation the editor sends back (#3327): none (undefined), one as the app makes them, or null when it is not one. */
  private static domainConfirmAsked(request: unknown, field: 'replace' | 'confirm'): string | undefined | null {
    const v = request && typeof request === 'object' ? (request as Record<string, unknown>)[field] : undefined;
    if (v === undefined) return undefined;
    return typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null;
  }

  /** What agreeing to replace the records in `name`'s way stands for: the zone, and each record as it is, by its ID. */
  private static replaceAsked(name: string, found: HostingDnsConflict): unknown[] {
    const records = found.records.map((r) => [r.id, r.type, r.content, r.proxied, r.ttl] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return ['replace', name, found.zone.id, records];
  }

  /**
   * A confirmation about a domain's DNS records (#3327), for this opening of the project and its target: the author's
   * answer stands for exactly what they were asked, and for no other project, folder or target.
   */
  private domainConfirm(at: { s: ProjectSession; binding: HostingBinding }, asked: unknown[]): string {
    let opening = this.envConfirmOpenings.get(at.s);
    if (!opening) this.envConfirmOpenings.set(at.s, (opening = randomUUID()));
    return createHmac('sha256', this.domainConfirmKey)
      .update(JSON.stringify([opening, at.s.dir, at.binding.id, at.binding.connectionId, ...asked]))
      .digest('base64url');
  }

  /**
   * The records in the way of `name` (#3327), as the author is asked whether to replace them: every one, with what
   * agreeing stands for. One holding a saved secret is never shown, nor kept with the target.
   */
  private domainConflict(at: { s: ProjectSession; binding: HostingBinding; secrets: string[] }, name: string, e: HostingDnsConflict): HostingDomainResult {
    const records: HostingDnsRecordInWay[] = e.records.map((r) => ({ type: r.type, value: r.content, proxied: r.proxied }));
    const n = records.length;
    if (holdsSecretValue([e.zone.name, ...records.map((r) => r.value)].join('\n'), at.secrets))
      return { ok: false, code: 'failed', message: `${name} already has DNS records in Cloudflare that send it elsewhere. Remove ${n === 1 ? 'it' : 'them'} in Cloudflare’s DNS settings, then add the domain again.` };
    return {
      ok: false,
      code: 'dns-conflict',
      message: `${name} already has ${n === 1 ? 'a DNS record' : `${n} DNS records`} in the Cloudflare DNS of ${e.zone.name} that send${n === 1 ? 's' : ''} visitors somewhere else.`,
      zone: e.zone.name,
      records,
      confirm: this.domainConfirm(at, Controller.replaceAsked(name, e))
    };
  }

  /**
   * Why the records in `found` would not be replaced (#3327): they could not be kept with the target as it is now, to put
   * back. Null when they could be. Asked before anything changes at the host; the write that keeps them checks again.
   */
  private async replacedDnsRefusal(at: { s: ProjectSession; binding: HostingBinding }, name: string, found: HostingDnsConflict): Promise<string | null> {
    const unkept = `The DNS records in the way of ${name} were not replaced, as SiteOrigin Builder could not keep them with this project to put back later. Try again.`;
    try {
      const owner = this.deployOwner(at.s);
      const all = await readDeployBindingsToReplace(at.s.dir, owner);
      const now = all[at.binding.mode];
      if (!now || now.id !== at.binding.id || !sameHostingTarget(now, at.binding)) return unkept;
      const entry: HostingReplacedDns = { zoneId: found.zone.id, records: found.records.map(({ type, content, proxied, ttl }) => ({ type, content, proxied, ttl })) };
      if (deployBindingsFit(owner, { ...all, [at.binding.mode]: { ...now, replacedDns: { ...now.replacedDns, [name]: entry } } })) return null;
      return `The DNS records in the way of ${name} were not replaced: this project already keeps as many replaced DNS records as it can, to put back when their domains are removed. Remove them in Cloudflare’s DNS settings, then add the domain again.`;
    } catch {
      return unkept;
    }
  }

  /**
   * Keep the records adding `name` replaced with the target the author confirmed (#3327), or let go of them (null):
   * written under the project's write lock, onto the target as it is now, and only while it is still that target. False
   * when they could not be.
   */
  private async keepReplacedDns(at: { s: ProjectSession; binding: HostingBinding }, name: string, entry: HostingReplacedDns | null): Promise<boolean> {
    let kept = false;
    try {
      await this.writeFence(at.s)(async () => {
        const owner = this.deployOwner(at.s);
        const all = await readDeployBindingsToReplace(at.s.dir, owner);
        const now = all[at.binding.mode];
        if (!now || now.id !== at.binding.id || !sameHostingTarget(now, at.binding)) return;
        const { [name]: was, ...rest } = now.replacedDns ?? {};
        if (!entry && !was) return void (kept = true);
        const replacedDns = entry ? { ...rest, [name]: entry } : rest;
        const { replacedDns: _before, ...target } = now;
        await writeDeployBindings(at.s.dir, owner, { ...all, [at.binding.mode]: Object.keys(replacedDns).length ? { ...target, replacedDns } : target });
        kept = true;
      });
    } catch {
      return false;
    }
    return kept;
  }

  /**
   * What removing the domain would do to its DNS (#3326), for the confirmation to say: read at the host now, and nothing
   * changed. A host that does not answer soon is `unknown`, so the author is never kept waiting for the question.
   */
  hostingDomainDns(request: unknown): Promise<HostingDomainDnsResult> {
    return timed('controller.hostingDomainDns', () => this.hostingDomainDnsNow(request), (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  private async hostingDomainDnsNow(request: unknown): Promise<HostingDomainDnsResult> {
    const asked = Controller.domainAsked(request);
    if (!asked) return { ok: false, code: 'invalid', message: 'That isn’t a domain name.' };
    try {
      const at = await this.hostingDomainTarget(asked.bindingId);
      if ('ok' in at) return at;
      // What adding it replaced (#3327), which removing it can put back: kept with the target, and said as it is now.
      const kept = at.binding.replacedDns?.[asked.name] ?? null;
      const restore = kept ? { restore: kept.records.map((r) => ({ type: r.type, value: r.content, proxied: r.proxied })), confirm: this.domainConfirm(at, ['restore', asked.name, kept]) } : {};
      if (!at.adapter.domainDns) return { ok: true, dns: { record: 'kept', www: 'kept' }, ...restore };
      const dns: unknown = await Controller.domainBounded((signal) => at.adapter.domainDns!(at.token, at.target, asked.name, signal, at.dns), undefined, DOMAIN_DNS_MS).catch(() => null);
      const said = (dns && typeof dns === 'object' ? dns : {}) as Record<string, unknown>;
      const made = (v: unknown): HostingDnsMade => (v === 'made' || v === 'kept' ? v : 'unknown');
      return { ok: true, dns: { record: made(said.record), www: made(said.www) }, ...restore };
    } catch {
      return { ok: true, dns: { record: 'unknown', www: 'unknown' } };
    }
  }

  /**
   * Who runs the DNS the records named `names` go in (#3330), for the records help: best effort, apart from the host's
   * own calls so it holds none of them up. A name that is no record's, or holds a saved secret, is never asked of DNS.
   */
  async hostingDnsManager(names: unknown): Promise<DnsManager | null> {
    try {
      if (!this.session || this.closing || !Array.isArray(names) || !names.length || names.length > 8) return null;
      if (!names.every((n): n is string => typeof n === 'string' && recordName(n) && n.includes('.'))) return null;
      const secrets = await this.hostingSecretValues();
      if (!this.session || this.closing || names.some((n) => holdsSecretValue(n, secrets))) return null;
      return await this.hostingDns.managerOf(names);
    } catch {
      return null;
    }
  }

  /** Take the domain off the target the author confirmed (#2645): one it doesn't have is already off. */
  hostingRemoveDomain(request: unknown): Promise<HostingRemoveDomainResult> {
    return timed('controller.hostingRemoveDomain', () => this.hostingRemoveDomainNow(request), (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  private async hostingRemoveDomainNow(request: unknown): Promise<HostingRemoveDomainResult> {
    const asked = Controller.domainAsked(request);
    if (!asked) return { ok: false, code: 'invalid', message: 'That isn’t a domain name.' };
    const confirm = Controller.domainConfirmAsked(request, 'confirm');
    if (confirm === null) return { ok: false, code: 'invalid', message: 'That is not a confirmation to remove the domain.' };
    const restore = (request as Record<string, unknown>).restore === true;
    try {
      const at = await this.hostingDomainTarget(asked.bindingId, true);
      if ('ok' in at) return at;
      return await this.hostingDomainWrite(at, true, async (signal, binding): Promise<HostingRemoveDomainResult> => {
        // The records adding it replaced (#3327), as kept once no other add or removal is under way. Ones kept, or kept
        // otherwise, since the author was asked (an add whose answer came after the question) are asked about again, so
        // they choose whether to put them back.
        const kept = binding.replacedDns?.[asked.name] ?? null;
        if (kept && confirm !== this.domainConfirm(at, ['restore', asked.name, kept])) return { ok: false, code: 'failed', message: `The DNS records adding ${asked.name} replaced were kept since you were asked. Remove it again to choose whether to put them back.` };
        // An answer to a question that offered them back, when none are kept now: asked again, never taken as Remove only.
        if (!kept && (confirm !== undefined || restore)) return { ok: false, code: 'failed', message: `The DNS records adding ${asked.name} replaced are no longer kept with this project, so they can’t be put back. Remove it again to remove it only.` };
        const said = await at.adapter.removeDomain!(at.token, at.target, asked.name, signal, kept && restore ? kept : undefined, at.dns);
        // Off the target: what was kept to put back is let go of, whichever the author chose, and any not put back are
        // said in `left`. A domain the target lists again is still its own, and so is what adding it replaced.
        if (kept && !said?.listed) await this.keepReplacedDns(at, asked.name, null);
        // Off the target, whatever became of its DNS record: one still there is told, not taken as a failure (#3326).
        return { ok: true, ...(said?.left ? { left: redactSecrets(said.left, at.secrets) } : {}) };
      });
    } catch {
      return { ok: false, code: 'failed', message: `${asked.name} could not be removed. Try again.` };
    }
  }

  /** Call off the publish asked for with `id`, unless the provider already confirmed it and it is being recorded. */
  hostingCancel(id: unknown): HostingCancelResult {
    const run = this.hostingRun;
    if (!run || typeof id !== 'string' || !run.id || run.id !== id) return 'not-found';
    if (run.finalizing) return 'too-late';
    run.abort.abort(STOPPED);
    return 'requested';
  }

  /**
   * Restart the Node.js app the open project's site with a server was last published to on a web server, and check it
   * again (#3340): for a receipt whose app didn't answer as the release that publish put there. Nothing is built or
   * sent: once the app's folder still holds just that publish, only its restart file is written, then the app is asked
   * whether it runs that release, and the site is checked as that publish would have checked it, whatever the project
   * has become since. The receipt is kept with what that found. As a publish, it holds the publish slot, says its
   * stages with `id`, and is called off by hostingCancel(id) until the app has been asked to restart.
   */
  hostingRestartApp(request: unknown): Promise<HostingPublishResult> {
    const logged: { log?: WebServerLog } = {};
    const restart = async () => {
      const r = await this.hostingRestartAppNow(request, logged);
      logged.log?.note(r.ok ? 'done: the app answers as the release published' : `${'receipt' in r ? 'restarted, but' : 'not restarted'} (${r.code})`, r.ok ? undefined : r.message);
      return r;
    };
    return timed('controller.hostingRestartApp', restart, (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  private async hostingRestartAppNow(request: unknown, logged: { log?: WebServerLog }): Promise<HostingPublishResult> {
    const fail = (code: HostingFailure['code'], message: string): HostingPublishResult => ({ ok: false, code, message, warnings: [] });
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof HostingRestartAppRequest, unknown>>;
    if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId)) return fail('invalid', 'Choose the app to restart.');
    if (r.id !== undefined && !(typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 64)) return fail('invalid', 'That is not a publish ID.');
    if (this.hostingRun) return fail('busy', 'A publish is already under way.');
    const s = this.session;
    if (s && this.webServerSaving.has(s)) return fail('busy', 'The web server is being saved. Restart the app once it is done.');
    if (!s || this.closing) return fail('closed', 'No project open.');
    if (s.readOnly) return fail('read-only', READ_ONLY);
    const run: { id: string; abort: AbortController; closed: AbortController; provider: HostingProviderId | null; finalizing: boolean } = { id: (r.id as string | undefined) ?? '', abort: new AbortController(), closed: new AbortController(), provider: 'web-server', finalizing: false };
    this.hostingRun = run;
    const say = (stage: HostingStage) => {
      logged.log?.note(`restart stage: ${stage}`);
      if (run.id && this.hostingRun === run && this.session === s && (!run.abort.signal.aborted || run.finalizing)) this.send('hosting:progress', { id: run.id, stage });
    };
    const stopped = () => (run.abort.signal.reason === STOPPED ? fail('cancelled', HOSTING_CANCELLED) : fail('closed', 'The project was closed before the app was restarted.'));
    try {
      say('restart');
      const owner = this.deployOwner(s);
      let binding: HostingBinding | null;
      try {
        binding = await readDeployBinding(s.dir, owner, 'full');
      } catch (e) {
        return fail('failed', (e as Error).message);
      }
      if (!binding || binding.id !== r.bindingId) return fail('not-bound', 'The site this project publishes to has changed. Check it, then try again.');
      const receipt = binding.receipt;
      const asks = receipt?.smoke?.asks;
      if (binding.provider !== 'web-server' || binding.kind !== 'app' || !receipt || !appRestartPending(receipt) || !asks) return fail('invalid', 'The last publish there has no app waiting to restart. Publish to put the website there.');
      const web = await this.webServerHostFor(s, binding, false, logged, null, 'restart app');
      if ('ok' in web) return fail(web.code, web.message);
      const redact = (text: string) => redactSecrets(text, web.secrets);
      if (run.abort.signal.aborted || this.session !== s) return stopped();
      let release: AppRelease;
      try {
        release = await web.restartApp(receipt.deployId, run.abort.signal);
      } catch (e) {
        if (run.abort.signal.aborted || this.session !== s) return stopped();
        if (web.question) return this.webServerAsked(s, binding, web, redact, []);
        return e instanceof HostingError ? fail(e.code, redact(e.message)) : fail('failed', redact(`The app could not be restarted: ${e instanceof Error ? e.message : String(e)}`));
      }
      // Asked to restart: from here on it is checked, and only the project closing stops that.
      run.finalizing = true;
      say('smoke');
      const bound = binding;
      const smoke = await timed('hosting.smoke', () => smokeCheck({ ...this.hostingSmoke, url: receipt.url, asks, release, signal: run.closed.signal }), (c) => ({ status: c?.status ?? 'failed' }))();
      // Closed during the check: the receipt stays as it was, with its restart still to check.
      if (smoke.status === 'interrupted') return fail('closed', 'The project was closed before the app could be checked. The app was asked to restart: check it again once the project is open.');
      say('finalize');
      const expect = receipt.smoke?.expect;
      const checked: HostingReceipt = { ...receipt, smoke: { ...smoke, ...(expect ? { expect } : {}) } };
      // Kept only over the receipt it was asked for: a publish since has its own.
      const same = (b: HostingBinding | null) => !!b && b.id === bound.id && sameHostingTarget(b, bound) && b.receipt?.deployId === receipt.deployId;
      const receiptSaved = await this.recordHostingReceipt(s, owner, same, checked);
      await this.refreshPublishing(s);
      // A check that couldn't be recorded is said, as a publish's is: the project shows the one before until the next.
      const unrecorded = receiptSaved ? [] : [{ message: 'The project could not record this check, so it still shows the one before until the app is checked again or published to.' }];
      const kept = { receipt: checked, receiptSaved, firstPublish: false, form: null, formTests: [], warnings: unrecorded.map((n) => n.message), notes: unrecorded };
      return smoke.status === 'passed' ? { ok: true, ...kept } : { ok: false, code: 'smoke-failed', message: Controller.smokeSaid(bound, checked.smoke!, expect === 'unavailable', false, undefined), ...kept };
    } catch (e) {
      return fail('failed', `The app could not be restarted: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (this.hostingRun === run) this.hostingRun = null;
    }
  }


  /**
   * Save review edition `editionId` of the open project as its offline sheet (#1134): one HTML file holding every
   * picture, which opens from disk with no Builder, server or network. The chooser offers a file in Documents unless
   * `dest` is given. Only reads the project, so it works read-only too; a picture that is gone or no longer matches
   * the edition stops it, and nothing is written.
   */
  async exportReviewSheet(editionId: unknown, dest?: string): Promise<ReviewSheetResult> {
    const s = this.session;
    if (!s) return { ok: false, message: 'Open a project to save its review pages.' };
    const gone = 'That review edition is no longer in this project.';
    const kept = typeof editionId === 'string' ? await readReviewEdition(s.dir, editionId) : null;
    if (typeof editionId !== 'string' || !kept) return { ok: false, message: gone };
    let file = dest;
    // A name typed without ".html": the file is named here, never landing on one the chooser did not ask about.
    let typed: string | null = null;
    if (!file) {
      const r = await dialog.showSaveDialog(this.getWindow()!, {
        title: 'Save the review pages as one file',
        defaultPath: join(app.getPath('documents'), reviewSheetName(s.state.site.name, kept)),
        filters: [{ name: 'Web page', extensions: ['html'] }],
        buttonLabel: 'Save',
        properties: ['showOverwriteConfirmation', 'createDirectory']
      });
      if (r.canceled || !r.filePath) return { ok: false };
      file = r.filePath;
      if (!/\.html?$/i.test(file)) typed = file;
    }
    const closed = 'The project was closed before the review pages were saved.';
    const open = () => this.session === s && !this.closing;
    if (!open()) return { ok: false, message: closed };
    // A file written into the project would be one of its own, outside its history.
    if (isInside(s.dir, typed ? `${typed}.html` : file)) return { ok: false, message: 'Choose a location outside the project folder.' };
    const named = (i: number) => `${typed}${i > 1 ? `-${i}` : ''}.html`;
    const exists = (p: string) => fs.lstat(p).then(() => true, () => false);
    try {
      // Read after the chooser closed, a picture at a time: what is saved is the edition as it is on disk now.
      const edition = await openReviewEdition(s.dir, editionId);
      if (!edition.ok) return { ok: false, message: edition.message };
      for (let i = 1; ; i++) {
        if (typed) {
          while (await exists(named(i))) i++;
          file = named(i);
        }
        const r = await writeReviewSheet(file, reviewSheet(edition.manifest, edition.picture, edition.copy), { fresh: !!typed, stillOpen: open });
        if (r === 'closed') return { ok: false, message: closed };
        if (r === 'written') break;
      }
      this.exportPaths.add(file);
      return { ok: true, path: file, message: 'Saved the review pages as one file.' };
    } catch (e) {
      if (e instanceof ReviewEditionChanged) return { ok: false, message: e.message };
      return { ok: false, message: `The review pages were not saved: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  /** Each open project's file hashes from its last export's fingerprints, by the stamps they stand for (projectInventory). */
  private exportHashes = new WeakMap<ProjectSession, ExportHashes>();

  /** The build's copy of the website tools, kept between exports (made on the first). */
  private keptTools: KeptTools | null = null;

  /** Staging folders of exports still running: the sweep before another export leaves them alone. */
  private stagingInUse = new Set<string>();

  /**
   * A fresh staging folder per export, removed when it ends. Removing it never takes the place of what the export
   * says: on Windows a file the build had open (a native module it loaded) can refuse removal for a while after the
   * build has gone. Removal is tried again a few times, and what is still left is swept before the next export.
   */
  /** Where exports stage their builds, and where the build's copy of the website tools waits between exports. */
  private stagingRoot(): string {
    return join(app.getPath('userData'), 'build-staging');
  }

  private async withStaging<T>(fn: (staging: string) => Promise<T>): Promise<T> {
    const stagingRoot = this.stagingRoot();
    const sweeping = perf.span('export.sweep');
    await fs.mkdir(stagingRoot, { recursive: true });
    await Promise.all(
      (await fs.readdir(stagingRoot).catch(() => [] as string[]))
        .filter((name) => name.startsWith('export-') && !this.stagingInUse.has(join(stagingRoot, name)))
        .map((name) => removeStaging(join(stagingRoot, name)))
    );
    const staging = mkdtempSync(join(stagingRoot, 'export-'));
    sweeping();
    this.stagingInUse.add(staging);
    try {
      return await fn(staging);
    } finally {
      this.stagingInUse.delete(staging);
      await timed('export.cleanup', () => removeStaging(staging))();
    }
  }

  /**
   * Copy a consistent snapshot of the project while holding the writer lock: generated files must match their
   * manifest, and nothing may change on disk while the copy runs. A snapshot that will be built must carry the
   * build configuration the user trusted, because the build runs the copy. The state returned is the one the
   * files were copied from, so everything said about the export describes this snapshot.
   */
  private snapshotSource(s: ProjectSession, dest: string, opts: SnapshotOptions = {}): Promise<SourceSnapshot> {
    return timed('export.stage', () => this.snapshotSourceNow(s, dest, opts), (r) => ({ ok: r?.ok ?? false, forBuild: !!opts.forBuild }))();
  }

  private async snapshotSourceNow(s: ProjectSession, dest: string, opts: SnapshotOptions): Promise<SourceSnapshot> {
    const stop = (message: string) => ({ ok: false as const, message });
    // The website's icons follow a favicon file changed with no document changing (put back by Locate, replaced in the
    // folder), so the export never carries icons of another picture than its favicon. They are drawn without holding
    // the project's lock, then published under it.
    // A set a save stopped waiting for, or one for a change made meanwhile, is waited for again, a few times at most.
    let icons: Awaited<ReturnType<ProjectSession['refreshSiteIcons']>> = null;
    const preparing = perf.span('export.icons');
    for (let tries = 0; tries < 3; tries++) {
      await s.prepareSiteIcons();
      icons = await s.refreshSiteIcons();
      if (!icons?.drawing) break;
    }
    preparing();
    // Everything in here holds the writer lock: no edit lands until it returns (the benchmark's export.lockHeld).
    return s.exclusive(timed('export.lockHeld', async () => {
      // The native dialog and the queue for the lock both give the project time to change.
      if (this.session !== s) return stop('The project was closed before the export started.');
      const blocked = this.exportBlocked(opts.aiRun);
      if (blocked) return stop(blocked.message);
      // Another app may have taken the project over meanwhile: only the lock's owner exports it (spec 20).
      if (!(await s.stillOwner())) return stop(s.readOnly?.reason ?? READ_ONLY);
      // Files left alone since an earlier pass (this export's, or the last one's) are known by their stamps.
      const cache = this.exportHashes.get(s) ?? new Map();
      this.exportHashes.set(s, cache);
      const before = await timed('export.fingerprint', () => projectInventory(s.dir, { cache, settleMs: s.settleMs, roots: opts.roots }), () => ({ pass: 'before' }))();
      // The generated files were just hashed for the fingerprint: those whose stamps stand for their bytes are checked
      // against the manifest by those hashes (inventoryChanged below sees any write to them since), the rest are read.
      const trusted = new Map([...before.hashes].filter(([rel]) => before.stamps.get(rel)?.trusted));
      const edited = await timed('export.generatedCheck', () => editedGeneratedFile(s.dir, trusted))();
      if (edited) return stop(`${edited} was changed outside SiteOrigin Builder. Open Project health to restore it, then export again.`);
      // A source's settings go out as the project holds them, and only when the folder holds them so too.
      const sources = opts.forBuild ? null : await this.sourcesCopyProblem(s);
      if (sources) return stop(sources);
      // A brief or to-do list asked for goes out as the project holds it, and only when the folder holds it so too: one
      // changed outside the app and not loaded yet may no longer say what the app still does (#2194).
      const wanted = opts.privateNotes;
      const notesChanged = wanted ? await s.unloadedNotes([...(wanted.brief ? [BRIEF_FILE] : []), ...(wanted.tasks ? [TASKS_FILE] : [])]) : null;
      if (notesChanged) return stop(`${notesChanged} changed outside the app. Export again in a moment.`);
      // The export's milestone (#1156): the project as this export copies it, listed once it is delivered. One that
      // can't be saved (the list of versions unusable, the disk full, a file too large for a Git snapshot) never keeps
      // the site from being exported: the export says so. A document changed outside the app and not loaded yet stops
      // it, since the export would carry the folder's copy and the milestone the app's.
      let milestone: ExportedVersion | undefined;
      let unsaved: string | undefined;
      if (opts.milestone && opts.held) {
        try {
          const captured = await timed('export.milestone', () => s.captureExported(opts.milestone!))();
          if ('changed' in captured) return stop(`${captured.changed} changed outside the app. ${opts.publishing ? 'Publish' : 'Export'} again in a moment.`);
          milestone = captured;
          opts.held.push(milestone.release);
        } catch (e) {
          unsaved = opts.publishing ? `What is published couldn’t be saved in Saved versions: ${(e as Error).message}` : `This export couldn’t be saved in Saved versions as “${opts.milestone}”: ${(e as Error).message}`;
        }
      }
      // A publish keeps what the hand-written files held as they are copied.
      const authored = opts.publishing ? await s.authoredDigest(this.authoredHashes) : undefined;
      // The handover note (#2406) goes with an editable project, never into what builds the website.
      await timed('export.copySource', () => copyProjectSource(s.dir, dest, { handover: !opts.forBuild }))();
      // The files the fingerprints don't cover (the project's own setup files) are copied as the milestone holds them.
      if (milestone?.version.git && !(await copiedAsCaptured(s.dir, dest, milestone.files, new Set(Object.keys(milestone.version.docs))))) return stop('The project changed on disk while it was being exported. Export again.');
      // An editable project says where its site is published, so whoever takes it over can find the same one (#2655).
      if (!opts.forBuild) await writeHandoverPublication(dest, await this.handoverPublication(s));
      await writeExportedSources(dest, s.state, { keep: !opts.forBuild });
      // The icons go out with the favicon they were made from: one replaced since would go out beside icons of the
      // picture it replaced. Only while icons cannot be made at all do those the project has go out as they are.
      const iconSource = await s.siteIconSource(dest);
      if (iconSource !== s.siteIconsPublished) {
        // Being drawn again by now (a save meanwhile tried once more): the icons are ready to export in a moment.
        if (s.siteIconsDrawing(iconSource)) return stop('The site’s icons are still being made. Export again in a moment.');
        const unmade = iconSource === icons?.key && s.siteIconsUnmakeable(iconSource);
        if (!unmade) return stop('The project changed on disk while it was being exported. Export again.');
      }
      // Both exports carry the published site's generated files; the drafts stay in the canonical documents. A review
      // build carries those of the site with the drafts it shows published (#1848), worked out from the state copied.
      const drafts = opts.forBuild ? undefined : new Map<string, string>();
      // A draft moved since it was asked for is not shown, and its capture is refused (captureReviewEdition).
      const stillAt = (asked: ReadonlyMap<string, string>, address: (id: string) => string | undefined) => [...asked].flatMap(([id, route]) => (address(id) === route ? [id] : []));
      const asked = opts.reviewDrafts && { pages: stillAt(opts.reviewDrafts.pages, (id) => s.state.pages[id]?.route), entries: stillAt(opts.reviewDrafts.entries, (id) => entryAddress(s.state, id)) };
      const review = asked ? reviewState(s.state, publishedState(s.state), asked) : null;
      const shows = review && review.shown.pages.size + review.shown.entries.size ? review : undefined;
      const target = shows && publishedState(shows.state);
      // Held (Coming soon or Maintenance, #2616), the website is its holding page alone, and no page of the author's own
      // (under src/routes, or in static/) answers beside it.
      const held = opts.forBuild && opts.website && !shows && holdingMode(s.state.site) ? holdingState(target || publishedState(s.state)) : undefined;
      await timed('export.leaveOutDrafts', () => leaveOutDrafts(dest, s.state, held ?? target, drafts))();
      if (held) await timed('export.leaveOutOwnPages', () => leaveOutOwnPages(dest, held))();
      // Not the files kept only for the project's undo and saved versions (#1391), as Duplicate project leaves them out
      // (#1378): an imported file no record lists goes out while what the published site is built from names it, the
      // author's own pages and routes included. The authoring documents carry the drafts, so they keep none.
      await timed('export.retiredAssets', () => leaveOutRetiredAssets(dest, s.state, { authoring: false }))();
      // What the editor finds in code components by their markers: neither export carries a marker, whoever owns the code.
      await timed('export.markers', () => stripCodeMarkers(dest, s.state))();
      if (opts.forBuild) {
        if (!(await isTrusted(s.dir, await configHash(dest)))) return stop("This project's build settings changed outside SiteOrigin Builder. Reopen the project to review them.");
      } else await finishExportedSource(dest, s.state, starterNotice(), await syncCliText(s.state), await this.handoverHost(s));
      if (inventoryChanged(before, await timed('export.fingerprint', () => projectInventory(s.dir, { cache, settleMs: s.settleMs, roots: opts.roots }), () => ({ pass: 'after' }))())) return stop('The project changed on disk while it was being exported. Export again.');
      if (!(await s.stillOwner())) return stop(s.readOnly?.reason ?? READ_ONLY);
      // The session's state is frozen through and through, and a change makes a new one, so the state the files were
      // copied from is kept as it is: no copy of the whole project for the length of the export (#1044).
      return { ok: true as const, revision: s.revision, epoch: this.changeEpochs.get(s) ?? 0, state: s.state, ...(milestone ? { milestone } : {}), ...(authored !== undefined ? { authored } : {}), ...(unsaved ? { unsaved } : {}), ...(drafts ? { drafts } : {}), ...(shows ? { review: shows } : {}) };
    }));
  }

  /**
   * What a failed build's report needs to say who and where: the app, the system, and the folders its output may name
   * (the temporary copy that was built, the project it came from, the author's home) so none shows as an absolute path.
   */
  private buildFailureContext(staging: string, project: string, source: string): BuildFailureContext {
    const real = (p: string) => (existsSync(p) ? canonicalDir(p) : p);
    return {
      appVersion: app.getVersion(),
      platform: `${process.platform} ${process.arch}`,
      roots: [
        { path: project, label: '<project>' },
        { path: real(project), label: '<project>' },
        { path: source, label: '<project>' },
        { path: real(source), label: '<project>' },
        { path: staging, label: '<temp>' },
        { path: real(staging), label: '<temp>' },
        { path: tmpdir(), label: '<temp>' },
        { path: real(tmpdir()), label: '<temp>' },
        { path: homedir(), label: '~' }
      ]
    };
  }

  private async buildFromStaging(s: ProjectSession, staging: string, dest: string, format: ExportFormat, shown?: string[], opts: { review?: boolean; reviewDrafts?: ReviewDraftRoutes; held?: Array<() => void>; job?: SiteExportJob; aiRun?: string; deploy?: DeployRun; update?: boolean; cloudflarePages?: boolean } = {}): Promise<ExportResult> {
    const project = join(staging, 'project');
    const { job } = opts;
    // Called off (#1413, #1891): looked at between the stages, each of which stops at once or runs a moment at most.
    const calledOff = (): ExportResult | null => (!job?.signal.aborted ? null : opts.review ? { ok: false, message: BUILD_CALLED_OFF, warnings: [] } : this.calledOff(job.signal));
    // The tools copied below must be the ones set up for the package files this snapshot holds: a change to the
    // project's packages that lands from here on (#1480) calls the build off, as a reinstall does (`changed`).
    const begun = this.toolsWork.begun;
    // A review delivers nothing to visitors, so it saves no version either.
    const snap = await this.snapshotSource(s, project, { forBuild: true, ...(opts.review ? {} : { website: true }), ...(opts.review || !opts.held ? {} : { milestone: opts.deploy ? PUBLISHED_VERSION : EXPORTED_SITE, held: opts.held, ...(opts.deploy ? { publishing: true } : {}) }), ...(opts.review && opts.aiRun ? { aiRun: opts.aiRun } : {}), ...(opts.review && draftCount(opts.reviewDrafts) ? { reviewDrafts: opts.reviewDrafts } : {}) });
    if (!snap.ok) return { ok: false, message: snap.message, warnings: [] };
    // The project's own endpoints the website is built with (#3052), read from the snapshot before the build touches it.
    // Not known when one could not be read: then the endpoints are said to have changed until an export can read them.
    const endpointsBuilt = opts.review || opts.deploy ? null : endpointParts((await endpointDigests(project).catch(() => null)) ?? []);
    await settleServerHook(project);
    await settlePageModules(project);
    let off = calledOff();
    if (off) return off;
    // A review build that shows drafts (#1848) is checked and built as the site with them published: links to them
    // lead there, their pictures are kept, and nothing is withheld at their addresses.
    // A draft asked for and not shown (moved, published or gone meanwhile) is said as the pages having changed, before
    // anything the build would say about the site without it.
    if (opts.review && (snap.review ? snap.review.shown.pages.size + snap.review.shown.entries.size : 0) < draftCount(opts.reviewDrafts)) return { ok: false, message: REVIEW_DRAFTS_CHANGED, warnings: [] };
    const { revision } = snap;
    // Publish changes ran its checks on one revision (#2650): a project changed since then goes nowhere unchecked.
    if (opts.deploy?.checked !== undefined && revision !== opts.deploy.checked) return { ok: false, message: HOSTING_CHANGED_SINCE_CHECKS, warnings: [] };
    const state = snap.review?.state ?? snap.state;
    // The library's size, beside the bytes the export reads (scripts/perf/README.md).
    if (perf.on) perf.mark('export.library', { files: Object.values(state.assets.assets).length, bytes: Object.values(state.assets.assets).reduce((n, a) => n + (a.bytes || 0), 0) });
    // Coming soon or Maintenance (#2616): visitors get the holding page alone, made from the snapshot as it was copied
    // (snapshotSourceNow), so nothing of the whole site stops it.
    const holding = !opts.review && holdingMode(state.site) !== null;
    // The snapshot may differ from what the export was started on (the folder picker gives the project time to
    // change): check its links to drafts again, and that it publishes the pages the author was shown.
    const draftStop = holding ? null : (draftLinksStop(state) ?? publishedChanged(state, shown));
    if (draftStop) return { ok: false, ...draftStop };
    // The published pages and the old addresses that lead to them, whose drafts are kept back.
    const published = publishedState(state);
    // What visitors get: those, or the holding website.
    const live = holding ? holdingState(published) : published;
    // Password protected, delivered for the host to check (#2620): a host's own protection the author confirmed, or a
    // static website exported for any host, not for Cloudflare Pages (#3101). Its files hold no gate.
    const hostChecks = opts.deploy ? opts.deploy.hostProtected === true && isPasswordHost(opts.deploy.provider) : !opts.cloudflarePages && passwordLeftToHost(live.site);
    // Password protected (#2618, #2619): otherwise the whole website, delivered only where its password is checked (a
    // Node.js server, Cloudflare Pages or a Cloudflare Worker), and only once a password is set; anywhere else would put
    // it live open.
    const locked = !opts.review && passwordProtected(state.site) && !hostChecks;
    const lockStop = !locked ? null : opts.deploy ? passwordPublishStop(state.site, opts.deploy.provider, HOSTING_PROVIDER_LABELS[opts.deploy.provider], false) : passwordDeliveryStop(state.site, runsOnNode(live.site) ? 'node' : 'static');
    if (lockStop) return { ok: false, message: lockStop, warnings: [] };
    // A demo store's website (#3218), checked again on the snapshot: one connected since the request was checked stops it.
    const demoStop = opts.review ? null : shopifyDeliveryStop(state.site.shopify, this.shopifyDemoAllowed());
    if (demoStop) return { ok: false, message: demoStop, warnings: [] };
    // Published the way Site settings › Deployment says (#2492, #2522): checked on the snapshot, which may have changed since.
    if (opts.deploy && (runsOnNode(live.site) ? 'full' : 'static') !== opts.deploy.mode) return { ok: false, message: hostingModeMismatch(opts.deploy.mode), warnings: [] };
    // A static site goes out as the copy it is built from holds it (#2798): a server hook of the author's own in it, come
    // since the request was checked, stops it, as it would never run. Staging writes the generated hook into the copy
    // for itself, so only a hook under another name counts there; one of the author's at the generated hook's own path
    // is found in the project when the request is checked.
    if (opts.deploy?.mode === 'static') {
      const hook = stagedServerHook(project);
      if (hook && publishDeployTarget(live.site, { routes: [], hook }, (await loadSettings()).settings.developerMode === true) === 'node') return { ok: false, message: hostingHookNeedsServer(hook), warnings: [] };
    }
    // Built with the Public URL the author saw as they asked (#2641): a file changed outside the editor meanwhile stops it.
    if (opts.deploy?.publicUrl !== undefined && (state.site.baseUrl ?? '') !== opts.deploy.publicUrl) return { ok: false, message: PUBLIC_URL_CHANGED, warnings: [] };
    // A static site goes to its host with that host's redirect rules, or not at all (#2642).
    const rulesStop = opts.deploy && !runsOnNode(live.site) ? await hostRulesStop(project, live, opts.deploy.provider) : null;
    if (rulesStop) return { ok: false, message: rulesStop, warnings: [] };
    // The build is opened in Builder's hidden windows (its pages checked, a review photographed): none reports a visit
    // to the site's own self-hosted analytics either.
    rememberOwnIntegrations(live.site);
    // A 404.html of the author's own would stop the build from writing the generated one.
    const ownNotFound = ownNotFoundFileStop(project);
    if (ownNotFound) return { ok: false, message: ownNotFound, warnings: [] };
    // A file of the author's own at a draft's address the website answers at (an old address kept working there) would
    // be built with the website's page there: the built page alone cannot tell (#1363).
    const around = await answeredAddressFile(project, state, published);
    if (around) return { ok: false, message: `The website has ${around.file} at ${around.route}, the address of the draft ${around.draft}. Remove or move the file, then export again.`, warnings: [] };
    // A Node.js server runs the project's own endpoints when visitors ask (#1481): one whose route can answer at a
    // draft's address, or at an old address that leads to one, would publish what the author kept back, and no built
    // file shows it.
    if (runsOnNode(live.site)) {
      const endpoints = await listEndpoints(project);
      for (const { route, draft } of withheldRoutes(state, published)) {
        const answering = endpoints.find((e) => endpointAnswers(e.route, route));
        if (answering) return { ok: false, message: `The API endpoint ${answering.file} can answer at ${route}, the address of the draft ${draft}, so the Node.js server would publish it. Move the endpoint, or publish the draft, then export again.`, warnings: [] };
      }
    }
    // An image file the site uses but the folder does not have fails the build without naming the picture: stop first,
    // naming it. The staged copy is checked, not what Project health last saw, so the answer is right for this export.
    // What the website is made from: the snapshot, or while held the holding website, which uses the logo and favicon alone.
    const website = holding ? live : state;
    const missingFiles = await timed('export.assets.missing', () => missingWebsiteAssets(project, website))();
    const missing = missingFiles.filter((m) => m.used);
    if (missing.length) {
      void this.checkAssetFiles(s);
      return { ok: false, ...missingAssetsStop(missing), assetId: missing[0].asset.id };
    }
    // The snapshot keeps the whole library, as the editable project does; visitors get only the files the site uses.
    // Credits are read first: a page can use a responsive copy whose original is pruned.
    const credits = await timed('export.assets.credits', () => variantCredits(project, website))();
    const omitted = await timed('export.assets.prune', () => pruneWebsiteAssets(project, website))();
    // What visitors download carries no location or device metadata; the project's own photos keep theirs.
    const photos = await timed('export.assets.photos', () => cleanWebsitePhotos(project, website, credits))();
    // Nor do its videos and recordings carry where they were recorded, or what recorded them (#2197).
    const media = await timed('export.assets.media', () => cleanWebsiteMedia(project, website))();
    const unclean = uncleanableMessage(photos, media);
    if (unclean) return { ok: false, message: unclean, warnings: [] };
    // The feed says each episode's size as its recording now ships (#2207).
    await timed('export.feedSizes', () => shipFeedSizes(project, website))();
    if ((off = calledOff())) return off;
    // The build gets its own copy of the tools: what they write must not land in the project, which may have been
    // taken over by the time the build starts. The copy is kept between exports, checked against the project's tools.
    // Only tools that are set up, copied while nothing was setting them up or reinstalling them (#1395): a copy made
    // while one of those ran may hold some files from before it and some from after, or none at all.
    const unready = await this.toolsUnready(s);
    if (unready) return { ok: false, message: unready, warnings: [] };
    const changed = () => this.toolsWork.begun !== begun || this.toolsWork.running > 0;
    let tools: BuildTools;
    try {
      tools = await timed('export.copyTools', () => (this.keptTools ??= new KeptTools(join(this.stagingRoot(), 'tools'))).take(s.dir, project, s.settleMs))();
    } catch (e) {
      if (changed()) return { ok: false, message: TOOLS_SETTING_UP, warnings: [] };
      return { ok: false, message: TOOLS_MISSING, warnings: [(e as Error).message] };
    }
    // The copy is thrown away with the staging folder, and never kept for the next export. Another app that took the
    // project over meanwhile may be changing its tools where this app's count cannot see.
    if (changed()) return { ok: false, message: TOOLS_SETTING_UP, warnings: [] };
    if (this.session !== s) return { ok: false, message: 'The project was closed before the website was built.', warnings: [] };
    if (!(await s.stillOwner())) return { ok: false, message: s.readOnly?.reason ?? READ_ONLY, warnings: [] };
    // Called off meanwhile (#1413, #1891), no build starts; one under way is stopped, its worker ended.
    if ((off = calledOff())) return off;
    // The variables the site's endpoints declare (#3055), read before the build can touch the staged copy: a Node.js
    // server names them in its README, its .env.example and the note on how to start it. Names only, never .env. Held,
    // it has no endpoints of the author's own to read them.
    const envNames = runsOnNode(live.site) && !opts.deploy && !holding ? await nodeServerEnvNames(project) : [];
    // A static website has its public variables built in (#3041): those the copy's declarations name (src/env-names.json)
    // with the values .env on this computer gives them, read from the project, as the copy has no .env. Only public ones:
    // no private value ever reaches the build this way. A site with a server, a Node.js server's included, reads them
    // where it runs, as it does its private ones. A holding page reads none of the site's, so for one they are given
    // as far as they can be read, and none missing, or a .env that can't be read, stops it or is said.
    let publicEnv: { values: Record<string, string>; missing: string[] } = { values: {}, missing: [] };
    if (!runsOnNode(live.site)) {
      try {
        publicEnv = await readPublicEnvValues(s.dir, await readDeclaredEnvNames(project));
      } catch (e) {
        if (!holding) return { ok: false, message: `The website’s public variables could not be read from this project’s .env, so it wasn’t built. ${e instanceof Error ? e.message : String(e)}`, warnings: [] };
      }
    }
    job?.stage({ phase: 'build' });
    // A full site (#2522, #2524) is built with the host's own SvelteKit adapter (hostingServerBuilder) in place of
    // adapter-node, then checked below as every website is, in the folders that adapter writes, and handed over with
    // its server code.
    const host = opts.deploy?.mode === 'full' ? opts.deploy.provider : null;
    const serverBuilder = opts.deploy?.server;
    if (host && !serverBuilder) return { ok: false, message: 'Publishing a site with a server is not available yet.', warnings: [] };
    const build =
      host && serverBuilder
        ? await timed('export.serverBuild', () => serverBuilder({ projectDir: project, provider: host, signal: job?.signal ?? new AbortController().signal }).catch((e: unknown): BuildOutcome => ({ ok: false, error: e instanceof Error ? e.message : String(e), logs: [], exited: true })), (b) => ({ ok: b?.ok ?? false }))()
        : await timed('export.build', () => buildProject(project, job?.signal, { publicEnv: publicEnv.values }), (b) => ({ ok: b?.ok ?? false, ...(b?.cancelled ? { cancelled: true } : {}) }))();
    // Kept for the next export only once the build's worker is gone, so nothing it ran is still writing in the copy. A
    // Node.js server keeps them until its pages have been opened: the packages its server code imports at run time
    // (the project's own dependencies, which adapter-node leaves out of its bundle) are loaded from them. A host's
    // build keeps them until it has been handed over, for the same packages.
    const keepTools = () => (build.exited ? timed('export.keepTools', () => tools.keep())() : Promise.resolve());
    const node = runsOnNode(live.site);
    if (!node) await keepTools();
    // Called off, the build is not explained as a failure, nor used if it finished just as the word came.
    if ((off = calledOff())) return off;
    if (!build.ok) return { ok: false, ...explainBuildFailure(live, build, this.buildFailureContext(staging, project, s.dir)) };
    // Maintenance (#2617): where code runs in front of the site's files (a Node.js server, a Cloudflare Worker), every
    // address answers HTTP 503 with the holding page, set up in the build before anything in it is listed or checked.
    const unavailable = holding && answersUnavailable(live.site, host ? holdingServerOf(host, 'full') : node ? 'node' : 'static');
    if (unavailable) {
      try {
        // The 503 says noindex as the holding page does while it is hidden from search engines (#2956).
        const noindex = holdingNoindex(live.site);
        if (host === 'cloudflare') await answerMaintenanceOnWorker(join(project, '.svelte-kit', 'cloudflare', 'worker'), join(project, '.svelte-kit', 'cloudflare', 'client'), basePath(state), await builtAppDir(project), noindex);
        else await answerMaintenanceOnNode(join(project, 'build'), basePath(state), noindex);
      } catch (e) {
        if (e instanceof MaintenanceBuildError) return { ok: false, message: e.message, warnings: [] };
        throw e;
      }
    }
    // Password protected (#2618): the password is checked in front of everything the Node.js server sends, set up in
    // the build before anything in it is listed or checked. Its session key lets the checks below open its pages.
    let sessionKey: string | undefined;
    if (locked && (node || host)) {
      try {
        // A full site on a Cloudflare Worker (#2619): the check runs first, in front of its static assets too.
        if (host === 'cloudflare') await protectWorkerSite(join(project, '.svelte-kit', 'cloudflare', 'worker'), join(project, '.svelte-kit', 'cloudflare', 'client'), basePath(state), live, sitePassword(state.site)!);
        else if (!host) ({ key: sessionKey } = await protectNodeServer(join(project, 'build'), basePath(state), live, sitePassword(state.site)!));
        else return { ok: false, message: passwordDeliveryStop(state.site, 'host', host) ?? 'Password protected is on, but this host can’t check a password, so nothing was published.', warnings: [] };
      } catch (e) {
        if (e instanceof PasswordBuildError) return { ok: false, message: e.message, warnings: [] };
        throw e;
      }
    }
    job?.stage({ phase: 'verify' });
    // A host's build (#2524) is found where its adapter wrote it (hosting/server-build.ts): its served files together
    // in one folder (a web server's Node.js app keeps its client files and pages in one each), the site's sub-path
    // inside it, beside its server code and the host's configuration. Every file SvelteKit built for visitors must be
    // among them.
    let hostBuild: LocatedServerBuild | null = null;
    const mount = basePath(state).split('/').filter(Boolean);
    if (host) {
      try {
        hostBuild = await locateServerBuild(project, host);
        const unserved = await unservedBuiltFile(project, { client: join(hostBuild.served.client, ...mount), prerendered: join(hostBuild.served.prerendered, ...mount) }, host);
        if (unserved) return { ok: false, message: `The website’s build for ${SERVER_HOST_NAMES[host]} is missing ${unserved}, which SvelteKit built for visitors, so it was not published. Publish again.`, warnings: [] };
      } catch (e) {
        if (e instanceof ServerBuildError) return { ok: false, message: e.message, warnings: [] };
        throw e;
      }
      if ((off = calledOff())) return off;
    }
    const out = hostBuild ? hostBuild.assetsRoot : join(project, 'build');
    // A host's build that serves its files and pages from one folder (Vercel's, Netlify's, a Cloudflare Worker's), where
    // a file of the site's own and a page of the same name are one file. A web server's Node.js app is adapter-node's
    // build (#3337), served by the server itself as a Node.js server's is.
    const oneFolder = !!hostBuild && hostBuild.served.client === hostBuild.served.prerendered;
    // A Node.js server (shared/deploy-target.ts) keeps its prerendered pages and its assets in folders of their own,
    // each under the site's sub-path, beside the server that answers everything else (adapter-node).
    const pagesRoot = hostBuild ? join(hostBuild.served.prerendered, ...mount) : node ? join(out, 'prerendered', ...mount) : out;
    const publicRoots = oneFolder ? [pagesRoot] : hostBuild ? [pagesRoot, join(hostBuild.served.client, ...mount)] : node ? [pagesRoot, join(out, 'client', ...mount)] : [out];
    // Vercel's redirect rules go beside the website's files, where it reads them. A Node.js server reads none.
    const vercelStop = node ? null : await deliverVercelConfig(project, out, live, opts.deploy?.provider ?? null);
    if (vercelStop) return { ok: false, message: vercelStop, warnings: [] };
    // What the export says about what it delivered, in order, with where to fix what the editor can fix.
    const notes: ExportNote[] = [];
    const warn = (...messages: string[]) => void notes.push(...messages.map((message) => ({ message })));
    const warnings = () => notes.map((n) => n.message);
    if (snap.unsaved) warn(snap.unsaved);
    // A public variable .env on this computer doesn't set went out without a value: the site's code reads none (#3041).
    if (!opts.review && !holding && publicEnv.missing.length) notes.push({ message: publicEnvMissingNote(publicEnv.missing, opts.deploy ? 'publish' : 'export'), destination: { kind: 'siteSection', section: 'site-endpoints' } });
    if (!opts.review && !opts.deploy && hostChecks && passwordProtected(live.site)) notes.push({ message: HOST_PASSWORD_EXPORT_NOTE, destination: { kind: 'site', field: 'visibility' } });
    notes.push(...hostRuleMessages(live).map((message): ExportNote => ({ message, destination: { kind: 'site', field: 'redirects' } })));
    // Only Apache and LiteSpeed read .htaccess: a full site's host would serve one the build carries (the project's own,
    // in static/; a site with a server gets none generated) as a public file (#2643), and its build has already listed
    // its files, so its publish stops. A Node.js server of its own serves no file whose name starts with a dot.
    // A host's adapter may put the static files at the root of its served folder or under the site's sub-path. adapter-node
    // on a web server serves no file whose name starts with a dot either, and an app's folder holds none of the build's (#3339).
    if (oneFolder && host) {
      const strays = await Promise.all([...new Set([out, pagesRoot])].map((root) => fs.lstat(join(root, '.htaccess')).catch(() => null)));
      if (strays.some(Boolean)) return { ok: false, message: `The website has its own static/.htaccess, which only Apache and LiteSpeed read and ${SERVER_HOST_NAMES[host]} would serve as a public file, so nothing was published. Delete it or move it out of static/, then publish again.`, warnings: [] };
    }
    // A static website carries every host's rule files (#3101): one published straight to a host leaves out those it
    // would serve as public files. An export keeps them all, for whichever host it goes to.
    if (opts.deploy?.mode === 'static')
      for (const name of otherHostsFiles(opts.deploy.provider)) {
        const there = join(out, name);
        if ((await fs.lstat(there).catch(() => null))?.isFile()) await fs.unlink(there);
      }
    // Every built file is read once, as it is cleaned (the images the build brought in from somewhere other than the
    // cleaned sources: a package, generated code). What the checks below need of each is noted then, from the file as
    // the build wrote it; they still decide in their own order, and read what the pass did not see.
    const builtRel = (file: string) => (file.startsWith(out + sep) ? file.slice(out.length + 1).split(sep).join('/') : '');
    const pageFile = (route: string) => join(pagesRoot, route === '/' ? 'index.html' : join(route, 'index.html'));
    const notFoundRel = builtRel(join(pagesRoot, NOT_FOUND_FILE));
    // A file of the site's own (static/) that adapter-node would send at a page's address in place of the page.
    // Spelled exactly: adapter-node keys its files by their names, case and all, whatever the disk compares. A host's
    // adapter writes the site's files and its pages into one folder, so the page's file is written over one of the
    // same name and the built folder cannot tell: the project's static/ is looked at instead.
    const shadowRoot = oneFolder ? join(project, 'static') : node ? publicRoots[1] : null;
    // A host serves `about.html` and `about/index.html` apart, so only the page's own file can clash there; on a disk
    // that ignores case, its adapter writes the page over a file spelled otherwise and keeps that spelling
    // (static/about/Index.html), so any spelling of it counts.
    const shadowing = (route: string) =>
      oneFolder
        ? [join(shadowRoot!, route, 'index.html')].find((f) => isPlainFile(f))
        : shadowRoot
          ? [join(shadowRoot, route, 'index.html'), ...(route === '/' ? [] : [join(shadowRoot, `${route.replace(/\/$/, '')}.html`)])].find((f) => isPlainFile(f) && spelledExactly(shadowRoot, f))
          : undefined;
    const shadowStop = (route: string, file: string) => ({
      ok: false as const,
      message: oneFolder
        ? `The website has its own file ${file.slice(shadowRoot!.length + 1).split(sep).join('/')} in static/, at ${route}, the address of a page, so the host would serve only one of them. Remove or rename the file, then export again.`
        : `The website has its own file ${file.slice(shadowRoot!.length + 1).split(sep).join('/')} in static/, which the Node.js server would send at ${route} in place of the page there. Remove or rename the file, then export again.`,
      warnings: warnings()
    });
    // What a Node.js server's build would need rewritten to be cleaned: it records every file's size and hash as it
    // is built, so nothing is rewritten in it, and the export stops instead.
    const unrewritten: string[] = [];
    const pageAt = new Map(live.site.pageOrder.map((id) => [builtRel(pageFile(live.pages[id].route)), live.pages[id]]));
    const builtPages = new Map<string, { markup: boolean; language: string | null }>();
    const scripts = new Map<string, boolean>();
    let notFoundSeen: string | undefined;
    // Whether a page the website ships sends a form through Netlify Forms, which its preview cannot deliver (#1875).
    let netlifyForms = false;
    // A failure to write a cleaned file is said where the cleaning used to be, after the checks that came before it.
    let cleaningFailed: { error: unknown } | null = null;
    const unchecked = await timed('export.verify.cleanBuilt', () =>
      cleanBuiltSite(out, (rel, bytes) => {
        if (rel.endsWith('.html')) {
          const html = bytes.toString('utf8');
          const page = pageAt.get(rel);
          builtPages.set(rel, { markup: editorMarkup(html), language: page ? pageLanguageWarning(live, page, html) : null });
          if (rel === notFoundRel) notFoundSeen = html;
          netlifyForms ||= netlifyFormMarkup(html);
        } else if (rel.endsWith('.js')) scripts.set(rel, editorScript(bytes.toString('utf8')));
      }, { ...(node ? { unrewritten } : {}), ...(job ? { signal: job.signal } : {}) }).catch((error: unknown) => {
        cleaningFailed = { error };
        return [] as string[];
      })
    )();
    if ((off = calledOff())) return off;
    /** What the pass noted of a built page, or what it says when read now. */
    const pageAtFile = async (file: string) => {
      const seen = builtPages.get(builtRel(file));
      if (seen) return seen;
      const html = await readExportFile(file, 'utf8');
      const page = pageAt.get(builtRel(file));
      return { markup: editorMarkup(html), language: page ? pageLanguageWarning(live, page, html) : null };
    };
    // Verify page inventory.
    for (const id of live.site.pageOrder) {
      const p = live.pages[id];
      const file = pageFile(p.route);
      if (!existsSync(file)) return { ok: false, message: `The build is missing ${p.route}.`, warnings: warnings() };
      const shadow = shadowing(p.route);
      if (shadow) return shadowStop(p.route, shadow);
      const built = await pageAtFile(file);
      if (built.markup) return { ok: false, message: `Editor-only markup was found in ${p.route}. Export aborted.`, warnings: warnings() };
      if (built.language) warn(built.language);
    }
    // Every published collection entry is a page of its own.
    for (const { route } of siteEntries(live)) {
      const file = join(pagesRoot, route, 'index.html');
      if (!existsSync(file)) return { ok: false, message: `The build is missing ${route}.`, warnings: warnings() };
      const shadow = shadowing(route);
      if (shadow) return shadowStop(route, shadow);
      if ((await pageAtFile(file)).markup) return { ok: false, message: `Editor-only markup was found in ${route}. Export aborted.`, warnings: warnings() };
    }
    // So is each page of every collection's index and category archives.
    for (const { route } of archivePages(live)) {
      const file = join(pagesRoot, route, 'index.html');
      if (!existsSync(file)) return { ok: false, message: `The build is missing ${route}.`, warnings: warnings() };
      const shadow = shadowing(route);
      if (shadow) return shadowStop(route, shadow);
      if ((await pageAtFile(file)).markup) return { ok: false, message: `Editor-only markup was found in ${route}. Export aborted.`, warnings: warnings() };
    }
    // Old addresses kept working are pages of their own on a static host: each must be there to send visitors on. A
    // Node.js server answers each with a permanent redirect instead (generateRedirectModule), which a prerendered
    // page there would take the place of; the server's own answer is checked once it runs (openBuiltPages).
    for (const { from, temporary } of liveRedirects(live)) {
      // A file's old address has no page: nothing may be there, or it would answer in place of the redirect.
      if (isFileAddress(from)) {
        if (fileAtAddress(publicRoots, from)) return { ok: false, message: `The website has its own file at ${from}, an old address that should send visitors on. Remove or rename the file in static/, or remove the redirect, then export again.`, warnings: warnings() };
        continue;
      }
      const file = join(pagesRoot, from, 'index.html');
      const shadow = shadowing(from);
      if (shadow) return shadowStop(from, shadow);
      if (node) {
        // A host also serves `old.html` at `old/` before its server code is asked (Cloudflare moves one address to the other).
        const asHtml = oneFolder && from !== '/' ? join(pagesRoot, `${from.replace(/\/$/, '')}.html`) : null;
        if (existsSync(file) || (asHtml && isPlainFile(asHtml))) return { ok: false, message: `The build has a page at ${from}, an old address ${hostBuild ? 'the website’s server code' : 'the Node.js server'} should answer with a ${temporary ? 'temporary' : 'permanent'} redirect. Remove what puts the page there, then export again.`, warnings: warnings() };
        continue;
      }
      if (!existsSync(file)) return { ok: false, message: `The build is missing ${from}, an old address that should send visitors on.`, warnings: warnings() };
      if ((await pageAtFile(file)).markup) return { ok: false, message: `Editor-only markup was found in ${from}. Export aborted.`, warnings: warnings() };
    }
    // Nothing may answer at a draft's address, or at an old address that leads to one: a file of the same name in
    // static/, say, would publish the address the author kept back.
    // An archive page, or an old address kept working, the website has at such an address is its own
    // (route/index.html); any other file there is not.
    for (const { route, draft, answered } of withheldRoutes(state, published)) {
      // A Node.js server answers from its pages' folder and its assets' alike.
      for (const root of publicRoots) {
        if ((!answered && existsSync(join(root, route, 'index.html'))) || existsSync(join(root, `${route.replace(/\/$/, '')}.html`)) || (isFileAddress(route) && fileAtAddress([root], route)))
          return { ok: false, message: `The website has a page at ${route}, which leads to the draft ${draft}. Remove the file that puts it there, then export again.`, warnings: warnings() };
        // The website never writes a Markdown copy at such an address (an archive page has none): one there is a file of the draft's.
        if (isPlainFile(join(root, markdownMirrorRoute(route))))
          return { ok: false, message: `The website has a Markdown copy of the draft ${draft} at ${markdownMirrorRoute(route)}. Remove the file that puts it there, then export again.`, warnings: warnings() };
      }
    }
    // The not-found page, which hosts show at any address the site does not have (null when it is no plain file).
    const notFound = notFoundSeen ?? (await readNotFoundPage(pagesRoot));
    const notFoundStop = notFoundPageProblem(notFound);
    if (notFoundStop || notFound === null) return { ok: false, message: notFoundStop ?? '', warnings: warnings() };
    // Held (#2616), Home and every missing address show the holding page, and no other page may answer beside it: one
    // the build still has, among the files it serves, came from the author's own build setup, which the export can only
    // point out.
    if (holding) {
      const label = SITE_VISIBILITY_LABELS[holdingMode(state.site)!];
      const homeRel = builtRel(pageFile('/'));
      const isHolding = (html: string | null | undefined) => !!html && new RegExp(`class="[^"]*\\b${HOLDING_PAGE_CLASS}\\b`).test(html);
      const homeHtml = await readExportFile(pageFile('/'), 'utf8').catch(() => null);
      if (!isHolding(homeHtml) || !isHolding(notFound)) return { ok: false, message: `${label} is on, but the website’s ${isHolding(homeHtml) ? 'not-found page' : 'home page'} isn’t the holding page, so it wasn’t exported. Export again.`, warnings: warnings() };
      // Each served page by its address: under the folders visitors are served from (a Node.js server's own code is not).
      // A host serves the whole folder its build uploads, around the site's sub-path too.
      const served = oneFolder ? [''] : publicRoots.map((root) => builtRel(root));
      const address = (rel: string) => {
        const root = served.find((r) => !r || rel.startsWith(r + '/'));
        return root === undefined ? null : '/' + (root ? rel.slice(root.length + 1) : rel);
      };
      const others = [...builtPages.keys()]
        .filter((rel) => rel !== homeRel && rel !== notFoundRel)
        .flatMap((rel) => address(rel) ?? [])
        .sort();
      if (others.length) {
        const named = others.slice(0, 3).join(', ') + (others.length > 3 ? ` and ${others.length - 3} more` : '');
        warn(`${label} is on, but the website still has ${others.length === 1 ? 'a page' : 'pages'} visitors can open: ${named}. Remove what puts ${others.length === 1 ? 'it' : 'them'} in the build to keep everyone on the holding page.`);
      }
    }
    perf.mark('export.verify.pagesChecked');
    for (const f of await listFiles(out)) {
      if (/\.(m?js|cjs)$/.test(f) && (scripts.get(builtRel(join(out, f))) ?? editorScript(await readExportFile(join(out, f), 'utf8')))) return { ok: false, message: 'Editor-only code was found in the build. Export aborted.', warnings: warnings() };
    }
    // A host's server code and configuration go out too, beside its served files.
    for (const f of hostBuild?.code ?? []) {
      if (/\.(m?js|cjs)$/.test(f) && editorScript(await readExportFile(f, 'utf8'))) return { ok: false, message: 'Editor-only code was found in the build. Export aborted.', warnings: warnings() };
    }
    perf.mark('export.verify.scriptsChecked');
    if (cleaningFailed) throw (cleaningFailed as { error: unknown }).error;
    if (unchecked.length) return { ok: false, message: builtPhotosMessage(unchecked), warnings: warnings() };
    if (unrewritten.length) return { ok: false, message: nodeUncleanedMessage(unrewritten, host ? SERVER_HOST_NAMES[host] : undefined), warnings: warnings() };
    // A form visitors cannot send leads the notes: enquiries that fail are what the author most needs to know about.
    // So does a Site search whose every search fails: SearchSocket chosen with no address that works (#1903).
    // Held, the website has neither (#2616).
    const searchFails = holding ? null : searchSocketNote(state);
    notes.unshift(...(holding ? [] : withHostFormNotes(websiteFormNotes(state), hostFormNotes(state, opts.deploy?.provider))), ...(searchFails ? [searchFails] : []));
    const noPublicUrl = publicUrlNote(state);
    if (noPublicUrl) notes.push(noPublicUrl);
    const placeholders = placeholderImageCount(live);
    if (placeholders) warn(placeholders === 1 ? 'One image has not been chosen yet and shows a placeholder.' : `${placeholders} images have not been chosen yet and show placeholders.`);
    // The holding page has no content of its own to be blank (#2616).
    warn(...(holding ? [] : blankPageWarnings(live)), ...unlinkedButtonWarnings(live), ...unlinkedMenuLinkWarnings(live), ...emptySectionWarnings(live));
    notes.push(...formNameNotes(live));
    warn(...runtimeFontWarnings(live));
    const absent = new Set(missingFiles.filter((m) => m.missing.original).map((m) => m.asset.id));
    warn(...assetSizeWarnings(website, omitted, absent));
    warn(...missingUnusedWarnings(missingFiles));
    const left = omittedAssetsWarning(omitted);
    if (left) warn(left);
    const located = locationRemovedNote(photos.located);
    if (located) warn(located);
    const recorded = mediaLocationRemovedNote(media.located);
    if (recorded) warn(recorded);
    const relative = notFoundAddressWarning(notFound);
    if (relative) notes.push({ message: relative, destination: { kind: 'site', field: 'notFound' } });
    const pages = live.site.pageOrder.length;
    // The store's pages the build made (#3605), by their files under the folder the pages are in: a static website's
    // product and collection pages, none of a Node.js server's, which makes them as visitors open them. A file of the
    // site's own in static/, copied in beside them, is none of them.
    // Pages outside the folder the build was read in are none of its.
    const homeFile = builtRel(join(pagesRoot, 'index.html'));
    const pagesPrefix = homeFile.slice(0, -'index.html'.length);
    const madePages = homeFile ? [...builtPages.keys()].flatMap((rel) => (rel.startsWith(pagesPrefix) && !isPlainFile(join(project, 'static', ...rel.slice(pagesPrefix.length).split('/'))) ? [rel.slice(pagesPrefix.length)] : [])) : [];
    const store = builtStore(live.site, siteOwnRoutes(live), madePages);
    // In the Export dialog's words: "3 pages and 3 entries from Posts", "3 pages and the shop, with pages for 48 products".
    const exported = exportedCounts(pages, siteEntries(live), store);
    // A page can fail only in a browser (a code component's $effect that writes what it reads never runs while the site
    // is built), when SvelteKit puts the site's error page in place of all of it: each page is opened as a visitor's
    // browser opens it, before anything is delivered (#1534). A review build is pictured, and shows it there.
    // What a first visit to each page downloads is measured as it is opened (#1488), and read before the website moves.
    // Pages it could not open are not a note about the website: the result says the check is incomplete apart from what
    // was delivered, and lists every one of them, to check again or by hand (#1890).
    let measured: PerformanceReport | null = null;
    let browserCheck: ExportBrowserCheck | undefined;
    const openPages = async () => {
      const opened = await timed('export.verify.browser', () => this.openBuiltPages(s, out, live, node, job, unavailable, sessionKey))();
      const unchecked: ExportBrowserCheck | undefined = opened.unchecked?.length ? { id: randomUUID(), total: reviewPages(live).length, basePath: basePath(state), ...(node ? { nodeServer: true } : {}), unchecked: opened.unchecked, failed: [] } : undefined;
      return { opened, unchecked };
    };
    // Published straight to a host as a static website, its pages are opened once it is known to be sent: one the host
    // already serves is sent to no visitor, nor opened. Password protected on Cloudflare Pages has its gate written once
    // its pages were opened, below, so they are opened here.
    const pagesLater = !!opts.deploy && !opts.review && !hostBuild && !locked;
    // A host's build runs only at the host (a Cloudflare Worker, Vercel's and Netlify's functions): its pages are
    // checked there once it went live (hosting/smoke.ts).
    if (!opts.review && !hostBuild && !pagesLater) {
      const { opened, unchecked } = await openPages();
      // Called off while its pages were being opened: what was opened says nothing, and nothing goes on to be saved.
      if ((off = calledOff())) return off;
      if (opened.stop) return { ok: false, ...opened.stop };
      browserCheck = unchecked;
      if (opened.checks) measured = await this.measuredPerformance(out, live, revision, opened.checks, opts.deploy?.provider);
    }
    // Password protected on Cloudflare Pages (#2619): the check Pages runs in front of the static website, written once
    // its pages have been checked as they are, before anything is handed over or put in place.
    if (locked && !node && !hostBuild) {
      try {
        await protectPagesSite(out, basePath(state), live, sitePassword(state.site)!);
      } catch (e) {
        if (e instanceof PasswordBuildError) return { ok: false, message: e.message, warnings: warnings() };
        throw e;
      }
      if (!opts.deploy)
        notes.push({
          message: `Password protected is on: the website’s _worker.js asks for the password on Cloudflare Pages, and nowhere else. Upload the whole folder to a Pages project (by Direct Upload or wrangler pages deploy), and set the project to Fail closed in its settings, so it stays locked once the account’s free requests run out. ${CLOUDFLARE_PASSWORD_COST}`
        });
    }
    // Published straight to a host (#2492): the checked build is handed over from the staging copy, and nothing of a
    // local export (a folder, a preview, Recent exports) is made.
    if (opts.deploy) {
      try {
        const sent: PublishCapture = { print: websitePrint(snap.state), authored: snap.authored ?? null, ...(snap.milestone ? { milestone: snap.milestone } : {}) };
        const checkPages = async () => {
          const { opened, unchecked } = await openPages();
          return opened.stop ? { stop: opened.stop } : unchecked ? { browserCheck: unchecked } : {};
        };
        return await opts.deploy.handoff({
          out,
          ...(hostBuild ? { server: { build: hostBuild.build, within: project } } : {}),
          live,
          state,
          revision,
          notes,
          warn,
          sent,
          ...(browserCheck ? { browserCheck } : {}),
          ...(pagesLater ? { checkPages } : {}),
          ...(netlifyForms && opts.deploy.provider === 'netlify' ? { netlifyForms: true as const } : {})
        });
      } finally {
        if (node) await keepTools();
      }
    }
    job?.stage({ phase: 'package' });
    if (node) await keepTools();
    // A Node.js server goes out ready to start: the package file that runs it, and how. Its package files (the
    // packages its server code imports, and their lockfile) are checked as published ones are, for an address with a
    // password or token in it.
    if (node) {
      const problem = await writeNodeServerFiles(out, live, project, locked, envNames);
      if (problem) return { ok: false, message: problem, warnings: warnings() };
      for (const name of ['package.json', 'package-lock.json']) {
        const file = join(out, name);
        if (!existsSync(file)) continue;
        // Held to a lockfile's rules, which also read a token in an address's query, whichever file it is.
        if (await credentialProblem([{ path: `${name}/package-lock.json`, read: () => fs.readFile(file) }], []))
          return { ok: false, message: `The Node.js server would go out with a ${name} that names a package address with a password or token in it. Install that package from an address without one, then export again.`, warnings: warnings() };
      }
    }
    if ((off = calledOff())) return off;
    // Called off as it is put in place, it says so; once in place, it is delivered whatever is asked of it since.
    // The files the host or crawlers read only at a root, listed while the built website is still in `out` (#2291).
    const rootFiles = node ? [] : rootOnlyFiles(out);
    // A website folder is remembered with the files it was given, so exporting into it again updates it (#2300).
    const delivered = format === 'folder' && !opts.review ? await hashSiteFiles(out, () => !!job?.signal.aborted) : null;
    if ((off = calledOff())) return off;
    // Only regular files can be told apart from the author's own once delivered: a build with links in it goes to a new folder.
    // A folder that held a static website may still be sent as it is by a web server, and a Node.js server already
    // running from one that asked no password keeps sending its files until it restarts: either way the new pages would
    // go out with no password asked. Only a folder that already holds a Password protected server is updated in place.
    // Nor is a folder for Cloudflare Pages that holds a file Pages would route by or run in place of the check, which an
    // update in place would keep (#2619).
    const strayServerFile = locked && !node && opts.update ? PAGES_SERVER_FILES.find((name) => name !== PAGES_GATE_FILE && existsSync(join(dest, name))) : undefined;
    if (strayServerFile) return { ok: false, message: `Password protected is on, and this folder holds ${strayServerFile}, which Cloudflare Pages would run or route by in place of the password check. Choose a new folder for the website, or remove the file, then export again.`, warnings: warnings() };
    // Nor a _redirects of the folder's own that the website has none to replace, with a rule that would show another
    // address's content at one the lock page loads before the password.
    const keptRewrite = locked && !node && opts.update && !existsSync(join(out, '_redirects')) ? rewriteRule(await fs.readFile(join(dest, '_redirects'), 'utf8').catch(() => '')) : undefined;
    if (keptRewrite) return { ok: false, message: `Password protected is on, and this folder’s _redirects has a rule that shows one address’s content at another (${keptRewrite.trim()}), which could show a page or file without the password on Cloudflare Pages. Choose a new folder for the website, or remove the rule, then export again.`, warnings: warnings() };
    if (locked && node && opts.update && !['adapter-node.js', 'server', 'prerendered', 'client', PASSWORD_CONFIG_FILE].every((name) => existsSync(join(dest, name)))) return { ok: false, message: 'Password protected is on, and this folder holds a website that doesn’t ask for the password, which may still be sending its pages as they are. Choose a new folder for the Node.js server.', warnings: warnings() };
    if (opts.update && delivered?.others.length) return { ok: false, message: `The website has links in it (${namesList(delivered.others)}), so it can’t update an existing folder. Choose a new folder for it.`, warnings: warnings() };
    const updated = opts.update && delivered ? await timed('export.publish', () => this.publishUpdate(s, out, dest, delivered.files, job))() : null;
    const problem = updated ? updated.problem : await timed('export.publish', () => this.publish(s, out, dest, format, '', job))();
    if (problem) return calledOff() ?? { ok: false, message: problem, warnings: warnings() };
    const unremembered = `The website was exported, but SiteOrigin Builder couldn’t remember it, so exporting into ${basename(dest)} again won’t update it.`;
    if (updated?.kept.length) warn(keptSiteFilesNote(updated.kept));
    if (updated?.unrecorded) warn(unremembered);
    if (delivered && !updated) await recordSiteFolder(app.getPath('userData'), dest, s.state.manifest.projectId, delivered.files).catch(() => warn(unremembered));
    // A review build is put in place and nothing more: no address it holds was delivered to visitors.
    if (opts.review) return { ok: true, path: dest, message: `Built ${exported} for review.`, warnings: warnings(), notes, revision, basePath: basePath(state), pages: reviewPages(live, snap.review?.shown), ...(node ? { nodeServer: true } : {}) };
    // Kept for Project health and the assistant once the website is delivered: a failed export leaves the last report.
    if (measured && this.session === s) this.performanceReports.set(s, { report: measured, epoch: snap.epoch });
    // How the host shows the not-found page, or how a Node.js server starts, is guidance, not a warning: it goes beside
    // the notes, never among them.
    const hosting = node ? nodeServerHostNote(locked, envNames) : notFoundHostNote(basePath(state), (holding ? [] : notFoundLanguageSections(state)).map((section) => section.route), rootFiles);
    const exportedAt = new Date().toISOString();
    this.exportPaths.add(dest);
    // The website at dest is now the one built from `state`: what changes since is not exported yet (#2137). Kept as
    // soon as it is delivered, before anything else waits, so a later export delivered first is never taken back.
    const exportedPrint = withEndpoints(websitePrint(state), endpointsBuilt ?? {});
    this.keepWebsiteBaseline(s, { exportedAt, path: dest, format, revision, print: exportedPrint });
    if (!holding) await this.notePublished(s, live, warn, (n) => void notes.push(n));
    await this.listExported(s, snap.milestone, warn);
    if (format === 'zip' || node) {
      // A Node.js server is started where it is published: the export has no preview of its own to open.
      const later = await this.laterExportEdits(s, exportedPrint);
      this.recordExport(s, { kind: 'site', format, path: dest, revision, exportedAt, notes, ...(browserCheck ? { browserCheck } : {}), ...later });
      return { ok: true, path: dest, message: `${updated ? 'Updated the website folder with' : 'Exported'} ${exported}${node ? ' as a Node.js server' : ''}${format === 'zip' ? ' as a ZIP file' : ''}.`, warnings: warnings(), notes, revision, hosting, ...(browserCheck ? { browserCheck } : {}), ...later };
    }
    // The export is done either way; a preview that cannot start only loses the preview button.
    // Netlify Forms only receive on the published site: the preview's row says its forms can't be sent from it (#1875).
    const { previewUrl, later } = await this.previewAndRecord(s, { kind: 'site', format, path: dest, revision, exportedAt, notes, ...(netlifyForms ? { netlifyForms } : {}), ...(browserCheck ? { browserCheck } : {}) }, basePath(state), exportedPrint, delivered && !delivered.others.length ? new Set(delivered.files.keys()) : undefined);
    return { ok: true, path: dest, message: `${updated ? 'Updated the website folder with' : 'Exported'} ${exported}.`, warnings: warnings(), notes, revision, previewUrl, hosting, ...(browserCheck ? { browserCheck } : {}), ...later };
  }

  /**
   * Whether the website the open project would build now has content the export of `snapshot` left out (#1892): an edit
   * committed while it was built, by the author or a collaborator. The export still delivers the snapshot it was
   * started on, whole; its receipt and its row in Recent exports say that later edits are missing. Asked last, just
   * before the export is listed, so an edit landing at any point of the build is seen.
   */
  private laterEdits(s: ProjectSession, snapshot: ProjectState): { laterEdits?: true } {
    return this.session === s && laterWebsiteEdits(snapshot, s.state) ? { laterEdits: true } : {};
  }

  /**
   * laterEdits for a website export, whose print (`exported`) has the project's own endpoint files too (#3052): they are
   * read again first, so an endpoint changed while the website was built is seen even before its watch tells of it.
   */
  private async laterExportEdits(s: ProjectSession, exported: WebsitePrint): Promise<{ laterEdits?: true }> {
    await this.readEndpoints(s);
    return this.session === s && changedParts(exported, this.exportPrint(s, exported)).length > 0 ? { laterEdits: true } : {};
  }

  /**
   * The print of the website a local export of the open project would deliver now (#3052): its documents' and its own
   * endpoint files'. Until the endpoints have been read, those of `kept` (the print it is compared with) stand for them.
   * In Coming soon or Maintenance the website has none: only the holding page answers.
   */
  private exportPrint(s: ProjectSession, kept: WebsitePrint): WebsitePrint {
    const read = this.endpointPrint?.session === s ? this.endpointPrint.parts : null;
    return withEndpoints(websitePrint(s.state), holdingMode(s.state.site) ? {} : (read ?? endpointParts(kept)));
  }

  /**
   * Read the open project's own endpoint files again (#3052), after any read under way, while it has a website export
   * to compare them with, and tell the editor when what is not exported yet changed. One that cannot be read leaves
   * what was last read.
   */
  private readEndpoints(s: ProjectSession): Promise<void> {
    // A read not yet begun sees every change made before it begins: asks meanwhile join it, so they never pile up.
    if (this.endpointQueued?.session === s) return this.endpointQueued.read;
    const read = this.endpointReads
      .then(async () => {
        if (this.endpointQueued?.read === read) this.endpointQueued = null;
        if (this.session !== s || !this.websiteBaseline) return;
        // Only the files a website export copies: one it leaves out (in a private or .tmp folder) is never built.
        const found = await endpointDigests(s.dir, (abs) => sourcePathKept(s.dir, abs)).catch(() => null);
        if (this.session !== s || !found) return;
        const parts = endpointParts(found);
        const was = this.endpointPrint?.session === s ? this.endpointPrint.parts : null;
        if (was && JSON.stringify(was) === JSON.stringify(parts)) return;
        const before = JSON.stringify(this.unexported(s));
        this.endpointPrint = { session: s, parts };
        if (JSON.stringify(this.unexported(s)) !== before) this.broadcast();
      })
      .catch(() => undefined);
    this.endpointQueued = { session: s, read };
    this.endpointReads = read;
    return read;
  }

  /**
   * Files of the open project may have changed: read its endpoints again shortly. A read already due is left due, so
   * changes that keep coming never put it off.
   */
  private endpointsSoon() {
    const s = this.session;
    if (!s || !this.websiteBaseline || this.endpointTimer) return;
    this.endpointTimer = setTimeout(() => {
      this.endpointTimer = null;
      void this.readEndpoints(s);
    }, 300);
    this.endpointTimer.unref?.();
  }

  /**
   * Open each page of the website built in `out` in a browser (pageCheck), a few at a time and for pageChecksMs at
   * most, served as the exported website's preview serves it: a stop naming the first that shows the site's error
   * page once started, or every page that could not be opened, each with why (#1890). Once a page has failed, or the
   * time is up, the checks under way are called off and no more are begun. Nothing when there is no browser to open
   * them in, or the project closes meanwhile (the export then stops as it is put in place).
   */
  private async openBuiltPages(s: ProjectSession, out: string, live: ProjectState, node = false, parent?: SiteExportJob, unavailable = false, sessionKey?: string): Promise<{ stop?: ReturnType<typeof brokenPagesStop>; unchecked?: ExportCheckedPage[]; checks?: Array<{ page: ReviewPage; check: PageCheck }> }> {
    const check = this.pageCheck;
    const pages = reviewPages(live);
    // A Node.js server in Maintenance (#2617), or Password protected (#2618), is asked how it answers even when no page
    // can be opened in a browser.
    if ((!check && !unavailable && !sessionKey) || !pages.length || this.session !== s || parent?.signal.aborted) return {};
    const job = new AbortController();
    this.pageChecks.add(job);
    // The export called off (#1891) ends the checks as its project closing does.
    const endJob = () => job.abort();
    parent?.signal.addEventListener('abort', endJob, { once: true });
    const gone = () => job.signal.aborted || this.session !== s;
    // Ends the checks under way: the project closed, a page failed, or the time is up.
    const rest = new AbortController();
    const endRest = () => rest.abort();
    job.signal.addEventListener('abort', endRest, { once: true });
    let served: ServedBuild | undefined;
    try {
      try {
        served = await this.serveBuild(out, basePath(live), node, job.signal);
      } catch (e) {
        if (gone()) return {};
        // A Node.js server that cannot start would not start where it is published either: the export stops on it.
        if (node) return { stop: { message: 'The website’s Node.js server could not be started to check its pages.', warnings: [e instanceof Error ? e.message : String(e)], details: '' } };
        return { unchecked: pages.map((page) => checkedPage(page, 'the built website could not be served to open it')) };
      }
      if (gone()) return {};
      // Password protected (#2618): a visitor without the password gets the lock page at every address, a file of the
      // site's included, and a wrong password says so. The checks after it open the site as a visitor who gave it does.
      let cookie: PageCheckCookie | undefined;
      if (sessionKey) {
        const mount = basePath(live).split('/').filter(Boolean);
        const file = await firstScriptFile(join(out, 'client', ...mount));
        const locked = await unlockedAddress(new URL(served.url).origin + basePath(live), file ? [`/${file}`] : [], job.signal, fetch, true);
        if (gone()) return {};
        if (locked) return { stop: { message: `Password protected is on, but the website’s Node.js server answers ${locked.path} with ${locked.answer} instead of HTTP 401 and the lock page to a visitor without the password, so it wasn’t exported. Export again.`, warnings: [], details: '' } };
        // Long enough for every check below, and no longer.
        cookie = { name: SESSION_COOKIE, value: sessionValue(sessionKey, basePath(live), Math.floor(Date.now() / 1000) + Math.min(SESSION_SECONDS, 60 * 60)), path: basePath(live) || '/' };
        // A visitor who gave the password gets the home page: a session the server refuses would keep everyone out.
        const home = await fetch(`${new URL(served.url).origin}${basePath(live)}/`, { redirect: 'manual', headers: { cookie: `${cookie.name}=${cookie.value}` }, signal: AbortSignal.any([job.signal, AbortSignal.timeout(15_000)]) }).then(
          async (res) => (await res.body?.cancel().catch(() => undefined), res.status),
          () => null
        );
        if (gone()) return {};
        if (home !== 200) return { stop: { message: `Password protected is on, but the website’s Node.js server answers its home page with ${home === null ? 'no answer' : `HTTP ${home}`} even to a visitor who gave the password, so it wasn’t exported. Export again.`, warnings: [], details: '' } };
      }
      // Each old address a Node.js server answers with a permanent redirect, not with a page (generateRedirectModule).
      const unredirected = node ? await unredirectedAddress(live, new URL(served.url).origin, job.signal, cookie && `${cookie.name}=${cookie.value}`) : null;
      if (gone()) return {};
      if (unredirected) return { stop: { message: `The website’s Node.js server answers ${unredirected.from}, an old address, with ${unredirected.answer} instead of a ${unredirected.temporary ? 'temporary' : 'permanent'} redirect to ${unredirected.to}. Move or remove what answers there (an API endpoint or a server hook of the project’s own), then export again.`, warnings: [], details: '' } };
      // In Maintenance (#2617), its home page and an address the site does not have answer HTTP 503 with the holding page.
      const unanswered = unavailable ? await unansweredMaintenance(new URL(served.url).origin + basePath(live), job.signal) : null;
      if (gone()) return {};
      if (unanswered) return { stop: { message: `Maintenance is on, but the website’s Node.js server answers ${unanswered.path} with ${unanswered.answer} instead of HTTP 503 with Retry-After and the holding page, so it wasn’t exported. Export again.`, warnings: [], details: '' } };
      if (!check) return {};
      // How many have been opened so far, said as each finishes; one left unopened (out of time, or another failed) is not.
      let done = 0;
      parent?.stage({ phase: 'browser', done, total: pages.length });
      const checks = await this.checkPagesAt(pages, served.url, check, rest, gone, {
        measuring: this.pageChecksMs * MEASURE_SHARE,
        stopOnError: true,
        outOfTime: 'the export ran out of time to open it',
        ...(unavailable ? { status: 503 } : {}),
        ...(cookie ? { cookie } : {}),
        onDone: () => {
          perf.count('export.pagesChecked');
          parent?.stage({ phase: 'browser', done: ++done, total: pages.length });
        }
      });
      if (gone()) return {};
      const broken = checks.flatMap((c) => (c?.check.status === 'error-page' ? [{ page: c.page, check: c.check }] : []));
      if (broken.length) return { stop: brokenPagesStop(live, broken) };
      const unchecked = checks.flatMap((c) => (c?.check.status === 'unchecked' ? [checkedPage(c.page, c.check.detail)] : []));
      return { unchecked, checks: checks.filter((c) => c !== null) };
    } finally {
      job.signal.removeEventListener('abort', endRest);
      parent?.signal.removeEventListener('abort', endJob);
      rest.abort();
      this.pageChecks.delete(job);
      await served?.stop();
    }
  }

  /**
   * Open `pages` of the website served at `at` in a browser, PAGE_CHECKS_AT_ONCE at a time, for pageChecksMs at most
   * (and `measuring` more, in which pages are also measured, #1488). Once the time is up the checks under way are
   * called off, and they and the pages not yet begun are left unchecked, said `outOfTime`. With `stopOnError`, a page
   * that shows the site's error page calls off the rest, which are then left out (null); so is every page once `gone`.
   */
  private async checkPagesAt(
    pages: ReviewPage[],
    at: string,
    check: NonNullable<Controller['pageCheck']>,
    rest: AbortController,
    gone: () => boolean,
    opts: { measuring: number; stopOnError: boolean; outOfTime: string; status?: number; cookie?: PageCheckCookie; onBegin?: (page: ReviewPage) => void; onDone?: (page: ReviewPage) => void }
  ): Promise<Array<{ page: ReviewPage; check: PageCheck } | null>> {
    let timeUp = false;
    let failed = false;
    const timer = setTimeout(() => {
      timeUp = true;
      rest.abort();
    }, this.pageChecksMs + opts.measuring);
    const measureUntil = opts.measuring ? Date.now() + opts.measuring : undefined;
    const outOfTime = (page: ReviewPage) => ({ page, check: { status: 'unchecked' as const, detail: opts.outOfTime } });
    try {
      return await inBatches(
        pages,
        async (page): Promise<{ page: ReviewPage; check: PageCheck } | null> => {
          if (failed || gone()) return null;
          if (timeUp) return outOfTime(page);
          opts.onBegin?.(page);
          // A check that does not end when called off is not waited for.
          let onEnd: (() => void) | undefined;
          const ended = new Promise<PageCheck>((resolve) => {
            onEnd = () => resolve({ status: 'unchecked', detail: 'The check was stopped.' });
            rest.signal.addEventListener('abort', onEnd, { once: true });
          });
          const r = await Promise.race([
            check(new URL(routeUrl(page.route).slice(1), at).href, rest.signal, measureUntil, opts.status, opts.cookie).catch((e: unknown): PageCheck => ({ status: 'unchecked', detail: `The page could not be checked: ${e instanceof Error ? e.message : String(e)}` })),
            ended
          ]).finally(() => rest.signal.removeEventListener('abort', onEnd!));
          if (r.status === 'error-page') {
            if (opts.stopOnError) {
              failed = true;
              rest.abort();
            }
            return { page, check: r };
          }
          // Called off: the export stops for another page or its project, or ran out of time for this one.
          if (rest.signal.aborted) return failed || gone() ? null : outOfTime(page);
          opts.onDone?.(page);
          return { page, check: r };
        },
        PAGE_CHECKS_AT_ONCE
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Open the pages a delivered website folder's browser check left unchecked again (#1890), from the preview that
   * serves that very folder, and keep what is left with its export, which stays where it is in the list. A page that
   * shows the site's error page now is listed as failed; the website is delivered already, so the others are still
   * checked. One check at a time; replacing the export, or closing its project, calls it off.
   */
  async recheckExportPages(id: string): Promise<RecheckExportResult> {
    const s = this.session;
    const check = this.pageCheck;
    const listed = () => this.recentExports.find((e) => e.browserCheck?.id === id);
    const record = listed();
    if (!s || !record?.browserCheck) return { ok: false, message: 'That export is no longer listed. Export the website again to check its pages.' };
    if (!record.previewUrl) return { ok: false, message: 'Only a website exported as a folder, while its preview runs, can be checked from here.' };
    if (!check) return { ok: false, message: 'Pages can’t be opened in a browser right now.' };
    if (this.recheck) return { ok: false, message: 'Pages are already being checked. Try again once that check finishes.' };
    const before = record.browserCheck;
    if (!before.unchecked.length) return { ok: true, check: before, passed: 0 };
    const job = new AbortController();
    this.recheck = { id, job };
    this.pageChecks.add(job);
    const gone = () => job.signal.aborted || this.session !== s || !listed();
    const rest = new AbortController();
    const endRest = () => rest.abort();
    job.signal.addEventListener('abort', endRest, { once: true });
    try {
      // A folder moved or deleted since is no longer this export: its preview answers that it is gone, and is put away,
      // so the pages are left to check by hand rather than opened, every one, to find the same.
      const at = record.previewUrl;
      // Only the preview's own answer that its folder is gone (410) retires it; asked for a few seconds at most.
      const status = await fetch(at, { method: 'HEAD', signal: AbortSignal.any([job.signal, AbortSignal.timeout(PREVIEW_PROBE_MS)]) }).then((r) => r.status, () => 0);
      if (gone()) return { ok: false, message: 'The export was replaced, or its project closed, before its pages were checked.' };
      if (!status) return { ok: false, message: 'The export’s preview isn’t answering, so its pages can’t be opened from it. Try again in a moment.' };
      if (status === 410) {
        this.previews.stop(at);
        this.recentExports = this.recentExports.map((e) => (e.browserCheck?.id === id ? { ...e, previewUrl: undefined } : e));
        this.broadcast();
        return { ok: false, message: 'The exported folder was moved or deleted, so its preview can’t open these pages. Check them by hand where the folder is now.' };
      }
      // Begun where the last check stopped, and round to the start, so pages that keep running out of time never keep the rest from their turn.
      const start = (before.next ?? 0) % before.unchecked.length;
      const order = [...before.unchecked.slice(start), ...before.unchecked.slice(0, start)];
      const begun = new Set<string>();
      const checks = await this.checkPagesAt(
        order.map(({ route, title }) => ({ route, title })),
        at,
        check,
        rest,
        gone,
        { measuring: 0, stopOnError: false, outOfTime: 'the check ran out of time to open it', onBegin: (p) => begun.add(p.route) }
      );
      const now = listed();
      if (gone() || !now?.browserCheck) return { ok: false, message: 'The export was replaced, or its project closed, before its pages were checked.' };
      const outcome = new Map(order.map((p, i) => [p.route, checks[i]]));
      const unchecked: ExportCheckedPage[] = [];
      const failed = [...now.browserCheck.failed];
      let passed = 0;
      // Listed in the website's order, as before.
      for (const p of before.unchecked) {
        const c = outcome.get(p.route);
        if (!c) unchecked.push(p);
        else if (c.check.status === 'working') passed++;
        else if (c.check.status === 'error-page') failed.push(checkedPage(c.page, errorPageDetail(c.check)));
        else unchecked.push(checkedPage(c.page, c.check.detail));
      }
      // The next check begins at the first page this one had no time to begin.
      const notBegun = order.find((p) => !begun.has(p.route) && unchecked.some((u) => u.route === p.route));
      const next = notBegun ? unchecked.findIndex((u) => u.route === notBegun.route) : 0;
      const browserCheck: ExportBrowserCheck = { ...now.browserCheck, unchecked, failed, next };
      this.recentExports = this.recentExports.map((e) => (e === now ? { ...e, browserCheck } : e));
      this.broadcast();
      return { ok: true, check: browserCheck, passed };
    } finally {
      job.signal.removeEventListener('abort', endRest);
      rest.abort();
      this.pageChecks.delete(job);
      if (this.recheck?.job === job) this.recheck = null;
    }
  }

  /**
   * Serve a built website at its base path ("…/studio/"), for the export's own look at it: a static website from its
   * folder (StaticPreviews), a Node.js server by starting it (serveBuiltServer), so its API endpoints answer as they
   * will where it is published.
   */
  private async serveBuild(out: string, base: string, node: boolean, signal?: AbortSignal): Promise<ServedBuild> {
    if (!node) {
      const url = await this.previews.serve(out, base);
      return { url, stop: async () => this.previews.stop(url) };
    }
    // The server runs in a folder of its own: whatever its endpoints write where they run (a visit counter's database,
    // say) lands there, never in the build that is delivered. Removed once the server has gone.
    const cwd = await fs.mkdtemp(join(tmpdir(), 'siteorigin-check-'));
    const drop = () => fs.rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    let server: Awaited<ReturnType<typeof serveBuiltServer>>;
    try {
      server = await serveBuiltServer(out, { cwd, signal });
    } catch (e) {
      await drop();
      throw e;
    }
    return { url: `${server.url}${base}/`, stop: () => server.stop().then(drop) };
  }

  /**
   * The performance report of the website built in `out` from `live` (revision `revision`), from what each page's
   * check measured (`checks`): every page of the site, those not measured saying why, and how its host caches its
   * hashed files. Files are matched to the library pictures they are, or are copies of, by their addresses, and a
   * picture's `sizes` to the project's own code components on its page that write it (#2341).
   */
  private async measuredPerformance(out: string, live: ProjectState, revision: number, checks: Array<{ page: ReviewPage; check: PageCheck }>, provider?: HostingProviderId): Promise<PerformanceReport> {
    const base = basePath(live);
    const pictures = new Map<string, string>();
    for (const a of Object.values(live.assets.assets)) {
      if (a?.kind !== 'image' || typeof a.file !== 'string') continue;
      const files = [a.file, ...(Array.isArray(a.variants) ? a.variants.flatMap((v) => (typeof v?.file === 'string' ? [v.file] : [])) : [])];
      for (const file of files) {
        const at = `/${file.replace(/^static\//, '')}`;
        pictures.set(at, a.id);
        pictures.set(base + at, a.id);
      }
    }
    const assetFor = (url: string) => pictures.get(url.split('?')[0]);
    const byRoute = new Map(checks.map((c) => [c.page.route, c.check] as const));
    const writers = sizesWriters(live);
    // The website's own files are read from its root; another host's by their whole address.
    const bySizes = (by: (sizes: string | null, assetId?: string, external?: boolean) => string[]) => (sizes: string | null, url: string) => by(sizes, assetFor(url), !url.startsWith('/'));
    // A page of the site's own is also known by its ID, which a later move of the page leaves as it is.
    const ids = new Map(live.site.pageOrder.filter((id) => Object.hasOwn(live.pages, id)).map((id) => [live.pages[id].route, id] as const));
    const pages = reviewPages(live).map((page) => {
      const check = byRoute.get(page.route);
      const measured = check?.status === 'working' && check.sample ? pagePerformance(page.route, page.title, check.sample, assetFor, bySizes(writers(page.route))) : unmeasuredPage(page.route, page.title, check?.status === 'unchecked' ? check.detail : 'the export did not measure it (it ran out of time, or the page could not be set up to be measured)');
      const pageId = ids.get(page.route);
      return pageId ? { ...measured, pageId } : measured;
    });
    // A publish straight to a host is read as that host reads it; an export as Cloudflare Pages and Netlify read the
    // `_headers` it carries for every host (#3101).
    const cache = await exportCachePolicies(out, provider ? staticHostOf(provider) : 'cloudflare', base, await immutableFiles(out));
    // A Node.js server (adapter-node) gives its hashed files a year's caching itself: no host rule to advise.
    const finding = runsOnNode(live.site) ? null : cacheFinding(cache);
    return { measuredAt: new Date().toISOString(), revision, viewport: PERFORMANCE_VIEWPORT, budgets: { ...PERFORMANCE_BUDGETS }, pages, cache, findings: finding ? [finding] : [] };
  }

  /** The open project's last performance report, and whether it has changed since the website it measured was built. */
  performanceStatus(): PerformanceStatus | null {
    const s = this.session;
    const kept = s ? this.performanceReports.get(s) : undefined;
    if (!s || !kept) return null;
    return { report: kept.report, stale: kept.epoch !== (this.changeEpochs.get(s) ?? 0) };
  }

  /**
   * Start a website folder's own preview, so one still open in a browser keeps serving its files while later exports
   * finish, and list the export. A project that closed while the export was put in place gets neither; one that
   * closes while the preview binds stops it.
   */
  private async previewAndRecord(s: ProjectSession, record: RecentExport, base: string, exported: WebsitePrint, delivered?: ReadonlySet<string>): Promise<{ previewUrl?: string; later: { laterEdits?: true } }> {
    // Only the files the export delivered: a website folder can hold the author's own too (#2300).
    const previewUrl = this.session === s ? await this.previews.serve(record.path, base, delivered).catch(() => undefined) : undefined;
    // An edit made while the preview started is missing from the export too.
    const later = await this.laterExportEdits(s, exported);
    return { previewUrl: this.recordExport(s, { ...record, previewUrl, ...later }) ? previewUrl : undefined, later };
  }

  /**
   * Record the page addresses an export delivered, so pages that move from them keep them working. The export is done
   * either way: a record that cannot be written is a note, since a page moved later then leaves no old address.
   */
  private async notePublished(s: ProjectSession, live: ProjectState, warn: (...messages: string[]) => void, note: (n: ExportNote) => void = (n) => warn(n.message)) {
    const problem = this.session !== s ? 'the project was closed before the export finished' : await s.recordPublished(live).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    if (problem) return warn(`The exported page addresses couldn’t be recorded in the project (${problem.replace(/\.$/, '')}), so a page moved before the next export won’t keep its old address working. Export again once the project can be saved.`);
    // A page moved while the export ran left an address the export has just published, with nothing kept there.
    for (const p of Object.values(live.pages)) {
      const now = Object.hasOwn(s.state.pages, p.id) ? s.state.pages[p.id] : undefined;
      const at = (route: string) => route.toLowerCase() === p.route.toLowerCase();
      if (now && now.route !== p.route && !Object.values(s.state.pages).some((q) => at(q.route)) && !liveRedirects(s.state).some((r) => at(r.from)) && !collectionRouteOwner(s.state, p.route))
        note({ message: `“${now.title}” moved from ${p.route} to ${now.route} while the website was being exported, so ${p.route} isn’t kept working. Add it in Site settings, under Redirects, to send visitors on.`, destination: { kind: 'site', field: 'redirects', from: p.route } });
    }
  }

  /**
   * Remember an export of the open project so the export dialog can list it, newest first. A new export where an
   * earlier one was (its folder deleted since, or a ZIP file replaced) supersedes it, and stops its preview, which
   * would otherwise serve the new files under the old proof's address.
   */
  private recordExport(s: ProjectSession, record: RecentExport): boolean {
    if (this.session !== s) {
      if (record.previewUrl) this.previews.stop(record.previewUrl);
      return false;
    }
    for (const old of this.recentExports) {
      if (old.path !== record.path) continue;
      if (old.previewUrl) this.previews.stop(old.previewUrl);
      // Its pages are no longer the ones there to check.
      if (old.browserCheck && this.recheck?.id === old.browserCheck.id) this.recheck.job.abort();
    }
    this.recentExports = [record, ...this.recentExports.filter((old) => old.path !== record.path)];
    this.saveExportHistory(s);
    this.broadcast();
    return true;
  }

  /**
   * Keep the website delivered to `baseline.path` as the open project's last website export (#2137), in this opening
   * and its export history. Nothing for a project that closed while it was delivered: the next opening reads the file.
   */
  private keepWebsiteBaseline(s: ProjectSession, baseline: WebsiteBaseline) {
    if (this.session !== s) return;
    this.websiteBaseline = baseline;
    this.saveExportHistory(s);
  }

  /**
   * Write the open project's export history (#2137) as it is now, after any write before it, while this app still owns
   * the project. A history that cannot be written is still shown in this opening; one that could not be read is never
   * written over, nor is a read-only opening's.
   */
  private saveExportHistory(s: ProjectSession) {
    if (this.session !== s || s.readOnly || this.exportHistoryUnread.has(s)) return;
    const history: ExportHistory = { exports: keptExports(this.recentExports), ...(this.websiteBaseline ? { website: this.websiteBaseline } : {}) };
    this.exportHistoryWrites = this.exportHistoryWrites.then(() => s.whileOwner(() => writeExportHistory(s.local(EXPORT_HISTORY_FILE), history))).catch(() => false);
  }

  /**
   * What a visitor of the website would get that its last export from this computer left out (#2137): null while
   * nothing has changed since. Worked out once for each change of the project, from the parts that changed.
   */
  private unexported(s: ProjectSession): UnexportedChanges | null {
    const baseline = this.websiteBaseline;
    if (!baseline) return null;
    const known = this.unexportedFor;
    const endpoints = this.endpointPrint?.session === s ? this.endpointPrint.parts : null;
    if (known && known.state === s.state && known.baseline === baseline && known.endpoints === endpoints) return known.changes;
    const found = unexportedChanges(baseline.print, this.exportPrint(s, baseline.print));
    const changes = found && { exportedAt: baseline.exportedAt, path: baseline.path, format: baseline.format, ...found };
    this.unexportedFor = { state: s.state, baseline, endpoints, changes };
    return changes;
  }

  /** The snapshot's publish status (#2649): none without a bound target, nor for a project open read-only. */
  private shownPublishStatus(s: ProjectSession): Pick<ProjectSnapshot, 'publishStatus'> {
    const publishStatus = s.readOnly ? null : this.publishStatusOf(s);
    return publishStatus ? { publishStatus } : {};
  }

  /** Whether the open project's live site is up to date (#2649), from what was last read of its targets. */
  private publishStatusOf(s: ProjectSession) {
    const known = this.publishState;
    if (!known || known.session !== s) return null;
    return publishStatus(known.targets, known.records, canonicalDir(s.dir), () => websitePrint(s.state), known.authored);
  }

  /**
   * Read again where the open project publishes to, what was last published there, and its hand-written files, and
   * tell the editor when what it shows changed (#2649). A target that cannot be read is shown as none.
   */
  private refreshPublishing(s: ProjectSession): Promise<void> {
    const read = this.publishingRead.then(() => this.readPublishing(s)).catch(() => undefined);
    this.publishingRead = read;
    return read;
  }

  private async readPublishing(s: ProjectSession): Promise<void> {
    if (this.session !== s || s.readOnly) return;
    const reading = perf.span('publishing.read');
    try {
      await this.readPublishingNow(s);
    } finally {
      reading();
    }
  }

  private async readPublishingNow(s: ProjectSession): Promise<void> {
    const [host, git] = await Promise.all([
      this.hostingBinding().then(
        (r) => (r.ok ? r.binding : null),
        () => null
      ),
      readRemoteState(s.dir).catch(() => null)
    ]);
    const targets: PublishTargets = {
      host: host && {
        bindingId: host.id,
        provider: host.provider,
        label: HOSTING_PROVIDER_LABELS[host.provider],
        siteName: host.siteName,
        url: host.receipt?.url ?? null,
        last: host.receipt && { delivery: host.receipt.deployId, at: host.receipt.publishedAt },
        // A Node.js app still to be restarted (#3340) is said too, though the project was closed before its check said so.
        ...(host.receipt?.smoke && (host.receipt.smoke.status === 'failed' || appRestartPending(host.receipt)) ? { checkFailed: Controller.smokeSaid(host, host.receipt.smoke, host.receipt.smoke.expect === 'unavailable', host.receipt.smoke.expect === 'locked', host.receipt.hostProtected && isPasswordHost(host.provider) ? host.provider : undefined) } : {})
      },
      git: git && { bindingId: git.binding.id, url: git.binding.url, branch: git.binding.branch, last: git.acknowledged && { delivery: git.acknowledged.commit, at: git.acknowledged.at } }
    };
    // Written in turn with any record on its way, so what is read is what the last publish left.
    await this.publishingWrites;
    const { records } = await readPublishRecords(s.local(PUBLISH_HISTORY_FILE));
    // Looked at only while there is something to compare them with.
    const asked = !!(records.host || records.hostFull || records.git);
    const authoring = perf.span('publishing.authored', { asked });
    const authored = asked ? await s.authoredDigest(this.authoredHashes) : null;
    authoring();
    if (this.session !== s) return;
    const before = JSON.stringify(this.publishStatusOf(s));
    this.publishState = { session: s, targets, records, authored };
    if (JSON.stringify(this.publishStatusOf(s)) !== before) this.broadcast();
  }

  /** Files of the open project may have changed: look at its publishing state, and its endpoints, once they have settled. */
  private publishingSoon() {
    this.endpointsSoon();
    const s = this.session;
    if (!s || !this.publishState || !(this.publishState.records.host || this.publishState.records.hostFull || this.publishState.records.git)) return;
    if (this.publishingTimer) clearTimeout(this.publishingTimer);
    this.publishingTimer = setTimeout(() => void this.refreshPublishing(s), 500);
    this.publishingTimer.unref?.();
  }

  /** Change the records of what `s` was published with, while this app owns it. Says whether they were written. */
  private changePublishRecords(s: ProjectSession, change: (records: PublishRecords) => PublishRecords | null): Promise<boolean> {
    const written = this.publishingWrites.then(async () => {
      const path = s.local(PUBLISH_HISTORY_FILE);
      let ok = false;
      await s.whileOwner(async () => {
        const { records, unread } = await readPublishRecords(path);
        if (unread) return;
        const next = change(records);
        ok = !next || (await writePublishRecords(path, next));
      });
      return ok;
    });
    this.publishingWrites = written.catch(() => false);
    return written.catch(() => false);
  }

  /**
   * Keep that the target of `by` now has the website captured as `sent` (#2649): what it was built from, and a version
   * of it in Versions named for where it went. A publication the target already held adds no version and keeps its
   * time. The publish is done whatever happens here: what could not be kept is said among its warnings.
   */
  private async recordPublished(s: ProjectSession, by: PublishBy, label: string, delivered: Pick<PublishRecord, 'bindingId' | 'url' | 'delivery' | 'publishedAt'>, sent: PublishCapture, warn: (...messages: string[]) => void, slot: PublishSlot = by): Promise<void> {
    const name = publishVersionName(label, delivered.url, by);
    // A delivery already recorded, with its version listed, is nothing new.
    let listed = false;
    const kept = await this.changePublishRecords(s, (records) => {
      const old = records[slot];
      const again = !!old && old.bindingId === delivered.bindingId && old.delivery === delivered.delivery && old.dir === canonicalDir(s.dir);
      listed = again && !old!.unlisted;
      const record: PublishRecord = { ...delivered, ...(again ? { publishedAt: old!.publishedAt } : {}), dir: canonicalDir(s.dir), print: sent.print, authored: sent.authored, ...(listed ? {} : { unlisted: true as const }) };
      return { ...records, [slot]: record };
    });
    if (!kept) warn('The website was published, but the project could not record what was sent, so it may show changes as not published.');
    if (listed || !sent.milestone) return;
    try {
      await s.listPublished({ ...sent.milestone.version, name });
    } catch (e) {
      warn(`The website was published, but it couldn’t be added to Saved versions as “${name}”: ${(e as Error).message}`);
      return;
    }
    await this.changePublishRecords(s, (records) => {
      if (records[slot]?.delivery !== delivered.delivery) return null;
      const { unlisted: _unlisted, ...record } = records[slot]!;
      return { ...records, [slot]: record };
    });
  }

  /**
   * A publish to `by` is about to send: until it is heard from, the target may no longer hold what was last recorded.
   * Gives back what takes that back, for a publish the target is known not to have taken.
   */
  private async publishSending(s: ProjectSession, by: PublishSlot, bindingId: string): Promise<() => Promise<void>> {
    let marked = false;
    await this.changePublishRecords(s, (records) => {
      const record = records[by];
      marked = !!record && record.bindingId === bindingId && !record.unconfirmed;
      return marked ? { ...records, [by]: { ...record!, unconfirmed: true as const } } : null;
    });
    return async () => {
      if (!marked) return;
      await this.changePublishRecords(s, (records) => {
        if (records[by]?.bindingId !== bindingId) return null;
        const { unconfirmed: _unconfirmed, ...record } = records[by]!;
        return { ...records, [by]: record };
      });
    };
  }

  /** Stop every exported-website preview and forget the exports: they belonged to the project that made them. */
  private endExports() {
    // A review edition being captured belongs to the project too: it is called off, and nothing of it is kept.
    this.reviewCapture?.abort();
    // So is a website export not yet being saved (#1891): its build is stopped rather than run to its end.
    this.cancelSiteExports();
    for (const job of this.pageChecks) job.abort();
    this.previews.stopAll();
    // The closed project's self-hosted analytics addresses are its own: the next project's builds remember theirs.
    forgetOwnIntegrations();
    this.recentExports = [];
    this.websiteBaseline = null;
    this.unexportedFor = null;
    this.endpointPrint = null;
    this.endpointQueued = null;
    if (this.endpointTimer) clearTimeout(this.endpointTimer);
    this.endpointTimer = null;
    this.publishState = null;
    this.authoredHashes.clear();
    if (this.publishingTimer) clearTimeout(this.publishingTimer);
    this.publishingTimer = null;
    // A test request to the project's endpoints is the project's too.
    this.endpointRequest?.abort();
    for (const job of this.endpointRequestsNamed.values()) job.abort();
  }

  /** A file the author saved from the app outside the project (a generated chat file, #1926): it can be revealed. */
  allowReveal(path: string) {
    this.exportPaths.add(path);
  }

  /** Only the open project, files inside it, or folders this app exported can be revealed. */
  revealInFinder(path?: unknown) {
    if (path !== undefined && typeof path !== 'string') return;
    const dir = this.session?.dir;
    const p = path ?? dir;
    if (!p) return;
    const root = this.damagedReveals.get(p);
    if (root !== undefined) {
      void revealDamaged(p, root);
      return;
    }
    const inside = (root: string) => {
      const r = relative(root, p);
      return r === '' || (!r.startsWith('..') && !isAbsolute(r));
    };
    if (!((dir && inside(dir)) || this.exportPaths.has(p))) return;
    // Resolve links: a path inside the project must not point elsewhere.
    void fs.realpath(p).then((real) => {
      if (this.exportPaths.has(p) || (dir && inside(dir) && (() => { const r = relative(dir, real); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); })())) shell.showItemInFolder(real);
    }, () => undefined);
  }
}

/**
 * Show a damaged project's file (#2151), checked as it is now: a file that has gone, or a link that leads out of the
 * project, shows the manifest in its place, and the project's folder itself when that will not do either.
 */
async function revealDamaged(file: string, root: string) {
  for (const path of [file, join(root, MANIFEST_FILE)]) {
    const real = await fs.realpath(path).catch(() => null);
    if (real === null) continue;
    const r = relative(root, real);
    if (r !== '' && !r.startsWith('..') && !isAbsolute(r)) return shell.showItemInFolder(real);
  }
  if (existsSync(root)) shell.showItemInFolder(root);
}

/**
 * Would writing `path` write into the folder `dir`? Compared by real path, since a linked parent folder can lead
 * back into the project. The entry itself is never resolved (a link there is what gets replaced), and parents that
 * do not exist yet are resolved through the nearest one that does.
 */
export function isInside(dir: string, path: string): boolean {
  let probe = dirname(path);
  let rest = basename(path);
  while (!existsSync(probe) && dirname(probe) !== probe) {
    rest = join(basename(probe), rest);
    probe = dirname(probe);
  }
  const rel = relative(canonicalDir(dir), join(canonicalDir(probe), rest));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Asset usage counts; a project open read-only may hold shapes that cannot be counted. */
function safeUsages(s: ProjectSession): Record<string, number> {
  try {
    return s.assetUsages();
  } catch (e) {
    if (s.readOnly) return {};
    throw e;
  }
}

/** Plain-language explanations for setup failures; the technical detail stays available in diagnostics. */
/** Whether a new project cannot be made at `dir`: a file is there, or a folder that holds anything. */
async function occupied(dir: string): Promise<boolean> {
  const st = await fs.stat(dir).catch(() => null);
  return !!st && (!st.isDirectory() || (await fs.readdir(dir)).length > 0);
}

/** The new project's folder was found taken: told as written, never mistaken for another failure by its wording. */
class FolderTakenError extends Error {}

/** A website build asked for while the website tools are being set up or reinstalled (#1395). */
const TOOLS_SETTING_UP = 'SiteOrigin Builder is still setting up the website tools. Wait until it finishes, then try again.';
/** A website build asked for once setting the tools up has failed (#1395): Project health has the details and the way back. */
const TOOLS_FAILED = 'The website tools could not be set up, so the website cannot be built. Open Project health and choose Reinstall website tools, then try again.';
/** A website build asked for when the website tools are not set up and nothing is setting them up (#1395). */
const TOOLS_MISSING = 'The website tools are not set up, so the website cannot be built. Open Project health and choose Reinstall website tools, then try again.';

export function friendlyError(msg: string): string {
  if (/Downloading the website tools failed|network|offline|ENOTCACHED/i.test(msg) || NETWORK_CODES.some((code) => msg.includes(code)))
    return 'The website tools could not be downloaded. Check your internet connection and try again. A connection is only needed once.';
  if (/ENOSPC/i.test(msg)) return 'Your disk is full. Free up some space and try again.';
  if (/EACCES|EPERM/i.test(msg)) return 'SiteOrigin Builder does not have permission to write to that folder. Choose a folder in your projects folder and try again.';
  if (/^Canceled$/.test(msg)) return 'Canceled.';
  return msg.length > 200 || /^Installing dependencies failed/.test(msg) ? 'Setting up the website tools failed. Open Project health for the details, then choose Reinstall website tools.' : msg;
}

/** The record of exported addresses a copied project folder holds, or `fallback` when it holds none it can read. */
async function copiedRecord(folder: string, fallback: PublishedDoc | undefined): Promise<PublishedDoc | undefined> {
  const text = await readIfExists(join(folder, PUBLISHED_FILE)).catch(() => null);
  if (text === null) return fallback;
  try {
    const doc: unknown = JSON.parse(text);
    return publishedDocProblem(doc) ? fallback : (doc as PublishedDoc);
  } catch {
    return fallback;
  }
}
