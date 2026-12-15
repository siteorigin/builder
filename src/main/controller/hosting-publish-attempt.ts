/**
 * What one publish to the live site, or of a preview, holds as it goes (#5720): what it was asked for, the run that
 * calls it off, and what it found of its target before anything was built. hosting.ts makes it, and hands it to the
 * steps that send the website (hosting-publish-send.ts).
 */
import type { ExportBrowserCheck, ExportNote } from '@shared/api';
import { DEPLOY_BINDING_ID_RE, type DeployOwner } from '../hosting/binding';
import type { DeployBuiltOptions } from '../hosting/publish';
import type { PublishHookPhase, PublishHooksOutcome } from '../hosting/publish-hooks';
import type { EnvTarget, HostingProviderAdapter, HostingServerBuilder } from '../hosting/provider';
import type { WebServerLog } from '../hosting/web-server-log';
import type { WebServerHostAdapter } from '../hosting/web-server-host';
import type { EditorialDeployGuard } from '../editorial/deploy';
import type { listEndpoints } from '../project/endpoints';
import type { ProjectSession } from '../project/session';
import { opaqueOk } from '../remote/binding';
import { publishedState } from '@engine/published-state';
import { protectedRoutes, routeProtectionApplies } from '@shared/route-protection';
import type { ProjectState } from '@shared/types';
import { passwordProtected, type PasswordHost } from '@shared/site-visibility';
import {
  isHostingPublishMode,
  type HostingBinding,
  type HostingFailure,
  type HostingLiveFailure,
  type HostingPermissionNeed,
  type HostingPreview,
  type HostingPublishHooks,
  type HostingPublishMode,
  type HostingPublishOutcome,
  type HostingPublishRequest,
  type HostingPublishResult,
  type HostingStage,
  type WebServerBackup
} from '@shared/hosting';
import type { HostingState } from './hosting-state';
import type { BrokenPagesStop, DeployHandoff } from './shared';

/** What a publish was asked for, read from its request. */
export interface PublishAsked {
  bindingId: string;
  mode: HostingPublishMode;
  id: string | undefined;
  published: string[] | undefined;
  checked: number | undefined;
  replaceLive: string | undefined;
  replaceSite: boolean;
  publicUrl: string | undefined;
  force: boolean;
  hostProtected: boolean;
  intent: HostingPublishRequest['intent'] | undefined;
  /** Published as a preview (#3882). */
  preview: boolean;
  /** The preview published live (#3882), by its deployment. */
  promote: string | null;
}

/** A publish under way, from the moment it is registered as the app's one. */
export interface PublishAttempt {
  s: ProjectSession;
  asked: PublishAsked;
  /** Gets the publish's log once it is known to go to a web server (#3334). */
  logged: { log?: WebServerLog };
  editorial: EditorialDeployGuard | undefined;
  run: NonNullable<HostingState['hostingRun']>;
  signal: AbortSignal;
  /** Every value it must never say: the user's secrets, the provider's token among them, once they are read. */
  secretValues: string[];
  redact: (text: string) => string;
  clean: (notes: ExportNote[]) => ExportNote[];
  /** What it ends as once it was called off, or its project closed. */
  stopped: () => HostingPublishResult;
  say: (stage: HostingStage, done?: number, total?: number) => void;
}

/** A publish whose target was read and may be published to. */
export interface TargetedPublish extends PublishAttempt {
  owner: DeployOwner;
  bound: HostingBinding;
  /** Why a website of `site` is not published there while it is Password protected, or null. */
  passwordStop: (site: ProjectState['site']) => string | null;
  promoted: HostingPreview | null;
  buildDay: string | undefined;
  buildAt: number | undefined;
  /** The project's own scripts this publish runs (#4560). */
  hooks: HostingPublishHooks | null;
  /** A folder on the author's own web server (#2659), signed in to. */
  web: WebServerHostAdapter | null;
  access: { adapter: HostingProviderAdapter; token: string };
  server: HostingServerBuilder | null;
  /** The token the upload goes with, once a sign-in was renewed for it, and how to say that nothing was sent after all. */
  upload: { token: string; notSent: (() => Promise<void>) | null };
  sameTarget: (b: HostingBinding | null) => boolean;
  target: EnvTarget;
  /**
   * `observed`: the deployment the target served when it was last looked at. `stop`: what else it served just before
   * the upload or the deployment, which the author is asked about.
   */
  seen: { observed: string | null; stop: HostingLiveFailure | null };
  /** Whether the last publish there ended with its outcome unknown. */
  unknownHere: boolean;
  liveGuard: () => Promise<HostingFailure | HostingLiveFailure | null>;
  /** What the publish ended as, once a step said so. */
  outcome: { result?: HostingPublishOutcome };
}

/** Runs the project's own scripts `names` in `project`, the staged copy. */
export type PublishScriptRunner = (
  project: string,
  phase: PublishHookPhase,
  names: readonly string[],
  stop: AbortSignal,
  url?: string
) => Promise<PublishHooksOutcome>;

/** The website as it was built, handed over to be sent. */
export type BuiltWebsite = Parameters<DeployHandoff>[0];

/** How a built website is sent and checked at its host. */
export interface SendPlan {
  /** A full site in Maintenance whose host answers it with HTTP 503 (#2617), as its build was set up to. */
  unavailable: boolean;
  /** Password protected, left to the host's own protection (#2620). */
  behindHost: PasswordHost | undefined;
  /** Password protected otherwise (#2619): built with the host's password check. */
  locked: boolean;
  /** A static site whose page is asked for as a visitor would (#2815). */
  visitorCheck: boolean;
  checkAtHost: boolean;
  endpoints: Awaited<ReturnType<typeof listEndpoints>>;
  /** What opening its pages found: what could not be opened, or a page that showed the site's error page (#1534). */
  pages: { browserCheck: ExportBrowserCheck | undefined; broken: BrokenPagesStop | null };
  pagesChecked: Pick<DeployBuiltOptions, 'checkPages'>;
  renewed: Pick<DeployBuiltOptions, 'uploadToken'>;
}

/** A publish that did not happen. */
export const fail = (
  code: HostingFailure['code'],
  message: string,
  extra: { warnings?: string[]; details?: string; backup?: WebServerBackup; permission?: HostingPermissionNeed } = {}
): HostingPublishResult => ({
  ok: false,
  code,
  message,
  warnings: extra.warnings ?? [],
  ...(extra.details ? { details: extra.details } : {}),
  ...(extra.backup ? { backup: extra.backup } : {}),
  // What a sign-in lacks (#2637), only with the code that says it.
  ...(code === 'permission-required' && extra.permission ? { permission: extra.permission } : {})
});

/** What `request` asks a publish for, or why it is none. `editorial`: asked unattended (#4341). */
export function readPublishRequest(request: unknown, editorial: boolean): PublishAsked | HostingPublishResult {
  const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof HostingPublishRequest, unknown>>;
  if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId)) return fail('invalid', 'Choose the site to publish to.');
  if (!isHostingPublishMode(r.mode)) return fail('invalid', 'Choose whether to publish a static site or a site with a server.');
  const mode = r.mode;
  if (r.id !== undefined && !(typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 64))
    return fail('invalid', 'That is not a publish ID.');
  if (r.published !== undefined && !(Array.isArray(r.published) && r.published.every((p) => typeof p === 'string')))
    return fail('invalid', 'That is not a list of published pages.');
  if (r.checked !== undefined && !(typeof r.checked === 'number' && Number.isSafeInteger(r.checked) && r.checked >= 0))
    return fail('invalid', 'That is not a revision of the project.');
  if (r.replaceLive !== undefined && !opaqueOk(r.replaceLive)) return fail('invalid', 'That is not a deployment at the host.');
  if (r.replaceSite !== undefined && r.replaceSite !== true) return fail('invalid', 'Say whether to replace the website on the server.');
  if (r.publicUrl !== undefined && typeof r.publicUrl !== 'string') return fail('invalid', 'That is not a Public URL.');
  if (r.force !== undefined && typeof r.force !== 'boolean') return fail('invalid', 'That is not a way to publish.');
  const force = r.force === true;
  if (r.hostProtected !== undefined && typeof r.hostProtected !== 'boolean')
    return fail('invalid', 'That is not a confirmation of the host’s password protection.');
  // A static site's preview (#3882): published as one, or one published live. Neither with anything only a live
  // publish is asked with.
  const intent = r.intent as HostingPublishRequest['intent'] | undefined;
  if (
    intent !== undefined &&
    !(intent && typeof intent === 'object' && (intent.kind === 'preview' || (intent.kind === 'promote' && opaqueOk(intent.deployId))))
  )
    return fail('invalid', 'That is not a way to publish.');
  const preview = intent?.kind === 'preview';
  const promote = intent?.kind === 'promote' ? intent.deployId : null;
  // Unattended, a publish replaces nothing it was not asked about, and is never a preview or a promotion.
  if (editorial && (intent || force || r.replaceLive !== undefined || r.replaceSite !== undefined || r.checked === undefined))
    return fail('invalid', 'That is not a way to publish a contributor’s approval.');
  if (intent && mode !== 'static') return fail('unsupported-target', 'Only a static site can be published as a preview first.');
  if (preview && (force || r.replaceLive !== undefined || r.replaceSite !== undefined))
    return fail('invalid', 'A preview leaves the live site as it is, so there is nothing to replace there.');
  return {
    bindingId: r.bindingId,
    mode,
    id: r.id,
    published: r.published,
    checked: r.checked,
    replaceLive: r.replaceLive,
    replaceSite: r.replaceSite === true,
    publicUrl: r.publicUrl,
    force,
    hostProtected: r.hostProtected === true,
    intent,
    preview,
    promote
  };
}

/**
 * Whether `now` protects an address the website built from `built` doesn't (#5516): one turned on while it was built
 * or sent, which would go live open. The whole site made Password protected meanwhile is one too.
 */
export function newlyProtected(built: ProjectState, now: ProjectState): boolean {
  if (passwordProtected(now.site) && !passwordProtected(built.site)) return true;
  if (!routeProtectionApplies(now.site)) return false;
  const before = new Set(protectedRoutes(publishedState(built)));
  return protectedRoutes(publishedState(now)).some((route) => !before.has(route));
}
