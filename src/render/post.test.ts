import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HalfFloatType, PerspectiveCamera, Scene, UnsignedByteType, Vector2, type WebGLRenderer } from 'three';
import { PostChain, postPasses, switchPostChain, useHdrTarget } from './post';
import { QUALITY, QUALITY_IDS, type QualityId } from './quality';

// Enough of a WebGLRenderer for building (not drawing) the chain: passes only allocate targets and
// materials up front. SMAA loads its lookup images through Image.
const fakeGl = {
  getPixelRatio: () => 1,
  getSize: (v: Vector2) => v.set(800, 450),
  getDrawingBufferSize: (v: Vector2) => v.set(800, 450),
  extensions: { has: () => true },
} as unknown as WebGLRenderer;

beforeAll(() => {
  vi.stubGlobal('Image', class { onload: (() => void) | null = null; src = ''; });
});
afterAll(() => vi.unstubAllGlobals());

const EXPECTED: Record<QualityId, { passes: string[]; samples: number; types: string[]; type: number }> = {
  low: { passes: ['render', 'present'], samples: 4, types: ['RenderPass', 'ShaderPass'], type: UnsignedByteType },
  medium: { passes: ['render', 'bloom', 'output', 'smaa'], samples: 0, types: ['RenderPass', 'UnrealBloomPass', 'OutputPass', 'SMAAPass'], type: HalfFloatType },
  high: { passes: ['render', 'ao', 'bloom', 'output', 'smaa'], samples: 0, types: ['RenderPass', 'GTAOPass', 'UnrealBloomPass', 'OutputPass', 'SMAAPass'], type: HalfFloatType },
  ultra: { passes: ['render', 'ao', 'bloom', 'output', 'smaa'], samples: 4, types: ['RenderPass', 'GTAOPass', 'UnrealBloomPass', 'OutputPass', 'SMAAPass'], type: HalfFloatType },
};

describe('render chain per quality tier', () => {
  it("is data-driven: 'low' is a 4× multisampled 8-bit scene pass copied out, no SMAA, AO or bloom", () => {
    for (const id of QUALITY_IDS) expect(postPasses(QUALITY[id])).toEqual(EXPECTED[id].passes);
    expect(QUALITY.low).toMatchObject({ smaa: false, ao: false, bloom: false, samples: 4, hdr: false });
    const low = new PostChain(fakeGl, new Scene(), new PerspectiveCamera(), QUALITY.low);
    expect(low.hdr).toBe(false);
    expect(low.targetType).toBe(UnsignedByteType);
    expect(low.samples).toBe(4);
    low.dispose();
  });

  it('falls back to the 8-bit chain where half-float is not colour-renderable', () => {
    expect(useHdrTarget(QUALITY.high, true)).toBe(true);
    expect(useHdrTarget(QUALITY.high, false)).toBe(false);
    expect(useHdrTarget(QUALITY.low, true)).toBe(false);
    const high = new PostChain(fakeGl, new Scene(), new PerspectiveCamera(), QUALITY.high, false);
    expect(high.hdr).toBe(false);
    expect(high.targetType).toBe(UnsignedByteType);
    expect(high.passes).toEqual(['render', 'smaa']);
    expect(high.passTypes).toEqual(['RenderPass', 'SMAAPass']);
    high.dispose();
  });

  it('switching between every pair of tiers leaves exactly the chain of the new tier', () => {
    const scene = new Scene(), cam = new PerspectiveCamera();
    for (const from of QUALITY_IDS)
      for (const to of QUALITY_IDS) {
        const first = new PostChain(fakeGl, scene, cam, QUALITY[from]);
        const next = switchPostChain(first, fakeGl, scene, cam, QUALITY[to]);
        expect(first.disposed, `${from} → ${to}: old chain disposed`).toBe(true);
        expect(next.passes, `${from} → ${to}`).toEqual(EXPECTED[to].passes);
        expect(next.passTypes, `${from} → ${to}`).toEqual(EXPECTED[to].types);
        expect(next.samples, `${from} → ${to}`).toBe(EXPECTED[to].samples);
        expect(next.targetType, `${from} → ${to}`).toBe(EXPECTED[to].type);
        next.dispose();
      }
  });
});
