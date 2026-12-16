import type { ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { useEffect, useId, useRef } from 'preact/hooks';
import { cx, cssVars } from './cx';
import { iconUrl } from './assets';
import { Panel, type PanelTone } from './Panel';
import { playUi } from './sound';
import { t } from '../../content/i18n';

export interface ModalProps {
  open: boolean;
  title: ComponentChildren;
  onClose: () => void;
  tone?: PanelTone;
  /** Buttons row, right-aligned under the content. */
  actions?: ComponentChildren;
  class?: string;
  children?: ComponentChildren;
  /** Where to render; defaults to document.body. */
  container?: Element;
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function Modal({ open, title, onClose, tone = 'blue', actions, class: cls, children, container }: ModalProps) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement as HTMLElement | null;
    playUi('open');
    const first = dialog.current?.querySelector<HTMLElement>('[data-autofocus]') ?? dialog.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? dialog.current)?.focus();
    return () => {
      playUi('close');
      opener.current?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !dialog.current) return;
    const items = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
    if (items.length === 0) {
      e.preventDefault();
      dialog.current.focus();
      return;
    }
    const firstEl = items[0];
    const lastEl = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === firstEl || active === dialog.current)) {
      e.preventDefault();
      lastEl.focus();
    } else if (!e.shiftKey && active === lastEl) {
      e.preventDefault();
      firstEl.focus();
    }
  };

  return createPortal(
    <div class="bc-modal" onKeyDown={onKeyDown}>
      <div class="bc-modal__scrim" onPointerDown={onClose} />
      <div class={cx('bc-modal__dialog', cls)} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={dialog}>
        <Panel
          title={title}
          titleId={titleId}
          tone={tone}
          titleAction={
            <button type="button" class="bc-modal__close" aria-label={t('kit.modal.close')} onClick={onClose}>
              <span class="bc-modal__close-art" aria-hidden="true" />
              <span class="bc-icon" aria-hidden="true" style={cssVars({ '--icon': iconUrl('icons/game/cross') })} />
            </button>
          }
        >
          <div class="bc-modal__content">{children}</div>
          {actions && <div class="bc-modal__actions">{actions}</div>}
        </Panel>
      </div>
    </div>,
    container ?? document.body,
  );
}
