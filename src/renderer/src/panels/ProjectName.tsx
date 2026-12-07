// A working copy's name is told apart from its original by its end ("… copy", "… v2"), so when the two names don't fit
// the middle gives way and the last characters stay (#4145).
export const NAME_TAIL = 10;

export function ProjectName({ name, split }: { name: string; split: boolean }) {
  const chars = Array.from(name);
  if (!split || chars.length <= NAME_TAIL + 2) return <strong className="site ellipsis">{name}</strong>;
  const at = chars.length - NAME_TAIL;
  // The parts are drawn; the whole name is what a screen reader and the button's accessible name read.
  return (
    <strong className="site split">
      <span className="sr-only">{name}</span>
      <span className="head" aria-hidden="true">
        {chars.slice(0, at).join('')}
      </span>
      <span className="tail" aria-hidden="true">
        {chars.slice(at).join('')}
      </span>
    </strong>
  );
}
