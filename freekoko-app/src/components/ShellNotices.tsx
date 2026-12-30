import { useAnnouncement } from '../hooks/useAnnouncement';
import { useKeepFocus } from '../hooks/useKeepFocus';
import { SERVER_VIEWS } from '../lib/serverStatus';
import { speakAgain } from '../lib/speak';
import { useAppStore } from '../store/useAppStore';
import { Icon } from './Icon';
import { SavedNotice } from './SavedNotice';

/** Strips that belong to no view, above whichever one is open. */
export function ShellNotices() {
  // Where a view's own strip says what is wrong with the server, that is enough.
  const speakError = useAppStore((s) =>
    s.speakErrorByServer && s.status.state !== 'running' && SERVER_VIEWS.includes(s.currentTab)
      ? null
      : s.speakError
  );
  const interrupted = useAppStore((s) => s.interrupted);
  const savedPath = useAppStore((s) => s.savedPath);
  const focus = useKeepFocus();

  const dismiss = (what: 'speakError' | 'interrupted' | 'savedPath') => () =>
    useAppStore.setState({ [what]: null });
  const stopped =
    interrupted &&
    `Stopped generating your text to speak something else.${interrupted.saved ? ' The finished part is in History.' : ''}`;
  useAnnouncement(stopped ?? '');

  return (
    <div className="shell-notices" {...focus}>
      {speakError && (
        <div className="notice notice-danger" role="alert">
          <Icon name="warning" />
          <span className="notice-text">{speakError}</span>
          <button type="button" className="btn" onClick={dismiss('speakError')}>
            Dismiss
          </button>
        </div>
      )}
      {interrupted && (
        <div className="notice">
          <span className="notice-text">{stopped}</span>
          <button
            type="button"
            className="btn"
            onClick={() => void speakAgain(interrupted.clip, interrupted.origin)}
          >
            Generate Again
          </button>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={dismiss('interrupted')}
          >
            <Icon name="close" />
          </button>
        </div>
      )}
      {savedPath && <SavedNotice path={savedPath} onDismiss={dismiss('savedPath')} />}
    </div>
  );
}
