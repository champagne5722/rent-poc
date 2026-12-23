'use client';

import { CopyButton, VoidButton } from '@/components/contract-doc/DocActionButtons';
import { SendBlockersNote, SendButton } from '@/components/contract-doc/SendActions';
import type { CaseMainAction } from '@/lib/case-detail/view';

// 新版案件詳情的主要動作（#945）：下一步那一項合約文件的送簽、複製為新草稿與撤回，放在屬性欄上方的動作區（WorkspaceFrame 的 actions）。
// 按鈕與確認視窗和文件頁是同一組元件（DocActionButtons、SendActions）；要不要出現由文件頁同一份判斷決定
// （lib/contract-doc/actions，載入時算好放在 detail.mainAction），這裡只排版，不判斷權限與狀態。
// 每個畫面至多一顆主要按鈕（backoffice-ui）：送簽或複製為新草稿，排第一；撤回是危險樣式的次要按鈕，排最後。
// 草稿還不能送簽時不畫按鈕，列出還差哪幾項（#945 定案：缺項時主要動作是引導補完，不是送簽）。

export default function CaseMainActions({ action }: { action: CaseMainAction }) {
  const { contractId, documentName, keys, sendPlan } = action;
  const blockers = keys.includes('send') ? [] : (sendPlan?.blockers ?? []);
  return (
    <>
      {keys.includes('send') && sendPlan?.method && <SendButton id={contractId} documentName={documentName} signers={sendPlan.signers} method={sendPlan.method} />}
      {keys.includes('copy') && <CopyButton id={contractId} />}
      {keys.includes('void') && <VoidButton id={contractId} documentName={documentName} />}
      <SendBlockersNote blockers={blockers} links={sendPlan?.links} linkLabels={sendPlan?.linkLabels} owners={sendPlan?.owners} />
    </>
  );
}
