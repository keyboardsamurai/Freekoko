// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Profiler } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useAppStore } from '../store/useAppStore';
import { usePlayerStore } from '../store/usePlayerStore';
import { useStudioStore } from '../store/useStudioStore';
import { ShellStatus } from './ShellStatus';

beforeEach(() => {
  usePlayerStore.setState(usePlayerStore.getInitialState());
  useStudioStore.setState(useStudioStore.getInitialState());
  useAppStore.setState({ status: { state: 'running', port: 5002 }, currentTab: 'studio' });
});
afterEach(cleanup);

const status = () => screen.getByRole('status');
const studio = (state: Partial<ReturnType<typeof useStudioStore.getState>>) =>
  act(() => useStudioStore.setState(state));

it('does not render for every sentence', () => {
  const onRender = vi.fn();
  render(
    <Profiler id="status" onRender={onRender}>
      <ShellStatus />
    </Profiler>
  );
  onRender.mockClear();
  act(() => usePlayerStore.setState({ segmentIndex: 4 }));
  expect(onRender).not.toHaveBeenCalled();
});

it('says what a view asks for', () => {
  render(<ShellStatus />);
  act(() => useAppStore.setState({ announcement: 'Saved Hello.wav' }));
  expect(status()).toHaveTextContent('Saved Hello.wav');
  act(() => useAppStore.setState({ announcement: '' }));
  expect(status()).not.toHaveTextContent('Saved');
});

it('announces a Studio run at its start and end, not per block', () => {
  render(<ShellStatus />);
  studio({ running: true, progress: { done: 0, total: 3 } });
  expect(status()).toHaveTextContent('Generating 3 blocks');
  studio({ progress: { done: 1, total: 3 } });
  expect(status()).toHaveTextContent('Generating 3 blocks');
  studio({ running: false, outcome: '3 blocks generated' });
  expect(status()).toHaveTextContent('3 blocks generated');
});

it('leaves what Studio shows as an alert to Studio', () => {
  render(<ShellStatus />);
  studio({ running: false, runError: 'Broke off.', outcome: 'Broke off.' });
  expect(status()).not.toHaveTextContent('Broke off.');
  act(() => useAppStore.setState({ status: { state: 'crashed', port: 5002, gaveUp: true } }));
  expect(status()).toBeEmptyDOMElement();

  studio({ runError: null, outcome: '' });
  act(() => useAppStore.setState({ currentTab: 'history' }));
  studio({ runError: 'Broke off.', outcome: 'Broke off.' });
  expect(status()).toHaveTextContent('Broke off.');
});
