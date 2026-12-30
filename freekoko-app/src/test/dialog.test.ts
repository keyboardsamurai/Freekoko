import { expect, it } from 'vitest';
import { stubDialog } from './dialog';

it('moves focus in and out, and lets Escape be refused', () => {
  stubDialog();
  document.body.innerHTML = '<button id="a"></button><dialog><input /></dialog>';
  const opener = document.querySelector<HTMLElement>('#a')!;
  const dialog = document.querySelector('dialog')!;
  const escape = () =>
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  opener.focus();
  dialog.showModal();
  expect(document.activeElement).toBe(dialog.querySelector('input'));
  dialog.addEventListener('cancel', (e) => e.preventDefault(), { once: true });
  escape();
  expect(dialog.open).toBe(true);
  escape();
  expect(dialog.open).toBe(false);
  expect(document.activeElement).toBe(opener);
});
