/** `value` is 0 to 1. Without a label it is decoration beside text that says the same. */
export function ProgressBar({ value, label }: { value: number; label?: string }) {
  return (
    <div
      className="progress"
      {...(label
        ? { role: 'progressbar', 'aria-label': label, 'aria-valuenow': Math.round(value * 100) }
        : { 'aria-hidden': true })}
    >
      <div style={{ transform: `scaleX(${value})` }} />
    </div>
  );
}
