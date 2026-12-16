import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SFX, type SfxDef, type UiSfxId } from './sfx';

const root = resolve(__dirname, '../../public/assets/audio/sfx');

describe('SFX table', () => {
  it('references only files that exist', () => {
    const missing: string[] = [];
    for (const [id, def] of Object.entries(SFX) as Array<[string, SfxDef]>) {
      expect(def.files.length, id).toBeGreaterThan(0);
      for (const f of def.files) if (!existsSync(resolve(root, f))) missing.push(`${id}: ${f}`);
    }
    expect(missing).toEqual([]);
  });

  it('defines every required id', () => {
    const required = [
      'ui.hover', 'ui.click', 'ui.toggle', 'ui.open', 'ui.close', 'ui.error', 'ui.tick',
      'build.road', 'build.place', 'build.zone', 'build.bulldoze', 'build.denied', 'build.done',
      'build.levelup', 'money.gain', 'money.spend', 'milestone', 'notify.info', 'notify.warn',
      'notify.bad', 'speed.change', 'photo',
    ];
    for (const id of required) expect(Object.keys(SFX), id).toContain(id);
  });

  it('has a ui.* entry for every UiSfxId on the ui bus', () => {
    const ids: UiSfxId[] = ['hover', 'click', 'toggle', 'open', 'close', 'error', 'tick'];
    for (const id of ids) expect((SFX[`ui.${id}`] as SfxDef).bus).toBe('ui');
  });

  it('keeps volumes in 0..1', () => {
    for (const def of Object.values(SFX) as SfxDef[]) {
      expect(def.volume ?? 1).toBeGreaterThan(0);
      expect(def.volume ?? 1).toBeLessThanOrEqual(1);
    }
  });
});
