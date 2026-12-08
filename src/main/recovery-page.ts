import type { HealthFailure } from './window-health';
import { nativeText as t } from './i18n';

/**
 * The recovery screen (#4570): what the editor window shows once its page has failed past the automatic reloads
 * (window-health.ts). Its own page, served by the main process at app://recovery/ with no script, no preload use and
 * nothing from the editor's build, so it shows even when the editor's code is what keeps failing. Reload is a plain
 * link the main process takes up as the window starts to follow it (never followed): only the link of the page being
 * shown, by its token, loads the editor again.
 *
 * Its words are the editor failing's one name, as on the in-window failure screen (RenderFailure.tsx), with the same
 * words for what is safe. No electron import.
 */

export const RECOVERY_HOST = 'recovery';

export const recoveryPageUrl = (token: string) => `app://${RECOVERY_HOST}/index.html?t=${encodeURIComponent(token)}`;
export const recoveryReloadUrl = (token: string) => `app://${RECOVERY_HOST}/reload?t=${encodeURIComponent(token)}`;

/** The page's own policy: styles of its own, and nothing else loaded or run. */
export const RECOVERY_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const GONE_REASONS: Record<string, string> = {
  crashed: 'crashed',
  oom: 'ran out of memory',
  killed: 'was ended',
  'launch-failed': 'could not start',
  'abnormal-exit': 'ended unexpectedly',
  'integrity-failure': 'failed a code integrity check',
  'memory-eviction': 'was closed to free memory'
};

/** One failure, in words. */
export function describeFailure(f: HealthFailure): string {
  if (f.kind === 'hang') return `The editor stopped responding for ${Math.round(f.ms / 1000)} seconds.`;
  if (f.kind === 'gone') return `The editor's page ${GONE_REASONS[f.reason] ?? 'ended'} (${f.reason}, exit code ${f.exitCode}).`;
  return `The editor could not be loaded (${f.description || 'no description'}, error ${f.code}).`;
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

const safeText = (projectOpen: boolean) =>
  projectOpen
    ? 'Your work is safe. Text you were still typing in the Inspector or a code editor is offered back when the editor reloads.'
    : 'Your projects are safe.';

export interface RecoveryPageOptions {
  /** The failure that stopped the automatic reloads, and the failures before it, oldest first. */
  failure: HealthFailure;
  recent: readonly HealthFailure[];
  projectOpen: boolean;
  /** Where Reload goes: recoveryReloadUrl of this page's token. */
  reloadHref: string;
  /** The build, for the details a bug report needs. */
  build?: string;
}

export function recoveryPage({ failure, recent, projectOpen, reloadHref, build }: RecoveryPageOptions): string {
  const failures = recent.length ? recent : [failure];
  const details = [...failures.map((f, i) => `${i + 1}. ${describeFailure(f)}`), ...(build ? ['', `Build: ${build}`] : [])].join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escape(RECOVERY_CSP)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>The editor stopped working</title>
<style>
:root { color-scheme: light dark; --bg: #f6f6f4; --fg: #1d1d1b; --muted: #5f5f5a; --panel: #ffffff; --line: #deded9; --accent: #2f6fde; --accent-fg: #ffffff; }
@media (prefers-color-scheme: dark) { :root { --bg: #1c1c1e; --fg: #ececea; --muted: #a3a39e; --panel: #262628; --line: #3a3a3c; --accent: #5a8ff0; --accent-fg: #0d0d0d; } }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { display: grid; place-items: center; padding: 24px; background: var(--bg); color: var(--fg); font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; -webkit-app-region: drag; }
main { max-width: 520px; width: 100%; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 28px; -webkit-app-region: no-drag; }
h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
p { margin: 0 0 12px; color: var(--muted); }
.actions { margin: 20px 0 16px; }
.button { display: inline-block; padding: 7px 18px; border-radius: 7px; background: var(--accent); color: var(--accent-fg); font-weight: 600; text-decoration: none; }
.button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
details { border-top: 1px solid var(--line); padding-top: 12px; }
summary { cursor: default; color: var(--muted); }
pre { margin: 10px 0 0; padding: 10px 12px; max-height: 220px; overflow: auto; white-space: pre-wrap; word-break: break-word; background: var(--bg); border-radius: 6px; font: 12px/1.5 ui-monospace, Menlo, Consolas, monospace; }
</style>
</head>
<body>
<main role="alert">
<h1>The editor stopped working</h1>
<p>It kept stopping, so it was not loaded again on its own.</p>
<p>${escape(safeText(projectOpen))} Reload the editor to try again. If this keeps happening, choose Help &gt; Report a Problem.</p>
<div class="actions"><a class="button" id="reload" href="${escape(reloadHref)}" autofocus>Reload</a></div>
<details><summary>Crash details</summary><pre>${escape(details)}</pre></details>
</main>
</body>
</html>
`;
}

/**
 * The native question, asked over the window only when the recovery screen itself failed (it could not load, ended, or
 * stopped responding): a renderer that cannot start at all leaves no page to show it in.
 */
export function crashQuestion(projectOpen: boolean, failure?: HealthFailure) {
  return {
    type: 'warning' as const,
    // In order: Reload Editor is the default and what Esc chooses.
    buttons: [t('dialogs.crash.reload'), t('dialogs.crash.close')],
    defaultId: 0,
    // Closing the window is never what Esc does: on Windows and Linux it quits the app.
    cancelId: 0,
    message: t('dialogs.crash.message'),
    // In the editor's locale (#4565), the failure itself as the log has it.
    detail: `${projectOpen ? t('dialogs.crash.safeProject') : t('dialogs.crash.safe')}\n\n${t('dialogs.crash.tryAgain')}${
      failure ? `\n\n${describeFailure(failure)}` : ''
    }`
  };
}
