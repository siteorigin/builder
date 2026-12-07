import { createLucideIcon } from 'lucide-react';

/**
 * The Wide desktop preview width's glyph (#4730): a screen as wide as Desktop's monitor with a two-way arrow under it
 * in place of the stand, a desktop measured wider. The arrow stays clear of the screen's top corner, where the pencil
 * of a size styled alone crosses each device's outline (Toolbar.css).
 */
export const WideMonitor = createLucideIcon('wide-monitor', [
  ['rect', { width: '20', height: '13', x: '2', y: '2', rx: '2', key: 'screen' }],
  ['path', { d: 'M5 20h14', key: 'span' }],
  ['path', { d: 'm7 18-2 2 2 2', key: 'left' }],
  ['path', { d: 'm17 18 2 2-2 2', key: 'right' }]
]);
