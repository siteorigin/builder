import type { ReactNode } from 'react';
import { Monitor, Smartphone, Tablet } from 'lucide-react';
import type { ViewportPreset } from '@shared/styles';
import { WideMonitor } from './WideMonitor';

/** Each preview width preset's glyph: Wide desktop is Desktop's monitor made wider (#4730). */
export const PRESET_GLYPHS: Readonly<Record<ViewportPreset, ReactNode>> = {
  wide: <WideMonitor />,
  desktop: <Monitor />,
  tablet: <Tablet />,
  phone: <Smartphone />
};
