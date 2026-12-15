/**
 * A group under the page list in the Pages panel (the site's collections, the Shopify storefront): things that make
 * pages, but are not pages, so they sit in a section of their own. Its heading spans the panel under a full-width rule,
 * says how many the group holds, and folds the group away; folded is remembered for this viewer and project (a
 * convenience, so it may be lost). The rows wear a framed glyph tile (PagesPanel.css), never the page rows' bare glyph.
 */
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { useStore } from '../store';

const closedKey = (dir: string, group: string) => `pages-group-closed:${dir}:${group}`;
function readClosed(dir: string, group: string): boolean {
  try {
    return localStorage.getItem(closedKey(dir, group)) === '1';
  } catch {
    return false;
  }
}
function saveClosed(dir: string, group: string, closed: boolean) {
  try {
    if (closed) localStorage.setItem(closedKey(dir, group), '1');
    else localStorage.removeItem(closedKey(dir, group));
  } catch {
    // Not kept: the group starts open next time.
  }
}

export function PagesGroup({
  group,
  headId,
  label,
  count,
  current,
  reveal,
  note,
  testId,
  children
}: {
  /** Names the group in what is remembered of it. */
  group: string;
  headId: string;
  label: string;
  count: number;
  /** What of the group is open on the canvas, said under the folded heading so folding never hides it. */
  current?: string | null;
  /** A choice elsewhere in Pages needs a control inside this group. */
  reveal?: boolean;
  /** A line under the heading while the group is open (a guest's, say). */
  note?: ReactNode;
  testId?: string;
  children: ReactNode;
}) {
  const dir = useStore((s) => s.snapshot?.dir ?? '');
  // Read again when another project opens in the same panel.
  const [kept, setKept] = useState(() => ({ dir, open: !readClosed(dir, group) }));
  const open = kept.dir === dir ? kept.open : !readClosed(dir, group);
  const bodyId = `${headId}-body`;
  const toggle = () => {
    setKept({ dir, open: !open });
    saveClosed(dir, group, open);
  };
  useLayoutEffect(() => {
    if (reveal && !open) toggle();
  }, [reveal]);
  return (
    <section className="pages-collections" aria-labelledby={`${headId}-label`} data-testid={testId} data-group={group}>
      <h4 className="pages-group-head">
        <button type="button" id={headId} className="pages-group-toggle" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
          <ChevronRight aria-hidden="true" />
          <span className="pages-group-label" id={`${headId}-label`}>
            {label}
          </span>
          <span className="badge pages-group-count">
            <span className="sr-only">, </span>
            {count}
          </span>
          {!open && current && (
            <span className="pages-group-current">
              <span className="sr-only">, </span>
              {current}
            </span>
          )}
        </button>
      </h4>
      <div id={bodyId} className="pages-group-body" hidden={!open}>
        {note && <p className="pages-collections-note">{note}</p>}
        <ul>{children}</ul>
      </div>
    </section>
  );
}
