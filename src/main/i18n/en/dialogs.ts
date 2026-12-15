import type { Catalog } from '@shared/i18n/types';

/**
 * The native dialogs the main process asks itself (index.ts, recovery-page.ts, controller/chosen-project.ts,
 * controller/unpacking.ts), in English.
 * A feature's own choosers say its words, and follow when that feature's copy is translated.
 */
export default {
  ok: 'OK',
  'notResponding.message': 'SiteOrigin Studio is not responding',
  'notResponding.detail': 'A change you were typing may not be saved yet. Wait for it, or leave without it.',
  'notResponding.wait': 'Wait',
  'notResponding.leave': 'Leave Anyway',
  'about.title': 'About {app}',
  'about.version': 'Version {version}',
  'about.copy': 'Copy',
  'log.failed': 'The log file could not be made.',
  'notices.failed': 'The third-party notices could not be opened.',
  'updates.title': 'Check for Updates',
  'updates.upToDate': 'SiteOrigin Studio is up to date.',
  'updates.newest': 'Version {version} is the newest version.',
  'updates.available': 'Version {version} is available.',
  'updates.downloading': 'It is downloading now. Once it is ready, you can restart SiteOrigin Studio to install it.',
  'updates.failedTitle': 'Update',
  'updates.failed': 'SiteOrigin Studio could not be updated.',
  'updates.unsupported': 'This copy of SiteOrigin Studio cannot update itself.',
  'updates.unsupportedDetail': 'Download the newest version from the SiteOrigin website to update it.',
  'updates.readyTitle': 'Update Ready',
  'updates.ready': 'Version {version} is ready to install.',
  'updates.readyDetailMac': 'Restart SiteOrigin Studio now to install it, or it installs the next time you quit.',
  'updates.readyDetail': 'Restart SiteOrigin Studio now to install it, or later from Restart to Install Update in the Help menu.',
  'updates.restartNow': 'Restart Now',
  'updates.later': 'Later',
  'theme.installTitle': 'Install a theme',
  'theme.fileType': 'SiteOrigin theme',
  'crash.message': 'The editor stopped working',
  'crash.reload': 'Reload Editor',
  'crash.close': 'Close Window',
  'crash.safeProject':
    'Your work is safe. Text you were still typing in the Inspector or a code editor is offered back when the editor reloads.',
  'crash.safe': 'Your projects are safe.',
  'crash.tryAgain': 'Reload the editor to try again. If this keeps happening, choose Help > Report a Problem.',
  'project.openTitle': 'Open a SiteOrigin Studio project',
  'project.openFolderTitle': 'Open a SiteOrigin Studio project folder',
  'project.fileType': 'SiteOrigin project or ZIP file',
  'project.findTitle': 'Find {name}',
  'project.findAnyTitle': 'Find a project folder',
  'project.findMessage': 'Choose the folder {name} is in now.',
  'project.findAnyMessage': 'Choose the folder the project is in now.',
  'project.unpackTitle': 'Choose where to save {name}',
  'project.unpackMessage': 'A new folder for {name} is made in the folder you choose. The ZIP file is not changed.',
  'project.unpackButton': 'Save here'
} as const satisfies Catalog;
