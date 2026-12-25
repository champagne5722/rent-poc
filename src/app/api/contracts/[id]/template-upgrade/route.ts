import { NextRequest } from 'next/server';
import { appendAudit } from '@/lib/audit';
import { authorizeIgnoringState } from '@/lib/authorize';
import { findClause, selectedClauseIds } from '@/lib/clause-library';
import { upgradeDraftFields } from '@/lib/contract-types/lease';
import { getContract, saveDraft } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { unopenedTemplateFor } from '@/lib/contracts/unopened-template';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';
import { settlePremisesKey, withPremisesMark } from '@/lib/premises-mark/contract-draft';
import { getProperty } from '@/lib/properties';
import { currentTemplate } from '@/lib/template-registry';

// 住宅租賃契約的草稿升到新草稿現在會綁的範本版本（#1492，ADR-0005）。存草稿換不掉範本（template-lock.ts），升版只有這一條路。
// 請求沒有內容：要升到哪一版由伺服器決定，和建立草稿同一個來源（currentTemplate；開發與測試環境得用 unopenedTemplateFor 指定）。
// 做的事：
// - 綁上新的版本，勾選的選用條款換成平台最新條文；升到 v7 時拿掉已停用的（clause-library.ts 的 RETIRED_FROM_V7）。
// - 登記標示照建立草稿的規則，換成物件現在的那一份（withPremisesMark）：草稿上改過的登記標示會被取代。
// - 每月繳款日還是舊版的預填值時清空，由雙方重新約定（upgradeDraftFields）；使用者改過的保留。
// - 其他欄位與簽名框不動。內容有改動，審閱期的交付日由資料庫清空，要重新交付。
// 授權和編輯草稿（PUT /api/contracts/[id]）相同：contract.draft_send。別的組織的、不存在的、格式錯誤的 ID 回 contractNotFound()。
// 拒絕（409，合約不變）：
// - template_upgrade_unsupported：不是住宅租賃契約。
// - template_upgrade_not_draft：合約已送簽、已生效、已撤回或已拒簽。
// - template_already_latest：草稿綁的版本不比新草稿會綁的舊。
// - premises_source_unavailable：呼叫者讀不到物件的登記標示。
// - contract_sending：送簽處理中，由資料庫擋下（contract-sending.ts）。
// 回應：200 { data: { id, template_id, template_version, previous_template_version, removed_clauses: { id, title }[], pay_day_cleared } }。
// pay_day_cleared：這次有沒有清空每月繳款日，畫面用它說明要重選。
// previous_template_version 在早期沒綁範本的草稿是 null。

const refuse = (message: string, code: string) => jsonError(409, message, code);

export async function POST(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  return inOrgTxAs(async (tx) => {
    await authorizeIgnoringState(tx, 'contract.draft_send', { type: 'contract', id });
    // 鎖住這一列再讀：狀態檢查和寫入之間，送簽不能插進來
    const contract = await getContract(tx, id, 'update');
    if (!contract) return contractNotFound();
    if (contract.contract_type !== 'lease') return refuse('只有住宅租賃契約的草稿提供範本升版。這種合約要用新版範本時，請重新建立草稿', 'template_upgrade_unsupported');
    if (contract.status !== 'draft') return refuse('僅草稿可升版；已送簽的合約請先撤回', 'template_upgrade_not_draft');
    const template = unopenedTemplateFor('lease') ?? currentTemplate('lease');
    const from = contract.fields.templateVersion ?? null;
    if (!template || (from ?? 0) >= template.version) return refuse('這份草稿的範本已是最新版本', 'template_already_latest');

    const upgraded = upgradeDraftFields(contract.fields, { template });
    const property = contract.property_id ? await getProperty(tx, contract.property_id) : null;
    const loaded = property ? await withPremisesMark(tx, 'lease', property.rental_unit_id, upgraded) : null;
    if (!loaded) return refuse('讀不到物件的登記標示，不能升版', 'premises_source_unavailable');
    const fields = settlePremisesKey(loaded, contract.fields);

    const kept = selectedClauseIds(fields);
    // 標題取平台條款庫的，不取草稿快照的：存草稿不檢查快照的標題，裡面可能是使用者輸入的文字
    const removed = selectedClauseIds(contract.fields)
      .filter((clauseId) => !kept.includes(clauseId))
      .flatMap((clauseId) => findClause(clauseId) ?? [])
      .map(({ id: clauseId, title }) => ({ id: clauseId, title }));
    const payDayCleared = contract.fields.payDay !== null && fields.payDay === null;
    if (!(await saveDraft(tx, id, { fields, signature_fields: contract.signature_fields }))) return contractNotFound();
    // 操作紀錄刪不掉（ADR-0019 決議 5）：只放版本、條款代號與有沒有清空，不放任何使用者能改的文字
    const payload = { from, to: template.version, removedClauses: removed.map((clause) => clause.id), payDayCleared };
    await appendAudit(tx, { action: 'contract.template_upgrade', object: { type: 'contract', id }, payload });
    return jsonOk({ data: { id, template_id: template.id, template_version: template.version, previous_template_version: from, removed_clauses: removed, pay_day_cleared: payDayCleared } });
  });
}
