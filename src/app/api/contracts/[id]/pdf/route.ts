import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getContract } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { withPlatformParties } from '@/lib/contracts/platform-parties';
import { withPayeeAccount } from '@/lib/contracts/payee-account';
import { getFileStore } from '@/lib/file-store';
import { jsonError } from '@/lib/http';
import type { LayoutDiagramPrint } from '@/lib/lease-premises/layout-diagram-page';
import { layoutDiagramToPrint, loadLayoutDiagramPrint, LayoutDiagramUnreadableError } from '@/lib/lease-premises/layout-diagram';
import { readInOrgTx } from '@/lib/org-route';
import { renderContractPreviewPdf } from '@/lib/contracts/preview-pdf';
import { getPracticeRegistry } from '@/lib/practice-registry';
import { getMandateItems } from '@/lib/mandate-schedule/repository';
import { getAssignments } from '@/lib/practitioner-assignment/repository';
import { loadPrintedPractitioners } from '@/lib/practitioner-assignment/service';
import { loadContractRoutingFacts } from '@/lib/signature-routing/repository';
import type { LeaseContractFields } from '@/lib/types';

// 以目前欄位值即時產出合約 PDF（預覽與簽署區域編輯器共用）
export async function GET(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  // 產 PDF 是 CPU 密集的工作，放在交易外，不佔著連線
  const read = await readInOrgTx(async (tx) => {
    await authorize(tx, 'contract.read', { type: 'contract', id });
    const found = await getContract(tx, id);
    if (!found) return null;
    // 草稿的乙方在案件更正過 email 時，印更正後的（#1268）：業者照這份 PDF 交付，要和送簽的相同
    // 收款帳號（#1336）：讀得到完整帳號的身分印完整帳號，其他身分印遮罩
    const contract = await withPayeeAccount(tx, await withPlatformParties(tx, found));
    return {
      contract,
      // 位置格局示意圖（#1337）：出租一部分而且有圖時，列印的 PDF 最後一頁要印這張圖，所以交易內只查資料列，檔案在交易外讀
      diagram: contract.contract_type === 'lease' ? await layoutDiagramToPrint(tx, contract.fields as LeaseContractFields) : undefined,
      routing: await loadContractRoutingFacts(tx, id),
      assignments: await getAssignments(tx, id),
      mandateItems: await getMandateItems(tx, id),
    };
  });
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  const { contract, diagram, routing, assignments, mandateItems } = read.value;

  // 簽署欄印已指派的執業人員（姓名、法定稱謂、執業主體）。分流條件有問題或尚未指派時留底線
  const printed = routing.ok ? await loadPrintedPractitioners(routing.facts, assignments, getPracticeRegistry()) : {};
  // 產出的做法和存簽名框時算頁數的相同（#1521），放在 renderContractPreviewPdf。這種合約沒有預覽時回 null
  // 讀不到圖的檔案或內容不符時停止，不印出空白框（#1337）
  let layoutDiagram: LayoutDiagramPrint | undefined;
  try {
    layoutDiagram = await loadLayoutDiagramPrint(getFileStore('general'), diagram);
  } catch (error) {
    if (error instanceof LayoutDiagramUnreadableError) return jsonError(409, error.message, 'layout_diagram_unreadable');
    throw error;
  }
  const pdf = await renderContractPreviewPdf(contract, printed, mandateItems, layoutDiagram);
  if (!pdf) return jsonError(400, '這個合約類型尚未支援預覽');
  return new Response(Buffer.from(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="contract-${contract.id}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
