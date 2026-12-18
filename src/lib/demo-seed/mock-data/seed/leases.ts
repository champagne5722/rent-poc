import { abandonCase } from '../../../case-store';
import { createCaseDraftFromProperty } from '../../../contracts/create-draft';
import { assertClock } from '../../../pg/clock';
import { withTx } from '../../../pg/database';
import type { CaseCode } from '../codes';
import type { LeaseCase } from '../cases';
import { blocked, orgOf, record, type SeedCtx } from './ctx';
import { unitHandle } from './properties';

// 屋主自管的租賃案件（build-order：cases_downstream 中不需要委託或包租的部分）：L-01 從詢問擬約，L-02 確認當事人，L-90 建立後放棄。
// 代管與居間的租賃案件、轉租案件要有生效的委託管理、委託租賃與包租案件。那些上游案件還停在草稿（種子還沒有實作送簽與簽署的流程），所以記為做不到。

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

const NEEDS_ACTIVE_UPSTREAM =
  '代管、居間與轉租的案件要建在「生效中」的委託管理、委託租賃或包租案件之下；那些上游案件還停在草稿：送簽與簽署事件現在能帶入時間（簽署模組的 options.at），但種子還沒有實作送簽與簽署的流程。';

/** 建案核心拒絕（例如物件還沒核對）。迴圈記成「做不到」，不中斷整批。 */
class LeaseRefused extends Error {}

async function createSelfLease(ctx: SeedCtx, rec: LeaseCase): Promise<string> {
  const org = orgOf(ctx, rec.host);
  const at = noon(rec.createdOn);
  const unit = unitHandle(ctx, rec.units[0]);
  const inquiryId = rec.fromInquiry ? ctx.inquiries.get(rec.fromInquiry) : undefined;
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => {
    // 與 route 同一個核心（lib/contracts/create-draft.ts）：案件、居間連結、合約草稿與詢問擬約都在裡面，種子不複製建案邏輯。
    // 案件、案件歷程與案件連結的回溯時間因此有 demo_seed.write（ADR-0115）
    const result = await createCaseDraftFromProperty(
      tx,
      { orgId: org.orgId, partyId: org.admin.partyId, hasPracticeEntity: false },
      {
        propertyId: unit.propertyId,
        caseKind: 'lease',
        ...(rec.fromInquiry ? { inquiryId } : {}),
        ...(rec.termStart || rec.termEnd ? { leaseTerm: { ...(rec.termStart ? { start: rec.termStart } : {}), ...(rec.termEnd ? { end: rec.termEnd } : {}) } } : {}),
      },
      at,
    );
    if (result.kind === 'property_not_found') throw new Error(`${rec.code} 找不到物件`);
    if (result.kind === 'refused') {
      if (result.code === 'inquiry_invalid') throw new Error(`${rec.code} 的詢問 ${rec.fromInquiry} 不能擬約`);
      throw new LeaseRefused(result.code ?? result.message);
    }
    if (rec.state === 'aborted') {
      const abandonedAt = noon('2026-11-10');
      // 放棄案件直接寫案件歷程，沒有資料庫函式把關，所以進場先記稽核（ADR-0115）
      await assertClock(tx, 'case.abandon', abandonedAt);
      const aborted = await abandonCase(tx, result.caseId, { actorPartyId: org.admin.partyId, reason: '承租人改變主意' }, abandonedAt);
      if (!aborted.ok) throw new Error(`${rec.code} 放棄失敗：${aborted.reason}`);
    }
    return result.caseId;
  });
}

export async function seedLeaseCases(ctx: SeedCtx): Promise<void> {
  const leases = (ctx.data.cases as readonly LeaseCase[]).filter((c) => c.kind === 'lease').sort((a, b) => a.createdOn.localeCompare(b.createdOn) || a.code.localeCompare(b.code));
  for (const rec of leases) {
    const selfSide = rec.operatingMode === 'self_managed' && !('brokerage' in rec && rec.brokerage) && rec.links.length === 0;
    if (!selfSide) {
      blocked(ctx, `案件：${rec.code}`, NEEDS_ACTIVE_UPSTREAM);
      continue;
    }
    if (rec.code === 'L-06e') {
      blocked(ctx, `案件：${rec.code}`, '進行中與退租中的案件要合約簽完；種子還沒有實作送簽與簽署的流程（簽署事件本身已能帶入時間）。');
      continue;
    }
    if (rec.state !== 'draft' && rec.state !== 'aborted') {
      blocked(ctx, `案件：${rec.code}`, '進行中的案件要合約簽完；種子還沒有實作送簽與簽署的流程（簽署事件本身已能帶入時間）。');
      continue;
    }
    const org = orgOf(ctx, rec.host);
    const unit = unitHandle(ctx, rec.units[0]);
    // 同一組織在同一租賃單位的租賃案件，依建立日由舊到新，第 n 件對應第 n 筆
    const sameUnit = leases.filter((l) => l.host === rec.host && l.units[0] === rec.units[0] && (l.state === 'draft' || l.state === 'aborted'));
    const order = sameUnit.findIndex((l) => l.code === rec.code);
    const existing = await withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) =>
      (await tx.query<{ id: string }>(`SELECT id FROM org.cases WHERE case_kind = 'lease' AND rental_unit_id = $1 ORDER BY created_at, id`, [unit.unitId])).rows.map((r) => r.id),
    );
    let caseId = existing[order] ?? null;
    if (!caseId) {
      try {
        caseId = await createSelfLease(ctx, rec);
      } catch (error) {
        if (error instanceof LeaseRefused) {
          blocked(ctx, `案件：${rec.code}`, `建立被擋下：${error.message}。`);
          continue;
        }
        throw error;
      }
      record(ctx, `案件：${rec.code}`, true);
    } else {
      record(ctx, `案件：${rec.code}`, false);
    }
    ctx.cases.set(rec.code as CaseCode, caseId);
    if (rec.code === 'L-02') blocked(ctx, `案件同意：${rec.code}`, '共有人的電子簽署同意、紙本同意書與法定代理證明，要有法定代理關係的寫入函式（資料模型「第二步」尚未實作）。');
  }
}
