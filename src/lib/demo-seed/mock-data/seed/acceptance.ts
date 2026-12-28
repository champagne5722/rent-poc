import { createAccount, type Account } from '../../../auth/account-service';
import { currentNotice, NOTICE_CATALOG } from '../../../consent';
import { appendAudit } from '../../../audit';
import { setReviewDelivery } from '../../../contracts';
import { createCaseDraftFromProperty } from '../../../contracts/create-draft';
import { getFileStore } from '../../../file-store';
import { createOwnerOrg } from '../../../orgs/onboarding';
import { decideOwnershipFlow } from '../../../ownership/desk';
import { submitTranscriptFlow } from '../../../ownership/flows';
import type { RosterInput } from '../../../ownership/roster';
import { getOwnershipGate, recordTranscriptConsent } from '../../../ownership/repository';
import { withTx } from '../../../pg/database';
import { listQueue } from '../../../practice-entities/desk';
import { deskTicket } from '../../../practice-entities/ticket';
import { createSubletUnit, parsePropertyCreateInput, registerProperty } from '../../../properties';
import { addDays, type SpecDate } from '../dates';
import { contractIdOfCase, fillAndDeliver } from './contract-flow';
import { record, type OrgHandle, type SeedCtx, type SeedStepResult } from './ctx';
import { anchorKeyFor, DEMO_TRANSCRIPT_BYTES } from './properties';
import { seedSigningFor } from './signing';
import { createOrgFor } from './support';

// 部署後驗收專用的組織（#1059）。驗收要在點點簽沙盒真的簽完一份合約，而線上送簽要等審閱期滿三日，
// 所以驗收無法在同一次執行內新建合約再簽完。這個組織在清空重建時先備好一批「審閱期已滿、待送簽」的租賃合約，
// 每次部署後驗收取一份：送簽、簽完、等網站收到完成通知。
//
// 它是照正式介面註冊的一般屋主組織（建帳號、建組織、登錄物件、送謄本、營運者核對、建案件、擬約），
// 和示範組織用同一組函式，只是不在規格的組織代碼表內：示範帳號因組織隔離看不到它，
// 畫面上沒有任何示範或驗收專用的標示（名稱、物件、承租人都是一般的名字）。
// 登入比照示範帳號：email 驗證碼，從 /demo/otp 取。

export const ACCEPTANCE_ORG_NAME = '周先生';
export const ACCEPTANCE_EMAIL = 'chou@example.com';
/**
 * 待送簽（可送簽）的合約目標數。每次部署後驗收用掉一份。補示範資料與清空重建都補到「可送簽的有這麼多份」為止，
 * 不看租賃單位的總數（#1340）。部署後驗收剩下不到下限（scripts/ci/demo-acceptance-core.mjs 的 REFILL_FLOOR，10 份）時會自動啟動補資料。
 */
export const ACCEPTANCE_CONTRACT_COUNT = 20;

/** 一位屋主組織的種子規格：登入 email、組織名稱、所有權人姓名（遮罩）與物件地址。部署後驗收有兩位：簽約的周先生（#1059），以及委託案件的屋主（#1188）。 */
export interface OwnerSpec {
  email: string;
  orgName: string;
  /** 謄本所有權部的遮罩姓名（營運者比對用）。 */
  holder: string;
  /** 送件時主張的完整假姓名，契約上印這個（#1286）。 */
  ownerName: string;
  address: { city: string; district: string; line: string; buildingNo: string };
  /** 謄本所有權部。不給時是單獨所有；共有的房子（驗收的共有人同意，#1774）在這裡給每一列的持分，申請人那一列的遮罩姓名要是 holder。 */
  roster?: Pick<RosterInput, 'ownership_type' | 'rows'>;
}

const CHOU: OwnerSpec = { email: ACCEPTANCE_EMAIL, orgName: ACCEPTANCE_ORG_NAME, holder: '周○生', ownerName: '周文生', address: { city: '臺北市', district: '大安區', line: '和平東路三段 66 號', buildingNo: '98001' } };
const HOLDER = CHOU.ownerName;
const PHONE = '0900000000';
const TENANTS = ['陳雅婷', '林志豪', '黃淑芬', '張家豪', '李欣怡', '王建宏', '吳佩珊', '劉冠宇', '蔡宜君', '楊承翰', '許雅雯', '鄭宇軒', '謝佳穎', '郭俊傑', '洪詩涵', '曾柏諺', '邱怡君', '廖家銘', '賴思妤', '徐嘉豪'] as const;
const DAY = 86_400_000;

const taipeiDate = (at: Date) => new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10) as SpecDate;
const TRANSCRIPT = { fileName: '謄本.pdf', contentType: 'application/pdf', bytes: DEMO_TRANSCRIPT_BYTES } as const;

async function orgIdByName(name: string): Promise<string | null> {
  return withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [name])).rows[0]?.id ?? null);
}

export async function ensureOrg(ctx: SeedCtx, spec: OwnerSpec = CHOU): Promise<OrgHandle> {
  const admin: Account = await withTx({ kind: 'control' }, async (tx) => (await createAccount(tx, { email: spec.email, now: ctx.now })).account);
  let orgId = await orgIdByName(spec.orgName);
  const orgExisted = orgId !== null;
  if (!orgId) {
    await createOrgFor(admin, ctx.now, (token) => createOwnerOrg(token, { name: spec.orgName }, { now: ctx.now }));
    orgId = await orgIdByName(spec.orgName);
    if (!orgId) throw new Error('建不出驗收組織');
    const { assignOrgForm } = await import('../../../org-form/test-kit');
    await withTx({ kind: 'org', orgId, partyId: admin.partyId }, (tx) => assignOrgForm(tx, 'individual'));
  }
  record(ctx, '組織：（一般屋主）', !orgExisted);
  return { orgId, admin };
}

/** 物件登錄、謄本與營運者核對，通過後物件成立。回傳物件編號。 */
export async function ensureVerifiedProperty(ctx: SeedCtx, org: OrgHandle, spec: OwnerSpec = CHOU): Promise<string> {
  const orgCtx = { kind: 'org' as const, orgId: org.orgId, partyId: org.admin.partyId };
  const address = spec.address;
  const name = `${address.city}${address.district}${address.line}`;
  const find = () => withTx(orgCtx, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE name = $1 ORDER BY created_at LIMIT 1', [name])).rows[0]?.id ?? null);
  let propertyId = await find();
  const existed = propertyId !== null;
  if (!propertyId) {
    const parsed = parsePropertyCreateInput({ name, address: name, type: '整層住家', size: 32, default_rent: null, note: '', anchor: { key: anchorKeyFor('驗收組織的物件', address.city, address.district, address.buildingNo) } });
    if (!parsed.ok) throw new Error(`物件內容不合格：${parsed.error}`);
    await withTx(orgCtx, async (tx) => {
      const result = await registerProperty(tx, parsed.value);
      if (result.kind !== 'created') throw new Error(`物件登錄失敗：${JSON.stringify(result)}`);
    });
    propertyId = await find();
  }
  if (!propertyId) throw new Error('找不到驗收組織的物件');
  const gateOf = () => withTx(orgCtx, async (tx) => {
    const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId]);
    return getOwnershipGate(tx, rows[0].rental_unit_id);
  });
  let gate = await gateOf();
  if (gate.nodeStatus !== 'verified') {
    if (gate.nodeStatus !== 'pending_verification') {
      const notice = currentNotice(NOTICE_CATALOG, 'transcript_id_pii').version;
      await withTx(orgCtx, (tx) => recordTranscriptConsent(tx, propertyId!, org.admin.partyId, 'agree', 'in_app', notice));
      const submitted = await submitTranscriptFlow(
        { orgId: org.orgId, partyId: org.admin.partyId },
        propertyId,
        { claimedOwner: spec.ownerName, acquiredAt: taipeiDate(ctx.now) },
        TRANSCRIPT,
        { store: ctx.deps.store ?? getFileStore('general'), now: () => ctx.now },
      );
      if (submitted.status !== 'submitted') throw new Error(`謄本送出失敗：${submitted.status}`);
    }
    const runs = ctx.operator!.runs;
    gate = await gateOf();
    const items = await runs.platform(deskTicket('queue'), (tx) => listQueue(tx, 'open', ctx.now));
    const item = items.find((i) => i.type === 'leasing_authority' && i.subjectId === gate.node?.id);
    if (!item) throw new Error('找不到驗收組織物件待核對的審核項目');
    const decided = await decideOwnershipFlow(runs, item.id, {
      keyMatch: true,
      holderMatch: true,
      holderMasked: spec.holder,
      reason: '種子判定通過',
      roster: { printed_on: taipeiDate(new Date(ctx.now.getTime() - 3 * DAY)), ...(spec.roster ?? { ownership_type: 'sole', rows: [{ registration_seq: '0001', holder_masked: spec.holder, share_num: null, share_den: null, is_applicant: true }] }) },
    });
    if (decided.status !== 'recorded' || decided.outcome !== 'verified') throw new Error(`驗收組織的物件核對失敗：${decided.status}`);
  }
  record(ctx, '物件核對：（一般屋主）', !existed);
  return propertyId;
}

type OrgCtx = { kind: 'org'; orgId: string; partyId: string };
const orgCtxOf = (org: OrgHandle): OrgCtx => ({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId });

/** 物件底下的租賃單位（不含物件自己的 0000 後綴）。只讀。 */
async function siblingsOf(orgCtx: OrgCtx, propertyId: string) {
  return withTx(orgCtx, async (tx) => {
    const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId]);
    return (await tx.query<{ property_id: string | null; unit_id: string; suffix: string }>('SELECT property_id, unit_id, suffix FROM registry.get_sibling_units($1)', [rows[0].rental_unit_id])).rows.filter((r) => r.suffix !== '0000');
  });
}

export async function listUnits(org: OrgHandle, propertyId: string): Promise<{ unitId: string; propertyId: string }[]> {
  const orgCtx = orgCtxOf(org);
  return handlesOf(orgCtx, await siblingsOf(orgCtx, propertyId));
}

async function handlesOf(orgCtx: OrgCtx, units: Awaited<ReturnType<typeof siblingsOf>>) {
  const handles = [];
  for (const unit of [...units].sort((a, b) => a.suffix.localeCompare(b.suffix))) {
    const unitPropertyId = unit.property_id ?? (await withTx(orgCtx, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 ORDER BY created_at LIMIT 1', [unit.unit_id])).rows[0].id));
    handles.push({ unitId: unit.unit_id, propertyId: unitPropertyId });
  }
  return handles;
}

/** 租賃單位：一間一份合約。回傳每個單位的物件編號（照單位後綴排序）。已有 count 個以上時不新增。 */
export async function ensureUnits(ctx: SeedCtx, org: OrgHandle, propertyId: string, count: number = ACCEPTANCE_CONTRACT_COUNT): Promise<{ unitId: string; propertyId: string }[]> {
  const orgCtx = orgCtxOf(org);
  let units = await siblingsOf(orgCtx, propertyId);
  let created = false;
  for (let i = units.length; i < count; i += 1) {
    const result = await withTx(orgCtx, (tx) => createSubletUnit(tx, propertyId, { label: `${i + 1} 號房`, floor: null, name: null, type: '雅房', confirmed: true }));
    if (result.kind !== 'created') throw new Error(`新增租賃單位失敗：${result.kind}`);
    created = true;
  }
  if (created) units = await siblingsOf(orgCtx, propertyId);
  const handles = await handlesOf(orgCtx, units);
  record(ctx, '租賃單位：（一般屋主）', created);
  return handles;
}

/** 種子記的交付日：9 天前（台北日期）。交付日起滿三個曆日才能線上送簽，所以種子執行時審閱期已滿。 */
const deliveredOnOf = (ctx: SeedCtx) => taipeiDate(new Date(ctx.now.getTime() - 9 * DAY));

/**
 * 租賃單位現在的合約狀態（只讀）。沒有案件是 null；有案件還沒有合約是 'none'。
 * 沒有案件、沒有合約、或合約還是草稿的單位，這份種子還能把它備成可送簽的；其他狀態（送簽、簽署中、已完成…）是用掉的，不碰。
 * 例外是 'stale'：草稿的交付日被內容改動清空，而且改動日晚於種子要記的交付日（0450 的下限）。
 * 這份草稿記不回 9 天前的交付日，也不能為了驗收放寬下限，所以當成用掉的，另建新的（#1286 之後示範站的驗收合約就是這樣）。
 */
async function leaseContractStatus(orgCtx: OrgCtx, unitId: string, deliveredOn: SpecDate): Promise<string | null> {
  const row = (
    await withTx(orgCtx, async (tx) =>
      (
        await tx.query<{ status: string | null }>(
          `SELECT (SELECT CASE WHEN c.status = 'draft' AND c.review_delivered_on IS NULL AND c.changed_after_delivery_on > $2::date THEN 'stale' ELSE c.status END
                     FROM org.contracts c WHERE c.case_id = k.id ORDER BY c.created_at DESC, c.id DESC LIMIT 1) AS status
             FROM org.cases k WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'lease' AND k.rental_unit_id = $1 ORDER BY k.created_at LIMIT 1`,
          [unitId, deliveredOn],
        )
      ).rows,
    )
  )[0];
  return row === undefined ? null : (row.status ?? 'none');
}
const isUsed = (status: string | null) => status !== null && status !== 'none' && status !== 'draft';

/**
 * 一份待送簽的租賃合約。組織、物件、案件與合約都用現在的時間建立（不回溯時鐘），只有交付日記成 9 天前：
 * 交付日起滿三個曆日才能線上送簽，所以種子執行時審閱期已滿，之後任何一天都送得出去。
 * 記交付日的方式與 POST /api/contracts/[id]/review-delivery 相同：setReviewDelivery 加稽核事件 contract.review_delivery。
 */
async function ensureContract(ctx: SeedCtx, org: OrgHandle, unit: { unitId: string; propertyId: string }, index: number): Promise<boolean> {
  const orgCtx = { kind: 'org' as const, orgId: org.orgId, partyId: org.admin.partyId };
  const existing = await withTx(orgCtx, async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'lease' AND rental_unit_id = $1 ORDER BY created_at LIMIT 1`, [unit.unitId])).rows[0]?.id);
  let created = false;
  let caseId = existing;
  if (!caseId) {
    caseId = await withTx(orgCtx, async (tx) => {
      const result = await createCaseDraftFromProperty(tx, { orgId: org.orgId, partyId: org.admin.partyId, hasPracticeEntity: false }, { propertyId: unit.propertyId, caseKind: 'lease' });
      if (result.kind !== 'created') throw new Error(`驗收組織建案件失敗：${JSON.stringify(result)}`);
      return result.caseId;
    });
    created = true;
  }
  const s = seedSigningFor(ctx, org);
  // 只讀的查詢不經 s.inOrg：它每個交易都撥時鐘，並在稽核鏈記一筆 demo_seed.write，已經補齊的組織重跑時就不是「沒有任何寫入」（#1091）
  const contractId = (await withTx(orgCtx, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.contracts WHERE case_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [caseId])).rows[0]?.id)) ?? (await contractIdOfCase(s, caseId));
  const state = await withTx(orgCtx, async (tx) => (await tx.query<{ boxes: number; delivered: string | null }>(`SELECT jsonb_array_length(signature_fields)::int AS boxes, review_delivered_on::text AS delivered FROM org.contracts WHERE id = $1`, [contractId])).rows[0]);
  if (state.boxes === 0) {
    const start = addDays(taipeiDate(ctx.now), 30) as SpecDate;
    const end = addDays(start, 364) as SpecDate;
    const rent = 15000 + (index % 5) * 1000;
    s.useRegistry();
    try {
      await fillAndDeliver(
        s,
        contractId,
        {
          tenantName: TENANTS[index % TENANTS.length],
          tenantEmail: `tenant${String(index + 1).padStart(2, '0')}@example.com`,
          partyB: { phone: PHONE },
          landlordName: HOLDER,
          landlordEmail: ACCEPTANCE_EMAIL,
          rent,
          deposit: rent * 2,
          startDate: start,
          endDate: end,
        },
        { sentAt: ctx.now, signedAt: [] },
        ctx.now,
      );
    } finally {
      s.releaseRegistry();
    }
    created = true;
  }
  // 欄位一動資料庫會清掉交付日，所以交付日排在最後
  if (state.boxes === 0 || state.delivered === null) {
    const deliveredOn = deliveredOnOf(ctx);
    await s.inOrg(async (tx) => {
      if (!(await setReviewDelivery(tx, contractId, deliveredOn))) throw new Error('驗收組織的合約記不了交付日');
      await appendAudit(tx, { action: 'contract.review_delivery', object: { type: 'contract', id: contractId }, payload: { deliveredOn } });
    });
    created = true;
  }
  return created;
}

/**
 * 驗收組織的種子。回傳這個組織自己的步驟，連跑兩次第二次全是已存在。
 * 補到「可送簽的合約有 target 份」為止（#1340）：先數現有的租賃單位裡還能送簽的（沒有案件、案件還沒有合約，或合約還是草稿，
 * 但交付日被內容改動清空、而且改動日晚於種子要記的交付日的草稿除外，它算用掉的，見 leaseContractStatus；改動日等於種子要記的交付日時仍算還能送簽，種子把交付日記回去），
 * 不夠才新增租賃單位與合約。已用掉的合約、案件與租賃單位不改、不刪；沒有缺少時不寫入任何資料。
 */
export async function seedAcceptance(ctx: SeedCtx, target: number = ACCEPTANCE_CONTRACT_COUNT): Promise<SeedStepResult[]> {
  const from = ctx.steps.length;
  const org = await ensureOrg(ctx);
  const propertyId = await ensureVerifiedProperty(ctx, org);
  const orgCtx = orgCtxOf(org);
  const existing = await listUnits(org, propertyId);
  let open = 0;
  const deliveredOn = deliveredOnOf(ctx);
  for (const unit of existing) if (!isUsed(await leaseContractStatus(orgCtx, unit.unitId, deliveredOn))) open += 1;
  const units = await ensureUnits(ctx, org, propertyId, existing.length + Math.max(0, target - open));
  let made = 0;
  for (let i = 0; i < units.length; i += 1) {
    if (isUsed(await leaseContractStatus(orgCtx, units[i].unitId, deliveredOn))) continue;
    if (await ensureContract(ctx, org, units[i], i)) made += 1;
  }
  record(ctx, '待送簽的合約：（一般屋主）', made > 0);
  return ctx.steps.slice(from);
}
