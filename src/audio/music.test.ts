import { describe, expect, it } from 'vitest';
import type { MusicTrack } from '../content/music';
import { FakeContext, FakeSource, flush } from './fakes';
import { CROSSFADE_SECONDS, createMusicPlayer, shufflePlaylist } from './music';

const track = (id: string, mood: MusicTrack['mood'] = 'calm', duration = 30): MusicTrack & { duration: number } => ({
  id,
  file: `${id}.mp3`,
  title: id,
  author: 'a',
  mood,
  duration,
});

function seeded(seed: number): () => number {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function setup(tracks: ReturnType<typeof track>[], withHost = true) {
  const ctx = new FakeContext();
  const durations = new Map(tracks.map((t) => [t.file, t.duration]));
  const loads: string[] = [];
  const player = createMusicPlayer({
    host: () => (withHost ? { ctx, out: ctx.destination } : null),
    tracks,
    load: async (f) => (loads.push(f), { duration: durations.get(f) ?? 30 }),
    random: seeded(7),
  });
  return { ctx, player, loads };
}

describe('shufflePlaylist', () => {
  it('contains every track once and never starts with the avoided id', () => {
    const tracks = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
    for (let seed = 1; seed < 50; seed++) {
      const list = shufflePlaylist(tracks, seeded(seed), 'b');
      expect(list.map((t) => t.id).sort()).toEqual(['a', 'b', 'c', 'd']);
      expect(list[0].id).not.toBe('b');
    }
  });
  it('cannot avoid a repeat with a single track', () => {
    expect(shufflePlaylist([{ id: 'a' }], seeded(1), 'a').map((t) => t.id)).toEqual(['a']);
  });
});

describe('music player', () => {
  it('is a no-op with zero tracks', async () => {
    const { player, ctx, loads } = setup([]);
    player.play();
    player.next();
    player.setMood('night');
    player.pause();
    player.update(100);
    await flush();
    expect(player.current).toBeNull();
    expect(loads).toEqual([]);
    expect(ctx.sources).toHaveLength(0);
  });

  it('plays only once the context exists (attach)', async () => {
    const ctx = new FakeContext();
    let ready = false;
    const loads: string[] = [];
    const player = createMusicPlayer({
      host: () => (ready ? { ctx, out: ctx.destination } : null),
      tracks: [track('a')],
      load: async (f) => (loads.push(f), { duration: 30 }),
      random: () => 0,
    });
    player.play();
    await flush();
    expect(loads).toEqual([]);
    ready = true;
    player.attach();
    await flush();
    expect(loads).toEqual(['a.mp3']);
    expect(player.current?.id).toBe('a');
  });

  it('never repeats a track back to back across playlist boundaries', async () => {
    const { player, ctx } = setup([track('a'), track('b'), track('c')]);
    player.play();
    await flush();
    const order: string[] = [player.current!.id];
    for (let i = 0; i < 12; i++) {
      player.next();
      await flush();
      order.push(player.current!.id);
    }
    for (let i = 1; i < order.length; i++) expect(order[i]).not.toBe(order[i - 1]);
    expect(new Set(order.slice(0, 3)).size).toBe(3); // first pass plays each once
    expect(ctx.sources.length).toBe(13);
  });

  it('crossfades with equal-power curves and stops the old source', async () => {
    const { player, ctx } = setup([track('a'), track('b')]);
    player.play();
    await flush();
    const first = ctx.sources[0];
    ctx.currentTime = 10;
    player.next();
    await flush();
    const second = ctx.sources[1];
    expect(second.startArgs).toEqual([0, 0]);
    const fadeIn = ctx.gains[1].gain.calls.find((c) => c[0] === 'curve')!;
    expect(fadeIn.slice(1)).toEqual([0, 1, 10, CROSSFADE_SECONDS]);
    const fadeOut = ctx.gains[0].gain.calls.filter((c) => c[0] === 'curve').pop()!;
    expect(fadeOut.slice(1, 3)).toEqual([1, 0]);
    expect(first.stopArgs![0]).toBeGreaterThan(10 + CROSSFADE_SECONDS);
  });

  it('starts the next track 2 s before the current one ends, once', async () => {
    const { player, ctx } = setup([track('a', 'calm', 20), track('b', 'calm', 20)]);
    player.play();
    await flush();
    player.update(17);
    await flush();
    expect(ctx.sources).toHaveLength(1);
    player.update(1.5); // 18.5 >= 18
    await flush();
    expect(ctx.sources).toHaveLength(2);
    player.update(0.2);
    await flush();
    expect(ctx.sources).toHaveLength(2);
  });

  it('advances when a track ends on its own', async () => {
    const { player, ctx } = setup([track('a'), track('b')]);
    player.play();
    await flush();
    const first = player.current!.id;
    (ctx.sources[0] as FakeSource).end();
    await flush();
    expect(player.current!.id).not.toBe(first);
  });

  it('prefers the chosen mood and falls back to all tracks', async () => {
    const { player } = setup([track('a', 'calm'), track('n1', 'night'), track('n2', 'night')]);
    player.setMood('night');
    player.play();
    await flush();
    for (let i = 0; i < 6; i++) {
      expect(player.current!.mood).toBe('night');
      player.next();
      await flush();
    }
    player.setMood('busy'); // no busy tracks
    player.next();
    await flush();
    expect(player.current).not.toBeNull();
  });

  it('pause fades out and play resumes with a new track', async () => {
    const { player, ctx } = setup([track('a'), track('b')]);
    player.play();
    await flush();
    player.pause();
    expect(player.current).toBeNull();
    expect(ctx.sources[0].stopArgs).not.toBeNull();
    player.update(100);
    await flush();
    expect(ctx.sources).toHaveLength(1);
    player.play();
    await flush();
    expect(ctx.sources).toHaveLength(2);
  });
});
