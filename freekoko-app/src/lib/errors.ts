import { DEFAULT_MODEL } from '@shared/voiceRef';

/** Why speech that broke off is incomplete, when its beginning was saved. Without
 * a code, only that it is. */
export const incompleteSpeech = (code?: string, model?: string): string =>
  `The audio is incomplete.${code ? ` ${friendlyError(code, model)}` : ''} The part made so far is saved in History.`;

/** A sentence for an `IpcError` code. The error's own message may be a transport
 * detail, so it is never shown. `model` is the one the failed request asked for. */
export function friendlyError(code: string, model: string = DEFAULT_MODEL): string {
  switch (code) {
    case 'server_not_running':
      return 'The speech server is stopped. Click Start Server in the sidebar.';
    case 'voice_not_found':
      return "This voice isn't available. Pick another voice.";
    case 'model_not_found':
      return "This voice isn't available. Pick another voice.";
    case 'text_empty':
      return 'There is no text to speak. Type or paste some.';
    case 'invalid_speed':
      return 'Choose a speed between 0.5× and 2.0×.';
    case 'invalid_param':
      return "This voice can't use the current Emotion or Emotion strength. Change it or pick another voice.";
    case 'pronunciations_too_long':
      return 'A respelling makes part of the text too long. Shorten it in Settings > Pronunciation.';
    case 'pauses_too_long':
      return 'The pauses in this text add up to more than an hour. Shorten or remove some.';
    case 'model_not_loaded':
      return model === DEFAULT_MODEL
        ? 'The English voices are still loading. Try again in a few seconds.'
        : "The German voices aren't ready. Try again in a few seconds. If that doesn't help, restart the server in Settings > Advanced.";
    case 'sidecar_unreachable':
      return "The speech server isn't responding. Restart it in Settings > Advanced.";
    case 'timeout':
      return 'This took too long. Try a shorter text.';
    case 'text_too_long':
      return 'This text is too long. Shorten it or split it into parts.';
    case 'text_unpronounceable':
      return 'There is nothing in this text that can be spoken. Add some words.';
    case 'tts_failed':
      return "The speech server isn't responding. Try again, or restart it in Settings > Advanced.";
    case 'invalid_settings':
      return "This value isn't allowed. Choose another.";
    case 'job_in_progress':
      return 'Another audiobook is still being converted. Wait for it to finish, or stop it first.';
    case 'import_unsupported':
      return "freekoko can't read this kind of file. Save it as Word, EPUB, PDF or plain text first.";
    case 'import_empty':
      return 'There is no text in this file. Scanned pages need text recognition first.';
    case 'import_too_large':
      return 'This file is too large to import. Split it into smaller files.';
    case 'import_failed':
      return "The file couldn't be read. It may be damaged or protected. Try another copy.";
    case 'import_protected':
      return "This file is protected with a password or copy protection (DRM), so freekoko can't read it.";
    case 'import_damaged':
      return "This file can't be opened. It is damaged, or it isn't the kind of file its name says.";
    case 'import_no_text':
      return 'There is nothing in this file that can be spoken.';
    case 'import_file_too_large':
      return 'This file is too large. The limit is 50 MB for EPUB and PDF, 20 MB for Word, RTF, OpenDocument and web pages, and 5 MB for text files.';
    case 'import_too_long':
      return 'This document is too long. The limit is 5 million characters. Split it and import the parts.';
    case 'import_too_complex':
      return 'This document is too large or complicated to read. Split it, or save it as plain text and import that.';
    case 'import_not_found':
      return 'The file no longer exists. It may have been moved or renamed.';
    case 'folder_unavailable':
      return "This folder can't be used. It may have been moved, its disk may not be connected, or freekoko may not be allowed to write there. Choose another folder.";
    case 'no_segments':
      return 'This recording has no sentence timings. Generate it again to save subtitles.';
    case 'accessibility_required':
      return 'To speak selected text, allow freekoko in System Settings > Privacy & Security > Accessibility.';
    case 'not_implemented':
      return "This version of freekoko can't do this yet.";
    case 'export_busy':
      return 'Another export is still running. Wait for it to finish, then try again.';
    case 'encode_failed':
      return "The audio file couldn't be made. Check the free disk space, or see Logs for details.";
    case 'invalid_voice':
      return "This voice or voice blend isn't valid. Pick another voice.";
    case 'shortcut_invalid':
      return "This shortcut can't be used. Include ⌘, ⌃ or ⌥, or use a function key.";
    case 'shortcut_unavailable':
      return 'This shortcut is taken by macOS or another app. Choose another.';
    case 'invalid_id':
      return 'Something went wrong. Try again.';
    case 'not_found':
      return 'This recording no longer exists. Generate it again.';
    case 'invalid_format':
      return "freekoko can't save in this format. Choose another.";
    case 'invalid_request':
      return 'Something is missing or too long. Check the titles and try again.';
    case 'export_failed':
      return "The file couldn't be saved. Check the folder and the free disk space.";
    case 'invalid_manifest':
      return "The audio file couldn't be made. Save it under a new name, or see Logs for details.";
    case 'input_not_found':
      return 'The audio of a recording is missing. Generate it again.';
    case 'input_unreadable':
      return 'The audio of a recording is damaged. Delete it and generate it again.';
    case 'cover_unreadable':
      return "The cover image can't be read. Choose another.";
    case 'mixed_sample_rates':
      return "English and German recordings can't be joined. Use voices of one language.";
    case 'synthesis_failed':
      return "This text couldn't be spoken. Try again or change the text.";
    case 'no_files':
      return 'There are no text files to convert. Add at least one.';
    case 'no_output_dir':
      return 'No folder is chosen for the audio files. Choose one first.';
    case 'choose_files_failed':
    case 'choose_cover_failed':
    case 'choose_directory_failed':
      return "The window for choosing couldn't be opened. Try again.";
    case 'preview_failed':
      return 'Something went wrong. Try again, or restart the server in Settings > Advanced.';
    case 'ipc_failed':
      return 'Something went wrong. See Logs for details. If it happens again, quit freekoko and open it again.';
    case 'unknown_response':
      return "freekoko got an answer it can't read. Quit freekoko, open it and try again.";
    case 'clipboard_busy':
      return "The clipboard holds something freekoko couldn't put back afterwards, such as a file. Copy some text, then try again.";
    case 'selection_empty':
      return 'No text is selected. Select some and try again.';
    case 'selection_failed':
      return "The selected text couldn't be copied. Copy it yourself and use Speak Clipboard.";
    case 'server_timeout':
      return 'The speech server took too long to start. Try again, or see Logs for details.';
    case 'window_unavailable':
      return "The freekoko window didn't respond. Try again.";
    case 'port_in_use':
      return "Another app is using the server's port. Choose another in Settings > Advanced.";
    case 'invalid_url':
      return "freekoko can't open this link. Check how it is written in Settings > Advanced.";
    case 'app_translocated':
      return 'Move freekoko to the Applications folder and open it from there first.';
    case 'cli_missing':
      return 'This copy of freekoko has no command line tool. Install freekoko again.';
    case 'cli_exists':
      return 'Another file named “freekoko” is in the way. Remove it and try again.';
    case 'cli_install_failed':
      return "The command line tool couldn't be installed. Try again, or see Logs for details.";
    case 'invalid_json':
      return 'This text or your pronunciation list is too long. Shorten one of them.';
    case 'finalize_failed':
      return "The recording couldn't be saved to History. Check the free disk space and generate it again.";
    case 'history_list_failed':
      return "freekoko can't read your recordings. See Logs for details.";
    case 'history_get_failed':
      return "This recording couldn't be looked up in History. Try again.";
    case 'history_read_failed':
      return "The recording's audio couldn't be read. Try again, or generate it again.";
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
      return 'The freekoko window is closed. Open it from the menu bar icon and try again.';
    case 'invalid_path':
      return 'There is no file or folder to open. Choose one first.';
    case 'invalid_request_id':
      return 'Something went wrong. Try again.';
    case 'server_stopped':
      return 'The speech server was stopped. Start it to generate the rest.';
    case 'forbidden_origin':
      return 'The speech server only answers apps on this Mac and refused this request. Quit freekoko and open it again.';
    case 'unsupported_media_type':
      return "The speech server couldn't read this request. Quit freekoko and open it again.";
    case 'server_busy':
      return 'The speech server is busy. Wait a moment, then try again.';
    case 'audio_too_long':
      return 'The audio for this text would be too long. Split the text into shorter parts.';
    case 'no_free_port':
      return "freekoko couldn't find a free port. Quit apps you don't need, then try again.";
    case 'login_item_blocked':
      return 'macOS keeps freekoko from opening at login. Allow it in System Settings > General > Login Items.';
    case 'settings_save_failed':
      return 'Check the free disk space and try again.';
    case 'chapter_changed':
      return 'The text of this chapter was changed during the conversion. Convert again to use the new text.';
    case 'chapter_in_the_way':
      return 'Another file or folder has taken the name of this chapter. Convert again, or rename the chapter.';
    case 'chapter_stops_server':
      return 'The speech server quit each time it came to this chapter. Change its text or remove it, or see Logs.';
    default:
      return 'Something went wrong. See Logs for details.';
  }
}
