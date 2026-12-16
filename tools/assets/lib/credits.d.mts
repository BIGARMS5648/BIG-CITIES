export const ALLOWED_LICENSES: string[];
export interface CreditEntry { id: string; title: string; author: string; source: string; license: string; date: string; files: string[] }
export interface Credits { entries: CreditEntry[]; generated: string[] }
export interface AuditResult { problems: string[]; uncovered: string[]; stale: string[]; ok: boolean }
/** `files` are paths relative to public/assets/. Reports bad entries, uncovered files and entries matching no file. */
export function auditCredits(credits: Credits, files: string[]): AuditResult;
export function renderCreditsMd(credits: Credits): string;
