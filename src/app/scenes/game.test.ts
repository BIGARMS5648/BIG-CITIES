import { describe, expect, it, vi } from 'vitest';
import type { SceneContext } from '../scenes';

const created: { game: { onFatal: (cb: (e: { message: string }) => void) => void; onFrame: () => () => void; renderer: object; dispose: () => void } | null } = { game: null };
vi.mock('../game', () => ({ createGame: vi.fn(async () => created.game) }));
const shown: Array<[string, unknown]> = [];
vi.mock('../bootNotice', () => ({ showNotice: vi.fn((_d: unknown, _p: unknown, kind: string, o: unknown) => { shown.push([kind, o]); return () => {}; }) }));

import { launchGame, sceneStart } from './game';

describe('sceneStart', () => {
  it('uses the preset seed unless ?seed= is given', () => {
    expect(sceneStart('plains', new URLSearchParams())).toEqual({ seed: 1216, preset: 'plains', sandbox: false });
    expect(sceneStart('plains', new URLSearchParams('seed=7&sandbox=1'))).toEqual({ seed: 7, preset: 'plains', sandbox: true });
  });
  it('rejects a seed that is not a whole number instead of passing NaN on', () => {
    expect(() => sceneStart('plains', new URLSearchParams('seed=abc'))).toThrow(/invalid seed "abc"/);
  });
});

describe('launchGame', () => {
  const ctxWith = (over: Partial<SceneContext>) => ({
    canvas: { ownerDocument: { defaultView: { requestAnimationFrame: (cb: () => void) => cb() } } },
    ui: {}, quality: 'low', params: new URLSearchParams(), assetsUrl: '', ...over,
  }) as unknown as SceneContext;

  it('a fatal before the first frame hides the loading notice and shows the fatal one', async () => {
    created.game = { onFatal: (cb) => cb({ message: 'died' }), onFrame: () => () => {}, renderer: {}, dispose: () => {} };
    const hideLoading = vi.fn();
    await launchGame(ctxWith({ hideLoading }), {} as never, { seed: 1, preset: 'valley', sandbox: false });
    expect(hideLoading).toHaveBeenCalledOnce();
    expect(shown.at(-1)).toEqual(['fatal', { detail: 'died' }]);
  });

  it('needs the overlay root', async () => {
    await expect(launchGame(ctxWith({ ui: undefined }), {} as never, { seed: 1, preset: 'valley', sandbox: false })).rejects.toThrow(/overlay root/);
  });
});
