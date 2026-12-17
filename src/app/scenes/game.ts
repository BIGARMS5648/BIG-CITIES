// `game-<preset>`: a real game (simulation + renderer + audio) on a generated map. Also the one
// place that starts a game for the page: `launchGame` is what the default route calls too.
// Query: `?seed=` (default: the preset's own seed), `?sandbox=1`.
import type { AssetStore } from '../../assets/store';
import { PRESETS, PRESET_IDS } from '../../sim/mapgen/presets';
import { showNotice } from '../bootNotice';
import { createGame, type GameStart } from '../game';
import { registerScene, type SceneContext, type SceneSetup } from '../scenes';

/** Starts a game on `ctx.canvas` and wires its notices (a stopped simulation) and its first frame to `ctx`. */
export async function launchGame(ctx: SceneContext, assets: AssetStore, start: GameStart): Promise<SceneSetup> {
  const { ui } = ctx;
  if (!ui) throw new Error('a game scene needs the overlay root (ctx.ui)');
  const game = await createGame({ canvas: ctx.canvas, ui, assets, start, quality: ctx.quality, mode: ctx.mode });
  const doc = ctx.canvas.ownerDocument;
  game.onFatal((err) => showNotice(doc, ui, 'fatal', { detail: err.message }));
  const win = doc.defaultView ?? window;
  const off = game.onFrame(() => {
    off();
    // The callbacks run before the frame is drawn: report one frame later, when something is on screen.
    win.requestAnimationFrame(() => ctx.onFirstFrame?.());
  });
  return { renderer: game.renderer, ownsLoop: true, dispose: () => game.dispose() };
}

for (const preset of PRESET_IDS) {
  registerScene(`game-${preset}`, (ctx, assets) => {
    const seed = ctx.params.get('seed');
    return launchGame(ctx, assets, {
      seed: seed === null || seed === '' ? PRESETS[preset].seed : Number(seed),
      preset,
      sandbox: ctx.params.get('sandbox') === '1',
    });
  });
}
