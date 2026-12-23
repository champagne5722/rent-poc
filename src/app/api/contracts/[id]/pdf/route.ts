import { NextRequest } from 'next/server';
import { signingMethodOf } from '@/lib/contracts/signing-method';
import { authorize } from '@/lib/authorize';
import { getContract } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { withCorrectedTenantEmail } from '@/lib/contracts/tenant-email';
import { jsonError } from '@/lib/http';
import { readInOrgTx } from '@/lib/org-route';
import { contractPdfRenderer } from '@/lib/contract-pdf';
import { usesConditionAnnex } from '@/lib/master-lease-clauses';
import { appendPdf } from '@/lib/pdf-append';
import { isCalendarDate } from '@/lib/review-period';
import { subleaseConsentFromMasterLease } from '@/lib/sublease-consent';
import { generateSubleaseConsentPdf } from '@/lib/sublease-consent/pdf';
import { getPracticeRegistry } from '@/lib/practice-registry';
import { getMandateItems } from '@/lib/mandate-schedule/repository';
import { getAssignments } from '@/lib/practitioner-assignment/repository';
import { loadPrintedPractitioners } from '@/lib/practitioner-assignment/service';
import { loadContractRoutingFacts } from '@/lib/signature-routing/repository';
import { statusAnnexOf } from '@/lib/status-annex';

// 以目前欄位值即時產出合約 PDF（預覽與簽署區域編輯器共用）
export async function GET(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  // 產 PDF 是 CPU 密集的工作，放在交易外，不佔著連線
  const read = await readInOrgTx(async (tx) => {
    await authorize(tx, 'contract.read', { type: 'contract', id });
    const found = await getContract(tx, id);
    if (!found) return null;
    return {
      // 草稿的乙方在案件更正過 email 時，印更正後的（#1268）：業者照這份 PDF 交付，要和送簽的相同
      contract: await withCorrectedTenantEmail(tx, found),
      routing: await loadContractRoutingFacts(tx, id),
      assignments: await getAssignments(tx, id),
      mandateItems: await getMandateItems(tx, id),
    };
  });
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  const { contract, routing, assignments, mandateItems } = read.value;

  const renderer = contractPdfRenderer(contract.contract_type);
  if (!renderer) return jsonError(400, '這個合約類型尚未支援預覽');

  // 簽署欄印已指派的執業人員（姓名、法定稱謂、執業主體）。分流條件有問題或尚未指派時留底線
  const printed = routing.ok ? await loadPrintedPractitioners(routing.facts, assignments, getPracticeRegistry()) : {};
  // 現況確認附件：草稿依分流條件印，送簽後只印凍結的內容（舊的包租合約沒有內容就不印）
  const statusAnnex = statusAnnexOf(contract.status, contract.contract_type, contract.fields);
  // 還沒選簽署方式的草稿也能預覽，先用線上的版面（#1137）。只影響預覽，不寫回草稿；送簽前一定要先選
  const signingMethod = signingMethodOf(contract) ?? 'online';
  let pdf = await renderer.render(contract.fields, printed, { mandateItems, statusAnnex, reviewDeliveredOn: contract.review_delivered_on, signingMethod });
  // 紙本的包租契約書：附件二接在後面一起列印、一起簽（#855）。立約日還沒填時先不附
  if (signingMethod === 'paper' && contract.contract_type === 'master_lease' && usesConditionAnnex(contract.fields) && isCalendarDate(contract.fields.contractDate)) {
    const consent = subleaseConsentFromMasterLease(contract.fields, { masterLeaseContractDate: contract.fields.contractDate });
    pdf = await appendPdf(pdf, (await generateSubleaseConsentPdf(consent, 'paper')).pdf);
  }
  return new Response(Buffer.from(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="contract-${contract.id}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
