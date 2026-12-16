import { describe, expect, test } from 'vitest';
import { ambienceLoopGraph, loudnormFilter, musicFadeFilter, parseLoudnormJson, planLoop } from './audio-chain.mjs';

const stderr = `[Parsed_loudnorm_0 @ 0x1] 
{
	"input_i" : "-16.32",
	"input_tp" : "-0.21",
	"input_lra" : "6.70",
	"input_thresh" : "-26.80",
	"output_i" : "-18.40",
	"output_tp" : "-2.10",
	"output_lra" : "3.10",
	"output_thresh" : "-28.90",
	"normalization_type" : "dynamic",
	"target_offset" : "0.40"
}
`;

describe('parseLoudnormJson', () => {
  test('reads the numbers from the ffmpeg log', () => {
    const j = parseLoudnormJson(stderr);
    expect(j.input_i).toBe(-16.32);
    expect(j.input_tp).toBe(-0.21);
    expect(j.input_lra).toBe(6.7);
    expect(j.input_thresh).toBe(-26.8);
    expect(j.target_offset).toBe(0.4);
    expect(j.normalization_type).toBe('dynamic');
  });
  test('throws when the log has no JSON block', () => {
    expect(() => parseLoudnormJson('nothing here')).toThrow(/loudnorm/);
  });
  test('throws on -inf (silent input)', () => {
    expect(() => parseLoudnormJson(stderr.replace('"-16.32"', '"-inf"'))).toThrow(/silent|finite/);
  });
});

describe('loudnormFilter', () => {
  test('first pass has the targets only', () => {
    expect(loudnormFilter({ I: -18, TP: -2, LRA: 14 })).toBe('loudnorm=I=-18:TP=-2:LRA=14:print_format=json');
  });
  test('second pass carries the measurement and asks for a linear gain', () => {
    const f = loudnormFilter({ I: -26, TP: -4, LRA: 20 }, parseLoudnormJson(stderr));
    expect(f).toBe('loudnorm=I=-26:TP=-4:LRA=20:measured_I=-16.32:measured_TP=-0.21:measured_LRA=6.7:measured_thresh=-26.8:offset=0.4:linear=true:print_format=json');
  });
});

describe('musicFadeFilter', () => {
  test('15 ms in, 1.5 s out ending at the last sample', () => {
    expect(musicFadeFilter(100)).toBe('afade=t=in:d=0.015,afade=t=out:st=98.5:d=1.5');
  });
  test('a track shorter than the fade-out is refused', () => {
    expect(() => musicFadeFilter(1)).toThrow(/too short/);
  });
});

describe('planLoop', () => {
  test('source section is loop length plus the crossfade', () => {
    expect(planLoop({ start: 4, loop: 30, fade: 2.5 })).toEqual({ start: 4, loop: 30, fade: 2.5, section: 32.5 });
  });
  test.each([
    ['loop under 20 s', { start: 0, loop: 19, fade: 2 }],
    ['loop over 60 s', { start: 0, loop: 61, fade: 2 }],
    ['fade under 1.5 s', { start: 0, loop: 30, fade: 1 }],
    ['fade over 3 s', { start: 0, loop: 30, fade: 3.5 }],
    ['negative start', { start: -1, loop: 30, fade: 2 }],
  ])('rejects %s', (_n, p) => {
    expect(() => planLoop(p)).toThrow();
  });
  test('refuses a section that runs past the end of the source', () => {
    expect(() => planLoop({ start: 10, loop: 30, fade: 2 }, 41)).toThrow(/ends at 42/);
    expect(() => planLoop({ start: 10, loop: 30, fade: 2 }, 42)).not.toThrow();
  });
});

describe('ambienceLoopGraph', () => {
  test('the loop is the body plus an equal-power crossfade of tail into head', () => {
    const g = ambienceLoopGraph({ start: 4, loop: 30, fade: 2.5, section: 32.5 });
    expect(g).toContain('atrim=start=4:duration=32.5');
    expect(g).toContain('atrim=start=2.5:end=30,asetpts=PTS-STARTPTS[body]');
    expect(g).toContain('atrim=start=30:end=32.5,asetpts=PTS-STARTPTS[tail]');
    expect(g).toContain('atrim=start=0:end=2.5,asetpts=PTS-STARTPTS[head]');
    expect(g).toContain('[tail]afade=t=out:st=0:d=2.5:curve=qsin[t]');
    expect(g).toContain('[head]afade=t=in:st=0:d=2.5:curve=qsin[h]');
    expect(g).toContain('amix=inputs=2:duration=longest:normalize=0');
    expect(g).toContain('highpass=f=40');
    expect(g.endsWith('[loop]')).toBe(true);
  });
});
