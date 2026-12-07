/**
 * How far along a row of options an arrow key moves: 1 to the next, -1 to the one before, 0 for any other key. A row
 * lays out in its reading direction, so right to left the Right arrow goes back, as the options are drawn (#4564).
 */
export function rowStep(key: string, row: Element): 1 | -1 | 0 {
  const rtl = row.matches(':dir(rtl)');
  if (key === 'ArrowRight') return rtl ? -1 : 1;
  if (key === 'ArrowLeft') return rtl ? 1 : -1;
  return 0;
}
