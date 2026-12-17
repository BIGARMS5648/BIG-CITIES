// Dominant colour of a PNG: the most common colour after quantising to 16 levels per channel,
// reported as the mean of the pixels in that bin. Usage: node tools/dominant.mjs <file.png> [...]
// Also exported for tools/shot.mjs --dominant.
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';

/** Returns {rgb: [r, g, b], share} for a PNG buffer (share = fraction of pixels in the winning bin). */
export function dominantColor(buf) {
  const png = PNG.sync.read(buf);
  const bins = new Map();
  const d = png.data;
  for (let i = 0; i < d.length; i += 4) {
    const key = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    let b = bins.get(key);
    if (!b) bins.set(key, (b = [0, 0, 0, 0]));
    b[0] += d[i]; b[1] += d[i + 1]; b[2] += d[i + 2]; b[3]++;
  }
  let best = null;
  for (const b of bins.values()) if (!best || b[3] > best[3]) best = b;
  const n = best[3];
  return { rgb: [best[0] / n, best[1] / n, best[2] / n].map(Math.round), share: n / (d.length / 4) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const f of process.argv.slice(2)) {
    const { rgb, share } = dominantColor(readFileSync(f));
    console.log(`${f}: dominant rgb(${rgb.join(', ')}) ${(share * 100).toFixed(1)} %`);
  }
}
