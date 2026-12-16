export interface OgaFile {
  url: string;
  sha256?: string;
}
export interface OgaSource {
  slug: string;
  kind: 'music' | 'ambience';
  page: string;
  license: string;
  files: OgaFile[];
}
export const OGA_HOST: string;
export const OGA_MAX_BYTES: number;
export const OGA_KINDS: readonly string[];
export function isOgaSource(source: { kind?: string } | null | undefined): boolean;
/** File name under .cache/dl/<slug>/ for a download URL (decoded, only [A-Za-z0-9._-]). */
export function localFileName(url: string): string;
/** Throws when the source entry breaks the rules (host, licence, page, file URLs, names, hashes). */
export function checkOgaSource(source: unknown): void;
