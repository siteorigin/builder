import type { AppSettings } from '@shared/api';

/**
 * Whether AI features are on (#3385), the app-wide switch at the top of App settings › AI assistant. Off, every AI
 * control goes (the AI column and its rail button, Edit with AI, Write and Fix with AI, the AI commands, the shortcut)
 * and the main process sends nothing to any provider. Settings not loaded yet count as on, as the default is.
 */
export const aiFeaturesOn = (s: { settings?: Pick<AppSettings, 'ai'> | null }): boolean => s.settings?.ai?.enabled !== false;
