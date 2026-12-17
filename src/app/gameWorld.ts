// What the game draws of the city and how the player edits it: the road layer and the preview
// (ghost) layer on the renderer, the ToolManager on the mirror World, and the canvas input that
// drives the tools. Every piece registers its cleanup in the game's one cleanup list as soon as it
// exists, so a failure halfway through still takes down what was made.
import type { AudioEngine } from '../audio/engine';
import { GHOST_TILE_MODEL, roadTileModels } from '../content/roadTiles';
import { TOOL_SFX } from '../content/tools';
import type { SimHost } from '../host/simHost';
import type { Renderer } from '../render/renderer';
import { GhostLayer } from '../render/world/ghosts';
import { RoadLayer } from '../render/world/roads';
import type { World } from '../sim/world';
import { ToolManager } from '../tools/toolManager';
import { attachToolInput } from './toolInput';

/** The model kits the world layers draw from (road tiles, furniture, the ghost tile), besides RENDERER_KITS. */
export const WORLD_KITS: readonly string[] = [
  ...new Set([...roadTileModels(), GHOST_TILE_MODEL].map((id) => id.slice(0, id.indexOf('/')))),
];

export interface GameWorldOptions {
  canvas: HTMLCanvasElement;
  renderer: Pick<Renderer, 'addLayer' | 'removeLayer' | 'pickTile' | 'assets' | 'worldMaterial'>;
  /** The main-thread mirror (the host applies each delta to it before its 'delta' event). */
  world: World;
  host: Pick<SimHost, 'send' | 'on' | 'lastStats'>;
  audio: Pick<AudioEngine, 'sfx'>;
  /** A sandbox game never runs out of money (its stats balance is not a limit). */
  sandbox: boolean;
}

export interface GameWorld {
  readonly roads: RoadLayer;
  readonly ghosts: GhostLayer;
  readonly tools: ToolManager;
  /** Once a frame before the renderer's update: re-picks the tile under the pointer, redraws the preview. */
  update(): void;
}

/** Creates the world layers, the tools and their input; pushes each cleanup onto `cleanups` (run in reverse). */
export function attachGameWorld(o: GameWorldOptions, cleanups: Array<() => void>): GameWorld {
  const { canvas, renderer: r } = o;

  const roads = new RoadLayer(o.world, r.assets, r.worldMaterial);
  cleanups.push(() => {
    r.removeLayer(roads);
    roads.dispose();
  });
  r.addLayer(roads);
  // Each piece of a new road makes its sound as it touches down (the sfx table spaces them out).
  roads.onLand = () => o.audio.sfx(TOOL_SFX.roadLands);

  const ghosts = new GhostLayer(r.assets);
  cleanups.push(() => {
    r.removeLayer(ghosts);
    ghosts.dispose();
  });
  r.addLayer(ghosts);

  const tools = new ToolManager({
    world: o.world,
    ghosts,
    send: (cmd) => o.host.send(cmd),
    // Unknown before the first stats: the simulation is the judge then.
    funds: () => (o.sandbox ? Infinity : (o.host.lastStats()?.money ?? Infinity)),
    sound: (id) => o.audio.sfx(id),
    setCursor: (css) => {
      canvas.style.cursor = css;
    },
  });
  cleanups.push(() => tools.dispose()); // puts the tool away: clears the preview and the cursor
  cleanups.push(o.host.on('delta', () => tools.worldChanged()));

  const input = attachToolInput(canvas, tools, { pick: (x, y) => r.pickTile(x, y) });
  cleanups.push(() => input.dispose());

  return {
    roads,
    ghosts,
    tools,
    update() {
      input.refresh();
      tools.update();
    },
  };
}
