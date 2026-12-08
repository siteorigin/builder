import { ChevronDown, FolderOpen, Plus, RefreshCw } from 'lucide-react';
import type { MediaHostConnection } from '@shared/media-hosts';
import { useMenu, type MenuItem } from '../../components/ui';
import { PROJECT_SOURCE, providerName } from '../../lib/media-host-rules';
import { ProviderMark } from './ProviderMark';
import './MediaHosts.css';

/**
 * The Assets heading as a source switcher (#4644): the project's own library (Project), each media host the project is
 * connected to, by its bucket's or zone's name with its provider's mark, and Add connector… to connect another.
 */
export function SourceSwitcher({
  source,
  connections,
  error,
  readOnly,
  onChoose,
  onAdd,
  onRetry
}: {
  source: string;
  /** Null while they are not known. */
  connections: readonly MediaHostConnection[] | null;
  /** Why the connections could not be listed, or null. */
  error: string | null;
  readOnly: string | null;
  onChoose: (source: string) => void;
  onAdd: () => void;
  onRetry: () => void;
}) {
  const menu = useMenu();
  const shown = connections?.find((c) => c.id === source) ?? null;
  const items = (): MenuItem[] => [
    { heading: 'Show' },
    {
      id: PROJECT_SOURCE,
      label: 'Project',
      icon: <FolderOpen />,
      checked: !shown,
      description: 'Files kept in this project',
      onSelect: () => onChoose(PROJECT_SOURCE)
    },
    ...(connections ?? []).map((c): MenuItem => ({
      id: c.id,
      label: c.label,
      icon: <ProviderMark provider={c.provider} />,
      checked: shown?.id === c.id,
      description: providerName(c),
      ariaLabel: `${c.label}, ${providerName(c)}`,
      onSelect: () => onChoose(c.id)
    })),
    ...(error
      ? [{ id: 'retry', label: 'List media hosts again', icon: <RefreshCw />, description: error, onSelect: onRetry } satisfies MenuItem]
      : []),
    { separator: true },
    {
      id: 'add',
      label: 'Add connector…',
      icon: <Plus />,
      disabled: !!readOnly,
      description: readOnly ?? 'Cloudflare R2, Bunny Storage or S3-compatible storage',
      onSelect: onAdd
    }
  ];
  return (
    <>
      <h3 className="mh-switch-head">
        <button
          type="button"
          className="mh-switch"
          aria-label={`Assets source: ${shown ? `${shown.label}, ${providerName(shown)}` : 'Project'}`}
          {...menu.triggerProps('source')}
          onClick={(e) => menu.openAt(e.currentTarget, items, 'Assets source')}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              menu.openAt(e.currentTarget, items, 'Assets source', { focusLast: e.key === 'ArrowUp' });
            }
          }}
          data-testid="asset-source"
        >
          {shown ? <ProviderMark provider={shown.provider} size={14} /> : null}
          <span className="mh-switch-label">{shown ? shown.label : 'Assets'}</span>
          <ChevronDown className="mh-switch-chevron" aria-hidden="true" />
        </button>
      </h3>
      {menu.node}
    </>
  );
}
