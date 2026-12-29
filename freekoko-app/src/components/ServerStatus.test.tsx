import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { ServerBlock } from './ServerBlock';
import { ServerNotice } from './ServerNotice';
import { useAppStore } from '../store/useAppStore';
import type { ServerState } from '../lib/types';

const supervisor = { start: vi.fn(), stop: vi.fn(), restart: vi.fn() };
const LONG = 'Sidecar binary not found — run `make sidecar` to build it.';

function show(state: ServerState, errorMessage?: string) {
  useAppStore.setState({
    currentTab: 'generate',
    status: { state, port: 5002, errorMessage },
  });
}

type Call = keyof typeof supervisor | 'settings' | 'logs';

async function expectCall(call: Call) {
  if (call === 'settings' || call === 'logs') {
    expect(useAppStore.getState().currentTab).toBe(call);
  } else {
    expect(supervisor[call]).toHaveBeenCalledTimes(1);
    // The returned status reaches the store.
    await waitFor(() => expect(useAppStore.getState().status.port).toBe(6000));
  }
}

beforeEach(() => {
  for (const fn of Object.values(supervisor)) {
    fn.mockReset().mockResolvedValue({ state: 'starting', port: 6000 });
  }
  window.electronAPI = { supervisor } as unknown as Window['electronAPI'];
});

afterEach(cleanup);

describe('ServerBlock', () => {
  it.each<[ServerState, string, string | null, string, Call | null]>([
    ['idle', 'Stopped', null, 'Start', 'start'],
    ['starting', 'Starting…', null, 'Stop', null],
    ['running', 'Running', ':5002', 'Stop', 'stop'],
    ['stopping', 'Stopping…', null, 'Start', null],
    ['crashed', 'Crashed', 'Quit unexpectedly', 'Restart', 'restart'],
    ['port_in_use', 'Port in use', ':5002 is taken', 'Change Port…', 'settings'],
    ['error', "Couldn't start", LONG.slice(0, 40), 'Try Again', 'start'],
  ])('%s', async (state, label, sub, button, call) => {
    show(state, LONG);
    render(<ServerBlock />);
    expect(screen.getByText(label)).toBeInTheDocument();
    if (sub) expect(screen.getByText(sub)).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: button });
    expect(btn).toHaveAttribute('aria-disabled', String(call === null));
    fireEvent.click(btn);
    if (call) await expectCall(call);
    else for (const fn of Object.values(supervisor)) expect(fn).not.toHaveBeenCalled();
  });

  it('copies the address and says so for 1.2 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const writeText = vi
        .spyOn(navigator.clipboard, 'writeText')
        .mockResolvedValue(undefined);
      show('running');
      render(<ServerBlock />);
      fireEvent.click(screen.getByText(':5002'));
      expect(writeText).toHaveBeenCalledWith('http://127.0.0.1:5002');
      expect(await screen.findByText('Copied')).toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(1200);
      await waitFor(() => expect(screen.getByText(':5002')).toBeInTheDocument());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ServerNotice', () => {
  it.each<[ServerState, 'alert' | null, string, [string, Call][]]>([
    ['idle', null, 'The speech server is stopped.', [['Start Server', 'start']]],
    ['starting', null, 'Starting the speech server…', []],
    ['stopping', null, 'Stopping the speech server…', []],
    [
      'crashed',
      'alert',
      'The speech server quit unexpectedly.',
      [['Restart', 'restart'], ['View Logs', 'logs']],
    ],
    [
      'port_in_use',
      'alert',
      'Port 5002 is being used by another app.',
      [['Change Port…', 'settings'], ['Try Again', 'start']],
    ],
    [
      'error',
      'alert',
      `The speech server couldn't start. ${LONG}`,
      [['Try Again', 'start'], ['View Logs', 'logs']],
    ],
  ])('%s', async (state, role, copy, actions) => {
    show(state, LONG);
    const { container, unmount } = render(<ServerNotice />);
    expect(container.querySelector('.notice')).toHaveTextContent(copy);
    expect(container.querySelector('[role]')?.getAttribute('role') ?? null).toBe(role);
    expect(container.innerHTML).not.toMatch(/port_in_use|idle|crashed/);
    expect(screen.queryAllByRole('button').map((b) => b.textContent)).toEqual(
      actions.map(([label]) => label)
    );
    unmount();
    for (const [label, call] of actions) {
      show(state, LONG);
      const view = render(<ServerNotice />);
      fireEvent.click(screen.getByRole('button', { name: label }));
      await expectCall(call);
      view.unmount();
    }
  });

  it.each<[ServerState, string]>([
    ['idle', 'Start Server'],
    ['crashed', 'Restart'],
    ['error', 'Try Again'],
  ])('%s: hands focus to the server block when its button goes', async (state, label) => {
    show(state);
    const { container } = render(
      <>
        <ServerNotice />
        <ServerBlock />
      </>
    );
    const pressed = [...container.querySelectorAll<HTMLElement>('.notice .btn')].find(
      (b) => b.textContent === label
    )!;
    pressed.focus();
    fireEvent.click(pressed);
    await waitFor(() => expect(pressed).not.toBeInTheDocument());
    expect(container.querySelector('.server-block > .btn')).toHaveFocus();
  });

  it('is empty while the server runs', () => {
    show('running');
    expect(render(<ServerNotice />).container).toBeEmptyDOMElement();
  });

  it('hides internal error codes', () => {
    show('error', 'health_probe_timeout');
    render(<ServerNotice />);
    expect(screen.getByRole('alert')).toHaveTextContent("It didn't respond in time.");
  });
});
