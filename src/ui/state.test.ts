import { signal } from '@preact/signals';
import { beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from '../content/i18n';
import { toasts } from './kit/Toast';
import type { UiGame } from './model';
import { createUiState, guardGame, pauseForMenu, resumeFromMenu, togglePause } from './state';

beforeEach(() => setLocale('en'));

/** Just the clock of a game. */
function clock(start: number) {
  const stats = signal({ speed: start });
  const paused = signal(start === 0);
  const game = {
    stats,
    paused,
    setSpeed(s: number) {
      stats.value = { speed: s };
      paused.value = s === 0;
    },
  } as unknown as UiGame;
  return game;
}

describe('pause menu and the clock', () => {
  test('a running clock stops while the menu is open and restarts on resume', () => {
    const game = clock(3);
    const ui = createUiState();
    pauseForMenu(game, ui);
    expect(game.stats.value.speed).toBe(0);
    pauseForMenu(game, ui); // the menu shows again after a dialog stacked on it closes
    resumeFromMenu(game, ui);
    expect(game.stats.value.speed).toBe(3);
  });
  test('a manual pause (Space) stays paused after the menu closes', () => {
    const game = clock(2);
    const ui = createUiState();
    togglePause(game, ui);
    expect(game.stats.value.speed).toBe(0);
    pauseForMenu(game, ui);
    resumeFromMenu(game, ui);
    expect(game.stats.value.speed).toBe(0);
    togglePause(game, ui);
    expect(game.stats.value.speed).toBe(2);
  });
});

describe('guardGame', () => {
  test('a throwing method becomes an error toast; signals pass through', () => {
    const tax = signal(5);
    const game = guardGame({ tax, setTax() { throw new Error('boom'); } } as unknown as UiGame);
    const before = toasts.value.length;
    expect(() => game.setTax('resLow', 3)).not.toThrow();
    expect(toasts.value.length).toBe(before + 1);
    expect(toasts.value.at(-1)?.level).toBe('bad');
    expect((game as unknown as { tax: typeof tax }).tax).toBe(tax);
  });
  test('a promise-returning method that throws rejects instead', async () => {
    const game = guardGame({ takeLoan() { throw new Error('boom'); } } as unknown as UiGame);
    await expect(game.takeLoan(1)).rejects.toThrow('boom');
  });
});
