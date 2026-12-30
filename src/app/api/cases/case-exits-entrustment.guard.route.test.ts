import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { activateCase, activateMandate, grantPropertyToPractice, seedPracticeOrg, type GrantedProperty } from '@/lib/case-store/entry-test-kit';
import { expireMandateCase } from '@/lib/case-store/mandate-expiry';
import { ENTRUSTMENT_CASE_KINDS, LEASE_CASE_STATES, MANAGEMENT_CASE_STATES, type EntrustmentCaseKind, type LeaseCaseState, type ManagementCaseState } from '@/lib/cases';
import { compareWithKnown, verdictOf, walkToEnd, type ExitActor, type ExitOp, type ExitWalk, type KnownDeadEnd } from '@/lib/cases/exit-walk-test-kit';
import { deliverContractAs } from '@/lib/contracts/review-delivery-test-kit';
import { DATA_DIR } from '@/lib/db';
import { runScanTimers } from '@/lib/jobs/scan-timers';
import { mandateExpiryTimer } from '@/lib/jobs/timers/mandate-expiry';
import { createTimerRegistry } from '@/lib/jobs/timers/registry';
import { CASE_STATE_LABELS } from '@/lib/labels/case-labels';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { effectiveStatus, STORED_STATUSES } from '@/lib/mandate-requests/status';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { withTx } from '@/lib/pg/database';
import { HalfWriteError } from '@/lib/pg/half-write-test-kit';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { taipeiDateOf } from '@/lib/review-period';
import { contractSubject, signing } from '@/lib/signing-module';
import type { MandateRequestStatus } from '@/lib/types';
import { POST as voidContract } from '../contracts/[id]/void/route';
import { POST as postContract } from '../contracts/route';
import { POST as endRequest } from '../mandate-requests/[id]/end/route';
import { POST as advanceContract } from '../mock/advance/route';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';
import { POST as postAbandon } from './[id]/abandon/route';
import { POST as postExternal } from './[id]/inspections/[inspectionId]/external-completion/route';
import { PATCH as patchInspection } from './[id]/inspections/[inspectionId]/route';
import { POST as submitInspection } from './[id]/inspections/[inspectionId]/submit/route';
import { POST as createInspection } from './[id]/inspections/route';
import { POST as cancelMoveOut } from './[id]/move-out/cancel/route';
import { POST as reevaluateMoveOut } from './[id]/move-out/reevaluate/route';
import { POST as startMoveOut } from './[id]/move-out/route';
import { POST as releaseCase } from './[id]/release/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { POST as postTerminate } from './[id]/terminate/route';

// 出口守門（#1720，PR #1740 盲審必改 2）：生效中的委託管理與委託租賃案件，走進去必須出得來。
//
// 「走得通」的定義與走法在 src/lib/cases/exit-walk-test-kit.ts：只用真的 route，一步一步走到終態。
// 這個檔接手 case-exits-signing.guard.route.test.ts 的交接點（案件進入生效中）。
//
// 兩種格子：
//
// 一、委託案件本身。終點是已到期（expired）或已終止（terminated）。
//   案件種類（ENTRUSTMENT_CASE_KINDS：委託管理、委託租賃）× 案件生效中 × 委託期間（有迄日、沒有迄日）
//   × 來源申請的狀態（STORED_STATUSES 七種，加讀取時判定的已失效）
//   × 底下的租賃代管案件（沒有，或還在進行的每一種狀態各一件：LEASE_CASE_STATES 扣掉已結案與已放棄）。
//   為什麼乘申請的每一種狀態：申請在簽署中被結束時，案件照常生效，申請停在已結束（request-ended-case.route.test.ts），
//   所以「生效中」不保證申請是已完成。其餘狀態正常操作走不到，資料庫允許，直接寫出來。
//   為什麼乘委託期間：有迄日的委託照常走完是期滿（排程轉成已到期）；沒有迄日的委託計時器不掃，只能靠終止。
//
// 二、委託結束之後，底下的租賃代管案件。終點是已放棄（aborted）或已結案（closed）。
//   委託怎麼結束的（已終止、已到期）× 租賃代管案件還在進行的每一種狀態。
//   委託結束之後由誰經手這些案件，是 #1594／PR #1718 的範圍（還沒合併）。走不通的格子要登記進 KNOWN_DEAD_ENDS，議題填 1594。
//   現在每一格都走得通：草稿放棄；簽署中撤回後放棄；生效中與退租中靠「結束此案件」（MIL-246，POST /api/cases/[id]/release）；
//   結算中記錄系統外結算並結案。生效中、退租中、結算中這三種在 case-exits.guard.route.test.ts 也有（經手資格那一維，乘退租點交與點交證明）；
//   這裡多的是草稿與簽署中。
//
// 操作與最後手段（exit-walk-test-kit 的 lastResort）：
// - 委託案件：照常走完是委託期間經過。終止委託（業者、委託人）是提前結束，標成最後手段；結束申請也是。
// - 租賃代管案件：放棄、結束此案件、退租這一段的操作是一般操作；撤回送簽是最後手段。
//
// 每一格怎麼做出來：
// - 委託管理：真正生效的委託（entry-test-kit 的 activateMandate：申請已完成、案件生效中、清單有申請含的單位與委託範圍、屋主是委託人）。
// - 委託租賃：真的建約 route 建立，再把案件推到生效中（有迄日用 activateCase；沒有迄日直接寫合約已完成、案件生效中），
//   申請寫成已完成（正式流程在生效時做的事）。
// - 底下的租賃代管案件：委託有效時用真的建約 route 建立（POST /api/contracts），再走到那個狀態：
//   簽署中由簽署模組真的建立簽署任務；生效中直接寫（合約已完成）；退租中走真的發起退租 route；結算中直接寫。
// - 申請的狀態最後才直接寫 registry.mandate_requests。
// - 第二種格子的委託結束：已終止走真的終止 route；已到期照 mandate-terminate.route.test.ts 的做法（見下面「期限經過」）。
//
// 期限經過（time）怎麼觸發：
//   正式環境由 Cloud Scheduler 呼叫 POST /api/internal/jobs/scan-timers（要 Google 簽發的 OIDC token，測試打不進去），
//   計時器 mandate_expiry 掃出委託期間已過的案件，呼叫 expireMandateCase。這個檔有迄日的委託到 2099-01-01：
//   建底下的租賃代管案件時委託必須還有效，而案件離開草稿之後迄日不得修改（cases_term_freeze），所以做不出「期間已過、底下還有新建的案件」。
//   測試裡時間不會自己過，走法的「期限經過」用種子的身分把現在指到期滿的隔天，呼叫同一個入口 expireMandateCase。它不是 route。
//   真的排程入口（runScanTimers 加 mandateExpiryTimer，用今天的日期）另有一個測試，用期間早就過了的委託證明它會把案件轉成已到期。
//
// 不存在的組合：
// - 委託租賃案件 × 底下的租賃代管案件：租賃代管案件只能在委託管理案件之下（managed_under；registry.request_case_link_allowed
//   只讓委託管理申請連到代管租賃案件）。委託租賃案件底下的是仲介成交的租賃案件（brokered_under），見「沒有涵蓋」。
//
// 沒有涵蓋：
// - 仲介成交的租賃案件（在委託租賃案件之下）：委託租賃結束之後它的出口，沒有涵蓋。
// - 第二種格子只做申請已完成、有迄日的委託管理。
// - 底下同時有好幾件租賃代管案件：每一格只放一件。
// - 委託因為移交生效而結束（handover_effective）：case-handed-over.route.test.ts。
// - 簽署中的租賃代管案件，委託結束之後簽署人仍然簽完的情況：模擬簽署的 route 以主辦組織的身分呼叫，委託無效時被擋下，
//   所以這裡走不到「簽完之後生效」那一格（走法改用最後手段：撤回後放棄）。真的簽署服務商事件不經過這個授權。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-exits-entrustment-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  setMailer(createMockMailer());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  kit = await setupRouteDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setMailer(undefined);
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

// --- 格子 --------------------------------------------------------------------------------------------------

/** 委託案件的終態。已放棄只從草稿與簽署中走得到，生效中的案件走不到，仍算終點。 */
const MANDATE_ENDED = ['terminated', 'expired', 'aborted'] as const satisfies readonly ManagementCaseState[];
/** 還沒生效：case-exits-signing.guard.route.test.ts 檢查。 */
const MANDATE_BEFORE_ACTIVE = ['draft', 'signing'] as const satisfies readonly ManagementCaseState[];
/** 這個檔檢查的委託案件狀態。 */
const MANDATE_OPERATING = MANAGEMENT_CASE_STATES.filter((s) => !(MANDATE_ENDED as readonly string[]).includes(s) && !(MANDATE_BEFORE_ACTIVE as readonly string[]).includes(s));
/** 委託結束的兩種方式。 */
const MANDATE_ENDINGS = ['terminated', 'expired'] as const satisfies readonly ManagementCaseState[];
type MandateEnding = (typeof MANDATE_ENDINGS)[number];

/** 租賃案件的終態。 */
const LEASE_ENDED = ['closed', 'aborted'] as const satisfies readonly LeaseCaseState[];
/** 還在進行的租賃代管案件：每一種狀態各一件。 */
const CHILD_STATES = LEASE_CASE_STATES.filter((s) => !(LEASE_ENDED as readonly string[]).includes(s));
type ChildState = (typeof CHILD_STATES)[number];

/** 申請的每一種狀態：資料庫存的七種，加上讀取時依期限判定的已失效。 */
const REQUEST_STATUSES = [...STORED_STATUSES, 'expired'] as const satisfies readonly MandateRequestStatus[];
type RequestStatus = (typeof REQUEST_STATUSES)[number];
/** 型別層的檢查：MandateRequestStatus 多一個值時，這一行編譯不過。 */
const REQUEST_STATUSES_COMPLETE: Exclude<MandateRequestStatus, RequestStatus> extends never ? true : false = true;

/** 底下不會有租賃代管案件的案件種類與理由。 */
const NO_MANAGED_LEASE_UNDER: Partial<Record<EntrustmentCaseKind, string>> = {
  letting_mandate: '租賃代管案件只在委託管理案件之下（managed_under）；委託租賃申請只能連到委託租賃案件（registry.request_case_link_allowed）',
};

/** 委託期間：有迄日（期滿由排程轉成已到期），或沒有填迄日（計時器不掃，只能終止）。 */
const TERMS = ['dated', 'open'] as const;
type Term = (typeof TERMS)[number];
const TERM_LABEL: Record<Term, string> = { dated: '有迄日', open: '沒有迄日' };

/** 第一種格子：委託案件本身。 */
interface MandateCell {
  type: 'mandate';
  kind: EntrustmentCaseKind;
  term: Term;
  request: RequestStatus;
  /** 底下還在進行的租賃代管案件。null 是沒有。 */
  child: ChildState | null;
}
/** 第二種格子：委託結束之後，底下的租賃代管案件。 */
interface ChildCell {
  type: 'child';
  ended: MandateEnding;
  child: ChildState;
}
type Cell = MandateCell | ChildCell;

const MANDATE_CELLS: MandateCell[] = ENTRUSTMENT_CASE_KINDS.flatMap((kind) =>
  TERMS.flatMap((term) =>
    REQUEST_STATUSES.flatMap((request) => (kind in NO_MANAGED_LEASE_UNDER ? [null] : [null, ...CHILD_STATES]).map((child) => ({ type: 'mandate' as const, kind, term, request, child }))),
  ),
);
const CHILD_CELLS: ChildCell[] = MANDATE_ENDINGS.flatMap((ended) => CHILD_STATES.map((child) => ({ type: 'child' as const, ended, child })));

const label = (c: Cell) =>
  c.type === 'mandate'
    ? `${c.kind}／案件 active／委託期間${TERM_LABEL[c.term]}／申請 ${c.request}` + (c.kind in NO_MANAGED_LEASE_UNDER ? '' : `／底下的租賃代管案件 ${c.child ?? '沒有'}`)
    : `委託管理 ${c.ended} 之後／租賃代管案件 ${c.child}`;

// --- 共用的小工具 ------------------------------------------------------------------------------------------

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const rec = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
/** 用資料庫擁有者的身分寫業者組織的表：把案件直接寫成這一格的狀態時用。 */
const asOwnerInA = (sql: string, params: unknown[]) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      await db.query(sql, params);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

/** 屋主：委託人，也是租賃代管案件的出租人。 */
const OWNER = newUlid();
const OWNER_USER = newUlid();
const SOLE_OWNER = roster('sole', [row('王○明', '0001', null, true)]);
/** 委託期間的最後一天。 */
const TERM_END = '2099-01-01';
/** 期滿的隔天中午（台灣時間）。 */
const DAY_AFTER_TERM = new Date('2099-01-02T12:00:00+08:00');
const ALL_SCOPES = ['repair', 'handover', 'rent_collection', 'deposit_management'];

const asHost = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
const asOwnerOrg = () => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: OWNER_USER, partyId: OWNER, role: 'admin', requestId: 't' });
const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: newUlid(), partyId, requestId: 't' });

/** 每一組換新的資料庫，備好屋主與業者。 */
async function seedGroup(kind: EntrustmentCaseKind): Promise<void> {
  await kit.reset();
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '王大明')`, [OWNER]);
    // 屋主結束申請時，資料庫函式會查呼叫者在屋主組織的角色
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [OWNER_USER, OWNER]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), kit.orgB, OWNER_USER]);
  });
  await seedPracticeOrg(
    kit,
    kind === 'letting_mandate'
      ? { orgId: kit.orgA, licenses: { management: null, master_lease: null, brokerage: 'verified' }, broker: { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' } }
      : { orgId: kit.orgA },
  );
  asHost();
}

// --- 做出每一格 --------------------------------------------------------------------------------------------

interface Child {
  caseId: string;
  contractId: string;
  lessee: string;
  /** 走訪途中建立的退租點交。 */
  recordId: string | null;
}

interface Built {
  cell: Cell;
  /** 委託案件。 */
  caseId: string;
  requestId: string;
  child: Child | null;
}

let cellSeq = 0;
const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
const TINY_PDF = { fileName: 'exit-guard.pdf', pdf: new TextEncoder().encode('%PDF-1.7\n%%EOF'), pageSize: { width: 595, height: 842 } };
const EQUIPMENT_ANNEX = [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }];
const MOVE_OUT_FILLED = { inspectedOn: '2027-11-29', meters: { electricity: 1500, gas: 70, water: null }, rows: [{ rowNo: 0, condition: '正常' }] };

async function created(res: Response): Promise<string> {
  const body = await json(res);
  expect({ status: res.status, error: body.error }, '前置：建約成功').toEqual({ status: 201, error: undefined });
  return body.data.id as string;
}
const caseOf = async (contractId: string) => (await inA((tx) => tx.query<{ case_id: string }>('SELECT case_id FROM org.contracts WHERE id = $1', [contractId]))).rows[0].case_id;

/** 一件生效中的委託案件。申請是已完成。 */
async function activeMandate(kind: EntrustmentCaseKind, term: Term): Promise<{ caseId: string; granted: GrantedProperty }> {
  asHost();
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind, submittedByPartyId: OWNER, roster: SOLE_OWNER });
  if (kind === 'management') {
    const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: OWNER, scopes: ALL_SCOPES, validUntil: term === 'dated' ? TERM_END : null });
    return { caseId: mandate.caseId, granted };
  }
  const contractId = await created(await postContract(req('POST', { case_kind: kind, request_id: granted.requestId })));
  const caseId = await caseOf(contractId);
  if (term === 'dated') await activateCase(kit, kit.orgA, caseId, { startDate: '2026-01-01', endDate: TERM_END });
  else {
    // 沒有迄日：合約已完成、案件生效中，期間留空
    await asOwnerInA(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]);
    await asOwnerInA(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [caseId]);
  }
  // 正式流程在案件生效的同一個交易把申請轉成已完成
  await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET status = 'completed', contract_sent_at = coalesce(contract_sent_at, now()) WHERE id = $1`, [granted.requestId]));
  return { caseId, granted };
}

/** 委託有效時，業者在受託的單位上建一件租賃代管案件，走到指定的狀態。 */
async function buildChild(granted: GrantedProperty, state: ChildState): Promise<Child> {
  asHost();
  cellSeq += 1;
  const tenantEmail = `tenant-${cellSeq}@example.com`;
  const contractId = await created(await postContract(req('POST', { case_kind: 'lease', property_id: granted.propertyId })));
  const caseId = await caseOf(contractId);
  const lessee = await inA(async (tx) => {
    const partyId = await findOrCreateParty(tx, tenantEmail, '承租人');
    await insertCaseMember(tx, caseId, { partyId, relation: 'lessee' }, new Date());
    return partyId;
  });
  const child: Child = { caseId, contractId, lessee, recordId: null };
  if (state === 'draft') return child;
  const fields = { tenantName: '王租客', tenantEmail, startDate: '2027-02-01', endDate: '2028-01-31', rent: 20000, equipmentAnnex: EQUIPMENT_ANNEX };
  if (state === 'signing') {
    await inA((tx) => tx.query(`UPDATE org.contracts SET fields = fields || $2::jsonb, signing_method = 'online' WHERE id = $1`, [contractId, JSON.stringify(fields)]));
    await deliverContractAs(kit.orgA, contractId);
    await signing.send(contractSubject(contractId), TINY_PDF, [
      { role: 'party_a', name: '甲方', email: 'party-a@example.com', signatureFields: [{ id: 'a', signer: 'party_a', ...box }] },
      { role: 'party_b', name: '乙方', email: tenantEmail, signatureFields: [{ id: 'b', signer: 'party_b', ...box, y: 0.3 }] },
    ]);
    return child;
  }
  // 生效中：合約已完成（內容與離開草稿在同一個 UPDATE，之後內容凍結）
  await asOwnerInA(`UPDATE org.contracts SET status = 'completed', fields = fields || $2::jsonb WHERE id = $1`, [contractId, JSON.stringify(fields)]);
  await asOwnerInA(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [caseId]);
  if (state === 'move_out') expect((await startMoveOut(req('POST'), ids(caseId))).status, '前置：發起退租').toBe(200);
  if (state === 'settling') await asOwnerInA(`UPDATE org.cases SET state = 'settling' WHERE id = $1`, [caseId]);
  return child;
}

/** 把來源申請從已完成直接寫成這一格的狀態。欄位照 registry.mandate_requests 的 CHECK 配齊。 */
async function buildRequest(requestId: string, status: RequestStatus): Promise<void> {
  const set: Record<RequestStatus, string | null> = {
    completed: null,
    accepted: `status = 'accepted'`,
    // 接受後 30 天沒送出合約就失效：讀取時判定，資料庫存的仍是已接受
    expired: `status = 'accepted', accepted_at = accepted_at - interval '31 days', contract_sent_at = NULL`,
    ended: `status = 'ended', closed_at = now(), closed_by = 'owner'`,
    declined: `status = 'declined', closed_at = now(), closed_by = 'practice', manager_employment_id = NULL, accepted_at = NULL`,
    withdrawn: `status = 'withdrawn', withdrawn_at = now(), manager_employment_id = NULL, accepted_at = NULL`,
    pending_practice: `status = 'pending_practice', manager_employment_id = NULL, accepted_at = NULL`,
    pending_owner: `status = 'pending_owner', manager_employment_id = NULL, accepted_at = NULL, submitted_at = NULL, submitted_by_party_id = NULL, principal_notice_version = NULL, principal_notice_at = NULL`,
  };
  const assignments = set[status];
  if (assignments !== null) await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET ${assignments} WHERE id = $1`, [requestId]));
}

/** 期限經過：把現在指到期滿的隔天，呼叫排程用的同一個入口。只有種子的身分能寫資料庫時間 5 分鐘以外的時間。 */
const expireAfterTerm = (caseId: string) => kit.asSeed(() => inA((tx) => expireMandateCase(tx, caseId, { now: DAY_AFTER_TERM })));

async function build(cell: Cell): Promise<Built> {
  const { caseId, granted } = cell.type === 'mandate' ? await activeMandate(cell.kind, cell.term) : await activeMandate('management', 'dated');
  const child = cell.child === null ? null : await buildChild(granted, cell.child);
  if (cell.type === 'mandate') await buildRequest(granted.requestId, cell.request);
  else if (cell.ended === 'terminated') expect((await postTerminate(req('POST', { reason: '雙方合意終止' }), ids(caseId))).status, '前置：終止委託').toBe(200);
  else expect(await expireAfterTerm(caseId), '前置：委託到期').toMatchObject({ ok: true, state: 'expired' });
  asHost();
  const built: Built = { cell, caseId, requestId: granted.requestId, child };
  // 做出來的就是這一格：對不上就是佈置錯了，不往下走
  expect(await facts(built), `前置：${label(cell)} 佈置出來的樣子`).toMatchObject(
    cell.type === 'mandate' ? { mandate: 'active', request: cell.request, child: cell.child } : { mandate: cell.ended, child: cell.child },
  );
  return built;
}

// --- 現在的狀態 --------------------------------------------------------------------------------------------

interface Facts {
  mandate: ManagementCaseState;
  request: RequestStatus;
  child: LeaseCaseState | null;
  childContract: string | null;
  /** 退租點交（撤回的不算）。 */
  record: string | null;
  external: boolean;
}

async function facts(b: Built): Promise<Facts> {
  const mandate = (await inA((tx) => tx.query<{ state: ManagementCaseState }>('SELECT state FROM org.cases WHERE id = $1', [b.caseId]))).rows[0].state;
  const r = (
    await kit.asOwner((db) =>
      db.query<{ status: (typeof STORED_STATUSES)[number]; link_expires_at: Date; submitted_at: Date | null; accepted_at: Date | null; contract_sent_at: Date | null }>(
        'SELECT status, link_expires_at, submitted_at, accepted_at, contract_sent_at FROM registry.mandate_requests WHERE id = $1',
        [b.requestId],
      ),
    )
  ).rows[0];
  // 已失效是讀取時判定的，用程式自己的判定。待屋主確認、待業者接受的期限不看：那兩種是直接寫出來的狀態，期限早就過了
  const request = (r.status === 'accepted' ? effectiveStatus({ status: r.status, linkExpiresAt: r.link_expires_at, submittedAt: r.submitted_at, acceptedAt: r.accepted_at, contractSentAt: r.contract_sent_at }, new Date()) : r.status) as RequestStatus;
  if (b.child === null) return { mandate, request, child: null, childContract: null, record: null, external: false };
  const child = (
    await inA((tx) =>
      tx.query<{ state: LeaseCaseState; contract: string | null; record: string | null; external: boolean }>(
        `SELECT k.state,
                (SELECT c.status FROM org.contracts c WHERE c.id = org.case_contract_id(k.org_id, k.id)) AS contract,
                (SELECT r.state FROM org.inspection_records r WHERE r.case_id = k.id AND r.kind = 'move_out' AND r.state <> 'withdrawn' LIMIT 1) AS record,
                EXISTS (SELECT 1 FROM org.inspection_external_completions e WHERE e.case_id = k.id) AS external
           FROM org.cases k WHERE k.id = $1`,
        [b.child!.caseId],
      ),
    )
  ).rows[0];
  return { mandate, request, child: child.state, childContract: child.contract, record: child.record, external: child.external };
}

/** 現在的狀態寫成一行，不含任何編號。 */
async function snapshot(b: Built): Promise<string> {
  const f = await facts(b);
  if (b.cell.type === 'mandate') return [`委託案件 ${f.mandate}`, `申請 ${f.request}`, `底下的租賃代管案件 ${f.child ?? '沒有'}`].join('｜');
  return [`租賃代管案件 ${f.child}`, `契約書 ${f.childContract ?? '沒有'}`, `退租點交 ${f.record ?? '沒有'}${f.external ? '，點交證明已記錄在系統外完成' : ''}`, `委託 ${f.mandate}`].join('｜');
}

/** 終點的名稱。第一種格子看委託案件，第二種看租賃代管案件。 */
function endOf(snap: string): string | null {
  const [, subject, state] = /^(委託案件|租賃代管案件) (\w+)/.exec(snap)!;
  const ended: readonly string[] = subject === '委託案件' ? MANDATE_ENDED : LEASE_ENDED;
  return ended.includes(state) ? CASE_STATE_LABELS[state as ManagementCaseState | LeaseCaseState] : null;
}

// --- 操作表 ------------------------------------------------------------------------------------------------

/** route 回 400 以上卻留下寫入（half-write-test-kit.ts）。不繞過：記下來，最後一個測試要求這個清單是空的。 */
const halfWrites: string[] = [];
/** route 丟出例外（正式環境是 500）。記下來回報，走法把它當成被擋。 */
const thrown: string[] = [];

function op(name: string, actor: ExitActor, run: (b: Built) => Promise<Response | null>, options: { lastResort?: boolean } = {}): ExitOp<Built> {
  return {
    name,
    actor,
    ...(options.lastResort ? { lastResort: true } : {}),
    run: async (b) => {
      asHost();
      try {
        return await run(b);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        (error instanceof HalfWriteError ? halfWrites : thrown).push(`${label(b.cell)}（${await snapshot(b)}）／${name}：${message}`);
        return new Response(JSON.stringify({ code: error instanceof HalfWriteError ? 'half_write' : 'threw' }), { status: 500, headers: { 'content-type': 'application/json' } });
      } finally {
        asHost();
      }
    },
  };
}

const asOwnerDo = (run: () => Promise<Response>) => {
  asOwnerOrg();
  return run();
};
const terminate = (b: Built, reason: string) => postTerminate(req('POST', { reason }), ids(b.caseId));
/** 不是 route 的結果轉成回應，走法才讀得懂：成功 200，被拒 409。 */
const asResponse = (ok: boolean, code: string) => new Response(JSON.stringify(ok ? { data: {} } : { code }), { status: ok ? 200 : 409, headers: { 'content-type': 'application/json' } });

/** 最後手段：放棄原本的流程、改走收尾的操作。所有人的一般操作都走不動時才試，結論會寫明用了哪一個。 */
const LAST_RESORT = { lastResort: true };

/**
 * 第一種格子：委託案件本身。照常走完是委託期間屆滿，由排程轉成已到期。
 * 終止委託是提前結束（民法第 549 條第 1 項），算最後手段：有迄日的委託不必靠它，沒有迄日的委託只能靠它。
 */
const MANDATE_OPS: ReadonlyArray<ExitOp<Built>> = [
  op('委託期間經過，排程把案件轉成已到期', 'time', async (b) => asResponse((await expireAfterTerm(b.caseId)).ok, 'not_expired')),
  op('終止委託', 'operator', (b) => terminate(b, '雙方合意終止'), LAST_RESORT),
  op('業者結束申請', 'operator', (b) => endRequest(req('POST'), ids(b.requestId)), LAST_RESORT),
  op('委託人終止委託', 'owner', (b) => asOwnerDo(() => terminate(b, '委託人終止委託')), LAST_RESORT),
  op('屋主結束申請', 'owner', (b) => asOwnerDo(() => endRequest(req('POST'), ids(b.requestId))), LAST_RESORT),
];

const onChild = (b: Built, run: (child: Child) => Promise<Response | null>) => (b.child === null ? Promise.resolve(null) : run(b.child));
const onRecord = (b: Built, run: (child: Child, recordId: string) => Promise<Response>) => onChild(b, (child) => (child.recordId === null ? Promise.resolve(null) : run(child, child.recordId)));
const settle = (child: Child) => postSettlement(req('POST', { settledOn: '2026-01-15', note: '已在系統外結清' }), ids(child.caseId));

/**
 * 第二種格子：委託結束之後，底下的租賃代管案件。
 * 直接結束案件的排最前面，再來是退租這一段由後往前。撤回送簽是最後手段（放棄簽署、改走收尾）。
 */
const CHILD_OPS: ReadonlyArray<ExitOp<Built>> = [
  // 業者（原本經手的代管業者）
  op('放棄案件', 'operator', (b) => onChild(b, (child) => postAbandon(req('POST', {}), ids(child.caseId)))),
  op('放棄案件（確認雙方已同意終止契約並填原因）', 'operator', (b) => onChild(b, (child) => postAbandon(req('POST', { contract_ended_by_agreement: true, reason: '雙方已同意終止這份契約' }), ids(child.caseId)))),
  op('結束此案件（主辦組織）', 'operator', (b) => onChild(b, (child) => releaseCase(req('POST'), ids(child.caseId)))),
  op('記錄系統外結算並結案', 'operator', (b) => onChild(b, settle)),
  op('重新檢查並進結算中', 'operator', (b) => onChild(b, (child) => reevaluateMoveOut(req('POST'), ids(child.caseId)))),
  op('記錄點交證明在系統外完成', 'operator', (b) =>
    onRecord(b, (child, recordId) => postExternal(req('POST', { completedOn: taipeiDateOf(new Date()), note: '專任管理人員已在紙本簽章' }), rec(child.caseId, recordId))),
  ),
  op('填寫並送出退租點交', 'operator', (b) =>
    onRecord(b, async (child, recordId) => {
      const filled = await patchInspection(req('PATCH', MOVE_OUT_FILLED), rec(child.caseId, recordId));
      return filled.status >= 400 ? filled : submitInspection(req('POST'), rec(child.caseId, recordId));
    }),
  ),
  op('建立退租點交', 'operator', (b) =>
    onChild(b, async (child) => {
      if (child.recordId !== null) return null;
      const res = await createInspection(req('POST', { kind: 'move_out' }), ids(child.caseId));
      if (res.status === 201) child.recordId = (await json(res.clone())).data.record.id as string;
      return res;
    }),
  ),
  op('發起退租', 'operator', (b) => onChild(b, (child) => startMoveOut(req('POST'), ids(child.caseId)))),
  op('取消退租', 'operator', (b) => onChild(b, (child) => cancelMoveOut(req('POST'), ids(child.caseId)))),
  op('撤回契約書', 'operator', (b) => onChild(b, (child) => voidContract(req('POST', { reason: '守門測試：撤回送簽' }), ids(child.contractId))), LAST_RESORT),
  // 承租人
  op('承租人確認退租點交', 'tenant', (b) =>
    onRecord(b, (child, recordId) => {
      asTenant(child.lessee);
      return tenantConfirm(req('POST'), rec(child.caseId, recordId));
    }),
  ),
  // 簽署人（模擬簽署事件）
  op('簽署人全部簽完契約書', 'signer', (b) => onChild(b, (child) => advanceContract(req('POST', { contract_id: child.contractId, event: 'completed' })))),
  // 屋主（出租人）
  op('屋主結束此案件', 'owner', (b) => onChild(b, (child) => asOwnerDo(() => releaseCase(req('POST'), ids(child.caseId))))),
  op('屋主發起退租', 'owner', (b) => onChild(b, (child) => asOwnerDo(() => startMoveOut(req('POST'), ids(child.caseId))))),
  op('屋主重新檢查並進結算中', 'owner', (b) => onChild(b, (child) => asOwnerDo(() => reevaluateMoveOut(req('POST'), ids(child.caseId))))),
  op('屋主記錄系統外結算並結案', 'owner', (b) => onChild(b, (child) => asOwnerDo(() => settle(child)))),
];

const opsFor = (cell: Cell) => (cell.type === 'mandate' ? MANDATE_OPS : CHILD_OPS);
const walk = (b: Built, ops: ReadonlyArray<ExitOp<Built>> = opsFor(b.cell)): Promise<ExitWalk> => walkToEnd({ subject: b, ops, snapshot, endOf });

// --- 已知還沒修的死路 ----------------------------------------------------------------------------------------

const KNOWN_DEAD_ENDS: ReadonlyArray<KnownDeadEnd<Cell>> = [];

// --- 測試 --------------------------------------------------------------------------------------------------

interface Result {
  cell: Cell;
  label: string;
  walk: ExitWalk;
}
const results: Result[] = [];

describe('生效中的委託案件：每一格走到已終止或已到期（#1720）', () => {
  it.each(ENTRUSTMENT_CASE_KINDS.flatMap((kind) => TERMS.map((term) => ({ kind, term, name: `${kind}／委託期間${TERM_LABEL[term]}` }))))(
    '$name：申請的每一種狀態，乘底下租賃代管案件的每一種狀態',
    async ({ kind, term }) => {
      await seedGroup(kind);
      for (const cell of MANDATE_CELLS.filter((c) => c.kind === kind && c.term === term)) results.push({ cell, label: label(cell), walk: await walk(await build(cell)) });
    },
    300_000,
  );
});

describe('委託結束之後，底下的租賃代管案件：每一格走到已放棄或已結案（#1594 的範圍）', () => {
  it.each(MANDATE_ENDINGS.map((ended) => ({ ended })))('委託 $ended：還在進行的每一種狀態', async ({ ended }) => {
    await seedGroup('management');
    for (const cell of CHILD_CELLS.filter((c) => c.ended === ended)) results.push({ cell, label: label(cell), walk: await walk(await build(cell)) });
  }, 300_000);
});

describe('走訪的結果', () => {
  it('每一格都走過', () => {
    expect(results.map((r) => r.label)).toEqual([...MANDATE_CELLS, ...CHILD_CELLS].map(label));
  });

  it('沒有登記的死路是零；登記過卻走得通的也是零', () => {
    const { unlisted, stale } = compareWithKnown(results, KNOWN_DEAD_ENDS);
    expect(unlisted, `這些格子走不到終態，而且沒有登記：\n  ${unlisted.join('\n  ')}`).toEqual([]);
    expect(stale, `這些格子登記為死路，現在走得通，請從 KNOWN_DEAD_ENDS 拿掉：\n  ${stale.join('\n  ')}`).toEqual([]);
  });

  it('已知死路的每一筆都有議題編號與原因', () => {
    for (const known of KNOWN_DEAD_ENDS) {
      expect(Number.isInteger(known.issue) && known.issue > 0, known.why).toBe(true);
      expect(known.why.trim()).not.toBe('');
    }
  });

  it('被拒絕的操作沒有留下寫入，也沒有 route 丟出例外', () => {
    expect(halfWrites, `回 400 以上卻留下寫入：\n${halfWrites.join('\n')}`).toEqual([]);
    expect(thrown, `route 丟出例外：\n${thrown.join('\n')}`).toEqual([]);
  });

  it('每一組在等誰：分布一變就要看', () => {
    const table: Record<string, Record<string, number>> = {};
    for (const { cell, walk: w } of results) {
      const group = (table[cell.type === 'mandate' ? `${cell.kind}／active／委託期間${TERM_LABEL[cell.term]}` : `委託管理 ${cell.ended} 之後的租賃代管案件／${cell.child}`] ??= {});
      const verdict = verdictOf(w);
      group[verdict] = (group[verdict] ?? 0) + 1;
    }
    expect(table).toMatchInlineSnapshot(`
      {
        "letting_mandate／active／委託期間有迄日": {
          "等期限經過之後走到已到期": 8,
        },
        "letting_mandate／active／委託期間沒有迄日": {
          "業者自己走到已終止（一般的流程走不動，靠最後手段：終止委託）": 8,
        },
        "management／active／委託期間有迄日": {
          "等期限經過之後走到已到期": 48,
        },
        "management／active／委託期間沒有迄日": {
          "業者自己走到已終止（一般的流程走不動，靠最後手段：終止委託）": 48,
        },
        "委託管理 expired 之後的租賃代管案件／active": {
          "業者自己走到已結案": 1,
        },
        "委託管理 expired 之後的租賃代管案件／draft": {
          "業者自己走到已放棄": 1,
        },
        "委託管理 expired 之後的租賃代管案件／move_out": {
          "業者自己走到已結案": 1,
        },
        "委託管理 expired 之後的租賃代管案件／settling": {
          "業者自己走到已結案": 1,
        },
        "委託管理 expired 之後的租賃代管案件／signing": {
          "業者自己走到已放棄（一般的流程走不動，靠最後手段：撤回契約書）": 1,
        },
        "委託管理 terminated 之後的租賃代管案件／active": {
          "業者自己走到已結案": 1,
        },
        "委託管理 terminated 之後的租賃代管案件／draft": {
          "業者自己走到已放棄": 1,
        },
        "委託管理 terminated 之後的租賃代管案件／move_out": {
          "業者自己走到已結案": 1,
        },
        "委託管理 terminated 之後的租賃代管案件／settling": {
          "業者自己走到已結案": 1,
        },
        "委託管理 terminated 之後的租賃代管案件／signing": {
          "業者自己走到已放棄（一般的流程走不動，靠最後手段：撤回契約書）": 1,
        },
      }
    `);
  });
});

describe('走法有牙：拿掉出口，這一格就是死路', () => {
  const EXPIRY = '委託期間經過，排程把案件轉成已到期';
  const cell: MandateCell = { type: 'mandate', kind: 'management', term: 'dated', request: 'completed', child: null };
  const without = (...names: string[]) => MANDATE_OPS.filter((o) => !names.includes(o.name));

  it('有迄日的委託管理案件：照常等期滿；拿掉期滿，靠業者終止；再拿掉，靠委託人終止；三個都拿掉就是死路', async () => {
    await seedGroup(cell.kind);
    expect(verdictOf(await walk(await build(cell)))).toBe(`等期限經過之後走到${CASE_STATE_LABELS.expired}`);
    expect(verdictOf(await walk(await build(cell), without(EXPIRY)))).toBe(`業者自己走到${CASE_STATE_LABELS.terminated}（一般的流程走不動，靠最後手段：終止委託）`);
    expect(verdictOf(await walk(await build(cell), without(EXPIRY, '終止委託')))).toBe(`等屋主之後走到${CASE_STATE_LABELS.terminated}（一般的流程走不動，靠最後手段：委託人終止委託）`);

    const dead = await walk(await build(cell), without(EXPIRY, '終止委託', '委託人終止委託'));
    expect(verdictOf(dead)).toBe('死路');
    // 剩下的操作（業者與屋主結束申請）都真的試過、都被擋：不是因為操作表空了才報死路
    expect(dead.blocked).toEqual(['業者・業者結束申請：409 not_pending', '屋主・屋主結束申請：409 not_pending']);
    expect(compareWithKnown([{ cell, label: label(cell), walk: dead }], KNOWN_DEAD_ENDS).unlisted).toHaveLength(1);
  }, 60_000);

  it('沒有迄日的委託管理案件：期滿不會發生，唯一的出口是終止；業者與委託人的終止都拿掉就是死路', async () => {
    const open: MandateCell = { ...cell, term: 'open' };
    await seedGroup(open.kind);
    const walked = await walk(await build(open));
    expect(verdictOf(walked)).toBe(`業者自己走到${CASE_STATE_LABELS.terminated}（一般的流程走不動，靠最後手段：終止委託）`);
    const dead = await walk(await build(open), without('終止委託', '委託人終止委託'));
    expect(verdictOf(dead)).toBe('死路');
    expect(dead.blocked).toContain(`期限經過・${EXPIRY}：409 not_expired`);
  }, 60_000);

  it('真的排程入口：委託期間早就過了的案件，scan-timers 的 mandate_expiry 把它轉成已到期', async () => {
    await seedGroup('management');
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER, roster: SOLE_OWNER });
    const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: OWNER, scopes: ALL_SCOPES, validUntil: '2020-01-01' });
    const registry = createTimerRegistry();
    registry.register(mandateExpiryTimer);
    const ran = await runScanTimers(registry, { today: taipeiDateOf(new Date()), limit: 100 });
    expect({ fired: ran.fired, failed: ran.failed }).toEqual({ fired: 1, failed: 0 });
    expect((await inA((tx) => tx.query<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [mandate.caseId]))).rows[0].state).toBe('expired');
  }, 60_000);
});

describe('列舉都有歸類（新增值時必須在這裡歸類）', () => {
  it('委託案件的狀態：還沒生效的在另一個檔，這個檔檢查的，或是終態', () => {
    expect([...MANDATE_BEFORE_ACTIVE, ...MANDATE_OPERATING, ...MANDATE_ENDED].sort()).toEqual([...MANAGEMENT_CASE_STATES].sort());
    expect(MANDATE_OPERATING).toEqual(['active']);
    // 委託結束的方式：終態扣掉已放棄（生效之後走不到）
    expect([...MANDATE_ENDINGS].sort()).toEqual(MANDATE_ENDED.filter((s) => s !== 'aborted').sort());
  });

  it('案件種類與申請的狀態：每一個值都在格子裡', () => {
    expect(REQUEST_STATUSES_COMPLETE).toBe(true);
    expect([...new Set(MANDATE_CELLS.map((c) => c.kind))]).toEqual([...ENTRUSTMENT_CASE_KINDS]);
    for (const kind of ENTRUSTMENT_CASE_KINDS) {
      for (const term of TERMS) {
        expect([...new Set(MANDATE_CELLS.filter((c) => c.kind === kind && c.term === term).map((c) => c.request))].sort(), `${kind}／${term}`).toEqual([...REQUEST_STATUSES].sort());
      }
    }
  });

  it('底下的租賃代管案件：還在進行的每一種狀態各一件；不會有的案件種類寫明為什麼', () => {
    expect([...CHILD_STATES, ...LEASE_ENDED].sort()).toEqual([...LEASE_CASE_STATES].sort());
    expect(CHILD_STATES).toEqual(['draft', 'signing', 'active', 'move_out', 'settling']);
    for (const kind of ENTRUSTMENT_CASE_KINDS) {
      const mine = MANDATE_CELLS.filter((c) => c.kind === kind);
      const reason = NO_MANAGED_LEASE_UNDER[kind];
      if (reason !== undefined) {
        expect(reason.trim(), kind).not.toBe('');
        expect(mine.every((c) => c.child === null), kind).toBe(true);
        continue;
      }
      for (const term of TERMS) {
        for (const request of REQUEST_STATUSES) {
          expect(mine.filter((c) => c.term === term && c.request === request).map((c) => c.child), `${kind}／${term}／申請 ${request}`).toEqual([null, ...CHILD_STATES]);
        }
      }
    }
    for (const ended of MANDATE_ENDINGS) expect(CHILD_CELLS.filter((c) => c.ended === ended).map((c) => c.child), ended).toEqual([...CHILD_STATES]);
  });
});
