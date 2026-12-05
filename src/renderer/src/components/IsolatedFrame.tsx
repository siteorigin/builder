/**
 * A component shown on its own in a live frame (@shared/component-preview), drawn at the editor's width and scaled:
 * Component Studio's board draws one per option (#3465), and the Components tab one for a theme component (#3470).
 * Its preview is prepared on the preview server running now, prepared again (once a quick run of edits pauses)
 * whenever the request or the project changes, each in a new frame of its own; every preview but the one shown is let
 * go of, and that one too as the frame goes. The files live in the editor's dev cache only, never in the site.
 *
 * The frames are measuring frames (MEASURING_SESSION_PREFIX): they never speak for the canvas, so none of them is
 * taken for the page the preview's server waits on.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { ComponentPreviewSpec } from '@shared/component-preview';
import type { PaletteScheme } from '@shared/color-scheme';
import { api } from '../store';
import { acceptMessage, newSessionId, postToFrame, viewAfter, type FrameView } from '../lib/bridge';
import { MEASURING_SESSION_PREFIX } from '../lib/measuring-frame';
import { STUDIO_SETTLE_MS, StudioLoads } from '../lib/studio';
import { Spinner } from './ui';

/** How long a frame's preview gets to be prepared before it says it could not be. */
const PREPARE_MS = 15_000;

export function IsolatedFrame({ spec, title, what, url, revision, viewport, scale, height, scheme, prefix, onClick, forms = false, interactive = false }: {
  spec: ComponentPreviewSpec;
  /** The frame's title, for what it shows. */
  title: string;
  /** What it shows, as its problems say it: "This option". */
  what: string;
  url: string | null;
  revision: number | undefined;
  viewport: number;
  scale: number;
  height: number;
  scheme?: PaletteScheme;
  /** The class names' prefix: `{prefix}-frame` round the frame, `{prefix}-state` for what it says while it has nothing to show. */
  prefix: string;
  onClick?: () => void;
  /** Whether the preview may submit its forms. */
  forms?: boolean;
  /** Whether the author scrolls and tries the frame itself (a theme component's preview), rather than choosing it whole (the board's). */
  interactive?: boolean;
}) {
  const loads = useMemo(() => new StudioLoads((key) => void api.project.releaseComponentPreview(key).catch(() => undefined)), []);
  useEffect(() => () => loads.end(), [loads]);
  const [shown, setShown] = useState<{ src: string; session: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const specKey = JSON.stringify(spec);
  const from = url ? JSON.stringify([specKey, revision, url]) : null;
  const first = useRef(true);
  useEffect(() => {
    if (!from || !url) {
      // No preview server to prepare on: what was shown goes with it, and the next server's first preview is prepared at once.
      loads.end();
      setShown(null);
      setProblem(null);
      setReady(false);
      first.current = true;
      return;
    }
    const asked = JSON.parse(specKey) as ComponentPreviewSpec;
    const request = loads.begin();
    // The first preview is prepared at once; one after an edit, once a quick run of them pauses.
    const wait = first.current ? 0 : STUDIO_SETTLE_MS;
    first.current = false;
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const start = setTimeout(() => {
      timeout = setTimeout(() => {
        if (settled || !loads.latest(request)) return;
        settled = true;
        setProblem(`${what} took too long to prepare.`);
      }, PREPARE_MS);
      void api.project
        .prepareComponentPreview(asked)
        .then((r) => {
          clearTimeout(timeout);
          if (r?.ok === true) {
            // Prepared after a later request, after the frame gave up on it, or after the frame went: let go of at once.
            if (settled) return void api.project.releaseComponentPreview(r.key).catch(() => undefined);
            settled = true;
            if (!loads.prepared(request, r.key)) return;
            setProblem(null);
            setReady(false);
            setShown({ src: url + r.path, session: MEASURING_SESSION_PREFIX + newSessionId() });
            return;
          }
          if (settled || !loads.latest(request)) return;
          settled = true;
          setProblem(r && r.ok === false ? r.message : `${what} could not be prepared.`);
        })
        .catch((e: unknown) => {
          clearTimeout(timeout);
          if (settled || !loads.latest(request)) return;
          settled = true;
          setProblem(`${what} could not be prepared: ${e instanceof Error ? e.message : String(e)}`);
        });
    }, wait);
    return () => {
      clearTimeout(start);
      clearTimeout(timeout);
      // A request still waiting to start is never made; one on its way is out of date and let go of as it arrives.
      loads.supersede();
    };
  }, [from]); // eslint-disable-line react-hooks/exhaustive-deps

  const el = useRef<HTMLIFrameElement>(null);
  const origin = url ? new URL(url).origin : null;
  const session = shown?.session ?? null;
  useEffect(() => {
    if (!session) return;
    let view: FrameView | null = null;
    // A preview whose page never says it is ready (its script failed before the bridge started) says so, never spins on.
    const deadline = setTimeout(() => setProblem((was) => was ?? `${what} did not load.`), PREPARE_MS);
    const onMsg = (e: MessageEvent) => {
      const m = acceptMessage(e, el.current, origin, session, view);
      if (!m) return;
      view = viewAfter(m, view);
      if (m.type !== 'ready') return;
      // Shown as visitors see it, with nothing of the editor's on it.
      postToFrame(el.current, origin, session, 'mode', { mode: 'preview' }, view);
      const p = m.payload as { preview?: { mounted?: unknown; error?: unknown } };
      if (p.preview && p.preview.mounted === false) setProblem(typeof p.preview.error === 'string' ? `${what} could not be shown: ${p.preview.error}` : `${what} could not be shown.`);
      clearTimeout(deadline);
      setReady(true);
    };
    window.addEventListener('message', onMsg);
    const off = api.on('preview:load-failed', (f) => f && f.frame === session && setProblem(`${what} did not load.`));
    return () => {
      clearTimeout(deadline);
      window.removeEventListener('message', onMsg);
      off();
    };
  }, [session, origin]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`${prefix}-frame`} style={{ height: height * scale }} onClick={onClick}>
      {shown && (
        <iframe
          aria-hidden={interactive ? undefined : 'true'}
          key={shown.session}
          ref={el}
          name={shown.session}
          title={title}
          src={shown.src}
          tabIndex={interactive ? undefined : -1}
          sandbox={forms ? 'allow-scripts allow-same-origin allow-forms' : 'allow-scripts allow-same-origin'}
          style={{ width: viewport, height, transform: `scale(${scale})`, colorScheme: scheme }}
        />
      )}
      {problem ? (
        <p className={`${prefix}-state`} role="alert">
          <TriangleAlert aria-hidden="true" /> {problem}
        </p>
      ) : (
        (!shown || !ready) && (
          <p className={`${prefix}-state`}>
            <Spinner decorative /> Preparing…
          </p>
        )
      )}
    </div>
  );
}
