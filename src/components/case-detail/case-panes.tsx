import type { ReactNode } from 'react';
import { handoverKinds } from '@/lib/case-detail/handover';
import type { CaseTabKey } from '@/lib/case-detail-tabs';
import type { CaseDetailView } from '@/lib/case-detail/view';
import { ledgerPaneVisible } from '@/lib/case-detail/ledger';
import { settlementPaneVisible } from '@/lib/case-detail/settlement';
import { repairsPaneVisible } from '@/lib/case-detail/repairs';
import CaseHandover from './handover/CaseHandover';
import CaseLedger from './ledger/CaseLedger';
import CaseRepairs from './repairs/CaseRepairs';
import CaseSettlement from './settlement/CaseSettlement';
import { PendingCancelPeriods } from './settlement/CaseCancelPeriods';

// 新版案件詳情的頁籤內容（#1046 的 panes）：每個頁籤有內容才傳，沒有傳的頁籤不顯示也不掛載。
// 這裡集中決定「哪個頁籤有內容」，頁面只呼叫一次。結算（#1043）已加入；事件做好之後加進來（#1044、#966）。
// 只有主辦組織（host）有：別的組織的成員讀不到點交。示範資料不呼叫 API，所以只在真實案件的頁面用。

export type CasePanes = Partial<Record<Exclude<CaseTabKey, 'overview'>, ReactNode>>;

/**
 * 概況的「取消終止日之後的應收期別」（#1784）：退租中的代管租賃案件。結算中在結算頁籤取消；退租中沒有結算頁籤，所以放概況。
 * 委託已失效、屋主使用代辦帳號不能登入時，由業者的管理員代為取消。現在輪不輪到這個人由元件讀 API 判定，輪不到時什麼都不顯示。
 */
export function caseCancelPeriods(detail: CaseDetailView): ReactNode {
  if ((detail.scope ?? 'host') !== 'host' || detail.kind !== 'lease' || detail.businessType !== 'managed' || detail.state !== 'move_out') return undefined;
  return <PendingCancelPeriods caseId={detail.id} />;
}

export function casePanes(detail: CaseDetailView): CasePanes {
  if ((detail.scope ?? 'host') !== 'host') return {};
  const panes: CasePanes = {};
  // 帳務（#1042）：租賃類案件生效中以後。應收期別自動建立，業者登錄收租、看出未收
  if (ledgerPaneVisible(detail.kind, detail.state)) panes.billing = <CaseLedger caseId={detail.id} />;
  const hasHandover = handoverKinds(detail.kind, detail.state, []).length > 0;
  const hasRepairs = repairsPaneVisible(detail.kind, detail.state);
  // 點交與修繕在同一個頁籤：上面點交（#1040），下面修繕（#1041），兩區各自讀自己的 API
  if (hasHandover || hasRepairs) {
    panes.handover = (
      <div className="flex flex-col gap-8">
        {hasHandover && <CaseHandover caseId={detail.id} caseKind={detail.kind} caseState={detail.state} businessType={detail.businessType ?? null} members={detail.members ?? []} />}
        {hasRepairs && <CaseRepairs caseId={detail.id} caseKind={detail.kind} members={detail.members ?? []} />}
      </div>
    );
  }
  // 結算（#1043）：結算中與已結案的租賃類案件。表單與唯讀紀錄由伺服器的 meta.canClose 決定
  if (settlementPaneVisible(detail.kind, detail.state)) panes.settlement = <CaseSettlement caseId={detail.id} caseState={detail.state} />;
  return panes;
}
