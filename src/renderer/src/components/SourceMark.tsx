import { IMPORT_SOURCE_LABELS, IMPORT_SOURCE_MARK_PATHS, type ImportSourceId } from '@shared/source-marks';

/**
 * A platform's mark, for a site imported from it (src/shared/source-marks.ts), in the text's own colour. Decorative
 * unless `named`, for a mark with no words beside it that say the platform.
 */
export function SourceMark({
  source,
  size = 16,
  named = false,
  className
}: {
  source: ImportSourceId;
  size?: number;
  named?: boolean;
  className?: string;
}) {
  const label = `${IMPORT_SOURCE_LABELS[source]} logo`;
  return (
    <svg
      className={['source-mark', className].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      focusable="false"
      data-source-mark={source}
      {...(named ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      {named && <title>{label}</title>}
      <path d={IMPORT_SOURCE_MARK_PATHS[source]} />
    </svg>
  );
}
