import { claimedNameOf } from '../parties';
import { blankLettingMandate } from '../../../letting-mandate';
import { LETTING } from '../../../letting-mandate/fixtures';
import { FILLED_MASTER_ANNEXES } from '../../../master-lease-annex/filled.fixture';
import { FILLED_LEASE_NOTICE_TERMS } from '../../../lease-notice/fixtures';
import { mandateScopesForItems } from '../../../management-notice';
import { NOTICE_FIELDS, filledManagementAnnexWithContent } from '../../../management-notice-fixtures';
import { getMandateItems, replaceMandateItems } from '../../../mandate-schedule/repository';
import { getContract } from '../../../contracts';
import { withTx } from '../../../pg/database';
import { defaultStatusAnnex } from '../../../status-annex';
import type { CaseRec, LeaseCase, LettingMandateCase, ManagementCase, MasterLeaseCase, SubleaseCase } from '../cases';
import { orgOf, type SeedCtx } from './ctx';
import { planOf } from './case-flow';
import type { SeedSigning } from './signing';

// 各案件種類的合約欄位。當事人、租金與租期用規格的值；平台帶入的欄位（出租人、受託人、執業人員、建號與權利範圍）不在這裡填，
// 送簽前由平台重新帶入（refreshPracticeFields）。示範資料的聯絡方式一律是示範值，不含真實個資。

export const DEMO_PHONE = '0900000000';
export const DEMO_ADDRESS = '臺北市（示範）中正區測試路 1 號';

/** 自管租賃與包租的出租人：屋主組織的管理員。 */
async function ownerIdentity(ctx: SeedCtx, hostOrOwner: CaseRec['host']): Promise<{ name: string; email: string }> {
  const org = orgOf(ctx, hostOrOwner);
  const party = ctx.data.organizations.find((o) => o.code === hostOrOwner)?.ownerParties[0];
  // 送件時主張的完整假姓名（#1286）。存檔與送簽前仍由平台重新帶入核對過的姓名
  const name = party ? claimedNameOf(ctx.data.parties.find((p) => p.code === party)!) : '示範屋主';
  return withTx({ kind: 'control' }, async (tx) => {
    const { rows } = await tx.query<{ email: string }>('SELECT email FROM control.parties WHERE id = $1', [org.admin.partyId]);
    return { name, email: rows[0].email };
  });
}

const filledStatusAnnex = () => {
  const annex = defaultStatusAnnex();
  return { ...annex, rows: annex.rows.map((row) => ({ ...row, status: 'normal' as const, note: '' })) };
};

export async function leasePatch(ctx: SeedCtx, rec: LeaseCase | SubleaseCase, s?: SeedSigning, contractId?: string): Promise<Record<string, unknown>> {
  const tenantCode = rec.kind === 'lease' ? rec.lessee : rec.sublessee;
  const tenant = tenantCode ? ctx.data.tenants.find((t) => t.code === tenantCode) : undefined;
  const patch: Record<string, unknown> = {
    ...(tenant ? { tenantName: tenant.name, tenantEmail: tenant.email, partyB: { phone: tenant.phone.replace(/-/g, '') } } : {}),
    ...(rec.rent !== null ? { rent: rec.rent } : {}),
    ...(rec.deposit !== null ? { deposit: rec.deposit } : {}),
    ...(rec.termStart ? { startDate: rec.termStart } : {}),
    ...(rec.termEnd ? { endDate: rec.termEnd } : {}),
    // 住宅租賃契約 v7 的雙方約定事項（#1335）：示範資料選好每一項
    ...(rec.kind === 'lease' ? { leaseTerms: FILLED_LEASE_NOTICE_TERMS } : {}),
  };
  if (rec.kind === 'lease' && rec.operatingMode === 'self_managed' && !rec.links.some((l) => l.kind === 'managed_under')) {
    const owner = await ownerIdentity(ctx, rec.host);
    patch.landlordName = owner.name;
    patch.landlordEmail = owner.email;
  }
  // 轉租合約必附現況確認附件（ADR-0030 決議 6）：示範資料每項填「正常」
  if (rec.kind === 'sublease') patch.statusAnnex = filledStatusAnnex();
  // 轉租合約必填次承租人通訊地址：示範值。條款的其他內容照草稿保留
  if (rec.kind === 'sublease' && s && contractId) {
    const current = await s.inOrg((tx) => getContract(tx, contractId));
    const terms = ((current?.fields as { terms?: { partyB?: Record<string, unknown> } & Record<string, unknown> } | undefined)?.terms ?? {}) as { partyB?: Record<string, unknown> } & Record<string, unknown>;
    patch.terms = { ...terms, partyB: { ...(terms.partyB ?? {}), mailingAddress: DEMO_ADDRESS } };
  }
  return patch;
}

export function managementPatch(rec: Pick<ManagementCase, 'scope' | 'termStart' | 'termEnd' | 'originalTermEnd' | 'feePercent'>): Record<string, unknown> {
  const optionalItems = [
    ...(rec.scope.includes('rent_collection') ? (['rent_collection', 'deposit_collection'] as const) : []),
    ...(rec.scope.includes('deposit_management') ? (['deposit_management'] as const) : []),
  ];
  return {
    termStart: rec.termStart,
    // 提前終止的案件：合約寫的是原訂的結束日，終止那天由案件的轉移改
    termEnd: rec.originalTermEnd ?? rec.termEnd,
    feeMode: 'rent_percentage',
    feeValue: rec.feePercent,
    mandatorContact: { registeredAddress: DEMO_ADDRESS, mailingAddress: DEMO_ADDRESS, phone: DEMO_PHONE },
    mandatary: { registeredAddress: DEMO_ADDRESS, phone: DEMO_PHONE, representative: '示範負責人' },
    manager: { mailingAddress: DEMO_ADDRESS, phone: DEMO_PHONE },
    // 委託人的電子通知同意由委託人本人選（#1321，contract-flow 的 mandatorChoosesNotice），業者的補丁只帶受託人的部分
    managementTerms: { ...NOTICE_FIELDS.managementTerms, electronicNotice: { mandatary: NOTICE_FIELDS.managementTerms?.electronicNotice?.mandatary }, optionalItems, feeOtherNote: undefined },
    statusAnnex: filledManagementAnnexWithContent(),
  };
}

/** 委託管理合約的委託標的清單與每個單位的標示：標示的建號與權利範圍由平台帶入，其餘是委託人擬約時填的。 */
export async function writeManagementUnits(s: SeedSigning, contractId: string, patch: Record<string, unknown>): Promise<void> {
  const scopes = mandateScopesForItems({ managementTerms: patch.managementTerms as never });
  const items = await s.inOrg((tx) => getMandateItems(tx, contractId));
  await s.inOrg((tx) => replaceMandateItems(tx, contractId, items.map((item) => ({ ...item, scopes }))));
  patch.units = Object.fromEntries(
    items.map((item) => [item.propertyId, { lotNo: '示範段 1 地號', totalArea: 45.5, mainBuilding: '五層 45.5 平方公尺，用途住家', hasParking: false, hasEncumbrance: false, hasSeizure: false, range: 'whole' as const, platformVerified: true }]),
  );
}

function lettingPatch(rec: LettingMandateCase): Record<string, unknown> {
  const { mandatorName, mandatorEmail, mandataryName, mandataryEmail, ...rest } = LETTING;
  void mandatorName;
  void mandatorEmail;
  void mandataryName;
  void mandataryEmail;
  const blank = blankLettingMandate();
  return {
    ...rest,
    templateId: blank.templateId,
    templateVersion: blank.templateVersion,
    clauses: blank.clauses,
    termStart: rec.termStart,
    termEnd: rec.termEnd,
    rent: rec.rent,
    deposit: rec.rent * 2,
    feeMonths: Math.round((rec.serviceFee / rec.rent) * 100) / 100,
    mandatorContact: { phone: DEMO_PHONE, mailingAddress: DEMO_ADDRESS, registeredAddress: DEMO_ADDRESS },
    mandatary: { phone: DEMO_PHONE, mailingAddress: DEMO_ADDRESS, registeredAddress: DEMO_ADDRESS, representative: '示範負責人', taxId: '00000003' },
    condition: { kind: 'vacant', tenantName: '', tenancyEnd: '', note: '' },
  };
}

async function masterLeasePatch(ctx: SeedCtx, rec: MasterLeaseCase): Promise<Record<string, unknown>> {
  const plan = planOf(ctx, rec);
  return {
    rent: rec.masterRent,
    deposit: rec.agreedDeposit ?? rec.masterRent * 2,
    startDate: rec.termStart,
    endDate: rec.termEnd,
    ...FILLED_MASTER_ANNEXES,
    contractDate: plan.sentAt.toISOString().slice(0, 10),
    conditionAnnex: { ...FILLED_MASTER_ANNEXES.conditionAnnex!, filledOn: plan.deliveredOn },
  };
}

/** 上游案件（委託管理、委託租賃、包租）的欄位補值。需要合約編號的（委託標的清單）在這裡一併寫入。 */
export async function upstreamPatch(ctx: SeedCtx, rec: CaseRec, s: SeedSigning, contractId: string): Promise<Record<string, unknown>> {
  switch (rec.kind) {
    case 'management': {
      const patch = managementPatch(rec);
      await writeManagementUnits(s, contractId, patch);
      return patch;
    }
    case 'letting_mandate':
      return lettingPatch(rec);
    case 'master_lease':
      return masterLeasePatch(ctx, rec);
    default:
      return {};
  }
}
