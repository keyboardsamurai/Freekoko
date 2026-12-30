import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QuitFlow } from './quit';

let answer: (ok: boolean) => void;
const confirm = vi.fn();
const onDecided = vi.fn();
const shutDown = vi.fn();
const onError = vi.fn();
/** Set once `before-quit` lets the app go. */
let gone: boolean;
let flow: QuitFlow;

/** What `app.quit()` does. */
function quit() {
  const event = { preventDefault: vi.fn() };
  flow.beforeQuit(event);
  if (event.preventDefault.mock.calls.length === 0) gone = true;
}
const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));

beforeEach(() => {
  gone = false;
  confirm.mockReset().mockImplementation(
    (signal: AbortSignal) =>
      new Promise<boolean>((resolve) => {
        answer = resolve;
        signal.addEventListener('abort', () => resolve(false));
      })
  );
  onDecided.mockReset();
  shutDown.mockReset().mockResolvedValue(undefined);
  onError.mockReset();
  flow = new QuitFlow({ confirm, onDecided, shutDown, quit, onError });
});
afterEach(() => vi.useRealTimers());

it('goes on as before after Cancel, and asks again the next time', async () => {
  quit();
  quit(); // ⌘Q again while the question is open
  expect(confirm).toHaveBeenCalledTimes(1);
  answer(false);
  await settle();
  // `onDecided` is what lets windows close for real.
  expect(onDecided).not.toHaveBeenCalled();
  expect(shutDown).not.toHaveBeenCalled();
  expect(gone).toBe(false);

  quit();
  answer(true);
  await settle();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(onDecided).toHaveBeenCalledTimes(1);
  expect(gone).toBe(true);
});

it('waits for the shutdown, and quits even if that or the question fails', async () => {
  confirm.mockRejectedValue(new Error('no dialog'));
  let fail!: (err: Error) => void;
  shutDown.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  quit();
  await settle();
  quit();
  expect(gone).toBe(false);
  expect(shutDown).toHaveBeenCalledTimes(1);
  fail(new Error('stuck'));
  await settle();
  expect(gone).toBe(true);
  expect(onError).toHaveBeenCalledTimes(2);
});

it.each([
  ['a signal', () => flow.quitNow()],
  ['a logout', () => (flow.loggingOut(), quit())],
])('%s quits without asking, even over an open question', async (_name, leave) => {
  leave();
  await settle();
  expect(confirm).not.toHaveBeenCalled();
  expect(gone).toBe(true);

  gone = false;
  flow = new QuitFlow({ confirm, onDecided, shutDown, quit, onError });
  shutDown.mockClear();
  quit();
  leave();
  await settle();
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(confirm.mock.calls[0][0].aborted).toBe(true);
  expect(shutDown).toHaveBeenCalledTimes(1);
  expect(gone).toBe(true);
});

it('asks again some time after a logout that did not happen', () => {
  vi.useFakeTimers();
  flow.loggingOut();
  vi.advanceTimersByTime(61_000);
  quit();
  expect(confirm).toHaveBeenCalledTimes(1);
});
