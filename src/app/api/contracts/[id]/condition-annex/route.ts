import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getContract } from '@/lib/contracts';
import { conditionAnnexViewOf } from '@/lib/contracts/condition-annex';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { jsonError, jsonOk } from '@/lib/http';
import { readInOrgTx } from '@/lib/org-route';

// 附件一「租賃標的現況確認書」給畫面的資料（#1318）：哪一份公告、12 項的定義、已填的內容與缺漏清單。唯讀。
// 包租契約書範本 v4 起、住宅轉租契約書範本 v4 起與住宅租賃契約書範本 v7 起（#1338）有附件一；其他合約回 404 no_condition_annex。
// 住宅租賃的第 12 項由設備表產生（items[11].readonly 是 true），第 3 項多一個「有無停車位」（items[2].gate）。
// 存草稿走 PUT /api/contracts/[id]（fields.conditionAnnex）。缺漏的文字和送簽前檢查（GET /api/contracts/[id]/send-check 的 fields_missing）是同一句。
//
// 回應：200 { data: { variant, version, title, signers, items: [{ no, content, remark, tokens, gate?, readonly }], annex, issues: [{ code, item, message }], editable } }。

export async function GET(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const read = await readInOrgTx(async (tx) => {
    await authorize(tx, 'contract.read', { type: 'contract', id });
    return getContract(tx, id);
  });
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  const view = conditionAnnexViewOf(read.value);
  if (!view) return jsonError(404, '這份合約沒有附件一', 'no_condition_annex');
  return jsonOk({ data: view });
}
