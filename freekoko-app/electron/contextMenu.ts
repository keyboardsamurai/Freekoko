import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from 'electron';

type Params = Pick<
  ContextMenuParams,
  'isEditable' | 'selectionText' | 'misspelledWord' | 'dictionarySuggestions' | 'editFlags'
>;

/** The right-click menu for text; empty where there is nothing to do with it. */
export function buildContextMenu(
  { isEditable, selectionText, misspelledWord, dictionarySuggestions, editFlags }: Params,
  page: WebContents
): MenuItemConstructorOptions[] {
  const copy = { label: 'Copy', enabled: editFlags.canCopy, click: () => page.copy() };
  if (!isEditable) return selectionText.trim() ? [copy] : [];

  const spelling: MenuItemConstructorOptions[] = misspelledWord
    ? [
        ...(dictionarySuggestions.length
          ? dictionarySuggestions.map((word) => ({
              label: word,
              click: () => page.replaceMisspelling(word),
            }))
          : [{ label: 'No Guesses Found', enabled: false }]),
        { type: 'separator' },
        {
          label: 'Learn Spelling',
          click: () => void page.session.addWordToSpellCheckerDictionary(misspelledWord),
        },
        { type: 'separator' },
      ]
    : [];
  return [
    ...spelling,
    { label: 'Cut', enabled: editFlags.canCut, click: () => page.cut() },
    copy,
    { label: 'Paste', enabled: editFlags.canPaste, click: () => page.paste() },
    { type: 'separator' },
    { label: 'Select All', enabled: editFlags.canSelectAll, click: () => page.selectAll() },
  ];
}
