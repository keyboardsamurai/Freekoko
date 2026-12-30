import { useId } from 'react';

interface Props<T extends string> {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  disabled?: boolean;
  /** Radio group name; generated if missing. */
  name?: string;
  /** Test ids are this plus the option id. */
  testIdPrefix?: string;
}

/** Native radios: the browser supplies the roving focus and arrow keys. */
export function Segmented<T extends string>(props: Props<T>) {
  const { label, options, value, onChange, disabled, testIdPrefix } = props;
  const ownName = useId();
  return (
    <div
      className="segmented"
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
    >
      {options.map((o) => (
        <label key={o.id}>
          <input
            type="radio"
            className="sr-only"
            name={props.name ?? ownName}
            checked={o.id === value}
            // Not `disabled`, which would drop the keyboard focus when work starts.
            aria-disabled={disabled || undefined}
            onChange={() => {
              if (!disabled) onChange(o.id);
            }}
            data-testid={testIdPrefix && testIdPrefix + o.id}
          />
          {o.label}
        </label>
      ))}
    </div>
  );
}
