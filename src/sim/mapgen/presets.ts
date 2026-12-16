export type MapPresetId = 'plains' | 'valley' | 'bay' | 'highlands' | 'islands';

export interface PresetDef {
  /** Seed used when the player picks the preset without entering one. */
  seed: number;
  /** i18n keys; the strings live with the UI. */
  nameKey: string;
  descKey: string;
  difficulty: 1 | 2 | 3;
}

export const PRESET_IDS: readonly MapPresetId[] = ['plains', 'valley', 'bay', 'highlands', 'islands'];

export const PRESETS: Record<MapPresetId, PresetDef> = {
  plains: { seed: 1216, nameKey: 'map.plains.name', descKey: 'map.plains.desc', difficulty: 1 },
  valley: { seed: 2718, nameKey: 'map.valley.name', descKey: 'map.valley.desc', difficulty: 2 },
  bay: { seed: 3141, nameKey: 'map.bay.name', descKey: 'map.bay.desc', difficulty: 1 },
  highlands: { seed: 4669, nameKey: 'map.highlands.name', descKey: 'map.highlands.desc', difficulty: 3 },
  islands: { seed: 5772, nameKey: 'map.islands.name', descKey: 'map.islands.desc', difficulty: 3 },
};
