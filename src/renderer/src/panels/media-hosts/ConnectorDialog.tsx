import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CloudUpload } from 'lucide-react';
import {
  BUNNY_STORAGE_HOSTS,
  MEDIA_HOST_LABELS,
  MEDIA_HOST_SECRET_MAX,
  type MediaHostCandidate,
  type MediaHostConnection,
  type MediaHostDraft,
  type MediaHostProvider,
  type R2Jurisdiction
} from '@shared/media-hosts';
import { api } from '../../store';
import { Field, Modal, Segmented, Spinner } from '../../components/ui';
import { ProviderMark } from './ProviderMark';

const JURISDICTIONS: Record<R2Jurisdiction, string> = { default: 'Default', eu: 'European Union', fedramp: 'FedRAMP' };
/** Bunny's regions as its dashboard names them. */
const BUNNY_REGIONS: Record<string, string> = {
  DE: 'Falkenstein (DE)',
  UK: 'London (UK)',
  SE: 'Stockholm (SE)',
  NY: 'New York (NY)',
  LA: 'Los Angeles (LA)',
  SG: 'Singapore (SG)',
  SYD: 'Sydney (SYD)',
  BR: 'São Paulo (BR)',
  JH: 'Johannesburg (JH)'
};

/** The form as it starts, and as it starts again for another provider. */
const BLANK: Readonly<Record<string, string>> = { jurisdiction: 'default', storageHost: BUNNY_STORAGE_HOSTS.DE, addressing: 'path' };

/** What the dialog asks, by provider: R2 and Bunny find what a token reaches unless Advanced asks for keys. */
type Way = 'find' | 'keys';

/**
 * Add connector (#4644): connect the project to a Cloudflare R2 bucket, a Bunny Storage zone or an S3-compatible bucket.
 * R2 and Bunny find what an account token reaches, and the bucket or zone is chosen from what they found; Advanced takes
 * the keys by hand, as S3 always does. A token or key typed here goes to the main process and never comes back; the
 * token is used once and not kept.
 */
export function ConnectorDialog({
  opening,
  onClose,
  onSaved
}: {
  opening: string;
  onClose: () => void;
  onSaved: (c: MediaHostConnection) => void;
}) {
  const id = useId();
  const [provider, setProvider] = useState<MediaHostProvider>('r2');
  const [way, setWay] = useState<Way>('find');
  const keys = provider === 's3' || way === 'keys';
  const [busy, setBusy] = useState<'discover' | 'save' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [found, setFound] = useState<MediaHostCandidate[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  // The public address of the bucket or zone chosen: what the host said, until the author changes it.
  const [publicUrl, setPublicUrl] = useState('');
  const [f, setF] = useState<Record<string, string>>(BLANK);
  const field = (k: string) => f[k] ?? '';
  const put = (k: string) => (e: { target: { value: string } }) => {
    const v = e.target.value;
    setF((was) => ({ ...was, [k]: v }));
    setProblem(null);
    // What was found is what the token or key typed then reaches: changing it means finding again.
    if (!keys && found) {
      turn.current++;
      setFound(null);
      setChosen(null);
      setPublicUrl('');
    }
  };
  const close = () => {
    turn.current++;
    if (busy === 'discover') void api.project.mediaHostCancel('discover');
    onClose();
  };
  // Each call is answered only while it is still the dialog's latest: a provider changed, or the dialog closed, drops it.
  const turn = useRef(0);
  useEffect(
    () => () => {
      turn.current++;
    },
    []
  );
  const restart = () => {
    turn.current++;
    if (busy === 'discover') void api.project.mediaHostCancel('discover');
    setBusy(null);
    setProblem(null);
    setFound(null);
    setChosen(null);
    setPublicUrl('');
  };

  const discover = async () => {
    const mine = ++turn.current;
    setBusy('discover');
    setProblem(null);
    setFound(null);
    setChosen(null);
    const r = await api.project
      .mediaHostDiscover(
        provider === 'r2'
          ? { provider: 'r2', token: field('token'), accountId: field('accountId') || undefined }
          : { provider: 'bunny', apiKey: field('apiKey') },
        opening
      )
      .catch((e: Error) => ({ ok: false as const, message: e.message }));
    if (mine !== turn.current) return;
    setBusy(null);
    if (!r.ok) return setProblem(r.message);
    setFound(r.candidates);
    if (!r.candidates.length)
      return setProblem(provider === 'r2' ? 'That token reaches no R2 buckets.' : 'That API key reaches no storage zones.');
    pick(r.candidates[0]);
  };

  const pick = (c: MediaHostCandidate) => {
    setChosen(c.candidate);
    setPublicUrl(c.publicBaseUrl ?? '');
    setProblem(null);
  };

  const draft = (): MediaHostDraft | null => {
    const base = publicUrl.trim() || null;
    if (!keys) return chosen ? { kind: 'candidate', candidate: chosen, publicBaseUrl: base } : null;
    if (provider === 'r2')
      return {
        kind: 'r2',
        accountId: field('accountId'),
        jurisdiction: field('jurisdiction') as R2Jurisdiction,
        bucket: field('bucket'),
        accessKeyId: field('accessKeyId'),
        secretAccessKey: field('secretAccessKey'),
        publicBaseUrl: base
      };
    if (provider === 'bunny')
      return { kind: 'bunny', zone: field('zone'), storageHost: field('storageHost'), password: field('password'), publicBaseUrl: base };
    return {
      kind: 's3',
      endpoint: field('endpoint'),
      region: field('region'),
      bucket: field('bucket'),
      addressing: field('addressing') === 'virtual' ? 'virtual' : 'path',
      accessKeyId: field('accessKeyId'),
      secretAccessKey: field('secretAccessKey'),
      publicBaseUrl: base
    };
  };

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    if (!keys && !found?.length) return void discover();
    const d = draft();
    if (!d) return setProblem('Choose a bucket or zone to connect.');
    const mine = ++turn.current;
    setBusy('save');
    setProblem(null);
    const r = await api.project.mediaHostSave({ draft: d }, opening).catch((err: Error) => ({ ok: false as const, message: err.message }));
    if (mine !== turn.current) return;
    setBusy(null);
    if (!r.ok) return setProblem(r.message);
    onSaved(r.connection);
  };

  const secret = (k: string, label: string, hint?: ReactNode) => (
    <Field label={label} hint={hint}>
      <input
        className="input"
        type="password"
        autoComplete="off"
        spellCheck={false}
        maxLength={MEDIA_HOST_SECRET_MAX}
        value={field(k)}
        onChange={put(k)}
        readOnly={!!busy}
        data-testid={`mh-${k}`}
      />
    </Field>
  );
  const text = (k: string, label: string, opts: { hint?: ReactNode; placeholder?: string } = {}) => (
    <Field label={label} hint={opts.hint}>
      <input
        className="input"
        autoComplete="off"
        spellCheck={false}
        value={field(k)}
        placeholder={opts.placeholder}
        onChange={put(k)}
        readOnly={!!busy}
        data-testid={`mh-${k}`}
      />
    </Field>
  );
  const publicField = (
    <Field
      label="Public address (optional)"
      hint="Where visitors load the files from, such as a custom domain. Without one, files can be managed here but not used on the site."
    >
      <input
        className="input"
        autoComplete="off"
        spellCheck={false}
        value={publicUrl}
        placeholder="https://media.example.com/"
        onChange={(e) => {
          setPublicUrl(e.target.value);
          setProblem(null);
        }}
        readOnly={!!busy}
        data-testid="mh-publicUrl"
      />
    </Field>
  );

  const findStep =
    provider === 'r2' ? (
      <>
        {secret('token', 'Cloudflare API token', 'A token that may read and write R2. It’s used once to find your buckets, and not kept.')}
        {text('accountId', 'Account ID (optional)', { hint: 'Only when the token reaches several accounts.' })}
      </>
    ) : (
      secret('apiKey', 'Bunny account API key', 'From Account settings in Bunny. It’s used once to find your storage zones, and not kept.')
    );

  const keysStep =
    provider === 'r2' ? (
      <>
        {text('accountId', 'Account ID')}
        <Field label="Jurisdiction">
          <select className="select" value={field('jurisdiction')} onChange={put('jurisdiction')} disabled={!!busy}>
            {Object.entries(JURISDICTIONS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        {text('bucket', 'Bucket')}
        {text('accessKeyId', 'Access key ID')}
        {secret('secretAccessKey', 'Secret access key')}
      </>
    ) : provider === 'bunny' ? (
      <>
        {text('zone', 'Storage zone')}
        <Field label="Main storage region">
          <select className="select" value={field('storageHost')} onChange={put('storageHost')} disabled={!!busy}>
            {Object.entries(BUNNY_STORAGE_HOSTS).map(([code, host]) => (
              <option key={code} value={host}>
                {BUNNY_REGIONS[code] ?? code}
              </option>
            ))}
          </select>
        </Field>
        {secret('password', 'Storage zone password', 'From the zone’s FTP & API Access page.')}
      </>
    ) : (
      <>
        {text('endpoint', 'Endpoint', { placeholder: 'https://s3.us-east-1.amazonaws.com' })}
        {text('region', 'Region', { placeholder: 'us-east-1' })}
        {text('bucket', 'Bucket')}
        <Field label="Addressing">
          <select className="select" value={field('addressing')} onChange={put('addressing')} disabled={!!busy}>
            <option value="path">Path (endpoint/bucket/file)</option>
            <option value="virtual">Virtual host (bucket.endpoint/file)</option>
          </select>
        </Field>
        {text('accessKeyId', 'Access key ID')}
        {secret('secretAccessKey', 'Secret access key')}
      </>
    );

  const candidateLabel = (c: MediaHostCandidate) =>
    [
      c.label,
      c.accountName && `in ${c.accountName}`,
      c.jurisdiction && c.jurisdiction !== 'default' && `(${JURISDICTIONS[c.jurisdiction]})`
    ]
      .filter(Boolean)
      .join(' ');

  return (
    <Modal
      title="Add connector"
      icon={<CloudUpload />}
      onClose={close}
      busy={busy === 'save'}
      footer={
        <>
          <button type="button" className="btn" onClick={close} disabled={busy === 'save'}>
            Cancel
          </button>
          <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={!!busy} data-testid="mh-submit">
            {busy ? <Spinner decorative /> : null}
            {busy === 'discover'
              ? 'Looking…'
              : busy === 'save'
                ? 'Connecting…'
                : !keys && !found?.length
                  ? provider === 'r2'
                    ? 'Find buckets'
                    : 'Find zones'
                  : 'Connect'}
          </button>
        </>
      }
    >
      <form id={`${id}-form`} className="mh-connect" onSubmit={(e) => void save(e)} data-testid="mh-connector">
        <p>Keep large videos, recordings and files on your own storage, and use them on the site by their public address.</p>
        <Segmented
          cards
          label="Storage"
          value={provider}
          onChange={(p) => {
            if (p === provider) return;
            restart();
            // Keys typed for one provider are never sent to another.
            setF(BLANK);
            setProvider(p);
            setWay('find');
          }}
          options={(['r2', 'bunny', 's3'] as const).map((p) => ({
            value: p,
            label: MEDIA_HOST_LABELS[p],
            icon: <ProviderMark provider={p} />,
            disabled: busy === 'save'
          }))}
        />
        {keys ? keysStep : findStep}
        {!keys && found && found.length > 0 && (
          <fieldset className="mh-found">
            <legend>{provider === 'r2' ? 'Bucket' : 'Storage zone'}</legend>
            {found.map((c) => (
              <label key={c.candidate} className="mh-found-row">
                <input type="radio" name={`${id}-found`} checked={chosen === c.candidate} onChange={() => pick(c)} disabled={!!busy} />
                <span>{candidateLabel(c)}</span>
              </label>
            ))}
          </fieldset>
        )}
        {(keys || (found && found.length > 0)) && publicField}
        {problem && (
          <p className="field-error" role="alert" data-testid="mh-problem">
            {problem}
          </p>
        )}
        {provider !== 's3' && (
          <p className="mh-way">
            <button
              type="button"
              className="link-btn"
              aria-pressed={way === 'keys'}
              data-testid="mh-advanced"
              disabled={busy === 'save'}
              onClick={() => {
                restart();
                setWay(way === 'keys' ? 'find' : 'keys');
              }}
            >
              {way === 'keys'
                ? provider === 'r2'
                  ? 'Find buckets with an API token instead'
                  : 'Find zones with an account API key instead'
                : 'Advanced: enter keys by hand'}
            </button>
          </p>
        )}
      </form>
    </Modal>
  );
}
