import { useState } from 'react';
import { DEFAULT_SHORTCUTS } from '@shared/shortcuts';
import type { ShortcutAction } from '@shared/types';

import { ShortcutRecorder } from '../../components/ShortcutRecorder';
import { SHORTCUT_LABELS, shortcutError, shortcutNote } from '../../lib/accelerator';
import { checkAccessibility, getIntegrationsInfo, getShortcutStatus } from '../../lib/ipc';
import { Row, RowError, Section, useMainValue, type SectionProps } from './shared';

const ACTIONS = Object.keys(SHORTCUT_LABELS) as ShortcutAction[];

export function ShortcutsSection({ settings, errors, save }: SectionProps) {
  const { shortcuts } = settings;
  const [status, refreshStatus] = useMainValue(getShortcutStatus, JSON.stringify(shortcuts));
  const [info, refreshInfo] = useMainValue(getIntegrationsInfo, '');
  const [asked, setAsked] = useState(false);
  const [invalid, setInvalid] = useState<Partial<Record<ShortcutAction, string>>>({});

  async function record(action: ShortcutAction, accelerator: string) {
    const saved = await save('shortcuts', { ...shortcuts, [action]: accelerator });
    // The same shortcut again changes no setting, but may register this time.
    await refreshStatus();
    return saved;
  }

  async function allow() {
    await checkAccessibility(true);
    setAsked(true);
    await refreshInfo();
  }

  /** Reading a selection in another app takes a permission from macOS. */
  const needsPermission = info?.accessibility === false;
  const permissionHint = asked
    ? 'Turn on freekoko in System Settings > Privacy & Security > Accessibility.'
    : 'Needs permission to copy from other apps.';

  const errorOf = (action: ShortcutAction) => {
    if (invalid[action]) return invalid[action];
    if (!shortcuts[action]) return undefined;
    if (status?.[action] === 'failed') {
      return 'This shortcut is taken by macOS or another app. Choose another.';
    }
    if (action === 'speakSelection' && needsPermission) {
      return `This shortcut doesn't work yet. ${permissionHint}`;
    }
    return undefined;
  };

  const hintOf = (action: ShortcutAction) => {
    const note = shortcutNote(shortcuts[action]);
    if (action !== 'speakSelection') return note;
    const own = needsPermission ? permissionHint : 'Copies the selected text with ⌘C.';
    return note ? `${own} ${note}` : own;
  };

  const isDefault = ACTIONS.every((a) => shortcuts[a] === DEFAULT_SHORTCUTS[a]);

  return (
    <Section id="shortcuts" title="Shortcuts">
      <div className="settings-card">
        {ACTIONS.map((action) => {
          const error = errorOf(action);
          const hint = error ? undefined : (hintOf(action) ?? undefined);
          const describedBy = `shortcut-${action}-info`;
          return (
            <Row
              key={action}
              label={SHORTCUT_LABELS[action]}
              hint={hint}
              hintId={describedBy}
              error={error}
              errorId={describedBy}
            >
              {action === 'speakSelection' && needsPermission && (
                <button type="button" className="btn" onClick={allow}>
                  Allow…
                </button>
              )}
              <ShortcutRecorder
                label={SHORTCUT_LABELS[action]}
                value={shortcuts[action]}
                describedBy={error || hint ? describedBy : undefined}
                validate={(accelerator) => shortcutError(accelerator, action, shortcuts)}
                onError={(text) => setInvalid((prev) => ({ ...prev, [action]: text }))}
                onRecord={(accelerator) => record(action, accelerator)}
              />
            </Row>
          );
        })}
        {errors.shortcuts && (
          <div className="settings-row">
            <RowError text={errors.shortcuts} />
          </div>
        )}
      </div>
      <div className="settings-foot">
        <p className="settings-hint">
          Shortcuts work in every app. To change one, click it and type the new keys. Esc cancels.
        </p>
        <button
          type="button"
          className="btn"
          aria-disabled={isDefault}
          onClick={async () => {
            if (isDefault) return;
            setInvalid({});
            await save('shortcuts', { ...DEFAULT_SHORTCUTS });
            await refreshStatus();
          }}
        >
          Restore Defaults
        </button>
      </div>
    </Section>
  );
}
