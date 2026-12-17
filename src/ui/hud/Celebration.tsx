import { useEffect } from 'preact/hooks';
import { formatMoney, t } from '../../content/i18n';
import { Button } from '../kit/Button';
import { Panel } from '../kit/Panel';
import { playUi } from '../kit/sound';
import { useUi } from '../state';
import { Icon } from './Icon';

/** How long the banner stays when the player does not dismiss it. */
const SHOW_MS = 9000;

/** The milestone banner: the one place the display face is used besides the logo. */
export function Celebration({ n }: { n: number }) {
  const { game } = useUi();
  const m = game.milestones.value.find((x) => x.n === n);
  useEffect(() => {
    playUi('open');
    const h = window.setTimeout(() => game.dismissCelebration(), SHOW_MS);
    return () => window.clearTimeout(h);
  }, [n]);
  if (!m) return null;
  return (
    <Panel class="hud-celebrate" tone="green" data-widget="celebrate" role="status" aria-live="polite">
      <div class="hud-celebrate__head">
        <Icon path="icons/game/trophy" class="hud-celebrate__trophy" />
        <div class="hud-celebrate__titles">
          <p class="hud-celebrate__kicker">
            {t('celebrate.title')} · {t('goals.stage', { n: m.n })}
          </p>
          <p class="hud-celebrate__name k-display">{t(m.nameKey)}</p>
        </div>
      </div>
      {(m.unlockKeys.length > 0 || m.reward > 0) && (
        <div class="hud-celebrate__unlocks">
          <span class="hud-caption">{t('celebrate.unlocked')}</span>
          <ul class="hud-chips">
            {m.reward > 0 && <li class="hud-chip hud-chip--money">{t('goals.reward', { cost: formatMoney(m.reward) })}</li>}
            {m.parcels > 0 && <li class="hud-chip">{t('goals.parcels', { n: m.parcels })}</li>}
            {m.unlockKeys.map((k) => (
              <li key={k} class="hud-chip">
                {t(k)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div class="hud-celebrate__actions">
        <Button variant="primary" size="sm" onClick={() => game.dismissCelebration()}>
          {t('celebrate.close')}
        </Button>
      </div>
    </Panel>
  );
}
