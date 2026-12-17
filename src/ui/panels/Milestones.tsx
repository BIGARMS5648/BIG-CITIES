import { formatMoney, formatNumber, t } from '../../content/i18n';
import { Bar } from '../kit/Bar';
import { cx } from '../kit/cx';
import { Dock } from '../hud/Dock';
import { Icon } from '../hud/Icon';
import { useUi } from '../state';
import { nextMilestone } from '../view';

/** Population goals: progress to the next one, then every goal with its rewards and unlocks. */
export function MilestonesPanel({ onClose }: { onClose: () => void }) {
  const { game } = useUi();
  const ms = game.milestones.value;
  const pop = game.stats.value.population;
  const next = nextMilestone(ms, pop);
  return (
    <Dock side="left" class="hud-goals" title={t('goals.title')} tone="yellow" onClose={onClose}>
      {next ? (
        <div class="hud-goals__next">
          <span class="hud-caption">{t('goals.next')}</span>
          <strong class="hud-goals__nextname">{t(next.milestone.nameKey)}</strong>
          <Bar level="good" value={next.fraction} aria-label={t('goals.progress', { now: pop, target: next.milestone.population })} />
          <span class="hud-goals__progress">{t('goals.progress', { now: formatNumber(pop), target: formatNumber(next.milestone.population) })}</span>
        </div>
      ) : (
        <p class="hud-goals__next">{t('goals.all')}</p>
      )}
      <ol class="hud-goals__list">
        {ms.map((m) => (
          <li key={m.n} class={cx('hud-goal', m.reached && 'is-reached', next?.milestone.n === m.n && 'is-next')}>
            <span class="hud-goal__mark" aria-hidden="true">
              <Icon path={m.reached ? 'icons/game/checkmark' : 'icons/game/star'} />
            </span>
            <div class="hud-goal__body">
              <div class="hud-goal__head">
                <strong>
                  {t('goals.stage', { n: m.n })} · {t(m.nameKey)}
                </strong>
                <span class="hud-num">{formatNumber(m.population)}</span>
              </div>
              <ul class="hud-chips">
                {m.reached && <li class="hud-chip hud-chip--ok">{t('goals.reached')}</li>}
                {m.reward > 0 && <li class="hud-chip hud-chip--money">{t('goals.reward', { cost: formatMoney(m.reward) })}</li>}
                {m.parcels > 0 && <li class="hud-chip">{t('goals.parcels', { n: m.parcels })}</li>}
                {m.unlockKeys.map((k) => (
                  <li key={k} class="hud-chip">
                    {t(k)}
                  </li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ol>
    </Dock>
  );
}
