import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from 'electron';
import { expect, it, vi } from 'vitest';
import { buildContextMenu } from './contextMenu';

const learn = vi.fn();
const page = {
  cut: vi.fn(),
  replaceMisspelling: vi.fn(),
  session: { addWordToSpellCheckerDictionary: learn },
} as unknown as WebContents;

const menu = (params: Partial<ContextMenuParams>) =>
  buildContextMenu(
    {
      isEditable: true,
      selectionText: '',
      misspelledWord: '',
      dictionarySuggestions: [],
      editFlags: { canPaste: true, canSelectAll: true } as ContextMenuParams['editFlags'],
      ...params,
    },
    page
  );
const labels = (items: MenuItemConstructorOptions[]) => items.map((i) => i.label ?? '-');
const click = (items: MenuItemConstructorOptions[], label: string) =>
  (items.find((i) => i.label === label)!.click as () => void)();

it('offers the editing commands in a text field, as far as they apply', () => {
  const items = menu({});
  expect(labels(items)).toEqual(['Cut', 'Copy', 'Paste', '-', 'Select All']);
  expect(items.filter((i) => i.enabled).map((i) => i.label)).toEqual(['Paste', 'Select All']);
  click(items, 'Cut');
  expect(page.cut).toHaveBeenCalled();
});

it('puts spelling suggestions first', () => {
  const items = menu({ misspelledWord: 'hte', dictionarySuggestions: ['the', 'hate'] });
  expect(labels(items).slice(0, 6)).toEqual(['the', 'hate', '-', 'Learn Spelling', '-', 'Cut']);
  click(items, 'the');
  expect(page.replaceMisspelling).toHaveBeenCalledWith('the');
  click(items, 'Learn Spelling');
  expect(learn).toHaveBeenCalledWith('hte');
  expect(labels(menu({ misspelledWord: 'xqzt' }))[0]).toBe('No Guesses Found');
});

it('offers Copy for selected text elsewhere, and no menu without any', () => {
  expect(labels(menu({ isEditable: false, selectionText: 'a word' }))).toEqual(['Copy']);
  expect(menu({ isEditable: false, selectionText: ' ' })).toEqual([]);
});
