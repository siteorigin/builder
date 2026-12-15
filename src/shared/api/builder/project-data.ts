/** Part of BuilderApi's `project` namespace: data sources, images, endpoints, the shop, media hosts and contributors. Part of `@shared/api`. */
import type { SourceTable } from '../../csv-source';
import type {
  ContributorTargets,
  ContributorsResult,
  ContributorsView,
  GrantRef,
  InviteDraft,
  TrustInput
} from '../../editorial/management';
import type { ReviewDecisionInput, ReviewDecisionResult, ReviewDetail, ReviewInbox, ReviewMedia, ReviewRef } from '../../editorial/review';
import type { EndpointEnvironment, EndpointVariableChange, PublicEnvResult } from '../../endpoint-env';
import type { EndpointDelete, EndpointFile, EndpointLanguage, EndpointRequest, EndpointResponse, EndpointWrite } from '../../endpoints';
import type { FeedChoice } from '../../feed-source';
import type { ImageEdit } from '../../image-edit';
import type {
  MediaHostChange,
  MediaHostDiscoverRequest,
  MediaHostDiscovered,
  MediaHostDraft,
  MediaHostList,
  MediaHostListing,
  MediaHostPreview,
  MediaHostSaved,
  MediaHostUploaded
} from '../../media-hosts';
import type { ConvertMime } from '../../picture-formats';
import type { SanityDraftRequest, SanityDraftResult } from '../../sanity-drafts';
import type {
  ShopifyChange,
  ShopifyDraft,
  ShopifyEndpointsChange,
  ShopifySaved,
  ShopifyStatus,
  ShopifyTestOutcome
} from '../../shopify-setup';
import type { ShopifyBinding } from '../../shopify/connection';
import type { AltReview, ValuePlace } from '../../types';
import type { WebCopyPlan } from '../diagnostics';
import type { ShopifyCatalogueCount, ShopifyCatalogueRequest, ShopifyCatalogueResult } from '../settings';
import type { SourceReply, SourceSampleResult, SourceSettingsDraft, SourceStoppedOn, SourceSyncResult } from '../sources';

/** `window.builder.project`: data sources, images, endpoints, the shop, media hosts and contributors. */
export type BuilderProjectDataApi = {
  /** Test an external source's settings against what it has now (#678): nothing is written and no picture fetched. */
  testSource(draft: SourceSettingsDraft, opening: string): Promise<SourceSampleResult>;
  /**
   * Save an external source's settings, once a Test of them passes now, over `base` (sourceFingerprint of the settings
   * the dialog was opened on; null for a new source) and nothing later.
   */
  /** A failure from the Test it runs first carries that Test's `raw`, `stoppedOn` and `reply`, as testSource's does. */
  saveSource(
    draft: SourceSettingsDraft,
    opening: string,
    base: string | null
  ): Promise<
    | { ok: true; revision: number; /** Saved, but not all it asked for (editing its drafts, #4651): why, to say. */ warning?: string }
    | {
        ok: false;
        message: string;
        raw?: unknown[];
        reply?: SourceReply;
        table?: SourceTable;
        feeds?: FeedChoice;
        stoppedOn?: SourceStoppedOn;
      }
  >;
  /**
   * Sync external source `sourceId` into its collection now. `allow`: the token of the withdrawal an earlier sync was
   * held on (#6231), which the author allowed.
   */
  syncSource(sourceId: string, opening: string, allow?: string): Promise<SourceSyncResult>;
  /**
   * Read or change the documents of Sanity source `sourceId`, whose drafts are edited here (#4651): list them, read one,
   * save its draft, publish, discard its draft, unpublish, or read its history. Changes are made in Sanity, guarded by
   * the revisions `base` names; Publish and Unpublish then sync its collection.
   */
  sanityDraft(sourceId: string, request: SanityDraftRequest, opening: string): Promise<SanityDraftResult>;
  /** The names of the secrets the open project's sources can sign in with, never their values. */
  sourceSecretNames(opening: string): Promise<string[]>;
  /**
   * Keep `value` as the open project's source secret `name`, outside the project, or forget it (null). For a secret
   * linked to an endpoint variable, a new value is the variable's, in .env, which needs Developer mode (#3045).
   */
  setSourceSecret(name: string, value: string | null, opening: string): Promise<{ ok: boolean; message?: string }>;
  /**
   * The open project's source secrets linked to an endpoint variable (#3045), each with why it cannot sign in now if it
   * cannot, and the variables .env gives a value that a secret can be linked to (null without Developer mode, or in a
   * project that cannot be changed). Never a value.
   */
  sourceSecretLinks(
    opening: string
  ): Promise<{ links: Array<{ name: string; env: string; problem: string | null }>; variables: string[] | null }>;
  /**
   * Link the open project's source secret `name` to endpoint variable `env`, whose value in .env it then signs in with,
   * or (null) give it a copy of that value as its own again.
   */
  linkSourceSecret(name: string, env: string | null, opening: string): Promise<{ ok: boolean; message?: string }>;
  /** What a web-sized copy of a large library image would be (see WebCopyPlan). */
  webCopyPlan(assetId: string): Promise<WebCopyPlan>;
  /**
   * Add a web-sized copy of a large library image to Assets, and with `replace` show it in every place the image
   * is used, in one change that can be undone. The original stays in Assets. `opening` is the snapshot's
   * workspaceKey the author asked in; any other refuses it.
   */
  makeWebCopy(
    assetId: string,
    opts: { replace: boolean; opening: string }
  ): Promise<{ ok: boolean; assetId?: string; entryId?: string; revision?: number; message?: string }>;
  /**
   * Crop and turn a library image (#1932), made from the picture it was added as, or with `edit` null show it as it
   * was: one step that can be undone. `expected` is the image as the editor showed it when the crop was chosen (its
   * hash, edit and source's hash): one changed since is left as it is. ok without an entry: it already was that picture.
   */
  editImage(
    assetId: string,
    opts: { edit: ImageEdit | null; expected: { hash: string; edit: ImageEdit | null; source: string }; opening: string }
  ): Promise<{ ok: boolean; entryId?: string; revision?: number; message?: string }>;
  /**
   * Convert a library image in place to AVIF or WebP (#4635): one step that can be undone, every use, name and
   * description kept. `expected` is the image as the editor showed it when the format was chosen (its file and hash):
   * one changed since is left as it is. ok without an entry: it already was that format. `before` and `after` are the
   * file's bytes either side of the conversion.
   */
  convertImage(
    assetId: string,
    opts: { target: ConvertMime; expected: { file: string; hash: string }; opening: string }
  ): Promise<{ ok: boolean; entryId?: string; revision?: number; message?: string; before?: number; after?: number }>;
  /**
   * Put back the original of a cropped or turned image that has left the project folder, from a file the author
   * locates: only its very bytes, and only while the image's original is still `expected` (its file and hash).
   */
  locateEditSource(assetId: string, expected: { file: string; hash: string }): Promise<{ ok: boolean; message?: string }>;
  /** What private metadata an image asset's original carries, which website exports leave out. Null when it cannot be read. */
  photoMetadata(assetId: string): Promise<{ location: boolean; device: boolean } | null>;
  /**
   * Find the file of a library image whose original is missing (a dialog, unless `path` is given). A different
   * picture is one step (`entryId`, `revision`), with the uses whose alt text it carried over to check (`altReview`)
   * and the new picture's `hash`.
   */
  locateAsset(
    assetId: string,
    path?: string
  ): Promise<{ ok: boolean; message?: string; entryId?: string; revision?: number; altReview?: AltReview[]; hash?: string }>;
  /** Make again the smaller copies a library image is missing. */
  regenerateAssetCopies(assetId: string): Promise<{ ok: boolean; message?: string }>;
  /** The project's own API endpoints (src/routes/**\/+server.js or .ts), by route; Developer mode only (#1481). */
  listEndpoints(opening: string): Promise<{ ok: true; endpoints: EndpointFile[] } | { ok: false; message: string }>;
  /** One endpoint's text, with the hash saving it names. */
  readEndpoint(file: string, opening: string): Promise<{ ok: true; text: string; hash: string } | { ok: false; message: string }>;
  /** Save an endpoint's text while it still holds what was read (`hash`); a change made meanwhile is a conflict. */
  saveEndpoint(file: string, text: string, hash: string, opening: string): Promise<EndpointWrite>;
  /** Make a new endpoint at an address under /api/, with a starter GET and POST. */
  createEndpoint(route: string, language: EndpointLanguage, opening: string): Promise<EndpointWrite>;
  /** Delete an endpoint while it still holds what was read (`hash`), with the folders it leaves empty under src/routes. */
  deleteEndpoint(file: string, hash: string, opening: string): Promise<EndpointDelete>;
  /**
   * The routes of the project's own endpoints a static website's build would stop at (not always prerendered); with
   * Developer mode off too (#2141). `hook`: the project's own server hook, when it has one (#2798).
   */
  staticExportEndpoints(
    opening: string
  ): Promise<{ ok: true; routes: string[]; pageModules?: string[]; complete: boolean; hook?: string } | { ok: false; message: string }>;
  /**
   * The public variables the project declares, and whether .env on this computer gives each a value, for a static
   * website's publish, which has them built in from there (#3041); with Developer mode off too. Never a value.
   */
  publicEnv(opening: string): Promise<PublicEnvResult>;
  /** Send one test request to the project's preview server, calling off any still under way; `id` names it to stop. */
  sendEndpointRequest(req: EndpointRequest, opening: string, id?: string): Promise<EndpointResponse>;
  /** Call off the test request under way: only the one sent with `id`, when given (#3056). */
  stopEndpointRequest(id?: string): Promise<void>;
  /**
   * A page of the open project's own Shopify store's products or collections, for the Inspector's picker (#3220):
   * the connection is the project's, never the caller's. `id` names it to stop.
   */
  shopifyCatalogue(req: ShopifyCatalogueRequest, opening: string, id?: string): Promise<ShopifyCatalogueResult>;
  /** Call off the store's listing asked for with `id`. */
  stopShopifyCatalogue(id: string): Promise<void>;
  /** Count the store's products and collections a static website's build would make pages of (#3605); `id` names it to stop with stopShopifyCatalogue. */
  shopifyCatalogueCount(opening: string, id?: string): Promise<ShopifyCatalogueCount>;
  /** The endpoints' environment variables: their names and whether each has a local value in .env, never a value. */
  endpointEnvironment(opening: string): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }>;
  /** Declare a variable or take it away, and set or remove its local value; the preview starts again after a change. */
  changeEndpointVariable(
    change: EndpointVariableChange,
    opening: string
  ): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }>;
  /** Start the preview again so endpoints read .env as it is now, after it was changed outside the app. */
  reloadEndpointEnvironment(opening: string): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }>;
  /** Site settings > Shopify (#3218): the endpoints on disk (a site with a server, Developer mode) and whether a demo website is allowed. */
  shopifyStatus(opening: string): Promise<{ ok: true; status: ShopifyStatus } | { ok: false; message: string }>;
  /** Test a store the author is setting up (`draft`), or the site's own connection (no draft), with its endpoints' private token. */
  shopifyTest(request: { draft?: ShopifyDraft }, opening: string): Promise<ShopifyTestOutcome>;
  /** End the test under way. */
  shopifyCancel(): Promise<void>;
  /** The project's external media hosts (#4643): R2, Bunny and S3 buckets, never with a secret. */
  mediaHosts(opening: string): Promise<MediaHostList>;
  /** The buckets (R2) or zones (Bunny) a token reaches, each by a candidate ID to connect with: the token is not kept. */
  mediaHostDiscover(request: MediaHostDiscoverRequest, opening: string): Promise<MediaHostDiscovered>;
  /** Call off the media host calls of `kind` under way, or all of them. */
  mediaHostCancel(kind?: 'discover' | 'save' | 'transfer'): Promise<void>;
  /** Connect the project to a bucket or zone, once it has listed its top with the credentials. The keys never come back. */
  mediaHostSave(request: { draft: MediaHostDraft }, opening: string): Promise<MediaHostSaved>;
  /** Disconnect a media host: nothing at the host changes. */
  mediaHostRemove(request: { id: string }, opening: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /** The folders and files in a folder of a media host ("" for the top), and whether the list was cut short. */
  mediaHostList(request: { id: string; folder: string }, opening: string): Promise<MediaHostListing>;
  /** Make a folder named `name` in `folder`. */
  mediaHostCreateFolder(request: { id: string; folder: string; name: string }, opening: string): Promise<MediaHostChange>;
  /** Upload files (at most 100) into `folder`: the ones dropped (`files`), or those chosen in a chooser without them. */
  mediaHostUpload(request: { id: string; folder: string; files?: File[] }, opening: string): Promise<MediaHostUploaded>;
  /** Replace the file at `key` with one of the same type: the one dropped (`file`), or one chosen without it. */
  mediaHostReplace(request: { id: string; key: string; file?: File }, opening: string): Promise<MediaHostChange>;
  /** Rename the file at `key` to `name`, in its folder. */
  mediaHostRename(request: { id: string; key: string; name: string }, opening: string): Promise<MediaHostChange>;
  /** Remove the file at `key`. */
  mediaHostDelete(request: { id: string; key: string }, opening: string): Promise<MediaHostChange>;
  /** Preview the file at `key` (#4644): a loopback address that streams it from its host until `mediaHostPreviewEnd`. */
  mediaHostPreview(request: { id: string; key: string }, opening: string): Promise<MediaHostPreview>;
  /** End a preview: its address stops working. */
  mediaHostPreviewEnd(ticket: string): Promise<void>;
  /**
   * The Contributors dialog's view of the project (#4344): whether it has contributor links, and each link it issued.
   * `refresh` asks the relay how each link stands (claimed, expired).
   */
  editorialContributors(opening: string, refresh?: boolean): Promise<ContributorsResult<ContributorsView>>;
  /** What a new link can give its writer: the collections, entries and pages the project offers, and its authors. */
  editorialTargets(opening: string): Promise<ContributorsResult<ContributorTargets>>;
  /** Turn on contributor links: a mailbox made for the project at the app's relay. */
  editorialEnable(opening: string): Promise<ContributorsResult<null>>;
  /** Receive the project's contributions in the folder it was moved to. */
  editorialRebind(opening: string): Promise<ContributorsResult<null>>;
  /** Make a link (InviteDraft): the grant it is issued under. Copy it with editorialCopyLink. */
  editorialIssue(opening: string, draft: InviteDraft): Promise<ContributorsResult<GrantRef>>;
  /** A fresh link for the same writer and assignments; the one it replaces stops working. */
  editorialReissue(opening: string, ref: GrantRef): Promise<ContributorsResult<GrantRef>>;
  /** Review before applying, Auto-accept, and Auto-deploy to the project's publishing host. */
  editorialSetTrust(opening: string, ref: GrantRef, trust: TrustInput): Promise<ContributorsResult<null>>;
  /** Revoke a link at once: nothing more is taken from it. */
  editorialRevoke(opening: string, ref: GrantRef): Promise<ContributorsResult<null>>;
  /** Put a link on the clipboard, while it can still be claimed. The editor never sees it. */
  editorialCopyLink(opening: string, ref: GrantRef): Promise<ContributorsResult<null>>;
  /** The Review Inbox (#4345): every thread of contributors' work the project kept, and how many wait for the owner. */
  editorialReviewList(opening: string): Promise<ContributorsResult<ReviewInbox>>;
  /** One round of a thread compared with the project, with what the owner may decide of it. */
  editorialReviewDetail(opening: string, ref: ReviewRef): Promise<ContributorsResult<ReviewDetail>>;
  /** An attached photo of a round, as it was sanitized and kept. */
  editorialReviewMedia(opening: string, ref: ReviewRef, attachmentId: string): Promise<ContributorsResult<ReviewMedia>>;
  /** Accept as a draft, approve, reject or ask for changes: landed in the project, and told to the writer. */
  editorialReviewDecide(opening: string, input: ReviewDecisionInput): Promise<ContributorsResult<ReviewDecisionResult>>;
  /** Connect the site to the store `draft` names once a test of it passes; another store gets a new connection ID. */
  shopifySave(request: { draft: ShopifyDraft }, opening: string): Promise<ShopifySaved>;
  /** Disconnect the site from its store, with the endpoints installed for it while they are unchanged. */
  shopifyDisconnect(request: { connectionId: string; endpoints: boolean }, opening: string): Promise<ShopifyChange>;
  /** Install /api/shopify/products, /product and /cart (a site with a server, Developer mode), with the private token tested first. */
  shopifyInstallEndpoints(request: { connectionId: string; privateToken?: string }, opening: string): Promise<ShopifyEndpointsChange>;
  /** Replace the endpoints' private token in .env once a test with it passes; null removes it. Never read back. */
  shopifySetPrivateToken(request: { connectionId: string; privateToken: string | null }, opening: string): Promise<ShopifyEndpointsChange>;
  /** Allow a demo store's website, labelled a demo, to be exported, published and pushed in this opening of the project. */
  shopifyAllowDemo(allow: boolean, opening: string): Promise<{ ok: true; demoAllowed: boolean } | { ok: false; message: string }>;
  /** Choose again, by its exact ID in the connected store, a product or collection a component named from another store. */
  shopifyRemap(
    request: { connectionId: string; place: ValuePlace; from: ShopifyBinding; id: string },
    opening: string
  ): Promise<ShopifyChange>;
  /**
   * What the Endpoints editor marks in an endpoint's text as it is typed (#3050): the syntax error that stops it
   * parsing, or the variables its static imports from $app/env/private read that `declared` leaves out (null: the
   * project's declarations are not the panel's, so none is checked). Line from 1, column from 0.
   */
  checkEndpoint(
    text: string,
    language: EndpointLanguage,
    declared: string[] | null
  ): Promise<{ diagnostics: Array<{ message: string; line: number; column: number; severity: 'error' }> }>;
};
