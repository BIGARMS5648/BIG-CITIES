// The route line: the vehicle's remaining path as a ribbon on the carriageway, trimmed behind the vehicle.
import { type Mesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ROUTE_LINE } from '../../content/palette';
import { roadKey, tileIdx, tileX } from '../../sim/types';
import type { VehicleInfo } from '../../sim/traffic/types';
import { roadSurfaceY } from './roadPlacements';
import { RouteLine, routePoints } from './routeLine';

const SURF = roadSurfaceY(0);

/** A straight route along z from (x, z) to the middle of the last path tile (the path runs east or west along one row). */
function info(path: number[], x: number, y: number, z: number, heading: number): VehicleInfo {
  const last = tileX(path[path.length - 1] & 0xffff) + 0.5, dir = Math.sign(last - x) || 1;
  const route: number[] = [];
  for (let px = x; dir > 0 ? px < last : px > last; px += dir) route.push(px, y, z);
  route.push(last, y, z);
  return { id: 1, kind: 'car', model: 0, purpose: 'debug', origin: 0, dest: 0, x, y, z, heading, speed: 1, waiting: false, path, route };
}
const key = (x: number, z: number, q = 0) => roadKey(tileIdx(x, z), q);
const keys = (cells: [number, number][]) => cells.map(([x, z]) => key(x, z));

describe('routePoints', () => {
  it('lifts the simulation’s route onto the carriageway', () => {
    const pts = routePoints({ route: [1, 0, 2, 3, 0.5, 4] });
    expect(Array.from(pts)).toEqual([1, SURF + ROUTE_LINE.lift, 2, 3, 0.5 + SURF + ROUTE_LINE.lift, 4].map((v) => Math.fround(v)));
  });
  it('is empty for no route and ignores a partial triple', () => {
    expect(routePoints({ route: [] }).length).toBe(0);
    expect(routePoints({ route: [1, 2, 3, 4] }).length).toBe(3);
  });
});

describe('RouteLine', () => {
  const setup = () => {
    const line = new RouteLine();
    const path = keys(Array.from({ length: 12 }, (_, i) => [102 + i, 110] as [number, number]));
    return { line, path };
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
