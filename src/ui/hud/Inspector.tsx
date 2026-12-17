import type { ComponentChildren } from 'preact';
import { formatMoney, t, type StringKey } from '../../content/i18n';
import { Bar } from '../kit/Bar';
import { Button } from '../kit/Button';
import { cx } from '../kit/cx';
import type { InspectView, PlaceRef, ZoneKind } from '../model';
import { useUi } from '../state';
import { percent } from '../view';
import { Dock } from './Dock';
import { Icon } from './Icon';
import { playUi } from '../kit/sound';

const ZONE_NAME: Record<ZoneKind, StringKey> = {
  resLow: 'build.zone.resLow.name',
  resHigh: 'build.zone.resHigh.name',
  comLow: 'build.zone.comLow.name',
  comHigh: 'build.zone.comHigh.name',
  industry: 'build.zone.industry.name',
  office: 'build.zone.office.name',
};
const STATE_NAME: Record<'building' | 'active' | 'abandoned' | 'burning', StringKey> = {
  building: 'insp.state.building',
  active: 'insp.state.active',
  abandoned: 'insp.state.abandoned',
  burning: 'insp.state.burning',
};

function Row({ label, children }: { label: StringKey; children: ComponentChildren }) {
  return (
    <div class="hud-kv">
      <dt class="hud-kv__k">{t(label)}</dt>
      <dd class="hud-kv__v">{children}</dd>
    </div>
  );
}

function Supply({ on }: { on: boolean }) {
  return (
    <span class={cx('hud-supply', on ? 'is-on' : 'is-off')}>
      <Icon path={on ? 'icons/game/checkmark' : 'icons/game/cross'} />
      {t(on ? 'insp.connected' : 'insp.missing')}
    </span>
  );
}

/** A 0..1 value as a bar and a percentage; `higherIsWorse` colours a full bar red (traffic). */
function Meter({ v, higherIsWorse }: { v: number; higherIsWorse?: boolean }) {
  const good = higherIsWorse ? 1 - v : v;
  return (
    <span class="hud-meter">
      <Bar size="sm" level={good >= 0.6 ? 'good' : good >= 0.35 ? 'warn' : 'bad'} value={v} aria-hidden="true" />
      <span class="hud-num">{percent(v)}</span>
    </span>
  );
}

function Place({ p }: { p: PlaceRef }) {
  const { game } = useUi();
  return (
    <button type="button" class="hud-link" onClick={() => (playUi('click'), game.jumpTo(p.x, p.z))}>
      {t(p.labelKey)}
      <Icon path="icons/game/target" />
    </button>
  );
}

function Body({ v }: { v: InspectView }) {
  if (v.kind === 'building') {
    return (
      <dl class="hud-kvs">
        {v.zone && <Row label="insp.zone">{t(ZONE_NAME[v.zone])}</Row>}
        <Row label="insp.status">{t(STATE_NAME[v.state])}</Row>
        {v.households && <Row label="insp.households">{t('insp.occupancy', { now: v.households.now, max: v.households.max })}</Row>}
        {v.jobs && <Row label="insp.jobs">{t('insp.occupancy', { now: v.jobs.now, max: v.jobs.max })}</Row>}
        <Row label="insp.power"><Supply on={v.power} /></Row>
        <Row label="insp.water"><Supply on={v.water} /></Row>
        <Row label="insp.landValue"><Meter v={v.landValue} /></Row>
        <Row label="insp.satisfaction"><Meter v={v.satisfaction} /></Row>
      </dl>
    );
  }
  if (v.kind === 'vehicle') {
    return (
      <dl class="hud-kvs">
        <Row label="insp.purpose">{t(v.purposeKey)}</Row>
        <Row label="insp.from"><Place p={v.from} /></Row>
        <Row label="insp.to"><Place p={v.to} /></Row>
      </dl>
    );
  }
  return (
    <dl class="hud-kvs">
      <Row label="insp.road.load"><Meter v={v.load} higherIsWorse /></Row>
      <Row label="insp.road.upkeep"><span class="hud-num">{t('insp.road.perWeek', { cost: formatMoney(v.upkeep) })}</span></Row>
    </dl>
  );
}

/** Details of the building, vehicle or road the player clicked, docked at the right edge. */
export function Inspector({ view }: { view: InspectView }) {
  const { game } = useUi();
  const title = view.kind === 'road' ? t(view.typeKey) : t(view.nameKey);
  return (
    <Dock side="right" class="hud-inspector" title={title} tone="grey" onClose={() => game.closeInspect()}>
      {view.kind === 'building' && <p class="hud-level">{t('insp.level', { n: view.level })}</p>}
      <Body v={view} />
      <div class="hud-dock__actions">
        <Button size="sm" icon="icons/game/target" onClick={() => game.jumpTo(view.x, view.z)}>
          {t('insp.follow')}
        </Button>
      </div>
    </Dock>
  );
}
