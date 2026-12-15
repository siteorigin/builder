/**
 * The editor's requests for what leaves a project: exports, review editions, hosting and Git, and the services it uses.
 */
import { designSeen } from '../../design-asked';
import type { ExportNotesConsent } from '@shared/api';
import { sourceExportOptions, BAD_SOURCE_EXPORT_OPTIONS } from '../../controller';
import { latestEndpointDiagnostics } from '../../project/endpoint-checks';
import { MAX_ENDPOINT_BYTES } from '@shared/endpoints';
import { MAX_ENV_NAMES } from '@shared/endpoint-env';
import { controller } from '../services';
import { unlessReadOnly, readOnlyReason, READ_ONLY } from '../read-only';
import { handle } from './handle';

/** The renderer's word to send the brief or to-do list with an editable export (#2194), or none: only a literal true asks. */
function exportNotesConsent(v: unknown): ExportNotesConsent | undefined {
  const c = v as Partial<ExportNotesConsent> | null | undefined;
  if (!c || typeof c !== 'object' || typeof c.workspaceKey !== 'string') return undefined;
  return { workspaceKey: c.workspaceKey, brief: c.brief === true, tasks: c.tasks === true };
}

export function registerServiceRequests() {
  // The project's own API endpoints and their environment (#1481): the controller checks the opening and Developer mode.
  handle('project:listEndpoints', (opening: unknown) => controller.listEndpoints(opening));
  handle('project:readEndpoint', (file: unknown, opening: unknown) => controller.readEndpoint(file, opening));
  handle('project:saveEndpoint', (file: unknown, text: unknown, hash: unknown, opening: unknown) =>
    controller.saveEndpoint(file, text, hash, opening)
  );
  handle('project:createEndpoint', (route: unknown, language: unknown, opening: unknown) =>
    controller.createEndpoint(route, language, opening)
  );
  handle('project:deleteEndpoint', (file: unknown, hash: unknown, opening: unknown) => controller.deleteEndpoint(file, hash, opening));
  handle('project:staticExportEndpoints', (opening: unknown) => controller.staticExportEndpoints(opening));
  handle('project:publicEnv', (opening: unknown) => controller.publicEnv(opening));
  handle('project:sendEndpointRequest', (req: unknown, opening: unknown, id: unknown) => controller.sendEndpointRequest(req, opening, id));
  handle('project:stopEndpointRequest', (id: unknown) => controller.stopEndpointRequest(id));
  handle('project:shopifyCatalogue', (req: unknown, opening: unknown, id: unknown) => controller.shopifyCatalogue(req, opening, id));
  handle('project:stopShopifyCatalogue', (id: unknown) => controller.stopShopifyCatalogue(id));
  handle('project:shopifyCatalogueCount', (opening: unknown, id: unknown) => controller.shopifyCatalogueCount(opening, id));
  handle('project:endpointEnvironment', (opening: unknown) => controller.endpointEnvironment(opening));
  handle('project:changeEndpointVariable', (change: unknown, opening: unknown) => controller.changeEndpointVariable(change, opening));
  handle('project:reloadEndpointEnvironment', (opening: unknown) => controller.reloadEndpointEnvironment(opening));
  // External media hosts (#4643): every argument is checked in the controller, and no secret is ever sent back.
  handle('project:mediaHosts', (opening: unknown) => controller.mediaHosts(opening));
  handle('project:mediaHostDiscover', (request: unknown, opening: unknown) => controller.mediaHostDiscover(request, opening));
  handle('project:mediaHostCancel', (kind: unknown) => controller.mediaHostCancel(kind));
  handle('project:mediaHostSave', (request: unknown, opening: unknown) => controller.mediaHostSave(request, opening));
  handle('project:mediaHostRemove', (request: unknown, opening: unknown) => controller.mediaHostRemove(request, opening));
  handle('project:mediaHostList', (request: unknown, opening: unknown) => controller.mediaHostList(request, opening));
  handle('project:mediaHostCreateFolder', (request: unknown, opening: unknown) => controller.mediaHostCreateFolder(request, opening));
  handle('project:mediaHostUpload', (request: unknown, opening: unknown) => controller.mediaHostUpload(request, opening));
  handle('project:mediaHostReplace', (request: unknown, opening: unknown) => controller.mediaHostReplace(request, opening));
  handle('project:mediaHostRename', (request: unknown, opening: unknown) => controller.mediaHostRename(request, opening));
  handle('project:mediaHostDelete', (request: unknown, opening: unknown) => controller.mediaHostDelete(request, opening));
  handle('project:mediaHostPreview', (request: unknown, opening: unknown) => controller.mediaHostPreview(request, opening));
  handle('project:mediaHostPreviewEnd', (ticket: unknown) => controller.mediaHostPreviewEnd(ticket));
  // The Contributors dialog (#4344): each request checks its opening, and its objects in full, in the controller.
  handle('project:editorialContributors', (opening: unknown, refresh: unknown) => controller.editorialContributors(opening, refresh));
  handle('project:editorialTargets', (opening: unknown) => controller.editorialTargets(opening));
  handle('project:editorialEnable', (opening: unknown) => controller.editorialEnable(opening));
  handle('project:editorialRebind', (opening: unknown) => controller.editorialRebind(opening));
  handle('project:editorialIssue', (opening: unknown, draft: unknown) => controller.editorialIssue(opening, draft));
  handle('project:editorialReissue', (opening: unknown, ref: unknown) => controller.editorialReissue(opening, ref));
  handle('project:editorialSetTrust', (opening: unknown, ref: unknown, trust: unknown) =>
    controller.editorialSetTrust(opening, ref, trust)
  );
  handle('project:editorialRevoke', (opening: unknown, ref: unknown) => controller.editorialRevoke(opening, ref));
  handle('project:editorialCopyLink', (opening: unknown, ref: unknown) => controller.editorialCopyLink(opening, ref));
  // The Review Inbox (#4345): each request checks its opening, and its objects in full, in the controller.
  handle('project:editorialReviewList', (opening: unknown) => controller.editorialReviewList(opening));
  handle('project:editorialReviewDetail', (opening: unknown, ref: unknown) => controller.editorialReviewDetail(opening, ref));
  handle('project:editorialReviewMedia', (opening: unknown, ref: unknown, attachmentId: unknown) =>
    controller.editorialReviewMedia(opening, ref, attachmentId)
  );
  handle('project:editorialReviewDecide', (opening: unknown, input: unknown) => controller.editorialReviewDecide(opening, input));
  // Site settings > Shopify (#3218): every argument is checked in the controller, which tests a store in this process.
  handle('project:shopifyStatus', (opening: unknown) => controller.shopifyStatus(opening));
  handle('project:shopifyTest', (request: unknown, opening: unknown) => controller.shopifyTest(request, opening));
  handle('project:shopifyCancel', () => controller.shopifyCancel());
  handle('project:shopifySave', (request: unknown, opening: unknown) => controller.shopifySave(request, opening));
  handle('project:shopifyDisconnect', (request: unknown, opening: unknown) => controller.shopifyDisconnect(request, opening));
  handle('project:shopifyInstallEndpoints', (request: unknown, opening: unknown) => controller.shopifyInstallEndpoints(request, opening));
  handle('project:shopifySetPrivateToken', (request: unknown, opening: unknown) => controller.shopifySetPrivateToken(request, opening));
  handle('project:shopifyAllowDemo', (allow: unknown, opening: unknown) => controller.shopifyAllowDemo(allow, opening));
  handle('project:shopifyRemap', (request: unknown, opening: unknown) => controller.shopifyRemap(request, opening));
  // What the Endpoints editor marks as an endpoint is typed (#3050): it reads only the text it is given, never the disk,
  // and parses it in a task thread (#4281, setEndpointCheckRunner), one check at a time with the newest waiting.
  const endpointDiagnostics = latestEndpointDiagnostics();
  handle('project:checkEndpoint', async (text: unknown, language: unknown, declared: unknown) => {
    // Text larger than an endpoint may be is refused as it is saved: it is not parsed here.
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_ENDPOINT_BYTES || (language !== 'ts' && language !== 'js'))
      return { diagnostics: [] };
    const names = Array.isArray(declared) ? declared.filter((n): n is string => typeof n === 'string').slice(0, MAX_ENV_NAMES) : null;
    return { diagnostics: await endpointDiagnostics({ kind: 'diagnostics', language, text, declared: names }) };
  });
  handle('project:storage', (key: unknown) => (typeof key === 'string' ? controller.storageInfo(key) : null));
  handle('project:reclaimStorage', (plan: unknown, key: unknown) =>
    typeof plan === 'string' && typeof key === 'string' ? controller.reclaimStorage(plan, key) : { ok: false, message: 'Nothing to free.' }
  );
}

export function registerExportRequests() {
  // Export builds from the project folder and needs the writer lock (spec 20).
  // A malformed choice of what goes out is refused, never read as the complete project (#2140).
  handle('project:exportSource', (format?: unknown, notes?: unknown, options?: unknown) => {
    const opts = sourceExportOptions(options);
    if (!opts) return { ok: false, message: BAD_SOURCE_EXPORT_OPTIONS, warnings: [] };
    return unlessReadOnly({ warnings: [] }, () =>
      controller.exportSource(format === 'zip' ? 'zip' : 'folder', exportNotesConsent(notes), opts)
    );
  });
  handle('project:exportStatic', (format?: unknown, published?: unknown, id?: unknown, options?: unknown) =>
    unlessReadOnly({ warnings: [] }, () =>
      controller.exportStatic(
        format === 'zip' ? 'zip' : 'folder',
        Array.isArray(published) ? published.filter((id): id is string => typeof id === 'string') : undefined,
        typeof id === 'string' ? id : undefined,
        {
          cloudflarePages: !!options && typeof options === 'object' && (options as { cloudflarePages?: unknown }).cloudflarePages === true,
          designSeen: options && typeof options === 'object' ? designSeen((options as { designSeen?: unknown }).designSeen) : undefined
        }
      )
    )
  );
  // The author calls a website export off from its dialog (#1891): only the one asked for with that ID.
  handle('project:stopExport', (id: unknown) => controller.stopExport(id));
  // Checking a delivered website's pages again only reads the folder it was delivered to.
  handle('project:recheckExportPages', (id?: unknown) =>
    typeof id === 'string' ? controller.recheckExportPages(id) : { ok: false, message: 'No export was named.' }
  );
  // Client review (#1133, #1134): capturing an edition builds the site as an export does, so it needs the writer lock;
  // saving one as its offline sheet only reads the project.
  handle('project:reviewEditions', () => controller.reviewEditions());
  handle('project:captureReviewEdition', (request: unknown) => {
    const reason = readOnlyReason();
    if (reason) return { ok: false, message: reason };
    const r =
      request && typeof request === 'object'
        ? (request as {
            routes?: unknown;
            widths?: unknown;
            id?: unknown;
            drafts?: unknown;
            draftEntries?: unknown;
            round?: unknown;
            note?: unknown;
            designSeen?: unknown;
          })
        : {};
    return controller.captureReviewEdition({
      routes: r.routes,
      ...(r.widths === undefined ? {} : { widths: r.widths }),
      ...(r.id === undefined ? {} : { id: r.id }),
      ...(r.drafts === undefined ? {} : { drafts: r.drafts }),
      ...(r.draftEntries === undefined ? {} : { draftEntries: r.draftEntries }),
      ...(r.round === undefined ? {} : { round: r.round }),
      ...(r.note === undefined ? {} : { note: r.note }),
      ...(r.designSeen === undefined ? {} : { designSeen: r.designSeen })
    });
  });
  handle('project:stopReviewCapture', (id: unknown) => controller.stopReviewCapture(id));
  handle('project:exportReviewSheet', (editionId: unknown) => controller.exportReviewSheet(editionId));
  handle('project:deleteReviewEdition', (editionId: unknown, opening: unknown) =>
    unlessReadOnly({}, () => controller.deleteReviewEdition(editionId, opening))
  );
}

export function registerPublishingRequests() {
  // Publishing straight to a hosting provider (#2492). A token comes from the editor only to connect, and never goes back.
  // Choosing the target and publishing write to the project, so they need the writer lock, as an export does.
  handle('project:hostingStatus', () => controller.hostingStatus());
  handle('project:hostingConnect', (provider: unknown, token: unknown, replace?: unknown) =>
    controller.hostingConnect(provider, token, replace)
  );
  handle('project:hostingDisconnect', (provider: unknown, connectionId?: unknown) => controller.hostingDisconnect(provider, connectionId));
  handle('project:hostingConnectionUsers', (provider: unknown, connectionId: unknown) =>
    controller.hostingConnectionUsers(provider, connectionId)
  );
  handle('project:hostingSignIn', (provider: unknown, request?: unknown) => controller.hostingSignIn(provider, request));
  handle('project:hostingSignInCancel', () => controller.hostingSignInCancel());
  handle('project:hostingListSites', (provider: unknown, connectionId?: unknown) => controller.hostingListSites(provider, connectionId));
  handle('project:hostingCreateSite', (provider: unknown, accountId: unknown, name: unknown, kind?: unknown, connectionId?: unknown) =>
    controller.hostingCreateSite(provider, accountId, name, kind, connectionId)
  );
  handle('project:hostingBinding', (mode: unknown) => controller.hostingBinding(mode));
  handle('project:hostingDetectLinks', (mode: unknown, provider?: unknown) => controller.hostingDetectLinks(mode, provider));
  handle('project:hostingSetBinding', (target: unknown, options?: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingSetBinding(target, options))
  );
  handle('project:hostingProductionUrl', (bindingId: unknown) => controller.hostingProductionUrl(undefined, bindingId));
  handle('project:hostingVisitorAccess', (mode: unknown, bindingId: unknown) => controller.hostingVisitorAccess(mode, bindingId));
  // A web server folder (#2659): its password or key comes from the editor only here, and never goes back.
  handle('project:hostingSetWebServer', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingSetWebServer(request)));
  // Its folders, to choose one (#2660): read-only on the server, but signed in with the password the editor gives.
  handle('project:hostingBrowseWebServer', (request: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingBrowseWebServer(request))
  );
  handle('project:hostingTrustServer', (bindingId: unknown, fingerprint: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingTrustServer(bindingId, fingerprint))
  );
  handle('project:hostingConfirmWebServerApp', (bindingId: unknown, setup: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingConfirmWebServerApp(bindingId, setup))
  );
  handle('project:hostingPublish', (request: unknown) =>
    unlessReadOnly({ ...READ_ONLY, warnings: [] }, () => controller.hostingPublish(request))
  );
  handle('project:hostingCancel', (id: unknown) => controller.hostingCancel(id));
  handle('project:hostingDiscardPreview', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingDiscardPreview(request)));
  // Named destinations (#4559): read as kept, and changed only in a project this app may write.
  handle('project:hostingDestinations', () => controller.hostingDestinations());
  handle('project:hostingChangeDestination', (change: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingChangeDestination(change))
  );
  // A web server's Node.js app that didn't answer as the release published (#3340): restarted, and checked again.
  handle('project:hostingRestartApp', (request: unknown) =>
    unlessReadOnly({ ...READ_ONLY, warnings: [] }, () => controller.hostingRestartApp(request))
  );
  // A target's earlier deployments (#3880), and one put back live in place of what it serves: checked, and recorded.
  handle('project:hostingDeployments', (bindingId: unknown) => controller.hostingDeployments(bindingId));
  handle('project:hostingRollback', (request: unknown) =>
    unlessReadOnly({ ...READ_ONLY, warnings: [] }, () => controller.hostingRollback(request))
  );
  // What the target serves now (#2656), after an upload whose outcome was unknown: recorded when it is that publish.
  handle('project:hostingCheckLive', (bindingId: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingCheckLive(bindingId)));
  // Where the project published to from the folder it was in before (#2654), and the author's yes to keep publishing there.
  handle('project:publishingFormer', () => controller.publishingFormer());
  handle('project:publishingAdopt', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.publishingAdopt(request)));
  // A full site's variables on its host (#2522): names and whether each is set, never a value, which goes one way only.
  handle('project:hostingEnv', (bindingId: unknown) => controller.hostingEnv(bindingId));
  handle('project:hostingSetEnv', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingSetEnv(request)));
  handle('project:hostingRemoveEnv', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingRemoveEnv(request)));
  // The project's own scripts a publish runs (#4560): listed by anyone, chosen only by the editor holding the project.
  handle('project:hostingPublishScripts', () => controller.hostingPublishScripts());
  handle('project:hostingSetPublishHooks', (request: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingSetPublishHooks(request))
  );
  // The author's own domains on the target (#2645): listed by anyone, changed only by the editor holding the project. A
  // check is a change too: Netlify adds a domain waiting for its TXT record again when it is asked after it.
  handle('project:hostingDomains', (bindingId: unknown) => controller.hostingDomains(bindingId));
  handle('project:hostingDnsManager', (names: unknown) => controller.hostingDnsManager(names));
  handle('project:hostingAddDomain', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingAddDomain(request)));
  handle('project:hostingCheckDomain', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingCheckDomain(request)));
  handle('project:hostingDomainDns', (request: unknown) => controller.hostingDomainDns(request));
  handle('project:hostingRemoveDomain', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingRemoveDomain(request)));
  // Publishing to a Git repository over HTTPS (#2289). A token comes from the editor only to connect, and never goes back.
  // Checking only reads (the host's branches and the project's publications), so a project open read-only can be checked.
  handle('project:gitRemoteStatus', () => controller.gitRemoteStatus());
  handle('project:gitRemoteConnect', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.gitRemoteConnect(request)));
  handle('project:gitRemoteDisconnect', () => unlessReadOnly(READ_ONLY, () => controller.gitRemoteDisconnect()));
  handle('project:gitRemoteSetScheduled', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.gitRemoteSetScheduled(request)));
  handle('project:gitRemoteCheck', (bindingId: unknown, options: unknown) => controller.gitRemoteCheck(bindingId, options));
  handle('project:gitRemotePublish', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.gitRemotePublish(request)));
  handle('project:gitRemotePull', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.gitRemotePull(request)));
  handle('project:gitRemoteCancel', () => controller.gitRemoteCancel());
  // Who the user publishes as (#2662): kept in the app's settings for every project, so a project open read-only can show it too.
  handle('project:gitPublicationAuthor', () => controller.gitPublicationAuthor());
  handle('project:gitSetPublicationAuthor', (author: unknown) => controller.gitSetPublicationAuthor(author));
}
