// The whole surface between the UI and the game. Readonly signals for everything shown, plain methods
// for everything done. The UI never imports the renderer, the sim host or the audio engine; a game shell
// implements UiGame over them (src/ui/dev/fakeGame.ts is a scripted stand-in).
import type { ReadonlySignal } from '@preact/signals';
import type { StringKey } from '../content/i18n';
import type { MapPresetId } from '../sim/mapgen/presets';
import type { SpeedIndex, StatsSnapshot } from '../sim/protocol';
import type { Settings } from '../settings/settings';

export type Phase = 'menu' | 'loading' | 'playing' | 'fatal';

/** Game calendar (1-based; 7-day weeks, 4-week months) plus the clock. From `calendar(stats.day)` and `stats.minuteOfDay`. */
export interface GameDate { year: number; month: number; week: number; hour: number; minute: number }

/** Result of an action that can be refused; `reason` is shown to the player. From `CommandResult`. */
export interface UiResult { ok: boolean; reason?: StringKey }

// ---- notifications ----

export type FeedLevel = 'info' | 'good' | 'warn' | 'bad';

/** One notification. From `SimEvent` 'notify' (plus 'milestone' → good, 'trip.failed' → warn). */
export interface FeedItem {
  id: number;
  level: FeedLevel;
  key: StringKey;
  params?: Record<string, string | number>;
  /** Tile to jump to, when the message is about a place. */
  at?: { x: number; z: number };
  /** Game day and minute when it happened (for the time stamp). */
  day: number;
  minuteOfDay: number;
}

// ---- build menu ----

export type CostUnit = 'tile' | 'each' | 'free';

export interface BuildItem {
  /** Tool id passed to `selectTool`, also the thumbnail atlas id. */
  id: string;
  nameKey: StringKey;
  descKey?: StringKey;
  /** Fallback icon (path under assets/, no extension) shown until a model thumbnail exists. */
  icon: string;
  cost?: number;
  costUnit: CostUnit;
  /** Weekly upkeep per unit of `costUnit`. */
  upkeep?: number;
  locked?: { milestone: number };
  /** Rebindable action that selects this tool, if any (e.g. bulldoze → B). */
  shortcut?: 'bulldoze';
  /** The tool turns with R. */
  rotatable?: boolean;
}

export interface BuildCategory { id: string; nameKey: StringKey; icon: string; items: BuildItem[] }

/** What the active tool says about the spot under the cursor. From the tool's `preview` result. */
export interface ToolHint { textKey: StringKey; params?: Record<string, string | number>; cost?: number; ok: boolean }

// ---- inspector ----

export type ZoneKind = 'resLow' | 'resHigh' | 'comLow' | 'comHigh' | 'industry' | 'office';
export interface PlaceRef { labelKey: StringKey; x: number; z: number }

export type InspectView =
  | {
      kind: 'building'; id: number; nameKey: StringKey; zone?: ZoneKind; level: 1 | 2 | 3;
      state: 'building' | 'active' | 'abandoned' | 'burning';
      /** Occupied / capacity; households for homes, jobs for workplaces. */
      households?: { now: number; max: number }; jobs?: { now: number; max: number };
      power: boolean; water: boolean;
      /** 0..1 */ landValue: number; /** 0..1 */ satisfaction: number;
      x: number; z: number;
    }
  | { kind: 'vehicle'; id: number; nameKey: StringKey; purposeKey: StringKey; from: PlaceRef; to: PlaceRef; x: number; z: number }
  | { kind: 'road'; typeKey: StringKey; /** 0..1 */ load: number; upkeep: number; x: number; z: number };

// ---- budget ----

export const TAX_ZONES: readonly ZoneKind[] = ['resLow', 'resHigh', 'comLow', 'comHigh', 'industry', 'office'];
export const TAX_MIN = 1, TAX_MAX = 29, SERVICE_MIN = 50, SERVICE_MAX = 150;

/** One named line of the weekly statement; `amount` is positive for income and for expense alike. */
export interface BudgetLine { id: string; labelKey: StringKey; amount: number }
export interface ServiceBudget { id: string; labelKey: StringKey; icon: string; pct: number; weeklyCost: number }
export interface LoanView { id: number; tier: 1 | 2 | 3; remaining: number; weeklyPayment: number; weeksLeft: number }
export interface LoanOffer { tier: 1 | 2 | 3; amount: number; weeks: number; ratePct: number; weeklyPayment: number; unlockMilestone: number; unlocked: boolean; taken: boolean }

export interface BudgetView {
  money: number;
  taxes: Record<ZoneKind, number>;
  services: ServiceBudget[];
  income: BudgetLine[];
  expense: BudgetLine[];
  loans: LoanView[];
  offers: LoanOffer[];
  /** One value per game day, oldest first, at most 84 (12 weeks). Income and expense are weekly rates. */
  history: { money: number[]; income: number[]; expense: number[] };
}

// ---- goals ----

export interface MilestoneView {
  n: number;
  nameKey: StringKey;
  population: number;
  reached: boolean;
  /** Money granted on reaching it. */
  reward: number;
  unlockKeys: StringKey[];
  /** Parcels the player may buy after it. */
  parcels: number;
}

// ---- saves and new game ----

export interface SaveSlotView {
  slot: string;
  kind: 'auto' | 'manual';
  name: string;
  population: number;
  date: Pick<GameDate, 'year' | 'month' | 'week'>;
  /** Real time of saving, ms since the epoch. */
  savedAt: number;
  /** Data URL of the city picture, when the save has one. */
  thumb?: string;
  preset: MapPresetId;
  /** Map seed, so a save without a picture can show its map preview. */
  seed?: number;
}

export interface PresetView { id: MapPresetId; nameKey: StringKey; descKey: StringKey; difficulty: 1 | 2 | 3; seed: number }
export interface NewGameRequest { preset: MapPresetId; seed: number; sandbox: boolean; cityName: string }

export interface UiGame {
  readonly phase: ReadonlySignal<Phase>;
  readonly loading: ReadonlySignal<{ progress: number; tipKey: StringKey }>;
  readonly fatal: ReadonlySignal<{ messageKey: StringKey; detail?: string } | null>;

  // city
  readonly cityName: ReadonlySignal<string>;
  readonly sandbox: ReadonlySignal<boolean>;
  readonly stats: ReadonlySignal<StatsSnapshot>;
  readonly date: ReadonlySignal<GameDate>;
  /** True while the simulation stands still (speed 0). */
  readonly paused: ReadonlySignal<boolean>;
  readonly officeUnlocked: ReadonlySignal<boolean>;
  setSpeed(speed: SpeedIndex): void;

  // notifications
  readonly feed: ReadonlySignal<readonly FeedItem[]>;
  jumpTo(x: number, z: number): void;

  // building
  readonly categories: ReadonlySignal<readonly BuildCategory[]>;
  readonly activeTool: ReadonlySignal<string | null>;
  readonly toolHint: ReadonlySignal<ToolHint | null>;
  readonly canUndo: ReadonlySignal<boolean>;
  readonly canRedo: ReadonlySignal<boolean>;
  selectTool(id: string | null): void;
  undo(): void;
  redo(): void;
  rotate(): void;
  /** Info views (Task 20); absent until they exist. */
  toggleInfoViews?(): void;

  // inspector
  readonly inspect: ReadonlySignal<InspectView | null>;
  closeInspect(): void;

  // budget
  readonly budget: ReadonlySignal<BudgetView>;
  setTax(zone: ZoneKind, rate: number): void;
  setService(id: string, pct: number): void;
  takeLoan(tier: 1 | 2 | 3): Promise<UiResult>;
  repayLoan(id: number): Promise<UiResult>;

  // goals
  readonly milestones: ReadonlySignal<readonly MilestoneView[]>;
  /** Milestone just reached (shows the celebration banner) until `dismissCelebration`. */
  readonly celebration: ReadonlySignal<number | null>;
  dismissCelebration(): void;

  // saves: promises reject with a SaveError (`kind`: corrupt | too-new | quota | io | not-found)
  readonly canContinue: ReadonlySignal<boolean>;
  listSaves(): Promise<SaveSlotView[]>;
  /** `slot` null writes a new manual slot. */
  save(slot: string | null, name: string): Promise<void>;
  load(slot: string): Promise<void>;
  deleteSave(slot: string): Promise<void>;
  /** Downloads the current city as a file. */
  exportSave(): Promise<void>;
  importSave(file: File): Promise<void>;
  quickSave(): Promise<void>;

  // new game and menu
  readonly presets: readonly PresetView[];
  mapPreview(preset: MapPresetId, seed: number): Promise<ImageBitmap | HTMLCanvasElement>;
  startNew(req: NewGameRequest): void;
  continueLatest(): void;
  quitToMenu(): void;

  // settings
  readonly settings: ReadonlySignal<Settings>;
  updateSettings(patch: Partial<Settings>): void;
}
