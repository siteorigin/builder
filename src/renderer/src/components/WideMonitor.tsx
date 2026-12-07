import { createLucideIcon } from 'lucide-react';

/**
 * The Wide desktop preview width's glyph (#4730): Desktop's monitor with a two-way arrow across its screen, a desktop
 * made wider. Drawn as lucide draws its own monitor variants, which carry their arrow inside the screen.
 */
export const WideMonitor = createLucideIcon('wide-monitor', [
  ['rect', { width: '20', height: '14', x: '2', y: '3', rx: '2', key: 'screen' }],
  ['path', { d: 'M12 17v4', key: 'neck' }],
  ['path', { d: 'M8 21h8', key: 'foot' }],
  ['path', { d: 'M7 10h10', key: 'span' }],
  ['path', { d: 'm9 8-2 2 2 2', key: 'left' }],
  ['path', { d: 'm15 8 2 2-2 2', key: 'right' }]
]);
