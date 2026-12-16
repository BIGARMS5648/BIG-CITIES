/** Pure mixing math: slider curve, voice limiting, positional gain/pan. */

export type Bus = 'master' | 'music' | 'ambience' | 'sfx' | 'ui';

/** Slider 0..1 to linear gain: 0 is silence, otherwise -40 dB .. 0 dB. */
export function sliderToGain(v01: number): number {
  const v = Math.min(1, Math.max(0, v01));
  if (v <= 0) return 0;
  return Math.pow(10, (-40 + 40 * v) / 20);
}

/** Caps simultaneous voices per id and the spacing between starts. */
export class VoiceLimiter {
  private active = new Map<string, number>();
  private last = new Map<string, number>();
  constructor(private readonly maxPerId: number, private readonly minGapMs: number) {}

  /** True (and the voice is counted) if a new voice may start now. */
  allow(id: string, nowMs: number): boolean {
    if ((this.active.get(id) ?? 0) >= this.maxPerId) return false;
    const last = this.last.get(id);
    if (last !== undefined && nowMs - last < this.minGapMs) return false;
    this.active.set(id, (this.active.get(id) ?? 0) + 1);
    this.last.set(id, nowMs);
    return true;
  }

  /** Call when a voice that `allow` accepted has ended. */
  release(id: string): void {
    const n = this.active.get(id) ?? 0;
    if (n > 0) this.active.set(id, n - 1);
  }
}

export interface Listener {
  x: number;
  z: number;
  /** Camera height above ground, world units. */
  height: number;
  /** Camera yaw in radians; 0 looks north (-Z), positive turns toward east. */
  yaw: number;
}

export const FULL_VOLUME_RADIUS = 12;
export const SILENT_RADIUS = 60;

/** Gain 1 within 12 tiles, 0 beyond 60, cosine curve between. */
export function distanceGain(dist: number): number {
  if (dist <= FULL_VOLUME_RADIUS) return 1;
  if (dist >= SILENT_RADIUS) return 0;
  const t = (dist - FULL_VOLUME_RADIUS) / (SILENT_RADIUS - FULL_VOLUME_RADIUS);
  return 0.5 * (1 + Math.cos(Math.PI * t));
}

/** Height 20 -> 1, height 150 -> 0.35, linear in between and clamped. */
export function heightGain(height: number): number {
  const t = Math.min(1, Math.max(0, (height - 20) / 130));
  return 1 - 0.65 * t;
}

/** Gain and stereo pan (-1 left .. 1 right) of a world-space sound heard by `l`. */
export function spatialize(l: Listener, x: number, z: number): { gain: number; pan: number } {
  const dx = x - l.x;
  const dz = z - l.z;
  const dist = Math.hypot(dx, dz);
  const gain = distanceGain(dist) * heightGain(l.height);
  // Camera right vector in world space (X east, Z south).
  const lateral = dx * Math.cos(l.yaw) + dz * Math.sin(l.yaw);
  const pan = Math.min(1, Math.max(-1, (lateral / Math.max(dist, 8)) * 0.85));
  return { gain, pan };
}
