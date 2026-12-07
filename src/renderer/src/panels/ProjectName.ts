import { createElement as h } from 'react';

// A working copy's name is told apart from its original by its end ("… copy", "… v2"), so when the two names don't fit
// the middle gives way and the last characters stay (#4145).
export const NAME_TAIL = 10;

export function ProjectName({ name, split }: { name: string; split: boolean }) {
  const chars = Array.from(name);
  if (!split || chars.length <= NAME_TAIL + 2) return h('strong', { className: 'site ellipsis' }, name);
  const at = chars.length - NAME_TAIL;
  // The parts are drawn; the whole name is what a screen reader and the button's accessible name read.
  return h(
    'strong',
    { className: 'site split' },
    h('span', { className: 'sr-only' }, name),
    h('span', { className: 'head', 'aria-hidden': 'true' }, chars.slice(0, at).join('')),
    h('span', { className: 'tail', 'aria-hidden': 'true' }, chars.slice(at).join(''))
  );
}
