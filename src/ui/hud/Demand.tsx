import { formatNumber, t, type StringKey } from '../../content/i18n';
import { Bar, type BarLevel } from '../kit/Bar';
import { Panel } from '../kit/Panel';
import { useUi } from '../state';
import { demandBars } from '../view';
import { Icon } from './Icon';

const ROWS: readonly { id: 'res' | 'com' | 'ind' | 'off'; label: StringKey; icon: string; level: BarLevel }[] = [
  { id: 'res', label: 'hud.demand.res', icon: 'icons/board/structure-house', level: 'good' },
  { id: 'com', label: 'hud.demand.com', icon: 'icons/game/shopping-basket', level: 'info' },
  { id: 'ind', label: 'hud.demand.ind', icon: 'icons/board/resource-iron', level: 'warn' },
  { id: 'off', label: 'hud.demand.off', icon: 'icons/game-x/cpu', level: 'info' },
];

/**
 * Zone demand as two-sided bars: to the right of the centre the zone is wanted, to the left there is
 * too much of it. Offices appear once they are unlocked.
 */
export function Demand() {
  const { game } = useUi();
  const d = game.stats.value.demand;
  const rows = ROWS.filter((r) => r.id !== 'off' || game.officeUnlocked.value);
  return (
    <Panel class="hud-demand" data-widget="demand" aria-label={t('hud.demand.title')}>
      <h2 class="hud-caption">{t('hud.demand.title')}</h2>
      <ul class="hud-demand__rows">
        {rows.map((r) => {
          const v = d[r.id];
          const { neg, pos } = demandBars(v);
          const name = t(r.label);
          return (
            <li key={r.id} class={`hud-demand__row hud-demand__row--${r.id}`} title={t('hud.demand.value', { name, v: formatNumber(Math.round(v * 100)) })}>
              <Icon path={r.icon} />
              <span class="hud-demand__label">{name}</span>
              <span class="hud-demand__bars" role="meter" aria-label={name} aria-valuemin={-100} aria-valuemax={100} aria-valuenow={Math.round(v * 100)}>
                <Bar size="sm" level="neutral" value={neg} class="hud-demand__neg" aria-hidden="true" />
                <Bar size="sm" level={r.level} value={pos} class="hud-demand__pos" aria-hidden="true" />
              </span>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
