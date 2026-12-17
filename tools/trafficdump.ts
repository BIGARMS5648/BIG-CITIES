// Top-down pictures of a traffic scenario, for judging the vehicle simulation by eye.
// Usage: npx tsx tools/trafficdump.ts <scenario> [--ticks N] [--every K] [--out dir] [--png N]
//          [--seed S] [--px P] [--focus x,z,r]
//   scenarios: straight, signal-queue, four-way, stop-signs, roundabout, oneway-pair, ramp-bridge,
//   grid-rush, bulldoze. Writes <out>/<scenario>-t<tick>.svg every K ticks (default 200) and turns
//   N of them (default 6, spread over the run) into PNGs with Playwright. Default out: .shots/traffic.
//   Prints trips started/arrived/failed/removed by an edit, trip times against free flow, the longest standstill and
//   flow() over time. --px sets pixels per tile (default 24); --focus draws only the tiles within r
//   of (x, z), for close-ups of one junction; --seed picks the scenario's trips (default 1).
//
// Picture: road tiles grey (junctions darker, bridges and ramps blue-grey), lane centre lines of
// every legal move, signal heads (green/red bar on each approach), reserved junction tiles outlined
// orange, vehicles as rectangles of their real length and width coloured by speed / free speed
// (red standing, yellow slow, green at free speed), with a white nose.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { VEHICLES } from '../src/content/vehicles';
import { FRAME_STRIDE, F_HEADING, F_ID, F_MODEL, F_X, F_Z } from '../src/sim/protocol';
import { GRAPH_TYPES } from '../src/sim/roads/graph';
import { Ctrl, type Dir } from '../src/sim/types';
import { lanePoint } from '../src/sim/traffic/lanes';
import { RC_RING, SPEED } from '../src/sim/traffic/roadCache';
import { ringPointInto } from '../src/sim/traffic/ringLanes';
import { frame, overlaps, summary } from '../src/sim/traffic/testSupport';
import { SCENARIOS, buildScenario, type Scenario, type ScenarioName } from '../src/sim/traffic/testScenarios';
import type { Traffic } from '../src/sim/traffic/vehicles';

let PX = 24; // pixels per tile

function arg(name: string, fallback: number): number;
function arg(name: string, fallback: string): string;
function arg(name: string, fallback: number | string): number | string {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || i + 1 >= process.argv.length) return fallback;
  return typeof fallback === 'number' ? Number(process.argv[i + 1]) : process.argv[i + 1];
}

/** Red (0) → yellow (0.5) → green (1). */
function speedColour(r: number): string {
  const c = Math.max(0, Math.min(1, r));
  const red = c < 0.5 ? 220 : Math.round(220 * (1 - (c - 0.5) * 2));
  const green = c < 0.5 ? Math.round(60 + 340 * c) : 200;
  return `rgb(${red},${green},40)`;
}

function svgOf(sc: Scenario): string {
  const t = sc.h.traffic, { x0, z0, x1, z1 } = sc.view;
  const W = (x1 - x0 + 1) * PX, H = (z1 - z0 + 1) * PX;
  const X = (x: number) => ((x - x0) * PX).toFixed(1), Z = (z: number) => ((z - z0) * PX).toFixed(1);
  const parts: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H + 24}" viewBox="0 0 ${W} ${H + 24}">`,
    `<rect width="${W}" height="${H + 24}" fill="#5f8f4e"/>`];
  const keys = [...t.world.roads.keys()].sort((a, b) => a - b);
  // Tiles (ground first, raised pieces over them).
  for (const pass of [0, 1]) {
    for (const key of keys) {
      const p = t.world.roads.get(key)!;
      if ((p.q > 0 || p.ramp !== 0 ? 1 : 0) !== pass) continue;
      const x = p.idx % 240, z = Math.floor(p.idx / 240);
      if (x < x0 || x > x1 || z < z0 || z > z1) continue;
      const s = t.graph.slot(key), jn = t.rc.isJunction(s);
      const fill = pass ? '#7d8aa0' : jn ? '#4a4a4a' : '#6a6a6a';
      parts.push(`<rect x="${X(x)}" y="${Z(z)}" width="${PX}" height="${PX}" fill="${fill}" stroke="#333" stroke-width="0.5"/>`);
    }
  }
  // Lane centre lines of every legal move.
  for (const key of keys) {
    const p = t.world.roads.get(key)!, s = t.graph.slot(key);
    const x = p.idx % 240, z = Math.floor(p.idx / 240);
    if (x < x0 || x > x1 || z < z0 || z > z1) continue;
    const lanes = GRAPH_TYPES[t.rc.type[s]] === 'oneway' ? 2 : 1;
    for (let hin = 0; hin < 4; hin++) {
      if (!((p.conn >> ((hin + 2) & 3)) & 1)) continue;
      for (let hout = 0; hout < 4; hout++) {
        if (!t.graph.canMove(s, hin as Dir, hout as Dir)) continue;
        for (let lane = 0; lane < lanes; lane++) {
          const r = t.rc.laneRange(s, hin);
          if (lane < r >> 1 || lane > (r & 1)) continue;
          const pts: string[] = [];
          const ring = (t.rc.flags[s] & RC_RING) !== 0, q4 = [0, 0, 0, 0];
          for (let k = 0; k <= 8; k++) {
            if (ring) ringPointInto(q4, 0, t.rc.centre[s], p.idx, 0, hin as Dir, hout as Dir, t.rc.offset(s, lane), k / 8);
            const q = ring ? q4 : lanePoint(p, hin as Dir, hout as Dir, lane, k / 8, t.rc.exitOffset(s, hout));
            pts.push(`${X(q[0])},${Z(q[2])}`);
          }
          parts.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="#d8d8c8" stroke-width="0.6" stroke-dasharray="2 2"/>`);
        }
      }
    }
  }
  // Signals and reserved junctions.
  for (const key of keys) {
    const p = t.world.roads.get(key)!, s = t.graph.slot(key);
    const x = p.idx % 240, z = Math.floor(p.idx / 240);
    if (x < x0 || x > x1 || z < z0 || z > z1 || !t.rc.isJunction(s)) continue;
    const ph = t.signalState(key);
    if (ph >= 0) {
      for (let side = 0; side < 4; side++) {
        if (!((p.conn >> side) & 1)) continue;
        const ns = side === 0 || side === 2, go = ph === (ns ? 0 : 1);
        const cx = x + 0.5 + (side === 1 ? 0.45 : side === 3 ? -0.45 : 0), cz = z + 0.5 + (side === 2 ? 0.45 : side === 0 ? -0.45 : 0);
        const w = ns ? 0.5 : 0.08, h = ns ? 0.08 : 0.5;
        parts.push(`<rect x="${X(cx - w / 2)}" y="${Z(cz - h / 2)}" width="${(w * PX).toFixed(1)}" height="${(h * PX).toFixed(1)}" fill="${go ? '#2ee05a' : '#e8322e'}"/>`);
      }
    } else if (p.ctrl === Ctrl.StopNS || p.ctrl === Ctrl.StopEW) {
      parts.push(`<text x="${X(x + 0.5)}" y="${Z(z + 0.62)}" font-size="8" fill="#fff" text-anchor="middle">${p.ctrl === Ctrl.StopNS ? 'S-NS' : 'S-EW'}</text>`);
    }
    if (t.jhN[s] > 0) parts.push(`<rect x="${X(x + 0.04)}" y="${Z(z + 0.04)}" width="${(0.92 * PX).toFixed(1)}" height="${(0.92 * PX).toFixed(1)}" fill="none" stroke="#ff9a1f" stroke-width="2"/>`);
  }
  // Vehicles.
  const f = frame(t), st = t.st;
  for (let o = 0; o < f.length; o += FRAME_STRIDE) {
    const x = f[o + F_X], z = f[o + F_Z], h = f[o + F_HEADING];
    if (x < x0 - 1 || x > x1 + 2 || z < z0 - 1 || z > z1 + 2) continue;
    const m = VEHICLES[f[o + F_MODEL]], i = st.indexOf(f[o + F_ID]);
    const free = SPEED[t.rc.type[st.slot[i]]] * st.speedF[i];
    const deg = (h * 180) / Math.PI;
    const L = m.length * PX, Wd = m.width * PX;
    parts.push(`<g transform="translate(${X(x)},${Z(z)}) rotate(${deg.toFixed(1)})">`
      + `<rect x="${(-Wd / 2).toFixed(1)}" y="${(-L / 2).toFixed(1)}" width="${Wd.toFixed(1)}" height="${L.toFixed(1)}" rx="1" fill="${speedColour(st.v[i] / free)}" stroke="#111" stroke-width="0.6"/>`
      + `<rect x="${(-Wd / 2 + 1).toFixed(1)}" y="${(-L / 2).toFixed(1)}" width="${(Wd - 2).toFixed(1)}" height="2" fill="#fff"/></g>`);
  }
  const s = sc.h.stats;
  parts.push(`<text x="6" y="${H + 17}" font-family="monospace" font-size="${Math.min(13, W / 45).toFixed(1)}" fill="#fff">${sc.name} tick ${t.tick} · vehicles ${t.count} · arrived ${s.arrived} · failed ${s.failed} · removed ${s.removed} · flow ${t.flow().toFixed(2)}</text>`);
  parts.push('</svg>');
  return parts.join('\n');
}

async function toPng(files: string[]): Promise<void> {
  if (!files.length) return;
  const { chromium } = createRequire(import.meta.url)('playwright') as typeof import('playwright');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const svgFile of files) {
      await page.goto(`file://${svgFile}`);
      const el = await page.$('svg');
      await (el ?? page).screenshot({ path: svgFile.replace(/\.svg$/, '.png') });
    }
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const name = process.argv[2] as ScenarioName;
  if (!name || !([...SCENARIOS, 'straight'] as string[]).includes(name)) {
    console.error(`usage: npx tsx tools/trafficdump.ts <${[...SCENARIOS, 'straight'].join('|')}> [--ticks N] [--every K] [--out dir] [--png N] [--seed S] [--px P] [--focus x,z,r]`);
    process.exit(2);
  }
  const sc = buildScenario(name, arg('seed', 1));
  PX = arg('px', 24);
  const focus = arg('focus', '').split(',').map(Number);
  if (focus.length === 3 && focus.every(Number.isFinite)) {
    const [fx, fz, r] = focus;
    sc.view = { x0: fx - r, z0: fz - r, x1: fx + r, z1: fz + r };
  }
  const tag = focus.length === 3 ? `-f${focus.join('_')}` : '';
  const ticks = arg('ticks', sc.ticks), every = arg('every', 200), pngs = arg('png', 6);
  const out = resolve(arg('out', '.shots/traffic'));
  mkdirSync(out, { recursive: true });
  let overlapTicks = 0, firstOverlap = '';
  sc.h.check = (t: Traffic) => {
    const o = overlaps(t);
    if (o.length) { overlapTicks++; if (!firstOverlap) firstOverlap = `tick ${t.tick}: ${o[0]}`; }
  };
  const svgs: string[] = [];
  const write = () => {
    const file = `${out}/${name}${tag}-t${String(sc.h.traffic.tick).padStart(5, '0')}.svg`;
    writeFileSync(file, svgOf(sc));
    svgs.push(file);
  };
  let n = 0;
  for (; n < ticks; n++) {
    for (const e of sc.events) if (e.tick === n) e.run(sc);
    sc.h.tick();
    if (n > 0 && n % every === 0) write();
    if (n > 20 && sc.h.pending === 0 && sc.h.traffic.count === 0) { n++; break; }
  }
  write();
  const pick = pngs >= svgs.length ? svgs : Array.from({ length: pngs }, (_, k) => svgs[Math.round((k * (svgs.length - 1)) / Math.max(1, pngs - 1))]);
  await toPng([...new Set(pick)]);
  let stuck = 0;
  for (let i = 0; i < sc.h.traffic.st.hwm; i++) if (sc.h.traffic.st.alive[i] && sc.h.traffic.st.wait[i] > 600) stuck++;
  console.log(`${name}: ${n} ticks | ${summary(sc.h.stats)}`);
  console.log(`  left on the road ${sc.h.traffic.count}, still queued ${sc.h.pending}, standing > 600 ticks ${stuck}, overlap ticks ${overlapTicks}${firstOverlap ? ` (${firstOverlap})` : ''}`);
  console.log(`  ${svgs.length} SVG frames, ${new Set(pick).size} PNG in ${out}`);
}

void main();
