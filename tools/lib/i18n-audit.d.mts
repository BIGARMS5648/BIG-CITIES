export interface TextFinding {
  line: number;
  text: string;
  kind: 'text' | 'attribute';
}
export function compareKeys(ko: string[], en: string[]): { missingInEn: string[]; missingInKo: string[] };
export function extractTCalls(source: string): { key: string; line: number }[];
export function findUnusedKeys(keys: string[], sources: string[]): string[];
export function findUntranslatedText(source: string): TextFinding[];
