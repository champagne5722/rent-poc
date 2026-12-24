import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getContract } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { tenantRepairAnnexViewOf } from '@/lib/contracts/tenant-repair-annex';
import { jsonError, jsonOk } from '@/lib/http';
import { readInOrgTx } from '@/lib/org-route';

// 住宅租賃契約書附件三「承租人負責修繕項目及範圍確認書」給畫面的資料（#1338）：定義、已填的內容、明細表的列與缺漏清單。唯讀。
// 住宅租賃契約書範本 v7 起才有附件三；其他合約回 404 no_tenant_repair_annex。
// 存草稿走 PUT /api/contracts/[id]（fields.tenantRepairAnnex）。缺漏的文字和送簽前檢查（GET /api/contracts/[id]/send-check 的 fields_missing）是同一句。
//
// 回應：200 { data: { version, title, scheduleTitle, explanation, clauseRef, basicDataClause, signers, columns, zones, contacts, annex, rows, issues, editable } }。

export async function GET(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const read = await readInOrgTx(async (tx) => {
    await authorize(tx, 'contract.read', { type: 'contract', id });
    return getContract(tx, id);
  });
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  const view = tenantRepairAnnexViewOf(read.value);
  if (!view) return jsonError(404, '這份合約沒有附件三', 'no_tenant_repair_annex');
  return jsonOk({ data: view });
}
