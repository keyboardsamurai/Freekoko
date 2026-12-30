import type { KeyboardEvent } from 'react';

/**
 * Keys of a row (`data-row`) in a list (`data-rows`) that is one Tab stop: ↑ and ↓
 * go to the next row, Delete removes this one. The view gives `tabIndex` 0 to the
 * row that had the focus last and to its controls, and -1 to all others.
 */
export function handleRowKeys(e: KeyboardEvent<HTMLElement>, onDelete: () => void) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  // There the keys edit, or open the menu.
  if ((e.target as Element).matches('input, textarea, select')) return;
  if (e.key === 'Backspace' || e.key === 'Delete') {
    e.preventDefault();
    if (!e.repeat) onDelete();
    return;
  }
  const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const rows = [
    ...(e.currentTarget.closest('[data-rows]')?.querySelectorAll<HTMLElement>('[data-row]') ?? []),
  ];
  rows[rows.indexOf(e.currentTarget) + step]?.focus();
}
