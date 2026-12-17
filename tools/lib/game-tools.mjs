// Page helpers for driving the game's tools with real mouse input (tools/game-check.mjs): find tiles
// on screen, find road runs the simulation accepts, drag between tiles. Everything is read from the
// running game (window.__game): no map coordinates are hard-coded.

/** Client position of the centre of tile (x, z)'s top, or null when another tile is in front of it / it is off screen. */
export function tileOnScreen(page, x, z) {
  return page.evaluate(([x, z]) => {
    const g = window.__game, r = g.renderer, w = g.world;
    const canvas = r.gl.domElement, rect = canvas.getBoundingClientRect();
    const V = r.view.position.constructor;
    const v = new V(x + 0.5, w.height[z * 240 + x] * 0.5, z + 0.5).project(r.view);
    if (Math.abs(v.x) > 0.95 || Math.abs(v.y) > 0.95 || v.z > 1) return null;
    const cx = rect.left + ((v.x + 1) / 2) * rect.width, cy = rect.top + ((1 - v.y) / 2) * rect.height;
    const hit = r.pickTile(cx, cy);
    return hit && hit.x === x && hit.z === z ? { x: cx, y: cy } : null;
  }, [x, z]);
}

/**
 * Straight runs of `len` tiles (east-west and north-south), judged by the simulation's own roadPlan
 * query, nearest to the screen centre first; every tile of a run is visible and picks as itself.
 * `filter`: 'any' (a new road on dry open ground), 'bridge' (a new road over water), 'refused', or
 * 'partial' (refused, with tiles that pass and tiles that fail). Each run carries its plan's tiles
 * ({ x, z, q, valid }, from `from` to `to`).
 * Runs keep 2 tiles away from the ends in `avoid` and from each other. `mode`: the road's height mode
 * ('auto', or 'elevated' for a run one level up).
 */
export async function findRuns(page, { len = 8, type = 'street', count = 1, filter = 'any', within = 30, avoid = [], mode = 'auto' } = {}) {
  return page.evaluate(async ({ len, type, count, filter, within, avoid, mode }) => {
    const g = window.__game, r = g.renderer, w = g.world;
    const canvas = r.gl.domElement, rect = canvas.getBoundingClientRect();
    const centre = r.pickTile(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!centre) return [];
    const V = r.view.position.constructor;
    const visible = (x, z) => {
      const v = new V(x + 0.5, w.height[z * 240 + x] * 0.5, z + 0.5).project(r.view);
      if (Math.abs(v.x) > 0.9 || Math.abs(v.y) > 0.9 || v.z > 1) return false;
      const hit = r.pickTile(rect.left + ((v.x + 1) / 2) * rect.width, rect.top + ((1 - v.y) / 2) * rect.height);
      return !!hit && hit.x === x && hit.z === z;
    };
    const taken = (x, z) => avoid.some(([ax, az]) => Math.abs(ax - x) <= 2 && Math.abs(az - z) <= 2);
    const cands = [];
    for (let dz = -within; dz <= within; dz++)
      for (let dx = -within; dx <= within; dx++) {
        const x = centre.x + dx, z = centre.z + dz;
        for (const [sx, sz] of [[1, 0], [0, 1]]) cands.push({ x, z, sx, sz, d: Math.hypot(dx + (sx * len) / 2, dz + (sz * len) / 2) });
      }
    cands.sort((a, b) => a.d - b.d);
    const out = [];
    for (const c of cands) {
      if (out.length >= count) break;
      const x1 = c.x + c.sx * (len - 1), z1 = c.z + c.sz * (len - 1);
      if (c.x < 1 || c.z < 1 || x1 > 238 || z1 > 238) continue;
      let ok = true;
      for (let i = 0; i < len && ok; i++) if (taken(c.x + c.sx * i, c.z + c.sz * i) || !visible(c.x + c.sx * i, c.z + c.sz * i)) ok = false;
      if (!ok) continue;
      const plan = await g.host.query({ q: 'roadPlan', type, from: c.z * 240 + c.x, to: z1 * 240 + x1, mode });
      // any: a new road on open ground; bridge: one that crosses at least two water tiles; refused: any plan the simulation refuses.
      const wet = plan.tiles.filter((t) => w.water[t.idx] !== 0).length;
      const fresh = plan.tiles.every((t) => t.cost > 0);
      const passing = plan.tiles.filter((t) => t.valid).length;
      const want = filter === 'any' ? plan.ok && fresh && wet === 0
        : filter === 'bridge' ? plan.ok && fresh && wet >= 2
        : filter === 'refused' ? !plan.ok
        : filter === 'partial' ? !plan.ok && passing >= 2 && passing < plan.tiles.length
        : false;
      if (!want) continue;
      const tiles = plan.tiles.map((t) => ({ x: t.idx % 240, z: Math.floor(t.idx / 240), q: t.q, valid: t.valid }));
      out.push({ from: [c.x, c.z], to: [x1, z1], ok: plan.ok, reason: plan.reason ?? null, cost: plan.cost, tiles: plan.tiles.length, plan: tiles });
      avoid = [...avoid, [c.x, c.z], [x1, z1]];
    }
    return out;
  }, { len, type, count, filter, within, avoid, mode });
}

/** Presses the left button on tile `a`, moves to `b` in `steps` and (unless `release` is false) releases there. */
export async function dragTiles(page, a, b, { steps = 8, release = true } = {}) {
  const pa = await tileOnScreen(page, ...a), pb = await tileOnScreen(page, ...b);
  if (!pa || !pb) throw new Error(`drag: tile ${pa ? b : a} is not on screen`);
  await page.mouse.move(pa.x, pa.y);
  await page.mouse.down();
  await page.mouse.move(pb.x, pb.y, { steps });
  if (release) await page.mouse.up();
  return { pa, pb };
}

/** Client position of world point (x, y, z), or null off screen (no pick: a point on a road above the ground, a marker). */
export function pointOnScreen(page, x, y, z) {
  return page.evaluate(([x, y, z]) => {
    const r = window.__game.renderer, rect = r.gl.domElement.getBoundingClientRect();
    const v = new r.view.position.constructor(x, y, z).project(r.view);
    if (Math.abs(v.x) > 0.95 || Math.abs(v.y) > 0.95 || v.z > 1) return null;
    return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
  }, [x, y, z]);
}

/**
 * What the road previews show in style `tint` ('ok', 'bad', 'fail', 'deny', 'remove', 'under'): { id, x, y, z }
 * per instance, and `slab`, the model id of the tile slabs (GhostLayer.addTile).
 */
export const ghostShown = (page, tint) =>
  page.evaluate((tint) => {
    const g = window.__game.renderer.layers.find((l) => l.object?.children?.some((c) => c.name === 'road-ghost-ok'));
    if (!g) throw new Error('no road preview layer');
    return { slab: g.models().at(-1), shown: g.shown(tint).map((p) => ({ id: p.id, x: p.x, y: p.y, z: p.z })) };
  }, tint);

/** Waits for `n` animation frames in the page. */
export const frames = (page, n = 2) =>
  page.evaluate((n) => new Promise((res) => { const f = (k) => (k <= 0 ? res() : requestAnimationFrame(() => f(k - 1))); f(n); }), n);

/** The pieces on tile (x, z) of the mirror World: [{ key, q, ctrl, type }]. */
export const piecesAt = (page, x, z) =>
  page.evaluate(([x, z]) => {
    const out = [];
    for (const [key, p] of window.__game.world.roads) if (p.idx === z * 240 + x) out.push({ key, q: p.q, ctrl: p.ctrl, type: p.type });
    return out;
  }, [x, z]);

/**
 * Counts, per frame, which of the road batches three actually drew (onBeforeRender runs only for objects
 * that pass culling): window.__drawn[name]. Reset with resetDrawn().
 */
export const countDraws = (page) =>
  page.evaluate(() => {
    const names = ['roads', 'road-props', 'road-ghost-ok', 'road-ghost-bad', 'road-ghost-fail', 'road-ghost-deny', 'road-ghost-remove', 'road-ghost-under'];
    window.__drawn = Object.fromEntries(names.map((n) => [n, 0]));
    for (const n of names) {
      const o = window.__game.renderer.scene.getObjectByName(n);
      if (!o) throw new Error(`no object named ${n} in the scene`);
      const own = o.onBeforeRender.bind(o);
      o.onBeforeRender = (...a) => {
        window.__drawn[n]++;
        own(...a);
      };
    }
  });
export const resetDrawn = (page) => page.evaluate(() => { for (const k of Object.keys(window.__drawn)) window.__drawn[k] = 0; });
export const drawn = (page) => page.evaluate(() => ({ ...window.__drawn }));

/**
 * A roundabout centre the simulation accepts (its own preview of the `place` command), nearest to the
 * screen centre, with all nine tiles on screen and 3 tiles clear of every tile in `avoid`.
 */
export const findRoundabout = (page, avoid = []) =>
  page.evaluate(async (avoid) => {
    const g = window.__game, r = g.renderer, w = g.world;
    const rect = r.gl.domElement.getBoundingClientRect();
    const centre = r.pickTile(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!centre) return null;
    const V = r.view.position.constructor;
    const visible = (x, z) => {
      const v = new V(x + 0.5, w.height[z * 240 + x] * 0.5, z + 0.5).project(r.view);
      if (Math.abs(v.x) > 0.9 || Math.abs(v.y) > 0.9 || v.z > 1) return false;
      const hit = r.pickTile(rect.left + ((v.x + 1) / 2) * rect.width, rect.top + ((1 - v.y) / 2) * rect.height);
      return !!hit && hit.x === x && hit.z === z;
    };
    const cands = [];
    for (let dz = -20; dz <= 20; dz++) for (let dx = -20; dx <= 20; dx++) cands.push([centre.x + dx, centre.z + dz, Math.hypot(dx, dz)]);
    cands.sort((a, b) => a[2] - b[2]);
    for (const [x, z] of cands) {
      if (avoid.some(([ax, az]) => Math.abs(ax - x) <= 4 && Math.abs(az - z) <= 4)) continue;
      let ok = true;
      for (let dz = -1; dz <= 1 && ok; dz++) for (let dx = -1; dx <= 1 && ok; dx++) ok = visible(x + dx, z + dz);
      if (!ok) continue;
      const res = await g.host.preview({ t: 'place', def: 'road.roundabout', x, z, rot: 0 });
      if (res.ok) return { x, z, cost: res.cost };
    }
    return null;
  }, avoid);
