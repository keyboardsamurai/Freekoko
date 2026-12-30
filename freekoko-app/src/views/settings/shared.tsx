import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { AppSettings, IpcError } from '@shared/types';
import { isIpcError } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';

export type SettingKey = keyof AppSettings;

/** What `SettingsView` hands to every section component. */
export interface SectionProps {
  settings: AppSettings;
  /** The last failed save of each setting, as a sentence. */
  errors: Partial<Record<SettingKey, string>>;
  /** Saves one setting. On failure resolves to false and fills `errors[key]`;
   * `settings` keeps the stored value, so controls showing it revert. */
  save: <K extends SettingKey>(key: K, value: AppSettings[K]) => Promise<boolean>;
}

interface SectionShellProps {
  /** Deep links (`on:navigate` with a `section`) use this id. */
  id: string;
  title: string;
  children: ReactNode;
}

export function Section({ id, title, children }: SectionShellProps) {
  return (
    <section className="settings-section" aria-labelledby={`sec-${id}`}>
      <h3 id={`sec-${id}`} tabIndex={-1} className="settings-heading">
        {title}
      </h3>
      {children}
    </section>
  );
}

interface RowProps {
  label: string;
  /** Id of the control; a row without one shows a value. */
  htmlFor?: string;
  hint?: string;
  hintId?: string;
  error?: string;
  /** Defaults to `<htmlFor>-error`. */
  errorId?: string;
  /** Goes under the row at its full width. */
  below?: ReactNode;
  children: ReactNode;
}

export function Row({
  label,
  htmlFor,
  hint,
  hintId,
  error,
  errorId = htmlFor && `${htmlFor}-error`,
  below,
  children,
}: RowProps) {
  const Label = htmlFor ? 'label' : 'span';
  return (
    <div className="settings-row">
      <Label className="settings-label" htmlFor={htmlFor}>
        {label}
      </Label>
      <div className="settings-control">{children}</div>
      {hint && (
        <p id={hintId} className="settings-hint">
          {hint}
        </p>
      )}
      {below}
      <RowError id={errorId} text={error} />
    </div>
  );
}

export function RowError({ id, text }: { id?: string; text?: string }) {
  if (!text) return null;
  return (
    <p id={id} className="settings-error" role="alert">
      {text}
    </p>
  );
}

/**
 * Something the main process knows, read again when `key` changes, when the
 * window gets the focus (the user may come from System Settings) and when the
 * view is shown again, since it stays mounted. Null until the first answer;
 * a failed read keeps the last one. `load` must be a stable function.
 */
export function useMainValue<T>(
  load: () => Promise<T | IpcError>,
  key: string
): [value: T | null, refresh: () => Promise<void>] {
  const tab = useAppStore((s) => s.currentTab);
  const [value, setValue] = useState<T | null>(null);

  const refresh = useCallback(async () => {
    const next = await load();
    if (!isIpcError(next)) setValue(next);
  }, [load]);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh, key, tab]);

  return [value, refresh];
}
