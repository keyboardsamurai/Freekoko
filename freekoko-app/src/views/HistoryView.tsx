import { useCallback, useLayoutEffect, useState } from 'react';
import { useAppStore } from '../store/useAppStore';
import { useHistoryStore } from '../store/useHistoryStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { HistoryItem } from '../components/HistoryItem';
import { Icon } from '../components/Icon';
import { Toolbar } from '../components/Toolbar';
import { confirmDialog } from '../lib/ipc';

const PAGE_SIZE = 50;

export function HistoryView() {
  const items = useHistoryStore((s) => s.items);
  const loading = useHistoryStore((s) => s.isLoading);
  const loadError = useHistoryStore((s) => s.error);
  const loadHistory = useHistoryStore((s) => s.loadHistory);
  const clear = useHistoryStore((s) => s.clear);
  const loadedId = usePlayerStore((s) => s.item?.id);
  const generating = usePlayerStore((s) => s.generating);
  const play = usePlayerStore((s) => s.play);
  const closePlayer = usePlayerStore((s) => s.close);
  const setTab = useAppStore((s) => s.setTab);
  /** The store has every recording, so the counts are true; rows are paged. */
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [clearFailed, setClearFailed] = useState(false);

  // Unconditional: the store may already hold a clip generated before the
  // first visit, but not the older ones on disk. A layout effect, so that the
  // empty state doesn't flash up before the skeleton.
  useLayoutEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const count = `${items.length} recording${items.length === 1 ? '' : 's'}`;

  const handleClearAll = async () => {
    setClearFailed(false);
    const ok = await confirmDialog({
      message: items.length === 1 ? 'Delete 1 recording?' : `Delete all ${count}?`,
      detail: "The audio files are removed from your history folder. This can't be undone.",
      confirmLabel: 'Delete All',
      destructive: true,
    });
    if (!ok) return;
    if (await clear()) closePlayer();
    else setClearFailed(true);
  };

  const handleDeleted = useCallback((id: string) => {
    const player = usePlayerStore.getState();
    if (id === player.item?.id) player.close();
  }, []);

  return (
    <section className="view history-view">
      <Toolbar title="History">
        <span className="text-meta">{count}</span>
        <button
          type="button"
          className="btn btn-icon"
          onClick={() => void loadHistory()}
          disabled={loading}
          aria-label="Refresh"
          title="Refresh"
          data-testid="history-refresh"
        >
          <Icon name="refresh" />
        </button>
        <button
          type="button"
          className="btn btn-danger"
          onClick={() => void handleClearAll()}
          disabled={items.length === 0}
          data-testid="history-clear-all"
        >
          Clear All…
        </button>
      </Toolbar>

      <div className="view-body">
        {loadError && (
          <div className="banner banner-error" role="alert" data-testid="history-error">
            <span>Couldn’t load history. {loadError}</span>
            <button type="button" className="btn" onClick={() => void loadHistory()}>
              Try Again
            </button>
          </div>
        )}
        {clearFailed && (
          <p className="history-item-error" role="alert">
            Couldn’t delete the recordings.
          </p>
        )}

        {items.length > 0 ? (
          <ul className="history-list" role="list">
            {items.slice(0, visible).map((item) => (
              <li key={item.id}>
                <HistoryItem
                  item={item}
                  onPlay={play}
                  loaded={item.id === loadedId}
                  playBlocked={generating}
                  onDeleted={handleDeleted}
                />
              </li>
            ))}
          </ul>
        ) : loading ? (
          <div
            className="history-list"
            role="status"
            aria-label="Loading history"
            data-testid="history-loading"
          >
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="history-item history-item-skeleton">
                <span className="skeleton" />
                <span className="skeleton" />
                <span className="skeleton" />
              </div>
            ))}
          </div>
        ) : (
          !loadError && (
            <div className="empty-state" data-testid="history-empty">
              <h3>No recordings yet</h3>
              <p>Audio you generate appears here.</p>
              <button type="button" className="btn" onClick={() => setTab('generate')}>
                Go to Generate
              </button>
            </div>
          )
        )}

        {items.length > visible && (
          <div className="history-load-more">
            <button
              type="button"
              className="btn"
              onClick={() => setVisible(visible + PAGE_SIZE)}
              data-testid="history-load-more"
            >
              Load more
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
