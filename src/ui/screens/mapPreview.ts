// Draws a generated map as a small height/water picture for the new-game cards and save rows
// (data drawing: one pixel per tile, land coloured by height with a light hillshade, water by kind).

/** Land colour per terrain level 0..7: low meadow → hills → bare rock. */
const LAND: readonly [number, number, number][] = [
  [143, 196, 104], [126, 184, 94], [108, 170, 86], [96, 152, 80], [150, 150, 96], [176, 162, 120], [170, 166, 156], [206, 204, 198],
];
const SEA: [number, number, number] = [58, 126, 184];
const FRESH: [number, number, number] = [80, 152, 206];

export interface PreviewSource { height: Uint8Array; water: Uint8Array; width: number; depth: number }

/** RGBA pixels of the preview (pure; tested without a canvas). */
export function previewPixels({ height, water, width, depth }: PreviewSource): Uint8ClampedArray<ArrayBuffer> {
  const px = new Uint8ClampedArray(new ArrayBuffer(width * depth * 4));
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const i = z * width + x;
      const w = water[i];
      let c: readonly number[];
      let shade = 1;
      if (w !== 0) c = w === 1 ? SEA : FRESH;
      else {
        const h = height[i];
        c = LAND[Math.min(LAND.length - 1, h)];
        const nw = x > 0 && z > 0 ? height[i - width - 1] : h;
        shade = h > nw ? 1.12 : h < nw ? 0.8 : 1;
      }
      const o = i * 4;
      px[o] = c[0] * shade;
      px[o + 1] = c[1] * shade;
      px[o + 2] = c[2] * shade;
      px[o + 3] = 255;
    }
  }
  return px;
}

/** A canvas holding the preview at one pixel per tile; scale it with CSS. */
export function drawMapPreview(src: PreviewSource): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = src.width;
  canvas.height = src.depth;
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.putImageData(new ImageData(previewPixels(src), src.width, src.depth), 0, 0);
  return canvas;
}

const urls = new Map<string, string>();

/** A data URL of a preview (cached per key), so the same picture can show in several places at once. */
export function previewUrl(key: string, img: ImageBitmap | HTMLCanvasElement): string {
  const hit = urls.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d')?.drawImage(img, 0, 0);
  const url = c.toDataURL();
  urls.set(key, url);
  return url;
}
