// The build tools' data: which catalog id opens which tool, their cursors, keys, sounds and limits.
// The ids are the BuildItem ids of the build menu (src/ui/dev/fakeCatalog.ts); the HUD calls
// `ToolManager.select(id)` with exactly these.
import type { SfxId } from './sfx';
import type { RoadTypeId } from '../sim/types';

/** Catalog id → road type of the road tool. */
export const ROAD_TOOL_TYPES: Readonly<Record<string, RoadTypeId>> = {
  'road.dirt': 'dirt',
  'road.street': 'street',
  'road.oneway': 'oneway',
  'road.highway': 'highway',
};
export const ROUNDABOUT_TOOL_ID = 'road.roundabout';
export const CONTROL_TOOL_ID = 'road.control';
export const BULLDOZE_TOOL_ID = 'bulldoze';

/** Every tool id the ToolManager knows, in build-menu order. */
export const TOOL_IDS: readonly string[] = [...Object.keys(ROAD_TOOL_TYPES), ROUNDABOUT_TOOL_ID, CONTROL_TOOL_ID, BULLDOZE_TOOL_ID];

export type ToolKind = 'road' | 'roundabout' | 'control' | 'bulldoze';

/** A cursor image of the Cursor Pack (`assets/cursors/<file>.png`, 32 px) and its hot spot in image pixels. */
export interface ToolCursor { file: string; x: number; y: number }

/** Cursors per tool kind (hot spots measured on the images: the pencil tip, the target centre, ...). */
export const TOOL_CURSORS: Readonly<Record<ToolKind, ToolCursor>> = {
  road: { file: 'drawing-pencil', x: 6, y: 6 },
  roundabout: { file: 'target-a', x: 16, y: 16 },
  control: { file: 'tool-wrench', x: 7, y: 7 },
  bulldoze: { file: 'drawing-eraser', x: 6, y: 10 },
};

/** CSS `cursor` value of a tool cursor; `fallback` is the system cursor used until the image loads. */
export function cursorCss(c: ToolCursor, fallback = 'crosshair'): string {
  return `url("assets/cursors/${c.file}.png") ${c.x} ${c.y}, ${fallback}`;
}

/**
 * Keys the tools read (KeyboardEvent.code). Not rebindable actions: they only mean something while a
 * tool is active. `cancel` is the default of the rebindable 'cancel' action (Escape).
 */
export const TOOL_KEYS = {
  /** Road tool: switches between ground-following (`auto`) and elevated roads. */
  elevate: 'KeyT',
  /** Road tool: held, it fixes the path's corner where the end of the road is when it goes down. */
  fixCorner: ['ShiftLeft', 'ShiftRight'],
  /** First press cancels what the tool is doing; a second one puts the tool away. */
  cancel: 'Escape',
} as const;

export const TOOL_INPUT = {
  /** A right press that moves less than this (CSS px) before it is released is a click (it cancels). */
  clickSlopPx: 5,
} as const;

/** Sounds of the tools. The road's own build sound plays as its tiles settle (RoadLayer.onLand). */
export const TOOL_SFX = {
  /** A built road tile settles. */
  roadLands: 'build.road',
  /** Money left the city for a build. */
  spend: 'money.spend',
  /** A roundabout was placed, a junction control changed. */
  place: 'build.place',
  bulldoze: 'build.bulldoze',
  /** A plan or a command was refused. */
  denied: 'build.denied',
  /** A release that changes nothing (the road is all there already): neutral, nothing went wrong. */
  nothing: 'ui.tick',
  /** The first click of a click-click road: its start is set. */
  anchor: 'ui.click',
  /** A tool key switched a mode (the road tool's elevate key). */
  toggle: 'ui.toggle',
  /** A cancel (Escape, a right click), or Escape putting the tool away. */
  close: 'ui.close',
} as const satisfies Record<string, SfxId>;
