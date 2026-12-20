import type { ReactNode } from 'react';
import { handoverKinds } from '@/lib/case-detail/handover';
import type { CaseTabKey } from '@/lib/case-detail-tabs';
import type { CaseDetailView } from '@/lib/case-detail/view';
import CaseHandover from './handover/CaseHandover';

// 新版案件詳情的頁籤內容（#1046 的 panes）：每個頁籤有內容才傳，沒有傳的頁籤不顯示也不掛載。
// 這裡集中決定「哪個頁籤有內容」，頁面只呼叫一次。帳務、修繕、結算與事件做好之後各自加進來（#1041 到 #1044、#966）。
// 只有主辦組織（host）有：別的組織的成員讀不到點交。示範資料不呼叫 API，所以只在真實案件的頁面用。

export type CasePanes = Partial<Record<Exclude<CaseTabKey, 'overview'>, ReactNode>>;

export function casePanes(detail: CaseDetailView): CasePanes {
  if ((detail.scope ?? 'host') !== 'host') return {};
  const panes: CasePanes = {};
  if (handoverKinds(detail.kind, detail.state, []).length > 0) {
    panes.handover = <CaseHandover caseId={detail.id} caseKind={detail.kind} caseState={detail.state} businessType={detail.businessType ?? null} members={detail.members ?? []} />;
  }
  return panes;
}
