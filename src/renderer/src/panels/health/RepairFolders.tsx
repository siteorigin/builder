import { Archive, FolderOpen } from 'lucide-react';
import type { RepairFolder } from '@shared/api';
import { api } from '../../store';
import { HealthGroup, HealthRow } from './parts';

/**
 * The folders repairs of a project that wouldn't open kept its files in (#6383), so they are found after the opening
 * that told of them: the one from before the first attempt, told from what later attempts found.
 */
export function RepairFolders({ folders, dir }: { folders: RepairFolder[]; dir: string }) {
  if (!folders.length) return null;
  return (
    <HealthGroup
      title="Files kept by a repair"
      count={folders.length}
      tone="quiet"
      anchor="repairs"
      note="When this project couldn’t be opened, its files were kept in its recovery folder before a saved version was restored. They stay there until you delete them."
    >
      {folders.map((f) => (
        <HealthRow
          key={f.folder}
          tone="quiet"
          icon={<Archive />}
          item={`repair:${f.folder}`}
          actions={
            <button className="btn btn-sm btn-ghost" onClick={() => void api.projects.reveal(`${dir}/${f.folder}`)}>
              <FolderOpen aria-hidden="true" />
              Show in folder
            </button>
          }
        >
          {!f.attempt ? (
            <>
              <strong>From an earlier attempt.</strong> The files as an attempt at a repair found them, kept <KeptAt at={f.at} />.
            </>
          ) : f.attempt > 1 ? (
            <>
              <strong>Before attempt {f.attempt}.</strong> The files as the attempt before it left them, kept <KeptAt at={f.at} />. Some can
              already be the saved version’s.
            </>
          ) : f.attempts > 1 ? (
            <>
              <strong>Before the first attempt.</strong> The files as they were before anything was restored, kept <KeptAt at={f.at} />.
              Look here for your latest changes.
            </>
          ) : (
            <>
              <strong>Before the repair.</strong> The files as they were before restoring “{f.version}”, kept <KeptAt at={f.at} />.
            </>
          )}
          <span className="health-path">{f.folder}</span>
        </HealthRow>
      ))}
    </HealthGroup>
  );
}

const KeptAt = ({ at }: { at: number }) => (
  <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
);
