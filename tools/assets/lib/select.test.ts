import { describe, expect, test } from 'vitest';
import { planSelection } from './select.mjs';

const files = {
  p: ['PNG/Blue/Double/Button One.png', 'PNG/Blue/Default/Button One.png', 'Sounds/click_a.ogg', 'Sounds/sub/x.ogg'],
  q: ['PNG/Blue/Double/Button One.png'],
};

describe('planSelection', () => {
  test('globs select files and names become kebab-case under `to`', () => {
    const plan = planSelection([{ pack: 'p', from: 'PNG/Blue/Double/*.png', to: 'ui/blue', rename: 'kebab' }], files);
    expect(plan).toEqual([{ pack: 'p', rel: 'PNG/Blue/Double/Button One.png', out: 'ui/blue/button-one.png' }]);
  });
  test('audio: extension is replaced', () => {
    const plan = planSelection([{ pack: 'p', from: 'Sounds/**/*.ogg', to: 'audio/sfx/p' }], files, '.mp3');
    expect(plan.map((p) => p.out)).toEqual(['audio/sfx/p/click-a.mp3', 'audio/sfx/p/x.mp3']);
  });
  test('an entry that matches nothing, or an unknown pack, fails', () => {
    expect(() => planSelection([{ pack: 'p', from: 'nope/*.png', to: 'x' }], files)).toThrow(/matches no file/);
    expect(() => planSelection([{ pack: 'zz', from: '*', to: 'x' }], files)).toThrow(/unknown pack/);
  });
  test('two packs writing the same output name collide', () => {
    expect(() =>
      planSelection([
        { pack: 'p', from: 'PNG/Blue/Double/*.png', to: 'ui' },
        { pack: 'q', from: 'PNG/Blue/Double/*.png', to: 'ui' },
      ], files),
    ).toThrow(/collision/);
  });
});
