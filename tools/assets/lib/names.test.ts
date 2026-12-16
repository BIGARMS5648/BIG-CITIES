import { describe, expect, test } from 'vitest';
import { kebabFileName, planOutputs } from './names.mjs';

describe('kebabFileName', () => {
  test('spaces, underscores, parentheses and case', () => {
    expect(kebabFileName('Kenney Future Narrow.ttf')).toBe('kenney-future-narrow.ttf');
    expect(kebabFileName('button_rectangle_depth_flat.png')).toBe('button-rectangle-depth-flat.png');
    expect(kebabFileName('Icon (2).PNG')).toBe('icon-2.png');
  });
  test('camelCase is split, digit runs are kept', () => {
    expect(kebabFileName('arrowDown.png')).toBe('arrow-down.png');
    expect(kebabFileName('jingles_NES00.ogg')).toBe('jingles-nes00.ogg');
  });
  test('rejects a name with nothing usable', () => {
    expect(() => kebabFileName('___.png')).toThrow(/usable/);
  });
});

describe('planOutputs', () => {
  test('maps to dir/kebab name', () => {
    expect(planOutputs([{ source: 'A/Foo Bar.png', dir: 'ui/blue/', name: 'Foo Bar.png' }])).toEqual([{ source: 'A/Foo Bar.png', out: 'ui/blue/foo-bar.png' }]);
  });
  test('two sources with one output name fail and name both', () => {
    const items = [
      { source: 'x/arrowDown.png', dir: 'icons', name: 'arrowDown.png' },
      { source: 'y/arrow_down.png', dir: 'icons', name: 'arrow_down.png' },
    ];
    expect(() => planOutputs(items)).toThrow(/icons\/arrow-down\.png.*x\/arrowDown\.png.*y\/arrow_down\.png/);
  });
  test('same name in different directories is fine', () => {
    expect(planOutputs([
      { source: 'x/a.png', dir: 'one', name: 'a.png' },
      { source: 'y/a.png', dir: 'two', name: 'a.png' },
    ])).toHaveLength(2);
  });
});
