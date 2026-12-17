import { useEffect, useState } from 'preact/hooks';
import { t, type StringKey } from '../../content/i18n';
import { Bar } from '../kit/Bar';
import { Panel } from '../kit/Panel';
import { useUi } from '../state';
import { percent } from '../view';
import { Icon } from '../hud/Icon';

export const LOADING_TIPS: readonly StringKey[] = ['tip.1', 'tip.2', 'tip.3', 'tip.4', 'tip.5', 'tip.6'];
const TIP_MS = 6000;

/** Loading: progress bar and one tip; the tips rotate from the one the game picked. */
export function Loading() {
  const { game } = useUi();
  const { progress, tipKey } = game.loading.value;
  const [step, setStep] = useState(0);
  useEffect(() => {
    const h = window.setInterval(() => setStep((s) => s + 1), TIP_MS);
    return () => window.clearInterval(h);
  }, []);
  const start = Math.max(0, LOADING_TIPS.indexOf(tipKey));
  const tip = LOADING_TIPS[(start + step) % LOADING_TIPS.length];
  return (
    <div class="hud-screen hud-screen--dim" data-widget="loading">
      <div class="hud-loading">
        <h1 class="hud-logo__title hud-logo__title--sm k-display">{t('menu.logo')}</h1>
        <Panel class="hud-loading__panel">
          <div class="hud-loading__head">
            <span>{t('load.title')}</span>
            <span class="hud-num">{percent(progress)}</span>
          </div>
          <Bar value={progress} aria-label={t('load.title')} />
          <p class="hud-loading__tip" aria-live="polite">
            <Icon path="icons/game/information" />
            <span>{t(tip)}</span>
          </p>
        </Panel>
      </div>
    </div>
  );
}
