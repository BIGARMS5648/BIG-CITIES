// moved to i18n in Task 7
export const UNSUPPORTED_NOTICE = {
  ko: '이 브라우저는 WebGL2를 지원하지 않아 게임을 실행할 수 없습니다. 최신 브라우저로 열어 주세요.',
  en: 'This browser does not support WebGL2, so the game cannot run. Please use an up-to-date browser.',
} as const;

/** Returns true when the canvas can create a WebGL2 context. */
export function hasWebGL2(canvas: Pick<HTMLCanvasElement, 'getContext'>): boolean {
  try {
    return canvas.getContext('webgl2') != null;
  } catch {
    return false;
  }
}

export async function boot(doc: Document = document): Promise<void> {
  const canvas = doc.createElement('canvas');
  canvas.id = 'game';
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block';
  const ui = doc.createElement('div');
  ui.id = 'ui';
  ui.style.cssText = 'position:fixed;inset:0;pointer-events:none';
  doc.body.append(canvas, ui);

  if (!hasWebGL2(canvas)) {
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
    return;
  }
}

if (typeof document !== 'undefined') {
  void boot();
}
