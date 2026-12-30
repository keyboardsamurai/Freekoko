import { DEFAULT_MODEL } from '@shared/voiceRef';

/** A sentence for an `IpcError` code. The error's own message may be a transport
 * detail, so it is never shown. `model` is the one the failed request asked for. */
export function friendlyError(code: string, model: string = DEFAULT_MODEL): string {
  switch (code) {
    case 'server_not_running':
      return 'Server is not running. Start it from the tray or Settings.';
    case 'voice_not_found':
      return 'The selected voice is not available. Pick another voice.';
    case 'model_not_found':
      return "This voice's model is not available. Pick another voice.";
    case 'text_empty':
      return 'Text is empty.';
    case 'invalid_speed':
      return 'Speed must be between 0.5× and 2.0×.';
    case 'invalid_param':
      return "This voice doesn't support one of its settings. Change it or pick another voice.";
    case 'pronunciations_too_long':
      return 'A pronunciation replacement makes a passage too long. Shorten the respellings in Settings → Pronunciation.';
    case 'pauses_too_long':
      return 'The text asks for more than an hour of pauses.';
    case 'model_not_loaded':
      return model === DEFAULT_MODEL
        ? 'Model is still loading. Please retry in a few seconds.'
        : "The German voices aren't available yet. If this doesn't change, check the Logs.";
    case 'sidecar_unreachable':
      return "The speech server isn't responding.";
    case 'timeout':
      return 'The request timed out. Try a shorter text or restart the server.';
    case 'text_too_long':
      return 'The text is too long. Try a shorter one.';
    case 'text_unpronounceable':
      return 'There is nothing in this text that can be spoken.';
    case 'tts_failed':
      return 'The speech server stopped responding.';
    case 'invalid_settings':
      return "This value isn't allowed.";
    case 'job_in_progress':
      return 'Another audiobook is still being converted.';
    case 'import_unsupported':
      return "freekoko can't read this kind of file.";
    case 'import_empty':
      return 'There is no text in this file. Scanned pages have to be converted to text first.';
    case 'import_too_large':
      return 'This file is too large to import.';
    case 'import_failed':
      return "The file couldn't be read. It may be damaged or protected.";
    case 'no_segments':
      return 'This recording has no sentence timings. Generate it again to save subtitles.';
    case 'accessibility_required':
      return 'To speak selected text, allow freekoko in System Settings > Privacy & Security > Accessibility.';
    case 'not_implemented':
      return "This isn't available yet.";
    case 'export_busy':
      return 'Another export is still running.';
    case 'encode_failed':
      return 'The audio encoder failed. Check the free disk space, or see Logs for details.';
    case 'invalid_voice':
      return "This voice or voice blend isn't valid. Pick another voice.";
    case 'shortcut_invalid':
      return "This shortcut can't be used. Include ⌘, ⌃ or ⌥, or use a function key.";
    case 'shortcut_unavailable':
      return 'This shortcut is taken by macOS or another app. Choose another.';
    case 'invalid_id':
      return "freekoko couldn't tell which recording this is. Try again.";
    case 'not_found':
      return 'The recording no longer exists. Generate it again.';
    case 'invalid_format':
      return "freekoko can't save in this format. Choose another.";
    case 'invalid_request':
      return 'Something is missing or too long. Check the titles and try again.';
    case 'export_failed':
      return "The file couldn't be saved. Check the folder and the free disk space.";
    case 'invalid_manifest':
      return 'The encoder refused this export. Save it under a new name, or see Logs for details.';
    case 'input_not_found':
      return 'An audio file is missing. Generate it again.';
    case 'input_unreadable':
      return 'An audio file is damaged. Delete it and generate it again.';
    case 'cover_unreadable':
      return "The cover image can't be read. Choose another.";
    case 'mixed_sample_rates':
      return 'The recordings have different sample rates. Generate them all with voices of one model.';
    case 'synthesis_failed':
      return "This text couldn't be spoken. Try again or change the text.";
    case 'no_files':
      return 'There are no text files to convert. Add at least one.';
    case 'no_output_dir':
      return 'There is no output folder. Choose one first.';
    case 'choose_files_failed':
    case 'choose_cover_failed':
    case 'choose_directory_failed':
      return "The dialog couldn't be opened. Try again.";
    case 'preview_failed':
      return 'Something went wrong. Try again or restart the server.';
    case 'ipc_failed':
      return 'Something went wrong. See Logs for details. If it happens again, restart freekoko.';
    case 'unknown_response':
      return "freekoko got an answer it can't read. Restart the app and try again.";
    case 'clipboard_busy':
      return "The clipboard holds something freekoko couldn't put back afterwards, such as a file. Copy some text, then try again.";
    case 'selection_empty':
      return 'No text is selected. Select some and try again.';
    case 'selection_failed':
      return "The selected text couldn't be copied. Copy it yourself and speak the clipboard.";
    case 'server_timeout':
      return 'The speech server took too long to start. Try again, or check the Logs.';
    case 'window_unavailable':
      return "The freekoko window didn't respond. Try again.";
    case 'port_in_use':
      return "Another app is using the server's port. Choose another port in Settings.";
    case 'invalid_url':
      return "This link isn't one freekoko can open.";
    case 'app_translocated':
      return 'Move freekoko to the Applications folder and open it from there first.';
    case 'cli_missing':
      return 'This copy of freekoko has no command line tool. Install freekoko again.';
    case 'cli_exists':
      return 'Another file named “freekoko” is in the way. Remove it and try again.';
    case 'cli_install_failed':
      return "The link to the command line tool couldn't be created.";
    case 'invalid_json':
      return 'The speech server refused this request as too large or malformed. Try a shorter text or fewer pronunciations.';
    case 'finalize_failed':
      return "The recording couldn't be saved to History. Check the free disk space and generate it again.";
    case 'history_list_failed':
      return "freekoko can't read its history folder. See Logs for details.";
    case 'history_get_failed':
      return "This recording couldn't be looked up in History. Try again.";
    case 'history_read_failed':
      return "The recording's audio file couldn't be read. Try again or generate it again.";
    case 'history_save_failed':
      return "The recording couldn't be saved there. Check the folder and the free disk space.";
    case 'history_delete_failed':
      return "The recording couldn't be deleted. Try again.";
    case 'history_clear_failed':
      return "History couldn't be cleared completely. Try again.";
    case 'open_path_failed':
      return "This file or folder couldn't be opened. It may have been moved or deleted.";
    case 'open_url_failed':
      return "The link couldn't be opened. Check that a default browser is set.";
    case 'confirm_failed':
      return "The confirmation couldn't be shown, so nothing was changed. Try again.";
    case 'confirmation_required':
      return 'Nothing was deleted, because the confirmation is missing. Try again and confirm.';
    case 'no_window':
      return 'The freekoko window is closed. Open it from the tray and try again.';
    case 'invalid_path':
      return 'There is no file or folder to open. Choose one first.';
    case 'invalid_request_id':
      return "freekoko couldn't tell which generation to stop. Try again.";
    default:
      return 'Something went wrong. See Logs for details.';
  }
}
