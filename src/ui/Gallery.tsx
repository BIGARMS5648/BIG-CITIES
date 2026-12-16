import { render } from 'preact';
import { useState } from 'preact/hooks';
import { Bar, type BarLevel } from './kit/Bar';
import { Button, type ButtonSize, type ButtonVariant, type ForcedState } from './kit/Button';
import { IconButton } from './kit/IconButton';
import { Modal } from './kit/Modal';
import { Panel, type PanelTone } from './kit/Panel';
import { Slider } from './kit/Slider';
import { Tabs } from './kit/Tabs';
import { toast, ToastHost, ToastView, type ToastLevel } from './kit/Toast';
import { Toggle } from './kit/Toggle';
import { Tooltip } from './kit/Tooltip';
import { formatMoney, locale, setLocale, t } from '../content/i18n';

const VARIANTS: readonly ButtonVariant[] = ['primary', 'secondary', 'danger', 'ghost'];
const SIZES: readonly ButtonSize[] = ['sm', 'md', 'lg'];
const STATES: readonly (ForcedState | 'default' | 'disabled')[] = ['default', 'hover', 'pressed', 'focus', 'disabled'];
const TONES: readonly PanelTone[] = ['blue', 'green', 'yellow', 'red', 'grey'];
const LEVELS: readonly ToastLevel[] = ['info', 'good', 'warn', 'bad'];
const BAR_LEVELS: readonly BarLevel[] = ['info', 'good', 'warn', 'bad', 'neutral'];

function stateAttrs(state: string) {
  return state === 'disabled' ? { disabled: true } : state === 'default' ? {} : { 'data-state': state as ForcedState };
}

function Section({ title, children, class: cls }: { title: string; children: preact.ComponentChildren; class?: string }) {
  return (
    <section class={`gal-section ${cls ?? ''}`}>
      <h2 class="gal-h2">{title}</h2>
      {children}
    </section>
  );
}

function Cell({ label, children }: { label: string; children: preact.ComponentChildren }) {
  return (
    <div class="gal-cell">
      <div class="gal-cell__body">{children}</div>
      <div class="gal-cell__label">{label}</div>
    </div>
  );
}

function ButtonMatrix() {
  return (
    <div class="gal-matrix">
      <div />
      {STATES.map((s) => (
        <div key={s} class="gal-colhead">
          {t(`gallery.state.${s}`)}
        </div>
      ))}
      {VARIANTS.map((v) => [
        <div key={`${v}-h`} class="gal-rowhead">
          {t(`gallery.variant.${v}`)}
        </div>,
        ...STATES.map((s) => (
          <div key={`${v}-${s}`} class="gal-matrix__cell">
            <Button variant={v} {...stateAttrs(s)}>
              {t(`gallery.variant.${v}`)}
            </Button>
          </div>
        )),
      ])}
    </div>
  );
}

function SizeRow() {
  return (
    <div class="gal-row">
      {SIZES.map((s) => (
        <Cell key={s} label={t(`gallery.size.${s}`)}>
          <Button variant="primary" size={s} icon="icons/game/save">
            {t('common.ok')}
          </Button>
        </Cell>
      ))}
      {SIZES.map((s) => (
        <Cell key={`i${s}`} label={t(`gallery.size.${s}`)}>
          <IconButton size={s} icon="icons/game/wrench" label={t('gallery.icon.road')} />
        </Cell>
      ))}
    </div>
  );
}

function IconRow() {
  return (
    <div class="gal-matrix gal-matrix--icons">
      {(['square', 'round'] as const).map((shape) => [
        <div key={`${shape}-h`} class="gal-rowhead" />,
        ...STATES.map((s) => (
          <div key={`${shape}-${s}`} class="gal-matrix__cell">
            <IconButton shape={shape} variant={shape === 'round' ? 'primary' : 'secondary'} icon={shape === 'round' ? 'icons/game/pause' : 'icons/game/trashcan'} label={t('gallery.icon.bulldoze')} {...stateAttrs(s)} />
          </div>
        )),
      ])}
    </div>
  );
}

function Controls() {
  const [vol, setVol] = useState(60);
  const [scale, setScale] = useState(1);
  const [grid, setGrid] = useState(true);
  const [tab, setTab] = useState('roads');
  return (
    <div class="gal-controls">
      <Panel class="gal-fill">
        <div class="gal-stack">
          <Toggle checked={false} onChange={() => undefined} label={t('gallery.toggle.sound')} />
          <Toggle checked={grid} onChange={setGrid} label={t('gallery.toggle.grid')} />
          <Toggle checked onChange={() => undefined} data-state="hover" label={t('gallery.state.hover')} />
          <Toggle checked={false} onChange={() => undefined} data-state="focus" label={t('gallery.state.focus')} />
          <Toggle checked={false} onChange={() => undefined} disabled label={t('gallery.toggle.disabled')} />
        </div>
      </Panel>
      <Panel class="gal-fill">
        <div class="gal-stack">
          <Slider aria-label={t('gallery.slider.volume')} value={vol} onChange={setVol} format={(v) => `${v}%`} />
          <Slider aria-label={t('gallery.slider.scale')} value={scale} onChange={setScale} min={0.75} max={1.5} step={0.05} ticks={4} format={(v) => `×${v.toFixed(2)}`} />
          <Slider aria-label={t('gallery.state.hover')} value={35} onChange={() => undefined} data-state="hover" />
          <Slider aria-label={t('gallery.state.focus')} value={70} onChange={() => undefined} data-state="focus" />
          <Slider aria-label={t('gallery.state.disabled')} value={50} onChange={() => undefined} disabled />
        </div>
      </Panel>
      <Tabs
        class="gal-fill"
        aria-label={t('gallery.section.controls')}
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'roads', label: t('gallery.tabs.roads') },
          { id: 'zones', label: t('gallery.tabs.zones') },
          { id: 'services', label: t('gallery.tabs.services') },
          { id: 'locked', label: t('gallery.state.disabled'), disabled: true },
        ]}
      >
        <p class="gal-p">{t(`gallery.tabs.${tab as 'roads' | 'zones' | 'services'}Body`)}</p>
      </Tabs>
    </div>
  );
}

function Panels() {
  const [open, setOpen] = useState(false);
  return (
    <div class="gal-panels">
      <Panel class="gal-w320">
        <strong class="gal-strong">{t('gallery.panel.plain')}</strong>
        <p class="gal-p">{t('gallery.panel.plainBody')}</p>
      </Panel>
      {TONES.map((tone) => (
        <Panel key={tone} class="gal-w320" tone={tone} title={t(tone === 'red' ? 'gallery.panel.red' : tone === 'yellow' ? 'gallery.panel.yellow' : tone === 'green' ? 'gallery.panel.green' : 'gallery.panel.titled')}>
          <p class="gal-p">{t('gallery.panel.titledBody')}</p>
        </Panel>
      ))}
      <div class="gal-stack gal-w320">
        <Button variant="primary" onClick={() => setOpen(true)}>
          {t('gallery.modal.open')}
        </Button>
        <Button variant="secondary" onClick={() => toast(t('gallery.toast.info'))}>
          {t('gallery.toast.show')}
        </Button>
        <Tooltip title={t('gallery.tooltip.title')} lines={[t('gallery.tooltip.body')]} shortcut="R">
          <Button variant="ghost" data-testid="live-tip">
            {t('gallery.tooltip.live')}
          </Button>
        </Tooltip>
      </div>
      <div class="gal-tip">
        <Tooltip forceOpen title={t('gallery.tooltip.title')} lines={[t('gallery.tooltip.body')]} cost={t('gallery.tooltip.cost')} shortcut="R">
          <Button variant="ghost">{t('gallery.tooltip.target')}</Button>
        </Tooltip>
      </div>
      <div class="gal-frames">
        <Panel class="gal-tiny" title={t('gallery.panel.tiny')} />
        <Panel class="gal-tall" tone="green" title={t('gallery.panel.tall')}>
          <p class="gal-p">{t('gallery.panel.titledBody')}</p>
        </Panel>
        <div class="gal-display k-display">{t('gallery.display.sample')}</div>
      </div>
      <Modal
        open={open}
        title={t('gallery.modal.title')}
        tone="red"
        onClose={() => setOpen(false)}
        actions={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" onClick={() => setOpen(false)} data-autofocus>
              {t('gallery.modal.confirm')}
            </Button>
          </>
        }
      >
        {t('gallery.modal.body')}
      </Modal>
    </div>
  );
}

function Feedback() {
  return (
    <div class="gal-feedback">
      <div class="gal-stack">
        {LEVELS.map((level) => (
          <ToastView key={level} item={{ id: -1, message: t(`gallery.toast.${level}`), level, duration: 0 }} />
        ))}
      </div>
      <Panel class="gal-fill">
        <div class="gal-stack">
          {BAR_LEVELS.map((level, i) => (
            <Bar key={level} level={level} value={0.2 + i * 0.18} ghost={i === 1 ? 0.85 : undefined} aria-label={t('gallery.bar.happiness')} />
          ))}
          <Bar size="sm" level="good" value={0.65} ghost={0.9} aria-label={t('gallery.bar.power')} />
          <Bar size="sm" level="warn" value={0.03} aria-label={t('gallery.bar.water')} />
          <Bar size="sm" level="bad" value={1} aria-label={t('gallery.bar.budget')} />
        </div>
      </Panel>
    </div>
  );
}

function TopBar() {
  const [speed, setSpeed] = useState(1);
  const speeds = [
    { id: 0, icon: 'icons/game/pause', label: t('hud.speed.pause') },
    { id: 1, icon: 'ui/extra/icon-play-dark', label: t('hud.speed.play') },
    { id: 2, icon: 'icons/game/fast-forward', label: t('hud.speed.fast') },
    { id: 3, icon: 'icons/game/next', label: t('hud.speed.faster') },
  ];
  return (
    <Panel class="gal-topbar">
      <div class="gal-topbar__row">
        <div class="gal-stat">
          <span class="gal-stat__v">{t('hud.population', { n: 12480 })}</span>
        </div>
        <div class="gal-stat">
          <span class="gal-stat__k">{t('hud.money')}</span>
          <span class="gal-stat__v gal-stat__v--money">{formatMoney(84200)}</span>
        </div>
        <div class="gal-stat">
          <span class="gal-stat__v">{locale.value === 'ko' ? '3년 4월 2주' : 'Year 3 · Apr · Week 2'}</span>
        </div>
        <div class="gal-speed" role="group" aria-label={t('hud.speed.play')}>
          {speeds.map((s) => (
            <IconButton key={s.id} shape="round" size="sm" variant={speed === s.id ? 'primary' : 'secondary'} icon={s.icon} label={s.label} pressed={speed === s.id} onClick={() => setSpeed(s.id)} />
          ))}
        </div>
      </div>
    </Panel>
  );
}

function BudgetRows() {
  const [vals, setVals] = useState([9, 70, 55, 40]);
  const rows = [
    { k: 'gallery.budget.road', icon: 'icons/game/wrench', level: 'info' },
    { k: 'gallery.budget.fire', icon: 'icons/game/exclamation', level: 'bad' },
    { k: 'gallery.budget.police', icon: 'icons/game/target', level: 'info' },
    { k: 'gallery.budget.edu', icon: 'icons/game/star', level: 'good' },
  ] as const;
  return (
    <Panel title={t('gallery.bar.budget')} class="gal-budget">
      <div class="gal-budget__rows">
        {rows.map((r, i) => (
          <div key={r.k} class="gal-budget__row">
            <span class="gal-budget__label">{t(r.k)}</span>
            <Slider aria-label={t(r.k)} value={vals[i]} onChange={(v) => setVals(vals.map((x, j) => (j === i ? v : x)))} format={(v) => `${v}%`} />
            <Bar size="sm" level={r.level} value={(vals[i] ?? 0) / 100} aria-label={t(r.k)} />
          </div>
        ))}
      </div>
    </Panel>
  );
}

function Context({ kind }: { kind: 'mid' | 'bright' }) {
  return (
    <div class={`gal-stage gal-stage--${kind}`}>
      <div class="gal-stage__label">{t(`gallery.backdrop.${kind}`)}</div>
      <div class="gal-context">
        <TopBar />
        <BudgetRows />
      </div>
    </div>
  );
}

export function Gallery() {
  return (
    <div class="gal">
      <header class="gal-head">
        <div>
          <h1 class="gal-h1">{t('gallery.title')}</h1>
          <p class="gal-hint">{t('gallery.hint')}</p>
        </div>
        <Button size="sm" onClick={() => setLocale(locale.value === 'ko' ? 'en' : 'ko')}>
          {locale.value === 'ko' ? 'English' : '한국어'}
        </Button>
      </header>
      <div class="gal-stage gal-stage--mid">
        <Section title={t('gallery.section.buttons')}>
          <ButtonMatrix />
          <div class="gal-gap" />
          <SizeRow />
          <div class="gal-gap" />
          <IconRow />
        </Section>
        <Section title={t('gallery.section.controls')}>
          <Controls />
        </Section>
        <Section title={t('gallery.section.panels')}>
          <Panels />
        </Section>
        <Section title={t('gallery.section.feedback')}>
          <Feedback />
        </Section>
      </div>
      <Section title={t('gallery.section.context')} class="gal-section--wide">
        <div class="gal-contexts">
          <Context kind="mid" />
          <Context kind="bright" />
        </div>
      </Section>
      <ToastHost />
    </div>
  );
}

/** Renders the gallery into `root`; the returned function unmounts it. */
export function mountGallery(root: HTMLElement): () => void {
  render(<Gallery />, root);
  return () => render(null, root);
}
