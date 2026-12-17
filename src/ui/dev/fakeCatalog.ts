// Data the dev fake game serves: the M1 build menu, milestones and budget lines. Prices and unlock
// levels are plausible stand-ins; part B takes the real ones from src/content.
import type { BuildCategory, BuildItem, MilestoneView } from '../model';

type Key = BuildItem['nameKey'];
const item = (id: string, nameKey: Key, descKey: Key, icon: string, rest: Partial<BuildItem> = {}): BuildItem => ({ id, nameKey, descKey, icon, costUnit: 'each', ...rest });

/** Build menu of M1; `locked` holds the milestone that opens an item. */
export const CATALOG: readonly BuildCategory[] = [
  {
    id: 'roads', nameKey: 'build.cat.roads', icon: 'icons/game-x/car',
    items: [
      item('road.dirt', 'build.road.dirt.name', 'build.road.dirt.desc', 'icons/board/arrow-horizontal', { cost: 10, costUnit: 'tile', upkeep: 1 }),
      item('road.street', 'build.road.street.name', 'build.road.street.desc', 'icons/board/arrow-cross', { cost: 30, costUnit: 'tile', upkeep: 2 }),
      item('road.oneway', 'build.road.oneway.name', 'build.road.oneway.desc', 'icons/board/arrow-right', { cost: 40, costUnit: 'tile', upkeep: 2 }),
      item('road.highway', 'build.road.highway.name', 'build.road.highway.desc', 'icons/game/fast-forward', { cost: 120, costUnit: 'tile', upkeep: 6, locked: { milestone: 2 } }),
      item('road.roundabout', 'build.road.roundabout.name', 'build.road.roundabout.desc', 'icons/board/arrow-rotate', { cost: 600, upkeep: 20, locked: { milestone: 1 } }),
      item('road.control', 'build.road.control.name', 'build.road.control.desc', 'icons/board/timer-cw-50', { costUnit: 'free' }),
    ],
  },
  {
    id: 'zones', nameKey: 'build.cat.zones', icon: 'icons/game-x/tool-fill',
    items: [
      item('zone.resLow', 'build.zone.resLow.name', 'build.zone.resLow.desc', 'icons/board/structure-house', { costUnit: 'free' }),
      item('zone.resHigh', 'build.zone.resHigh.name', 'build.zone.resHigh.desc', 'icons/game/menu-grid', { costUnit: 'free', locked: { milestone: 2 } }),
      item('zone.comLow', 'build.zone.comLow.name', 'build.zone.comLow.desc', 'icons/game/shopping-basket', { costUnit: 'free' }),
      item('zone.comHigh', 'build.zone.comHigh.name', 'build.zone.comHigh.desc', 'icons/game/shopping-cart', { costUnit: 'free', locked: { milestone: 2 } }),
      item('zone.industry', 'build.zone.industry.name', 'build.zone.industry.desc', 'icons/board/resource-iron', { costUnit: 'free' }),
      item('zone.office', 'build.zone.office.name', 'build.zone.office.desc', 'icons/game-x/cpu', { costUnit: 'free', locked: { milestone: 3 } }),
      item('zone.dezone', 'build.zone.dezone.name', 'build.zone.dezone.desc', 'icons/game-x/tool-eraser', { costUnit: 'free' }),
    ],
  },
  {
    id: 'power', nameKey: 'build.cat.power', icon: 'icons/game/power',
    items: [
      item('power.wind', 'build.power.wind.name', 'build.power.wind.desc', 'icons/board/spinner', { cost: 2500, upkeep: 60, rotatable: true }),
      item('power.solar', 'build.power.solar.name', 'build.power.solar.desc', 'icons/game/contrast', { cost: 6000, upkeep: 90, rotatable: true, locked: { milestone: 2 } }),
      item('power.coal', 'build.power.coal.name', 'build.power.coal.desc', 'icons/board/fire', { cost: 9000, upkeep: 220, rotatable: true, locked: { milestone: 1 } }),
    ],
  },
  {
    id: 'water', nameKey: 'build.cat.water', icon: 'icons/board/flask-full',
    items: [
      item('water.pump', 'build.water.pump.name', 'build.water.pump.desc', 'icons/board/flask-half', { cost: 1800, upkeep: 40, rotatable: true }),
      item('water.tower', 'build.water.tower.name', 'build.water.tower.desc', 'icons/board/structure-tower', { cost: 3200, upkeep: 70, rotatable: true, locked: { milestone: 1 } }),
    ],
  },
  {
    id: 'bulldoze', nameKey: 'build.cat.bulldoze', icon: 'icons/game/trashcan',
    items: [item('bulldoze', 'build.bulldoze.name', 'build.bulldoze.desc', 'icons/game/trashcan', { costUnit: 'free', shortcut: 'bulldoze' })],
  },
];

export const MILESTONES: readonly Omit<MilestoneView, 'reached'>[] = [
  { n: 1, nameKey: 'goal.name.1', population: 250, reward: 5000, unlockKeys: ['build.road.roundabout.name', 'build.power.coal.name', 'build.water.tower.name'], parcels: 1 },
  { n: 2, nameKey: 'goal.name.2', population: 900, reward: 10000, unlockKeys: ['build.road.highway.name', 'build.zone.resHigh.name', 'build.zone.comHigh.name', 'build.power.solar.name'], parcels: 1 },
  { n: 3, nameKey: 'goal.name.3', population: 2000, reward: 20000, unlockKeys: ['build.zone.office.name'], parcels: 2 },
  { n: 4, nameKey: 'goal.name.4', population: 4000, reward: 40000, unlockKeys: [], parcels: 2 },
];

/** Loan tiers: amount, weeks, interest; tier n opens at milestone n - 1 (tier 1 from the start). */
export const LOAN_TIERS = [
  { tier: 1 as const, amount: 20000, weeks: 20, ratePct: 4 },
  { tier: 2 as const, amount: 50000, weeks: 40, ratePct: 6 },
  { tier: 3 as const, amount: 100000, weeks: 60, ratePct: 8 },
];
