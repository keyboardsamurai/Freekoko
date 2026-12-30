import { useCallback, useEffect, useRef, useState } from 'react';
import { parseVoiceRef } from '@shared/voiceRef';
import type { VoiceRef } from '@shared/types';

import { friendlyError } from '../../lib/errors';
import { isIpcError, previewVoice } from '../../lib/ipc';
import { effectiveParams } from '../../lib/voiceCatalog';
import { useCatalogStore } from '../../store/useCatalogStore';
import { stopPreview, usePreviewStore } from '../../store/usePreviewStore';
import { useVoiceStore } from '../../store/useVoiceStore';

let runs = 0;

/**
 * Plays a text of one's own in a voice. `usePreviewStore.playing` holds a token
 * for as long as it lasts: the player pauses for it, and whatever else ends or
 * starts a preview ends this one.
 */
export function useAudition(voiceRef: VoiceRef) {
  const [current, setCurrent] = useState<{ token: string; id: number } | null>(null);
  const [error, setError] = useState<string>();
  const audio = useRef<HTMLAudioElement | null>(null);
  const own = useRef<string | null>(null);
  const playing = usePreviewStore((s) => s.playing);

  const release = useCallback(() => {
    own.current = null;
    if (!audio.current) return;
    audio.current.pause();
    URL.revokeObjectURL(audio.current.src);
    audio.current = null;
  }, []);

  const stop = useCallback(() => {
    if (own.current && usePreviewStore.getState().playing === own.current) stopPreview();
  }, []);

  useEffect(() => {
    const off = usePreviewStore.subscribe((s) => {
      if (own.current && s.playing !== own.current) release();
    });
    return () => {
      stop();
      off();
    };
  }, [release, stop]);

  async function toggle(id: number, text: string) {
    const stopOnly = !!current && current.token === playing && current.id === id;
    stopPreview();
    setError(undefined);
    if (stopOnly) return;

    const token = `audition:${++runs}`;
    own.current = token;
    setCurrent({ token, id });
    usePreviewStore.setState({ playing: token, error: null });

    const { model } = parseVoiceRef(voiceRef);
    try {
      const res = await previewVoice({
        voiceRef,
        text,
        params: effectiveParams(
          useCatalogStore.getState().catalog.models.find((m) => m.id === model),
          useVoiceStore.getState().params[model]
        ),
      });
      if (own.current !== token) return;
      if (isIpcError(res)) throw new Error(res.error);
      const blob = new Blob([res.bytes as Uint8Array<ArrayBuffer>], { type: 'audio/wav' });
      audio.current = new Audio(URL.createObjectURL(blob));
      audio.current.onended = stop;
      await audio.current.play();
    } catch (err) {
      if (own.current !== token) return;
      stop();
      const reason = friendlyError(err instanceof Error ? err.message : '', model);
      setError(`Couldn't play the respelling. ${reason}`);
    }
  }

  return { playingId: current?.token === playing ? current?.id : undefined, error, toggle, stop };
}
