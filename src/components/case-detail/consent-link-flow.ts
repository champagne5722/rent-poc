import { taipeiDateOf } from '@/lib/review-period';
import type { ConsentLinkOutcome } from '@/lib/sign-link/copy-consent-link';
import type { ResendResult } from '@/lib/case-detail/consent-delivery-api';

// 取得連結與重寄按下之後的流程（#1051）。專案沒有 DOM 測試環境，所以流程寫成純函式的狀態轉換，元件只負責把結果交給它。
// 取得連結的重點：結果不明（回應遺失）時，後端可能已提交、先前的連結可能已失效，所以關閉視窗時一定重新讀取頁面。

export interface LinkFlowView {
  busy: boolean;
  /** 取得失敗、結果不明或瀏覽器不支援剪貼簿的說明。 */
  error: string | null;
  /** 連結已取得，但複製被擋下。再按「再試一次」只複製同一個連結。 */
  blocked: { title: string; message: string } | null;
  /** 頁面上的交付狀態可能已經和這裡不同（連結已取得，或結果不明）：關閉時重新讀取。 */
  needsRefresh: boolean;
}

export const INITIAL_LINK_FLOW: LinkFlowView = { busy: false, error: null, blocked: null, needsRefresh: false };

export const linkFlowStarted = (view: LinkFlowView): LinkFlowView => ({ ...view, busy: true, error: null });

export function linkFlowSettled(view: LinkFlowView, outcome: ConsentLinkOutcome): { view: LinkFlowView; close: boolean; feedback: string | null } {
  switch (outcome.kind) {
    case 'copied':
      return {
        view: { ...view, busy: false, error: null, blocked: null, needsRefresh: true },
        close: true,
        feedback: `${outcome.message}。連結有效到 ${taipeiDateOf(new Date(outcome.expiresAt))}。先前的連結已失效。`,
      };
    case 'fetch_failed':
      // 只有 4xx 是確定沒有取得；結果不明時先前的連結可能已失效，關閉時要重新讀取
      return { view: { ...view, busy: false, error: outcome.message, needsRefresh: view.needsRefresh || outcome.unknown }, close: false, feedback: null };
    case 'unsupported':
      return { view: { ...view, busy: false, error: outcome.message }, close: false, feedback: null };
    case 'copy_blocked':
      return { view: { ...view, busy: false, error: null, blocked: { title: outcome.title, message: outcome.message }, needsRefresh: true }, close: false, feedback: null };
  }
}

/** 關閉視窗（取消、完成或離開）時要不要重新讀取頁面。 */
export const linkFlowClosed = (view: LinkFlowView): { refresh: boolean } => ({ refresh: view.needsRefresh });

/** 重寄的結果：成功就關閉視窗、寫是哪一位並重新讀取；失敗留著視窗寫原因。 */
export function resendSettled(name: string, result: ResendResult): { close: boolean; error: string | null; feedback: string | null; refresh: boolean } {
  return result.ok ? { close: true, error: null, feedback: `${name}：${result.message}`, refresh: true } : { close: false, error: result.message, feedback: null, refresh: false };
}
