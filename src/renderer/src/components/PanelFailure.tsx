import { Component, Fragment, createRef, useEffect, useState, type ErrorInfo, type ReactNode, type RefObject } from 'react';
import { CircleAlert, Copy, Check } from 'lucide-react';
import { Disclosure } from './Disclosure';
import { reportText } from './FailureScreen';
import { failureDetail } from './RenderFailure';
import './PanelFailure.css';

interface Props {
  /** The panel's name as the editor shows it ("Inspector", "Layers", "AI"), for its own way back. */
  name: string;
  /** The project opening shown: a failure is left behind with the opening it happened in, and the next one is built afresh. */
  resetKey?: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
  /** Where in the panel it failed (React's component stack), for the report. */
  where?: string;
  /** Bumped by Try again, so the panel is built afresh rather than from the state that failed. */
  attempt: number;
  /** The opening the panel is showing: a failure belongs to it. */
  key?: string;
}

/** What the panel's failure is called, here and in its report. */
export const panelStopped = (name: string) => `${name} stopped working`;

/**
 * One panel of the editor failing while it renders (#3887): the panel alone shows what happened and a way back, and
 * the rest of the editor carries on. The project lives in the store and the main process, not in the panel, so Try
 * again builds the panel afresh from them; only what the panel held for itself (a search, an open section) starts over.
 * A failure here is not the editor's: RenderFailure's count, which holds File menu commands, is left alone.
 */
export class PanelFailure extends Component<Props, State> {
  override state: State = { error: null, attempt: 0, key: this.props.resetKey };
  private heading = createRef<HTMLHeadingElement>();

  static getDerivedStateFromError(error: unknown): Partial<State> {
    if (error instanceof Error) return { error };
    let text = '';
    try {
      text = String(error);
    } catch {
      // Something that cannot be put into words: the way back still shows.
    }
    return { error: new Error(text) };
  }

  /** Another opening is shown: a failure left from the one before is dropped before the panel renders for the new one. */
  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey === state.key) return null;
    return state.error ? { key: props.resetKey, error: null, where: undefined, attempt: state.attempt + 1 } : { key: props.resetKey };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`The editor's ${this.props.name} panel failed while showing.`, error, info.componentStack);
    if (info.componentStack) this.setState({ where: info.componentStack });
  }

  /**
   * As the failure replaces the panel, while the panel is still on the page: what has focus, which it may take away,
   * with the elements around it from the nearest out, since a removed element no longer knows where it was.
   */
  override getSnapshotBeforeUpdate(_: Props, prev: State): Element[] | null {
    if (prev.error || !this.state.error) return null;
    const around: Element[] = [];
    for (let el = document.activeElement; el; el = el.parentElement) around.push(el);
    return around;
  }

  override componentDidUpdate(_: Props, __: State, focused: Element[] | null) {
    // Focus inside the panel went with it: its way back takes it. Focus anywhere else in the editor stays where it is
    // (a control another panel removed in the same commit is that panel's), and a hidden panel's way back cannot take it.
    const heading = this.heading.current;
    if (!focused?.length || focused[0].isConnected || !heading) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    const stayed = focused.find((el) => el.isConnected);
    if (stayed?.contains(heading)) heading.focus();
  }

  private retry = () => this.setState((s) => ({ error: null, where: undefined, attempt: s.attempt + 1 }));

  override render() {
    const { error, where, attempt } = this.state;
    if (!error) return <Fragment key={attempt}>{this.props.children}</Fragment>;
    const title = panelStopped(this.props.name);
    return <PanelFailureView title={title} detail={failureDetail(error, where)} heading={this.heading} retry={this.retry} />;
  }
}

function PanelFailureView({
  title,
  detail,
  heading,
  retry
}: {
  title: string;
  detail?: string;
  heading: RefObject<HTMLHeadingElement | null>;
  retry: () => void;
}) {
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (copied === 'idle') return;
    const t = setTimeout(() => setCopied('idle'), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(await reportText(title, detail, undefined));
      setCopied('copied');
    } catch {
      setCopied('failed');
    }
  };
  return (
    <section className="panel-failure" aria-label={title}>
      <div className="panel-failure-head" role="alert">
        <CircleAlert aria-hidden="true" />
        <h3 ref={heading} tabIndex={-1}>
          {title}
        </h3>
      </div>
      <p>Your work is safe, and the rest of the editor still works. Only text you were still typing here may need to be entered again.</p>
      {detail && (
        <Disclosure className="panel-failure-details" summary="Technical details">
          <pre className="panel-failure-detail">{detail}</pre>
        </Disclosure>
      )}
      <div className="panel-failure-actions">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy()}>
          {copied === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied === 'copied' ? 'Copied' : copied === 'failed' ? 'Could not copy' : 'Copy details'}
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={retry}>
          Try again
        </button>
      </div>
    </section>
  );
}
