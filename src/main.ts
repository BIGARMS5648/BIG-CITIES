// Page entry: picks the route (game, gallery or a development scene), starts it and makes sure the
// page never ends in a blank screen: every failure turns into a notice with a reload button.
import { setLocale } from './content/i18n';
import { parseRoute, type Route } from './app/route';
import { showNotice } from './app/bootNotice';
import type { GameStart } from './app/game';
import type { SaveData } from './sim/save/format';
import './ui/kit/kit.css';

/**
 * Returns true when the canvas can create a WebGL2 context. Probe a throwaway canvas: a canvas keeps
 * its first context, so probing the game canvas would drop the renderer's context attributes.
 */
export function hasWebGL2(canvas: Pick<HTMLCanvasElement, 'getContext'>): boolean {
  try {
    const gl = canvas.getContext('webgl2') as WebGL2RenderingContext | null;
    if (!gl) return false;
    gl.getExtension?.('WEBGL_lose_context')?.loseContext(); // free the probe context right away
    return true;
  } catch {
    return false;
  }
}

/** Creates #game and #ui; returns the canvas, or null when WebGL2 is missing (a notice is shown). */
export async function boot(doc: Document = document): Promise<HTMLCanvasElement | null> {
  const canvas = doc.createElement('canvas');
  canvas.id = 'game';
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block';
  const ui = doc.createElement('div');
  ui.id = 'ui';
  ui.style.cssText = 'position:fixed;inset:0;pointer-events:none';
  doc.body.append(canvas, ui);

  if (!hasWebGL2(doc.createElement('canvas'))) {
    showNotice(doc, ui, 'unsupported');
    return null;
  }
  return canvas;
}

function applyOptions(doc: Document, route: Route): void {
  if (route.locale) setLocale(route.locale);
  if (route.uiScale) doc.documentElement.style.setProperty('--ui-scale', String(route.uiScale));
}

/** A save slot that could not be read (missing, corrupt, from a newer version): its own notice text. */
export class SaveLoadError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SaveLoadError';
  }
}

/** Turns `{ loadSlot }` into `{ load: SaveData }` by reading the slot (which is left untouched); other starts pass through. */
export async function resolveStart(
  start: GameStart | { loadSlot: string },
  read: (slot: string) => Promise<SaveData>,
): Promise<GameStart> {
  if (!('loadSlot' in start)) return start;
  try {
    return { load: await read(start.loadSlot) };
  } catch (err) {
    throw new SaveLoadError(err instanceof Error ? err.message : String(err), { cause: err });
  }
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The component gallery: no renderer, no simulation; its code is loaded only here. */
async function startGallery(doc: Document, win: Window): Promise<void> {
  const [{ mountGallery }] = await Promise.all([import('./ui/Gallery'), import('./ui/gallery.css')]);
  doc.documentElement.style.overflow = 'auto';
  doc.body.style.cssText = 'height:auto;overflow:auto;overflow-x:hidden';
  const root = doc.createElement('div');
  root.id = 'app';
  doc.body.append(root);
  mountGallery(root);
  await doc.fonts?.ready;
  win.__stats = { drawCalls: 0, triangles: 0, fps: 0 };
  win.__ready = true;
}

/** Starts the page for `search`. Never rejects: failures are shown as notices. */
export async function startApp(doc: Document = document, win: Window = window): Promise<void> {
  let route: Route;
  try {
    route = parseRoute(win.location.search);
    applyOptions(doc, route);
    if (route.kind === 'gallery') {
      await startGallery(doc, win);
      return;
    }
  } catch (err) {
    showFailure(doc, err);
    return;
  }

  const canvas = await boot(doc);
  if (!canvas) return;
  const ui = doc.getElementById('ui') as HTMLElement;
  const hideLoading = showNotice(doc, ui, 'loading');
  try {
    const assetsUrl = `${import.meta.env.BASE_URL}assets/`;
    const [{ createAssetStore }, { runScene }, { launchGame }] = await Promise.all([
      import('./assets/store'),
      import('./app/scenes'),
      import('./app/scenes/game'),
    ]);
    await import('./app/scenes/index'); // registers every scene
    const ctx = { canvas, ui, quality: route.quality, mode: route.mode, assetsUrl, onFirstFrame: hideLoading, hideLoading };
    if (route.kind === 'scene') {
      await runScene(route.name, { ...ctx, params: new URLSearchParams(win.location.search) });
    } else if (route.kind === 'game') {
      const start = await resolveStart(route.start, async (slot) => (await (await import('./save/slots')).openSlotStore()).read(slot));
      await launchGame({ ...ctx, params: new URLSearchParams() }, createAssetStore(assetsUrl), start);
    }
  } catch (err) {
    hideLoading();
    showFailure(doc, err);
  }
}

function showFailure(doc: Document, err: unknown): void {
  console.error(err);
  const ui = doc.getElementById('ui') ?? doc.body.appendChild(Object.assign(doc.createElement('div'), { id: 'ui' }));
  showNotice(doc, ui as HTMLElement, err instanceof SaveLoadError ? 'loadFailed' : 'startFailed', { detail: errorText(err) });
}

if (typeof document !== 'undefined') {
  void startApp().catch((err) => showFailure(document, err));
}
