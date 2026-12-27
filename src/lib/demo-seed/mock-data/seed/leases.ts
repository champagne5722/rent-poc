import { abandonCase } from '../../../case-store';
import { createCaseDraftFromProperty } from '../../../contracts/create-draft';
import { assertClock } from '../../../pg/clock';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { CaseCode } from '../codes';
import type { LeaseCase, SubleaseCase } from '../cases';
import { accountOf, blocked, orgOf, record, type SeedCtx } from './ctx';
import { unitHandle } from './properties';

// 租賃與轉租案件（build-order：cases_downstream、contracts_state）。
// 先建草稿（與 route 同一個核心），再把合約推到規格要的狀態：簽署中、生效、退租、結算、結案。
// 能重複執行：同一組織在同一租賃單位的案件，依建立日由舊到新，第 n 件對應第 n 筆。

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

type Downstream = LeaseCase | SubleaseCase;

/** 建案核心拒絕（例如物件還沒核對、前提案件還沒生效）。迴圈記成「做不到」，不中斷整批。 */
class LeaseRefused extends Error {}

async function createDownstream(ctx: SeedCtx, rec: Downstream): Promise<string> {
  const org = orgOf(ctx, rec.host);
  const actor = accountOf(ctx, rec.assignee);
  const at = noon(rec.createdOn);
  const unit = unitHandle(ctx, rec.units[0]);
  // 詢問屬於刊登者的組織：只有同一個組織自己擬約時才從詢問帶入，別的組織（屋主經由居間的經紀業者成交）的詢問不能帶
  const inquirySource = rec.kind === 'lease' && rec.fromInquiry ? ctx.data.inquiries.find((q) => q.code === rec.fromInquiry) : undefined;
  const inquiryLister = inquirySource ? ctx.data.listings.find((l) => l.code === inquirySource.listing)?.lister : undefined;
  const inquiryId = inquirySource && inquiryLister === rec.host ? ctx.inquiries.get(inquirySource.code) : undefined;
  const hasPracticeEntity = ctx.data.organizations.find((o) => o.code === rec.host)!.side === 'operator';
  return withTx({ kind: 'org', orgId: org.orgId, partyId: actor.partyId }, async (tx) => {
    // 讀取當下判定的規則（申請有效期、委託是否生效）用建立日的時間
    await setSeedClock(tx, at);
    // 與 route 同一個核心（lib/contracts/create-draft.ts）：案件、居間連結、合約草稿與詢問擬約都在裡面，種子不複製建案邏輯。
    // 案件、案件歷程與案件連結的回溯時間因此有 demo_seed.write（ADR-0115）
    let propertyId = unit.propertyId;
    if (hasPracticeEntity) {
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 AND archived_at IS NULL ORDER BY created_at LIMIT 1', [unit.unitId]);
      if (!rows[0]) throw new LeaseRefused(`${rec.code} 找不到業者持有的物件列`);
      propertyId = rows[0].id;
    }
    const result = await createCaseDraftFromProperty(
      tx,
      { orgId: org.orgId, partyId: actor.partyId, hasPracticeEntity },
      {
        propertyId,
        caseKind: rec.kind,
        ...(inquiryId ? { inquiryId } : {}),
        ...(rec.termStart || rec.termEnd ? { leaseTerm: { ...(rec.termStart ? { start: rec.termStart } : {}), ...(rec.termEnd ? { end: rec.termEnd } : {}) } } : {}),
      },
      at,
    );
    if (result.kind === 'property_not_found') throw new LeaseRefused(`${rec.code} 找不到物件`);
    if (result.kind === 'refused') throw new LeaseRefused(`${result.message}${result.code ? `（${result.code}）` : ''}`);
    if (rec.state === 'aborted') {
      const abandonedAt = noon('2026-11-10');
      // 放棄案件直接寫案件歷程，沒有資料庫函式把關，所以進場先記稽核（ADR-0115）
      await assertClock(tx, 'case.abandon', abandonedAt);
      const aborted = await abandonCase(tx, result.caseId, { actorPartyId: actor.partyId, reason: '承租人改變主意' }, abandonedAt);
      if (!aborted.ok) throw new Error(`${rec.code} 放棄失敗：${aborted.reason}`);
    }
    return result.caseId;
  });
}

export type { Downstream };

/** 租賃與轉租案件，依建立日由舊到新。 */
export function downstreamRecs(ctx: SeedCtx): Downstream[] {
  return (ctx.data.cases as readonly Downstream[]).filter((c) => c.kind === 'lease' || c.kind === 'sublease').sort((a, b) => a.createdOn.localeCompare(b.createdOn) || a.code.localeCompare(b.code));
}

/** 一件租賃或轉租案件的草稿（放棄的案件一併放棄）。已存在就沿用。 */
export async function seedDownstreamCase(ctx: SeedCtx, rec: Downstream): Promise<void> {
  const all = downstreamRecs(ctx);
  const org = orgOf(ctx, rec.host);
  const unit = unitHandle(ctx, rec.units[0]);
  // 屋主已經接手的案件（#1594）：業者讀不到，從屋主的組織找。接手之前的步驟都做過了，不再跑
  if (rec.kind === 'lease' && rec.handledBy) {
    const owner = orgOf(ctx, rec.handledBy);
    const { rows } = await withTx({ kind: 'org', orgId: owner.orgId, partyId: owner.admin.partyId }, (tx) =>
      tx.query<{ id: string }>(`SELECT id FROM org.cases WHERE org_id = $1 AND case_kind = 'lease' AND rental_unit_id = $2 ORDER BY created_at, id LIMIT 1`, [org.orgId, unit.unitId]),
    );
    if (rows[0]) {
      ctx.cases.set(rec.code as CaseCode, rows[0].id);
      ctx.handedOver.add(rec.code as CaseCode);
      record(ctx, `案件：${rec.code}`, false);
      return;
    }
  }
  // 同一組織在同一租賃單位的同種案件，依建立日由舊到新，第 n 件對應第 n 筆
  const sameUnit = all.filter((l) => l.host === rec.host && l.kind === rec.kind && l.units[0] === rec.units[0]);
  const order = sameUnit.findIndex((l) => l.code === rec.code);
  const existing = await withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) =>
    (await tx.query<{ id: string }>(`SELECT id FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = $1 AND rental_unit_id = $2 ORDER BY created_at, id`, [rec.kind, unit.unitId])).rows.map((r) => r.id),
  );
  let caseId = existing[order] ?? null;
  const created = caseId === null;
  if (!caseId) {
    try {
      caseId = await createDownstream(ctx, rec);
    } catch (error) {
      if (error instanceof LeaseRefused) {
        blocked(ctx, `案件：${rec.code}`, `建立被擋下：${error.message}。`);
        return;
      }
      throw error;
    }
  }
  ctx.cases.set(rec.code as CaseCode, caseId);
  record(ctx, `案件：${rec.code}`, created);
}
