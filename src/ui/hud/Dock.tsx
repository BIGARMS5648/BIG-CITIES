import type { ComponentChildren } from 'preact';
import { t } from '../../content/i18n';
import { Panel, type PanelTone } from '../kit/Panel';
import { cx } from '../kit/cx';
import { playUi } from '../kit/sound';
import { Icon } from './Icon';
import { useScrollEdges } from './scroll';

/** The kit's round close button (the same piece the dialogs use). */
export function CloseButton({ onClose, label }: { onClose: () => void; label?: string }) {
  return (
    <button
      type="button"
      class="bc-modal__close"
      aria-label={label ?? t('common.close')}
      onClick={() => {
        playUi('close');
        onClose();
      }}
    >
      <span class="bc-modal__close-art" aria-hidden="true" />
      <Icon path="icons/game/cross" />
    </button>
  );
}

/** A titled panel docked at a screen edge; its body scrolls when the screen is short. */
export function Dock({ title, tone, side, onClose, class: cls, head, children }: { title: ComponentChildren; tone?: PanelTone; side: 'left' | 'right'; onClose: () => void; class?: string; head?: ComponentChildren; children: ComponentChildren }) {
  const scroll = useScrollEdges();
  return (
    <Panel title={title} tone={tone} class={cx('hud-dock', `hud-dock--${side}`, cls)} data-widget={`dock-${side}`} titleAction={<CloseButton onClose={onClose} />}>
      {head}
      <div class="hud-dock__body hud-scroll" data-scroll="dock" ref={scroll}>
        {children}
      </div>
    </Panel>
  );
}
