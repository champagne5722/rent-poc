import {
  abandonCase,
  attachContract,
  CaseCreationBlocked,
  contractTypeForNewCase,
  createCaseFromProperty,
  hostRoleOn,
  linkBrokeringCase,
  routingForNewCase,
} from '../../../case-store';
import { initialFieldsFor, withParty } from '../../../contract-types';
import { createContract } from '../../../contracts';
import { annexRowOf } from '../../../equipment';
import { inquiryForDraft, markInquiryDrafted } from '../../../inquiries';
import { annexMovables } from '../../../movables';
import { withRightsScope } from '../../../ownership/consent-facts';
import { withTx } from '../../../pg/database';
import { getProperty } from '../../../properties';
import type { LeaseContractFields } from '../../../types';
import type { CaseCode } from '../codes';
import type { LeaseCase } from '../cases';
import { blocked, orgOf, record, type SeedCtx } from './ctx';
import { unitHandle } from './properties';

// 屋主自管的租賃案件（build-order：cases_downstream 中不需要委託或包租的部分）：L-01 從詢問擬約，L-02 確認當事人，L-90 建立後放棄。
// 代管與居間的租賃案件、轉租案件要有生效的委託管理、委託租賃與包租案件，那些案件停在草稿，所以記為做不到。

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

const NEEDS_ACTIVE_UPSTREAM =
  '代管、居間與轉租的案件要建在「生效中」的委託管理、委託租賃或包租案件之下；那些案件的合約送簽與簽署流程在 route 內（/api/contracts/[id]/send），不能注入時間，案件停在草稿。';

async function createSelfLease(ctx: SeedCtx, rec: LeaseCase): Promise<string> {
  const org = orgOf(ctx, rec.host);
  const at = noon(rec.createdOn);
  const unit = unitHandle(ctx, rec.units[0]);
  const inquiryId = rec.fromInquiry ? ctx.inquiries.get(rec.fromInquiry) : undefined;
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => {
    const property = await getProperty(tx, unit.propertyId);
    if (!property) throw new Error(`${rec.code} 找不到物件`);
    const hostRole = await hostRoleOn(tx, property.rental_unit_id);
    const inquiry = inquiryId ? await inquiryForDraft(tx, inquiryId) : null;
    if (rec.fromInquiry && !inquiry) throw new Error(`${rec.code} 的詢問 ${rec.fromInquiry} 不能擬約`);
    const caseId = await createCaseFromProperty(
      tx,
      { orgId: org.orgId, hostRole, lessorPartyId: org.admin.partyId, property, caseKind: 'lease', sourceRequestId: null, sourceInquiryId: inquiryId ?? null },
      at,
    );
    const brokerMediated = await linkBrokeringCase(tx, caseId, at);
    const routing = routingForNewCase(hostRole, 'lease', brokerMediated);
    if (!routing) throw new Error(`${rec.code} 分流條件算不出來`);
    const type = contractTypeForNewCase('lease');
    const equipmentAnnex = (await annexMovables(tx, { rentalUnitId: property.rental_unit_id, contractType: type, caseId })).map(annexRowOf);
    let fields = await withRightsScope(tx, type, property.rental_unit_id, initialFieldsFor(type, { property, equipmentAnnex, routing }));
    if (inquiry) {
      fields = withParty({ contract_type: type, fields }, 'party_b', { name: inquiry.name, email: inquiry.email });
      const lease = fields as LeaseContractFields;
      fields = {
        ...lease,
        rent: inquiry.rent,
        deposit: inquiry.deposit,
        startDate: rec.termStart ?? inquiry.availableFrom ?? lease.startDate,
        ...(rec.termEnd ? { endDate: rec.termEnd } : {}),
        ...(inquiry.phone ? { partyB: { ...lease.partyB, phone: inquiry.phone } } : {}),
      } as LeaseContractFields;
    }
    const contractId = await createContract(tx, { property_id: property.id, fields, contract_type: type, case_id: caseId }, at);
    await attachContract(tx, caseId, contractId, { actor: { partyId: org.admin.partyId }, now: at });
    if (inquiryId) await markInquiryDrafted(tx, inquiryId, contractId);
    if (rec.state === 'aborted') {
      const result = await abandonCase(tx, caseId, { actorPartyId: org.admin.partyId, reason: '承租人改變主意' }, noon('2026-11-10'));
      if (!result.ok) throw new Error(`${rec.code} 放棄失敗：${result.reason}`);
    }
    return caseId;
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
      blocked(ctx, `案件：${rec.code}`, '進行中與退租中的案件要合約簽完；合約送簽與簽署流程在 route 內，不能注入時間。');
      continue;
    }
    if (rec.state !== 'draft' && rec.state !== 'aborted') {
      blocked(ctx, `案件：${rec.code}`, '進行中的案件要合約簽完；合約送簽與簽署流程在 route 內，不能注入時間。');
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
        if (error instanceof CaseCreationBlocked) {
          blocked(ctx, `案件：${rec.code}`, `建立被擋下：${error.reasons.map((r) => r.code).join('、')}。`);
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
