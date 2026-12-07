import { Fragment, type CSSProperties } from 'react';
import { Tooltip } from '../components/Tooltip';

/**
 * A full path that wraps at its separators, with the file or folder it ends in standing out. `compact` keeps it to one
 * line for an earlier export: the folder gives way from its start, the name always shows whole, and the text (selected,
 * copied, or read aloud) is still the full path.
 */
export function ExportPath({ path, id, compact }: { path: string; id?: string; compact?: boolean }) {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
  if (compact)
    return (
      <Tooltip label={path}>
        <span
          className="export-path is-compact"
          id={id}
          // A path reads left to right, its file name last, whichever way the editor reads (#4564).
          dir="ltr"
          style={{ '--name': `${path.length - cut + 0.5}ch` } as CSSProperties}
        >
          {cut > 0 && (
            <span className="export-path-dir">
              <bdi dir="ltr">{path.slice(0, cut)}</bdi>
            </span>
          )}
          <strong>{path.slice(cut)}</strong>
        </span>
      </Tooltip>
    );
  return (
    <span className="export-path" id={id} dir="ltr">
      {path
        .slice(0, cut)
        .split(/(?<=[/\\])/)
        .map((part, i) => (
          <Fragment key={i}>
            {part}
            <wbr />
          </Fragment>
        ))}
      <strong>{path.slice(cut)}</strong>
    </span>
  );
}
