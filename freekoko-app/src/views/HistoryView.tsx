import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { useAppStore } from '../store/useAppStore';
import { HISTORY_LIMIT, useHistoryStore } from '../store/useHistoryStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useStudioStore } from '../store/useStudioStore';
import { HistoryItem } from '../components/HistoryItem';
import { Icon } from '../components/Icon';
import { Toolbar } from '../components/Toolbar';
import { useAnnouncement } from '../hooks/useAnnouncement';
import { formatDay } from '../lib/format';
import { confirmDialog } from '../lib/ipc';
import type { HistoryItem as HistoryItemType } from '../lib/types';

const PAGE_SIZE = 50;
const WARN_FROM = 450;
const AGE_REFRESH_MS = 10_000;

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

/** The recordings by day. The key holds when a new one arrives or when the day
 * is over: rows that are made again lose the focus and a running export. */
function byDay(items: HistoryItemType[]) {
  const days = new Map<string, HistoryItemType[]>();
  for (const item of items) {
    const key = new Date(item.createdAt).toDateString();
    const day = days.get(key);
    if (day) day.push(item);
    else days.set(key, [item]);
  }
  return [...days].map(([key, items]) => ({ key, day: formatDay(items[0]!.createdAt), items }));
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
  const [query, setQuery] = useState('');
  const found = useMemo(() => search(items, query), [items, query]);
  /** The row that had the focus last: the only one that Tab reaches. */
  const [current, setCurrent] = useState<string>();
  const shown = found.slice(0, visible);
  const currentId = shown.find((i) => i.id === current)?.id ?? shown[0]?.id;
  const viewRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const refreshRef = useRef<HTMLButtonElement>(null);
  const searching = query.trim() !== '';
  const active = useAppStore((s) => s.currentTab === 'history');
  useAnnouncement(active && searching ? `${countText(found.length)} found` : '', 600);

  // The rows say how old they are.
  const [, refreshAges] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!active) return;
    refreshAges();
    const timer = setInterval(refreshAges, AGE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active]);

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

  /** Without the row, the one that Tab reaches; in an empty list its button. */
  const focusRow = (id?: string) => {
    const view = viewRef.current;
    const row =
      (id && view?.querySelector<HTMLElement>(`[data-row][data-id="${CSS.escape(id)}"]`)) ||
      view?.querySelector<HTMLElement>('[data-row][tabindex="0"], .empty-state .btn');
    row?.focus();
  };

  const refresh = () => {
    if (!loading) void loadHistory();
  };

  const handleClearAll = async () => {
    if (items.length === 0) return;
    setClearFailed(false);
    const ids = new Set(items.map((i) => i.id));
    const inStudio = useStudioStore
      .getState()
      .blocks.filter((b) => b.audio && ids.has(b.audio.itemId)).length;
    const detail = [
      'The recordings are deleted from freekoko. Audio files you saved elsewhere stay.',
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

  /** `found` is the list as it was when Delete was pressed. */
  const handleDeleted = (id: string) => {
    const player = usePlayerStore.getState();
    if (id === player.item?.id) player.close();
    flushSync(() => undefined); // the row goes now, and the focus with it
    if (document.activeElement !== document.body) return;
    const at = found.findIndex((i) => i.id === id);
    focusRow((found[at + 1] ?? found[at - 1])?.id);
  };

  const loadMore = () => {
    flushSync(() => setVisible(visible + PAGE_SIZE));
    // The button moves down, or goes.
    focusRow(found[visible]?.id);
  };

  return (
    <section ref={viewRef} className="view history-view">
      <Toolbar title="History">
        {items.length > 0 && (
          <input
            ref={searchRef}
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
          ref={refreshRef}
          type="button"
          className="btn btn-icon"
          onClick={refresh}
          // Not `disabled`, here and below: that would drop the keyboard focus.
          aria-disabled={loading || undefined}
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
          aria-disabled={items.length === 0 || undefined}
          data-testid="history-clear-all"
        >
          Clear All
        </button>
      </Toolbar>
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

      <div className="view-body" data-rows>
        {loadError && (
          <div className="banner banner-error" role="alert" data-testid="history-error">
            <span>Couldn’t load history. {loadError}</span>
            <button
              type="button"
              className="btn"
              onClick={() => {
                // This button is about to go.
                refreshRef.current?.focus();
                refresh();
              }}
            >
              Try Again
            </button>
          </div>
        )}
        {clearFailed && (
          <p className="history-item-error" role="alert">
            Couldn’t delete the recordings. Try again.
          </p>
        )}

        {found.length > 0 ? (
          byDay(shown).map(({ key, day, items }) => (
            <div key={key}>
              <h3 className="history-day">{day}</h3>
              <ul className="history-list" role="list" aria-label={day}>
                {items.map((item) => (
                  <li key={item.id} onFocus={() => setCurrent(item.id)}>
                    <HistoryItem
                      item={item}
                      onPlay={playHere}
                      loaded={item.id === loadedId}
                      playBlocked={generating}
                      onDeleted={handleDeleted}
                      current={item.id === currentId}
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
            <button
              type="button"
              className="btn"
              onClick={() => {
                searchRef.current?.focus();
                changeQuery('');
              }}
            >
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
              onClick={loadMore}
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
