export interface SelectEntry { pack: string; from: string; to: string; rename?: 'kebab' }
export interface CopyPlanItem { pack: string; rel: string; out: string }
/** Expands selection entries into `{ pack, rel, out }`; `ext` (e.g. ".mp3") replaces the source extension. */
export function planSelection(entries: SelectEntry[], filesByPack: Record<string, string[]>, ext?: string): CopyPlanItem[];
