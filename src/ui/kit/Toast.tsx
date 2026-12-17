import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { cx, cssVars } from './cx';
import { iconUrl } from './assets';
import { playUi } from './sound';
import { t } from '../../content/i18n';

export type ToastLevel = 'info' | 'good' | 'warn' | 'bad';

export interface ToastItem {
  id: number;
  message: string;
  level: ToastLevel;
  /** Auto-dismiss time in ms; 0 keeps it until dismissed. */
  duration: number;
}

export const MAX_VISIBLE_TOASTS = 4;
export const TOAST_DURATION_MS = 5000;

/** Every toast ever pushed and not yet dismissed, oldest first; only the first MAX_VISIBLE_TOASTS are shown. */
export const toasts = signal<readonly ToastItem[]>([]);
let nextId = 1;

export function toast(message: string, opts: { level?: ToastLevel; duration?: number } = {}): number {
  const level = opts.level ?? 'info';
  const id = nextId++;
  toasts.value = [...toasts.value, { id, message, level, duration: opts.duration ?? TOAST_DURATION_MS }];
  playUi(level === 'bad' ? 'error' : 'open');
  return id;
}

export function dismissToast(id: number): void {
  toasts.value = toasts.value.filter((x) => x.id !== id);
}

export function clearToasts(): void {
  toasts.value = [];
}

const LEVEL_ICON: Record<ToastLevel, string> = {
  info: 'icons/game/information',
  good: 'icons/game/checkmark',
  warn: 'icons/game/warning',
  bad: 'icons/game/exclamation',
};

export function ToastView({ item }: { item: ToastItem }) {
  const remaining = useRef(item.duration);
  const startedAt = useRef(0);
  const handle = useRef(0);

  const start = () => {
    if (item.duration <= 0) return;
    startedAt.current = performance.now();
    handle.current = window.setTimeout(() => dismissToast(item.id), remaining.current);
  };
  const pause = () => {
    if (!handle.current) return;
    window.clearTimeout(handle.current);
    handle.current = 0;
    remaining.current = Math.max(600, remaining.current - (performance.now() - startedAt.current));
  };

  useEffect(() => {
    start();
    return () => window.clearTimeout(handle.current);
  }, []);

  return (
    <div
      class={cx('bc-toast', `bc-toast--${item.level}`)}
      role={item.level === 'bad' || item.level === 'warn' ? 'alert' : 'status'}
      onPointerEnter={pause}
      onPointerLeave={start}
      onFocusIn={pause}
      onFocusOut={start}
    >
      <span class="bc-toast__art" aria-hidden="true" />
      <span class="bc-toast__badge" aria-hidden="true">
        <span class="bc-icon" style={cssVars({ '--icon': iconUrl(LEVEL_ICON[item.level]) })} />
      </span>
      <span class="bc-toast__text">{item.message}</span>
      <button type="button" class="bc-toast__close" aria-label={t('kit.toast.dismiss')} onClick={() => (playUi('close'), dismissToast(item.id))}>
        <span class="bc-icon" aria-hidden="true" style={cssVars({ '--icon': iconUrl('icons/game/cross') })} />
      </button>
    </div>
  );
}

/** Mount once near the root; shows the newest-queued toasts top-right, at most four at a time. */
export function ToastHost() {
  const visible = toasts.value.slice(0, MAX_VISIBLE_TOASTS);
  return (
    <div class="bc-toasts" role="region" aria-label={t('kit.toast.region')}>
      {visible.map((item) => (
        <ToastView key={item.id} item={item} />
      ))}
    </div>
  );
}
