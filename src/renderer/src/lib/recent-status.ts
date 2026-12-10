import type { RecentProject } from '@shared/api';

/** What a project's card says waits in it (#5310), as the toolbar says it: edits not published yet, tasks to do, notes open. */
export function recentStatus(r: Pick<RecentProject, 'editsWaiting' | 'openTasks' | 'openNotes'>): Array<{ key: string; text: string }> {
  const out: Array<{ key: string; text: string }> = [];
  if (r.editsWaiting) out.push({ key: 'edits', text: 'Edits waiting' });
  if (r.openTasks) out.push({ key: 'tasks', text: `${r.openTasks} ${r.openTasks === 1 ? 'task' : 'tasks'} to do` });
  if (r.openNotes) out.push({ key: 'notes', text: `${r.openNotes} ${r.openNotes === 1 ? 'note' : 'notes'} open` });
  return out;
}
