import { useEffect } from 'react';
import { openMenus } from '../../components/ui';
import type { SlashCommand } from '../../lib/slashCommands';

/**
 * The `/` menu over the composer (#4542): the built-in commands what is typed could become, with what each does. The
 * cursor stays in the message, as in the `@` menu, and the editor's shortcuts stay out of the way while it is open.
 */
export function SlashMenu({
  id,
  rows,
  active,
  optionId,
  onHover,
  onPick
}: {
  id: string;
  rows: readonly SlashCommand[];
  active: number;
  optionId: (i: number) => string;
  onHover: (i: number) => void;
  onPick: (row: SlashCommand) => void;
}) {
  useEffect(() => {
    openMenus.count++;
    return () => {
      openMenus.count--;
    };
  }, []);
  // Rows wrap what they do (#5432), so a short window can hold fewer than all of them: the keyboard's row stays in view.
  useEffect(() => {
    document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  }, [active, optionId, rows.length]);
  return (
    // Pressing in it never takes the cursor out of the message.
    <div className="menu mention-menu slash-menu" onMouseDown={(e) => e.preventDefault()}>
      <div role="listbox" id={id} aria-label="Chat commands">
        {rows.map((r, i) => (
          <div
            key={r.name}
            id={optionId(i)}
            role="option"
            aria-selected={i === active}
            className={`menu-item${i === active ? ' focused' : ''}`}
            onMouseMove={() => i !== active && onHover(i)}
            onClick={() => onPick(r)}
          >
            <span className="slash-name">{r.text}</span>
            <span className="hint">{r.description}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
