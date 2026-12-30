interface Props {
  value: number;
  label?: string;
  /** Shows that work goes on while `value` stands still. */
  busy?: boolean;
}

/** `value` is 0 to 1. Without a label it is decoration beside text that says the same. */
export function ProgressBar({ value, label, busy }: Props) {
  return (
    <div
      className="progress"
      data-busy={busy || undefined}
      {...(label
        ? { role: 'progressbar', 'aria-label': label, 'aria-valuenow': Math.round(value * 100) }
        : { 'aria-hidden': true })}
    >
      <div style={{ transform: `scaleX(${value})` }} />
    </div>
  );
}
