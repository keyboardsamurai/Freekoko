import { useState } from 'react';
import { useAnnouncement } from '../hooks/useAnnouncement';
import { friendlyError } from '../lib/errors';
import { isIpcError, revealFile } from '../lib/ipc';
import { Icon } from './Icon';

/** Says that a file was saved, until it is dismissed. Unmount it when the next
 * save begins, so that saving under the same name is announced again. */
export function SavedNotice({ path, onDismiss }: { path: string; onDismiss: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const text = `Saved ${path.split('/').pop()}`;
  useAnnouncement(text);

  const reveal = async () => {
    const res = await revealFile(path);
    setError(isIpcError(res) ? friendlyError(res.error) : null);
  };

  return (
    <div className="notice notice-plain" data-testid="saved-notice">
      <span className="notice-text" title={path}>
        {text}
        {error && (
          <span className="notice-error" role="alert">
            {error}
          </span>
        )}
      </span>
      <button type="button" className="btn" onClick={() => void reveal()}>
        Show in Finder
      </button>
      <button
        type="button"
        className="btn btn-icon"
        aria-label="Dismiss"
        title="Dismiss"
        onClick={onDismiss}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
