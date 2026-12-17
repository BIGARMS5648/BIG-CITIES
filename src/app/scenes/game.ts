// `game-<preset>`: a real game (simulation + renderer + audio) on a generated map. Also the one
// place that starts a game for the page: `launchGame` is what the default route calls too.
// Query: `?seed=` (default: the preset's own seed), `?sandbox=1`.
import type { AssetStore } from '../../assets/store';
import type { MapPresetId } from '../../sim/mapgen/generate';
import { PRESETS, PRESET_IDS } from '../../sim/mapgen/presets';
import { showNotice } from '../bootNotice';
import { createGame, type GameStart } from '../game';
import { parseSeed } from '../route';
import { registerScene, type SceneContext, type SceneSetup } from '../scenes';

/** Starts a game on `ctx.canvas` and wires its notices (a stopped simulation) and its first frame to `ctx`. */
export async function launchGame(ctx: SceneContext, assets: AssetStore, start: GameStart): Promise<SceneSetup> {
  const { ui } = ctx;
  if (!ui) throw new Error('a game scene needs the overlay root (ctx.ui)');
  const game = await createGame({ canvas: ctx.canvas, ui, assets, start, quality: ctx.quality, mode: ctx.mode });
  const doc = ctx.canvas.ownerDocument;
  game.onFatal((err) => {
    ctx.hideLoading?.(); // a stop before the first frame must not leave the loading card under this one
    showNotice(doc, ui, 'fatal', { detail: err.message });
  });
  const win = doc.defaultView ?? window;
  const off = game.onFrame(() => {
    off();
    // The callbacks run before the frame is drawn: report one frame later, when something is on screen.
    win.requestAnimationFrame(() => ctx.onFirstFrame?.());
  });
  return { renderer: game.renderer, ownsLoop: true, dispose: () => game.dispose() };
}

/** The start of `?scene=game-<preset>`: the preset's own seed unless `?seed=` says otherwise (a bad seed throws). */
export function sceneStart(preset: MapPresetId, params: URLSearchParams): GameStart {
  const seed = params.get('seed');
  return {
    seed: seed === null || seed === '' ? PRESETS[preset].seed : parseSeed(seed),
    preset,
    sandbox: params.get('sandbox') === '1',
  };
}

for (const preset of PRESET_IDS) {
  registerScene(`game-${preset}`, (ctx, assets) => launchGame(ctx, assets, sceneStart(preset, ctx.params)));
}
