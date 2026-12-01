/** How a Password protected website is protected at a host that checks the password itself (#2620). */
import { ExternalLink } from 'lucide-react';
import { PASSWORD_HOST_GUIDES, type PasswordHost } from '@shared/site-visibility';
import { api } from '../store';
import './PasswordHostGuides.css';

/** Each host's short steps and its own page about them. */
export function PasswordHostGuides({ hosts }: { hosts: readonly PasswordHost[] }) {
  return (
    <ul className="password-host-guides">
      {hosts.map((host) => {
        const { label, steps, url } = PASSWORD_HOST_GUIDES[host];
        return (
          <li key={host} data-testid={`password-host-${host}`}>
            <span>
              <strong>{label}.</strong> {steps}
            </span>
            <button type="button" className="link-btn password-host-link" onClick={() => void api.app.openExternal(url)}>
              {label}’s guide <ExternalLink size={12} aria-hidden />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
