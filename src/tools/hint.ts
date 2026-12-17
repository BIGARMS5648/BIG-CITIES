// Hints of the tools: refusal reasons from the simulation's plans and results, as i18n keys.
import type { StringKey } from '../content/i18n';
import { ko } from '../content/i18n/ko';
import type { ToolHint } from '../ui/model';

/** The i18n key of a refusal reason (`err.*` from a plan or a command result); unknown reasons read 'err.unexpected'. */
export function reasonKey(reason: string | undefined): StringKey {
  return reason !== undefined && Object.hasOwn(ko, reason) ? (reason as StringKey) : 'err.unexpected';
}

/** A refusal hint; `cost` is shown with err.noMoney (what it would have cost). */
export function refusal(reason: string | undefined, cost?: number): ToolHint {
  const textKey = reasonKey(reason);
  return textKey === 'err.noMoney' && cost !== undefined ? { textKey, cost, ok: false } : { textKey, ok: false };
}
