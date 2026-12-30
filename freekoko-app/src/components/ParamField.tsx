import { useId } from 'react';
import type { ModelInfo, ModelParam, ParamValue } from '../lib/types';
import { useVoiceStore } from '../store/useVoiceStore';
import { SliderField } from './SpeedSlider';

interface Props {
  param: ModelParam;
  value: ParamValue;
  onChange: (value: ParamValue) => void;
  disabled?: boolean;
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function ParamField({ param, value, onChange, disabled }: Props) {
  const id = useId();
  if (param.kind === 'number') {
    const step = param.step ?? 0.01;
    const decimals = String(step).split('.')[1]?.length ?? 0;
    return (
      <SliderField
        label={param.label}
        min={param.min ?? 0}
        max={param.max ?? 1}
        step={step}
        value={Number(value)}
        resetTo={Number(param.default)}
        format={(n) => n.toFixed(decimals)}
        onChange={onChange}
        disabled={disabled}
      />
    );
  }
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {param.label}
      </label>
      <select
        id={id}
        value={value}
        // Not `disabled`, which would drop the keyboard focus when work starts.
        aria-disabled={disabled || undefined}
        onMouseDown={(e) => {
          if (disabled) e.preventDefault();
        }}
        onKeyDown={(e) => {
          if (disabled && [' ', 'Enter', 'ArrowUp', 'ArrowDown'].includes(e.key)) e.preventDefault();
        }}
        onChange={(e) => {
          if (!disabled) onChange(e.target.value);
        }}
      >
        {param.options?.map((option) => (
          <option key={option} value={option}>
            {capitalise(option)}
          </option>
        ))}
      </select>
    </div>
  );
}

interface FieldsProps {
  model: ModelInfo | undefined;
  /** The model's effective values. */
  params: Record<string, ParamValue>;
  disabled?: boolean;
  /** Without it, a change applies to the model's voices everywhere. */
  onChange?: (paramId: string, value: ParamValue) => void;
}

/** One field per parameter of the model; none for a model without any. */
export function ParamFields({ model, params, disabled, onChange }: FieldsProps) {
  const setParam = useVoiceStore((s) => s.setParam);
  if (!model?.params.length) return null;
  return (
    <div key={model.id} className="param-fields">
      {model.params.map((param) => (
        <ParamField
          key={param.id}
          param={param}
          value={params[param.id]!}
          onChange={(value) =>
            onChange ? onChange(param.id, value) : setParam(model.id, param.id, value)
          }
          disabled={disabled}
        />
      ))}
    </div>
  );
}
