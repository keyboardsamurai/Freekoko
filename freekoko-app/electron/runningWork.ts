import { ask, closeQuestions, type ShowWindow } from './question';

/** `studio` is one block of a run; a run has no gap between blocks worth asking about. */
export type WorkKind = 'audiobook' | 'studio' | 'generation' | 'export';
export type Interruption = 'stop' | 'restart' | 'quit';

const running = new Set<{ kind: WorkKind }>();

/** Counts `work` as running until it settles. */
export async function trackWork<T>(kind: WorkKind, work: () => Promise<T>): Promise<T> {
  const entry = { kind };
  running.add(entry);
  try {
    return await work();
  } finally {
    running.delete(entry);
  }
}

/** What the user loses with each kind; the order is that of the question. */
const LOSSES: Record<WorkKind, string> = {
  audiobook:
    'An audiobook is being converted. Finished chapters are kept; the current one has to start again.',
  studio:
    'A Studio script is being generated. Finished blocks are kept; the current one has to start again.',
  generation: 'Speech is being generated. The part made so far is saved in History.',
  export: 'A file is being exported. The export will be canceled.',
};

const QUESTIONS: Record<Interruption, { message: string; confirm: string }> = {
  stop: { message: 'Stop the speech server?', confirm: 'Stop Server' },
  restart: { message: 'Restart the speech server?', confirm: 'Restart Server' },
  quit: { message: 'Quit freekoko?', confirm: 'Quit' },
};

/**
 * The running work that `action` would end. An export has its own process, so
 * only quitting ends it.
 */
export function workEndedBy(action: Interruption): WorkKind[] {
  const kinds = new Set([...running].map(({ kind }) => kind));
  if (action !== 'quit') kinds.delete('export');
  return (Object.keys(LOSSES) as WorkKind[]).filter((kind) => kinds.has(kind));
}

let pending: { action: Interruption; answer: Promise<boolean> } | null = null;

/**
 * Call before stopping or restarting the server, or quitting: whether to go
 * ahead. Asks only when that would end running work, one question at a time:
 * asked again, it shares the answer, and while another question is open the
 * answer is no. Quitting closes the others. Aborting `signal` closes
 * the question and answers no. Rejects when there is no window to ask on.
 */
export async function confirmInterruption(
  action: Interruption,
  showWindow: ShowWindow,
  signal?: AbortSignal
): Promise<boolean> {
  const ended = workEndedBy(action);
  if (ended.length === 0) return true;
  if (pending?.action === action) return pending.answer;
  if (action === 'quit') closeQuestions();
  else if (pending) return false;
  const { message, confirm } = QUESTIONS[action];
  const answer = ask(showWindow, {
    type: 'warning' as const,
    message,
    detail: ended.map((kind) => LOSSES[kind]).join('\n\n'),
    buttons: [confirm, 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    signal,
  }).then((response) => response === 0);
  const mine = (pending = { action, answer });
  try {
    return await answer;
  } finally {
    if (pending === mine) pending = null;
  }
}
