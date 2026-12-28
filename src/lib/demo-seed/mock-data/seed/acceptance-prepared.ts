import { createAccount, type Account } from '../../../auth/account-service';
import { appendAudit } from '../../../audit';
import { setDraftSigningMethod, setReviewDelivery, getContract, saveDraft } from '../../../contracts';
import { createCaseDraftFromProperty } from '../../../contracts/create-draft';
import { createPracticeOrg } from '../../../orgs/onboarding';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import { taipeiDateOf } from '../../../review-period';
import type { CaseRec } from '../cases';
import type { OrgCode } from '../codes';
import { addDays, type SpecDate } from '../dates';
import { ensureOrg, ensureUnits, ensureVerifiedProperty, listUnits, type OwnerSpec } from './acceptance';
import { ensureAcceptedRequest, ensureManagerPractitioner } from './acceptance-mandate';
import { ensureLicenseVerified } from './accounts-orgs';
import { advanceContract } from './case-flow';
import { contractIdOfCase, fillAndDeliver } from './contract-flow';
import { record, type OrgHandle, type SeedCtx, type SeedStepResult } from './ctx';
import { seedSigningFor } from './signing';
import { createOrgFor } from './support';

// 部署後驗收「要先備好起點」的幾件事（#1774）：共有人同意書、租約到期房子沒還、房子換屋主、紙本簽署。
// 驗收的步驟在 scripts/ci/demo-acceptance-prepared.mjs，全部經畫面按；這裡只備起點。
// 做法同 #1059 的驗收組織：照正式介面註冊的一般組織與一般的名字，示範帳號因組織隔離看不到，畫面上沒有驗收或示範的標示。
// 簽完的租約用模擬服務商代簽（advanceContract，同續約的示範），不用點點簽沙盒的份數。
//
// 能重複執行、只補不刪：每一類數還能用的租賃單位，不到 PREPARED_COUNT 才新增單位與合約補到目標。用掉的不改、不刪。
// 驗收剩不到下限（scripts/ci/demo-acceptance-core.mjs 的 REFILL_FLOOR.prepared）時 CI 自動啟動補示範資料；用完時驗收判失敗。

/** 每一類「每次驗收用掉一件」的起點各備幾件。 */
export const PREPARED_COUNT = 10;

const PHONE = '0900000000';
const DAY = 86_400_000;
const taipeiDate = (at: Date) => taipeiDateOf(at) as SpecDate;
const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);
const orgCtxOf = (org: OrgHandle) => ({ kind: 'org' as const, orgId: org.orgId, partyId: org.admin.partyId });
/** 交付日記成 9 天前：審閱期已滿，紙本簽署日早於可簽日時也有日期可選。 */
const deliveredOnOf = (ctx: SeedCtx) => taipeiDate(new Date(ctx.now.getTime() - 9 * DAY));

const address = (line: string, buildingNo: string) => ({ city: '臺北市', district: '大安區', line: `和平東路三段 ${line}`, buildingNo });
const row = (seq: string, holder: string, num: number, den: number, applicant = false) => ({ registration_seq: seq, holder_masked: holder, share_num: num, share_den: den, is_applicant: applicant });

// ---- 共有人同意書（F01-C05） ----

export const CO_OWNER_EMAIL = 'hu@example.com';
export const CO_OWNER_ORG_NAME = '胡先生';
const CO_OWNER_BASE = { email: CO_OWNER_EMAIL, orgName: CO_OWNER_ORG_NAME, holder: '胡○文', ownerName: '胡志文' };

/** 四間共有的房子。申請人（屋主）是胡志文；other 是另外的共有人（畫面上勾選時的名字）。address 是畫面與驗收找物件用的名稱。 */
export const CO_OWNER_PROPERTIES = {
  half: { ...CO_OWNER_BASE, address: address('72 號', '98004'), roster: { ownership_type: 'common' as const, rows: [row('0001', '胡○文', 1, 2, true), row('0002', '高○華', 1, 2)] } },
  thirds: { ...CO_OWNER_BASE, address: address('74 號', '98005'), roster: { ownership_type: 'common' as const, rows: [row('0001', '胡○文', 1, 3, true), row('0002', '高○華', 1, 3), row('0003', '郭○強', 1, 3)] } },
  major: { ...CO_OWNER_BASE, address: address('76 號', '98006'), roster: { ownership_type: 'common' as const, rows: [row('0001', '胡○文', 3, 4, true), row('0002', '高○華', 1, 4)] } },
  joint: { ...CO_OWNER_BASE, address: address('78 號', '98007'), roster: { ownership_type: 'joint' as const, rows: [row('0001', '胡○文', 1, 3, true), row('0002', '高○華', 1, 3), row('0003', '郭○強', 1, 3)] } },
} satisfies Record<string, OwnerSpec>;

// ---- 到期沒點交（F06-C08）與紙本簽署（F05-C03） ----

export const HOLDOVER_EMAIL = 'kang@example.com';
export const HOLDOVER_ORG_NAME = '康先生';
const HOLDOVER_BASE = { email: HOLDOVER_EMAIL, orgName: HOLDOVER_ORG_NAME, holder: '康○明', ownerName: '康建明' };
export const HOLDOVER_PROPERTY: OwnerSpec = { ...HOLDOVER_BASE, address: address('80 號', '98008') };
/** 包租那一條固定一件、不會被用掉：驗收只看送簽被擋，不送出。 */
export const MASTER_HOLDOVER_PROPERTY: OwnerSpec = { ...HOLDOVER_BASE, address: address('82 號', '98009') };
export const PAPER_PROPERTY: OwnerSpec = { ...HOLDOVER_BASE, address: address('84 號', '98010') };

export const OPERATOR_HOST_EMAIL = 'fang@example.com';
export const OPERATOR_HOST_ORG_NAME = '穩居包租股份有限公司';
const OPERATOR_TAX_ID = '00000031';

// ---- 換屋主（F01-C07）：只備兩位屋主的組織，房子由驗收每次從畫面登錄一間新的 ----

export const SELLER_EMAIL = 'shih@example.com';
export const SELLER_ORG_NAME = '石先生';
export const BUYER_EMAIL = 'yao@example.com';
export const BUYER_ORG_NAME = '姚先生';

// ---- 共用 ----

/** 一份填好、記了交付日的租賃草稿。回傳合約編號。 */
async function draftOn(ctx: SeedCtx, org: OrgHandle, spec: OwnerSpec, propertyId: string, caseKind: 'lease', tenant: { name: string; email: string }, method: 'online' | 'paper'): Promise<string> {
  const orgCtx = orgCtxOf(org);
  const caseId = await withTx(orgCtx, async (tx) => {
    const result = await createCaseDraftFromProperty(tx, { orgId: org.orgId, partyId: org.admin.partyId, hasPracticeEntity: false }, { propertyId, caseKind });
    if (result.kind !== 'created') throw new Error(`驗收起點建案件失敗：${JSON.stringify(result)}`);
    return result.caseId;
  });
  const s = seedSigningFor(ctx, org);
  const contractId = await contractIdOfCase(s, caseId);
  const start = addDays(taipeiDate(ctx.now), 30) as SpecDate;
  s.useRegistry();
  try {
    await fillAndDeliver(
      s,
      contractId,
      { tenantName: tenant.name, tenantEmail: tenant.email, partyB: { phone: PHONE }, landlordName: spec.ownerName, landlordEmail: spec.email, rent: 15000, deposit: 30000, startDate: start, endDate: addDays(start, 364) },
      { sentAt: ctx.now, signedAt: [] },
      ctx.now,
    );
  } finally {
    s.releaseRegistry();
  }
  await s.inOrg(async (tx) => {
    // 改簽署方式會清掉交付日的規則和改欄位一樣，所以交付日排在最後
    if (method === 'paper') await setDraftSigningMethod(tx, contractId, 'paper', ctx.now);
    const deliveredOn = deliveredOnOf(ctx);
    if (!(await setReviewDelivery(tx, contractId, deliveredOn))) throw new Error('驗收起點的合約記不了交付日');
    await appendAudit(tx, { action: 'contract.review_delivery', object: { type: 'contract', id: contractId }, payload: { deliveredOn } });
  });
  return contractId;
}

/** 這個租賃單位的案件，建立時間由舊到新，帶最新合約的狀態與有沒有同意書紀錄。只讀。 */
async function casesOfUnit(org: OrgHandle, unitId: string): Promise<{ id: string; state: string; contractStatus: string | null; consented: boolean }[]> {
  return withTx(orgCtxOf(org), async (tx) => {
    const { rows } = await tx.query<{ id: string; state: string; contractStatus: string | null; consented: boolean }>(
      `SELECT k.id, k.state, c.status AS "contractStatus",
              EXISTS (SELECT 1 FROM org.co_owner_consents o WHERE o.org_id = k.org_id AND o.contract_id = c.id) AS consented
         FROM org.cases k
         LEFT JOIN LATERAL (SELECT id, status FROM org.contracts x WHERE x.case_id = k.id ORDER BY x.created_at DESC, x.id DESC LIMIT 1) c ON true
        WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'lease' AND k.rental_unit_id = $1
        ORDER BY k.created_at, k.id`,
      [unitId],
    );
    return rows;
  });
}

type Unit = { unitId: string; propertyId: string };

/**
 * 把一間房子底下「還能用」的租賃單位補到 target 個。usable 判定一個單位還能不能用（沒有案件的單位算能用，prepare 會備好）。
 * 回傳這次有沒有新增。
 */
async function replenish(ctx: SeedCtx, org: OrgHandle, propertyId: string, target: number, usable: (cases: Awaited<ReturnType<typeof casesOfUnit>>) => boolean, prepare: (unit: Unit, cases: Awaited<ReturnType<typeof casesOfUnit>>, index: number) => Promise<boolean>): Promise<boolean> {
  const existing = await listUnits(org, propertyId);
  let open = 0;
  for (const unit of existing) if (usable(await casesOfUnit(org, unit.unitId))) open += 1;
  const units = await ensureUnits(ctx, org, propertyId, existing.length + Math.max(0, target - open));
  let made = false;
  for (let i = 0; i < units.length; i += 1) {
    const cases = await casesOfUnit(org, units[i].unitId);
    if (!usable(cases)) continue;
    made = (await prepare(units[i], cases, i)) || made;
  }
  return made;
}

async function seedCoOwners(ctx: SeedCtx): Promise<void> {
  for (const [key, spec] of Object.entries(CO_OWNER_PROPERTIES)) {
    const org = await ensureOrg(ctx, spec);
    const propertyId = await ensureVerifiedProperty(ctx, org, spec);
    // 一人持四分之三那一間只讀不寫：一件就夠
    const target = key === 'major' ? 1 : PREPARED_COUNT;
    const made = await replenish(
      ctx,
      org,
      propertyId,
      target,
      (cases) => cases.length === 0 || (cases[0].contractStatus === 'draft' && !cases[0].consented),
      async (unit, cases, i) => {
        if (cases.length > 0) return false;
        await draftOn(ctx, org, spec, unit.propertyId, 'lease', { name: '廖家銘', email: `co-${key}${String(i + 1).padStart(2, '0')}@example.com` }, 'online');
        return true;
      },
    );
    record(ctx, `驗收起點：共有的房子（${key}）`, made);
  }
}

/** 種子計畫用的案件紀錄：只有建立日與主辦，送簽與簽署的時間由 planOf 從建立日推算（同 renewal-demo.ts）。 */
function planRec(createdOn: SpecDate): CaseRec {
  return { code: '驗收起點的到期租約', kind: 'lease', host: 'PRP' as OrgCode, state: 'active', step: 5, assignee: HOLDOVER_EMAIL, createdOn, units: [], links: [], operatingMode: 'self_managed', note: '', summary: '' } as unknown as CaseRec;
}

/** 昨天到期、沒有退租點交的租賃自管案件：合約簽完、案件生效中。 */
async function ensureExpiredLease(ctx: SeedCtx, org: OrgHandle, spec: OwnerSpec, unit: Unit, existing: { id: string; state: string } | undefined, index: number): Promise<boolean> {
  if (existing && existing.state !== 'draft' && existing.state !== 'signing') return false;
  const orgCtx = orgCtxOf(org);
  const today = taipeiDate(ctx.now);
  const createdOn = addDays(today, -20) as SpecDate;
  let caseId = existing?.id;
  if (!caseId) {
    const at = noon(createdOn);
    caseId = await withTx(orgCtx, async (tx) => {
      await setSeedClock(tx, at);
      const result = await createCaseDraftFromProperty(tx, { orgId: org.orgId, partyId: org.admin.partyId, hasPracticeEntity: false }, { propertyId: unit.propertyId, caseKind: 'lease' }, at);
      if (result.kind !== 'created') throw new Error(`驗收起點的到期租約建立失敗：${JSON.stringify(result)}`);
      return result.caseId;
    });
  }
  const n = String(index + 1).padStart(2, '0');
  await advanceContract(
    seedSigningFor(ctx, org),
    {
      ctx,
      rec: planRec(createdOn),
      caseId,
      target: 'completed',
      patch: () => ({ tenantName: '邱怡君', tenantEmail: `old-tenant${n}-${spec.address.buildingNo}@example.com`, partyB: { phone: PHONE }, rent: 15000, deposit: 30000, payDay: 5, startDate: addDays(today, -366), endDate: addDays(today, -1) }),
    },
    ctx.now,
  );
  return true;
}

async function seedHoldover(ctx: SeedCtx): Promise<void> {
  const org = await ensureOrg(ctx, HOLDOVER_PROPERTY);
  const propertyId = await ensureVerifiedProperty(ctx, org, HOLDOVER_PROPERTY);
  const made = await replenish(
    ctx,
    org,
    propertyId,
    PREPARED_COUNT,
    // 能用：舊租約還在生效中（沒發起退租），下一位的草稿還沒送出
    (cases) => cases.length === 0 || (['draft', 'signing', 'active'].includes(cases[0].state) && (cases.length === 1 || cases[1].contractStatus === 'draft')),
    async (unit, cases, i) => {
      let changed = await ensureExpiredLease(ctx, org, HOLDOVER_PROPERTY, unit, cases[0], i);
      if (cases.length < 2) {
        await draftOn(ctx, org, HOLDOVER_PROPERTY, unit.propertyId, 'lease', { name: '賴思妤', email: `next-tenant${String(i + 1).padStart(2, '0')}@example.com` }, 'paper');
        changed = true;
      }
      return changed;
    },
  );
  record(ctx, '驗收起點：到期沒點交的租約與下一份草稿', made);
}

async function seedPaper(ctx: SeedCtx): Promise<void> {
  const org = await ensureOrg(ctx, PAPER_PROPERTY);
  const propertyId = await ensureVerifiedProperty(ctx, org, PAPER_PROPERTY);
  const made = await replenish(
    ctx,
    org,
    propertyId,
    PREPARED_COUNT,
    (cases) => cases.length === 0 || cases[0].contractStatus === 'draft',
    async (unit, cases, i) => {
      if (cases.length > 0) return false;
      await draftOn(ctx, org, PAPER_PROPERTY, unit.propertyId, 'lease', { name: '徐嘉豪', email: `paper-tenant${String(i + 1).padStart(2, '0')}@example.com` }, 'paper');
      return true;
    },
  );
  record(ctx, '驗收起點：紙本簽署的草稿', made);
}

const orgIdByName = (name: string) => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [name])).rows[0]?.id ?? null);

async function ensureOperatorOrg(ctx: SeedCtx): Promise<OrgHandle> {
  const admin: Account = await withTx({ kind: 'control' }, async (tx) => (await createAccount(tx, { email: OPERATOR_HOST_EMAIL, now: ctx.now })).account);
  let orgId = await orgIdByName(OPERATOR_HOST_ORG_NAME);
  const existed = orgId !== null;
  if (!orgId) {
    await createOrgFor(admin, ctx.now, (token) => createPracticeOrg(token, { name: OPERATOR_HOST_ORG_NAME, taxId: OPERATOR_TAX_ID, entityType: 'company', kinds: ['master_lease'] }, { now: ctx.now }));
    orgId = await orgIdByName(OPERATOR_HOST_ORG_NAME);
    if (!orgId) throw new Error('建不出驗收專用的包租業者組織');
  }
  const handle: OrgHandle = { orgId, admin };
  const licensed = await ensureLicenseVerified(ctx, { code: 'PRP' as OrgCode, taxId: OPERATOR_TAX_ID }, 'master_lease', handle);
  const practitioner = await ensureManagerPractitioner(ctx, handle, '999902');
  record(ctx, '組織：（包租業者）', !existed || licensed || practitioner);
  return handle;
}

/**
 * 包租那一條（F06-C08 的 E03）：屋主一件昨天到期沒點交的租約，包租業者已接受屋主的申請、建好包租草稿並填了起訖日。
 * 送簽被擋、不會送出，所以這一件不會被用掉。
 */
async function seedMasterLeaseHoldover(ctx: SeedCtx): Promise<void> {
  const owner = await ensureOrg(ctx, MASTER_HOLDOVER_PROPERTY);
  const propertyId = await ensureVerifiedProperty(ctx, owner, MASTER_HOLDOVER_PROPERTY);
  const [unit] = await ensureUnits(ctx, owner, propertyId, 1);
  const cases = await casesOfUnit(owner, unit.unitId);
  let made = await ensureExpiredLease(ctx, owner, MASTER_HOLDOVER_PROPERTY, unit, cases[0], 0);
  const host = await ensureOperatorOrg(ctx);
  const hostCtx = orgCtxOf(host);
  const existing = await withTx(hostCtx, async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'master_lease' ORDER BY created_at LIMIT 1`)).rows[0]?.id ?? null);
  if (!existing) {
    const requestId = await ensureAcceptedRequest(ctx, host, owner, unit, taipeiDate(ctx.now), 'master_lease');
    const caseId = await withTx(hostCtx, async (tx) => {
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 AND archived_at IS NULL ORDER BY created_at LIMIT 1', [unit.unitId]);
      if (!rows[0]) throw new Error('包租業者找不到驗收起點的物件');
      const result = await createCaseDraftFromProperty(tx, { orgId: host.orgId, partyId: host.admin.partyId, hasPracticeEntity: true }, { propertyId: rows[0].id, caseKind: 'master_lease', requestId });
      if (result.kind !== 'created') throw new Error(`驗收起點的包租案件建立失敗：${JSON.stringify(result)}`);
      return result.caseId;
    });
    const s = seedSigningFor(ctx, host);
    const contractId = await contractIdOfCase(s, caseId);
    const start = addDays(taipeiDate(ctx.now), 30) as SpecDate;
    await s.inOrg(async (tx) => {
      const draft = (await getContract(tx, contractId, 'update'))!;
      await saveDraft(tx, contractId, { fields: { ...draft.fields, startDate: start, endDate: addDays(start, 364) }, signature_fields: draft.signature_fields }, ctx.now);
    });
    made = true;
  }
  record(ctx, '驗收起點：到期沒點交時的包租草稿', made);
}

async function seedSaleOwners(ctx: SeedCtx): Promise<void> {
  // 房子由驗收從畫面登錄，種子只建兩位屋主的組織
  await ensureOrg(ctx, { email: SELLER_EMAIL, orgName: SELLER_ORG_NAME, holder: '石○明', ownerName: '石大明', address: address('86 號', '98011') });
  await ensureOrg(ctx, { email: BUYER_EMAIL, orgName: BUYER_ORG_NAME, holder: '姚○生', ownerName: '姚大生', address: address('86 號', '98011') });
}

/** 驗收起點的種子。回傳自己的步驟，連跑兩次第二次全是已存在。 */
export async function seedAcceptancePrepared(ctx: SeedCtx): Promise<SeedStepResult[]> {
  const from = ctx.steps.length;
  await seedSaleOwners(ctx);
  await seedCoOwners(ctx);
  await seedHoldover(ctx);
  await seedPaper(ctx);
  await seedMasterLeaseHoldover(ctx);
  return ctx.steps.slice(from);
}
