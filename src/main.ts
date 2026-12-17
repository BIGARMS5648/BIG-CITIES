// moved to i18n in Task 7
export const UNSUPPORTED_NOTICE = {
  ko: '이 브라우저는 WebGL2를 지원하지 않아 게임을 실행할 수 없습니다. 최신 브라우저로 열어 주세요.',
  en: 'This browser does not support WebGL2, so the game cannot run. Please use an up-to-date browser.',
} as const;

/**
 * Returns true when the canvas can create a WebGL2 context. Probe a throwaway canvas: a canvas keeps
 * its first context, so probing the game canvas would drop the renderer's context attributes.
 */
export function hasWebGL2(canvas: Pick<HTMLCanvasElement, 'getContext'>): boolean {
  try {
    const gl = canvas.getContext('webgl2') as WebGL2RenderingContext | null;
    if (!gl) return false;
    gl.getExtension?.('WEBGL_lose_context')?.loseContext(); // free the probe context right away
    return true;
  } catch {
    return false;
  }
}

/** Creates #game and #ui; returns the canvas, or null when WebGL2 is missing (a notice is shown). */
export async function boot(doc: Document = document): Promise<HTMLCanvasElement | null> {
  const canvas = doc.createElement('canvas');
  canvas.id = 'game';
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block';
  const ui = doc.createElement('div');
  ui.id = 'ui';
  ui.style.cssText = 'position:fixed;inset:0;pointer-events:none';
  doc.body.append(canvas, ui);

  if (!hasWebGL2(doc.createElement('canvas'))) {
    const notice = doc.createElement('div');
    notice.className = 'unsupported';
    notice.style.cssText =
      'position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;text-align:center;color:#e8ecf2;font:16px/1.5 sans-serif';
    for (const text of [UNSUPPORTED_NOTICE.ko, UNSUPPORTED_NOTICE.en]) {
      const p = doc.createElement('p');
      p.textContent = text;
      notice.append(p);
    }
    ui.append(notice);
    return null;
  }
  return canvas;
}

/** Temporary routing until the game shell lands: `?scene=<name>` (default terrain-valley) and `?quality=`. */
export const DEFAULT_SCENE = 'terrain-valley';

async function startScene(canvas: HTMLCanvasElement, search: string): Promise<void> {
  const [{ runScene }, { parseQuality }] = await Promise.all([
    import('./app/scenes'),
    import('./render/quality'),
    import('./app/scenes/index'),
  ]);
  const params = new URLSearchParams(search);
  await runScene(params.get('scene') ?? DEFAULT_SCENE, {
    canvas,
    params,
    quality: parseQuality(params.get('quality')),
    assetsUrl: `${import.meta.env.BASE_URL}assets/`,
  });
}

if (typeof document !== 'undefined') {
  void boot().then((canvas) => (canvas ? startScene(canvas, location.search) : undefined));
}
