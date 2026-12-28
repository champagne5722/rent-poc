import { createAccount, type Account } from '../../../auth/account-service';
import { currentNotice, NOTICE_CATALOG } from '../../../consent';
import { getFileStore } from '../../../file-store';
import { createCaseDraftFromProperty, createManagementCaseDraft } from '../../../contracts/create-draft';
import { acceptMandateRequest, listManagerCandidates } from '../../../mandate-requests/decision-repository';
import { claimMandateRequest, submitMandateRequest } from '../../../mandate-requests/owner-repository';
import { createMandateRequest, listPracticeRequests } from '../../../mandate-requests/repository';
import { terminateMandate } from '../../../case-store';
import { createPracticeOrg } from '../../../orgs/onboarding';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import { listQueue } from '../../../practice-entities/desk';
import { getMyPractitioner, recordConsentFlow, recordCredentialCheckFlow, registerCertificateFlow } from '../../../practitioners';
import type { SubmitActor } from '../../../practice-entities/flows';
import { deskTicket } from '../../../practice-entities/ticket';
import { createRepair } from '../../../repairs';
import type { CaseRec } from '../cases';
import type { OrgCode } from '../codes';
import { addDays, type SpecDate } from '../dates';
import { ensureOrg, ensureUnits, ensureVerifiedProperty, listUnits, type OwnerSpec } from './acceptance';
import { ensureLicenseVerified } from './accounts-orgs';
import { advanceContract } from './case-flow';
import { managementPatch, writeManagementUnits } from './contract-fields';
import { record, type OrgHandle, type SeedCtx } from './ctx';
import { seedSigningFor } from './signing';
import { createOrgFor, flowDepsOf } from './support';

// 部署後驗收專用的委託案件（#1188）。#1045 的驗收要經畫面走完兩件事，示範站沒有可以拿來用的資料：
// 1. 委託終止：業者（受託人）在案件頁按「終止委託」。終止不能復原，每次驗收用掉一件生效中的委託管理案件。
// 2. 業者不能代為處理修繕時，屋主推進同一筆修繕（#1083）：底下有一件生效中代管租賃案件的委託管理案件已終止（委託已經無效，業者不能代為處理），
//    租賃案件由屋主接手（#1594），有報修。每次驗收用掉一筆報修（屋主按「開始處理」，狀態從已報修變成處理中）。
//    為什麼不用「委託範圍不含修繕」：修繕是委託管理合約的固定項目，送簽前檢核要求委託標的清單的範圍含修繕（management-notice-fields），
//    完成後範圍又凍結成快照，所以正式路徑做不出這種案件。委託已經無效是「不能代為處理」的另一種正式情形，同樣由屋主處理。
//
// 做法與 #1059 的驗收組織相同：用正式介面的函式（建帳號、建組織、業別與執業人員核對、物件核對、申請、案件、合約、簽署），
// 組織與案件都是一般的名字，示範帳號因組織隔離看不到，畫面上沒有示範或驗收專用的標示。示範敘事的案件不受影響。
// 兩個組織：一家代管業者（受託人，只有這家組織的案件被驗收用掉）與一位屋主（委託人）。登入比照示範帳號：email 驗證碼，從 /demo/otp 取。
//
// 能重複執行、只補不刪：每一件以租賃單位對應。下面兩個數量是「還能用的」件數目標（#1340）：補示範資料看還剩幾件能用
// （生效中的委託管理案件、狀態還是已報修的報修），不夠才補到目標數，用掉的案件與報修（已終止、已推進）不改、不刪。
// 驗收剩下不到下限時，CI 會自動啟動補示範資料；真的用完時驗收仍判為失敗（不是略過）。

export const ACCEPTANCE_HOST_EMAIL = 'xu.manager@example.com';
export const ACCEPTANCE_HOST_ORG_NAME = '安心租賃管理股份有限公司';
export const ACCEPTANCE_OWNER_EMAIL = 'su@example.com';
export const ACCEPTANCE_OWNER_ORG_NAME = '蘇先生';
/** 委託終止專用的生效中委託管理案件目標數。每次部署後驗收用掉一件。 */
export const ACCEPTANCE_TERMINATION_COUNT = 30;
/** 屋主推進修繕專用、狀態還是已報修的報修目標數（同一件代管租賃案件）。每次部署後驗收用掉一筆。 */
export const ACCEPTANCE_REPAIR_COUNT = 30;
/** 報修內容的固定開頭。驗收程式用它找出驗收專用的報修，不碰別的紀錄。 */
export const ACCEPTANCE_REPAIR_PREFIX = '修繕';

export interface AcceptanceMandateCounts {
  terminations: number;
  repairs: number;
}

const HOST = { email: ACCEPTANCE_HOST_EMAIL, orgName: ACCEPTANCE_HOST_ORG_NAME, taxId: '00000021' } as const;
const OWNER: OwnerSpec = {
  email: ACCEPTANCE_OWNER_EMAIL,
  orgName: ACCEPTANCE_OWNER_ORG_NAME,
  holder: '蘇○明',
  ownerName: '蘇志明',
  address: { city: '臺北市', district: '大安區', line: '和平東路三段 68 號', buildingNo: '98002' },
};
/** 規格組織代碼表以外的代碼：只給 ensureLicenseVerified 取業別證明的字號，不進 ctx.orgs。 */
const HOST_CODE = 'ACC' as OrgCode;
const PHONE = '0900000000';

const taipeiDate = (at: Date) => new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10) as SpecDate;
const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);
const EVIDENCE_PDF = (text: string) => new TextEncoder().encode(`%PDF-1.7\n${text}`);

const orgIdByName = (name: string) => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [name])).rows[0]?.id ?? null);
const hostCtxOf = (host: OrgHandle) => ({ kind: 'org' as const, orgId: host.orgId, partyId: host.admin.partyId });

async function ensureHostOrg(ctx: SeedCtx): Promise<OrgHandle> {
  const admin: Account = await withTx({ kind: 'control' }, async (tx) => (await createAccount(tx, { email: HOST.email, now: ctx.now })).account);
  let orgId = await orgIdByName(HOST.orgName);
  const existed = orgId !== null;
  if (!orgId) {
    await createOrgFor(admin, ctx.now, (token) => createPracticeOrg(token, { name: HOST.orgName, taxId: HOST.taxId, entityType: 'company', kinds: ['management'] }, { now: ctx.now }));
    orgId = await orgIdByName(HOST.orgName);
    if (!orgId) throw new Error('建不出驗收專用的代管業者組織');
  }
  const handle: OrgHandle = { orgId, admin };
  const licensed = await ensureLicenseVerified(ctx, { code: HOST_CODE, taxId: HOST.taxId }, 'management', handle);
  const practitioner = await ensureManagerPractitioner(ctx, handle);
  record(ctx, '組織：（代管業者）', !existed || licensed || practitioner);
  return handle;
}

/** 業者管理員本人登錄代管人員證書並通過核對：代管租賃的簽署要有可簽章的專任管理人員。做法同 seedPractitioners。 */
async function ensureManagerPractitioner(ctx: SeedCtx, host: OrgHandle): Promise<boolean> {
  const operator = ctx.operator!;
  const flowDeps = flowDepsOf({ now: ctx.now, store: ctx.deps.store ?? getFileStore('general'), mailer: ctx.deps.mailer });
  const orgCtx = { kind: 'org', orgId: host.orgId, partyId: host.admin.partyId } as const;
  const actor: SubmitActor = { orgId: host.orgId, hasPracticeEntity: true, role: 'admin', userId: host.admin.userId, partyId: host.admin.partyId };
  const load = async () => {
    const mine = await withTx(orgCtx, (tx) => getMyPractitioner(tx));
    const cert = mine.certificates.find((c) => c.kind === 'rental_housing_manager') ?? null;
    return { cert, employment: cert ? (mine.employments.find((e) => e.practitionerId === cert.id) ?? null) : null };
  };
  let state = await load();
  if (state.cert?.state === 'verified' && state.employment?.state === 'verified') return false;
  const today = ctx.now.toISOString().slice(0, 10) as SpecDate;
  const issuedOn = addDays(today, -1300);
  const validUntil = addDays(today, 160);
  if (!state.cert) {
    const consent = await recordConsentFlow(actor, { decision: 'agree', version: currentNotice(NOTICE_CATALOG, 'certificate_pii').version });
    if (consent.status !== 'recorded') throw new Error(`代管業者同意告知失敗：${consent.status}`);
    const registered = await registerCertificateFlow(
      actor,
      {
        certificateKind: 'rental_housing_manager',
        certYear: '999',
        certWord: '示範',
        certSerial: '999901',
        issuedOn,
        validUntil,
        startedOn: issuedOn,
        files: [{ fileName: '證書.pdf', contentType: 'application/pdf', bytes: EVIDENCE_PDF('示範資料，不是真實的證書。') }],
      },
      flowDeps,
    );
    if (registered.status !== 'registered') throw new Error(`代管業者證書登錄失敗：${registered.status}`);
    state = await load();
  }
  const { cert, employment } = state;
  if (!cert || !employment) throw new Error('代管業者找不到證書或任職');
  const items = await operator.runs.platform(deskTicket('queue'), (tx) => listQueue(tx, 'open', ctx.now));
  const check = async (type: 'certificate' | 'employment', subjectId: string, form: Record<string, unknown>) => {
    const item = items.find((i) => i.type === type && i.subjectId === subjectId);
    if (!item) throw new Error(`代管業者找不到待核對的${type}項目`);
    const result = await recordCredentialCheckFlow(operator.runs.platform, item.id, { ...form, result: 'match', note: '種子判定相符' }, flowDeps);
    if (result.status !== 'recorded') throw new Error(`代管業者 ${type} 核對失敗：${result.status}`);
  };
  if (cert.state !== 'verified') await check('certificate', cert.id, { channel: 'resim_manual', querySource: '種子：resim 證書查詢', validUntil });
  if (employment.state !== 'verified') await check('employment', employment.id, { channel: 'resim_manual', querySource: '種子：resim 任職查詢' });
  return true;
}

/** 這個租賃單位在業者組織的委託管理案件。沒有就是 null。只讀，不撥時鐘。 */
async function mandateCaseOfUnit(host: OrgHandle, unitId: string): Promise<{ id: string; state: string } | null> {
  return withTx(hostCtxOf(host), async (tx) => {
    const { rows } = await tx.query<{ id: string; state: string }>(
      `SELECT k.id, k.state FROM org.cases k
        WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'management'
          AND EXISTS (SELECT 1 FROM org.contracts c JOIN org.contract_mandate_items i ON i.contract_id = c.id AND i.org_id = c.org_id WHERE c.case_id = k.id AND i.rental_unit_id = $1)
        ORDER BY k.created_at LIMIT 1`,
      [unitId],
    );
    return rows[0] ?? null;
  });
}

/** 業者、屋主、業者接受：同一個租賃單位一份申請。上一次停在「已接受、還沒有案件」的申請沿用，不另開（單位已被它佔用）。 */
async function ensureAcceptedRequest(ctx: SeedCtx, host: OrgHandle, owner: OrgHandle, unit: { unitId: string }, on: SpecDate): Promise<string> {
  const hostCtx = hostCtxOf(host);
  const ownerCtx = hostCtxOf(owner);
  const dangling = await withTx(hostCtx, async (tx) => {
    const list = await listPracticeRequests(tx, ctx.now);
    for (const r of list.filter((x) => x.kind === 'management' && x.status === 'accepted')) {
      const { rows } = await tx.query('SELECT 1 FROM org.cases WHERE org_id = current_setting(\'app.org_id\', true) AND source_request_id = $1', [r.id]);
      if (rows.length === 0) return r.id;
    }
    return null;
  });
  if (dangling) return dangling;
  const day = noon(on);
  const createdAt = new Date(day.getTime() - 30 * 60_000);
  const claimedAt = day;
  const submittedAt = new Date(day.getTime() + 10 * 60_000);
  const decidedAt = new Date(day.getTime() + 20 * 60_000);
  const created = await withTx(hostCtx, async (tx) => {
    await setSeedClock(tx, createdAt);
    return createMandateRequest(tx, { kind: 'management', draft: null, now: createdAt });
  });
  if (!created) throw new Error('驗收專用的申請連結建立失敗：業別未通過核對');
  const code = created.link_path.split('/').pop()!;
  const claimed = await withTx(ownerCtx, async (tx) => {
    await setSeedClock(tx, claimedAt);
    return claimMandateRequest(tx, code, claimedAt);
  });
  if (claimed.outcome !== 'claimed') throw new Error(`驗收專用的申請領取失敗：${claimed.outcome}`);
  const submitted = await withTx(ownerCtx, async (tx) => {
    await setSeedClock(tx, submittedAt);
    return submitMandateRequest(tx, created.id, [unit.unitId], submittedAt, currentNotice(NOTICE_CATALOG, 'request_principal_sharing').version);
  });
  if (submitted.outcome !== 'submitted') throw new Error(`驗收專用的申請送出失敗：${submitted.outcome}`);
  await withTx(hostCtx, async (tx) => {
    await setSeedClock(tx, decidedAt);
    const candidates = await listManagerCandidates(tx, decidedAt, 'management');
    const candidate = candidates[0];
    if (!candidate) throw new Error('驗收專用的申請沒有能接受的管理人員');
    const outcome = await acceptMandateRequest(tx, created.id, candidate.employment_id, decidedAt);
    if (outcome !== 'accepted') throw new Error(`驗收專用的申請接受失敗：${outcome}`);
  });
  return created.id;
}

/** 種子流程用的案件規格：只填流程會讀的欄位。這兩件案件不在規格的案件表內，所以不經 ctx.data。 */
function planRec(kind: 'management' | 'lease', code: string, createdOn: SpecDate): CaseRec {
  return { code, kind, host: HOST_CODE, state: 'active', step: 6, assignee: ACCEPTANCE_HOST_EMAIL, createdOn, units: [], links: [], note: '', summary: '' } as unknown as CaseRec;
}

type UnitHandle = { unitId: string; propertyId: string };

/** 一件委託管理案件，合約簽完、案件生效中（之後的狀態由呼叫端改）。回傳案件編號。 */
async function ensureMandateCase(ctx: SeedCtx, host: OrgHandle, owner: OrgHandle, unit: UnitHandle, label: string): Promise<{ caseId: string; created: boolean }> {
  const hostCtx = hostCtxOf(host);
  const today = taipeiDate(ctx.now);
  const createdOn = addDays(today, -30) as SpecDate;
  const found = await mandateCaseOfUnit(host, unit.unitId);
  const created = found === null;
  let existing: { id: string; state: string };
  if (found) existing = found;
  else {
    const requestId = await ensureAcceptedRequest(ctx, host, owner, unit, createdOn);
    const at = noon(createdOn);
    const caseId = await withTx(hostCtx, async (tx) => {
      await setSeedClock(tx, at);
      const result = await createManagementCaseDraft(tx, { orgId: host.orgId, partyId: host.admin.partyId, hasPracticeEntity: true }, { requestId }, at);
      if (result.kind !== 'created') throw new Error(`驗收專用的委託管理案件建立失敗：${JSON.stringify(result)}`);
      return result.caseId;
    });
    existing = { id: caseId, state: 'draft' };
  }
  if (existing.state === 'draft' || existing.state === 'signing') {
    const s = seedSigningFor(ctx, host);
    const rec = planRec('management', label, createdOn);
    await advanceContract(
      s,
      {
        ctx,
        rec,
        caseId: existing.id,
        target: 'completed',
        patch: async (signing, contractId) => {
          const patch = managementPatch({ scope: [], termStart: today, termEnd: addDays(today, 3 * 365) as SpecDate, feePercent: 8 });
          await writeManagementUnits(signing, contractId, patch);
          return patch;
        },
      },
      ctx.now,
    );
  }
  return { caseId: existing.id, created };
}

/**
 * 委託已經終止、由屋主接手的租賃案件：業者讀不到，從屋主的組織找。
 * 沒有換過手（第一次執行）時是 null。
 */
async function handedOverLeaseOf(owner: OrgHandle, unitId: string): Promise<{ id: string; state: string } | null> {
  return withTx(hostCtxOf(owner), async (tx) => {
    const { rows } = await tx.query<{ id: string; state: string }>(`SELECT id, state FROM org.cases WHERE org_id <> current_setting('app.org_id', true) AND case_kind = 'lease' AND rental_unit_id = $1 ORDER BY created_at LIMIT 1`, [unitId]);
    return rows[0] ?? null;
  });
}

/** 委託管理之下的代管租賃案件（生效中）。回傳案件編號，與它現在由哪個組織經手。 */
async function ensureManagedLease(ctx: SeedCtx, host: OrgHandle, owner: OrgHandle, unit: UnitHandle): Promise<{ caseId: string; created: boolean; handler: OrgHandle }> {
  const handedOver = await handedOverLeaseOf(owner, unit.unitId);
  if (handedOver) return { caseId: handedOver.id, created: false, handler: owner };
  const hostCtx = hostCtxOf(host);
  const today = taipeiDate(ctx.now);
  const createdOn = addDays(today, -18) as SpecDate;
  let existing = await withTx(hostCtx, async (tx) => (await tx.query<{ id: string; state: string }>(`SELECT id, state FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'lease' AND rental_unit_id = $1 ORDER BY created_at LIMIT 1`, [unit.unitId])).rows[0] ?? null);
  const created = existing === null;
  if (!existing) {
    const at = noon(createdOn);
    const caseId = await withTx(hostCtx, async (tx) => {
      await setSeedClock(tx, at);
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 AND archived_at IS NULL ORDER BY created_at LIMIT 1', [unit.unitId]);
      if (!rows[0]) throw new Error('驗收專用的代管租賃找不到業者持有的物件列');
      const result = await createCaseDraftFromProperty(
        tx,
        { orgId: host.orgId, partyId: host.admin.partyId, hasPracticeEntity: true },
        { propertyId: rows[0].id, caseKind: 'lease', leaseTerm: { start: addDays(today, -10), end: addDays(today, 355) } },
        at,
      );
      if (result.kind !== 'created') throw new Error(`驗收專用的代管租賃案件建立失敗：${JSON.stringify(result)}`);
      return result.caseId;
    });
    existing = { id: caseId, state: 'draft' };
  }
  if (existing.state === 'draft' || existing.state === 'signing') {
    const s = seedSigningFor(ctx, host);
    await advanceContract(
      s,
      {
        ctx,
        rec: planRec('lease', '驗收專用的代管租賃', createdOn),
        caseId: existing.id,
        target: 'completed',
        patch: () => ({
          tenantName: '陳雅婷',
          tenantEmail: 'tenant.repair@example.com',
          partyB: { phone: PHONE },
          rent: 15000,
          deposit: 30000,
          startDate: addDays(today, -10),
          endDate: addDays(today, 355),
        }),
      },
      ctx.now,
    );
  }
  return { caseId: existing.id, created, handler: host };
}

/**
 * 代管租賃案件的報修：現在的經手方用電話登錄（正式的寫入函式，與 POST /api/cases/[id]/repairs 同一個）。
 * 補到「還是已報修的有 count 筆」為止；已推進的不改，新的編號接在全部（含已推進）之後，不重複。
 */
async function ensureRepairs(ctx: SeedCtx, handler: OrgHandle, caseId: string, count: number): Promise<boolean> {
  const hostCtx = { ...hostCtxOf(handler), record: { kind: 'case' as const, id: caseId } };
  const { total, open } = await withTx(hostCtx, async (tx) => {
    const row = (await tx.query<{ total: string; open: string }>(`SELECT count(*) AS total, count(*) FILTER (WHERE state = 'reported') AS open FROM org.repair_records WHERE case_id = $1 AND record_kind = 'repair' AND description LIKE $2`, [caseId, `${ACCEPTANCE_REPAIR_PREFIX}%`])).rows[0];
    return { total: Number(row.total), open: Number(row.open) };
  });
  const missing = count - open;
  if (missing <= 0) return false;
  const reportedOn = addDays(taipeiDate(ctx.now), -1);
  for (let i = total; i < total + missing; i += 1) {
    await withTx(hostCtx, async (tx) => {
      const result = await createRepair(tx, {
        caseId,
        actorPartyId: handler.admin.partyId,
        report: { description: `${ACCEPTANCE_REPAIR_PREFIX}${String(i + 1).padStart(2, '0')}：水龍頭滴水`, location: '', annexRowNo: null, channel: 'phone', reportedOn, reporterPartyId: null },
      });
      if (!result.ok) throw new Error(`驗收專用的報修登錄被擋下：${result.reason}`);
    });
  }
  return true;
}

/** 租賃案件與報修都備好之後，業者終止委託：委託已經無效，業者不能代為處理修繕，由屋主處理。已終止的不再動。 */
async function ensureMandateEnded(ctx: SeedCtx, host: OrgHandle, mandateCaseId: string): Promise<boolean> {
  const hostCtx = hostCtxOf(host);
  const state = await withTx(hostCtx, async (tx) => (await tx.query<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [mandateCaseId])).rows[0]?.state);
  if (state !== 'active') return false;
  return withTx(hostCtx, async (tx) => {
    const result = await terminateMandate(tx, mandateCaseId, { reason: '委託雙方協議終止', actorPartyId: host.admin.partyId, by: 'host_org' }, ctx.now);
    if (!result.ok) throw new Error(`驗收專用的委託終止失敗：${result.reason}`);
    return true;
  });
}

/**
 * 驗收專用的委託案件。回傳這一段自己的步驟（連跑兩次，第二次全是已存在）。
 * counts 只有測試用：完整數量在每次部署後驗收會用掉，種子預設放足夠多。
 */
export async function seedAcceptanceMandates(ctx: SeedCtx, counts: AcceptanceMandateCounts = ctx.deps.acceptanceMandates ?? { terminations: ACCEPTANCE_TERMINATION_COUNT, repairs: ACCEPTANCE_REPAIR_COUNT }) {
  const from = ctx.steps.length;
  const host = await ensureHostOrg(ctx);
  const owner = await ensureOrg(ctx, OWNER);
  const propertyId = await ensureVerifiedProperty(ctx, owner, OWNER);
  // 第 0 個單位給報修用的案件，其餘每個單位一件委託終止用的案件。報修用的單位固定是第 0 個：補資料時，
  // 新增的是後面的單位，同一件代管租賃案件再補報修，驗收程式不必換案件。單位照後綴順序排，一次只有一份申請停在「已接受、還沒有案件」，
  // 而且一定是第一個還沒有案件的單位，所以 ensureAcceptedRequest 沿用的申請必定屬於目前的單位。
  // 單位數：先數現有單位裡還能終止的（還沒有案件，或案件還沒終止），不夠目標數才新增單位；已終止的單位不再用，也不刪（#1340）。
  const existing = await listUnits(owner, propertyId);
  let openTerminations = 0;
  for (const unit of existing.slice(1)) {
    const found = await mandateCaseOfUnit(host, unit.unitId);
    if (!found || ['draft', 'signing', 'active'].includes(found.state)) openTerminations += 1;
  }
  const units = await ensureUnits(ctx, owner, propertyId, Math.max(existing.length, 1) + Math.max(0, counts.terminations - openTerminations));
  const repairUnit = units[0];
  const mandate = await ensureMandateCase(ctx, host, owner, repairUnit, '驗收專用的委託管理（修繕用）');
  const lease = await ensureManagedLease(ctx, host, owner, repairUnit);
  const repaired = await ensureRepairs(ctx, lease.handler, lease.caseId, counts.repairs);
  const ended = await ensureMandateEnded(ctx, host, mandate.caseId);
  record(ctx, '代管租賃案件與報修：（代管業者）', mandate.created || lease.created || repaired || ended);
  let made = 0;
  for (let i = 1; i < units.length; i += 1) {
    const result = await ensureMandateCase(ctx, host, owner, units[i], `驗收專用的委託管理 ${i}`);
    if (result.created) made += 1;
  }
  record(ctx, '委託管理案件：（代管業者）', made > 0);
  return ctx.steps.slice(from);
}
