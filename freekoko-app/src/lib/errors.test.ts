import { expect, it } from 'vitest';
import { friendlyError } from './errors';

it.each([
  ...['not_found', 'invalid_id', 'invalid_format', 'invalid_request', 'export_failed'],
  ...['invalid_manifest', 'input_not_found', 'input_unreadable', 'cover_unreadable'],
  ...['mixed_sample_rates', 'synthesis_failed', 'no_files', 'no_output_dir'],
  ...['choose_files_failed', 'choose_cover_failed', 'choose_directory_failed', 'preview_failed'],
  ...['ipc_failed', 'unknown_response', 'clipboard_busy', 'selection_empty', 'selection_failed'],
  ...['server_timeout', 'window_unavailable', 'port_in_use', 'invalid_url'],
  ...['app_translocated', 'cli_missing', 'cli_exists', 'cli_install_failed'],
  ...['invalid_json', 'finalize_failed', 'history_list_failed', 'history_get_failed'],
  ...['history_read_failed', 'history_save_failed', 'history_delete_failed', 'history_clear_failed'],
  ...['open_path_failed', 'open_url_failed', 'confirm_failed', 'confirmation_required'],
  ...['no_window', 'invalid_path', 'invalid_request_id'],
  ...['pronunciations_too_long', 'pauses_too_long'],
])('has a text of its own for %s', (code) => {
  expect(friendlyError(code)).not.toBe(friendlyError(''));
});
