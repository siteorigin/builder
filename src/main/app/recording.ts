/**
 * Learning mode and teacher mode (learning.ts): what this launch records of its chats, and who may answer them.
 */
import { app } from 'electron';
import { join } from 'node:path';
import type { Recipient } from '@shared/turn-model';
import { teacherServerKey } from '@shared/teacher-endpoints';
import { type LearningRecorder, type HistoryStep, historyChanges, openLearning } from '../learning';
import { redact } from '@agent/types';
import { automated, BUILD } from './launch';
import { controller } from './services';
import { logging, mainLog } from './log';

/** Why teacher mode was asked for at launch and could not start (learning.ts): then no request is sent anywhere. */
let teacherRefused: string | null = null;
export const TEACHER_ONLY =
  'This launch records teaching chats, so it sends only the open project’s chats, and only to its teacher. Quit and open SiteOrigin Studio without --learning-teacher for anything else.';

/**
 * Teacher mode (#4919, @agent/teacher): the recipient every author request in this launch goes to, the open model that
 * teaches (named at launch, @shared/teacher-endpoints), or why none can; null in any other launch.
 */
export function teacherRecipient(): Recipient | { error: string } | null {
  if (teacherRefused) return { error: `Teacher mode could not start, so nothing is sent: ${teacherRefused}` };
  const endpoint = learning?.teacherEndpoint;
  return endpoint ? { provider: 'local', model: endpoint.model, localServer: teacherServerKey(endpoint.host) } : null;
}

/** Learning mode's recorder (#1566), made at launch once the log is open (below); null while learning mode is off. */
export let learning: LearningRecorder | null = null;

/**
 * `act`, a change of History, with learning mode told of each AI run it took back or brought back (#1566), however it
 * was asked for: the chat's Undo, the toolbar, History, or a reviewed undo of one turn (learning.ts historyChanges). It
 * runs at once, as it would with learning mode off; two that overlap may both see a change, which is recorded once.
 */
export async function learnHistory<T>(via: string, act: () => T): Promise<Awaited<T>> {
  const session = learning ? controller.session : null;
  const steps = (): HistoryStep[] =>
    session
      ? session.historyInfo().entries.map((e) => ({
          id: e.id,
          applied: e.applied,
          ...(e.source === 'ai' && e.runId ? { runId: e.runId } : {}),
          ...(e.revertsRunId ? { revertsRunId: e.revertsRunId } : {})
        }))
      : [];
  const before = session ? steps() : null;
  const result = await act();
  // A step refused (another one got there first) changed nothing of its own.
  if (learning && session && before && controller.session === session && (result as { ok?: unknown } | undefined)?.ok !== false)
    for (const c of historyChanges(before, steps())) learning.recordRun(c.runId, { type: c.type, via });
  return result;
}
// Learning mode (#1566, learning.ts): on only when SITEORIGIN_LEARNING turns it on at launch. An automated run is
// recorded only when its own command line asks for teacher mode (#4919) with a folder of its own, so a test never
// writes a person's recordings, whatever environment it inherits; and it logs only into the profile it was given.
learning = openLearning({
  env: process.env,
  argv: process.argv,
  automated,
  defaultDir: join(app.getPath('userData'), 'learning'),
  // The person's own profile's folder too, wherever a test or a Chromium switch put this launch's profile: Electron's
  // default, read without asking for userData, which would make the folder (#4919).
  ordinary: () => [join(app.getPath('appData'), app.name, 'learning')],
  app: { name: app.name, version: app.getVersion(), commit: BUILD.commit },
  log: (level, m) => (logging ? mainLog.write(level, redact(m)) : console.info(redact(m))),
  refused: (why) => {
    teacherRefused = why;
  }
});
