/** The app's one Figma token store and service (#5378), kept in the app's data folder and fetching through safeFetch. */
import { app } from 'electron';
import { join } from 'node:path';
import { safeFetch } from '../safe-fetch';
import { createFigmaService } from './service';
import { createFigmaTokenStore, FIGMA_CREDENTIALS_FILE } from './tokens';

export const figmaTokens = createFigmaTokenStore(() => join(app.getPath('userData'), FIGMA_CREDENTIALS_FILE));
export const figma = createFigmaService({ store: figmaTokens, fetch: safeFetch });
