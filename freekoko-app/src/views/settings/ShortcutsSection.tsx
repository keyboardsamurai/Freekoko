import { useState } from 'react';
import type { ShortcutAction } from '@shared/types';

import { ShortcutRecorder } from '../../components/ShortcutRecorder';
import { SHORTCUT_LABELS, shortcutError } from '../../lib/accelerator';
import { checkAccessibility, getIntegrationsInfo, getShortcutStatus } from '../../lib/ipc';
import { Row, RowError, Section, useMainValue, type SectionProps } from './shared';

const ACTIONS = Object.keys(SHORTCUT_LABELS) as ShortcutAction[];

export function ShortcutsSection({ settings, errors, save }: SectionProps) {
  const { shortcuts } = settings;
  const [status, refreshStatus] = useMainValue(getShortcutStatus, JSON.stringify(shortcuts));
  const [invalid, setInvalid] = useState<Partial<Record<ShortcutAction, string>>>({});

  async function record(action: ShortcutAction, accelerator: string) {
    const saved = await save('shortcuts', { ...shortcuts, [action]: accelerator });
    // The same shortcut again changes no setting, but may register this time.
    await refreshStatus();
    return saved;
  }

  const errorOf = (action: ShortcutAction) =>
    invalid[action] ??
    (shortcuts[action] && status?.[action] === 'failed'
      ? "Couldn't register; another app may be using it"
      : undefined);

  return (
    <Section id="shortcuts" title="Shortcuts">
      <div className="settings-card">
        {ACTIONS.map((action) => {
          const error = errorOf(action);
          const errorId = `shortcut-${action}-error`;
          return (
            <Row
              key={action}
              label={SHORTCUT_LABELS[action]}
              hint={
                action === 'speakSelection'
                  ? 'Copies the selection with ⌘C, which needs the Accessibility permission.'
                  : undefined
              }
              error={error}
              errorId={errorId}
            >
              <ShortcutRecorder
                label={SHORTCUT_LABELS[action]}
                value={shortcuts[action]}
                errorId={error && errorId}
                validate={(accelerator) => shortcutError(accelerator, action, shortcuts)}
                onError={(text) => setInvalid((prev) => ({ ...prev, [action]: text }))}
                onRecord={(accelerator) => record(action, accelerator)}
              />
            </Row>
          );
        })}
        <AccessibilityRow />
        {errors.shortcuts && (
          <div className="settings-row">
            <RowError text={errors.shortcuts} />
          </div>
        )}
      </div>
      <p className="settings-hint settings-note">
        Shortcuts work in every app. Click one and type the new keys; Esc cancels, Delete clears it.
      </p>
    </Section>
  );
}

function AccessibilityRow() {
  const [info, refresh] = useMainValue(getIntegrationsInfo, '');
  const [asked, setAsked] = useState(false);
  const allowed = info?.accessibility;

  async function ask() {
    await checkAccessibility(true);
    setAsked(true);
    await refresh();
  }

  return (
    <Row
      label="Accessibility permission"
      hint={
        asked && !allowed
          ? 'Turn on freekoko in System Settings > Privacy & Security > Accessibility.'
          : undefined
      }
    >
      {info && <span className="settings-readonly">{allowed ? 'Allowed' : 'Not allowed'}</span>}
      {info && !allowed && (
        <button type="button" className="btn" onClick={ask}>
          Allow…
        </button>
      )}
    </Row>
  );
}
