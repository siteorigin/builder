/**
 * The editor's requests to the project's assistant: its conversations, and the runs in them.
 */
import { dialog, nativeImage, app } from 'electron';
import type { SaveDialogOptions } from 'electron';
import { open as fsOpen, rm } from 'node:fs/promises';
import { perf } from '../../perf';
import type { ForkConversationOptions, ChatContext } from '@shared/api';
import { isInside } from '../../controller';
import { whenPrepared } from '../../ipc-handle';
import { DESIGN_GOES_NOW } from '@agent/orchestrator-conversations';
import { TEXT_FILE_FILTERS, readChosenTextFiles } from '../../chat-text-files';
import { readPageFolder } from '../../chat-page-folder';
import {
  readCaptureRequest,
  captureChatScreenshot,
  captureRecordingFrame,
  readFrameKeepRequest,
  keepRecordingFrames,
  screenshotDataUrl
} from '../../chat-screenshots';
import type { ScreenshotRect } from '@shared/chat-screenshots';
import { saveGeneratedFile } from '../../chat-downloads';
import { forkInOpening } from '../../conversation-fork';
import { atomicWrite } from '../../project/fsutil';
import { MAX_DIRECTIONS } from '@shared/design-directions';
import { win } from '../state';
import { aiJournal } from '../launch';
import { controller } from '../services';
import { readOnlyReason } from '../read-only';
import { learnHistory } from '../recording';
import { aiFeaturesOff, AI_OFF, AI_TURNS_SPENT } from '../providers';
import { projectAssistant, sendAi } from '../assistant';

/** The project's conversations all need its assistant. Settings and the chat on Welcome can run without it. */
export function registerConversations(handle: ReturnType<typeof whenPrepared>) {
  handle('ai:conversations', (opts?: { design?: boolean }) => projectAssistant.ready.loadConversations({ design: opts?.design === true }));
  handle('ai:newConversation', () => projectAssistant.ready.newConversation());
  handle('ai:openConversation', (id: string, opts?: { adopt?: boolean; keepSite?: boolean }) =>
    projectAssistant.ready.openConversation(id, opts)
  );
  // Read only for the opening of the project it was asked about, and answered only while that opening lasts.
  // What main shows once its moves between conversations are done (#5397), for the opening the editor asks about.
  handle('ai:shownConversation', async (key: unknown) => {
    const changed = 'The project changed, so the conversation was not shown.';
    if (typeof key !== 'string' || key !== controller.openingKey) throw new Error(changed);
    const shown = await projectAssistant.ready.shownConversation();
    if (!shown || key !== controller.openingKey) throw new Error(changed);
    return shown;
  });
  handle('ai:readConversation', async (id: unknown, key?: unknown) => {
    const changed = 'The project changed, so the conversation was not read.';
    if (typeof key !== 'string' || key !== controller.openingKey) throw new Error(changed);
    const read = await projectAssistant.ready.readConversation(id, { forDisplay: true }).catch((e: unknown) => {
      throw key === controller.openingKey ? e : new Error(changed);
    });
    if (key !== controller.openingKey) throw new Error(changed);
    return read;
  });
  // Where a conversation can be forked from with its design (#5173): read as a conversation is, in its own opening.
  handle('ai:forkPoints', async (id: unknown, key?: unknown) => {
    const changed = 'The project changed, so the conversation was not read.';
    if (typeof key !== 'string' || key !== controller.openingKey) throw new Error(changed);
    const points = await projectAssistant.ready.forkPoints(id).catch((e: unknown) => {
      throw key === controller.openingKey ? e : new Error(changed);
    });
    if (key !== controller.openingKey) throw new Error(changed);
    return points;
  });
  // Renamed or deleted only in the opening of the project the author did it in; a read-only view changes neither.
  handle('ai:renameConversation', (id: string, title: unknown, key?: string) => {
    if (typeof key !== 'string' || key !== controller.openingKey)
      throw new Error('The project changed, so the conversation was not renamed.');
    const blocked = readOnlyReason();
    if (blocked) throw new Error(blocked);
    return projectAssistant.ready.renameConversation(id, title);
  });
  handle('ai:organizeConversations', (organization: unknown, revision: unknown, key?: string) => {
    if (typeof key !== 'string' || key !== controller.openingKey)
      throw new Error('The project changed, so the conversations were not organized.');
    const blocked = readOnlyReason();
    if (blocked) throw new Error(blocked);
    return projectAssistant.ready.organizeConversations(organization, revision);
  });
  handle('ai:deleteConversation', async (id: string, key?: string, designKept?: boolean) => {
    if (typeof key !== 'string' || key !== controller.openingKey)
      throw new Error('The project changed, so the conversation was not deleted.');
    const blocked = readOnlyReason();
    if (blocked) throw new Error(blocked);
    // Its question said its design stays (#5429): one that would go now is refused before its unsent message is let go
    // of. The delete checks again in its turn, after any delete queued before it.
    const session = controller.session;
    if (designKept && session && (await session.designsLost([id])).includes(id)) throw new Error(DESIGN_GOES_NOW);
    if (key !== controller.openingKey) throw new Error('The project changed, so the conversation was not deleted.');
    // Its unsent message goes first, while this opening is current: it never outlives the conversation, even if the
    // project closes during the delete. A delete that fails puts it back.
    const restore = controller.forgetConversation(id, key);
    try {
      return await projectAssistant.ready.deleteConversation(id, { designKept });
    } catch (e) {
      restore();
      throw e;
    }
  });
  // What a delete or Clear history would lose of the designs (#5429), read as its question is asked, in its own opening.
  handle('ai:designsLost', async (id: string | null, key: string) => {
    const changed = 'The project changed, so its conversations were not read.';
    const session = controller.session;
    if (key !== controller.openingKey || !session) throw new Error(changed);
    const lost = await session.designsLost(id === null ? null : [id]);
    if (key !== controller.openingKey || controller.session !== session) throw new Error(changed);
    return lost;
  });
  // Compacted only in the opening of the project the author asked in (#4543); a read-only view changes nothing.
  handle('ai:compactConversation', (id: string, key: string) => {
    if (key !== controller.openingKey) throw new Error('The project changed, so the conversation was not compacted.');
    const blocked = readOnlyReason();
    if (blocked) throw new Error(blocked);
    return projectAssistant.ready.compactConversation(id);
  });
  // Forked only in the opening of the project the author asked in (#5166), and answered only while it lasts; a
  // read-only view keeps no conversation. A fork the opening's end overtook is not put in place.
  handle('ai:forkConversation', (id: string, key: string, options?: ForkConversationOptions) =>
    forkInOpening(key, {
      openingKey: () => controller.openingKey,
      readOnlyReason,
      fork: (current) => projectAssistant.ready.forkConversation(id, options, current)
    })
  );
  // Chat history belongs to the app editing the project; a read-only view never clears it.
  handle('ai:clearHistory', async (key?: string, designsTold?: string[]) => {
    // Cleared only in the opening of the project the confirmation was given in.
    if (key !== undefined && key !== controller.openingKey) throw new Error('The project changed, so its history was not cleared.');
    // Refused, as a rename or a delete is: an answer would read as cleared, and the editor would let go of its drafts.
    const blocked = readOnlyReason();
    if (blocked) throw new Error(blocked);
    return projectAssistant.ready.clearHistory({ designsTold });
  });
  // A question may be asked of a project another app is editing; the orchestrator decides (it writes nothing).
  // Text files to attach to a message (#1925): only those the chooser returned are read.
  handle('ai:chooseTextFiles', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Attach text files',
      properties: ['openFile', 'multiSelections'],
      filters: TEXT_FILE_FILTERS
    });
    return r.canceled || !r.filePaths.length ? null : readChosenTextFiles(r.filePaths);
  });
  handle('ai:choosePageFolder', async (dropped?: string) => {
    let path = dropped;
    if (path === undefined) {
      const r = await dialog.showOpenDialog(win!, {
        title: 'Attach a page or site folder',
        buttonLabel: 'Choose folder',
        message: 'Attach Markdown from this folder and add pictures here or in an images, photos, pictures or media subfolder to Assets.',
        properties: ['openDirectory']
      });
      if (r.canceled || !r.filePaths.length) return null;
      path = r.filePaths[0];
    }
    if (!path) return { error: 'Drop a folder from this computer.' };
    const page = await readPageFolder(path, { site: true });
    return 'error' in page ? page : { files: page.files, pictures: page.pictures };
  });
  // A region of the editor window for an AI message (#4538), taken as the window shows it and kept in the project's
  // private chat folder; only in the opening it was asked from, and never in a project open read-only.
  handle('ai:captureScreenshot', async (raw: unknown, key?: unknown) => {
    const session = controller.session;
    if (typeof key !== 'string' || key !== controller.openingKey || !session || !win)
      return { ok: false, message: 'The project changed, so the screenshot was not taken.' };
    if (session.readOnly) return { ok: false, message: session.readOnly.reason };
    const request = readCaptureRequest(raw);
    if (!request) return { ok: false, message: 'The screenshot couldn’t be taken. Try again.' };
    const contents = win.webContents;
    const [width, height] = win.getContentSize();
    return captureChatScreenshot(
      {
        zoomFactor: contents.getZoomFactor(),
        size: { width, height },
        capture: (rect) => contents.capturePage(rect, { stayHidden: true })
      },
      request,
      (...parts) => session.local(...parts),
      {
        still: () => controller.openingKey === key && controller.session === session && !session.readOnly && !contents.isDestroyed(),
        own: (fn) => session.whileOwner(fn)
      }
    );
  });
  // A frame of a recording of a region (#4539), taken as a screenshot is but kept nowhere: the editor holds the
  // recording until frames of it are picked, so dropping it there is all it takes to let it go.
  handle('ai:captureFrame', async (raw: unknown, key?: unknown) => {
    const session = controller.session;
    if (typeof key !== 'string' || key !== controller.openingKey || !session || !win)
      return { ok: false, message: 'The project changed, so the recording stopped.' };
    if (session.readOnly) return { ok: false, message: session.readOnly.reason };
    const r = raw as Partial<ScreenshotRect> | null;
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
    if (!r || typeof r !== 'object' || !ok(r.x) || !ok(r.y) || !ok(r.width) || !ok(r.height) || r.width < 1 || r.height < 1)
      return { ok: false, message: 'The frame couldn’t be taken.' };
    const contents = win.webContents;
    const [width, height] = win.getContentSize();
    return captureRecordingFrame(
      {
        zoomFactor: contents.getZoomFactor(),
        size: { width, height },
        capture: (rect) => contents.capturePage(rect, { stayHidden: true })
      },
      { x: r.x, y: r.y, width: r.width, height: r.height },
      () => controller.openingKey === key && controller.session === session && !session.readOnly && !contents.isDestroyed()
    );
  });
  // The frames picked from a recording (#4539), kept as screenshots in the project's private chat folder, as a
  // captured region is: only in the opening they were asked from, never in a project open read-only.
  handle('ai:keepFrames', async (raw: unknown, key?: unknown) => {
    const session = controller.session;
    if (typeof key !== 'string' || key !== controller.openingKey || !session || !win)
      return { ok: false, message: 'The project changed, so the frames were not added.' };
    if (session.readOnly) return { ok: false, message: session.readOnly.reason };
    const request = readFrameKeepRequest(raw);
    if (!request) return { ok: false, message: 'The frames couldn’t be added. Try again.' };
    const contents = win.webContents;
    return keepRecordingFrames(
      (bytes) => nativeImage.createFromBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)),
      request,
      (...parts) => session.local(...parts),
      {
        still: () => controller.openingKey === key && controller.session === session && !session.readOnly && !contents.isDestroyed(),
        own: (fn) => session.whileOwner(fn)
      }
    );
  });
  // A screenshot's picture for its chip and preview, in the opening it was asked from. Reading changes nothing, so a
  // project open read-only shows its conversations' screenshots too.
  handle('ai:screenshot', async (raw: unknown, key?: unknown) => {
    const session = controller.session;
    if (typeof key !== 'string' || key !== controller.openingKey || !session) return null;
    return screenshotDataUrl((...parts) => session.local(...parts), raw);
  });
  // A copy of a file a turn made (#1926), found by its conversation and ID, saved where the author chooses; only in the
  // opening it was asked from. Saving reads the project, so a read-only view can save one too.
  handle('ai:saveGeneratedFile', async (conversationId: unknown, fileId: unknown, key?: unknown) => {
    const session = controller.session;
    if (typeof key !== 'string' || key !== controller.openingKey || !session)
      return { ok: false, message: 'The project changed, so the file was not saved.' };
    return saveGeneratedFile({
      find: () => projectAssistant.ready.generatedFile(conversationId, fileId),
      choose: async (options) => {
        const r = await dialog.showSaveDialog(win!, options as SaveDialogOptions);
        return r.canceled || !r.filePath ? null : r.filePath;
      },
      documents: app.getPath('documents'),
      projectDir: session.dir,
      isInside,
      stillOpen: () => controller.openingKey === key && controller.session === session,
      write: async (path, data, fresh) => {
        const open = () => controller.openingKey === key && controller.session === session;
        if (!fresh)
          return (await atomicWrite(path, data, { beforeReplace: async () => open(), retryCheck: async () => open() }))
            ? 'written'
            : 'closed';
        if (!open()) return 'closed';
        let handle: Awaited<ReturnType<typeof fsOpen>>;
        try {
          handle = await fsOpen(path, 'wx');
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'EEXIST') return 'exists';
          throw e;
        }
        // The file created here is this save's: one it could not finish is taken back, never left half written.
        try {
          await handle.writeFile(data);
          await handle.close();
        } catch (e) {
          await handle.close().catch(() => undefined);
          await rm(path, { force: true }).catch(() => undefined);
          throw e;
        }
        return 'written';
      },
      saved: (path) => controller.allowReveal(path)
    });
  });
  handle('ai:send', (text: string, ctx, conversationId?: string, recipient?: unknown) =>
    sendAi(text, ctx, typeof conversationId === 'string' ? conversationId : undefined, recipient)
  );
  // Try variations (#5176): each variation is a request of its own, counted as one.
  handle('ai:tryVariations', async (text: string, ctx, count: 2 | 3, conversationId?: string, recipient?: unknown) => {
    perf.mark('ai.send', { mode: 'edit' });
    if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
    const readOnly = readOnlyReason();
    if (readOnly) return { ok: false, message: readOnly };
    let admitted = 0;
    for (; aiJournal && admitted < count; admitted++) if (!aiJournal.admit()) break;
    const giveBack = (n: number) => {
      for (let i = 0; i < n; i++) aiJournal?.giveBack();
    };
    if (aiJournal && admitted < count) {
      giveBack(admitted);
      return { ok: false, message: AI_TURNS_SPENT };
    }
    const made = await projectAssistant.ready.tryVariations(
      text,
      ctx as ChatContext,
      count,
      typeof conversationId === 'string' ? conversationId : undefined,
      recipient
    );
    const started = made.variations?.filter((v) => v.runId) ?? [];
    giveBack(Math.max(0, admitted - started.length));
    // Admitted just before the deadline, but started after it stopped everything: stopped now.
    if (aiJournal?.turns().spent) for (const v of started) void projectAssistant.ready.stopRun(v.runId!);
    return made;
  });
  // Design directions (#5179): each branch made now is a request of its own, counted as one; one made before is not.
  handle('ai:branchDirections', async (conversationId: string, key: string, messageId: string, ids: string[], recipient?: unknown) => {
    const changed = { ok: false, message: 'The project changed, so no direction was tried.' };
    // Made only in the opening of the project the author asked in, and nothing more once it ends (as a fork is).
    const current = () => key === controller.openingKey;
    if (!current()) return changed;
    perf.mark('ai.send', { mode: 'edit' });
    if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
    if (!current()) return changed;
    const count = Math.min(Array.isArray(ids) ? ids.length : 0, MAX_DIRECTIONS);
    let admitted = 0;
    for (; aiJournal && admitted < count; admitted++) if (!aiJournal.admit()) break;
    const giveBack = (n: number) => {
      for (let i = 0; i < n; i++) aiJournal?.giveBack();
    };
    if (aiJournal && admitted < count) {
      giveBack(admitted);
      return { ok: false, message: AI_TURNS_SPENT };
    }
    let started: string[] = [];
    try {
      const made = await projectAssistant.ready.branchDirections(conversationId, messageId, ids, recipient, current);
      started = (made.branches ?? []).flatMap((b) => (b.runId ? [b.runId] : []));
      // Admitted just before the deadline, but started after it stopped everything: stopped now.
      if (aiJournal?.turns().spent) for (const runId of started) void projectAssistant.ready.stopRun(runId);
      return current() ? made : changed;
    } finally {
      // Only the requests that started are counted.
      giveBack(Math.max(0, admitted - started.length));
    }
  });
  // Stop exactly that request, and answer once it has ended and its changes are rolled back, or kept (#6943).
  handle('ai:stop', (runId, how) => projectAssistant.ready.stopRun(runId, how));
  handle('ai:answer', (runId: string, questionId: string, answer: string | { assetId: string }) =>
    projectAssistant.ready.answer(runId, questionId, answer)
  );
  handle('ai:steer', (runId: string, text: string) => projectAssistant.ready.steer(runId, text));
  handle('ai:undoTurn', (runId: string) => learnHistory('chat', () => projectAssistant.ready.undoTurn(runId)));
}
