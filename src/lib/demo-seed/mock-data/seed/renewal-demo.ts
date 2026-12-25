import { createCaseDraftFromProperty, createRenewalCaseDraft } from '../../../contracts/create-draft';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import { taipeiDateOf } from '../../../review-period';
import type { CaseRec } from '../cases';
import type { OrgCode } from '../codes';
import { addDays, type SpecDate } from '../dates';
import { ensureOrg, ensureVerifiedProperty, type OwnerSpec } from './acceptance';
import { advanceContract } from './case-flow';
import { record, type OrgHandle, type SeedCtx, type SeedStepResult } from './ctx';
import { seedSigningFor } from './signing';

// 示範資料的續約（#1475）：一件快到期的租賃自管案件，與它的續約草稿。屋主照正式介面註冊（同部署後驗收的組織，acceptance.ts），
// 不在規格的組織代碼表內，示範帳號因組織隔離看不到它；登入比照示範帳號，email 驗證碼從 /demo/otp 取。
// 已簽完的契約照既有種子的做法（advanceContract，模擬服務商代簽），不送點點簽沙盒，不用沙盒的份數（#1445、#1448）。
// 日期以執行當天算：租期迄日是 45 天後（快到期是 60 日內），所以示範站重建後一樣是快到期。能重複執行：已建的不改、不新增。

export const RENEWAL_DEMO_ORG_NAME = '何先生';
export const RENEWAL_DEMO_EMAIL = 'ho@example.com';
const OWNER: OwnerSpec = {
  email: RENEWAL_DEMO_EMAIL,
  orgName: RENEWAL_DEMO_ORG_NAME,
  holder: '何○德',
  ownerName: '何建德',
  address: { city: '臺北市', district: '大安區', line: '和平東路三段 70 號', buildingNo: '98003' },
};
export const RENEWAL_DEMO_TENANT_EMAIL = 'chiang.tenant@example.com';
const TENANT = { tenantName: '江雅琪', tenantEmail: RENEWAL_DEMO_TENANT_EMAIL, partyB: { phone: '0900000000' } };
/** 規格組織代碼表以外的代碼：只給種子的計畫用，不進 ctx.orgs。 */
const HOST_CODE = 'RNW' as OrgCode;

const taipeiDate = (at: Date) => taipeiDateOf(at) as SpecDate;
const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);
const orgCtxOf = (org: OrgHandle) => ({ kind: 'org' as const, orgId: org.orgId, partyId: org.admin.partyId });

/** 種子計畫用的案件紀錄：只有建立日與主辦，送簽與簽署的時間由 planOf 從建立日推算。 */
function planRec(createdOn: SpecDate): CaseRec {
  return { code: '續約示範的來源案件', kind: 'lease', host: HOST_CODE, state: 'active', step: 5, assignee: RENEWAL_DEMO_EMAIL, createdOn, units: [], links: [], operatingMode: 'self_managed', note: '', summary: '' } as unknown as CaseRec;
}

/** 快到期的租賃自管案件：合約簽完、案件生效中。回傳案件編號。 */
async function ensureSourceCase(ctx: SeedCtx, org: OrgHandle, propertyId: string): Promise<{ caseId: string; created: boolean }> {
  const orgCtx = orgCtxOf(org);
  const today = taipeiDate(ctx.now);
  const createdOn = addDays(today, -20) as SpecDate;
  // 物件上最早的租賃案件就是來源案件；續約案件建在它之後
  let existing = await withTx(orgCtx, async (tx) => (await tx.query<{ id: string; state: string }>(`SELECT id, state FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'lease' AND property_id = $1 ORDER BY created_at LIMIT 1`, [propertyId])).rows[0] ?? null);
  const created = existing === null;
  if (!existing) {
    const at = noon(createdOn);
    const caseId = await withTx(orgCtx, async (tx) => {
      await setSeedClock(tx, at);
      const result = await createCaseDraftFromProperty(tx, { orgId: org.orgId, partyId: org.admin.partyId, hasPracticeEntity: false }, { propertyId, caseKind: 'lease' }, at);
      if (result.kind !== 'created') throw new Error(`續約示範的來源案件建立失敗：${JSON.stringify(result)}`);
      return result.caseId;
    });
    existing = { id: caseId, state: 'draft' };
  }
  if (existing.state === 'draft' || existing.state === 'signing') {
    const s = seedSigningFor(ctx, org);
    await advanceContract(
      s,
      {
        ctx,
        rec: planRec(createdOn),
        caseId: existing.id,
        target: 'completed',
        patch: () => ({ ...TENANT, rent: 18000, deposit: 36000, payDay: 5, startDate: addDays(today, -319), endDate: addDays(today, 45) }),
      },
      ctx.now,
    );
  }
  return { caseId: existing.id, created };
}

/** 續約草稿：走正式的建立續約（createRenewalCaseDraft）。已有續約案件（不論狀態）時不再建。 */
async function ensureRenewalDraft(ctx: SeedCtx, org: OrgHandle, sourceCaseId: string): Promise<boolean> {
  const orgCtx = orgCtxOf(org);
  const exists = await withTx(orgCtx, async (tx) => (await tx.query('SELECT 1 FROM org.case_renewals WHERE source_case_id = $1', [sourceCaseId])).rows.length > 0);
  if (exists) return false;
  await withTx(orgCtx, async (tx) => {
    await setSeedClock(tx, ctx.now);
    const result = await createRenewalCaseDraft(tx, { orgId: org.orgId, partyId: org.admin.partyId, hasPracticeEntity: false }, { sourceCaseId }, ctx.now);
    if (result.kind !== 'created') throw new Error(`續約示範的續約草稿建立失敗：${JSON.stringify(result)}`);
  });
  return true;
}

/** 示範資料的續約。回傳這一段自己的步驟，連跑兩次第二次全是已存在。 */
export async function seedRenewalDemo(ctx: SeedCtx): Promise<SeedStepResult[]> {
  const from = ctx.steps.length;
  const org = await ensureOrg(ctx, OWNER);
  const propertyId = await ensureVerifiedProperty(ctx, org, OWNER);
  const source = await ensureSourceCase(ctx, org, propertyId);
  record(ctx, '續約示範：快到期的租賃自管案件', source.created);
  record(ctx, '續約示範：續約草稿', await ensureRenewalDraft(ctx, org, source.caseId));
  return ctx.steps.slice(from);
}
