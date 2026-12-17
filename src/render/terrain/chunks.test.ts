import { describe, expect, it } from 'vitest';
import { MAP_W } from '../../sim/types';
import { CHUNK, CHUNKS_X, dirtyChunks } from './chunks';

const idx = (x: number, z: number) => z * MAP_W + x;

describe('dirtyChunks', () => {
  it('two tiles in opposite corners dirty only the chunks around each, not the ones between', () => {
    const { chunks, areas } = dirtyChunks([idx(1, 1), idx(MAP_W - 2, MAP_W - 2)], 4);
    const last = CHUNKS_X - 1;
    expect([...chunks].sort((a, b) => a - b)).toEqual([0, last * CHUNKS_X + last]);
    expect(areas).toHaveLength(2);
  });

  it('a tile near a chunk edge also dirties the neighbour chunk within the radius', () => {
    const { chunks } = dirtyChunks([idx(CHUNK - 1, 5)], 4);
    expect([...chunks].sort((a, b) => a - b)).toEqual([0, 1]);
  });

  it('returns the changed area per chunk bucket, padded by the radius', () => {
    const { areas } = dirtyChunks([idx(20, 20), idx(22, 21)], 4);
    expect(areas).toEqual([[16, 16, 27, 26]]);
  });

  it('is empty for no tiles', () => {
    expect(dirtyChunks([], 4).chunks.size).toBe(0);
  });
});
