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
    default:
      return 'Something went wrong. See Logs for details.';
  }
}
