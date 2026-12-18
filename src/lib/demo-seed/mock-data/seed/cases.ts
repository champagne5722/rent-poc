import {
  attachContract,
  CaseCreationBlocked,
  contractTypeForNewCase,
  createCaseFromProperty,
  createEntrustmentCase,
  findActiveMemberIdentity,
  hostRoleOn,
  loadPracticeEligibility,
  notifyMandatorToFillContact,
  routingForNewCase,
} from '../../../case-store';
import { practiceFactsFor } from '../../../cases';
import { initialFieldsFor, withParty } from '../../../contract-types';
import { createContract } from '../../../contracts';
import { applyPlatformManagementData } from '../../../management-notice-fields';
import { loadManagementPlatformData } from '../../../management-platform';
import { mandateItemFromProperty } from '../../../mandate-schedule';
import { replaceMandateItems } from '../../../mandate-schedule/repository';
import { applyLettingPlatformData, loadLettingPlatformData } from '../../../letting-mandate/platform';
import { annexRowOf } from '../../../equipment';
import { annexMovables } from '../../../movables';
import { withRightsScope } from '../../../ownership/consent-facts';
import { withTx } from '../../../pg/database';
import type { OrgTx } from '../../../pg/with-tx';
import { getProperty } from '../../../properties';
import type { LettingMandateContractFields, ManagementContractFields } from '../../../types';
import type { AccountEmail, CaseCode } from '../codes';
import type { CaseRec, LettingMandateCase, ManagementCase, MasterLeaseCase } from '../cases';
import { daysBetween, type SpecDate } from '../dates';
import { accountOf, blocked, orgOf, record, type SeedCtx } from './ctx';
import { unitHandle } from './properties';

// 案件（build-order：cases_upstream）。照合約 route 的做法建立案件與合約草稿：委託管理、委託租賃、包租案件都從已接受的申請開始。
// 這一層只到草稿：合約送簽與簽署事件的流程在 route 內，用的是 new Date()，示範資料不能注入時間，所以案件停在草稿。
// 能重複執行：案件由來源申請對應（一份申請最多一件案件，委託租賃與包租依租賃單位區分）。

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

async function inOrgAs<T>(ctx: SeedCtx, hostOrg: CaseRec['host'], assignee: AccountEmail, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  const org = orgOf(ctx, hostOrg);
  return withTx({ kind: 'org', orgId: org.orgId, partyId: accountOf(ctx, assignee).partyId }, fn);
}

async function existingCase(ctx: SeedCtx, rec: CaseRec, requestId: string | null, unitId: string | null): Promise<string | null> {
  const org = orgOf(ctx, rec.host);
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => {
    if (requestId) {
      const { rows } = await tx.query<{ id: string }>(
        `SELECT id FROM org.cases WHERE source_request_id = $1 AND case_kind = $2 AND ($3::text IS NULL OR rental_unit_id = $3) ORDER BY created_at LIMIT 1`,
        [requestId, rec.kind, unitId],
      );
      return rows[0]?.id ?? null;
    }
    return null;
  });
}

async function createManagement(ctx: SeedCtx, rec: ManagementCase): Promise<string> {
  const requestId = ctx.requests.get(rec.fromRequest!)!;
  const actor = accountOf(ctx, rec.assignee);
  const at = noon(rec.createdOn);
  return inOrgAs(ctx, rec.host, rec.assignee, async (tx) => {
    const practice = practiceFactsFor('management', await loadPracticeEligibility(tx, at));
    const created = await createEntrustmentCase(tx, { orgId: orgOf(ctx, rec.host).orgId, hostRole: 'practice', caseKind: 'management', requestId, mandataryPartyId: actor.partyId, practice }, at);
    const { rows } = await tx.query<{ display_name: string; email: string }>('SELECT display_name, email FROM control.parties WHERE id = $1', [actor.partyId]);
    const items = created.units.map((unit) => mandateItemFromProperty({ id: unit.propertyId, name: unit.name, address: unit.address, rentalUnitId: unit.rentalUnitId }));
    const fields = applyPlatformManagementData(
      {
        ...(initialFieldsFor('management', {}) as ManagementContractFields),
        mandatorName: created.principal.displayName,
        mandatorEmail: created.principal.email,
        mandataryName: rows[0]?.display_name ?? '',
        mandataryEmail: rows[0]?.email ?? '',
      },
      await loadManagementPlatformData(tx, requestId, items),
    );
    const contractId = await createContract(tx, { property_id: null, fields, contract_type: 'management', case_id: created.caseId }, at);
    await attachContract(tx, created.caseId, contractId, { actor: { partyId: actor.partyId }, now: at });
    await replaceMandateItems(tx, contractId, items);
    await notifyMandatorToFillContact(tx, created.caseId);
    return created.caseId;
  });
}

async function createLetting(ctx: SeedCtx, rec: LettingMandateCase): Promise<string> {
  const requestId = ctx.requests.get(rec.fromRequest!)!;
  const actor = accountOf(ctx, rec.assignee);
  const at = noon(rec.createdOn);
  const unitId = unitHandle(ctx, rec.units[0]).unitId;
  return inOrgAs(ctx, rec.host, rec.assignee, async (tx) => {
    const practice = practiceFactsFor('letting_mandate', await loadPracticeEligibility(tx, at));
    const created = await createEntrustmentCase(tx, { orgId: orgOf(ctx, rec.host).orgId, hostRole: 'practice', caseKind: 'letting_mandate', requestId, rentalUnitId: unitId, mandataryPartyId: actor.partyId, practice }, at);
    const unit = created.units[0];
    const { rows } = await tx.query<{ email: string }>('SELECT email FROM control.parties WHERE id = $1', [actor.partyId]);
    const initial = initialFieldsFor('letting_mandate', {}) as LettingMandateContractFields;
    const fields = applyLettingPlatformData(
      {
        ...initial,
        mandatorName: created.principal.displayName,
        mandatorEmail: created.principal.email,
        mandataryEmail: rows[0]?.email ?? '',
        property: { ...initial.property, owners: created.principal.displayName, address: unit.address },
      },
      await loadLettingPlatformData(tx, requestId, unit.rentalUnitId, null),
    );
    const contractId = await createContract(tx, { property_id: unit.propertyId, fields, contract_type: 'letting_mandate', case_id: created.caseId }, at);
    await attachContract(tx, created.caseId, contractId, { actor: { partyId: actor.partyId }, now: at });
    return created.caseId;
  });
}

async function createMasterLease(ctx: SeedCtx, rec: MasterLeaseCase): Promise<string> {
  const requestId = ctx.requests.get(rec.fromRequest!)!;
  const actor = accountOf(ctx, rec.assignee);
  const at = noon(rec.createdOn);
  const unit = unitHandle(ctx, rec.units[0]);
  return inOrgAs(ctx, rec.host, rec.assignee, async (tx) => {
    const { rows: found } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 AND archived_at IS NULL ORDER BY created_at LIMIT 1', [unit.unitId]);
    const property = found[0] ? await getProperty(tx, found[0].id) : null;
    if (!property) throw new Error(`${rec.code} 找不到業者持有的物件列`);
    const hostRole = await hostRoleOn(tx, property.rental_unit_id);
    const caseId = await createCaseFromProperty(tx, { orgId: orgOf(ctx, rec.host).orgId, hostRole, lessorPartyId: actor.partyId, property, caseKind: 'master_lease', sourceRequestId: requestId }, at);
    const type = contractTypeForNewCase('master_lease');
    const routing = routingForNewCase(hostRole, 'master_lease', false);
    if (!routing) throw new Error(`${rec.code} 分流條件算不出來`);
    const equipmentAnnex = (await annexMovables(tx, { rentalUnitId: property.rental_unit_id, contractType: type, caseId })).map(annexRowOf);
    let fields = await withRightsScope(tx, type, property.rental_unit_id, initialFieldsFor(type, { property, equipmentAnnex, routing }));
    const lessor = await findActiveMemberIdentity(tx, caseId, 'lessor');
    if (!lessor) throw new Error(`${rec.code} 找不到出租人成員`);
    fields = withParty({ contract_type: type, fields }, 'party_a', { name: lessor.displayName, email: lessor.email });
    const contractId = await createContract(tx, { property_id: property.id, fields, contract_type: type, case_id: caseId }, at);
    await attachContract(tx, caseId, contractId, { actor: { partyId: actor.partyId }, now: at });
    return caseId;
  });
}

const EXPIRED_REQUEST =
  '來源申請接受超過 30 天，資料庫用 now() 判定申請失效（registry.request_valid_for_unit），業者讀不到物件列，案件建不出來。歷史案件需要能注入「現在」的寫入路徑。';

const UPSTREAM_KINDS = new Set(['management', 'letting_mandate', 'master_lease']);

/** 草稿以外的狀態：合約要送簽、簽署，做不到的原因寫成一句話。 */
const SIGNING_BLOCKED = '合約送簽與簽署事件的流程在 route（/api/contracts/[id]/send）內，送簽時間用 new Date()，示範資料不能注入過去的時間，也沒有可由種子呼叫的函式；案件停在草稿。';

export async function seedUpstreamCases(ctx: SeedCtx): Promise<void> {
  // 依建立日由舊到新建立：前提案件先於後面的案件
  const upstream = (ctx.data.cases as readonly CaseRec[]).filter((c) => UPSTREAM_KINDS.has(c.kind) && c.fromRequest).sort((a, b) => a.createdOn.localeCompare(b.createdOn) || a.code.localeCompare(b.code));
  for (const rec of upstream) {
    const requestId = ctx.requests.get(rec.fromRequest!);
    if (!requestId) {
      blocked(ctx, `案件：${rec.code}`, `來源申請 ${rec.fromRequest} 沒有建立。`);
      continue;
    }
    // 申請接受超過 30 天又沒有送簽的合約，資料庫用 now() 判定申請失效（registry.request_valid_for_unit），案件建不出來
    const request = ctx.data.requests.find((r) => r.code === rec.fromRequest);
    const acceptedOn = request && 'decidedOn' in request ? request.decidedOn : undefined;
    const today = ctx.now.toISOString().slice(0, 10) as SpecDate;
    const unitId0 = rec.kind === 'management' ? null : unitHandle(ctx, rec.units[0]).unitId;
    const existing = await existingCase(ctx, rec, requestId, unitId0);
    if (!existing && acceptedOn && daysBetween(acceptedOn, today) > 29) {
      blocked(ctx, `案件：${rec.code}`, EXPIRED_REQUEST);
      continue;
    }
    const unitId = rec.kind === 'management' ? null : unitHandle(ctx, rec.units[0]).unitId;
    let caseId = await existingCase(ctx, rec, requestId, unitId);
    const created = caseId === null;
    if (!caseId) {
      try {
        caseId = rec.kind === 'management' ? await createManagement(ctx, rec) : rec.kind === 'letting_mandate' ? await createLetting(ctx, rec) : await createMasterLease(ctx, rec as MasterLeaseCase);
      } catch (error) {
        if (error instanceof CaseCreationBlocked) {
          blocked(ctx, `案件：${rec.code}`, `建立被擋下：${error.reasons.map((r) => r.code).join('、')}。`);
          continue;
        }
        throw error;
      }
    }
    ctx.cases.set(rec.code as CaseCode, caseId);
    record(ctx, `案件：${rec.code}`, created);
    if (rec.state !== 'draft') blocked(ctx, `案件狀態：${rec.code} 應為 ${rec.state}`, SIGNING_BLOCKED);
  }
}
