import { t } from '../../content/i18n';
import { Button } from '../kit/Button';
import { Panel } from '../kit/Panel';
import { useUi } from '../state';
import { useScrollEdges } from '../hud/scroll';
import { playUi } from '../kit/sound';

/** A failure the game cannot continue from (worker crash, map generation): the message and a reload. */
export function Fatal() {
  const scroll = useScrollEdges();
  const { game } = useUi();
  const f = game.fatal.value;
  return (
    <div class="hud-screen hud-screen--dark" data-widget="fatal">
      <Panel class="hud-fatal" tone="red" title={t('fatal.title')} role="alertdialog" aria-labelledby="hud-fatal-msg">
        <p class="hud-fatal__msg" id="hud-fatal-msg">
          {t(f?.messageKey ?? 'fatal.worker')}
        </p>
        {f?.detail && (
          <details class="hud-fatal__details">
            <summary onClick={() => playUi('click')}>{t('fatal.detail')}</summary>
            <pre class="hud-fatal__pre hud-scroll" data-scroll="detail" ref={scroll}>
              {f.detail}
            </pre>
          </details>
        )}
        <div class="hud-modal__actions">
          <Button variant="primary" icon="icons/board/arrow-clockwise" autoFocus onClick={() => location.reload()}>
            {t('fatal.reload')}
          </Button>
        </div>
      </Panel>
    </div>
  );
}
