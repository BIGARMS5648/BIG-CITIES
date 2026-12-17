// Render chain of every quality tier: RenderPass into a (multisampled where the tier asks) half-float
// target → GTAOPass (contact shading, 'high'+) → UnrealBloomPass (gentle, 'medium'+) → OutputPass
// (AgX tone mapping + sRGB) → SMAAPass ('medium'+). 'low' is RenderPass (4× MSAA) → OutputPass.
import {
  DepthTexture, HalfFloatType, type PerspectiveCamera, type Scene, ShaderChunk, Vector2, type WebGLRenderer, WebGLRenderTarget,
} from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { QualitySettings } from './quality';

/** Saturation of the AgX "look" (AgX alone greys out Kenney's bright flat palette). */
export const AGX_LOOK_SATURATION = 1.4;

/**
 * Makes three's CustomToneMapping "AgX with a punchy look": AgX, then a saturation boost (like
 * Blender's AgX Punchy). Use with renderer.toneMapping = CustomToneMapping; both the OutputPass and
 * direct rendering ('low') pick it up. Idempotent.
 */
export function installAgxLook(): void {
  const stub = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
  if (!ShaderChunk.tonemapping_pars_fragment.includes(stub)) return;
  ShaderChunk.tonemapping_pars_fragment = ShaderChunk.tonemapping_pars_fragment.replace(
    stub,
    `vec3 CustomToneMapping( vec3 color ) {
      vec3 c = AgXToneMapping( color );
      float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
      return max( mix( vec3( l ), c, ${AGX_LOOK_SATURATION.toFixed(3)} ), 0.0 );
    }`,
  );
}

/** Pass names of a tier's chain, in order. */
export type PostPassId = 'render' | 'ao' | 'bloom' | 'output' | 'smaa';

export function postPasses(q: QualitySettings): PostPassId[] {
  const out: PostPassId[] = ['render'];
  if (q.ao) out.push('ao');
  if (q.bloom) out.push('bloom');
  out.push('output');
  if (q.smaa) out.push('smaa');
  return out;
}

export class PostChain {
  /** The passes this chain runs. */
  readonly passes: readonly PostPassId[];

  private readonly composer: EffectComposer;
  private readonly gtao: GTAOPass | null = null;
  private readonly bloom: UnrealBloomPass | null = null;
  private wasDisposed = false;

  constructor(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, q: QualitySettings) {
    const size = renderer.getDrawingBufferSize(new Vector2());
    // The scene pass writes a depth texture that GTAO reuses, so AO costs no second scene render.
    // EffectComposer clones the target (depth texture included) for its ping-pong buffer.
    const target = new WebGLRenderTarget(size.x, size.y, {
      type: HalfFloatType, samples: q.samples, depthBuffer: true,
      depthTexture: q.ao ? new DepthTexture(size.x, size.y) : null,
    });
    this.passes = postPasses(q);
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, camera));
    if (q.ao) {
      // Normals are reconstructed from depth (NORMAL_VECTOR_TYPE 0): fine for flat-shaded low-poly.
      const gtao = new GTAOPass(scene, camera, size.x, size.y, { depthTexture: target.depthTexture! });
      // Contact shading in world units (1 tile = 1): short reach, soft, not a dark halo.
      gtao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: 12, distanceFallOff: 1.0 });
      gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
      gtao.blendIntensity = 0.85;
      this.gtao = gtao;
      this.composer.addPass(gtao);
    }
    if (q.bloom) {
      this.bloom = new UnrealBloomPass(new Vector2(size.x, size.y), 0.16, 0.5, 0.92);
      this.composer.addPass(this.bloom);
    }
    this.composer.addPass(new OutputPass());
    if (q.smaa) this.composer.addPass(new SMAAPass());
  }

  /** Called with the canvas size in CSS pixels and the pixel ratio in use. */
  setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
  }

  render(dt?: number): void {
    const gtao = this.gtao;
    if (gtao) {
      // The RenderPass draws into whichever ping-pong buffer is the read buffer this frame.
      const depth = this.composer.readBuffer.depthTexture as DepthTexture | null;
      if (depth && gtao.depthTexture !== depth) {
        gtao.depthTexture = depth;
        gtao.gtaoMaterial.uniforms.tDepth.value = depth;
        gtao.pdMaterial.uniforms.tDepth.value = depth;
      }
    }
    this.composer.render(dt);
  }

  /** MSAA samples of the scene targets (both ping-pong buffers). */
  get samples(): number {
    return Math.min(this.composer.renderTarget1.samples, this.composer.renderTarget2.samples);
  }

  /** Constructor names of the composer's passes (for tests and debugging). */
  get passTypes(): string[] {
    return this.composer.passes.map((p) => p.constructor.name);
  }

  get disposed(): boolean {
    return this.wasDisposed;
  }

  dispose(): void {
    this.wasDisposed = true;
    for (const p of this.composer.passes) p.dispose();
    this.composer.dispose();
  }
}

/** Replaces a chain by the one for tier `q` (the old one is disposed first; render targets are freed). */
export function switchPostChain(
  old: PostChain | null, renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, q: QualitySettings,
): PostChain {
  old?.dispose();
  return new PostChain(renderer, scene, camera, q);
}
