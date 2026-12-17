// Dev-only entry for hud.html: the real mountUI on the scripted fake game over a still of the 3D view.
//   hud.html?screen=<id>&lang=<ko|en>&scale=<0.85..1.3>  plus optional money, name, feed, sandbox, still
// Screens: see SCREENS below.
import { setLocale } from '../../content/i18n';
import backdropUrl from '../../../tools/hud-dev/backdrop.jpg';
import { mountUI } from '../mount';
import { openModal, type UiState } from '../state';
import type { BudgetSection } from '../panels/Budget';
import type { SettingsTab } from '../panels/Settings';
import { fakeGame, type FakeOptions } from './fakeGame';

const LONG_NAME = 'Grand Riverside Metropolitan Harbour City';

/** Each dev screen: fake-game options and UI state to start from. */
export const SCREENS: Record<string, { game?: FakeOptions; ui?: (ui: UiState) => void }> = {
  menu: { game: { phase: 'menu' } },
  newgame: { game: { phase: 'menu' }, ui: (ui) => (ui.menuScreen.value = 'newgame') },
  load: { game: { phase: 'menu' }, ui: (ui) => ((ui.savesMode.value = 'load'), openModal(ui, 'saves')) },
  loading: { game: { phase: 'loading' } },
  hud: {},
  tool: { game: { tool: 'road.street' } },
  broke: { game: { money: -12480, tool: 'power.wind' } },
  stress: { game: { cityName: LONG_NAME, feed: 8, sandbox: true, money: -3120450, tool: 'zone.resLow', reached: 3 } },
  inspect: { game: { inspect: 'building' } },
  'inspect-vehicle': { game: { inspect: 'vehicle' } },
  'inspect-road': { game: { inspect: 'road' } },
  budget: { ui: (ui) => (ui.dock.value = 'budget') },
  'budget-taxes': { game: { reached: 3 }, ui: (ui) => ((ui.dock.value = 'budget'), (ui.budgetSection.value = 'taxes' satisfies BudgetSection)) },
  'budget-services': { ui: (ui) => ((ui.dock.value = 'budget'), (ui.budgetSection.value = 'services')) },
  'budget-loans': { ui: (ui) => ((ui.dock.value = 'budget'), (ui.budgetSection.value = 'loans')) },
  'budget-red': { game: { money: -12480, inspect: 'building' }, ui: (ui) => (ui.dock.value = 'budget') },
  goals: { ui: (ui) => (ui.dock.value = 'goals') },
  saves: { ui: (ui) => openModal(ui, 'saves') },
  pause: { ui: (ui) => openModal(ui, 'pause') },
  'settings-graphics': { ui: (ui) => openModal(ui, 'settings') },
  'settings-sound': { ui: (ui) => ((ui.settingsTab.value = 'sound' satisfies SettingsTab), openModal(ui, 'settings')) },
  'settings-game': { ui: (ui) => ((ui.settingsTab.value = 'game'), openModal(ui, 'settings')) },
  'settings-controls': { ui: (ui) => ((ui.settingsTab.value = 'controls'), openModal(ui, 'settings')) },
  credits: { game: { phase: 'menu' }, ui: (ui) => openModal(ui, 'credits') },
  celebrate: { game: { celebrate: true, reached: 2 } },
  fatal: { game: { phase: 'fatal' } },
};

const q = new URLSearchParams(location.search);
const lang = q.get('lang') === 'en' ? 'en' : 'ko';
setLocale(lang);
const screen = SCREENS[q.get('screen') ?? 'hud'] ?? SCREENS.hud;
const num = (k: string) => (q.has(k) ? Number(q.get(k)) : undefined);
const opts: FakeOptions = {
  ...screen.game,
  locale: lang,
  still: q.get('still') === '1',
  ...(q.has('money') ? { money: num('money') } : {}),
  ...(q.has('name') ? { cityName: q.get('name') ?? '' } : {}),
  ...(q.has('feed') ? { feed: num('feed') } : {}),
  ...(q.has('sandbox') ? { sandbox: q.get('sandbox') === '1' } : {}),
};
const { game, log } = fakeGame(opts);
const scale = Number(q.get('scale'));
if (scale > 0) game.updateSettings({ uiScale: scale });

const img = document.createElement('img');
img.id = 'backdrop';
img.src = backdropUrl;
img.alt = '';
document.body.prepend(img);

mountUI(document.getElementById('app') as HTMLElement, game, { setup: screen.ui });
Object.assign(window, { __hud: { game, log, ready: true } });
