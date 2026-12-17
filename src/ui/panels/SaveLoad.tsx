import { useEffect, useRef, useState } from 'preact/hooks';
import { formatGameDate, t } from '../../content/i18n';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';
import { cx, cssVars } from '../kit/cx';
import { Icon } from '../hud/Icon';
import type { SaveSlotView } from '../model';
import { previewUrl } from '../screens/mapPreview';
import { say, useUi } from '../state';
import { realTimeLabel, saveErrorKey } from '../view';
import { Segmented, TextField } from './Fields';
import { useScrollEdges } from '../hud/scroll';

/** The save's picture: its own thumbnail, else its map preview, else an icon tile. */
function SaveThumb({ s }: { s: SaveSlotView }) {
  const { game } = useUi();
  const [url, setUrl] = useState<string | null>(s.thumb ?? null);
  useEffect(() => {
    if (s.thumb || s.seed == null) return;
    let live = true;
    const key = `${s.preset}:${s.seed}`;
    game.mapPreview(s.preset, s.seed).then((img) => live && setUrl(previewUrl(key, img)), () => undefined);
    return () => {
      live = false;
    };
  }, [s.slot, s.thumb, s.seed]);
  return url ? <span class="hud-savethumb" aria-hidden="true" style={cssVars({ '--img': `url("${url}")` })} /> : <span class="hud-savethumb hud-savethumb--icon" aria-hidden="true"><Icon path="icons/game/save" /></span>;
}

type Confirm = { slot: string; what: 'delete' | 'overwrite' } | null;

/** Save and load dialog. While playing it opens on "save"; from the main menu only "load" exists. */
export function SaveLoadModal({ onClose }: { onClose: () => void }) {
  const scroll = useScrollEdges();
  const { game, ui } = useUi();
  const playing = game.phase.value === 'playing';
  const mode = playing ? ui.savesMode.value : 'load';
  const [saves, setSaves] = useState<SaveSlotView[] | null>(null);
  const [name, setName] = useState(game.cityName.value);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const file = useRef<HTMLInputElement>(null);

  const refresh = () => game.listSaves().then(setSaves, (e) => say(saveErrorKey(e), 'bad'));
  useEffect(() => void refresh(), []);

  const run = async (op: () => Promise<void>, okKey?: Parameters<typeof say>[0], close = false) => {
    setBusy(true);
    setConfirm(null);
    try {
      await op();
      if (okKey) say(okKey, 'good');
      if (close) onClose();
      else await refresh();
    } catch (e) {
      say(saveErrorKey(e), 'bad');
    } finally {
      setBusy(false);
    }
  };

  const row = (s: SaveSlotView) => {
    const c = confirm?.slot === s.slot ? confirm : null;
    return (
      <li key={s.slot} class={cx('hud-save', c && 'is-confirming')}>
        <SaveThumb s={s} />
        <div class="hud-save__text">
          <div class="hud-save__title">
            <strong class="hud-save__name" title={s.name} data-clip="ellipsis">
              {s.name}
            </strong>
            {s.kind === 'auto' && <span class="hud-chip">{t('save.auto')}</span>}
          </div>
          <span class="hud-save__meta">
            {t('save.pop', { n: s.population })} · {formatGameDate(s.date.year, s.date.month, s.date.week)}
          </span>
          <span class="hud-save__meta">{realTimeLabel(s.savedAt)}</span>
        </div>
        {c ? (
          <div class="hud-save__confirm" role="alert">
            <span class="hud-save__ask">{t(c.what === 'delete' ? 'save.confirmDelete.title' : 'save.confirmOverwrite.title')}</span>
            <div class="hud-save__actions">
              <Button size="sm" onClick={() => setConfirm(null)}>
                {t('common.cancel')}
              </Button>
              {c.what === 'delete' ? (
                <Button size="sm" variant="danger" data-autofocus disabled={busy} onClick={() => run(() => game.deleteSave(s.slot), 'save.deleted')}>
                  {t('save.delete')}
                </Button>
              ) : (
                <Button size="sm" variant="primary" disabled={busy} onClick={() => run(() => game.save(s.slot, name.trim() || s.name), 'save.done')}>
                  {t('save.overwrite')}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div class="hud-save__actions">
            {mode === 'load' ? (
              <Button size="sm" variant="primary" disabled={busy} onClick={() => run(() => game.load(s.slot), undefined, true)}>
                {t('save.load')}
              </Button>
            ) : (
              s.kind === 'manual' && (
                <Button size="sm" variant="primary" disabled={busy} onClick={() => setConfirm({ slot: s.slot, what: 'overwrite' })}>
                  {t('save.overwrite')}
                </Button>
              )
            )}
            <Button size="sm" variant="ghost" icon="icons/game/trashcan" disabled={busy} onClick={() => setConfirm({ slot: s.slot, what: 'delete' })}>
              {t('save.delete')}
            </Button>
          </div>
        )}
      </li>
    );
  };

  return (
    <Modal open title={t('save.title')} onClose={onClose} class="hud-modal hud-modal--saves">
      {playing && <Segmented class="hud-modal__tabs" label={t('save.title')} value={mode} onChange={(m) => ((ui.savesMode.value = m), setConfirm(null))} choices={[{ value: 'save', label: t('save.tab.save') }, { value: 'load', label: t('save.tab.load') }]} />}
      {mode === 'save' && (
        <form
          class="hud-savenew"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => game.save(null, name.trim() || game.cityName.value), 'save.done');
          }}
        >
          <TextField label={t('save.newName')} value={name} onInput={setName} maxLength={40} class="hud-savenew__field" />
          <Button type="submit" variant="primary" icon="icons/game/save" disabled={busy}>
            {t('save.saveNew')}
          </Button>
        </form>
      )}
      <div class="hud-modal__scroll hud-scroll" data-scroll="saves" ref={scroll}>
        {saves === null ? null : saves.length === 0 ? <p class="hud-note hud-empty">{t('save.empty')}</p> : <ul class="hud-saves">{saves.map(row)}</ul>}
      </div>
      <div class="hud-modal__foot">
        {playing && (
          <Button size="sm" icon="icons/game/export" disabled={busy} onClick={() => run(() => game.exportSave(), 'save.exported')}>
            {t('save.export')}
          </Button>
        )}
        <Button size="sm" icon="icons/game/import" disabled={busy} onClick={() => file.current?.click()}>
          {t('save.import')}
        </Button>
        <input
          ref={file}
          type="file"
          class="hud-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const f = (e.currentTarget as HTMLInputElement).files?.[0];
            (e.currentTarget as HTMLInputElement).value = '';
            if (f) void run(() => game.importSave(f), undefined, true);
          }}
        />
      </div>
    </Modal>
  );
}
