/** A batch has one process per teaching session. Share only fixed stop codes through its private work folder. */
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { TeacherLimits } from '@shared/teacher-limits';

export function batchGuardDir(recordings: string, group: string) {
  if (basename(recordings) !== 'recordings' || !/^[a-f0-9]{32}$/.test(group)) throw new Error('Invalid teacher batch group.');
  return join(dirname(recordings), 'work', 'batch-' + group);
}

/** The runner creates this exact, command-specific directory before opening any app. No host response is stored. */
export function batchTeacherLimits(recordings: string, group: string) {
  function directory() {
    const dir = batchGuardDir(recordings, group);
    if (realpathSync(dir) !== dir) throw new Error('Unexpected teacher batch path.');
    return dir;
  }
  return new TeacherLimits({
    read: () => readdirSync(directory()),
    publish: (code) => mkdirSync(join(directory(), code), { mode: 0o700, recursive: true })
  });
}
