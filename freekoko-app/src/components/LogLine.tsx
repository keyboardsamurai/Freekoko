import { formatLogTime, logFields, logMessage, truncate } from '../lib/format';
import type { LogEntry } from '../lib/types';

export interface LogLineProps {
  entry: LogEntry;
  id?: string;
  selected?: boolean;
  onSelect?: (entry: LogEntry) => void;
}

export function LogLine({ entry, id, selected = false, onSelect }: LogLineProps) {
  const fields = logFields(entry)
    .map(([name, value]) => `${name}=${truncate(value, 48)}`)
    .join(' ');

  return (
    <div
      id={id}
      className={`log-line log-${entry.level}`}
      data-level={entry.level}
      role="option"
      aria-selected={selected}
      onClick={() => onSelect?.(entry)}
    >
      <span className="log-ts">{formatLogTime(entry.ts)}</span>
      <span className={`log-level log-level-${entry.level}`}>{entry.level.toUpperCase()}</span>
      <span className="log-event">{entry.event ?? ''}</span>
      <span className="log-msg">{logMessage(entry)}</span>
      {fields && <span className="log-fields">{fields}</span>}
    </div>
  );
}
