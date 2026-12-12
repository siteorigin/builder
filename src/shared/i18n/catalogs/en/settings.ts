import type { Catalog } from '../../types';

/** App settings: the dialog itself, and its General section's first group (panels/SettingsModal.tsx). */
export default {
  title: 'App settings',
  sections: 'App settings sections',
  'tabs.general': 'General',
  'tabs.themes': 'Themes',
  'tabs.ai': 'AI assistant',
  'tabs.hosting': 'Hosting',
  'foot.note': 'Most changes apply as you make them. Use Save or Connect where shown.',
  'foot.close': 'Close',
  'foot.closeWaits': 'Available once the key check finishes.',
  'general.appearance': 'Appearance',
  'general.appearanceHint': 'How SiteOrigin Builder looks. Your website’s colors are set in Site styles.',
  'general.appearanceSystem': 'System',
  'general.appearanceLight': 'Light',
  'general.appearanceDark': 'Dark',
  'general.language': 'Language',
  'general.languageHint':
    'The language SiteOrigin Builder’s menus and screens are shown in. Your website’s languages are set in Site settings.',
  'general.languageSystem': 'System default',
  'general.languageFailed': 'The language couldn’t be saved, so SiteOrigin Builder stays in the one it was. Try again.',
  'general.developerMode': 'Developer mode',
  'general.developerModeHint':
    'Shows code components and source views, for people comfortable editing Svelte. Code is checked before it’s saved.',
  'general.codeEditor': 'Code editor',
  'general.codeEditorHintApp': 'The code workspace opens files and the project’s folder in {app}.',
  'general.codeEditorHintSystem':
    'The code workspace opens each file in the app your computer uses for it. Choose an editor, such as Visual Studio Code or Cursor, to open files and the project’s folder there.',
  'general.codeEditorSystem': 'System default',
  'general.codeEditorChange': 'Change…',
  'general.codeEditorChoose': 'Choose…',
  'general.codeEditorUseSystem': 'Use system default',
  'general.codeEditorFailed': 'Your code editor could not be chosen. Try again.',
  'general.gitSnapshots': 'Git snapshots',
  'general.gitSnapshotsHint':
    'Saved versions also keep a snapshot of the whole site in a Git repository inside the project, using the Git built into SiteOrigin Builder. Restoring one brings back its pages, settings and media.',
  'general.gitChecking': 'Checking Git…',
  'general.gitCheckFailed': 'SiteOrigin Builder couldn’t check its built-in Git.',
  'general.gitBundledReady': 'Built-in Git {version} is ready.',
  'general.gitBundledFailed': 'The built-in Git couldn’t start, so versions can’t be saved until it can: {reason}',
  'general.gitSystemPresent': 'Git {version} is also installed on this computer.',
  'general.gitSystemUnusable': 'A Git found on this computer couldn’t be used.',
  'general.gitSystemNone': 'No other Git is needed.',
  'general.history':
    'Each project keeps its last 100 changes, so Undo works even after you reopen it. This history stays on your computer and is never exported.',
  'general.credentials': 'Saved keys and passwords',
  'general.shortcuts': 'Keyboard shortcuts'
} as const satisfies Catalog;
