import type { ExternalCompletionReadResult } from '@/lib/inspection-external-completion/external-completion-api';
import type { CertificateExternalCompletionSummary } from '@/lib/inspection-records/types';

// 點交證明「在系統外完成」的入口判斷（#1100，規格 #1028 R11）。純函式，沒有 I/O。
// 權限與狀態由 API 判斷（GET 的 meta.canRecord 與 meta.blocker），這裡只決定畫哪個入口。

export type ExternalLoad = { status: 'loading' } | { status: 'unavailable' } | ({ status: 'ready' } & ExternalCompletionReadResult);

/** 這筆點交已經記錄過：主辦組織讀到全文，其他人只有點交資料裡的摘要。 */
export const externalDone = (load: ExternalLoad, summary: CertificateExternalCompletionSummary | null): boolean =>
  summary !== null || (load.status === 'ready' && load.record !== null);

/** 入口：能記錄是 record；線上證明簽署中是 signing（只說明）；其他沒有。 */
export function externalEntryKind(load: ExternalLoad, summary: CertificateExternalCompletionSummary | null): 'record' | 'signing' | null {
  if (load.status !== 'ready' || externalDone(load, summary)) return null;
  if (load.canRecord) return 'record';
  return load.blocker === 'certificate_signing' ? 'signing' : null;
}
