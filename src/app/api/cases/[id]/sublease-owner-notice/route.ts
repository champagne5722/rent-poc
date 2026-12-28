import { NextRequest } from 'next/server';
import { authorize, dataOrgId } from '@/lib/authorize';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { dispatchNotificationEmail } from '@/lib/notifications';
import { inOrgTxAs } from '@/lib/org-route';
import { countRecentResends, getSubleaseOwnerNoticeStatus, OWNER_NOTICE_RESEND_LIMIT } from '@/lib/sublease-owner-notice/reads';
import { notifyHostOfOwnerNotice, queueSubleaseOwnerNotice } from '@/lib/sublease-owner-notice/queue';
import { dbNow } from '@/lib/pg/clock';

// 轉租簽約後通知屋主（MIL-211 資料段二甲，條例第 29 條第 3 項）。只有轉租案件的主辦組織（包租業者）讀得到、補寄得到。
// 屋主、承租人與其他案件成員拿到的回應與「案件不存在」逐位元相同：通知內文含次承租人的姓名與通訊地址。
//
// GET：通知狀態。簽完日、通知期限的最後一天（簽完日加 30 日）、每一次通知的排入時間、寄出時間、收件地址與內文。
//      收件地址與內文是留存的原文，不是重新組出來的（電子通知算書面的條件是留存並取得出來，調研第 5 題）。
// POST：補寄。沒有請求本文：收件人由伺服器端取案件的屋主，呼叫端不能指定，也不能改內文。
//      用在自動排入的信寄送失敗，或 20 日與 30 日的提醒之後。每一次補寄都留一列，只增不改。同一個案件 24 小時內最多補寄 3 次（429）。
//      email 在交易提交後才派送（ADR-0020 決議 5），派送失敗的列留在 outbox，由排程重試。
export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'sublease_owner_notice.read', { type: 'case', id });
    return jsonOk({ data: await getSubleaseOwnerNoticeStatus(tx, id) });
  });
}

export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  const queued: { outboxId: string | null; orgId: string } = { outboxId: null, orgId: '' };
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'sublease_owner_notice.send', { type: 'case', id });
    // 同一個案件 24 小時內補寄有上限，防止人員反覆寄信給屋主
    if ((await countRecentResends(tx, id)) >= OWNER_NOTICE_RESEND_LIMIT) {
      return jsonError(429, `24 小時內最多補寄 ${OWNER_NOTICE_RESEND_LIMIT} 次，請稍後再試`, 'sublease_owner_notice_rate_limited');
    }
    const result = await queueSubleaseOwnerNotice(tx, id, { origin: 'resend', requestedByPartyId: rc.partyId });
    if (result.kind === 'not_applicable') {
      return jsonError(409, '轉租合約還沒有簽完，沒有需要通知屋主的事項', 'sublease_owner_notice_not_applicable');
    }
    if (result.kind === 'no_recipient') {
      return jsonError(409, '這個案件沒有能收到通知的屋主，請另以書面通知屋主', 'sublease_owner_notice_no_recipient');
    }
    await notifyHostOfOwnerNotice(tx, id, result, await dbNow(tx));
    queued.outboxId = result.outboxId;
    queued.orgId = dataOrgId(tx);
    return jsonOk({ data: { id: result.noticeId } }, { status: 201 });
  });
  if (queued.outboxId !== null) {
    try {
      await dispatchNotificationEmail(queued.orgId, queued.outboxId);
    } catch (error) {
      // 已排入。派送失敗的列留在 outbox，由排程重試
      console.error('[sublease-owner-notice] 通知屋主的 email 派送失敗', error);
    }
  }
  return response;
}
