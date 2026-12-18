// Studio Help (#5809), opened over Welcome, the editor and a live session's viewer alike. Its styles keep their place in
// the cascade here, and the reader and the Markdown parser behind it load the first time someone asks for Help.
import '../panels/HelpReader.css';
import { CircleHelp } from 'lucide-react';
import { deferred, type DeferredLoad } from '../lib/deferred';
import type { HelpHere } from '../lib/help-destinations';
import { useI18n } from '../lib/i18n';
import { useState } from 'react';
import { getState, setState } from '../store';
import { DialogHandoff, Modal, Spinner } from './ui';

function LoadingHelp({ load }: { load: DeferredLoad }) {
  const { t } = useI18n('help');
  return (
    <Modal title={t('title')} icon={<CircleHelp />} closeLabel={t('close')} onClose={() => setState({ modal: null })}>
      <div className="help-body">
        {load.failed ? (
          <div className="dialog-loading" role="alert">
            <span>{t('unavailable.title')}</span>
            <button type="button" className="btn btn-sm" onClick={load.retry}>
              {t('retry')}
            </button>
          </div>
        ) : (
          <div className="dialog-loading" role="status">
            <Spinner decorative /> {t('loading')}
          </div>
        )}
      </div>
    </Modal>
  );
}

const Reader = deferred<{ start?: string; here?: HelpHere }>(
  () => import('../panels/HelpReader').then((m) => m.HelpReader),
  (_p, load) => <LoadingHelp load={load} />,
  { dialog: true }
);

/** Studio Help, returning focus to the `opener` its modal names (the Command Menu's), else to what had it. */
export function HelpReader(props: { start?: string; here?: HelpHere }) {
  const [opener] = useState(() => {
    const modal = getState().modal;
    return (modal?.kind === 'help' && modal.opener) || null;
  });
  return opener ? (
    <DialogHandoff.Provider value={opener}>
      <Reader {...props} />
    </DialogHandoff.Provider>
  ) : (
    <Reader {...props} />
  );
}
