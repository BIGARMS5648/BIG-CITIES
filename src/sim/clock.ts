// Game time. One tick is 1/TICKS_PER_GAME_MINUTE game minutes; tick 0 is day 1, 08:00.

export const TICKS_PER_GAME_MINUTE = 4;
export const MINUTES_PER_DAY = 1440;
export const TICKS_PER_HOUR = 60 * TICKS_PER_GAME_MINUTE;
export const TICKS_PER_DAY = MINUTES_PER_DAY * TICKS_PER_GAME_MINUTE;
/** A new game starts at this minute of day 1. */
export const START_MINUTE = 8 * 60;
export const DAYS_PER_WEEK = 7, WEEKS_PER_MONTH = 4, MONTHS_PER_YEAR = 12;

const START_TICKS = START_MINUTE * TICKS_PER_GAME_MINUTE;

export class Clock {
  /** Ticks since the start of the game (the only state; saved as is). */
  constructor(public tick = 0) {}

  /** Ticks since midnight before day 1. */
  private get abs(): number {
    return START_TICKS + this.tick;
  }

  /** Day number, starting at 1. */
  get day(): number {
    return 1 + Math.floor(this.abs / TICKS_PER_DAY);
  }

  get minuteOfDay(): number {
    return Math.floor((this.abs % TICKS_PER_DAY) / TICKS_PER_GAME_MINUTE);
  }

  get hour(): number {
    return Math.floor(this.minuteOfDay / 60);
  }

  /** 0..6; day 1 is weekday 0. */
  get weekday(): number {
    return (this.day - 1) % DAYS_PER_WEEK;
  }

  /** Whole weeks since the start of the game (0-based). */
  get week(): number {
    return Math.floor((this.day - 1) / DAYS_PER_WEEK);
  }

  advance(): void {
    this.tick++;
  }

  /** True on the tick that starts a new hour (never at tick 0). */
  isNewHour(): boolean {
    return this.tick > 0 && this.abs % TICKS_PER_HOUR === 0;
  }

  /** True on the tick that starts a new day (midnight). */
  isNewDay(): boolean {
    return this.tick > 0 && this.abs % TICKS_PER_DAY === 0;
  }

  /** True on the tick that starts the first day of a week. */
  isNewWeek(): boolean {
    return this.isNewDay() && this.weekday === 0;
  }
}

/** Game calendar of a day (1-based): 7-day weeks, 4-week months, 12 months. All fields but weekday are 1-based. */
export function calendar(day: number): { year: number; month: number; week: number; weekday: number } {
  if (!Number.isInteger(day) || day < 1) throw new RangeError(`calendar: day must be an integer >= 1, got ${day}`);
  const d = day - 1;
  const weeks = Math.floor(d / DAYS_PER_WEEK);
  const months = Math.floor(weeks / WEEKS_PER_MONTH);
  return {
    year: 1 + Math.floor(months / MONTHS_PER_YEAR),
    month: 1 + (months % MONTHS_PER_YEAR),
    week: 1 + (weeks % WEEKS_PER_MONTH),
    weekday: d % DAYS_PER_WEEK,
  };
}
