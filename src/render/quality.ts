// Quality tiers. Defaults to 'high'. 'low' is meant for integrated graphics: a plain multisampled
// scene pass (no SMAA, AO or bloom), a small shadow map and an optional reduced render resolution
// (Renderer.setResolutionScale). Every tier renders through the same chain (post.ts), so the tier
// can change at runtime with the right antialiasing; the canvas itself is never multisampled.
export type QualityId = 'low' | 'medium' | 'high' | 'ultra';

export const QUALITY_IDS: readonly QualityId[] = ['low', 'medium', 'high', 'ultra'];
export const DEFAULT_QUALITY: QualityId = 'high';

export interface QualitySettings {
  /** Upper bound for devicePixelRatio. */
  maxPixelRatio: number;
  /** Shadow map size; 0 disables shadows. */
  shadowMapSize: number;
  /** PCF filter radius in shadow-map texels (soft edges). */
  shadowRadius: number;
  /** SMAA edge antialiasing at the end of the chain. */
  smaa: boolean;
  /** Ground contact shading (GTAOPass). */
  ao: boolean;
  /** Gentle bloom (UnrealBloomPass). */
  bloom: boolean;
  /** MSAA samples of the scene target (0 = off). */
  samples: number;
}

export const QUALITY: Readonly<Record<QualityId, QualitySettings>> = {
  low: { maxPixelRatio: 1, shadowMapSize: 1024, shadowRadius: 2, smaa: false, ao: false, bloom: false, samples: 4 },
  medium: { maxPixelRatio: 1.5, shadowMapSize: 2048, shadowRadius: 3, smaa: true, ao: false, bloom: true, samples: 0 },
  high: { maxPixelRatio: 2, shadowMapSize: 2048, shadowRadius: 3, smaa: true, ao: true, bloom: true, samples: 0 },
  ultra: { maxPixelRatio: 2, shadowMapSize: 4096, shadowRadius: 4, smaa: true, ao: true, bloom: true, samples: 4 },
};

/** Parses a quality name (e.g. from `?quality=`); unknown or missing values give the default. */
export function parseQuality(value: string | null | undefined): QualityId {
  return (QUALITY_IDS as readonly string[]).includes(value ?? '') ? (value as QualityId) : DEFAULT_QUALITY;
}
