// First: while timing marks are on it installs the hook React DOM finds as it loads, to count commits (lib/perf.ts).
import { perfMark } from './lib/perf';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { App, abandonLeaves } from './App';
import { registerPacks } from '@catalogue/index';
import { api, getState, setState } from './store';
import { followCatalogue } from './lib/follow-catalogue';
import { followAppearance } from './lib/appearance';
import { editorI18n, followEditorLocale } from './lib/i18n';
import { followMainLocale } from '@shared/i18n/follow';
import { followDictationFailures } from './lib/dictation/failures';
import { RenderFailure } from './components/RenderFailure';
import { CatalogueFailed } from './components/StartupFailure';
import { WindowChrome } from './components/WindowMenuButton';
import { TooltipProvider } from './components/Tooltip';
import { markWindowChrome } from './lib/window-chrome';

// Every module the editor's script imports up front has been evaluated (src/shared/perf.ts).
perfMark('launch.scriptEvaluated');

// For the app's lifetime: the editor follows its Appearance from before anything renders.
followAppearance();
// And its language: the window's root says it and which way it reads, for both roots and every dialog (#4564). The
// locale is the main process's, which its menus and dialogs read in too (#4565): the screens are first drawn in it.
followEditorLocale();
const { ready: localeReady } = followMainLocale(
  editorI18n,
  {
    current: () => api.app.editorLocale(),
    changed: (cb) =>
      api.on('locale', (state) => {
        cb(state.locale);
        // Settings shows the language as saved, whoever saved it.
        const { settings } = getState();
        if (settings && settings.language !== state.language) setState({ settings: { ...settings, language: state.language } });
      })
  },
  ['app', 'welcome']
);
// A dictation model's download carries on wherever the author goes, so its failure is said wherever they are (#4535).
followDictationFailures();
// Every screen keeps the window's own chrome free from its first paint (#1355).
markWindowChrome();
const root = createRoot(document.getElementById('root')!);
// The application menu's button off macOS (#1355), in a root of its own after the screens': whatever the screen (a
// failure too) the menu is a click away, a dialog never makes it inert, and its place in the window is never part of
// the top bar's drag region, which the later of two overlapping regions decides.
const chrome = document.createElement('div');
chrome.className = 'window-chrome';
document.getElementById('root')!.after(chrome);
createRoot(chrome).render(<WindowChrome />);
// Welcome needs no theme, so it shows while the main process verifies the theme packs. The catalogue is registered
// before anything reads it: a project opens only once the packs are verified, and the editor waits for it (App.tsx).
// Anything else that fails while rendering (a notice, a dialog host) still leaves a way back. Drawn once the editor's
// language is ready, and before anything drawn in its place.
const app = () => (
  <RenderFailure onFailure={abandonLeaves}>
    {/* One tooltip delay and handoff for the whole app (#2961). */}
    <TooltipProvider>
      <App />
    </TooltipProvider>
  </RenderFailure>
);
const painted = localeReady.then(() => root.render(app()));
/** Whether the screen says the catalogue could not be read: a catalogue that arrives after all puts the app back. */
let failedShown = false;
// Every catalogue the main process has, the first asked for and each one after (lib/follow-catalogue.ts): registered
// before any surface reads it, an empty one too (#5060), which Welcome, App settings and New project run with.
followCatalogue(
  { current: () => api.app.catalogue(), changed: (cb) => api.on('packs:changed', cb) },
  (c) => {
    const first = !getState().packs.ready;
    registerPacks(c.packs, c.kept ?? []);
    setState({ packs: { ready: true, refused: c.refused, userDir: c.userDir, devDirs: c.devDirs } });
    if (first) perfMark('launch.catalogueReceived');
    if (failedShown) {
      failedShown = false;
      void painted.then(() => root.render(app()));
    }
  },
  (e) => {
    failedShown = true;
    void painted.then(() => root.render(<CatalogueFailed message={e instanceof Error ? e.message : String(e)} />));
  }
);
