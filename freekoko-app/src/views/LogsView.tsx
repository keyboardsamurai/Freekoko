import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useAppStore } from '../store/useAppStore';
import { useLogsStore } from '../store/useLogsStore';
import { clearLogs } from '../lib/ipc';
import { formatLogLine, formatUtcTime, logFields, logMessage } from '../lib/format';
import { Checkbox } from '../components/Checkbox';
import { Icon } from '../components/Icon';
import { LogLine } from '../components/LogLine';
import { Segmented } from '../components/Segmented';
import { Toolbar } from '../components/Toolbar';
import { VirtualList, type VirtualListHandle } from '../components/VirtualList';
import type { LogEntry, LogLevel } from '../lib/types';

const LEVELS: ReadonlyArray<{ id: 'all' | LogLevel; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'debug', label: 'Debug' },
  { id: 'info', label: 'Info' },
  { id: 'warn', label: 'Warn' },
  { id: 'error', label: 'Error' },
];

const ROW_HEIGHT = 20;
const rowId = (index: number) => `log-line-${index}`;

export function LogsView() {
  const lines = useLogsStore((s) => s.lines);
  const clearLocal = useLogsStore((s) => s.clear);

  const [filter, setFilter] = useState<'all' | LogLevel>('all');
  /** Kept by identity: indexes shift with the filter and the line limit. */
  const [selected, setSelected] = useState<LogEntry | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  /** Newest line when auto-scroll went off; later ones are "new". */
  const [lastSeen, setLastSeen] = useState<LogEntry | undefined>();
  const listRef = useRef<VirtualListHandle>(null);
  const lastTopRef = useRef(0);
  /** Where we last scrolled to ourselves, until its scroll event arrives. */
  const ownTopRef = useRef<number | null>(null);
  /** The list as last rendered, to see how many lines have left its top. */
  const before = useRef<{ filter: string; list: LogEntry[] }>({ filter: 'all', list: [] });
  const droppedRef = useRef(0);
  const active = useAppStore((s) => s.currentTab === 'logs');

  const shown = useMemo(
    () => (list: LogEntry[]) =>
      filter === 'all' ? list : list.filter((l) => l.level === filter),
    [filter]
  );
  const filtered = useMemo(() => shown(lines), [lines, shown]);
  const selectedIndex = selected ? filtered.indexOf(selected) : -1;

  const pendingCount = autoScroll
    ? 0
    : shown(lines.slice(lastSeen ? lines.lastIndexOf(lastSeen) + 1 : 0)).length;

  const stopFollowing = useCallback(() => {
    if (!autoScroll) return;
    setAutoScroll(false);
    setLastSeen(lines[lines.length - 1]);
  }, [autoScroll, lines]);

  // Follow new lines. Scrolling is a no-op while the view is hidden, so this
  // also catches up when it becomes visible again.
  useLayoutEffect(() => {
    if (active && autoScroll) listRef.current?.scrollToBottom();
  }, [active, autoScroll, filtered]);

  /** Scrolls without that counting as the user's: it must not turn auto-scroll on. */
  const scrollQuietly = useCallback((scroll: () => void) => {
    const el = listRef.current?.getScrollElement();
    if (!el) return;
    const from = el.scrollTop;
    scroll();
    if (el.scrollTop !== from) ownTopRef.current = el.scrollTop;
  }, []);

  // At the line limit each new line removes the oldest one. While not
  // following, scroll up by as much, so that the rows being read stay put.
  useLayoutEffect(() => {
    const prev = before.current;
    before.current = { filter, list: filtered };
    if (autoScroll || prev.filter !== filter) droppedRef.current = 0;
    else droppedRef.current += Math.max(prev.list.indexOf(filtered[0]!), 0);
    // Kept for later while the view is hidden and can't scroll.
    if (!active || !droppedRef.current) return;
    const by = droppedRef.current * ROW_HEIGHT;
    droppedRef.current = 0;
    scrollQuietly(() => {
      listRef.current!.getScrollElement()!.scrollTop -= by;
    });
  }, [active, autoScroll, filter, filtered, scrollQuietly]);

  // Only moving up turns auto-scroll off: in a burst of lines the event for our
  // own scroll can arrive when the list has already grown past it.
  const handleScroll = useCallback(() => {
    const list = listRef.current;
    const top = list?.getScrollElement()?.scrollTop;
    if (!list || top === undefined) return;
    const movedUp = top < lastTopRef.current;
    lastTopRef.current = top;
    const own = ownTopRef.current === top;
    ownTopRef.current = null;
    if (own) return;
    if (list.isAtBottom(40)) {
      if (!movedUp) setAutoScroll(true);
    } else if (movedUp) {
      stopFollowing();
    }
  }, [stopFollowing]);

  // A selected line is being read, so the list must stop moving.
  const select = useCallback(
    (entry: LogEntry) => {
      setSelected(entry);
      stopFollowing();
    },
    [stopFollowing]
  );

  const handleListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    const list = listRef.current;
    const el = list?.getScrollElement();
    if (!step || !list || !el || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    // Without a selection in the list, start at the last visible line.
    const next =
      selectedIndex >= 0
        ? selectedIndex + step
        : Math.floor((el.scrollTop + el.clientHeight) / ROW_HEIGHT) - 1;
    const index = Math.min(Math.max(next, 0), filtered.length - 1);
    select(filtered[index]!);
    scrollQuietly(() => list.scrollToIndex(index));
  };

  const handleClear = useCallback(async () => {
    await clearLogs();
    clearLocal();
    setSelected(null);
    setAutoScroll(true);
  }, [clearLocal]);

  const copySelected = useCallback(() => {
    if (selected) navigator.clipboard.writeText(formatLogLine(selected)).catch(() => undefined);
  }, [selected]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!e.metaKey || e.shiftKey || e.altKey || e.ctrlKey) return;
      if (e.key === 'k') {
        e.preventDefault();
        void handleClear();
      } else if (e.key === 'c' && selected && !window.getSelection()?.toString()) {
        e.preventDefault();
        copySelected();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, copySelected, handleClear, selected]);

  return (
    <section className="view logs-view">
      <Toolbar title="Logs">
        <Segmented
          label="Level"
          name="log-level"
          testIdPrefix="log-filter-"
          options={LEVELS}
          value={filter}
          onChange={(id) => {
            setFilter(id);
            setSelected(null);
          }}
        />
        <Checkbox
          label="Auto-scroll"
          checked={autoScroll}
          onChange={(e) => (e.target.checked ? setAutoScroll(true) : stopFollowing())}
          data-testid="logs-autoscroll-toggle"
        />
        <button
          type="button"
          className="btn"
          onClick={() => void handleClear()}
          title="Clear (⌘K)"
          data-testid="logs-clear"
        >
          Clear
        </button>
      </Toolbar>

      <div className="view-body">
        <div className="logs-body" data-testid="logs-body">
          {lines.length === 0 ? (
            <div className="empty-state">
              <h3>No log lines yet</h3>
              <p>Lines appear when the speech server starts.</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="empty-state">
              <p>No {filter} lines.</p>
            </div>
          ) : (
            // Not role="log": that is a live region even without `aria-live`.
            <VirtualList<LogEntry>
              ref={listRef}
              items={filtered}
              itemHeight={ROW_HEIGHT}
              overscan={15}
              className="logs-virtual"
              onScroll={handleScroll}
              role="listbox"
              ariaLabel="Log lines"
              tabIndex={0}
              onKeyDown={handleListKey}
              ariaActiveDescendant={selectedIndex >= 0 ? rowId(selectedIndex) : undefined}
              renderItem={(entry, index) => (
                <LogLine
                  entry={entry}
                  id={rowId(index)}
                  selected={index === selectedIndex}
                  onSelect={select}
                />
              )}
            />
          )}

          {pendingCount > 0 && (
            <button
              type="button"
              className="logs-new-pill"
              onClick={() => setAutoScroll(true)}
              data-testid="logs-new-pill"
            >
              <Icon name="chevron-down" />
              {pendingCount} new
            </button>
          )}
        </div>

        {lines.length > 0 && (
          <section className="log-detail" aria-label="Selected line" data-testid="log-detail">
            {selected ? (
              <>
                {/* Focusable so that long lines can be scrolled by keyboard. */}
                <div className="log-detail-text" tabIndex={0}>
                  <p className="log-detail-msg">{logMessage(selected) || selected.event}</p>
                  {logFields(selected).map(([name, value]) => (
                    <div key={name}>
                      <span className="muted">{name}:</span> {value}
                    </div>
                  ))}
                  <time className="muted">{formatUtcTime(selected.ts)}</time>
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={copySelected}
                  title="Copy (⌘C)"
                  data-testid="log-copy"
                >
                  Copy
                </button>
              </>
            ) : (
              <p className="muted">Select a line to see all of it.</p>
            )}
          </section>
        )}
      </div>
    </section>
  );
}
