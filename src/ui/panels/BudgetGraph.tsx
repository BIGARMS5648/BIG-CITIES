// Data drawing (allowed by the asset rule): the balance and the weekly income/expense over 12 weeks.
import { formatMoney, t, type StringKey } from '../../content/i18n';
import { cssVars } from '../kit/cx';
import { graphScale } from '../view';

const W = 400;
const H = 100;

function path(values: readonly number[], y: (v: number) => number): string {
  if (values.length === 0) return '';
  const dx = values.length > 1 ? W / (values.length - 1) : 0;
  return values.map((v, i) => `${i === 0 ? 'M' : 'L'}${(i * dx).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
}

function Chart({ heading, series }: { heading: StringKey; series: readonly { values: readonly number[]; cls: string; label: StringKey }[] }) {
  const s = graphScale(series.map((x) => x.values), H);
  const zero = s.y(0);
  return (
    <figure class="hud-graph">
      <figcaption class="hud-graph__head">
        <span class="hud-caption">{t(heading)}</span>
        <span class="hud-graph__legend">
          {series.map((x) => (
            <span key={x.label} class={`hud-graph__key ${x.cls}`}>
              {t(x.label)}
            </span>
          ))}
        </span>
      </figcaption>
      <div class="hud-graph__plot">
        <div class="hud-graph__axis" aria-hidden="true">
          {s.ticks.map((v) => (
            <span key={v} class="hud-graph__tick" style={cssVars({ '--y': s.y(v) / H })}>
              {formatMoney(v)}
            </span>
          ))}
        </div>
        <svg class="hud-graph__svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={t(heading)}>
          <line class="hud-graph__zero" x1={0} x2={W} y1={zero} y2={zero} vector-effect="non-scaling-stroke" />
          {series.map((x) => (
            <path key={x.label} class={`hud-graph__line ${x.cls}`} d={path(x.values, s.y)} vector-effect="non-scaling-stroke" />
          ))}
        </svg>
      </div>
    </figure>
  );
}

export function BudgetGraph({ history }: { history: { money: readonly number[]; income: readonly number[]; expense: readonly number[] } }) {
  return (
    <div class="hud-graphs">
      <Chart heading="budget.graph" series={[{ values: history.money, cls: 'is-money', label: 'budget.graph.money' }]} />
      <Chart
        heading="budget.net"
        series={[
          { values: history.income, cls: 'is-income', label: 'budget.graph.income' },
          { values: history.expense, cls: 'is-expense', label: 'budget.graph.expense' },
        ]}
      />
    </div>
  );
}
