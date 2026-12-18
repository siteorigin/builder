/**
 * The editor's requests about which project is open: recent projects, creating, opening and closing one, and live sessions.
 */
import { validateRoute } from '@shared/routes';
import { recents, recentChoices, removeRecent, pinRecent } from '../../settings';
import { controller } from '../services';
import { teacherRecipient } from '../recording';
import { TEACHER_NO_GUEST_AI, aiFeaturesOff, AI_OFF } from '../providers';
import { handle } from './handle';

export function registerProjectRequests() {
  handle('projects:recents', () => recents(), { anytime: true });
  handle('projects:recentChoices', () => recentChoices());
  handle('projects:removeRecent', (dir: string) => removeRecent(dir));
  handle('projects:pinRecent', (dir: unknown, pinned: unknown) => {
    if (typeof dir !== 'string' || typeof pinned !== 'boolean') throw new Error('A pin needs a project folder and whether to pin it.');
    return pinRecent(dir, pinned);
  });
  handle('projects:create', (opts) => controller.create(opts));
  handle('projects:checkCreateDestination', (name, parentDir, source, folder) =>
    controller.checkCreateDestination(name, parentDir, source, folder)
  );
  handle('projects:suggestRedesignFolder', (name, themeName, parentDir) => controller.suggestRedesignFolder(name, themeName, parentDir));
  handle('projects:cancelCreate', (attempt?: string) => controller.cancelCreate(attempt));
  handle('projects:websiteTools', (hold) => controller.websiteTools(hold));
  handle('projects:releaseWebsiteTools', (hold) => controller.releaseWebsiteTools(hold));
  // The missing recent entry a chosen project may take over (#217): a folder path, or nothing.
  const replacing = (opts: unknown) => {
    const r = (opts as { replaces?: unknown } | null | undefined)?.replaces;
    return typeof r === 'string' && r ? r : undefined;
  };
  // The project trust was asked for (#6371), by its ID, or nothing.
  const trustedId = (opts: unknown) => {
    const id = (opts as { projectId?: unknown } | null | undefined)?.projectId;
    return typeof id === 'string' && id ? id : undefined;
  };
  // The page a siteorigin:// link asked to show (#4578): an address the editor takes, or nothing.
  const linkPage = (opts: unknown) => {
    const p = (opts as { page?: unknown } | null | undefined)?.page;
    return typeof p === 'string' && validateRoute(p) === null ? p : undefined;
  };
  handle('projects:open', (dir?: unknown, opts?: unknown) => {
    if (dir != null && typeof dir !== 'string') return { ok: false, message: 'Could not open the project: no folder or file was named.' };
    const o = opts as { folder?: unknown; separately?: unknown; dropped?: unknown; recent?: unknown } | null | undefined;
    return controller.open(dir ?? undefined, {
      folder: o?.folder === true,
      replaces: replacing(opts),
      separately: typeof o?.separately === 'string' && o.separately ? o.separately : undefined,
      dropped: o?.dropped === true,
      recent: o?.recent === true,
      page: linkPage(opts)
    });
  });
  // Start from a WordPress site on Welcome (#3698): a file chosen for a new project to start from.
  handle('projects:chooseWordPress', () => controller.chooseWordPress());
  handle('projects:chooseWebsiteFolder', () => controller.chooseWebsiteFolder());
  // The picture kept of a project's first page, decoded while it opens (#1766): asked for with the click on its card.
  handle('projects:keptPicture', (dir: unknown) => controller.keptPicture(dir));
  // The same picture on the newest project's card on Welcome, read as it is: asked for once the list is up.
  handle('projects:recentPicture', (dir: unknown) => controller.recentPicture(dir), { anytime: true });
  // The unpacking dialog's Cancel, or the downloading dialog's, which names the download it shows (#3413).
  handle('projects:cancelOpen', (download?: unknown) => {
    if (download === undefined) return controller.cancelUnpacking();
    if (typeof download === 'number') controller.cancelDownload(download);
    return null;
  });
  // What unpackings stopped part way left (#6451), on Welcome.
  handle('projects:interruptedUnpacks', () => controller.interruptedUnpacks());
  handle('projects:clearUnpack', (id: string) => controller.clearUnpack(id));
  handle('projects:dismissUnpack', (id: string) => controller.dismissUnpack(id));
  // A recent project's card pointed at or focused on Welcome, or none any more (#1767): a folder path, or null.
  handle('projects:warm', (dir?: unknown) => controller.warm(typeof dir === 'string' && dir ? dir : null));
  handle('projects:trustAndOpen', (dir: string, opts?: unknown) =>
    controller.trustAndOpen(dir, { replaces: replacing(opts), projectId: trustedId(opts), page: linkPage(opts) })
  );
  handle('projects:repair', (dir: unknown, version: unknown) => controller.repairDamaged(dir, version));
  handle('projects:close', () => controller.closeProject());
  handle('projects:discardWordPressStart', (opening: unknown) =>
    typeof opening === 'string'
      ? controller.discardWordPressStart(opening)
      : { ok: false, message: 'No project was named, so nothing was deleted.' }
  );
  handle('projects:duplicate', (opts?: unknown) => {
    const o = (opts ?? {}) as { name?: unknown; parentDir?: unknown; opening?: unknown; mode?: unknown };
    if (
      typeof o.name !== 'string' ||
      typeof o.parentDir !== 'string' ||
      typeof o.opening !== 'string' ||
      (o.mode !== 'copy' && o.mode !== 'fresh')
    )
      return { ok: false, field: 'form', message: 'The project could not be copied: no name or folder was given.' };
    return controller.duplicate({ name: o.name, parentDir: o.parentDir, opening: o.opening, mode: o.mode });
  });
  handle('projects:reveal', (p?: unknown) => controller.revealInFinder(p));
}

export function registerLiveRequests() {
  // Hosting a live session of the open project (#762). Every argument is checked by the manager; each command names
  // the session it is for, so one meant for a session that has ended reaches no other.
  handle('live:start', (opts: unknown) => controller.live.start(opts));
  handle('live:stop', (run: unknown) => controller.live.stop(run));
  handle('live:admit', (run: unknown, guestId: unknown, role: unknown, guestExpiresAt?: unknown) =>
    controller.live.admit(run, guestId, role, guestExpiresAt ?? null)
  );
  handle('live:decline', (run: unknown, guestId: unknown) => controller.live.decline(run, guestId));
  handle('live:setRole', (run: unknown, guestId: unknown, role: unknown) => controller.live.setRole(run, guestId, role));
  handle('live:setGuestExpiry', (run: unknown, guestId: unknown, guestExpiresAt: unknown) =>
    controller.live.setGuestExpiry(run, guestId, guestExpiresAt)
  );
  handle('live:kick', (run: unknown, guestId: unknown) => controller.live.kick(run, guestId));
  handle('live:setLocked', (run: unknown, locked: unknown) => controller.live.setLocked(run, locked));
  handle('live:setGuestNotes', (run: unknown, allowed: unknown) => controller.live.setGuestNotes(run, allowed));
  handle('live:extend', (run: unknown, expiresAt: unknown) => controller.live.extend(run, expiresAt));
  handle('live:presence', (run: unknown, presence: unknown) => controller.live.setPresence(run, presence));
  handle('live:cursor', (run: unknown, cursor: unknown) => controller.live.setCursor(run, cursor));
  handle('live:elementLock', (run: unknown, command: unknown) => controller.live.elementLock(run, command));
  handle('live:setAi', (run: unknown, guestId: unknown, grant: unknown) => controller.live.setAi(run, guestId, grant));
  handle('live:state', () => controller.live.state);
  // This app as a guest in another computer's live session (#766). Joining needs no project open here; each call
  // names the join it is for, so one meant for a join that has ended reaches no other.
  handle('remote:join', (opts: unknown) => {
    if (controller.session) return { ok: false, message: 'Close the open project before joining a live session.' };
    // The app ends (or restarts into an update) without leaving a session joined now, and what is typed in it is lost.
    if (controller.quitting) return { ok: false, message: 'SiteOrigin Studio is quitting, so the live session was not joined.' };
    // A project pointed at on Welcome is not what is being joined: its preview stops.
    void controller.dropWarm();
    return controller.remote.join(opts);
  });
  handle('remote:leave', () => controller.remote.leave());
  handle('remote:state', () => controller.remote.state);
  handle('remote:snapshot', (joinId: unknown, fresh?: unknown) => controller.remote.snapshot(joinId, fresh === true));
  handle('remote:apply', (joinId: unknown, batch: unknown) => controller.remote.apply(joinId, batch));
  handle('remote:stepHistory', (joinId: unknown, direction: unknown, entryId: unknown) =>
    controller.remote.stepHistory(joinId, direction, entryId)
  );
  handle('remote:drafts', (joinId: unknown) => controller.remote.drafts(joinId));
  handle('remote:keepDraft', (joinId: unknown, draft: unknown) => controller.remote.keepDraft(joinId, draft));
  handle('remote:dropDraft', (joinId: unknown, id: unknown, upTo?: unknown) => controller.remote.dropDraft(joinId, id, upTo));
  handle('remote:presence', (joinId: unknown, presence: unknown) => controller.remote.presence(joinId, presence));
  handle('remote:cursor', (joinId: unknown, cursor: unknown) => controller.remote.cursor(joinId, cursor));
  handle('remote:elementLock', (joinId: unknown, command: unknown) => controller.remote.elementLock(joinId, command));
  handle('remote:ai', (joinId: unknown) => controller.remote.ai(joinId));
  // A guest's own AI features off (#3385) send nothing to the host's AI either.
  // One turned off while the host was taking it is stopped as soon as the host names it (LiveGuestManager.stopOwnAi).
  // A teacher launch (#4919) sends its chats to its teacher alone: never a guest's to another computer's AI.
  handle('remote:aiSend', async (joinId: unknown, text: unknown, context: unknown) =>
    teacherRecipient()
      ? { ok: false, message: TEACHER_NO_GUEST_AI }
      : (await aiFeaturesOff())
        ? { ok: false, message: AI_OFF }
        : controller.remote.aiSend(joinId, text, context)
  );
  handle('remote:aiStop', (joinId: unknown, runId: unknown, how: unknown) => controller.remote.aiStop(joinId, runId, how));
  handle(
    'remote:aiAnswer',
    async (joinId: unknown, runId: unknown, questionId: unknown, answer: unknown) =>
      !teacherRecipient() && !(await aiFeaturesOff()) && controller.remote.aiAnswer(joinId, runId, questionId, answer)
  );
  handle('remote:notes', (joinId: unknown) => controller.remote.notes(joinId));
  handle('remote:addNote', (joinId: unknown, draft: unknown) => controller.remote.addNote(joinId, draft));
  handle('remote:resolveNote', (joinId: unknown, id: unknown, resolved: unknown) => controller.remote.resolveNote(joinId, id, resolved));
  handle('remote:deleteNote', (joinId: unknown, id: unknown, onlyResolved: unknown) =>
    controller.remote.deleteNote(joinId, id, onlyResolved)
  );
  // The open project's pinned notes (#770), in the opening each call names.
  handle('notes:list', (opening: unknown) => controller.listNotes(opening));
  handle('notes:add', (opening: unknown, draft: unknown) => controller.addNote(opening, draft));
  handle('notes:resolve', (opening: unknown, id: unknown, resolved: unknown) => controller.resolveNote(opening, id, resolved));
  handle('notes:edit', (opening: unknown, id: unknown, text: unknown) => controller.editNote(opening, id, text));
  handle('notes:delete', (opening: unknown, id: unknown, onlyResolved: unknown) => controller.deleteNote(opening, id, onlyResolved));
}
