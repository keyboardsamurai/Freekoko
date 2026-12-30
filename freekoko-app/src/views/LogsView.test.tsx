// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LogsView } from './LogsView';
import { useAppStore } from '../store/useAppStore';
import { useLogsStore } from '../store/useLogsStore';
import type { LogEntry, LogLevel } from '../lib/types';

const clearLogs = vi.fn();
const reveal = vi.fn();
const writeText = vi.fn();

const line = (msg: string, level: LogLevel = 'info', extra = {}): LogEntry => ({
  ts: '2026-04-14T10:23:41.100Z',
  level,
  msg,
  ...extra,
});

beforeEach(() => {
  clearLogs.mockReset().mockResolvedValue({ ok: true });
  writeText.mockReset().mockResolvedValue(undefined);
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText);
  window.electronAPI = { logs: { clear: clearLogs, reveal } } as unknown as Window['electronAPI'];
  useAppStore.setState({
    currentTab: 'logs',
    pendingSection: null,
    status: { state: 'idle', port: 5002 },
  });
  useLogsStore.setState({ lines: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderLines(...lines: LogEntry[]) {
  useLogsStore.setState({ lines });
  render(<LogsView />);
}
const push = (entry: LogEntry) => act(() => useLogsStore.getState().append(entry));
const selectedText = () =>
  document.querySelector('[aria-selected="true"] .log-msg')?.textContent ?? null;
const key = (k: string) => fireEvent.keyDown(screen.getByRole('listbox'), { key: k });

describe('LogsView', () => {
  it('has empty states for no lines and for no matching lines', () => {
    renderLines();
    expect(screen.getByRole('heading', { name: 'No messages yet' })).toBeVisible();
    expect(screen.getByText('Messages appear when the speech server starts.')).toBeVisible();
    expect(screen.queryByTestId('log-detail')).toBeNull();
    push(line('a'));
    fireEvent.click(screen.getByRole('radio', { name: 'Errors' }));
    expect(screen.getByText('No errors.')).toBeVisible();
  });

  // happy-dom doesn't move between radios on arrow keys; browsers do that, and
  // keep one tab stop, for native radios that share a name.
  it('filters by severity with one native radio group', () => {
    renderLines(line('a'), line('b', 'warn'), line('c', 'error'), line('d', 'debug'));
    const group = screen.getByRole('radiogroup', { name: 'Show' });
    const radios = [...group.querySelectorAll<HTMLInputElement>('input')];
    expect(radios.map((r) => r.labels![0]!.textContent)).toEqual([
      'All',
      'Warnings and Errors',
      'Errors',
    ]);
    expect(radios.every((r) => r.type === 'radio' && r.name === 'log-level')).toBe(true);
    expect(radios.some((r) => r.hasAttribute('tabindex'))).toBe(false);

    const messages = () => [...document.querySelectorAll('.log-msg')].map((m) => m.textContent);
    fireEvent.click(screen.getByTestId('log-filter-problems'));
    expect(radios.filter((r) => r.checked)).toEqual([radios[1]]);
    expect(messages()).toEqual(['b', 'c']);
    fireEvent.click(screen.getByTestId('log-filter-error'));
    expect(messages()).toEqual(['c']);
  });

  it('is not a live region', () => {
    renderLines(line('a'));
    expect(document.querySelector('.logs-body [aria-live], .logs-body [role="log"]')).toBeNull();
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('selects by click and arrow keys and shows the line in full', () => {
    const long = 'x'.repeat(200);
    renderLines(line('a'), line('b', 'info', { voice: 'af_heart', text: long }), line('c'));
    fireEvent.click(screen.getByText('a'));
    expect(selectedText()).toBe('a');
    key('ArrowUp');
    expect(selectedText()).toBe('a');
    key('ArrowDown');
    expect(selectedText()).toBe('b');
    expect(screen.getByRole('listbox').getAttribute('aria-activedescendant')).toBe(
      document.querySelector('[aria-selected="true"]')!.id
    );
    const detail = screen.getByTestId('log-detail');
    // Local, like the row; UTC is for the copied text.
    expect(detail).toHaveTextContent(new Date('2026-04-14T10:23:41.100Z').toLocaleString());
    expect(detail).not.toHaveTextContent('10:23:41.100Z');
    expect([...detail.querySelectorAll('.log-detail-text div')].map((d) => d.textContent)).toEqual([
      'voice: af_heart',
      `text: ${long}`,
    ]);
    key('ArrowDown');
    key('ArrowDown');
    expect(selectedText()).toBe('c');
  });

  it('stops following on selection and counts new lines, also at the line limit', () => {
    renderLines(...Array.from({ length: 2000 }, (_, i) => line(`l${i}`)));
    fireEvent.click(screen.getByText('l3'));
    expect(screen.getByTestId('logs-autoscroll-toggle')).not.toBeChecked();
    expect(screen.queryByTestId('logs-new-pill')).toBeNull();
    push(line('n1'));
    push(line('n2', 'error'));
    expect(screen.getByTestId('logs-new-pill')).toHaveTextContent('2 new');
    expect(selectedText()).toBe('l3');
    fireEvent.click(screen.getByTestId('log-filter-error'));
    expect(screen.getByTestId('logs-new-pill')).toHaveTextContent('1 new');
    fireEvent.click(screen.getByTestId('logs-new-pill'));
    expect(screen.queryByTestId('logs-new-pill')).toBeNull();
    expect(screen.getByTestId('logs-autoscroll-toggle')).toBeChecked();
  });

  it('copies the selected line by button and by ⌘C, unless text is selected', () => {
    renderLines(line('a', 'info', { status: 200 }));
    fireEvent.keyDown(window, { key: 'c', metaKey: true });
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('a'));
    fireEvent.click(screen.getByTestId('log-copy'));
    expect(writeText).toHaveBeenLastCalledWith('2026-04-14T10:23:41.100Z INFO a status=200');
    fireEvent.keyDown(window, { key: 'c', metaKey: true });
    expect(writeText).toHaveBeenCalledTimes(2);

    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'text' } as Selection);
    fireEvent.keyDown(window, { key: 'c', metaKey: true });
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  it('copies all messages the filter shows', () => {
    renderLines(line('a'), line('b', 'warn'), line('c', 'error', { code: 4 }));
    fireEvent.click(screen.getByTestId('log-filter-problems'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy all messages' }));
    expect(writeText).toHaveBeenCalledWith(
      '2026-04-14T10:23:41.100Z WARN b\n2026-04-14T10:23:41.100Z ERROR c code=4'
    );
  });

  it('shows the log file in Finder, or says why not', async () => {
    renderLines();
    const button = screen.getByRole('button', { name: 'Show in Finder' });
    reveal.mockResolvedValue({ error: 'open_path_failed' });
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't show the log file.");
    reveal.mockResolvedValue({ ok: true });
    await act(async () => void fireEvent.click(button));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('opens on the problems when sent there', () => {
    renderLines(line('a'), line('b', 'warn'));
    act(() => useAppStore.getState().setTab('logs', 'problems'));
    expect(screen.getByTestId('log-filter-problems')).toBeChecked();
    expect(useAppStore.getState().pendingSection).toBeNull();
    // A section meant for another view is not this one's to take.
    act(() => useAppStore.getState().setTab('settings', 'about'));
    expect(useAppStore.getState().pendingSection).toBe('about');
  });

  it('does not claim after Clear that there was nothing', async () => {
    renderLines(line('a'));
    await act(async () => void fireEvent.click(screen.getByTestId('logs-clear')));
    expect(screen.getByRole('heading', { name: 'No new messages' })).toBeVisible();
    expect(screen.getByText('Older ones are in the log file.')).toBeVisible();
  });

  it('clears on ⌘K only while Logs is the active view', async () => {
    renderLines(line('a'));
    fireEvent.click(screen.getByText('a'));
    act(() => useAppStore.setState({ currentTab: 'generate' }));
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(clearLogs).not.toHaveBeenCalled();
    act(() => useAppStore.setState({ currentTab: 'logs' }));
    await act(async () => void fireEvent.keyDown(window, { key: 'k', metaKey: true }));
    expect(clearLogs).toHaveBeenCalledOnce();
    expect(useLogsStore.getState().lines).toEqual([]);
    expect(screen.queryByTestId('log-detail')).toBeNull();
  });

  it('keeps the rows in place when old lines are dropped at the limit', () => {
    renderLines(...Array.from({ length: 2000 }, (_, i) => line(`l${i}`)));
    const el = screen.getByRole('listbox');
    vi.spyOn(el, 'clientHeight', 'get').mockReturnValue(200);
    vi.spyOn(el, 'scrollHeight', 'get').mockReturnValue(40_000);
    fireEvent.click(document.querySelector('.log-line')!);
    const scrollTo = (top: number) => {
      el.scrollTop = top;
      fireEvent.scroll(el);
    };
    scrollTo(1000);
    push(line('n1'));
    expect(el.scrollTop).toBe(980);
    fireEvent.scroll(el);

    // Hidden, the list can't scroll: it catches up once shown again.
    act(() => useAppStore.setState({ currentTab: 'generate' }));
    push(line('n2'));
    push(line('n3'));
    expect(el.scrollTop).toBe(980);
    act(() => useAppStore.setState({ currentTab: 'logs' }));
    expect(el.scrollTop).toBe(940);
    expect(screen.getByTestId('logs-autoscroll-toggle')).not.toBeChecked();
  });

  it('stays off auto-scroll when an arrow key reaches the end', () => {
    renderLines(...Array.from({ length: 100 }, (_, i) => line(`l${i}`)));
    const el = screen.getByRole('listbox');
    vi.spyOn(el, 'clientHeight', 'get').mockReturnValue(200);
    vi.spyOn(el, 'scrollHeight', 'get').mockReturnValue(2000);
    const follows = screen.getByTestId('logs-autoscroll-toggle');
    el.scrollTop = 1760;
    fireEvent.scroll(el);
    key('ArrowDown'); // selects the last visible line
    expect(selectedText()).toBe('l97');
    key('ArrowDown');
    expect(el.scrollTop).toBe(1780);
    fireEvent.scroll(el);
    expect(follows).not.toBeChecked();

    // The user's own scroll to the end still turns it on.
    el.scrollTop = 1800;
    fireEvent.scroll(el);
    expect(follows).toBeChecked();
  });
});
