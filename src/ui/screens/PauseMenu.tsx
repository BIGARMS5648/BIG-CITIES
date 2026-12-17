import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../../content/i18n';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';
import type { SpeedIndex } from '../../sim/protocol';
import { openModal, useUi } from '../state';

/** Pause menu: stops the clock while open and restores the speed when the player resumes. */
export function PauseMenu({ onClose }: { onClose: () => void }) {
  const { game, ui } = useUi();
  const [confirmQuit, setConfirmQuit] = useState(false);
  const menu = useRef<HTMLElement>(null);
  const backFromQuit = useRef(false);
  // The quit question takes focus on its Cancel button; going back returns focus to the Quit button.
  const ask = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (confirmQuit) {
      ask.current?.querySelector<HTMLElement>('button')?.focus();
      return;
    }
    if (!backFromQuit.current) return;
    backFromQuit.current = false;
    menu.current?.querySelector<HTMLElement>('[data-quit]')?.focus();
  }, [confirmQuit]);
  const cancelQuit = () => {
    backFromQuit.current = true;
    setConfirmQuit(false);
  };
  useEffect(() => {
    const speed = game.stats.value.speed as SpeedIndex;
    if (speed > 0) {
      ui.resumeSpeed.value = speed;
      game.setSpeed(0);
    }
  }, []);
  const resume = () => {
    if (game.paused.value) game.setSpeed(ui.resumeSpeed.value || 1);
    onClose();
  };
  return (
    <Modal open title={t(confirmQuit ? 'pause.quit.title' : 'pause.title')} tone={confirmQuit ? 'red' : 'blue'} onClose={confirmQuit ? cancelQuit : resume} class="hud-modal hud-modal--pause">
      {confirmQuit ? (
        <>
          <p class="hud-note">{t('pause.quit.body')}</p>
          <div class="hud-modal__actions" ref={ask}>
            <Button onClick={cancelQuit}>{t('common.cancel')}</Button>
            <Button variant="danger" onClick={() => (ui.modals.value = [], game.quitToMenu())}>
              {t('pause.quit.confirm')}
            </Button>
          </div>
        </>
      ) : (
        <nav class="hud-pause" ref={menu}>
          <Button variant="primary" size="lg" icon="ui/extra/icon-play-dark" data-autofocus onClick={resume}>
            {t('pause.resume')}
          </Button>
          <Button size="lg" icon="icons/game/save" onClick={() => ((ui.savesMode.value = 'save'), openModal(ui, 'saves'))}>
            {t('hud.util.saves')}
          </Button>
          <Button size="lg" icon="icons/game/gear" onClick={() => openModal(ui, 'settings')}>
            {t('menu.settings')}
          </Button>
          <Button size="lg" icon="icons/game/exit" data-quit onClick={() => setConfirmQuit(true)}>
            {t('pause.quit')}
          </Button>
        </nav>
      )}
    </Modal>
  );
}
