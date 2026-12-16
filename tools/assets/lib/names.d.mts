/** Lowercase kebab-case file name (extension kept, lowercased). Throws when nothing usable is left. */
export function kebabFileName(fileName: string): string;
export interface PlanItem { source: string; dir: string; name: string }
export interface PlannedFile { source: string; out: string }
/** Maps items to `<dir>/<kebab(name)>`; throws on two different sources with the same output path. */
export function planOutputs(items: PlanItem[], outName?: (name: string) => string): PlannedFile[];
