import { NOTICE_METHOD_LABELS } from '../labels/lease-family-labels';
import { taipeiDateOf } from '../review-period';
import type { NoticeDelivery } from '../sublease-owner-notice/delivery';
import type { SubleaseOwnerNoticeStatus } from '../sublease-owner-notice/reads';
import type { CaseDetailLessorNotice, CaseDetailLessorNoticeKind } from './view';
import type { DocumentTone } from './words';

// 新版案件詳情的「通知出租人」（#1050，ADR-0112 決議 7、8）。純函式，沒有 I/O。
// 事實由 getSubleaseOwnerNoticeStatus（#1086）讀出，這裡只決定寫成哪一種狀態、有哪些操作。
// 「已記錄」的定義（決議 8）：業者記錄書面通知，或平台寄的 email 已寄出；只排入未寄出的不算。

const ORIGIN_LABEL = { contract_completed: '簽完後自動寄出', resend: '重寄' } as const;

/** 判斷最近一封的結果，不看較舊的：較舊的失敗已被新的一封取代。 */
function kindOf(status: SubleaseOwnerNoticeStatus): CaseDetailLessorNoticeKind {
  if (status.externalRecord) return 'recorded';
  if (status.notified) return 'sent';
  const latest: NoticeDelivery | undefined = status.notices[0]?.delivery;
  if (latest === 'failed') return 'failed';
  if (latest === 'sending') return 'sending';
  return 'not_sent';
}

/**
 * @param can 呼叫者的權限：send 是 `sublease_owner_notice.send`，record 是 `sublease_owner_notice.record`。真正的檢查在各 route。
 * @param today 台北今天的日期（YYYY-MM-DD）。
 * 不適用（轉租合約還沒簽完）回 null：畫面不放這一區。
 */
export function lessorNoticeView(status: SubleaseOwnerNoticeStatus, can: { send: boolean; record: boolean }, today: string): CaseDetailLessorNotice | null {
  if (!status.applicable) return null;
  const kind = kindOf(status);
  const sent = status.notices.find((n) => n.sentAt !== null);
  const record = status.externalRecord;
  return {
    kind,
    overdue: kind !== 'recorded' && kind !== 'sent' && status.dueOn !== null && today > status.dueOn,
    completedOn: status.completedOn,
    dueOn: status.dueOn,
    // 寄送失敗；或先前寄出過、最近一封重寄失敗（狀態仍是已寄出，失敗原因另外寫出）
    failureReason: (kind === 'failed' || kind === 'sent') && status.notices[0]?.delivery === 'failed' ? (status.notices[0].failureReason ?? null) : null,
    latestFailed: (kind === 'failed' || kind === 'sent') && status.notices[0]?.delivery === 'failed',
    lastSentOn: sent?.sentAt ? taipeiDateOf(new Date(sent.sentAt)) : null,
    recipient: status.resendRecipient,
    // 寄送中重寄會重複寄；已記錄書面通知後平台不再寄
    canResend: can.send && status.resendRecipient !== null && kind !== 'recorded' && kind !== 'sending',
    canRecord: can.record && record === null,
    record: record
      ? {
          notifiedOn: record.notifiedOn,
          methodLabel: NOTICE_METHOD_LABELS[record.method],
          note: record.note,
          hasEvidence: record.hasEvidence,
          evidenceName: record.evidenceName,
          recordedOn: taipeiDateOf(new Date(record.recordedAt)),
        }
      : null,
    history: status.notices.map((n) => ({
      id: n.id,
      originLabel: ORIGIN_LABEL[n.origin],
      delivery: n.delivery,
      on: taipeiDateOf(new Date(n.sentAt ?? n.queuedAt)),
      recipient: n.recipientEmail,
      failureReason: n.failureReason,
    })),
  };
}

/** 概況文件項目列上「通知出租人」的狀態字、下一步與圖示。已完成的項目沒有下一步。 */
export function lessorNoticeItemWords(view: CaseDetailLessorNotice): { statusLabel: string; next: string | null; tone: DocumentTone } {
  const due = view.dueOn ? `${view.dueOn} 前` : '';
  switch (view.kind) {
    case 'recorded':
      return { statusLabel: '已記錄書面通知', next: null, tone: 'done' };
    case 'sent':
      return { statusLabel: '已寄出', next: null, tone: 'done' };
    case 'failed':
      return { statusLabel: '寄送失敗', next: `${view.failureReason ? `${view.failureReason}。` : ''}重寄，或記錄已用其他方式通知`, tone: 'error' };
    case 'sending':
      return { statusLabel: '寄送中', next: '等寄出結果', tone: 'current' };
    case 'not_sent':
      return { statusLabel: '未寄出', next: view.overdue ? '已過通知期限，請盡快通知出租人' : `${due}通知出租人`, tone: 'current' };
  }
}
