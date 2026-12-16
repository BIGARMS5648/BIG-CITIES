// Sweep: generate every preset for seeds 1..N and report re-rolls, failures, drowned parcels and
// time. Usage: npx tsx tools/mapsweep.ts [N=40] [preset]
import { MapGenError, generate } from '../src/sim/mapgen/generate';
import { drownedParcels, hardRuleViolations, maxDrownedParcels } from '../src/sim/mapgen/inspect';
import { PRESET_IDS, type MapPresetId } from '../src/sim/mapgen/presets';

const n = Number(process.argv[2] ?? 40);
const presets: MapPresetId[] = process.argv[3] ? [process.argv[3] as MapPresetId] : [...PRESET_IDS];
console.log('| preset | seeds | re-rolls | failed | max drowned (limit) | worst ms | re-rolled seeds |');
console.log('|---|---|---|---|---|---|---|');
for (const p of presets) {
  let rerolls = 0, failed = 0, maxDrowned = 0, worst = 0;
  const which: string[] = [];
  for (let seed = 1; seed <= n; seed++) {
    const t0 = process.hrtime.bigint();
    try {
      const m = generate(seed, p);
      worst = Math.max(worst, Number(process.hrtime.bigint() - t0) / 1e6);
      if (m.attempt > 0) { rerolls++; which.push(`${seed}(${m.attempt})`); }
      maxDrowned = Math.max(maxDrowned, drownedParcels(m));
      const v = hardRuleViolations(m, p);
      if (v.length) throw new Error(`returned a rule-breaking map: ${v[0]}`);
    } catch (e) {
      if (!(e instanceof MapGenError)) throw e;
      failed++;
      which.push(`${seed}(failed: ${e.violations[0]})`);
    }
  }
  console.log(`| ${p} | 1–${n} | ${rerolls} | ${failed} | ${maxDrowned} (${maxDrownedParcels(p)}) | ${worst.toFixed(0)} | ${which.join(' ') || '–'} |`);
}
