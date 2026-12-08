import type { FluidZoomIssue } from '@shared/fluid-zoom';

/** The zoom problems of a fluid size (WCAG 1.4.4), each as a badge with its explanation and a bound that would pass. */
export function FluidZoomNotes({ issues }: { issues: FluidZoomIssue[] }) {
  return (
    <>
      {issues.map((z) => (
        <div key={z.level} className={`ss-zoom ss-zoom-${z.level}`} role={z.level === 'error' ? 'alert' : 'status'}>
          <span className="ss-zoom-badge">{z.level === 'error' ? 'Zoom error' : 'Zoom warning'}</span> {z.message} Try {z.suggestion}.
        </div>
      ))}
    </>
  );
}
