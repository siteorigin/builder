import { useEffect, type ReactNode } from 'react';
import { type MentionOption } from '../../lib/chatMentions';
import { mentionSpans } from '@shared/chat-mentions';
import { openMenus } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';

/** What each kind of item an `@` names is called, for a chip's tooltip and a screen reader. */
const MENTION_KIND_NAMES: Record<MentionOption['mention']['kind'], string> = {
  page: 'Page',
  section: 'Section',
  component: 'Component',
  collection: 'Collection',
  entry: 'Entry',
  asset: 'Image or document'
};

/** A sent message's words, with each item it names with `@` (#1999) shown as a chip of its name rather than its token. */
export function MentionedText({ text }: { text: string }) {
  const spans = mentionSpans(text);
  if (!spans.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  spans.forEach((s, i) => {
    if (s.start > at) out.push(text.slice(at, s.start));
    const kind = MENTION_KIND_NAMES[s.mention.kind];
    out.push(
      <Tooltip key={i} label={kind}>
        <span className="mention-chip">
          @{s.mention.label}
          <span className="sr-only"> ({kind.toLowerCase()})</span>
        </span>
      </Tooltip>
    );
    at = s.end;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/**
 * The `@` menu over the composer (#1999): the project's items that match what is typed after the `@`, under a heading
 * for each kind. The cursor stays in the message: its arrows highlight a row, and Enter, Tab or a click writes it in.
 * While it is open the editor's shortcuts stay out of the way, as for any menu.
 */
export function MentionMenu({
  id,
  query,
  rows,
  active,
  optionId,
  onHover,
  onPick
}: {
  id: string;
  query: string;
  rows: MentionOption[];
  active: number;
  optionId: (i: number) => string;
  onHover: (i: number) => void;
  onPick: (row: MentionOption) => void;
}) {
  useEffect(() => {
    openMenus.count++;
    return () => {
      openMenus.count--;
    };
  }, []);
  useEffect(() => {
    document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  }, [active, optionId, rows.length]);
  const groups: Array<{ name: string; from: number; rows: MentionOption[] }> = [];
  rows.forEach((r, i) => {
    const last = groups.at(-1);
    if (last && last.name === r.group) last.rows.push(r);
    else groups.push({ name: r.group, from: i, rows: [r] });
  });
  return (
    // Pressing in it never takes the cursor out of the message.
    <div className="menu mention-menu" onMouseDown={(e) => e.preventDefault()}>
      {rows.length === 0 ? (
        <div className="mention-empty" role="status">
          No pages, sections, components, entries or assets match “{query}”
        </div>
      ) : (
        <div role="listbox" id={id} aria-label="Mention a page, section, component, entry or asset">
          {groups.map((g) => (
            <div key={g.name} role="group" aria-labelledby={`${id}-${g.from}-h`}>
              <div id={`${id}-${g.from}-h`} role="presentation" className="menu-label">
                {g.name}
              </div>
              {g.rows.map((r, j) => {
                const i = g.from + j;
                return (
                  <div
                    key={r.key}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    className={`menu-item mention-row${i === active ? ' focused' : ''}`}
                    onMouseMove={() => i !== active && onHover(i)}
                    onClick={() => onPick(r)}
                  >
                    <span className="grow">{r.label}</span>
                    {r.detail && <span className="hint">{r.detail}</span>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
