// The boot-time notices: loading, start failure, a stopped simulation, and "no WebGL2". DOM only,
// styled with the UI kit's CSS variables and font (with fallbacks, so it also works before the kit
// stylesheet is there). The HUD task replaces these with full screens later.
import { t } from '../content/i18n';

export type NoticeKind = 'loading' | 'startFailed' | 'loadFailed' | 'fatal' | 'unsupported';

export interface NoticeOptions {
  /** Small type under the message, e.g. the message of the error that stopped the start. */
  detail?: string;
  /** Reload button handler (default: reload the page). */
  onReload?: () => void;
}

const CSS = `
.boot-notice__btn{font:inherit;font-weight:600;color:#fff;background:var(--bc-focus,#0b6ea3);border:0;border-radius:8px;padding:10px 22px;cursor:pointer}
.boot-notice__btn:hover{filter:brightness(1.1)}
.boot-notice__btn:focus-visible{outline:3px solid var(--bc-ink,#262b3a);outline-offset:3px}
.boot-notice__bar{position:relative;overflow:hidden;width:100%;height:4px;border-radius:2px;background:rgba(38,43,58,.15)}
.boot-notice__bar::after{content:'';position:absolute;top:0;bottom:0;width:35%;border-radius:2px;background:var(--bc-focus,#0b6ea3);animation:boot-notice-run 1.3s ease-in-out infinite}
@keyframes boot-notice-run{0%{left:-35%}100%{left:100%}}
@media (prefers-reduced-motion:reduce){.boot-notice__bar::after{animation:none;left:0;width:100%;opacity:.5}}
`;

/** Backdrop per kind: loading sits on the empty page, a stopped simulation dims the last image. */
const BACKDROP: Record<NoticeKind, string> = {
  loading: 'transparent',
  startFailed: 'rgba(18,21,27,0.86)',
  loadFailed: 'rgba(18,21,27,0.86)',
  fatal: 'rgba(18,21,27,0.55)',
  unsupported: 'rgba(18,21,27,0.86)',
};

const BOX =
  'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:calc(24 * var(--u,1px));font-family:var(--bc-font,system-ui,sans-serif)';
const CARD =
  'box-sizing:border-box;width:min(100%,calc(440 * var(--u,1px)));display:flex;flex-direction:column;align-items:center;gap:calc(14 * var(--u,1px));padding:calc(28 * var(--u,1px));text-align:center;word-break:keep-all;overflow-wrap:break-word;color:var(--bc-ink,#262b3a);background:#f4f1ea;border-radius:12px;box-shadow:0 10px 36px rgba(0,0,0,.4)';

/** Shows a notice inside `parent`; returns a function that removes it again. */
export function showNotice(doc: Document, parent: HTMLElement, kind: NoticeKind, opts: NoticeOptions = {}): () => void {
  const box = doc.createElement('div');
  box.className = kind === 'unsupported' ? 'boot-notice unsupported' : `boot-notice boot-notice--${kind}`;
  box.setAttribute('role', kind === 'loading' ? 'status' : 'alert');
  box.style.cssText = `${BOX};background:${BACKDROP[kind]};pointer-events:${kind === 'loading' ? 'none' : 'auto'}`;

  const style = doc.createElement('style');
  style.textContent = CSS;
  const card = doc.createElement('div');
  card.style.cssText = CARD;

  const message = doc.createElement('p');
  message.style.cssText = 'margin:0;font-size:calc(18 * var(--u,1px));font-weight:600;line-height:1.5';
  message.textContent =
    kind === 'loading' ? t('boot.loading')
    : kind === 'startFailed' ? t('boot.startFailed')
    : kind === 'loadFailed' ? t('boot.loadFailed')
    : kind === 'fatal' ? t('boot.fatal')
    : t('boot.unsupported');
  card.append(message);

  if (kind === 'loading') {
    const bar = doc.createElement('div');
    bar.className = 'boot-notice__bar';
    card.append(bar);
  }
  if (opts.detail) {
    const detail = doc.createElement('p');
    detail.style.cssText = 'margin:0;font-size:calc(13 * var(--u,1px));line-height:1.45;color:var(--bc-ink-soft,#4a5068);max-height:calc(90 * var(--u,1px));overflow:auto;width:100%';
    detail.textContent = opts.detail;
    card.append(detail);
  }
  let button: HTMLButtonElement | null = null;
  if (kind === 'startFailed' || kind === 'loadFailed' || kind === 'fatal') {
    button = doc.createElement('button');
    button.className = 'boot-notice__btn';
    button.type = 'button';
    button.textContent = t('boot.reload');
    button.addEventListener('click', () => (opts.onReload ?? (() => location.reload()))());
    card.append(button);
  }

  box.append(style, card);
  parent.append(box);
  button?.focus();
  return () => box.remove();
}
