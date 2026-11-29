import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { addInternalNote, parseNoteBody } from '@/lib/repairs';
import { idsOf, inHostOrgTx, repairNotFound, type RepairRouteCtx } from '@/lib/repairs/route-support';

// 新增內部備註（MIL-133 決定 13）。權限是 repair.manage，只有主辦組織的成員。
// 內部備註只給出租方看：承租人與共同承租人讀不到（資料庫的政策只開 lessor）。只增不改，完成之後仍能新增。
// body：{ body: string }（1000 字以內）。回應：201 { data: RepairInternalNote }。

export async function POST(request: NextRequest, { params }: RepairRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();
  const parsed = parseNoteBody(await readJson(request));
  if (!parsed.ok) return jsonError(400, parsed.error);

  return inHostOrgTx('repair.manage', ids.caseId, async (tx, rc, grant) => {
    const result = await addInternalNote(tx, { caseId: ids.caseId, repairId: ids.repairId, actorPartyId: rc.partyId, body: parsed.value, onBehalf: grant.onBehalf });
    return result.ok ? jsonOk({ data: result.note }, { status: 201 }) : repairNotFound();
  });
}
