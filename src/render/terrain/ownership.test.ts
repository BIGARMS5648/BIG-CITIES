import { describe, expect, it } from 'vitest';
import { Color, MeshStandardMaterial, ShaderChunk, type WebGLProgramParametersWithUniforms } from 'three';
import { OWNERSHIP_LOOK } from '../../content/palette';
import { createSharedUniforms, OWN_LINE_LOOK, patchOwnership } from './ownership';
import { createWaterMaterial, type WaterKit } from './water';

function compile(m: MeshStandardMaterial) {
  const shader = {
    uniforms: {}, vertexShader: ShaderChunk.meshphysical_vert, fragmentShader: ShaderChunk.meshphysical_frag,
  } as unknown as WebGLProgramParametersWithUniforms;
  m.onBeforeCompile(shader, null as never);
  return shader;
}

describe('owned-parcel border: one line on water', () => {
  it('the ground material skips the border on ground under water (aWet)', () => {
    const m = new MeshStandardMaterial();
    patchOwnership(m, createSharedUniforms(), true, 'k');
    expect(m.defines).toMatchObject({ OWN_LINE: '', OWN_LINE_DRY: '' });
    const s = compile(m);
    expect(s.vertexShader).toContain('attribute float aWet;');
    expect(s.fragmentShader).toContain('line *= step(vOwnWet, 0.5);');
  });

  it('the water surface draws it lighter than the land line (OWNERSHIP_LOOK.waterShare)', () => {
    const kit = { color: new Color(0.2, 0.4, 0.6), fallColor: new Color(0.5, 0.8, 0.9), stripe: new Float32Array() } as unknown as WaterKit;
    const m = createWaterMaterial(kit, createSharedUniforms());
    expect(m.defines?.OWN_LINE).toBe('');
    expect(m.defines?.OWN_LINE_DRY).toBeUndefined();
    expect(Number(m.defines?.OWN_LINE_MIX)).toBeCloseTo(OWNERSHIP_LOOK.line * OWNERSHIP_LOOK.waterShare, 3);
    expect(OWN_LINE_LOOK.water).toBeLessThan(OWN_LINE_LOOK.land);
  });
});
