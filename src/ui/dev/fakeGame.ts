// A scripted UiGame for the HUD dev page and its browser check: the clock runs, money and demand move,
// notifications arrive, a milestone unlocks, saves live in memory and map previews come from the real
// map generator. Deterministic: one seeded random stream, no wall clock in the data.
import { batch, computed, signal } from '@preact/signals';
import type { StringKey } from '../../content/i18n';
import { generate } from '../../sim/mapgen/generate';
import { PRESETS, PRESET_IDS, type MapPresetId } from '../../sim/mapgen/presets';
import { SPEED_MULS, type SpeedIndex, type StatsSnapshot } from '../../sim/protocol';
import { MAP_H, MAP_W } from '../../sim/types';
import { DEFAULT_SETTINGS, type Settings } from '../../settings/settings';
import { drawMapPreview } from '../screens/mapPreview';
import type { BudgetView, FeedItem, FeedLevel, InspectView, Phase, SaveSlotView, ToolHint, UiGame, UiResult, ZoneKind } from '../model';
import { CATALOG, LOAN_TIERS, MILESTONES } from './fakeCatalog';

export interface FakeOptions {
  phase?: Phase;
  money?: number;
  cityName?: string;
  sandbox?: boolean;
  /** Notifications already in the feed. */
  feed?: number;
  tool?: string | null;
  inspect?: InspectView['kind'] | null;
  celebrate?: boolean;
  /** Clock stopped (stable screenshots). */
  still?: boolean;
  /** Milestones already reached (0..4). */
  reached?: number;
  locale?: Settings['locale'];
  /** Calls to fail on demand: 'loan' (take/repay rejects), 'save' (save/quick save rejects), 'tax' (setTax throws). */
  reject?: readonly string[];
}

/** What the scripted check reads back after pressing shortcuts. */
export interface FakeLog { undo: number; redo: number; rotate: number; infoViews: number; quickSaves: number; jumps: number; exports: number }

/** mulberry32: a tiny seeded random stream. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FEED_SCRIPT: readonly { key: StringKey; level: FeedLevel; params?: Record<string, number>; at?: boolean }[] = [
  { key: 'feed.built', level: 'good', params: { n: 3 } },
  { key: 'feed.power.short', level: 'warn', at: true },
  { key: 'feed.noRoad', level: 'warn', at: true },
  { key: 'feed.traffic', level: 'info', at: true },
  { key: 'feed.water.short', level: 'bad', at: true },
  { key: 'feed.abandoned', level: 'bad', at: true },
  { key: 'feed.trip.failed', level: 'info', at: true },
  { key: 'feed.money.low', level: 'warn' },
];

const TAX_LINES: readonly [ZoneKind[], StringKey][] = [
  [['resLow', 'resHigh'], 'budget.line.taxRes'],
  [['comLow', 'comHigh'], 'budget.line.taxCom'],
  [['industry'], 'budget.line.taxInd'],
  [['office'], 'budget.line.taxOff'],
];

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DAY_MIN = 1440;

export function fakeGame(opts: FakeOptions = {}): { game: UiGame; log: FakeLog; advance: (gameMinutes: number) => void } {
  const rand = rng(1216);
  const fails = (what: string) => opts.reject?.includes(what) ?? false;
  const log: FakeLog = { undo: 0, redo: 0, rotate: 0, infoViews: 0, quickSaves: 0, jumps: 0, exports: 0 };
  const reachedAtStart = opts.reached ?? 1;

  const phase = signal<Phase>(opts.phase ?? 'playing');
  const loading = signal<{ progress: number; tipKey: StringKey }>({ progress: 0.42, tipKey: 'tip.1' });
  const fatal = signal(opts.phase === 'fatal' ? { messageKey: 'fatal.worker' as StringKey, detail: 'Worker error: RangeError: offset is out of bounds\n    at Sim.step (sim.ts:412)' } : null);
  const cityName = signal(opts.cityName ?? '한빛시');
  const sandbox = signal(!!opts.sandbox);
  const reached = signal(reachedAtStart);

  let minutes = 22 * DAY_MIN + 14 * 60 + 20; // day 23, 14:20
  const taxes = signal<Record<ZoneKind, number>>({ resLow: 9, resHigh: 10, comLow: 9, comHigh: 10, industry: 11, office: 9 });
  const services = signal([
    { id: 'roads', labelKey: 'svc.roads' as StringKey, icon: 'icons/game/wrench', pct: 100, weeklyCost: 410 },
    { id: 'power', labelKey: 'svc.power' as StringKey, icon: 'icons/game/power', pct: 100, weeklyCost: 380 },
    { id: 'water', labelKey: 'svc.water' as StringKey, icon: 'icons/board/flask-full', pct: 90, weeklyCost: 160 },
  ]);
  const loans = signal<BudgetView['loans']>([]);

  const population = MILESTONES[Math.min(3, reachedAtStart)]?.population ?? 4000;
  const stats = signal<StatsSnapshot>({
    tick: 0, day: 23, minuteOfDay: 14 * 60 + 20, speed: 1, money: opts.money ?? 84200, weeklyIncome: 0, weeklyExpense: 0,
    population: Math.round(population * 0.72), households: 230, jobs: 260, happiness: 0.78,
    demand: { res: 0.62, com: 0.18, ind: -0.34, off: 0.4 },
    power: { made: 4000, used: 3100 }, waterSupply: { made: 2400, used: 1900 }, trafficFlow: 0.82, vehicles: 312, milestone: reachedAtStart,
  });

  const income = computed(() => {
    const pop = stats.value.population;
    return TAX_LINES.filter(([zones]) => zones[0] !== 'office' || reached.value >= 3).map(([zones, labelKey], i) => ({
      id: labelKey, labelKey, amount: Math.round((pop * (i === 0 ? 1.6 : i === 1 ? 0.9 : 0.7) * taxes.value[zones[0]]) / 9),
    }));
  });
  const expense = computed(() => [
    ...services.value.map((s) => ({ id: s.id, labelKey: (s.id === 'roads' ? 'budget.line.roads' : s.id === 'power' ? 'budget.line.power' : 'budget.line.water') as StringKey, amount: Math.round((s.weeklyCost * s.pct) / 100) })),
    ...(loans.value.length ? [{ id: 'loans', labelKey: 'budget.line.loans' as StringKey, amount: loans.value.reduce((s, l) => s + l.weeklyPayment, 0) }] : []),
  ]);

  // 12 weeks of daily history ending at today's balance; a dip below zero when the city is in the red.
  const history = (() => {
    const money: number[] = [];
    const inc: number[] = [];
    const exp: number[] = [];
    const end = stats.value.money;
    for (let d = 0; d < 84; d++) {
      const f = d / 83;
      const wobble = Math.sin(d / 5) * 1800 + (rand() - 0.5) * 900;
      money.push(Math.round(end < 0 ? 9000 * (1 - f) + end * f + wobble * (1 - f) : end * (0.25 + 0.75 * f) + wobble));
      inc.push(Math.round(1800 + f * 1400 + (rand() - 0.5) * 300));
      exp.push(Math.round(900 + f * 600 + (rand() - 0.5) * 200 + (end < 0 ? 2600 * f : 0)));
    }
    money[83] = end;
    return signal({ money, income: inc, expense: exp });
  })();

  const budget = computed<BudgetView>(() => ({
    money: stats.value.money,
    taxes: taxes.value,
    services: services.value,
    income: income.value,
    expense: expense.value,
    loans: loans.value,
    offers: LOAN_TIERS.map((o) => ({
      ...o, weeklyPayment: Math.round((o.amount * (1 + o.ratePct / 100)) / o.weeks), unlockMilestone: o.tier - 1,
      unlocked: reached.value >= o.tier - 1, taken: loans.value.some((l) => l.tier === o.tier),
    })),
    history: history.value,
  }));

  const categories = computed(() => CATALOG.map((c) => ({ ...c, items: c.items.map((it) => (sandbox.value || !it.locked || it.locked.milestone <= reached.value ? { ...it, locked: undefined } : it)) })));
  const milestones = computed(() => MILESTONES.map((m) => ({ ...m, reached: m.n <= reached.value })));

  let feedId = 0;
  let feedStep = 0;
  const feedItem = (): FeedItem => {
    const s = FEED_SCRIPT[feedStep++ % FEED_SCRIPT.length];
    const day = Math.floor(minutes / DAY_MIN) + 1;
    return { id: ++feedId, key: s.key, level: s.level, params: s.params, at: s.at ? { x: 96 + Math.floor(rand() * 48), z: 96 + Math.floor(rand() * 48) } : undefined, day, minuteOfDay: (((minutes - (8 - feedStep) * 37) % DAY_MIN) + DAY_MIN) % DAY_MIN };
  };
  const feed = signal<readonly FeedItem[]>(Array.from({ length: opts.feed ?? 3 }, feedItem));

  const activeTool = signal<string | null>(null);
  const toolHint = computed<ToolHint | null>(() => {
    const id = activeTool.value;
    if (!id) return null;
    const def = CATALOG.flatMap((c) => c.items).find((i) => i.id === id);
    const broke = stats.value.money < 0 && !sandbox.value;
    if (id === 'bulldoze') return { textKey: 'hint.bulldoze', params: { n: 3 }, ok: true };
    if (id === 'road.control') return { textKey: 'hint.pickJunction', ok: true };
    if (id.startsWith('zone.')) return { textKey: 'hint.zone', params: { n: 24 }, ok: true };
    const cost = (def?.cost ?? 0) * (def?.costUnit === 'tile' ? 12 : 1);
    if (broke && cost > 0) return { textKey: 'err.noMoney', cost, ok: false };
    return id.startsWith('road.') ? { textKey: 'hint.road', params: { n: 12 }, cost, ok: true } : { textKey: 'hint.place', cost, ok: true };
  });
  activeTool.value = opts.tool ?? null;

  const canUndo = signal(true);
  const canRedo = signal(false);
  const inspect = signal<InspectView | null>(
    opts.inspect === 'building'
      ? { kind: 'building', id: 41, nameKey: 'bld.resLow.1', zone: 'resLow', level: 2, state: 'active', households: { now: 3, max: 4 }, power: true, water: false, landValue: 0.64, satisfaction: 0.71, x: 118, z: 121 }
      : opts.inspect === 'vehicle'
        ? { kind: 'vehicle', id: 905, nameKey: 'veh.car', purposeKey: 'trip.commute', from: { labelKey: 'place.home', x: 118, z: 121 }, to: { labelKey: 'place.work', x: 131, z: 104 }, x: 124, z: 112 }
        : opts.inspect === 'road'
          ? { kind: 'road', typeKey: 'build.road.street.name', load: 0.86, upkeep: 2, x: 120, z: 118 }
          : null,
  );
  const celebration = signal<number | null>(opts.celebrate ? Math.max(1, reachedAtStart) : null);

  const settings = signal<Settings>({ ...structuredClone(DEFAULT_SETTINGS), locale: opts.locale ?? 'ko' } as Settings);

  const t0 = 1765868400000; // fixed real time for the save list
  const saves: SaveSlotView[] = [
    { slot: 'auto-0', kind: 'auto', name: cityName.value, population: 612, date: { year: 1, month: 1, week: 4 }, savedAt: t0 - 3 * 60e3, preset: 'valley', seed: 2718 },
    { slot: 'manual-1', kind: 'manual', name: '강변 신도시 계획', population: 540, date: { year: 1, month: 1, week: 3 }, savedAt: t0 - 2 * 3600e3, preset: 'valley', seed: 2718 },
    { slot: 'auto-1', kind: 'auto', name: cityName.value, population: 480, date: { year: 1, month: 1, week: 3 }, savedAt: t0 - 3 * 3600e3, preset: 'valley', seed: 2718 },
    { slot: 'manual-2', kind: 'manual', name: 'Harbor test', population: 2210, date: { year: 2, month: 7, week: 1 }, savedAt: t0 - 5 * 86400e3, preset: 'bay' },
  ];

  function setStats(patch: Partial<StatsSnapshot>): void {
    stats.value = { ...stats.value, ...patch };
  }

  function reachMilestone(n: number): void {
    batch(() => {
      reached.value = n;
      setStats({ milestone: n, money: stats.value.money + (MILESTONES[n - 1]?.reward ?? 0) });
      celebration.value = n;
      const item: FeedItem = { id: ++feedId, key: 'feed.milestone', level: 'good', params: { n }, day: stats.value.day, minuteOfDay: stats.value.minuteOfDay };
      feed.value = [...feed.value, item].slice(-40);
    });
  }

  /** Moves the city forward `gameMinutes`. */
  function advance(gameMinutes: number): void {
    const before = Math.floor(minutes / DAY_MIN);
    minutes += gameMinutes;
    const day = Math.floor(minutes / DAY_MIN) + 1;
    const s = stats.value;
    const net = income.value.reduce((a, l) => a + l.amount, 0) - expense.value.reduce((a, l) => a + l.amount, 0);
    const days = day - 1 - before;
    const pop = s.population + Math.round(gameMinutes / 20);
    const tt = minutes / 600;
    batch(() => {
      setStats({
        day, minuteOfDay: minutes % DAY_MIN, tick: minutes * 4, population: pop, money: sandbox.value ? s.money : s.money + Math.round((net / 7) * days),
        demand: { res: 0.5 + 0.4 * Math.sin(tt), com: 0.2 + 0.5 * Math.sin(tt * 0.7 + 1), ind: -0.2 + 0.5 * Math.sin(tt * 0.5 + 2), off: 0.3 + 0.3 * Math.sin(tt * 0.9) },
        weeklyIncome: income.value.reduce((a, l) => a + l.amount, 0), weeklyExpense: expense.value.reduce((a, l) => a + l.amount, 0),
      });
      if (days > 0) {
        const h = history.value;
        history.value = { money: [...h.money, stats.value.money].slice(-84), income: [...h.income, stats.value.weeklyIncome].slice(-84), expense: [...h.expense, stats.value.weeklyExpense].slice(-84) };
      }
      if (Math.floor(minutes / 150) !== Math.floor((minutes - gameMinutes) / 150)) feed.value = [...feed.value, feedItem()].slice(-40);
    });
    const next = MILESTONES[reached.value];
    if (next && pop >= next.population) reachMilestone(next.n);
  }

  setStats({ weeklyIncome: income.value.reduce((a, l) => a + l.amount, 0), weeklyExpense: expense.value.reduce((a, l) => a + l.amount, 0) });
  if (!opts.still) setInterval(() => {
    if (phase.value === 'playing' && stats.value.speed > 0) advance(10 * SPEED_MULS[stats.value.speed as SpeedIndex]);
    if (phase.value === 'loading') runLoading();
  }, 250);

  let tipTick = 0;
  function runLoading(): void {
    const p = Math.min(1, loading.value.progress + 0.06);
    loading.value = { progress: p, tipKey: (['tip.1', 'tip.2', 'tip.3', 'tip.4', 'tip.5', 'tip.6'] as const)[Math.floor(++tipTick / 24) % 6] };
    if (p >= 1) phase.value = 'playing';
  }
  function enterGame(): void {
    loading.value = { progress: 0, tipKey: 'tip.2' };
    phase.value = 'loading';
    if (opts.still) phase.value = 'playing';
  }

  const previews = new Map<string, HTMLCanvasElement>();
  const findSave = (slot: string) => saves.find((x) => x.slot === slot);
  const notFound = () => Promise.reject(Object.assign(new Error('not found'), { kind: 'not-found' }));

  const game: UiGame = {
    phase, loading, fatal, cityName, sandbox, stats,
    date: computed(() => {
      const d = stats.value.day - 1;
      const weeks = Math.floor(d / 7);
      const months = Math.floor(weeks / 4);
      return { year: 1 + Math.floor(months / 12), month: 1 + (months % 12), week: 1 + (weeks % 4), hour: Math.floor(stats.value.minuteOfDay / 60), minute: stats.value.minuteOfDay % 60 };
    }),
    paused: computed(() => stats.value.speed === 0),
    officeUnlocked: computed(() => sandbox.value || reached.value >= 3),
    setSpeed(speed) {
      setStats({ speed });
    },
    feed,
    jumpTo() {
      log.jumps++;
    },
    categories, activeTool, toolHint, canUndo, canRedo,
    selectTool(id) {
      activeTool.value = id;
    },
    undo() {
      log.undo++;
      canRedo.value = true;
    },
    redo() {
      log.redo++;
      canRedo.value = log.redo < log.undo;
    },
    rotate() {
      log.rotate++;
    },
    toggleInfoViews() {
      log.infoViews++;
    },
    inspect,
    closeInspect() {
      inspect.value = null;
    },
    budget,
    setTax(zone, rate) {
      if (fails('tax')) throw new Error('fake: setTax failed');
      taxes.value = { ...taxes.value, [zone]: rate };
    },
    setService(id, pct) {
      services.value = services.value.map((s) => (s.id === id ? { ...s, pct } : s));
    },
    async takeLoan(tier): Promise<UiResult> {
      if (fails('loan')) { await delay(80); throw new Error('fake: takeLoan failed'); }
      const o = budget.value.offers.find((x) => x.tier === tier);
      if (!o || !o.unlocked || o.taken) return { ok: false, reason: 'err.badCommand' };
      loans.value = [...loans.value, { id: tier * 100 + loans.value.length, tier, remaining: Math.round(o.amount * (1 + o.ratePct / 100)), weeklyPayment: o.weeklyPayment, weeksLeft: o.weeks }];
      setStats({ money: stats.value.money + o.amount });
      return { ok: true };
    },
    async repayLoan(id): Promise<UiResult> {
      if (fails('loan')) { await delay(80); throw new Error('fake: repayLoan failed'); }
      const l = loans.value.find((x) => x.id === id);
      if (!l) return { ok: false, reason: 'err.badCommand' };
      if (stats.value.money < l.remaining && !sandbox.value) return { ok: false, reason: 'err.noMoney' };
      loans.value = loans.value.filter((x) => x.id !== id);
      setStats({ money: stats.value.money - l.remaining });
      return { ok: true };
    },
    milestones, celebration,
    dismissCelebration() {
      celebration.value = null;
    },
    canContinue: signal(true),
    async listSaves() {
      await delay(60);
      return [...saves].sort((a, b) => b.savedAt - a.savedAt);
    },
    async save(slot, name) {
      await delay(150);
      if (fails('save')) throw Object.assign(new Error('fake: save failed'), { kind: 'quota' });
      const existing = slot ? findSave(slot) : undefined;
      if (existing?.kind === 'auto') throw Object.assign(new Error('auto'), { kind: 'io' });
      const row: SaveSlotView = { slot: slot ?? `manual-${saves.filter((s) => s.kind === 'manual').length + 1}`, kind: 'manual', name, population: stats.value.population, date: game.date.value, savedAt: t0 + saves.length * 60e3, preset: 'valley', seed: 2718 };
      if (existing) saves.splice(saves.indexOf(existing), 1, row);
      else saves.push(row);
    },
    async load(slot) {
      await delay(100);
      if (!findSave(slot)) return notFound();
      enterGame();
    },
    async deleteSave(slot) {
      await delay(80);
      const s = findSave(slot);
      if (!s) return notFound();
      saves.splice(saves.indexOf(s), 1);
    },
    async exportSave() {
      await delay(120);
      log.exports++;
    },
    async importSave(file) {
      await delay(120);
      if (!file.name.endsWith('.bigcity')) throw Object.assign(new Error('bad file'), { kind: 'corrupt' });
      enterGame();
    },
    async quickSave() {
      await delay(80);
      if (fails('save')) throw Object.assign(new Error('fake: quick save failed'), { kind: 'quota' });
      log.quickSaves++;
    },
    presets: PRESET_IDS.map((id) => ({ id, nameKey: PRESETS[id].nameKey as StringKey, descKey: PRESETS[id].descKey as StringKey, difficulty: PRESETS[id].difficulty, seed: PRESETS[id].seed })),
    async mapPreview(preset: MapPresetId, seed: number) {
      const key = `${preset}:${seed}`;
      const hit = previews.get(key);
      if (hit) return hit;
      await delay(0); // let the card paint its placeholder first
      const m = generate(seed, preset);
      const canvas = drawMapPreview({ height: m.height, water: m.water, width: MAP_W, depth: MAP_H });
      previews.set(key, canvas);
      return canvas;
    },
    startNew(req) {
      batch(() => {
        cityName.value = req.cityName;
        sandbox.value = req.sandbox;
      });
      enterGame();
    },
    continueLatest() {
      enterGame();
    },
    quitToMenu() {
      phase.value = 'menu';
      activeTool.value = null;
      inspect.value = null;
    },
    settings,
    updateSettings(patch) {
      settings.value = { ...settings.value, ...patch };
    },
  };
  return { game, log, advance };
}
