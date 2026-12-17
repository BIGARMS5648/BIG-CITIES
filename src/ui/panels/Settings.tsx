import { useEffect, useState } from 'preact/hooks';
import { t, type StringKey } from '../../content/i18n';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';
import { Slider } from '../kit/Slider';
import { Toggle } from '../kit/Toggle';
import { cx } from '../kit/cx';
import { playUi } from '../kit/sound';
import { ACTION_IDS, AUTOSAVE_CHOICES, BUSES, CAMERA_KEYS, DEFAULT_KEYS, QUALITIES, RENDER_SCALES, UI_SCALE_MAX, UI_SCALE_MIN, type ActionId } from '../../settings/settings';
import { bindingOf, findConflict, keyCaps, keyLabel, rebind, type Conflict } from '../keys';
import { useUi, useUiScale } from '../state';
import { percent } from '../view';
import { Segmented, SettingRow } from './Fields';
import { useScrollEdges } from '../hud/scroll';

export type SettingsTab = 'graphics' | 'sound' | 'game' | 'controls';
type Tab = SettingsTab;
const TABS: readonly { id: Tab; label: StringKey }[] = [
  { id: 'graphics', label: 'set.tab.graphics' },
  { id: 'sound', label: 'set.tab.sound' },
  { id: 'game', label: 'set.tab.game' },
  { id: 'controls', label: 'set.tab.controls' },
];

function Caps({ binding }: { binding: string }) {
  return (
    <span class="hud-caps">
      {keyCaps(binding).map((c, i) => (
        <kbd key={i} class="hud-kbd">
          {c}
        </kbd>
      ))}
    </span>
  );
}

function Graphics() {
  const { game } = useUi();
  const s = game.settings.value;
  const shown = useUiScale();
  return (
    <>
      <SettingRow label={t('set.quality')} hint={t('set.quality.hint')}>
        <Segmented label={t('set.quality')} value={s.quality} onChange={(quality) => game.updateSettings({ quality })} choices={QUALITIES.map((q) => ({ value: q, label: t(`set.quality.${q}`) }))} />
      </SettingRow>
      <SettingRow label={t('set.render')} hint={t('set.render.hint')}>
        <Segmented label={t('set.render')} value={s.renderScale} onChange={(renderScale) => game.updateSettings({ renderScale })} choices={RENDER_SCALES.map((r) => ({ value: r, label: percent(r, 2) }))} />
      </SettingRow>
      <SettingRow label={t('set.uiScale')} hint={t('set.uiScale.hint')}>
        <Slider aria-label={t('set.uiScale')} value={Math.round(s.uiScale * 100)} min={UI_SCALE_MIN * 100} max={UI_SCALE_MAX * 100} step={5} ticks={10} onChange={(v) => game.updateSettings({ uiScale: v / 100 })} format={(v) => percent(v / 100, 2)} />
        {shown < s.uiScale && <p class="hud-note" data-clamped>{t('set.uiScale.clamped', { pct: percent(shown) })}</p>}
      </SettingRow>
    </>
  );
}

function Sound() {
  const { game } = useUi();
  const s = game.settings.value;
  return (
    <>
      {BUSES.map((bus) => (
        <SettingRow key={bus} label={t(`set.vol.${bus}`)}>
          <Slider aria-label={t(`set.vol.${bus}`)} value={Math.round(s.volumes[bus] * 100)} onChange={(v) => game.updateSettings({ volumes: { ...s.volumes, [bus]: v / 100 } })} format={(v) => percent(v / 100)} />
        </SettingRow>
      ))}
    </>
  );
}

function GameTab() {
  const { game } = useUi();
  const s = game.settings.value;
  return (
    <>
      <SettingRow label={t('set.lang')}>
        <Segmented label={t('set.lang')} value={s.locale} onChange={(locale) => game.updateSettings({ locale })} choices={[{ value: 'ko', label: t('set.lang.ko') }, { value: 'en', label: t('set.lang.en') }]} />
      </SettingRow>
      <SettingRow label={t('set.autosave')}>
        <Segmented label={t('set.autosave')} value={s.autosaveMin} onChange={(autosaveMin) => game.updateSettings({ autosaveMin })} choices={AUTOSAVE_CHOICES.map((m) => ({ value: m, label: m === 0 ? t('set.autosave.off') : t('set.autosave.min', { n: m }) }))} />
      </SettingRow>
      <SettingRow label={t('set.edgeScroll')}>
        <Toggle checked={s.edgeScroll} onChange={(edgeScroll) => game.updateSettings({ edgeScroll })} aria-label={t('set.edgeScroll')} />
      </SettingRow>
      <SettingRow label={t('set.palette')} hint={t('set.palette.hint')}>
        <Toggle checked={s.palette === 'cb'} onChange={(on) => game.updateSettings({ palette: on ? 'cb' : 'default' })} aria-label={t('set.palette')} />
      </SettingRow>
    </>
  );
}

function Controls() {
  const { game } = useUi();
  const keys = game.settings.value.keys;
  const [capturing, setCapturing] = useState<ActionId | null>(null);
  const [pending, setPending] = useState<{ action: ActionId; binding: string; conflict: Conflict } | null>(null);

  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' && keys[capturing] !== 'Escape' && capturing !== 'cancel') {
        setCapturing(null);
        return;
      }
      const binding = bindingOf(e);
      if (!binding) return;
      const conflict = findConflict(keys, capturing, binding);
      setCapturing(null);
      if (conflict) {
        playUi('error');
        setPending({ action: capturing, binding, conflict });
      } else {
        playUi('toggle');
        game.updateSettings({ keys: rebind(keys, capturing, binding) });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capturing, keys]);

  return (
    <>
      <p class="hud-note">{t('set.keys.hint')}</p>
      <ul class="hud-keys">
        {ACTION_IDS.map((a) => (
          <li key={a} class="hud-keys__row">
            <span class="hud-keys__name">{t(`action.${a}`)}</span>
            <button type="button" class={cx('hud-keybtn', capturing === a && 'is-capturing')} aria-label={t('set.keys.change', { action: t(`action.${a}`) })} onClick={() => (playUi('click'), setPending(null), setCapturing(capturing === a ? null : a))}>
              {capturing === a ? <span class="hud-keybtn__wait">{t('set.keys.press')}</span> : <Caps binding={keys[a]} />}
            </button>
          </li>
        ))}
      </ul>
      {pending && (
        <div class="hud-confirm" role="alert">
          {pending.conflict.kind === 'action' ? (
            <p>{t('set.keys.conflict.body', { key: keyLabel(pending.binding), action: t(`action.${pending.conflict.action}`) })}</p>
          ) : (
            <p>{t('set.keys.reserved', { key: keyLabel(pending.binding) })}</p>
          )}
          <div class="hud-confirm__actions">
            <Button size="sm" onClick={() => setPending(null)}>
              {pending.conflict.kind === 'action' ? t('common.cancel') : t('common.ok')}
            </Button>
            {pending.conflict.kind === 'action' && (
              <Button
                size="sm"
                variant="primary"
                data-autofocus
                onClick={() => {
                  game.updateSettings({ keys: rebind(keys, pending.action, pending.binding) });
                  setPending(null);
                }}
              >
                {t('set.keys.swap')}
              </Button>
            )}
          </div>
        </div>
      )}
      <h3 class="hud-subhead">{t('set.keys.camera')}</h3>
      <ul class="hud-keys">
        {CAMERA_KEYS.map((c) => (
          <li key={c.id} class="hud-keys__row is-fixed">
            <span class="hud-keys__name">{t(`cam.${c.id}`)}</span>
            <span class="hud-caps">
              {c.keys.map((k) => (
                <kbd key={k} class="hud-kbd">
                  {keyLabel(k)}
                </kbd>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Settings dialog: graphics, sound (five buses), game, controls (rebinding with conflict checks). */
export function SettingsModal({ onClose }: { onClose: () => void }) {
  const scroll = useScrollEdges();
  const { game, ui } = useUi();
  const tab = ui.settingsTab.value;
  const setTab = (v: Tab) => (ui.settingsTab.value = v);
  return (
    <Modal open title={t('set.title')} onClose={onClose} class="hud-modal hud-modal--settings">
      <Segmented class="hud-modal__tabs" label={t('set.title')} value={tab} onChange={setTab} choices={TABS.map((x) => ({ value: x.id, label: t(x.label) }))} />
      <div class="hud-modal__scroll hud-scroll hud-settings" data-scroll="settings" ref={scroll}>
        {tab === 'graphics' ? <Graphics /> : tab === 'sound' ? <Sound /> : tab === 'game' ? <GameTab /> : <Controls />}
      </div>
      {tab === 'controls' && (
        <div class="hud-modal__foot">
          <Button size="sm" icon="icons/board/arrow-counterclockwise" onClick={() => game.updateSettings({ keys: { ...DEFAULT_KEYS } })}>
            {t('set.keys.reset')}
          </Button>
        </div>
      )}
    </Modal>
  );
}
