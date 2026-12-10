import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Download, Info } from 'lucide-react';
import type { CatalogueReleaseInfo } from '@catalogue/theme-catalogue';
import { findTheme, themeRelease } from '@catalogue/index';
import { hostThemeClashText, hostThemeKey, hostThemeNeeds, installedUnloaded, type HostThemeNeed } from '@catalogue/host-themes';
import { api, useStore } from '../store';
import { cancelHostThemeInstall, declineHostTheme, hostThemeOfferKey, installHostTheme, type HostThemeInstall } from '../lib/host-themes';
import { formatBytes } from '../lib/storage';
import { enterOnKeyUp, useHandOffWhenGone } from './ui';
import './HostThemeOffer.css';

/**
 * A live session's guest whose app lacks the theme release the host's sections come from (#4995, lib/host-themes.ts):
 * one card for each such release, with the notifications, until it is answered. A release the catalogue can install is
 * offered (Install, or Update over an older one) under the catalogue's own name for it, with its download's size, its
 * progress and Cancel while it goes in; one it cannot (offline, withdrawn, no catalogue) says why. A release this app
 * has another of that the host's must not replace is said once. Not now, or OK, leaves the guest editing as before for
 * the rest of the join. Once the release is installed, the card goes by itself.
 */
export function HostThemeOffers() {
  const hostThemes = useStore((s) => s.hostThemes);
  const packs = useStore((s) => s.packs);
  const install = useStore((s) => s.hostThemeInstall);
  const releases = hostThemes?.releases;
  // Against the themes loaded now: an install, or any theme change, answers the offer by itself. A copy installed here
  // that did not load is the person's still.
  const needs = useMemo(() => {
    if (!releases || !packs.ready) return [];
    // The host's very release, when this app has it, loaded or kept beside a newer one for its own projects (#5352).
    const find = (id: string) => themeRelease(id, releases[id].digest) ?? findTheme(id);
    return hostThemeNeeds(releases, find, (id) => installedUnloaded(packs.refused, packs.userDir, id));
  }, [releases, packs]);
  const declined = hostThemes?.declined;
  const shown = useMemo(() => needs.filter((n) => !declined?.includes(hostThemeOfferKey(n))), [needs, declined]);
  const lookups = useReleaseLookups(shown);
  if (!hostThemes || !shown.length) return null;
  return (
    <>
      {shown.map((need) => {
        const key = hostThemeKey(need);
        return (
          <HostThemeOffer
            key={hostThemeOfferKey(need)}
            need={need}
            info={lookups.get(key)}
            install={install}
            problem={Object.hasOwn(hostThemes.problems, key) ? hostThemes.problems[key] : undefined}
          />
        );
      })}
    </>
  );
}

const NO_LOOKUPS: ReadonlyMap<string, CatalogueReleaseInfo> = new Map();

/**
 * Whether the catalogue can install each release offered, by release: asked once each, and again whenever the
 * catalogue changes (a check ended, the index expired), showing the last answer until the new one comes so a refresh
 * that changed nothing never takes a button from under the guest. Undefined until it answers. An answer is forgotten
 * once its release is no longer offered: offered again, it is asked afresh, never shown as the catalogue was before.
 */
function useReleaseLookups(needs: readonly HostThemeNeed[]): ReadonlyMap<string, CatalogueReleaseInfo> {
  const [found, setFound] = useState<ReadonlyMap<string, CatalogueReleaseInfo>>(NO_LOOKUPS);
  const [round, setRound] = useState(0);
  const latest = useRef(needs);
  latest.current = needs;
  const wanted = needs
    .filter((n) => n.kind !== 'clash')
    .map(hostThemeKey)
    .join('\n');
  useEffect(() => api.on('theme-catalog:changed', () => setRound((n) => n + 1)), []);
  useEffect(() => {
    let live = true;
    const keys = new Set(wanted ? wanted.split('\n') : []);
    setFound((m) => ([...m.keys()].every((k) => keys.has(k)) ? m : new Map([...m].filter(([k]) => keys.has(k)))));
    const take = (key: string, info: CatalogueReleaseInfo) => live && setFound((m) => new Map(m).set(key, info));
    for (const need of latest.current) {
      if (need.kind === 'clash') continue;
      const key = hostThemeKey(need);
      api.app
        .catalogueThemeRelease({ theme: need.id, version: need.version, digest: need.digest })
        .then((info) => take(key, info))
        .catch(() => take(key, { ok: false, reason: 'no-catalog', message: 'The theme catalog could not be read.' }));
    }
    return () => {
      live = false;
    };
  }, [wanted, round]);
  return found;
}

/** Where an install has got to, in words. */
function progressText(at: HostThemeInstall): string {
  if (at.phase === 'queued') return 'Waiting for other theme changes to finish…';
  if (at.phase === 'installing') return 'Checking and installing…';
  return at.total ? `Downloading, ${formatBytes(at.received)} of ${formatBytes(at.total)}…` : 'Downloading…';
}

/** An answer that arrived from another notice by Enter never takes that key's repeats. */
const noRepeatedEnter = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && e.repeat) e.preventDefault();
};

function HostThemeOffer({
  need,
  info,
  install,
  problem
}: {
  need: HostThemeNeed;
  info: CatalogueReleaseInfo | undefined;
  install: HostThemeInstall | null;
  problem: string | undefined;
}) {
  const card = useRef<HTMLDivElement>(null);
  // Answered, or installed, with focus in it: focus goes on to the next decision, never onto the page.
  useHandOffWhenGone(card);
  const id = `host-theme-${need.id}`;
  if (need.kind === 'clash')
    return (
      <div
        ref={card}
        className="toast host-theme"
        role="group"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-why`}
        onKeyDown={noRepeatedEnter}
      >
        <Info aria-hidden="true" />
        <div className="grow host-theme-body">
          <span className="host-theme-title" id={`${id}-title`}>
            The host uses {need.name} {need.version}
          </span>
          <span className="host-theme-why" id={`${id}-why`} role="status">
            {hostThemeClashText(need)} One release of a theme is installed at a time, so some of the host’s sections can’t be edited here as
            the host edits them.
          </span>
          <span className="notice-later">Answer once this dialog is closed.</span>
          <span className="host-theme-actions">
            <button type="button" className="btn btn-sm" {...enterOnKeyUp} onClick={() => declineHostTheme(need)}>
              OK
            </button>
          </span>
        </div>
      </div>
    );
  const mine = install?.key === hostThemeKey(need) ? install : null;
  const update = need.kind === 'update';
  const verb = update ? 'Update' : 'Install';
  // What the guest installs is named as the catalogue names it, never only as the host does.
  const name = info?.ok && info.name ? info.name : need.name;
  const title = update ? `Update ${name} to ${need.version}?` : `Install ${name} ${need.version}?`;
  const why = update
    ? `The host’s sections come from ${name} ${need.version}, and this app has ${need.installed}. Update it to edit them here as the host does.`
    : `The host’s sections come from ${name}, which this app doesn’t have. Install it to edit them here as the host does.`;
  const offered = info?.ok === true;
  // Why it can't be installed now outranks why it didn't go in last time.
  const failed = info && !info.ok ? info.message : (problem ?? null);
  const status = mine
    ? progressText(mine)
    : (failed ?? (info?.ok ? `A ${formatBytes(info.size)} download from the theme catalog.` : 'Checking the theme catalog…'));
  const fraction = mine?.phase === 'downloading' && mine.total > 0 ? Math.min(1, mine.received / mine.total) : null;
  return (
    <div
      ref={card}
      className="toast host-theme"
      role="group"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-why`}
      onKeyDown={noRepeatedEnter}
    >
      <Download aria-hidden="true" />
      <div className="grow host-theme-body">
        <span className="host-theme-title" id={`${id}-title`}>
          {title}
        </span>
        {/* Said as the card arrives, as the other decisions' reasons are. */}
        <span className="host-theme-why" id={`${id}-why`} role="status">
          {why}
        </span>
        <span className={`host-theme-status${failed && !mine ? ' problem' : ''}`}>{status}</span>
        {mine && (
          <div
            className="host-theme-bar"
            role="progressbar"
            aria-label={`Installing ${name} ${need.version}`}
            aria-valuemin={0}
            aria-valuemax={100}
            {...(fraction === null ? {} : { 'aria-valuenow': Math.round(fraction * 100) })}
          >
            <span
              style={{ width: fraction === null ? undefined : `${fraction * 100}%` }}
              className={fraction === null ? 'busy' : undefined}
            />
          </div>
        )}
        {/* Said once as the install moves on, never each piece of the download, and why it can't go in. */}
        <span className="sr-only" role="status">
          {mine ? (mine.phase === 'installing' ? `Installing ${name}` : `Downloading ${name}`) : (failed ?? '')}
        </span>
        <span className="notice-later">Answer once this dialog is closed.</span>
        <span className="host-theme-actions">
          {mine ? (
            <button
              type="button"
              className="btn btn-sm"
              disabled={mine.phase === 'installing'}
              {...enterOnKeyUp}
              onClick={cancelHostThemeInstall}
            >
              Cancel
            </button>
          ) : (
            <>
              {!failed && (offered || !info) && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={!offered || !!install}
                  {...enterOnKeyUp}
                  onClick={() => void installHostTheme(need)}
                >
                  {verb}
                </button>
              )}
              {failed && offered && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={!!install}
                  {...enterOnKeyUp}
                  onClick={() => void installHostTheme(need)}
                >
                  Try again
                </button>
              )}
              <button type="button" className="btn btn-sm btn-ghost" {...enterOnKeyUp} onClick={() => declineHostTheme(need)}>
                Not now
              </button>
            </>
          )}
        </span>
      </div>
    </div>
  );
}
