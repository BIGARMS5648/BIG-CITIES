import { useState } from 'preact/hooks';
import { formatMoney, t, type StringKey } from '../../content/i18n';
import { Button } from '../kit/Button';
import { Slider } from '../kit/Slider';
import { cx } from '../kit/cx';
import { Dock } from '../hud/Dock';
import { Icon } from '../hud/Icon';
import { SERVICE_MAX, SERVICE_MIN, TAX_MAX, TAX_MIN, TAX_ZONES, type BudgetLine, type ZoneKind } from '../model';
import { say, useUi } from '../state';
import { budgetTotals, percent, signedMoney } from '../view';
import { BudgetGraph } from './BudgetGraph';
import { Segmented } from './Fields';

export type BudgetSection = 'overview' | 'taxes' | 'services' | 'loans';
type Section = BudgetSection;
const SECTIONS: readonly { id: Section; label: StringKey }[] = [
  { id: 'overview', label: 'budget.tab.overview' },
  { id: 'taxes', label: 'budget.tab.taxes' },
  { id: 'services', label: 'budget.tab.services' },
  { id: 'loans', label: 'budget.tab.loans' },
];
const ZONE_NAME: Record<ZoneKind, StringKey> = {
  resLow: 'build.zone.resLow.name',
  resHigh: 'build.zone.resHigh.name',
  comLow: 'build.zone.comLow.name',
  comHigh: 'build.zone.comHigh.name',
  industry: 'build.zone.industry.name',
  office: 'build.zone.office.name',
};

function Lines({ heading, lines, total, kind }: { heading: StringKey; lines: readonly BudgetLine[]; total: number; kind: 'income' | 'expense' }) {
  return (
    <section class="hud-lines">
      <h3 class="hud-lines__head">
        <span>{t(heading)}</span>
        <span class={cx('hud-num', kind === 'income' ? 'is-pos' : 'is-neg')}>{formatMoney(total)}</span>
      </h3>
      <ul class="hud-lines__list">
        {lines.map((l) => (
          <li key={l.id} class="hud-lines__row">
            <span>{t(l.labelKey)}</span>
            <span class="hud-num">{formatMoney(l.amount)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Overview() {
  const { game } = useUi();
  const b = game.budget.value;
  const tot = budgetTotals(b);
  return (
    <>
      <div class="hud-summary">
        <div class="hud-summary__item">
          <span class="hud-caption">{t('budget.money')}</span>
          <span class={cx('hud-summary__v', b.money < 0 && 'is-neg')}>{formatMoney(b.money)}</span>
        </div>
        <div class="hud-summary__item">
          <span class="hud-caption">{t('budget.net')}</span>
          <span class={cx('hud-summary__v', tot.net < 0 ? 'is-neg' : 'is-pos')}>{signedMoney(tot.net)}</span>
        </div>
      </div>
      <BudgetGraph history={b.history} />
      <div class="hud-lines-pair">
        <Lines heading="budget.income" lines={b.income} total={tot.income} kind="income" />
        <Lines heading="budget.expense" lines={b.expense} total={tot.expense} kind="expense" />
      </div>
    </>
  );
}

function Taxes() {
  const { game } = useUi();
  const b = game.budget.value;
  const zones = TAX_ZONES.filter((z) => z !== 'office' || game.officeUnlocked.value);
  return (
    <>
      <p class="hud-note">{t('budget.tax.hint')}</p>
      <div class="hud-sliders">
        {zones.map((z) => (
          <div key={z} class="hud-sliders__row">
            <span class="hud-sliders__label">{t(ZONE_NAME[z])}</span>
            <Slider aria-label={t(ZONE_NAME[z])} value={b.taxes[z]} min={TAX_MIN} max={TAX_MAX} onChange={(v) => game.setTax(z, v)} format={(v) => percent(v / 100)} />
          </div>
        ))}
      </div>
    </>
  );
}

function Services() {
  const { game } = useUi();
  return (
    <>
      <p class="hud-note">{t('budget.svc.hint')}</p>
      <div class="hud-sliders">
        {game.budget.value.services.map((s) => (
          <div key={s.id} class="hud-sliders__row hud-sliders__row--svc">
            <span class="hud-sliders__label">
              <Icon path={s.icon} />
              <span>
                {t(s.labelKey)}
                <span class="hud-sliders__sub">{t('budget.svc.cost', { cost: formatMoney((s.weeklyCost * s.pct) / 100) })}</span>
              </span>
            </span>
            <Slider aria-label={t(s.labelKey)} value={s.pct} min={SERVICE_MIN} max={SERVICE_MAX} step={5} onChange={(v) => game.setService(s.id, v)} format={(v) => percent(v / 100, SERVICE_MAX / 100)} />
          </div>
        ))}
      </div>
    </>
  );
}

function Loans() {
  const { game } = useUi();
  const b = game.budget.value;
  const [busy, setBusy] = useState(false);
  const act = async (call: () => Promise<{ ok: boolean; reason?: StringKey }>, okKey: StringKey, params?: Record<string, string>) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await call();
      if (r.ok) say(okKey, 'good', params);
      else say(r.reason ?? 'err.badCommand', 'bad');
    } catch {
      say('err.unexpected', 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h3 class="hud-subhead">{t('budget.loan.active')}</h3>
      {b.loans.length === 0 ? (
        <p class="hud-note">{t('budget.loan.none')}</p>
      ) : (
        <ul class="hud-loans">
          {b.loans.map((l) => (
            <li key={l.id} class="hud-loan">
              <div class="hud-loan__text">
                <strong>{t('budget.loan.tier', { n: l.tier })}</strong>
                <span class="hud-loan__sub">{t('budget.loan.remaining', { cost: formatMoney(l.remaining), weeks: l.weeksLeft })}</span>
              </div>
              <Button size="sm" disabled={busy} onClick={() => act(() => game.repayLoan(l.id), 'budget.loan.repaid')}>
                {t('budget.loan.repay')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <h3 class="hud-subhead">{t('budget.loan.offers')}</h3>
      <ul class="hud-loans">
        {b.offers.map((o) => (
          <li key={o.tier} class={cx('hud-loan', !o.unlocked && 'is-locked')}>
            <div class="hud-loan__text">
              <strong>
                {t('budget.loan.tier', { n: o.tier })} · <span class="hud-num">{formatMoney(o.amount)}</span>
              </strong>
              <span class="hud-loan__sub">{t('budget.loan.terms', { weeks: o.weeks, rate: o.ratePct })}</span>
              <span class="hud-loan__sub">{o.unlocked ? t('budget.loan.payment', { cost: formatMoney(o.weeklyPayment) }) : t('budget.loan.locked', { n: o.unlockMilestone })}</span>
            </div>
            {o.taken ? (
              <span class="hud-chip">{t('budget.loan.taken')}</span>
            ) : (
              <Button size="sm" variant="primary" disabled={!o.unlocked || busy} onClick={() => act(() => game.takeLoan(o.tier), 'budget.loan.got', { cost: formatMoney(o.amount) })}>
                {t('budget.loan.take')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/** The budget, docked at the left: overview with graphs and the weekly statement, taxes, services, loans. */
export function BudgetPanel({ onClose }: { onClose: () => void }) {
  const { ui } = useUi();
  const section = ui.budgetSection.value;
  const setSection = (v: Section) => (ui.budgetSection.value = v);
  return (
    <Dock
      side="left"
      class="hud-budget"
      title={t('budget.title')}
      onClose={onClose}
      head={<Segmented class="hud-dock__tabs" label={t('budget.title')} value={section} onChange={setSection} choices={SECTIONS.map((s) => ({ value: s.id, label: t(s.label) }))} />}
    >
      {section === 'overview' ? <Overview /> : section === 'taxes' ? <Taxes /> : section === 'services' ? <Services /> : <Loans />}
    </Dock>
  );
}
