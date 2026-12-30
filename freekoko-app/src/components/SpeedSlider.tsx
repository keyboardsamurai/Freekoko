import { useId, useRef } from 'react';

interface SliderFieldProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  resetTo: number;
  format: (n: number) => string;
  onChange: (n: number) => void;
  disabled?: boolean;
}

/** A labelled slider whose readout turns into a reset button. */
export function SliderField({
  label,
  min,
  max,
  step,
  value,
  resetTo,
  format,
  onChange,
  disabled,
}: SliderFieldProps) {
  const id = useId();
  const sliderRef = useRef<HTMLInputElement>(null);
  const readout = format(value);
  const reset = format(resetTo);
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="speed-row">
        <input
          ref={sliderRef}
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          // Not `disabled`, which would drop the keyboard focus when work starts.
          aria-disabled={disabled || undefined}
          onChange={(e) => {
            if (!disabled) onChange(Number(e.target.value));
          }}
          aria-valuetext={readout}
        />
        {value === resetTo ? (
          <span className="speed-value">{readout}</span>
        ) : (
          <button
            type="button"
            className="speed-value"
            title={`Reset to ${reset}`}
            aria-label={`${readout}, reset to ${reset}`}
            aria-disabled={disabled || undefined}
            onClick={() => {
              if (disabled) return;
              onChange(resetTo);
              // This button is about to become plain text.
              sliderRef.current?.focus();
            }}
          >
            {readout}
          </button>
        )}
      </div>
    </div>
  );
}

interface Props {
  value: number;
  onChange: (n: number) => void;
  disabled?: boolean;
}

const MIN = 0.5;
const MAX = 2.0;
const STEP = 0.1;

function clamp(n: number): number {
  if (Number.isNaN(n)) return 1.0;
  return Math.min(MAX, Math.max(MIN, Math.round(n * 10) / 10));
}

export function SpeedSlider({ value, onChange, disabled }: Props) {
  return (
    <SliderField
      label="Speed"
      min={MIN}
      max={MAX}
      step={STEP}
      value={clamp(value)}
      resetTo={1}
      format={(n) => `${n.toFixed(1)}×`}
      onChange={(n) => onChange(clamp(n))}
      disabled={disabled}
    />
  );
}
