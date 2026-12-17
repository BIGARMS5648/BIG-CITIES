import { useEffect, useMemo, useState } from 'preact/hooks';
import { t } from '../../content/i18n';
import { Button } from '../kit/Button';
import { IconButton } from '../kit/IconButton';
import { Panel } from '../kit/Panel';
import { Tooltip } from '../kit/Tooltip';
import { cx, cssVars } from '../kit/cx';
import { playUi } from '../kit/sound';
import type { MapPresetId } from '../../sim/mapgen/presets';
import type { PresetView } from '../model';
import { Segmented, TextField } from '../panels/Fields';
import { useUi } from '../state';
import { latestGate } from '../view';
import { previewUrl } from './mapPreview';

const MAX_SEED = 999999;
/** Wait this long after the last seed keystroke before asking for a preview. */
const PREVIEW_DEBOUNCE_MS = 200;

/** One map card: the generated preview, name, difficulty and a short description. */
function MapCard({ p, seed, selected, onPick }: { p: PresetView; seed: number; selected: boolean; onPick: () => void }) {
  const { game } = useUi();
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const gate = useMemo(latestGate, []);
  // Typing a seed asks for a preview only once the typing pauses; the old preview stays until the new
  // one arrives, and a late answer for an older seed is dropped.
  useEffect(() => {
    const id = gate.next();
    setBusy(true);
    const timer = setTimeout(() => {
      game.mapPreview(p.id, seed).then(
        (img) => gate.isLatest(id) && (setUrl(previewUrl(`${p.id}:${seed}`, img)), setBusy(false)),
        () => gate.isLatest(id) && setBusy(false),
      );
    }, PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [p.id, seed]);
  const name = t(p.nameKey);
  return (
    <button
      type="button"
      class={cx('hud-map', selected && 'is-selected')}
      aria-pressed={selected}
      onClick={() => {
        playUi('click');
        onPick();
      }}
    >
      <span class="hud-map__art" aria-hidden="true" />
      <span class={cx('hud-map__preview', !url && 'is-loading', url && busy && 'is-updating')} aria-busy={busy} role="img" aria-label={t('new.preview', { name })} style={url ? cssVars({ '--img': `url("${url}")` }) : undefined} />
      <span class="hud-map__head">
        <strong class="hud-map__name">{name}</strong>
        <span class={`hud-chip hud-chip--diff${p.difficulty}`}>{t(`new.diff.${p.difficulty}`)}</span>
      </span>
      <span class="hud-map__desc">{t(p.descKey)}</span>
    </button>
  );
}

/** New city: pick one of five maps (with its seed), standard or sandbox, and a name. */
export function NewGame() {
  const { game, ui } = useUi();
  const [preset, setPreset] = useState<MapPresetId>(game.presets[0]?.id ?? 'plains');
  const presetDef = game.presets.find((p) => p.id === preset);
  const [seedText, setSeedText] = useState<string | null>(null);
  const seed = seedText === null ? (presetDef?.seed ?? 1) : Math.min(MAX_SEED, Math.max(0, Number.parseInt(seedText, 10) || 0));
  const [sandbox, setSandbox] = useState(false);
  const [name, setName] = useState(t('new.cityName.default'));

  return (
    <div class="hud-screen hud-screen--dim" data-widget="newgame">
      <Panel class="hud-newgame" title={t('new.title')}>
        <h2 class="hud-caption">{t('new.map')}</h2>
        <div class="hud-maps">
          {game.presets.map((p) => (
            <MapCard key={p.id} p={p} seed={p.id === preset ? seed : p.seed} selected={p.id === preset} onPick={() => (setPreset(p.id), setSeedText(null))} />
          ))}
        </div>
        <div class="hud-newgame__options">
          <TextField label={t('new.cityName')} value={name} onInput={setName} maxLength={40} class="hud-newgame__name" />
          <div class="hud-newgame__seed">
            <TextField label={t('new.seed')} value={seedText ?? String(seed)} onInput={(v) => setSeedText(v.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" class="hud-newgame__seedfield" />
            <Tooltip title={t('new.dice')}>
              <IconButton size="sm" icon="icons/board/dice-3-d" label={t('new.dice')} onClick={() => setSeedText(String(Math.floor(Math.random() * MAX_SEED)))} />
            </Tooltip>
          </div>
          <div class="hud-field hud-newgame__mode">
            <span class="hud-field__label">{t('new.mode')}</span>
            <Segmented label={t('new.mode')} value={sandbox ? 'sandbox' : 'standard'} onChange={(m) => setSandbox(m === 'sandbox')} choices={[{ value: 'standard', label: t('new.standard') }, { value: 'sandbox', label: t('new.sandbox') }]} />
            <span class="hud-field__hint">{t(sandbox ? 'new.sandbox.hint' : 'new.standard.hint')}</span>
          </div>
        </div>
        <div class="hud-newgame__actions">
          <Button icon="icons/game/arrow-left" onClick={() => (ui.menuScreen.value = 'main')}>
            {t('common.back')}
          </Button>
          <Button variant="primary" size="lg" icon="icons/game-x/flag" onClick={() => game.startNew({ preset, seed, sandbox, cityName: name.trim() || t('new.cityName.default') })}>
            {t('new.start')}
          </Button>
        </div>
      </Panel>
    </div>
  );
}
