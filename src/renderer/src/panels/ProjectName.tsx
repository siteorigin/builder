// A working copy's name is told apart from its original by its end ("… copy", "… v2"), so when the two names don't fit
// the middle gives way and the last characters stay (#4145).
export const NAME_TAIL = 12;
export function ProjectName({ name, split }: { name: string; split: boolean }) {
  if (!split || name.length <= NAME_TAIL + 8) return <strong className="site ellipsis">{name}</strong>;
  const at = name.length - NAME_TAIL;
  return (
    <strong className="site split">
      <span className="head">{name.slice(0, at)}</span>
      <span className="tail">{name.slice(at)}</span>
    </strong>
  );
}

