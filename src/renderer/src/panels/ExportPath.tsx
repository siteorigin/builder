import { Fragment, type CSSProperties } from 'react';
import { Tooltip } from '../components/Tooltip';

/** A path's folder (with its last separator) and the file or folder it ends in. */
export function splitExportPath(path: string): { dir: string; name: string } {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
  return { dir: path.slice(0, cut), name: path.slice(cut) };
}

/**
 * A full path that wraps at its separators, with the file or folder it ends in standing out. `compact` keeps it to one
 * line for an earlier export: the folder gives way from its start, the name always shows whole, and the text (selected,
 * copied, or read aloud) is still the full path. `part="dir"` shows only the folder it is in, on one line, under an
 * earlier export's name (ExportFile), where the name is already said: the whole path is still its tooltip.
 */
export function ExportPath({ path, id, compact, part }: { path: string; id?: string; compact?: boolean; part?: 'dir' }) {
  const { dir, name } = splitExportPath(path);
  if (part === 'dir')
    return (
      <Tooltip label={path}>
        <span className="export-path is-compact is-dir" id={id} dir="ltr">
          <span className="export-path-dir">
            <bdi dir="ltr">{dir}</bdi>
          </span>
        </span>
      </Tooltip>
    );
  if (compact)
    return (
      <Tooltip label={path}>
        <span
          className="export-path is-compact"
          id={id}
          // A path reads left to right, its file name last, whichever way the editor reads (#4564).
          dir="ltr"
          style={{ '--name': `${name.length + 0.5}ch` } as CSSProperties}
        >
          {dir && (
            <span className="export-path-dir">
              <bdi dir="ltr">{dir}</bdi>
            </span>
          )}
          <strong>{name}</strong>
        </span>
      </Tooltip>
    );
  return (
    <span className="export-path" id={id} dir="ltr">
      {dir.split(/(?<=[/\\])/).map((piece, i) => (
        <Fragment key={i}>
          {piece}
          <wbr />
        </Fragment>
      ))}
      <strong>{name}</strong>
    </span>
  );
}
