// The route line: the vehicle's remaining path as a ribbon on the carriageway, trimmed behind the vehicle.
import { type Mesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ROUTE_LINE } from '../../content/palette';
import { ROADS } from '../../content/roads';
import { DX, DZ, Q_H, roadKey, tileIdx, type RoadTypeId } from '../../sim/types';
import { layRoad } from '../../sim/roads/testNetwork';
import { testWorld } from '../../sim/roads/testWorld';
import type { VehicleInfo } from '../../sim/traffic/types';
import { roadSurfaceY } from './roadPlacements';
import { RouteLine, routePoints } from './routeLine';

const SURF = roadSurfaceY(0);
const key = (x: number, z: number, q = 0) => roadKey(tileIdx(x, z), q);
const keys = (cells: [number, number][]) => cells.map(([x, z]) => key(x, z));

function info(path: number[], x: number, y: number, z: number, heading: number): VehicleInfo {
  return { id: 1, kind: 'car', model: 0, purpose: 'debug', origin: 0, dest: 0, x, y, z, heading, speed: 1, waiting: false, path };
}

function map() {
  return testWorld('', { owned: Array.from({ length: 25 }, (_, i) => i) }).w;
}
const triples = (a: Float32Array) => Array.from({ length: a.length / 3 }, (_, i) => [a[3 * i], a[3 * i + 1], a[3 * i + 2]]);
const lane = (t: RoadTypeId) => ROADS[t].laneOffsets[0];

describe('routePoints', () => {
  it('runs from the vehicle along its lane to the middle of the last tile of the path', () => {
    const w = map();
    layRoad(w, 'street', 100, 110, 110, 110);
    const path = keys([[102, 110], [103, 110], [104, 110], [105, 110]]);
    const pts = triples(routePoints(w, info(path, 102.4, 0, 110.5 + lane('street'), Math.PI / 2)));
    expect(pts[0][0]).toBeCloseTo(102.4, 5);
    // East-bound traffic drives on the south side (right of the heading).
    for (const p of pts) expect(p[2]).toBeCloseTo(110.5 + lane('street'), 4);
    expect(pts.at(-1)![0]).toBeCloseTo(105.5, 4);
    for (let i = 1; i < pts.length; i++) expect(pts[i][0]).toBeGreaterThan(pts[i - 1][0] - 1e-6);
  });

  it('lies on the carriageway, lifted a little above it', () => {
    const w = map();
    layRoad(w, 'street', 100, 110, 110, 110);
    const pts = triples(routePoints(w, info(keys([[102, 110], [103, 110]]), 102.5, 0, 110.5, Math.PI / 2)));
    for (const p of pts) {
      expect(p[1]).toBeGreaterThan(SURF);
      expect(p[1]).toBeCloseTo(SURF + ROUTE_LINE.lift, 3);
    }
  });

  it('turns through a curve without cutting the corner of the junction tile', () => {
    const w = map();
    layRoad(w, 'street', 100, 110, 110, 110);
    layRoad(w, 'street', 106, 110, 106, 120);
    // East along z = 110, right turn at x = 106 to the south.
    const path = keys([[104, 110], [105, 110], [106, 110], [106, 111], [106, 112]]);
    const pts = triples(routePoints(w, info(path, 104.5, 0, 110.5 + lane('street'), Math.PI / 2)));
    const turn = pts.filter((p) => p[0] > 106 && p[0] < 107 && p[2] > 110 && p[2] < 111);
    expect(turn.length).toBeGreaterThanOrEqual(4); // sampled along an arc
    // Right turn from the east-bound lane: a quarter circle of radius 0.5 − lane about the tile's SW corner... (106, 111)
    const r = 0.5 - lane('street');
    for (const p of turn) expect(Math.hypot(p[0] - 106, p[2] - 111)).toBeCloseTo(r, 3);
    expect(pts.at(-1)![2]).toBeGreaterThan(112);
  });

  it('rises along a ramp with the piece’s structural height', () => {
    const w = map();
    // Hand-made ramp piece: climbs eastwards one q step.
    layRoad(w, 'street', 100, 110, 110, 110);
    const k = key(104, 110);
    const piece = w.roads.get(k)!;
    w.roads.set(k, { ...piece, ramp: 1, rampDir: 1 });
    const pts = triples(routePoints(w, info(keys([[104, 110]]), 104.0, 0, 110.5 + lane('street'), Math.PI / 2)));
    expect(pts.length).toBeGreaterThanOrEqual(2);
    expect(pts[0][1]).toBeCloseTo(SURF + ROUTE_LINE.lift, 3);
    expect(pts.at(-1)![1]).toBeGreaterThan(SURF + 0.1 * Q_H);
  });

  it('stops at a gap in the path (a piece that was removed) instead of drawing across it', () => {
    const w = map();
    layRoad(w, 'street', 100, 110, 110, 110);
    const path = [...keys([[102, 110], [103, 110]]), key(50, 50), ...keys([[104, 110]])];
    const pts = triples(routePoints(w, info(path, 102.5, 0, 110.65, Math.PI / 2)));
    expect(pts.at(-1)![0]).toBeLessThan(104);
  });

  it('is empty for an empty path', () => {
    expect(routePoints(map(), info([], 1, 0, 1, 0)).length).toBe(0);
  });

  it('uses the world’s own directions (a west-bound vehicle uses the other lane)', () => {
    const w = map();
    layRoad(w, 'street', 100, 110, 110, 110);
    const pts = triples(routePoints(w, info(keys([[105, 110], [104, 110]]), 105.5, 0, 110.5 - lane('street'), -Math.PI / 2)));
    for (const p of pts) expect(p[2]).toBeCloseTo(110.5 - lane('street'), 4);
    expect(DX[3]).toBe(-1);
    expect(DZ[3]).toBe(0);
  });
});

describe('RouteLine', () => {
  const setup = () => {
    const w = map();
    layRoad(w, 'street', 100, 110, 120, 110);
    const line = new RouteLine(w);
    const path = keys(Array.from({ length: 12 }, (_, i) => [102 + i, 110] as [number, number]));
    return { w, line, path };
  };
  const mesh = (l: RouteLine) => l.object as Mesh;

  it('is hidden until a route is set, and again after clear()', () => {
    const { line, path } = setup();
    expect(line.object.visible).toBe(false);
    line.set(info(path, 102.5, 0, 110.65, Math.PI / 2));
    expect(line.object.visible).toBe(true);
    expect(mesh(line).geometry.getAttribute('position').count).toBeGreaterThan(8);
    line.clear();
    expect(line.object.visible).toBe(false);
  });

  it('faces up: every triangle is counter-clockwise seen from above (the material culls back faces)', () => {
    for (const heading of [Math.PI / 2, -Math.PI / 2]) {
      const { line, path } = setup();
      line.set(heading > 0 ? info(path, 102.5, 0, 110.65, heading) : info([...path].reverse(), 113.5, 0, 110.35, heading));
      const g = mesh(line).geometry;
      const pos = g.getAttribute('position'), idx = g.getIndex()!;
      expect(idx.count).toBeGreaterThan(0);
      const p = (i: number) => new Vector3().fromBufferAttribute(pos, idx.getX(i));
      for (let t = 0; t < idx.count; t += 3) {
        const a = p(t), b = p(t + 1), c = p(t + 2);
        const n = b.clone().sub(a).cross(c.clone().sub(a));
        expect(n.y).toBeGreaterThan(0);
      }
    }
  });

  it('draws a ribbon of the configured width on the road', () => {
    const { line, path } = setup();
    line.set(info(path, 102.5, 0, 110.65, Math.PI / 2));
    const pos = mesh(line).geometry.getAttribute('position');
    // Vertices come in left/right pairs across the line.
    const a = new Vector3().fromBufferAttribute(pos, 0), b = new Vector3().fromBufferAttribute(pos, 1);
    expect(a.distanceTo(b)).toBeGreaterThan(0.04);
    expect(a.distanceTo(b)).toBeLessThan(0.12);
    expect(a.y).toBeCloseTo(b.y, 6);
  });

  it('hides the part behind the vehicle: progress follows the vehicle and never goes back', () => {
    const { line, path } = setup();
    line.set(info(path, 102.5, 0, 110.65, Math.PI / 2));
    expect(line.progress).toBeCloseTo(0, 3);
    line.update(0.016, new Vector3(105.0, SURF, 110.65));
    expect(line.progress).toBeCloseTo(2.5, 2);
    line.update(0.016, new Vector3(104.0, SURF, 110.65)); // jitter backwards: stays
    expect(line.progress).toBeCloseTo(2.5, 2);
    line.update(0.016, new Vector3(107.5, SURF, 110.65));
    expect(line.progress).toBeCloseTo(5.0, 2);
  });

  it('hands the cut to the shader: the uS uniform follows the progress', () => {
    const { line, path } = setup();
    line.set(info(path, 102.5, 0, 110.65, Math.PI / 2));
    const shader = {
      uniforms: {} as Record<string, { value: number }>,
      vertexShader: '#include <common>\n#include <begin_vertex>',
      fragmentShader: '#include <common>\n#include <color_fragment>',
    };
    (mesh(line).material as unknown as { onBeforeCompile: (s: unknown) => void }).onBeforeCompile(shader);
    expect(shader.fragmentShader).toContain('discard');
    line.update(0.016, new Vector3(106.5, SURF, 110.65));
    expect(shader.uniforms.uS.value).toBeCloseTo(4, 2);
  });

  it('ignores a vehicle that is nowhere near the line', () => {
    const { line, path } = setup();
    line.set(info(path, 102.5, 0, 110.65, Math.PI / 2));
    line.update(0.016, new Vector3(105, SURF, 130));
    expect(line.progress).toBeCloseTo(0, 3);
    line.update(0.016, null);
    expect(line.progress).toBeCloseTo(0, 3);
  });

  it('a new route starts over (progress 0) and a fresh route behind the vehicle does not hide the part ahead', () => {
    const { line, path } = setup();
    line.set(info(path, 102.5, 0, 110.65, Math.PI / 2));
    line.update(0.016, new Vector3(108, SURF, 110.65));
    line.set(info(path.slice(5), 107.5, 0, 110.65, Math.PI / 2));
    expect(line.progress).toBeCloseTo(0, 3);
    line.update(0.016, new Vector3(108, SURF, 110.65));
    expect(line.progress).toBeCloseTo(0.5, 2);
  });

  it('frees its GPU resources', () => {
    const { line } = setup();
    expect(() => line.dispose()).not.toThrow();
  });
});
