import { Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { Renderer } from '../render/renderer';
import { PRESETS } from '../sim/mapgen/presets';
import { PARCEL } from '../sim/types';
import { World } from '../sim/world';
import { applyPose, startPose } from './startPose';

const world = World.create(PRESETS.valley.seed, 'valley');
const centre = (5 * PARCEL) / 2;

describe('startPose', () => {
  it('frames the start parcel (pulled at most partway toward nearby water)', () => {
    const p = startPose(world, null);
    expect(p.distance).toBe(78);
    expect(Math.abs(p.target.x - centre)).toBeLessThan(PARCEL / 2);
    expect(Math.abs(p.target.z - centre)).toBeLessThan(PARCEL / 2);
    expect(p.target.y).toBe(0);
  });

  it('has the named poses close, far and horizon, and falls back to the default for unknown names', () => {
    expect(startPose(world, 'close').distance).toBe(22);
    expect(startPose(world, 'far').distance).toBe(170);
    expect(startPose(world, 'horizon').distance).toBe(70);
    expect(startPose(world, 'nope')).toEqual(startPose(world, null));
  });

  it('is deterministic', () => {
    expect(startPose(world, null)).toEqual(startPose(world, null));
  });
});

describe('applyPose', () => {
  it('copies the pose into the camera rig, clamps it to the world and snaps', () => {
    const rig = { target: new Vector3(), distance: 0, yaw: 0, pitch: 0, clampTo: vi.fn(), snap: vi.fn() };
    const p = startPose(world, 'close');
    applyPose({ camera: rig } as unknown as Renderer, world, p);
    expect(rig.target.equals(p.target)).toBe(true);
    expect([rig.distance, rig.yaw, rig.pitch]).toEqual([p.distance, p.yaw, p.pitch]);
    expect(rig.clampTo).toHaveBeenCalledWith(world);
    expect(rig.snap).toHaveBeenCalledOnce();
  });
});
