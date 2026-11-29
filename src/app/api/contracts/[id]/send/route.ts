import { NextRequest } from 'next/server';
import { authorizeIgnoringState } from '@/lib/authorize';
import { getContract, saveDraft } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { contractPdfRenderer } from '@/lib/contract-pdf';
import { contractTypeDefinition, missingFieldsForSendOf } from '@/lib/contract-types';
import { MANDATOR_CONTACT_LABELS, stampReviewProvided } from '@/lib/management-notice-fields';
import { refreshManagementPlatformFields } from '@/lib/management-platform';
import { getMandateItems } from '@/lib/mandate-schedule/repository';
import { readInOrgTx } from '@/lib/org-route';
import { getPracticeRegistry } from '@/lib/practice-registry';
import { loadSendInputs, prepareContractSend } from '@/lib/practitioner-assignment/send';
import { contractDocumentFileName } from '@/lib/signing';
import { contractSubject, signing, signingErrorResponse } from '@/lib/signing-module';
import { jsonOk, jsonError } from '@/lib/http';
import { statusAnnexOf } from '@/lib/status-annex';
import { statusAnnexPageMap } from '@/lib/status-annex/server';
import type { ManagementContract } from '@/lib/types';

// 送簽：驗證欄位 → 產出 PDF → 交給簽署模組（建立簽署任務，合約進入「待乙方簽」）
export async function POST(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  // 合約與分流條件在同一個交易讀。產 PDF 與呼叫簽署服務商都在交易外
  const read = await readInOrgTx(async (tx) => {
    await authorizeIgnoringState(tx, 'contract.draft_send', { type: 'contract', id });
    const found = await getContract(tx, id);
    return found ? { contract: found, inputs: await loadSendInputs(tx, id), mandateItems: found.contract_type === 'management' ? await getMandateItems(tx, id) : undefined } : null;
  });
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  let { contract } = read.value;
  const { inputs, mandateItems } = read.value;
  if (contract.status !== 'draft') {
    return jsonError(409, '僅草稿可送簽');
  }
  // 委託管理合約（MIL-212）：平台帶入的欄位（受託人、管理人員、每個單位的建號與權利範圍）送簽前重新帶入，
  // 草稿存檔之後所有權部或登錄有變時以最新的為準。使用者填的值不會被蓋掉
  if (contract.contract_type === 'management') {
    const refreshed = await readInOrgTx(async (tx): Promise<ManagementContract | null> => {
      const locked = await getContract(tx, id, 'update');
      if (!locked || locked.status !== 'draft' || locked.contract_type !== 'management') return null;
      const fields = await refreshManagementPlatformFields(tx, id, locked.fields, mandateItems);
      await saveDraft(tx, id, { fields, signature_fields: locked.signature_fields });
      return { ...locked, fields };
    });
    if (!refreshed.ok) return refreshed.response;
    if (!refreshed.value) return jsonError(409, '僅草稿可送簽');
    contract = refreshed.value;
  }

  // PDF 與必填欄位都依合約類型。委託管理合約有草稿與 PDF 預覽，送簽屬 MIL-77，在那之前不能送簽。
  const renderer = contractPdfRenderer(contract.contract_type);
  if (!renderer || !contractTypeDefinition(contract.contract_type).sendSupported) {
    return jsonError(400, '這個合約類型尚未支援送簽');
  }
  const missing = missingFieldsForSendOf(contract, mandateItems ? { mandateItems } : undefined);
  if (missing.length) {
    // 委託人的戶籍地址、通訊地址與聯絡電話只由委託人自己填，業者填不了。原因碼讓畫面提示「請委託人填寫」（MIL-212 資料段二）
    const needsMandator = contract.contract_type === 'management' && missing.some((label) => MANDATOR_CONTACT_LABELS.includes(label));
    return jsonError(400, `請先完成欄位：${missing.join('、')}`, needsMandator ? 'mandator_contact_required' : undefined);
  }
  // 簽署序列由簽章分流規則表產生（ADR-0018）
  // 送簽前檢查（ADR-0018 決議 10）：分流、執業人員指派與資格。不符時列出全部原因，簽署人與簽章紀錄資料通過才產生
  // 現況確認附件頁要有執業人員的簽署區域（MIL-71）：附件頁的頁碼由 PDF 版面算出，缺少時併入原因清單
  const pages = await statusAnnexPageMap(contract, mandateItems);
  const prepared = await prepareContractSend(contract, inputs, getPracticeRegistry(), new Date().toISOString(), { pages });
  if (!prepared.ok) {
    return jsonOk({ error: prepared.error, reasons: prepared.reasons }, { status: prepared.status });
  }

  // 契約全文提供給委託人的時間（公告應記載事項第一點）：全部檢查通過、要送出時才記錄，只記錄，不擋簽署（主控決定）
  if (contract.contract_type === 'management') {
    const stamped = await readInOrgTx(async (tx): Promise<ManagementContract | null> => {
      const locked = await getContract(tx, id, 'update');
      if (!locked || locked.status !== 'draft' || locked.contract_type !== 'management') return null;
      const fields = stampReviewProvided(locked.fields, new Date().toISOString());
      await saveDraft(tx, id, { fields, signature_fields: locked.signature_fields });
      return { ...locked, fields };
    });
    if (!stamped.ok) return stamped.response;
    if (!stamped.value) return jsonError(409, '僅草稿可送簽');
    contract = stamped.value;
  }
  const statusAnnex = statusAnnexOf(contract.status, contract.contract_type, contract.fields);
  const pdf = await renderer.render(contract.fields, prepared.printed, { statusAnnex, ...(mandateItems ? { mandateItems } : {}) });
  try {
    const task = await signing.send(
      contractSubject(contract.id),
      { fileName: contractDocumentFileName(contract), pdf, pageSize: renderer.pageSize },
      prepared.signers,
      // 簽章紀錄在送簽交易內寫入（MIL-70），送簽失敗時不留紀錄
      { context: prepared.sendContext }
    );
    // 簽署模組不對外提供服務商任務編號（ADR-0010），回應不帶 task_id
    return jsonOk({ data: { id: contract.id, mock: task.mode === 'mock', notices: prepared.notices } });
  } catch (e) {
    return signingErrorResponse(e, '送簽失敗');
  }
}
