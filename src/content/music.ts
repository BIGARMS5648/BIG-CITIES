/**
 * Music tracks and ambience loops. Every file is built by `npm run assets:build` from a CC0 work on
 * opengameart.org (sources: `assets-src/sources.json`, choice and processing: `assets-src/select.json`,
 * credits: `assets-src/credits.json`). To swap a track or a loop, follow the steps in the header of
 * `tools/assets/build-music.mjs`.
 */

export type MusicMood = 'calm' | 'busy' | 'night';
export type AmbienceLayer = 'traffic' | 'nature' | 'water' | 'wind' | 'city';

export interface MusicTrack {
  id: string;
  /** Relative to `assets/audio/music/`. */
  file: string;
  title: string;
  author: string;
  mood: MusicMood;
}

const TAD = 'TAD';

export const MUSIC: readonly MusicTrack[] = [
  { id: 'a-cup-of-tea', file: 'a-cup-of-tea.mp3', title: 'A cup of tea', author: TAD, mood: 'calm' },
  { id: 'florist', file: 'florist.mp3', title: 'Florist', author: TAD, mood: 'calm' },
  { id: 'countryside', file: 'countryside.mp3', title: 'Countryside', author: TAD, mood: 'calm' },
  { id: 'cat-caffe', file: 'cat-caffe.mp3', title: 'Cat caffe', author: TAD, mood: 'busy' },
  { id: 'bartender', file: 'bartender.mp3', title: 'Bartender', author: TAD, mood: 'night' },
];

/** Seamless loops, files relative to `assets/audio/ambience/`. */
export const AMBIENCE: Partial<Record<AmbienceLayer, string>> = {
  traffic: 'traffic.mp3',
  nature: 'nature.mp3',
  water: 'water.mp3',
  wind: 'wind.mp3',
  // city: no acceptable CC0 crowd/street murmur loop was found on opengameart.org; the layer stays silent.
};
