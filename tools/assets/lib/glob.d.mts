export function globToRegExp(glob: string): RegExp;
/** True when the '/'-separated relative path matches the glob (`*`/`?` within a segment, `**` across segments). */
export function matchGlob(glob: string, relPath: string): boolean;
