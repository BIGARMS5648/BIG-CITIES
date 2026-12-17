// The junction jam of the look-round town, headless (Task 17A fix round 1, a Task 14 follow-up).
// Usage: npm run traffic:jam -- [--seed S] [--days D] [--stuck T]
//   Builds src/sim/testing/jamTown.ts on a plains map of seed S (default 1) and runs it to day D
//   (default 8). At 07:30 and 13:00 of each day from day 2 it prints the town (households, jobs,
//   failed starts, mean commute ratio) and the vehicles: how many, standing, without progress for
//   more than 240 ticks, their ages in ticks and the busiest tiles. At the end it lists every
//   vehicle without progress for more than T ticks (default 240) with its junction holds.
// Deterministic: the same arguments print the same lines (the save hash is printed last).
import { jamCensus, jamTown, stuckVehicles, tickAt } from '../src/sim/testing/jamTown';

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 || i + 1 >= process.argv.length ? fallback : Number(process.argv[i + 1]);
}

const seed = arg('seed', 1), days = arg('days', 8), stuckTicks = arg('stuck', 240);
const { sim, results } = jamTown(seed);
console.log(`seed ${seed}: ${results.join('; ')}`);
const p = sim.population;
const hhm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
for (let day = 2; day <= days; day++) {
  for (const m of [7 * 60 + 30, 13 * 60]) {
    while (sim.clock.tick < tickAt(day, m)) sim.step();
    let ratioSum = 0, ratioN = 0;
    for (let h = 0; h < p.hwm; h++) if (p.hh.state[h] === 2 && p.hh.ratioMean[h] > 0) { ratioSum += p.hh.ratioMean[h]; ratioN++; }
    const c = jamCensus(sim), f = p.stats.failedStarts;
    console.log(`day ${day} ${hhm(m)}  households ${p.households}  jobs ${p.jobs}  unemployed ${p.unemployed()}`
      + `  failed starts work/home/shop ${f.work}/${f.home}/${f.shop}  commute ratio ${ratioN ? (ratioSum / ratioN).toFixed(2) : '-'}`
      + `  | vehicles ${c.vehicles}  standing ${c.still}  stuck ${c.stuck}  age p50/p90/max ${c.ageP50}/${c.ageP90}/${c.ageMax}  busiest ${c.worst.join(' ')}`);
  }
}
const lines = stuckVehicles(sim, stuckTicks);
console.log(`${lines.length} vehicles without progress for more than ${stuckTicks} ticks at day ${days} 13:00:`);
for (const l of lines) console.log(`  ${l}`);
console.log(`hash ${sim.hash()}`);
