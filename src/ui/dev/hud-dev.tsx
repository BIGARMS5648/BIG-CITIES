// Dev-only entry for hud.html: the real mountUI on the scripted fake game over a still of the 3D view.
//   hud.html?screen=<id>&lang=<ko|en>&scale=<0.85..1.3>  plus optional money, name, feed, sandbox, still,
//   reject=<loan,save,tax> (those calls fail, to check the error toasts)
// Screens: see SCREENS below.
import { locale, setLocale } from '../../content/i18n';
import { currentThumbAtlas, setThumbAtlas, type ThumbAtlas } from '../hud/Thumb';
import backdropUrl from '../../../tools/hud-dev/backdrop.jpg';
import { mountUI } from '../mount';
import { setUiSoundHook } from '../kit/sound';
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
  ...(q.has('reject') ? { reject: (q.get('reject') ?? '').split(',') } : {}),
};
const { game, log } = fakeGame(opts);
const scale = Number(q.get('scale'));
if (scale > 0) game.updateSettings({ uiScale: scale });

const img = document.createElement('img');
img.id = 'backdrop';
img.src = backdropUrl;
img.alt = '';
document.body.prepend(img);

/** Every UI sound the kit asked for, for hud:check (the dev page has no audio engine). */
const sounds: string[] = [];
setUiSoundHook((id) => {
  sounds.push(id);
  // Also counted in sessionStorage, so a click that reloads the page (the fatal screen) is still heard.
  sessionStorage.setItem('hud-sounds', String(Number(sessionStorage.getItem('hud-sounds') ?? 0) + 1));
});

const unmount = mountUI(document.getElementById('app') as HTMLElement, game, { setup: screen.ui });

/**
 * For hud:check: unmounts the page's UI, then mounts and unmounts a second one with other globals
 * and lists every global (UI size, language, thumbnail atlas, resize listener) not put back.
 */
function unmountProbe(): string[] {
  unmount();
  const html = document.documentElement;
  const problems: string[] = [];
  if (html.style.getPropertyValue('--ui-scale')) problems.push('--ui-scale left on <html> after unmount');
  const sentinel: ThumbAtlas = { image: 'data:,', size: [1, 1], frames: {} };
  setThumbAtlas(sentinel);
  html.style.setProperty('--ui-scale', '0.77');
  const other = lang === 'ko' ? 'en' : 'ko';
  const root = document.createElement('div');
  document.body.append(root);
  const live = new Map<unknown, string>();
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  window.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => (live.set(fn, type), add(type, fn, o))) as typeof window.addEventListener;
  window.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, o?: boolean | EventListenerOptions) => (live.delete(fn), remove(type, fn, o))) as typeof window.removeEventListener;
  const stop = mountUI(root, fakeGame({ locale: other, still: true }).game, { thumbs: null });
  if (locale.peek() !== other || currentThumbAtlas() !== null || html.style.getPropertyValue('--ui-scale') === '0.77') problems.push('second mount did not apply its globals');
  stop();
  root.remove();
  window.addEventListener = add;
  window.removeEventListener = remove;
  if (live.size) problems.push(`window listeners left after unmount: ${[...live.values()].join(', ')}`);
  window.dispatchEvent(new Event('resize'));
  if (html.style.getPropertyValue('--ui-scale') !== '0.77') problems.push(`--ui-scale not restored (${html.style.getPropertyValue('--ui-scale')})`);
  if (locale.peek() !== lang) problems.push(`locale not restored (${locale.peek()})`);
  if (currentThumbAtlas() !== sentinel) problems.push('thumbnail atlas not restored');
  return problems;
}

Object.assign(window, { __hud: { game, log, ready: true, unmountProbe, sounds } });
