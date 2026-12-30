import log, { type Hook } from 'electron-log';

const word = (v: unknown): string | undefined =>
  typeof v === 'string' && /^\w{1,60}$/.test(v) ? v : undefined;

/**
 * What a log may say about an error: its code, or its class and where it was
 * thrown. Never its message: that can hold a path named after a text, a text
 * the server quotes, or a value from a `freekoko://` link.
 */
export function describeError(err: Error): string {
  const { code, syscall, cause } = err as { code?: unknown; syscall?: unknown; cause?: unknown };
  const known = word(code) ?? word((cause as { code?: unknown } | undefined)?.code);
  if (known) return [word(syscall), known].filter(Boolean).join(' ');
  // The stack repeats the message before its first frame.
  const stack = err.stack ?? '';
  const frames = stack.slice(stack.indexOf(err.message) + err.message.length);
  return `${err.name}${/\n\s+(at .*)/.exec(frames)?.[1].replace(/^/, ' ') ?? ''}`;
}

const withoutMessages: Hook = (message) => ({
  ...message,
  data: message.data.map((arg: unknown) => (arg instanceof Error ? describeError(arg) : arg)),
});

// For every log call and every destination: file, console and the Logs view.
// Import the log from here, and never put a path or a text into the line itself.
log.hooks = [withoutMessages];

export default log;
