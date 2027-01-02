import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { isCancelledBeforeStart } from '@/lib/before-start-cancellation/interrupt';
import { addCaseMember, findActiveMemberId, findOrCreateParty, getCase, normalizePartyEmail } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTxAs, readJson } from '@/lib/org-route';
import { dispatchConsentMails } from '@/lib/sublease-consent-delivery/dispatch';
import { lockCase } from '@/lib/case-store/case-lock';

// 出租人加入共同承租人（MIL-115，ADR-0023 決議 5）。權限是 case_member.manage：主辦組織的 admin、staff。
// 本票只開放共同承租人。簽章人員與經紀業者的指派屬 MIL-116。
export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  const body = await readJson(request);
  const input = typeof body === 'object' && body !== null ? (body as { email?: unknown; name?: unknown }) : {};
  let orgId: string | null = null;
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'case_member.manage', { type: 'case', id });
    const record = await getCase(tx, id);
    if (!record || record.kind !== 'lease') return caseNotFound();

    const email = typeof input.email === 'string' ? normalizePartyEmail(input.email) : null;
    if (!email) return jsonError(400, '請填寫有效的 email');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) return jsonError(400, '請填寫共同承租人的姓名');

    // 寫入會交付附件二（#1053）：先鎖案件，再建當事人。同時加入的請求依序進行，不會各自先建了當事人才互等
    await lockCase(tx, id);
    // 等鎖期間承租人可能剛好全部同意起租前解除，案件已結案。拿到鎖才讀得到（#1561）
    if (await isCancelledBeforeStart(tx, id)) return jsonError(409, '這件案件已在起租前解除，不能再加入共同承租人', 'case_cancelled');
    // 姓名存在主辦組織自己的表，不寫進當事人，也不在成員列：各組織只看得到自己填的姓名（migration 0611）
    const partyId = await findOrCreateParty(tx, email);
    const added = await addCaseMember(tx, id, { partyId, relation: 'co_lessee', displayName: name }, { actor: { partyId: rc.partyId } });
    if (!added) return jsonError(409, '這位共同承租人已經在案件中');
    orgId = rc.orgId;
    // 回應只給這件案件裡的成員編號。當事人編號是跨組織共用的，給了就能看出這個 email 原本在不在平台
    return jsonOk({ data: { memberId: await findActiveMemberId(tx, id, partyId, 'co_lessee') } }, { status: 201 });
  });
  // 轉租：加入時排入的附件二交付信馬上派送（#1053）
  if (orgId !== null) await dispatchConsentMails(orgId, id);
  return response;
}
