// Top-down PNG of a generated map (4 px per tile) plus a stats line, for judging presets by eye.
// Usage: npx tsx tools/mapdump.ts [preset|all] [seed] [--round N]
//   writes .shots/map-<preset>.png (and .shots/history/t5-r<N>-<preset>.png with --round)
import { mkdirSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { DX, DZ, Feature, Ground, MAP_H, MAP_W, PARCEL, Resource, Water } from '../src/sim/types';
import { generate, type GeneratedMap } from '../src/sim/mapgen/generate';
import { corridorTile, STRIP } from '../src/sim/mapgen/corridor';
import {
  START_CONNECTED_MIN, START_SHORE_MIN, START_WATER_MAX, flatShareOfStartParcel, hardRuleViolations, hashGenerated,
  landmassSizes, levelHistogram, longestStraightEdge, outerIslands, parcelWaterShares, resourceCounts,
  riverShapeStats, riverStats, startWaterAccess, waterShare,
} from '../src/sim/mapgen/inspect';
import { PRESETS, PRESET_IDS, type MapPresetId } from '../src/sim/mapgen/presets';

const S = 4;
type RGB = [number, number, number];

const FEATURE_RGB: Record<number, RGB> = {
  [Feature.Tree]: [20, 90, 20], [Feature.Pine]: [10, 55, 45], [Feature.Palm]: [120, 140, 30],
  [Feature.Bush]: [80, 140, 60], [Feature.Rock]: [90, 90, 90], [Feature.Stone]: [150, 150, 145],
  [Feature.Flowers]: [230, 120, 190],
};
const RESOURCE_RGB: Record<number, RGB> = {
  [Resource.Fertile]: [250, 230, 40], [Resource.Forest]: [200, 255, 200],
  [Resource.Ore]: [170, 60, 160], [Resource.Fish]: [120, 240, 255],
};

/** Hypsometric tint per level (grass); sand and rock are mixed over it. */
const LEVEL_RGB: RGB[] = [
  [168, 200, 110], [120, 178, 84], [86, 150, 70], [120, 150, 70],
  [150, 146, 84], [150, 124, 92], [176, 160, 150], [225, 225, 225],
];
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function tileColour(m: GeneratedMap, i: number): RGB {
  if (m.water[i] === Water.Sea) return [28, 70, 140];
  if (m.water[i] === Water.Lake) return [45, 110, 185];
  if (m.water[i] === Water.River) return [80, 170, 235];
  const base = LEVEL_RGB[m.height[i]];
  if (m.ground[i] === Ground.Sand) return mix(base, [235, 215, 150], 0.75);
  if (m.ground[i] === Ground.Rock) return mix(base, [130, 125, 125], 0.6);
  return base;
}

function render(m: GeneratedMap): Uint8Array {
  const W = MAP_W * S, H = MAP_H * S;
  const data = new Uint8Array(W * H * 4);
  const put = (px: number, py: number, c: RGB, a = 1) => {
    const o = (py * W + px) * 4;
    for (let k = 0; k < 3; k++) data[o + k] = Math.round(data[o + k] * (1 - a) + Math.min(255, c[k]) * a);
    data[o + 3] = 255;
  };
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) {
      const i = z * MAP_W + x, c = tileColour(m, i), h = m.height[i];
      for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) put(x * S + px, z * S + py, c);
      // Cliff edges: dark line on the lower side of every level change.
      for (let d = 0; d < 4; d++) {
        const nx = x + DX[d], nz = z + DZ[d];
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H || m.height[nz * MAP_W + nx] <= h) continue;
        for (let k = 0; k < S; k++) {
          const px = d === 1 ? S - 1 : d === 3 ? 0 : k, py = d === 2 ? S - 1 : d === 0 ? 0 : k;
          put(x * S + px, z * S + py, [15, 15, 15], 0.85);
        }
      }
      const r = m.resource[i];
      if (r) for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) if ((px + py) % 4 === 0) put(x * S + px, z * S + py, RESOURCE_RGB[r], 0.3);
      const f = m.feature[i];
      if (f) for (const [px, py] of [[1, 1], [2, 1], [1, 2], [2, 2]]) put(x * S + px, z * S + py, FEATURE_RGB[f]);
      if (m.water[i] === Water.River) {
        const dir = m.flow[i] - 1, down = (z + DZ[dir]) * MAP_W + x + DX[dir];
        if (m.height[down] < h) for (const [px, py] of [[1, 1], [2, 2], [1, 2], [2, 1]]) put(x * S + px, z * S + py, [255, 255, 255]);
      }
    }
  }
  for (let i = 0; i < m.entry.length; i++) {
    for (let off = -STRIP; off <= STRIP; off++) {
      const t = corridorTile(m.entry, i, off), x = t % MAP_W, z = (t / MAP_W) | 0;
      for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) put(x * S + px, z * S + py, [220, 30, 30], off === 0 ? 0.9 : 0.35);
    }
  }
  for (let k = 0; k < W; k++) {
    for (let g = PARCEL; g < MAP_W; g += PARCEL) { put(g * S, k, [0, 0, 0], 0.5); put(k, g * S, [0, 0, 0], 0.5); }
  }
  for (let k = 2 * PARCEL * S; k < 3 * PARCEL * S; k++) {
    for (const e of [2 * PARCEL * S, 3 * PARCEL * S - 1, 2 * PARCEL * S + 1, 3 * PARCEL * S - 2]) {
      put(k, e, [255, 255, 255]); put(e, k, [255, 255, 255]);
    }
  }
  return PNG.sync.write({ width: W, height: H, data });
}

function stats(p: MapPresetId, seed: number, m: GeneratedMap, ms: number): string {
  const rs = riverStats(m), rc = resourceCounts(m);
  const drowned = parcelWaterShares(m).filter((s, i) => i !== 12 && s > 0.85).length;
  const edge = ['N', 'E', 'S', 'W'][m.entry.dir];
  const ex = m.entry.idx % MAP_W, ez = (m.entry.idx / MAP_W) | 0;
  const lines = [
    `${p} seed=${seed} attempt=${m.attempt} hash=${hashGenerated(m)} ${ms.toFixed(0)}ms entry=(${ex},${ez}) dir=${edge} len=${m.entry.length}`,
    `  levels=${levelHistogram(m).join(',')} sea=${(100 * waterShare(m, Water.Sea)).toFixed(1)}% lake=${(100 * waterShare(m, Water.Lake)).toFixed(1)}%`,
    `  rivers=${rs.rivers} tiles=${rs.tiles} longest=${rs.longest} drops=${rs.drops} flatStart=${flatShareOfStartParcel(m).toFixed(3)} drowned=${drowned}`,
    `  resources fertile=${rc[Resource.Fertile]} forest=${rc[Resource.Forest]} ore=${rc[Resource.Ore]} fish=${rc[Resource.Fish]} landmasses=${landmassSizes(m).filter((s) => s >= 60).length}`,
  ];
  const sh = riverShapeStats(m);
  if (sh.courses.length) {
    const course = sh.courses.map((c) => {
      const w = [1, 2, 3].map((k) => c.widths.filter((x) => (k === 3 ? x >= 3 : x === k)).length);
      return `${c.tiles.length}(w1=${w[0]} w2=${w[1]} w3+=${w[2]})`;
    });
    lines.push(`  courses ${course.join(' ')} straight=${sh.longestStraightRun} turns=${sh.turnShare.toFixed(2)}`);
  }
  const a = startWaterAccess(m);
  lines.push(`  start shore=${a.shoreTiles} (min ${START_SHORE_MIN}) water=${(100 * a.waterShare).toFixed(1)}% (max ${Math.round(100 * START_WATER_MAX)}%)`
    + ` connected=${(100 * a.connectedLandShare).toFixed(1)}% (min ${Math.round(100 * START_CONNECTED_MIN)}%) straightEdge=${longestStraightEdge(m)}`);
  if (p === 'islands') lines.push(`  outer islands ${outerIslands(m).map((o) => `${o.size}t/gap${o.gap}/L${o.maxLevel}`).join(' ')}`);
  const v = hardRuleViolations(m, p);
  if (v.length) lines.push(`  VIOLATIONS: ${v.join('; ')}`);
  return lines.join('\n');
}

const args = process.argv.slice(2);
const roundAt = args.indexOf('--round');
const round = roundAt >= 0 ? args.splice(roundAt, 2)[1] : undefined;
const which = args[0] ?? 'all';
const presets: MapPresetId[] = which === 'all' ? [...PRESET_IDS] : [which as MapPresetId];
mkdirSync('.shots/history', { recursive: true });
for (const p of presets) {
  const seed = args[1] !== undefined ? Number(args[1]) : PRESETS[p].seed;
  const t0 = process.hrtime.bigint();
  const m = generate(seed, p);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const png = render(m);
  writeFileSync(`.shots/map-${p}.png`, png);
  if (round) writeFileSync(`.shots/history/t5-r${round}-${p}.png`, png);
  console.log(stats(p, seed, m, ms));
}
