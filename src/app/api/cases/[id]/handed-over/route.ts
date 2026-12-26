import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getHandedOverCase } from '@/lib/case-custody-record';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { inOrgTx } from '@/lib/org-route';

// 前一手讀一件案件在迄日那一刻的紀錄（#1593，ADR-0122 決議 4）。組織的任何角色都能讀。
// 今天還在經手、從來沒有經手、案件不存在、編號格式不對：逐位元相同的 404。
// 沒有 Email、電話與流水號，也不寫「之後還有資料」。
// 回應：200 { data: HandedOverCase }。
export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  return inOrgTx(async (tx) => {
    await authorize(tx, 'case.read_handed_over', { type: 'org' });
    const record = await getHandedOverCase(tx, id);
    return record ? jsonOk({ data: record }) : caseNotFound();
  });
}
