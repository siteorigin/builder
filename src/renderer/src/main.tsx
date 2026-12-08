// First: while timing marks are on it installs the hook React DOM finds as it loads, to count commits (lib/perf.ts).
import { perfMark } from './lib/perf';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { App, abandonLeaves } from './App';
import { registerPacks } from '@catalogue/index';
import { api, getState, setState } from './store';
import { followAppearance } from './lib/appearance';
import { editorI18n, followEditorLocale } from './lib/i18n';
import { followMainLocale } from '@shared/i18n/follow';
import { followDictationFailures } from './lib/dictation/failures';
import { RenderFailure } from './components/RenderFailure';
import { CatalogueFailed, NoThemes } from './components/StartupFailure';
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
const painted = localeReady.then(() =>
  root.render(
    <RenderFailure onFailure={abandonLeaves}>
      {/* One tooltip delay and handoff for the whole app (#2961). */}
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </RenderFailure>
  )
);
api.app
  .catalogue()
  .then((catalogue) => {
    // Without any theme there is nothing to make or open a site with: say why, rather than fail part way in.
    if (!catalogue.packs.length) {
      void painted.then(() => root.render(<NoThemes refused={catalogue.refused} userDir={catalogue.userDir} />));
      return;
    }
    registerPacks(catalogue.packs);
    setState({ packs: { ready: true, refused: catalogue.refused, userDir: catalogue.userDir, devDirs: catalogue.devDirs } });
    // A theme installed or removed, or the development themes reloaded (My themes): the catalogue every lookup reads is replaced.
    api.on('packs:changed', (c) => {
      if (!c?.packs?.length) return;
      registerPacks(c.packs);
      setState({ packs: { ready: true, refused: c.refused, userDir: c.userDir, devDirs: c.devDirs } });
    });
    perfMark('launch.catalogueReceived');
  })
  .catch((e: Error) => {
    void painted.then(() => root.render(<CatalogueFailed message={e.message} />));
  });
