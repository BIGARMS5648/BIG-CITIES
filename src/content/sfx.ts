/** Sound-effect definitions. Every sound is a decoded asset file (no synthesis). */

export type UiSfxId = 'hover' | 'click' | 'toggle' | 'open' | 'close' | 'error' | 'tick';

export interface SfxDef {
  /** Paths relative to `assets/audio/sfx/`. Several files = random variation. */
  files: readonly string[];
  /** 0..1, default 1. */
  volume?: number;
  /** Default 'sfx'. */
  bus?: 'sfx' | 'ui';
  /** Random playback-rate spread, default 0.04 (+-4%). */
  pitchJitter?: number;
  /** Concurrent voices of this id, default 3. */
  maxVoices?: number;
  /** Minimum gap between two starts of this id, default 40 ms. */
  minGapMs?: number;
}

const IS = 'interface-sounds';
const IM = 'impact-sounds';
const DG = 'digital-audio';

export const SFX = {
  'ui.hover': { files: ['ui-audio/rollover1.mp3', 'ui-audio/rollover2.mp3', 'ui-audio/rollover3.mp3'], bus: 'ui', volume: 0.35, minGapMs: 60 },
  'ui.click': { files: [`${IS}/click-001.mp3`, `${IS}/click-002.mp3`, `${IS}/click-003.mp3`], bus: 'ui', volume: 0.7 },
  'ui.toggle': { files: [`${IS}/toggle-001.mp3`, `${IS}/toggle-002.mp3`, `${IS}/toggle-003.mp3`], bus: 'ui', volume: 0.7 },
  'ui.open': { files: [`${IS}/open-001.mp3`, `${IS}/open-002.mp3`, `${IS}/open-003.mp3`], bus: 'ui', volume: 0.7 },
  'ui.close': { files: [`${IS}/close-001.mp3`, `${IS}/close-002.mp3`, `${IS}/close-003.mp3`], bus: 'ui', volume: 0.7 },
  'ui.error': { files: [`${IS}/error-001.mp3`, `${IS}/error-002.mp3`], bus: 'ui', volume: 0.7 },
  'ui.tick': { files: [`${IS}/tick-001.mp3`, `${IS}/tick-002.mp3`, `${IS}/tick-004.mp3`], bus: 'ui', volume: 0.5, minGapMs: 25 },

  'build.road': { files: [`${IM}/impact-plank-medium-000.mp3`, `${IM}/impact-plank-medium-001.mp3`, `${IM}/impact-plank-medium-002.mp3`], volume: 0.8, minGapMs: 60 },
  'build.place': { files: [`${IM}/impact-plate-medium-000.mp3`, `${IM}/impact-plate-medium-001.mp3`, `${IM}/impact-plate-medium-002.mp3`], volume: 0.9 },
  'build.zone': { files: [`${IS}/pluck-001.mp3`, `${IS}/pluck-002.mp3`], volume: 0.6, minGapMs: 50 },
  'build.bulldoze': { files: [`${IM}/impact-mining-000.mp3`, `${IM}/impact-mining-001.mp3`, `${IM}/impact-punch-medium-000.mp3`], volume: 0.9 },
  'build.denied': { files: [`${IS}/error-005.mp3`, `${IS}/error-006.mp3`], volume: 0.7 },
  'build.done': { files: [`${IS}/confirmation-001.mp3`, `${IS}/confirmation-002.mp3`], volume: 0.7 },
  'build.levelup': { files: [`${DG}/power-up1.mp3`, `${DG}/power-up2.mp3`], volume: 0.6 },
  'money.gain': { files: ['casino-audio/chip-lay-1.mp3', 'casino-audio/chip-lay-2.mp3', 'casino-audio/chip-lay-3.mp3'], volume: 0.7 },
  'money.spend': { files: ['casino-audio/chips-handle-1.mp3', 'casino-audio/chips-handle-2.mp3', 'casino-audio/chips-handle-3.mp3'], volume: 0.7 },
  milestone: { files: ['music-jingles/jingles-sax00.mp3', 'music-jingles/jingles-sax05.mp3', 'music-jingles/jingles-steel00.mp3'], volume: 0.8, pitchJitter: 0, maxVoices: 1, minGapMs: 500 },
  'notify.info': { files: [`${IS}/bong-001.mp3`], volume: 0.6, pitchJitter: 0.02, minGapMs: 200 },
  'notify.warn': { files: [`${IS}/question-001.mp3`, `${IS}/question-002.mp3`], volume: 0.7, minGapMs: 200 },
  'notify.bad': { files: [`${IS}/error-003.mp3`, `${IS}/error-004.mp3`], volume: 0.8, minGapMs: 200 },
  'speed.change': { files: [`${IS}/switch-001.mp3`, `${IS}/switch-002.mp3`], volume: 0.6, minGapMs: 80 },
  photo: { files: ['ui-audio/mouseclick1.mp3', 'ui-audio/mouserelease1.mp3'], volume: 0.8, pitchJitter: 0, maxVoices: 1 },
} as const satisfies Record<string, SfxDef>;

export type SfxId = keyof typeof SFX;
