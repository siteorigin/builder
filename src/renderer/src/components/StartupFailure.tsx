import { FailureScreen } from './FailureScreen';

/** Shown instead of the editor when the list of themes could not be read at all: reloading reads it again. */
export function CatalogueFailed({ message }: { message: string }) {
  return (
    <FailureScreen
      title="The themes could not be read"
      detail={message || undefined}
      actions={
        <>
          <button className="btn" onClick={() => void window.builder.app.quit()}>
            Quit
          </button>
          <button className="btn btn-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </>
      }
    >
      <p className="failure-safe">Your projects are safe.</p>
      <p>
        SiteOrigin Builder could not read its list of themes, so it cannot show the editor. Reload to try reading the list again. If that
        does not work, quit and open SiteOrigin Builder again.
      </p>
    </FailureScreen>
  );
}
