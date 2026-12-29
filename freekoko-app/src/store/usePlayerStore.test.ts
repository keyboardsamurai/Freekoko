import { beforeEach, describe, expect, it } from 'vitest';
import type { HistoryItem } from '../lib/types';
import { usePlayerStore } from './usePlayerStore';

const clip = { text: 'hi', voice: 'af_heart', speed: 1 };
const item = (id: string) => ({ ...clip, id, sampleCount: 24000 }) as HistoryItem;
const player = () => usePlayerStore.getState();

beforeEach(() => usePlayerStore.setState(usePlayerStore.getInitialState()));

describe('usePlayerStore', () => {
  it('follows a generation from start to handoff', () => {
    player().start('r1', clip);
    expect(player()).toMatchObject({ clip, requestId: 'r1', generating: true, item: null });
    player().chunk({ requestId: 'r1', chunkIndex: 2, totalChunks: 12, sampleRate: 48000 });
    player().chunk({ requestId: 'other', chunkIndex: 9, totalChunks: 10, sampleRate: 1 });
    expect(player()).toMatchObject({ receivedChunks: 3, totalChunks: 12, sampleRate: 48000 });

    // Generated, but the tail is still playing from the live stream.
    player().finish('other', item('x'));
    expect(player().generating).toBe(true);
    player().finish('r1', item('a'));
    expect(player()).toMatchObject({ generating: false, requestId: 'r1', item: { id: 'a' } });

    player().handoff(item('a'));
    expect(player()).toMatchObject({ requestId: null, item: { id: 'a' }, playCount: 0 });
  });

  it('ignores Play and Close while generating', () => {
    player().start('r1', clip);
    player().play(item('a'));
    player().close();
    expect(player()).toMatchObject({ requestId: 'r1', generating: true, item: null });
  });

  it('plays a history item, also over a stream that is only playing out', () => {
    player().start('r1', clip);
    player().finish('r1', item('a'));
    player().play(item('b'));
    expect(player()).toMatchObject({ requestId: null, item: { id: 'b' }, playCount: 1 });
    player().play(item('b'));
    expect(player().playCount).toBe(2);
  });

  it('unloads on close and on a failed generation', () => {
    player().play(item('a'));
    player().close();
    expect(player().clip).toBeNull();
    player().start('r1', clip);
    player().fail('r0');
    expect(player().clip).not.toBeNull();
    player().fail('r1');
    expect(player()).toMatchObject({ clip: null, requestId: null, generating: false });
  });
});
