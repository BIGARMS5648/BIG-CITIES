// The thumbnail stored with a save: one frame of the game, 320x180, JPEG.
import type { Renderer } from '../render/renderer';

export const THUMB_W = 320;
export const THUMB_H = 180;
const QUALITY = 0.7;

/**
 * Renders one frame and returns it as a 320x180 JPEG data URL (a centred 16:9 crop of the canvas),
 * or undefined when that is not possible (lost context, no 2D canvas, an error). Call it from the
 * same task in which the picture is wanted: the WebGL drawing buffer is not preserved between tasks.
 */
export function captureThumb(renderer: Pick<Renderer, 'render' | 'contextLost' | 'gl'>): string | undefined {
  if (renderer.contextLost) return undefined;
  try {
    renderer.render();
    const source = renderer.gl.domElement;
    const sw = source.width;
    const sh = source.height;
    if (!(sw > 0 && sh > 0)) return undefined;
    const out = source.ownerDocument.createElement('canvas');
    out.width = THUMB_W;
    out.height = THUMB_H;
    const ctx = out.getContext('2d');
    if (!ctx) return undefined;
    // Largest 16:9 rectangle of the source, centred.
    const cw = Math.min(sw, (sh * THUMB_W) / THUMB_H);
    const ch = (cw * THUMB_H) / THUMB_W;
    ctx.drawImage(source, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, THUMB_W, THUMB_H);
    return out.toDataURL('image/jpeg', QUALITY);
  } catch {
    return undefined;
  }
}
