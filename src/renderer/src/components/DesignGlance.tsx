/**
 * A branch's design at a glance (#5171, #5431): the colours its head has and one short count of what it changed since
 * its fork, with the whole breakdown for a tooltip and a screen reader. The conversation switcher and the conversation
 * manager (#5433) both show it.
 */
import './DesignGlance.css';
import { changeCount, type DesignCounts, type DesignSwatches } from '@shared/design-diff';
import { Tooltip } from './Tooltip';
import { plural } from '../lib/storage';

/** What a branch's design changed, in words for a narrow row: “2 colors, 1 font”. */
function countWords(c: DesignCounts): string[] {
  const words: Array<[number, string, string]> = [
    [c.color, 'color', 'colors'],
    [c.typography, 'type change', 'type changes'],
    [c.spacing, 'spacing change', 'spacing changes'],
    [c.shape, 'shape change', 'shape changes'],
    [c.pages, 'page', 'pages'],
    [c.sections, 'section', 'sections'],
    [c.components, 'component', 'components']
  ];
  return words.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many));
}

/**
 * A branch's design in words (#5431): the short line a row shows beside its swatches, and the whole breakdown (every
 * category it changed, and its fonts) for the row's tooltip and accessible description. Null when it has nothing to say.
 */
export function designSummary(design: DesignSwatches): { short: string; full: string } | null {
  const total = changeCount(design.counts);
  if (!design.colors.length && !design.fonts.length && !total) return null;
  // Said as what changed, since the chips beside the count show every colour, changed or not.
  const counts = total ? countWords(design.counts).map((w) => (/ colors?$/.test(w) ? `${w} changed` : w)) : [];
  const fonts = design.fonts.length ? `${plural(design.fonts.length, 'font', 'fonts')}: ${design.fonts.join(', ')}` : '';
  // The counts leave out some differences (the site's stylesheet), so no count never says "no changes".
  const short = total ? plural(total, 'change', 'changes') : design.fonts.length ? plural(design.fonts.length, 'font', 'fonts') : '';
  const full = [counts.join(', '), fonts].filter(Boolean).join('. ') || plural(design.colors.length, 'color', 'colors');
  return { short, full };
}

/**
 * A branch's design at a glance (#5171, #5431): the colors its head has and one short count of what it changed, on a
 * single line so several branches fit the popover. The per-category breakdown is the row's tooltip (shown for the
 * pointer and for keyboard focus) and, here, its accessible description, not a pill each.
 */
export function DesignGlance({ design, summary }: { design: DesignSwatches; summary: { short: string; full: string } }) {
  return (
    <Tooltip label={summary.full} side="right">
      <span className="branch-design">
        {design.colors.length > 0 && (
          // The colours themselves, for the eye: their values say nothing read aloud, and what changed is in the words.
          <span className="branch-swatches" aria-hidden="true">
            {design.colors.map((c) => (
              <span key={c.id} className={`branch-swatch${c.changed ? ' changed' : ''}`} style={{ background: c.value }} />
            ))}
          </span>
        )}
        {summary.short && (
          <span className="branch-summary" aria-hidden="true">
            {summary.short}
          </span>
        )}
        <span className="sr-only">{summary.full}</span>
      </span>
    </Tooltip>
  );
}
