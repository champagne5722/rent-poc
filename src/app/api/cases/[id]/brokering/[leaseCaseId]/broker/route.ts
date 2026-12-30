import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { assignBroker, listBrokeringTasks, SEAT_ENTITY_NOT_OWN } from '@/lib/brokering';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTxAs, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { dbNow } from '@/lib/pg/clock';

/** 經紀業者指派自家的經紀人（ADR-0106 決議 8）。`{ employment_id }`。租約送簽之後不能改派。不動產說明書送簽處理中，或等到寫入時已在簽署中，回 409 `disclosure_sending`（#1654）。 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string; leaseCaseId: string }> }) {
  const { id, leaseCaseId } = await params;
  const body = ((await readJson(request)) ?? {}) as { employment_id?: unknown };
  if (!isUlid(id) || !isUlid(leaseCaseId)) return caseNotFound();
  const employmentId = body.employment_id;
  if (!isUlid(employmentId)) return jsonError(400, '請選經紀人');
  const notSignable = () => jsonError(409, '所選的人目前不能以經紀人的身分簽章', 'broker_not_signable');
  // 讀過候選人之後執業主體被改判給別的組織：資料庫在寫席位之前鎖住並核對，對不上就整個交易回滾，原本的席位不動（議題 #1789）
  const entityNotOwn = (error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === SEAT_ENTITY_NOT_OWN) return notSignable();
    throw error;
  };
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'mandate.broker_lease', { type: 'case', id });
    const task = (await listBrokeringTasks(tx, id)).find((t) => t.leaseCaseId === leaseCaseId);
    if (!task) return caseNotFound();
    if (task.state !== 'draft') return jsonError(409, '租約已送簽，不能改派經紀人', 'wrong_state');
    const assigned = await assignBroker(tx, { leaseCaseId, mandateCaseId: id, employmentId, actorPartyId: rc.partyId, now: await dbNow(tx) });
    return assigned ? jsonOk({ data: { ok: true } }) : notSignable();
  }).catch(entityNotOwn);
}
