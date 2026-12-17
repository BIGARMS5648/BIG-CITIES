// Render chain of every quality tier. HDR tiers: RenderPass into a (multisampled where the tier asks)
// half-float target → GTAOPass (contact shading, 'high'+) → UnrealBloomPass (gentle, 'medium'+) →
// OutputPass (AgX tone mapping + sRGB) → SMAAPass ('medium'+). 8-bit ('low', or any tier where
// half-float is not colour-renderable): RenderPass into an 8-bit target that the materials write
// tone mapped and sRGB-encoded (as they would the canvas) → a plain copy to the canvas (or SMAA).
import {
  DepthTexture, HalfFloatType, type PerspectiveCamera, type Scene, ShaderChunk, SRGBColorSpace, UnsignedByteType, Vector2,
  type WebGLRenderer, WebGLRenderTarget,
} from 'three';
import { CopyShader } from 'three/examples/jsm/shaders/CopyShader.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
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

/** Pass names of a chain, in order ('present' = plain copy of an already display-ready image). */
export type PostPassId = 'render' | 'ao' | 'bloom' | 'output' | 'present' | 'smaa';

/** Whether the scene target is half-float: the tier asks for it and the GPU can render to it. */
export function useHdrTarget(q: QualitySettings, halfFloatRenderable: boolean): boolean {
  return q.hdr && halfFloatRenderable;
}

/** Can this context render into half-float colour targets? */
export function halfFloatRenderable(renderer: WebGLRenderer): boolean {
  return renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
}

export function postPasses(q: QualitySettings, hdr = q.hdr): PostPassId[] {
  if (!hdr) return q.smaa ? ['render', 'smaa'] : ['render', 'present'];
  const out: PostPassId[] = ['render'];
  if (q.ao) out.push('ao');
  if (q.bloom) out.push('bloom');
  out.push('output');
  if (q.smaa) out.push('smaa');
  return out;
}

/**
 * An 8-bit scene target that materials write display-ready (tone mapped, sRGB-encoded in the shader,
 * like the canvas). three applies the renderer's tone mapping and the texture's colour space to
 * render targets flagged as XR targets, and stores them as plain RGBA8 (no hardware sRGB, so the
 * multisample buffer and its resolve texture share one format).
 */
function displayTarget(t: WebGLRenderTarget): void {
  t.texture.colorSpace = SRGBColorSpace;
  t.texture.internalFormat = 'RGBA8';
  (t as WebGLRenderTarget & { isXRRenderTarget: boolean }).isXRRenderTarget = true;
}

export class PostChain {
  /** The passes this chain runs. */
  readonly passes: readonly PostPassId[];

  private readonly composer: EffectComposer;
  private readonly gtao: GTAOPass | null = null;
  private readonly bloom: UnrealBloomPass | null = null;
  private wasDisposed = false;

  /** Whether the scene target is half-float (else 8-bit display-ready). */
  readonly hdr: boolean;

  constructor(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, q: QualitySettings, floatOk = halfFloatRenderable(renderer)) {
    const size = renderer.getDrawingBufferSize(new Vector2());
    this.hdr = useHdrTarget(q, floatOk);
    this.passes = postPasses(q, this.hdr);
    if (!this.hdr) {
      const target = new WebGLRenderTarget(size.x, size.y, { type: UnsignedByteType, samples: q.samples, depthBuffer: true });
      displayTarget(target);
      this.composer = new EffectComposer(renderer, target);
      // The composer's second buffer is a clone, which does not keep the flag.
      displayTarget(this.composer.renderTarget2);
      this.composer.addPass(new RenderPass(scene, camera));
      this.composer.addPass(q.smaa ? new SMAAPass() : new ShaderPass(CopyShader));
      return;
    }
    // The scene pass writes a depth texture that GTAO reuses, so AO costs no second scene render.
    // EffectComposer clones the target (depth texture included) for its ping-pong buffer.
    const target = new WebGLRenderTarget(size.x, size.y, {
      type: HalfFloatType, samples: q.samples, depthBuffer: true,
      depthTexture: q.ao ? new DepthTexture(size.x, size.y) : null,
    });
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

  /** Colour type of the scene targets (both ping-pong buffers). */
  get targetType(): number {
    return this.composer.renderTarget1.texture.type === this.composer.renderTarget2.texture.type ? this.composer.renderTarget1.texture.type : -1;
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
  floatOk = halfFloatRenderable(renderer),
): PostChain {
  old?.dispose();
  return new PostChain(renderer, scene, camera, q, floatOk);
}
