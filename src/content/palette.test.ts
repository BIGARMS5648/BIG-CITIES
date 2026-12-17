import { describe, expect, it } from 'vitest';
import { Color, SRGBColorSpace } from 'three';
import { GHOST_LOOK, TUNNEL_LOOK, gradeColor, gradeLinearArray, gradeWeight, PALETTE_GRADE, type GradeBand } from './palette';

const band: GradeBand = { hue: [100, 140], fade: 20, shift: -30, sat: 0.8, val: 0.9 };

describe('gradeWeight', () => {
  it('is 1 inside the band and fades linearly to 0 over `fade` degrees', () => {
    expect(gradeWeight(band, 120, 1)).toBe(1);
    expect(gradeWeight(band, 90, 1)).toBeCloseTo(0.5);
    expect(gradeWeight(band, 150, 1)).toBeCloseTo(0.5);
    expect(gradeWeight(band, 79, 1)).toBe(0);
  });
  it('leaves greys alone: weight × min(1, s / 0.12)', () => {
    expect(gradeWeight(band, 120, 0)).toBe(0);
    expect(gradeWeight(band, 120, 0.06)).toBeCloseTo(0.5);
  });
  it('wraps around 360°', () => {
    const red: GradeBand = { hue: [350, 10], fade: 10, shift: 0, sat: 1, val: 1 };
    expect(gradeWeight(red, 0, 1)).toBe(1);
    expect(gradeWeight(red, 355, 1)).toBe(1);
    expect(gradeWeight(red, 15, 1)).toBeCloseTo(0.5);
    expect(gradeWeight(red, 340, 1)).toBe(0);
  });
});

describe('gradeColor', () => {
  it('is the identity for kits without bands, for hues outside all bands and for greys', () => {
    expect(gradeColor('city-kit-roads', 0.2, 0.5, 0.3)).toEqual([0.2, 0.5, 0.3]);
    const purple = gradeColor('nature-kit', 0.5, 0.0, 1.0); // hue ≈ 270: outside every nature-kit band
    expect(purple).toEqual([0.5, 0, 1]);
    const grey = gradeColor('nature-kit', 0.4, 0.4, 0.4);
    grey.forEach((v) => expect(v).toBeCloseTo(0.4, 6));
  });

  it('is continuous at band edges', () => {
    // Walk the hue circle in small steps at full saturation: neighbouring outputs stay close.
    let prev: number[] | null = null;
    for (let h = 0; h <= 360; h += 0.05) {
      const out = gradeColor('nature-kit', ...hsvToLinear(h, 0.8, 0.8));
      if (prev) for (let k = 0; k < 3; k++) expect(Math.abs(out[k] - prev[k])).toBeLessThan(0.03);
      prev = out;
    }
  });

  it('maps the three nature-kit anchor colours to the graded values', () => {
    const r = (c: number[]) => c.map((v) => Math.round(v * 1000) / 1000);
    // Kenney grass (linear), cliff orange and the waterfall cyan.
    expect(r(gradeColor('nature-kit', 0.025, 0.687, 0.479))).toMatchSnapshot();
    expect(r(gradeColor('nature-kit', 0.807, 0.235, 0.073))).toMatchSnapshot();
    expect(r(gradeColor('road-block-kit', 0.546, 0.791, 0.956))).toMatchSnapshot();
  });
});

describe('road-block-kit verge band', () => {
  const lin = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : Math.pow((c / 255 + 0.055) / 1.055, 2.4));
  const srgb = (c: number) => Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
  const grade = (rgb: number[]) => gradeColor('road-block-kit', lin(rgb[0]), lin(rgb[1]), lin(rgb[2])).map(srgb);
  it('turns the olive grass of the dirt paths into the terrain grass green (rgb(112,178,92) ± 14)', () => {
    const out = grade([169, 195, 111]);
    [112, 178, 92].forEach((t, k) => expect(Math.abs(out[k] - t), `channel ${k}: ${out}`).toBeLessThanOrEqual(14));
  });
  it('leaves the kit\'s other colours alone: path dirt, coast sand, bridge stone', () => {
    for (const c of [[195, 132, 106], [243, 226, 175], [212, 196, 179]]) expect(grade(c)).toEqual(c);
  });
});

describe('gradeLinearArray', () => {
  it('grades an RGB array in place, like gradeColor', () => {
    const a = new Float32Array([0.025, 0.687, 0.479, 0.4, 0.4, 0.4]);
    gradeLinearArray('nature-kit', a, 3);
    const g = gradeColor('nature-kit', 0.025, 0.687, 0.479);
    expect(a[0]).toBeCloseTo(g[0], 5);
    expect(a[1]).toBeCloseTo(g[1], 5);
    expect(a[3]).toBeCloseTo(0.4, 5);
  });
  it('every configured band is well-formed', () => {
    for (const bands of Object.values(PALETTE_GRADE)) for (const b of bands ?? []) expect(b.fade).toBeGreaterThan(0);
  });
});

function hsvToLinear(h: number, s: number, v: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return [lin(f(5)), lin(f(3)), lin(f(1))];
}

describe('tunnel look', () => {
  it('the floor of a portal is a grey road surface and the back of the opening a dark neutral, not navy or blue', () => {
    const sat = (c: readonly number[]) => (Math.max(...c) - Math.min(...c)) / Math.max(...c);
    // The City Kit carriageway (city-kit-roads/road-straight), so the road runs on into the tunnel.
    expect(TUNNEL_LOOK.floor).toEqual([0.132876, 0.147021, 0.215854]);
    expect(Math.max(...TUNNEL_LOOK.back)).toBeLessThanOrEqual(0.03);
    expect(sat(TUNNEL_LOOK.back)).toBeLessThanOrEqual(0.2);
  });
});

describe('road preview looks', () => {
  const hsl = (hex: number) => new Color(hex).getHSL({ h: 0, s: 0, l: 0 }, SRGBColorSpace); // the tints are sRGB
  const hue = (hex: number) => hsl(hex).h * 360;
  /** The brightest linear channel a style's glow adds on its own. */
  const glowPeak = (t: keyof typeof GHOST_LOOK) => {
    const c = new Color(GHOST_LOOK[t].tint);
    return GHOST_LOOK[t].glow * Math.max(c.r, c.g, c.b);
  };

  it('a road that can be built keeps its models\' own colours (markings, kerbs, dirt) under a pale tint and a faint glow', () => {
    // The bloom pass starts at a linear luminance of 0.92 (src/render/post.ts): a lit preview plus its
    // glow must stay near what the built road reflects, so the glow is a small fraction of it.
    const ok = GHOST_LOOK.ok;
    expect(ok.own).toBe(true);
    expect(hsl(ok.tint).l).toBeGreaterThanOrEqual(0.85);
    expect(glowPeak('ok')).toBeLessThanOrEqual(0.15);
    expect(ok.opacity).toBeGreaterThanOrEqual(0.6);
  });

  it('a road that will not be built is muted; the tiles that make it fail are marked in opaque red over everything', () => {
    const { bad, fail } = GHOST_LOOK;
    expect(bad.own).toBe(true);
    expect(bad.opacity).toBeLessThanOrEqual(0.5);
    expect(hsl(bad.tint).s).toBeLessThan(hsl(fail.tint).s);
    expect(glowPeak('bad')).toBeLessThanOrEqual(glowPeak('ok'));
    const h = hue(fail.tint);
    expect(h > 345 || h < 5).toBe(true);
    expect(hsl(fail.tint).s).toBeGreaterThanOrEqual(0.9);
    expect(fail.own).toBe(false);
    expect(fail.opacity).toBe(1);
    expect(fail.onTop).toBe(true);
  });

  it('the muted road of a refused plan is neutral (not pink on bridge abutments): the red marks say it is refused', () => {
    expect(hsl(GHOST_LOOK.bad.tint).s).toBeLessThanOrEqual(0.1);
  });

  it('a plan refused as a whole (no tile fails: the city cannot pay) is marked red on every tile, lighter than a failing tile', () => {
    const { deny, fail } = GHOST_LOOK;
    const h = hue(deny.tint);
    expect(h > 345 || h < 5).toBe(true);
    expect(hsl(deny.tint).s).toBeGreaterThanOrEqual(0.9);
    expect(deny.own).toBe(false);
    expect(deny.onTop).toBe(true);
    expect(deny.opacity).toBeLessThan(fail.opacity); // the planned road shows through
    expect(deny.opacity).toBeGreaterThanOrEqual(0.6); // still red over bright grass, not orange
  });

  it('a bulldoze reads amber; the footprint under a raised road is a dark see-through shadow', () => {
    expect(hue(GHOST_LOOK.remove.tint)).toBeGreaterThan(35);
    expect(hue(GHOST_LOOK.remove.tint)).toBeLessThan(55);
    expect(GHOST_LOOK.remove.own).toBe(false);
    expect(hsl(GHOST_LOOK.under.tint).l).toBeLessThanOrEqual(0.15);
    expect(GHOST_LOOK.under.opacity).toBeLessThan(0.6);
    expect(GHOST_LOOK.under.glow).toBe(0);
    for (const t of ['ok', 'bad', 'remove', 'under'] as const) expect(GHOST_LOOK[t].onTop).toBe(false);
  });
});

