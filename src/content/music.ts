/** Music tracks and ambience loops. Filled in when the audio assets are sourced. */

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

export const MUSIC: readonly MusicTrack[] = [];

/** Seamless loops, files relative to `assets/audio/ambience/`. */
export const AMBIENCE: Partial<Record<AmbienceLayer, string>> = {};
