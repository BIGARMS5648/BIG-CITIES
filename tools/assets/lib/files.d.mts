export function listFiles(dir: string): string[];
export function writeIfChanged(file: string, bytes: Uint8Array): boolean;
export function prune(root: string, tops: string[], keep: Set<string>): number;
