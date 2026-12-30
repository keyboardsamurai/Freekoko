import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { ServerBlock } from './ServerBlock';
import { ServerNotice } from './ServerNotice';
import { useAppStore } from '../store/useAppStore';
import type { ServerState } from '../lib/types';

const supervisor = {
  start: vi.fn(),
  stop: vi.fn(),
  restart: vi.fn(),
  startOnFreePort: vi.fn(),
};
const RAW = 'sidecar exited (code=1, signal=null)';

/** `gave up` is `crashed` for good. */
type Shown = ServerState | 'gave up';

function show(shown: Shown, errorMessage?: string) {
  const gaveUp = shown === 'gave up';
  useAppStore.setState({
    currentTab: 'generate',
    pendingSection: null,
    status: { state: gaveUp ? 'crashed' : shown, port: 5002, errorMessage, gaveUp },
  });
}

type Call = keyof typeof supervisor | 'settings' | 'logs';

async function expectCall(call: Call) {
  if (call === 'settings' || call === 'logs') {
    expect(useAppStore.getState().currentTab).toBe(call);
    expect(useAppStore.getState().pendingSection).toBe(call === 'logs' ? 'problems' : 'server');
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
  it.each<[Shown, string, string, Call | null]>([
    ['idle', 'Stopped', 'Start Server', 'start'],
    ['starting', 'Starting…', 'Stop Server', null],
    ['running', 'Running', 'Stop Server', 'stop'],
    ['stopping', 'Stopping…', 'Start Server', null],
    ['crashed', 'Restarting…', 'Stop Server', 'stop'],
    ['gave up', 'Keeps quitting', 'Restart Server', 'restart'],
    ['port_in_use', 'Port 5002 is taken', 'Use Another Port', 'startOnFreePort'],
    ['error', "Couldn't start", 'Try Again', 'start'],
  ])('%s', async (state, label, button, call) => {
    show(state, RAW);
    const { container } = render(<ServerBlock />);
    expect(container.querySelector('.server-text')).toHaveTextContent(`Speech server${label}`);
    const btn = screen.getByRole('button', { name: button });
    expect(btn).toHaveAttribute('aria-disabled', String(call === null));
    fireEvent.click(btn);
    if (call) await expectCall(call);
    else for (const fn of Object.values(supervisor)) expect(fn).not.toHaveBeenCalled();
  });

  it('leaves the port to the user when no free one is found', async () => {
    supervisor.startOnFreePort.mockResolvedValue({ error: 'no_free_port' });
    show('port_in_use');
    render(<ServerBlock />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(useAppStore.getState().currentTab).toBe('settings'));
    await expectCall('settings');
    expect(useAppStore.getState().status.state).toBe('port_in_use');
  });
});

describe('ServerNotice', () => {
  it.each<[Shown, 'alert' | null, string, [string, Call][]]>([
    ['idle', null, 'The speech server is stopped.', [['Start Server', 'start']]],
    ['starting', null, 'Starting the speech server…', []],
    ['stopping', null, 'Stopping the speech server…', []],
    [
      'crashed',
      null,
      'The speech server quit unexpectedly. Restarting it…',
      [['View Logs', 'logs']],
    ],
    [
      'gave up',
      'alert',
      'The speech server keeps quitting.',
      [['Restart Server', 'restart'], ['View Logs', 'logs']],
    ],
    [
      'port_in_use',
      'alert',
      'Another app is using port 5002, which the speech server needs.',
      [['Use Another Port', 'startOnFreePort'], ['Change Port…', 'settings'], ['Try Again', 'start']],
    ],
    [
      'error',
      'alert',
      "The speech server couldn't start. Try again, or see Logs.",
      [['Try Again', 'start'], ['View Logs', 'logs']],
    ],
  ])('%s', async (state, role, copy, actions) => {
    show(state, RAW);
    const { container, unmount } = render(<ServerNotice />);
    expect(container.querySelector('.notice')).toHaveTextContent(copy);
    expect(container.querySelector('[role]')?.getAttribute('role') ?? null).toBe(role);
    expect(container.innerHTML).not.toMatch(/port_in_use|idle|crashed|sidecar/);
    expect(screen.queryAllByRole('button').map((b) => b.textContent)).toEqual(
      actions.map(([label]) => label)
    );
    unmount();
    for (const [label, call] of actions) {
      show(state, RAW);
      const view = render(<ServerNotice />);
      fireEvent.click(screen.getByRole('button', { name: label }));
      await expectCall(call);
      view.unmount();
    }
  });

  it.each<[Shown, string]>([
    ['idle', 'Start Server'],
    ['gave up', 'Restart Server'],
    ['port_in_use', 'Use Another Port'],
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

  it.each([
    ['health_probe_timeout', 'The speech server took too long to start.'],
    ['binary_not_found', 'Part of freekoko is missing. Install freekoko again.'],
  ])('puts %s in words', (code, text) => {
    show('error', code);
    render(<ServerNotice />);
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });
});
