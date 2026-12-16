// Field → stepped terrace levels. Levels are first solved on a 2x2-block grid, where 1-tile
// slivers cannot exist, then the block edges are refined tile by tile under local rule checks.
import { MAX_LEVEL } from '../types';
import * as T from '../types';

// Module-local copies of hot constants: some loaders turn imported bindings into getter
// calls, which is far too slow inside per-tile loops.
const { MAP_H, MAP_W } = T;

const CW = MAP_W / 2, CH = MAP_H / 2, CN = CW * CH;
const BIG = 1000;
const DX8 = [1, 1, 0, -1, -1, -1, 0, 1];
const DZ8 = [0, 1, 1, 1, 0, -1, -1, -1];

/** In-place min-plus chessboard envelope: a[i] = min_j (a[j] + d8(i, j)). */
function minEnvelope(a: Int16Array, w: number, h: number): void {
  for (let changed = true; changed;) {
    changed = false;
    for (let z = 0; z < h; z++) {
      for (let x = 0; x < w; x++) {
        const i = z * w + x;
        let v = a[i];
        if (x > 0) v = Math.min(v, a[i - 1] + 1);
        if (z > 0) {
          v = Math.min(v, a[i - w] + 1);
          if (x > 0) v = Math.min(v, a[i - w - 1] + 1);
          if (x < w - 1) v = Math.min(v, a[i - w + 1] + 1);
        }
        if (v !== a[i]) { a[i] = v; changed = true; }
      }
    }
    for (let z = h - 1; z >= 0; z--) {
      for (let x = w - 1; x >= 0; x--) {
        const i = z * w + x;
        let v = a[i];
        if (x < w - 1) v = Math.min(v, a[i + 1] + 1);
        if (z < h - 1) {
          v = Math.min(v, a[i + w] + 1);
          if (x < w - 1) v = Math.min(v, a[i + w + 1] + 1);
          if (x > 0) v = Math.min(v, a[i + w - 1] + 1);
        }
        if (v !== a[i]) { a[i] = v; changed = true; }
      }
    }
  }
}

/**
 * Makes 8-neighbour differences ≤ 1 by lowering only, never moving a locked cell
 * (`lock[i] >= 0`). Locks must themselves be 1-Lipschitz in chessboard distance.
 */
export function enforceSteps(lv: Int16Array, lock: Int16Array, w: number, h: number): void {
  const n = w * h;
  const hi = new Int16Array(n), lo = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    hi[i] = lock[i] >= 0 ? lock[i] : BIG;
    lo[i] = lock[i] >= 0 ? -lock[i] : BIG;
  }
  minEnvelope(hi, w, h);
  minEnvelope(lo, w, h); // lo holds -(max envelope of the locks)
  for (let i = 0; i < n; i++) {
    const floor = Math.max(0, -lo[i]);
    lv[i] = Math.min(Math.max(lv[i], floor), hi[i]);
  }
  minEnvelope(lv, w, h);
}

/** 3x3 mode filter; ties keep the current value. Locked cells are left alone. */
function modeFilter(lv: Int16Array, lock: Int16Array): void {
  const src = lv.slice();
  const count = new Int32Array(MAX_LEVEL + 1);
  for (let z = 0; z < CH; z++) {
    for (let x = 0; x < CW; x++) {
      const i = z * CW + x;
      if (lock[i] >= 0) continue;
      count.fill(0);
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, nz = z + dz;
          if (nx < 0 || nz < 0 || nx >= CW || nz >= CH) continue;
          count[src[nz * CW + nx]]++;
        }
      }
      let best = src[i];
      for (let l = 0; l <= MAX_LEVEL; l++) if (count[l] > count[best]) best = l;
      lv[i] = best;
    }
  }
}

/** Regions (4-connected, equal level) smaller than `minCells` take their most common neighbour level. */
function mergeSmallRegions(lv: Int16Array, lock: Int16Array, minCells: number): void {
  const region = new Int32Array(CN).fill(-1);
  const stack = new Int32Array(CN);
  const cells = new Int32Array(CN);
  const count = new Int32Array(MAX_LEVEL + 1);
  let id = 0;
  for (let s = 0; s < CN; s++) {
    if (region[s] >= 0) continue;
    const level = lv[s];
    let top = 0, size = 0, locked = false;
    stack[top++] = s;
    region[s] = id;
    while (top > 0) {
      const i = stack[--top];
      cells[size++] = i;
      if (lock[i] >= 0) locked = true;
      const x = i % CW, z = (i / CW) | 0;
      for (let d = 0; d < 8; d += 2) {
        const nx = x + DX8[d], nz = z + DZ8[d];
        if (nx < 0 || nz < 0 || nx >= CW || nz >= CH) continue;
        const j = nz * CW + nx;
        if (region[j] < 0 && lv[j] === level) { region[j] = id; stack[top++] = j; }
      }
    }
    id++;
    if (size >= minCells || locked) continue;
    count.fill(0);
    for (let k = 0; k < size; k++) {
      const i = cells[k], x = i % CW, z = (i / CW) | 0;
      for (let d = 0; d < 8; d += 2) {
        const nx = x + DX8[d], nz = z + DZ8[d];
        if (nx < 0 || nz < 0 || nx >= CW || nz >= CH) continue;
        const l = lv[nz * CW + nx];
        if (l !== level) count[l]++;
      }
    }
    let best = -1;
    for (let l = 0; l <= MAX_LEVEL; l++) if (count[l] > 0 && (best < 0 || count[l] > count[best])) best = l;
    if (best >= 0) for (let k = 0; k < size; k++) lv[cells[k]] = best;
  }
}

/** Would setting tile i to `v` keep the step and no-sliver rules around it? */
function changeIsValid(height: Uint8Array, i: number, v: number): boolean {
  const x = i % MAP_W, z = (i / MAP_W) | 0;
  for (let k = 0; k < 8; k++) {
    const nx = x + DX8[k], nz = z + DZ8[k];
    if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
    if (Math.abs(height[nz * MAP_W + nx] - v) > 1) return false;
  }
  const old = height[i];
  height[i] = v;
  let ok = !isSliver(height, x, z);
  for (let k = 0; ok && k < 8; k += 2) {
    const nx = x + DX8[k], nz = z + DZ8[k];
    if (nx >= 0 && nz >= 0 && nx < MAP_W && nz < MAP_H && isSliver(height, nx, nz)) ok = false;
  }
  height[i] = old;
  return ok;
}

function isSliver(height: Uint8Array, x: number, z: number): boolean {
  const i = z * MAP_W + x, h = height[i];
  if (x > 0 && x < MAP_W - 1) {
    const w = height[i - 1], e = height[i + 1];
    if ((w > h && e > h) || (w < h && e < h)) return true;
  }
  if (z > 0 && z < MAP_H - 1) {
    const n = height[i - MAP_W], s = height[i + MAP_W];
    if ((n > h && s > h) || (n < h && s < h)) return true;
  }
  return false;
}

/**
 * Quantises a level-unit field into terrace heights that satisfy the step and no-sliver
 * rules. `lock[i] >= 0` pins a tile (the corridor strip); every 2x2 block that holds a locked
 * tile takes that level. `minRegionCells` is in blocks (4 tiles each).
 */
export function terraceField(field: Float32Array, lock: Int16Array, minRegionCells = 10): Uint8Array {
  const lv = new Int16Array(CN);
  const clock = new Int16Array(CN).fill(-1);
  for (let cz = 0; cz < CH; cz++) {
    for (let cx = 0; cx < CW; cx++) {
      const i = 2 * cz * MAP_W + 2 * cx;
      const mean = (field[i] + field[i + 1] + field[i + MAP_W] + field[i + MAP_W + 1]) / 4;
      const c = cz * CW + cx;
      lv[c] = Math.min(MAX_LEVEL, Math.max(0, Math.floor(mean)));
      for (const t of [i, i + 1, i + MAP_W, i + MAP_W + 1]) if (lock[t] >= 0) clock[c] = lock[t];
    }
  }
  for (let c = 0; c < CN; c++) if (clock[c] >= 0) lv[c] = clock[c];
  modeFilter(lv, clock);
  modeFilter(lv, clock);
  for (let round = 0; round < 3; round++) {
    mergeSmallRegions(lv, clock, minRegionCells);
    enforceSteps(lv, clock, CW, CH);
  }

  const height = new Uint8Array(MAP_W * MAP_H);
  for (let z = 0; z < MAP_H; z++) {
    for (let x = 0; x < MAP_W; x++) height[z * MAP_W + x] = lv[(z >> 1) * CW + (x >> 1)];
  }
  refineEdges(height, field, lock);
  return height;
}

/**
 * Moves block edges one tile toward the field's own level boundaries and rounds staircase
 * corners. A tile changes only when it joins a level already present around it and the
 * change keeps both rules locally — so the global invariant is preserved.
 */
function refineEdges(height: Uint8Array, field: Float32Array, lock: Int16Array): void {
  const n = MAP_W * MAP_H;
  for (let pass = 0; pass < 4; pass++) {
    const forward = pass % 2 === 0;
    for (let k = 0; k < n; k++) {
      const i = forward ? k : n - 1 - k;
      if (lock[i] >= 0) continue;
      const x = i % MAP_W, z = (i / MAP_W) | 0;
      const cur = height[i];
      const target = Math.min(MAX_LEVEL, Math.max(0, Math.floor(field[i])));
      let up = 0, down = 0;
      for (let d = 0; d < 8; d++) {
        const nx = x + DX8[d], nz = z + DZ8[d];
        if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
        const l = height[nz * MAP_W + nx];
        if (l === cur + 1) up++;
        else if (l === cur - 1) down++;
      }
      // Field-guided moves need some support; shape-only corner rounding needs a clear majority.
      let v = cur;
      if (target > cur && up >= 3) v = cur + 1;
      else if (target < cur && down >= 3) v = cur - 1;
      else if (up >= 5) v = cur + 1;
      else if (down >= 5) v = cur - 1;
      if (v !== cur && changeIsValid(height, i, v)) height[i] = v;
    }
  }
}

/**
 * Breaks every straight terrace edge longer than `maxRun` tiles with a short bump: a few tiles
 * of the lower side raised to the upper level (or the upper side lowered), so the edge steps
 * one tile sideways for a while. A bump is kept only if the step and sliver rules still hold
 * around it; `frozen` tiles never change. Deterministic, no randomness.
 */
export function breakStraightEdges(height: Uint8Array, frozen: Uint8Array, maxRun: number): void {
  const patch: number[] = [];
  const old: number[] = [];
  const valid = (): boolean => {
    for (const t of patch) {
      const x = t % MAP_W, z = (t / MAP_W) | 0;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, nz = z + dz;
          if (nx < 0 || nz < 0 || nx >= MAP_W || nz >= MAP_H) continue;
          const n = nz * MAP_W + nx;
          if (Math.abs(height[n] - height[t]) > 1) return false;
          if (isSliver(height, nx, nz)) return false;
        }
      }
    }
    return true;
  };
  /** Tries a bump of `len` tiles from `s` on the run's lower (raise) or upper (lower) side. */
  const tryBump = (horizontal: boolean, a: number, s: number, len: number, key: number, raise: boolean): boolean => {
    patch.length = 0; old.length = 0;
    for (let b = s; b < s + len; b++) {
      const i = horizontal ? b + a * MAP_W : a + b * MAP_W;
      const j = horizontal ? i + MAP_W : i + 1;
      // key > 0: i is the upper tile.
      const t = raise === key > 0 ? j : i;
      if (frozen[t]) return false;
      patch.push(t);
    }
    for (const t of patch) { old.push(height[t]); height[t] = raise ? height[t] + 1 : height[t] - 1; }
    if (patch.every((t) => height[t] <= MAX_LEVEL) && valid()) return true;
    patch.forEach((t, k) => { height[t] = old[k]; });
    return false;
  };
  const fix = (horizontal: boolean, a: number, b0: number, run: number, key: number): boolean => {
    const firstLen = 3 + ((a * 7 + b0) % 3);
    for (const off of [0, -3, 3, -5, 5, -7, 7]) {
      for (const len of [firstLen, 3, 4]) {
        const s = b0 + ((run - len) >> 1) + off;
        if (s < b0 + 2 || s + len > b0 + run - 2) continue;
        // Alternate which side bulges so a long edge wiggles both ways.
        const first = ((a + b0 + off) & 1) === 0;
        if (tryBump(horizontal, a, s, len, key, first) || tryBump(horizontal, a, s, len, key, !first)) return true;
      }
    }
    return false;
  };
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const horizontal of [true, false]) {
      const lines = horizontal ? MAP_H - 1 : MAP_W - 1, span = horizontal ? MAP_W : MAP_H;
      for (let a = 0; a < lines; a++) {
        let run = 0, prev = 0;
        for (let b = 0; b <= span; b++) {
          let key = 0;
          if (b < span) {
            const i = horizontal ? b + a * MAP_W : a + b * MAP_W;
            key = height[i] - height[horizontal ? i + MAP_W : i + 1];
          }
          if (key !== 0 && key === prev) { run++; continue; }
          if (run > maxRun && fix(horizontal, a, b - run, run, prev)) changed = true;
          run = key !== 0 ? 1 : 0;
          prev = key;
        }
      }
    }
    if (!changed) break;
  }
}
