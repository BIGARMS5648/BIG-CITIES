import { useEffect, useRef, useState } from 'preact/hooks';
import { formatGameDate, formatMoney, formatNumber, t } from '../../content/i18n';
import { IconButton } from '../kit/IconButton';
import { Panel } from '../kit/Panel';
import { Tooltip } from '../kit/Tooltip';
import { cx } from '../kit/cx';
import { playUi } from '../kit/sound';
import type { SpeedIndex } from '../../sim/protocol';
import { keyLabel } from '../keys';
import { toggleDock, useUi } from '../state';
import { clockLabel, percent, signedMoney } from '../view';
import { Icon } from './Icon';

const SPEEDS: readonly { speed: SpeedIndex; icon: string; label: 'hud.speed.pause' | 'hud.speed.play' | 'hud.speed.fast' | 'hud.speed.faster'; action: 'pause' | 'speed1' | 'speed2' | 'speed3' }[] = [
  { speed: 0, icon: 'icons/game/pause', label: 'hud.speed.pause', action: 'pause' },
  { speed: 1, icon: 'ui/extra/icon-play-dark', label: 'hud.speed.play', action: 'speed1' },
  { speed: 2, icon: 'icons/game/fast-forward', label: 'hud.speed.fast', action: 'speed2' },
  { speed: 3, icon: 'icons/game/next', label: 'hud.speed.faster', action: 'speed3' },
];

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Counts towards `target` over ~0.45 s and reports which way it last moved (for a colour flash). */
function useCountUp(target: number): { shown: number; flash: 'up' | 'down' | null } {
  const [shown, setShown] = useState(target);
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    if (start === target) return;
    from.current = target;
    setFlash(target > start ? 'up' : 'down');
    const clear = window.setTimeout(() => setFlash(null), 700);
    if (reducedMotion()) {
      setShown(target);
      return () => window.clearTimeout(clear);
    }
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 450);
      const e = 1 - (1 - k) ** 3;
      setShown(Math.round(start + (target - start) * e));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(clear);
      setShown(target);
    };
  }, [target]);
  return { shown, flash };
}

function CityBlock() {
  const { game } = useUi();
  const s = game.stats.value;
  const name = game.cityName.value;
  return (
    <Panel class="hud-top__city" data-widget="city">
      <div class="hud-top__row">
        <strong class="hud-city__name" title={name} data-clip="ellipsis">
          {name}
        </strong>
        {game.sandbox.value && <span class="hud-chip">{t('hud.sandbox')}</span>}
        <span class="hud-stat" role="group" title={t('hud.pop.label')} aria-label={t('hud.pop.label')}>
          <Icon path="icons/game/singleplayer" />
          <span class="hud-num hud-num--pop">{formatNumber(s.population)}</span>
        </span>
        <span class="hud-stat" role="group" title={t('hud.happy.label')} aria-label={t('hud.happy.label')}>
          <Icon path="icons/board/suit-hearts" class="hud-ico--happy" />
          <span class="hud-num hud-num--pct">{percent(s.happiness)}</span>
        </span>
      </div>
    </Panel>
  );
}

function TimeBlock() {
  const { game } = useUi();
  const d = game.date.value;
  const speed = game.stats.value.speed;
  const keys = game.settings.value.keys;
  return (
    <Panel class="hud-top__time" data-widget="time">
      <div class="hud-top__row">
        <span class="hud-date">{formatGameDate(d.year, d.month, d.week)}</span>
        <span class="hud-clock">{clockLabel(d.hour, d.minute)}</span>
        <div class="hud-speed" role="group" aria-label={t('hud.speed.group')}>
          {SPEEDS.map((sp) => (
            <Tooltip key={sp.speed} title={t(sp.label)} shortcut={keyLabel(keys[sp.action])}>
              <IconButton shape="round" size="sm" variant={speed === sp.speed ? 'primary' : 'secondary'} icon={sp.icon} label={t(sp.label)} pressed={speed === sp.speed} onClick={() => game.setSpeed(sp.speed)} />
            </Tooltip>
          ))}
        </div>
      </div>
    </Panel>
  );
}

function MoneyBlock() {
  const { game, ui } = useUi();
  const s = game.stats.value;
  const { shown, flash } = useCountUp(s.money);
  const net = s.weeklyIncome - s.weeklyExpense;
  const open = ui.dock.value === 'budget';
  return (
    <Panel class="hud-top__money" data-widget="money">
      <Tooltip title={t('hud.budget.open')}>
        <button
          type="button"
          class={cx('hud-money', open && 'is-open')}
          aria-expanded={open}
          onClick={() => {
            playUi(open ? 'close' : 'open');
            toggleDock(ui, 'budget');
          }}
        >
          <Icon path="icons/game-x/coin" class="hud-ico--coin" />
          <span class={cx('hud-num', 'hud-num--money', shown < 0 && 'is-neg', flash && `is-flash-${flash}`)}>{formatMoney(shown)}</span>
          <span class={cx('hud-net', net < 0 ? 'is-neg' : 'is-pos')}>{t('hud.net.week', { v: signedMoney(net) })}</span>
        </button>
      </Tooltip>
    </Panel>
  );
}

/** The top bar: city at the left, calendar and speed in the middle, money (opens the budget) at the right. */
export function TopBar() {
  return (
    <div class="hud-top">
      <CityBlock />
      <TimeBlock />
      <MoneyBlock />
    </div>
  );
}
