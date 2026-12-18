import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { cancelInquiryViewing, parseViewingInput, sendViewingMail, setInquiryViewing, type ViewingOutcome } from '@/lib/inquiries';
import { inOrgTxAs, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { dbNow } from '@/lib/pg/clock';

type Ctx = { params: Promise<{ id: string }> };

const inquiryNotFound = () => jsonError(404, '詢問不存在');

/** 寫入看屋時間，提交後寄信給承租人。格式錯誤、別的組織的、不存在的詢問，回應逐位元相同。 */
async function respond(id: string, write: (tx: OrgTx) => Promise<ViewingOutcome | Response>): Promise<Response> {
  if (!isUlid(id)) return inquiryNotFound();
  let done: { orgId: string; outcome: Extract<ViewingOutcome, { kind: 'ok' }> } | undefined;
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'property.manage', { type: 'org' });
    const outcome = await write(tx);
    if (outcome instanceof Response) return outcome;
    if (outcome.kind === 'not_found') return inquiryNotFound();
    if (outcome.kind === 'locked') return jsonError(409, '已擬約、已結束或聯絡資料已刪除的詢問，不能改看屋時間', 'viewing_locked');
    if (outcome.kind === 'passed') return jsonError(409, '看屋時間已過，不能取消', 'viewing_passed');
    done = { orgId: rc.orgId, outcome };
    return jsonOk(null);
  });
  if (!done) return response;
  return jsonOk({ data: { id, change: done.outcome.change, mail: await sendViewingMail(done.orgId, done.outcome) } });
}

// 記下或改期（#869）。
export async function PUT(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const body = await readJson(request);
  return respond(id, async (tx) => {
    const input = parseViewingInput(body, new Date());
    if (!input.ok) return jsonError(400, input.errors.viewing_at ?? input.errors.viewing_place ?? '看屋時間的格式不對');
    return setInquiryViewing(tx, id, input.value);
  });
}

// 取消看屋（#869）。
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return respond(id, async (tx) => cancelInquiryViewing(tx, id, await dbNow(tx)));
}
