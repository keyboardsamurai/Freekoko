import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { useAppStore } from '../store/useAppStore';
import { HISTORY_LIMIT, useHistoryStore } from '../store/useHistoryStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useStudioStore } from '../store/useStudioStore';
import { HistoryItem } from '../components/HistoryItem';
import { Icon } from '../components/Icon';
import { SavedNotice } from '../components/SavedNotice';
import { Toolbar } from '../components/Toolbar';
import { useAnnouncement } from '../hooks/useAnnouncement';
import { formatDay } from '../lib/format';
import { confirmDialog } from '../lib/ipc';
import type { HistoryItem as HistoryItemType } from '../lib/types';

const PAGE_SIZE = 50;
const WARN_FROM = 450;

const countText = (n: number) => `${n} recording${n === 1 ? '' : 's'}`;

/** The recordings with every word of `query` in their text. */
function search(items: HistoryItemType[], query: string): HistoryItemType[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter(({ text, previewText }) => {
    const lower = (text ?? previewText).toLowerCase();
    return words.every((word) => lower.includes(word));
  });
}

/** Neighbours made on the same day, under its name. */
function byDay(items: HistoryItemType[]) {
  const days: { day: string; items: HistoryItemType[] }[] = [];
  for (const item of items) {
    const day = formatDay(item.createdAt);
    if (days.at(-1)?.day === day) days.at(-1)!.items.push(item);
    else days.push({ day, items: [item] });
  }
  return days;
}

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
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const found = useMemo(() => search(items, query), [items, query]);
  const searching = query.trim() !== '';
  useAnnouncement(searching ? `${countText(found.length)} found` : '', 600);

  // Unconditional: the store may already hold a clip generated before the
  // first visit, but not the older ones on disk. A layout effect, so that the
  // empty state doesn't flash up before the skeleton.
  useLayoutEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const count = countText(items.length);

  const changeQuery = (next: string) => {
    setQuery(next);
    setVisible(PAGE_SIZE);
  };

  const handleClearAll = async () => {
    setClearFailed(false);
    const ids = new Set(items.map((i) => i.id));
    const inStudio = useStudioStore
      .getState()
      .blocks.filter((b) => b.audio && ids.has(b.audio.itemId)).length;
    const detail = [
      'The audio files are removed from your history folder.',
      searching && 'This includes the recordings your search does not show.',
      inStudio > 0 &&
        `This includes the audio of your Studio script (${inStudio} ${inStudio === 1 ? 'block' : 'blocks'}).`,
      "This can't be undone.",
    ];
    const ok = await confirmDialog({
      message: items.length === 1 ? 'Delete 1 recording?' : `Delete all ${count}?`,
      detail: detail.filter(Boolean).join(' '),
      confirmLabel: 'Delete All',
      destructive: true,
    });
    if (!ok) return;
    if (await clear()) closePlayer();
    else setClearFailed(true);
  };

  const playHere = useCallback((item: HistoryItemType) => play(item, 'history'), [play]);

  const handleDeleted = useCallback((id: string) => {
    const player = usePlayerStore.getState();
    if (id === player.item?.id) player.close();
  }, []);

  return (
    <section className="view history-view">
      <Toolbar title="History">
        {items.length > 0 && (
          <input
            type="search"
            className="history-search"
            aria-label="Search recordings"
            placeholder="Search recordings"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => changeQuery(e.target.value)}
          />
        )}
        <span className="text-meta">
          {searching ? `${found.length} of ${items.length}` : count}
        </span>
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
          Clear All
        </button>
      </Toolbar>
      {savedPath && <SavedNotice path={savedPath} onDismiss={() => setSavedPath(null)} />}
      {items.length >= WARN_FROM && (
        <div className="notice" data-testid="history-limit">
          <span className="notice-text">
            {items.length < HISTORY_LIMIT
              ? `History keeps the newest ${HISTORY_LIMIT} recordings.`
              : `History keeps the newest ${HISTORY_LIMIT} recordings and is full: each new one deletes the oldest.`}{' '}
            Save the ones you want to keep.
          </span>
        </div>
      )}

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

        {found.length > 0 ? (
          byDay(found.slice(0, visible)).map(({ day, items }) => (
            <div key={items[0]!.id}>
              <h3 className="history-day">{day}</h3>
              <ul className="history-list" role="list" aria-label={day}>
                {items.map((item) => (
                  <li key={item.id}>
                    <HistoryItem
                      item={item}
                      onPlay={playHere}
                      loaded={item.id === loadedId}
                      playBlocked={generating}
                      onDeleted={handleDeleted}
                      onSaved={setSavedPath}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ))
        ) : items.length > 0 ? (
          <div className="empty-state">
            <h3>No recordings found</h3>
            <p>No recording contains “{query.trim()}”.</p>
            <button type="button" className="btn" onClick={() => changeQuery('')}>
              Clear Search
            </button>
          </div>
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

        {found.length > visible && (
          <div className="history-load-more">
            <button
              type="button"
              className="btn"
              onClick={() => setVisible(visible + PAGE_SIZE)}
              data-testid="history-load-more"
            >
              Load More
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
