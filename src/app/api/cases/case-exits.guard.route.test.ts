import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareWithKnown, lastResortsOf, verdictOf, walkToEnd, type ExitOp, type ExitWalk, type KnownDeadEnd } from '@/lib/cases/exit-walk-test-kit';
import { CASE_RULE_VARIANTS, type CaseRuleVariant } from '@/lib/cases/rule-variant';
import { LEASE_CASE_STATES, type LeaseCaseState } from '@/lib/cases';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { DATA_DIR } from '@/lib/db';
import { CERTIFICATE_STATES, type CertificateState } from '@/lib/inspection-certificates/types';
import { seedCertificateCase, type CertificateCaseVariant } from '@/lib/inspection-certificates/test-kit';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { certificateSubject, signing } from '@/lib/signing-module';
import { COMPLETED_HANDOVER_RECORD_STATES, HANDOVER_RECORD_STATES, moveOutAwaitsCertificate, type HandoverRecordState } from '@/lib/tenancy-records';
import { POST as createContract } from '../contracts/route';
import { POST as postStart } from './[id]/move-out/route';
import { POST as postReevaluate } from './[id]/move-out/reevaluate/route';
import { POST as postRelease } from './[id]/release/route';
import { POST as postCreate } from './[id]/inspections/route';
import { PATCH as patchDraft } from './[id]/inspections/[inspectionId]/route';
import { POST as postSubmit } from './[id]/inspections/[inspectionId]/submit/route';
import { POST as postNotice } from './[id]/inspections/[inspectionId]/demand-notices/route';
import { POST as postDeem } from './[id]/inspections/[inspectionId]/deem-complete/route';
import { POST as postExternal } from './[id]/inspections/[inspectionId]/external-completion/route';
import { POST as postGenerate } from './[id]/inspections/[inspectionId]/certificates/route';
import { POST as postSend } from './[id]/inspections/[inspectionId]/certificates/[certId]/send/route';
import { POST as postVoid } from './[id]/inspections/[inspectionId]/certificates/[certId]/void/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { POST as postTerminate } from './[id]/terminate/route';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';

// 守門測試（#1720）：生效之後的租賃類案件，走進去必須出得來。
//
// 稽核在 dev 05cd30b 找到的死路，都是「案件的狀態」和「子流程的狀態」的某一個組合沒有任何出口。
// 單看案件狀態機或單看點交狀態機都看不出來，所以這裡把它們相乘，每一格都真的做出來，再從那一格用真的路由走到已結案。
//
// 「走得通」：走到已結案（closed）。只讓狀態改變不算，兩格互跳也不算（走法在 src/lib/cases/exit-walk-test-kit.ts）。
// 業者的操作先試；業者走不動才換承租人、簽署人、屋主或期限經過，所以每一格的結論寫得出「業者自己走得完」或「在等誰」。
//
// 格子＝下面五個維度相乘（都取自程式的列舉，新增列舉值時自動多出格子，沒有出口就失敗）：
//   1. 規則分類：租賃自管、租賃代管、包租、轉租（CASE_RULE_VARIANTS 裡的租賃類）。
//   2. 案件狀態：生效中、退租中、結算中。
//   3. 退租點交：沒有、草稿、待承租人確認、已確認、視為完成。
//   4. 點交證明：沒有，加上 CERTIFICATE_STATES 的每一種。只有要等點交證明的分類、而且退租點交已完成時才有。
//   5. 經手資格（只有租賃代管）：正常；委託範圍不含點交、代管業別失效、沒有專任管理人員（#1693）；
//      委託已終止、已到期（換手：業者不再經手，屋主接著處理）。
//   另外，退租點交已確認、而且沒有簽署中或已完成的點交證明時，再乘上「點交證明有沒有記錄在系統外完成」。
// 每一格直接用資料庫做出來，包括正常操作走不到的組合：修正之前留下的資料也要有出口。
//
// 還沒生效的案件（草稿、簽署中）在 case-exits-signing.guard.route.test.ts；
// 委託管理與委託租賃案件在 case-exits-entrustment.guard.route.test.ts。
// 那兩支走到「生效中」就交給這裡：這裡的「生效中、沒有退租點交、經手資格正常」那一格接著走到已結案。
//
// 不存在的組合（不做）：
// - 視為完成的退租點交加上「記錄在系統外完成」：資料庫的觸發器擋下，視為完成本身就不必等點交證明。
// - 簽署中或已完成的點交證明加上「記錄在系統外完成」：路由回 certificate_signing 或不再需要，紀錄寫不進去。
// - 草稿或待確認的退租點交有點交證明：點交證明只能從已完成的點交產出（CERTIFIABLE_INSPECTION_STATES）。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-exits-guard-')) };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: async (_key: string, bytes: Uint8Array) => ({ sha256: '', byteSize: bytes.byteLength }),
    read: async () => null,
    exists: async () => false,
    delete: async () => {},
  }),
}));

let kit: RouteDb;
/** 資料庫的「今天」已經往後撥了幾天。換新的資料庫時跟著歸零。 */
let daysAhead = 0;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
async function freshDb(): Promise<void> {
  await kit.reset();
  daysAhead = 0;
  actAs(kit.orgA);
}
beforeEach(async () => {
  await freshDb();
  setMailer(createMockMailer());
});
afterEach(() => setMailer(undefined));

// --- 格子 --------------------------------------------------------------------------------------------------

/** 每一種規則分類都要歸類：租賃類在這裡，委託類在 case-exits-entrustment.guard.route.test.ts。新增分類時這裡編譯不過。 */
const VARIANT_HOME = {
  lease_self_managed: 'here',
  lease_managed: 'here',
  master_lease: 'here',
  sublease: 'here',
  management: 'entrustment',
  letting_mandate: 'entrustment',
} as const satisfies Record<CaseRuleVariant, 'here' | 'entrustment'>;
type Variant = { [K in CaseRuleVariant]: (typeof VARIANT_HOME)[K] extends 'here' ? K : never }[CaseRuleVariant];
const VARIANTS = CASE_RULE_VARIANTS.filter((v): v is Variant => VARIANT_HOME[v] === 'here');

const BEFORE_ACTIVE = ['draft', 'signing'] as const satisfies readonly LeaseCaseState[];
const ENDED = ['closed', 'aborted'] as const satisfies readonly LeaseCaseState[];
const OPERATING = LEASE_CASE_STATES.filter((s) => !(BEFORE_ACTIVE as readonly string[]).includes(s) && !(ENDED as readonly string[]).includes(s));

type RecordState = HandoverRecordState | null;
const RECORD_STATES: readonly RecordState[] = [null, ...HANDOVER_RECORD_STATES];
type CertState = CertificateState | null;
const CERT_STATES: readonly CertState[] = [null, ...CERTIFICATE_STATES];
/** 這些狀態的點交證明不能再加「記錄在系統外完成」。 */
const CERT_BLOCKS_EXTERNAL: readonly CertState[] = ['signing', 'completed'];

/** 經手資格。只有租賃代管案件有委託，其他分類只有 ok。 */
const HANDLERS = ['ok', 'scope_without_handover', 'license_lapsed', 'no_practitioner', 'mandate_terminated', 'mandate_expired'] as const;
type Handler = (typeof HANDLERS)[number];
const HANDLER_TEXT: Record<Handler, string> = {
  ok: '經手資格正常',
  scope_without_handover: '委託範圍不含點交',
  license_lapsed: '代管業別失效',
  no_practitioner: '沒有專任管理人員',
  mandate_terminated: '委託已終止',
  mandate_expired: '委託已到期',
};
/** 委託仍然有效，但這家業者已經不能代做點交（#1693）。直接改登錄資料，模擬案件進行到一半才發生的變化。 */
const DISQUALIFY_SQL: Partial<Record<Handler, string>> = {
  scope_without_handover: `UPDATE registry.request_mandate_scopes SET scopes = '["repair","rent_collection"]'::jsonb WHERE org_id = $1`,
  license_lapsed: `UPDATE registry.practice_licenses SET state = 'lapsed' WHERE kind = 'management' AND entity_id IN (SELECT id FROM registry.practice_entities WHERE org_id = $1)`,
  no_practitioner: `UPDATE registry.practitioner_employments SET state = 'lapsed', ended_on = '2026-02-01' WHERE entity_id IN (SELECT id FROM registry.practice_entities WHERE org_id = $1)`,
};
const handlersOf = (variant: Variant): readonly Handler[] => (variant === 'lease_managed' ? HANDLERS : ['ok']);

interface Cell {
  variant: Variant;
  caseState: LeaseCaseState;
  handler: Handler;
  record: RecordState;
  cert: CertState;
  /** 點交證明已記錄在系統外完成。 */
  external: boolean;
}

function cellsOf(variant: Variant, caseState: LeaseCaseState, handler: Handler): Cell[] {
  const awaits = moveOutAwaitsCertificate(variant);
  return RECORD_STATES.flatMap((record) => {
    const base = { variant, caseState, handler, record };
    const completed = record !== null && (COMPLETED_HANDOVER_RECORD_STATES as readonly string[]).includes(record);
    if (!awaits || !completed) return [{ ...base, cert: null, external: false }];
    return CERT_STATES.flatMap((cert) => {
      const plain: Cell = { ...base, cert, external: false };
      return record === 'confirmed' && !CERT_BLOCKS_EXTERNAL.includes(cert) ? [plain, { ...plain, external: true }] : [plain];
    });
  });
}

const groupLabel = (g: { variant: Variant; caseState: LeaseCaseState; handler: Handler }) => `${g.variant}／${g.caseState}${g.variant === 'lease_managed' ? `／${HANDLER_TEXT[g.handler]}` : ''}`;
const label = (c: Cell) => `${groupLabel(c)}／退租點交 ${c.record ?? '沒有'}／點交證明 ${c.cert ?? '沒有'}${c.external ? '／已記錄在系統外完成' : ''}`;

// --- 做出每一格 --------------------------------------------------------------------------------------------

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const rec = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const certCtx = (id: string, inspectionId: string, certId: string) => ({ params: Promise.resolve({ id, inspectionId, certId }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const inA = <T,>(fn: (tx: import('@/lib/pg/with-tx').OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const rowsOf = <T,>(sql: string, values: unknown[]) => inA(async (tx) => (await tx.query<T>(sql, values)).rows);
const done = () => new Response(null, { status: 200 });

const OWNER = newUlid();
const WANG = { name: '王建國', email: 'wang.jianguo@beichen.example.com' };
/** 送簽點交證明時選的專任管理人員。轉租與包租案件的業者一方要對到登錄的當事人簽署人。 */
const PRACTITIONER: Record<Variant, unknown> = {
  lease_self_managed: null,
  lease_managed: { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: null },
  sublease: { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 'ps-wang' },
  master_lease: { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 'ps-wang' },
};
const KIT_VARIANT: Record<Variant, CertificateCaseVariant> = { lease_self_managed: 'self_managed', lease_managed: 'managed', sublease: 'sublease', master_lease: 'master_lease' };

const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });
const asOwner = () => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId: OWNER, requestId: 't' });
/** 經手案件的業者。租賃代管案件的業者要有執業登錄；其餘是主辦組織的管理員。 */
const asOperator = (variant: Variant) =>
  variant === 'lease_managed' ? actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' }) : actAs(kit.orgA);

const setCaseState = (caseId: string, state: string) => rowsOf(`UPDATE org.cases SET state = $2, state_version = state_version + 1 WHERE id = $1`, [caseId, state]);

/** 資料庫的「今天」往後撥。測試專用：正式環境的函式讀系統時間。 */
const advanceDbToday = (days: number) =>
  kit.asOwner((db) =>
    db.exec(`CREATE OR REPLACE FUNCTION org.inspection_today() RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$ SELECT (now() AT TIME ZONE 'Asia/Taipei')::date + ${days} $$`),
  );
const dbDay = async (days: number) => (await rowsOf<{ d: string }>(`SELECT to_char(org.inspection_today() + $1::int, 'YYYY-MM-DD') AS d`, [days]))[0].d;

interface Built extends Cell {
  caseId: string;
  lessee: string;
  /** 記了催告、期限還沒過：等期限經過。值是記催告那天的 daysAhead。 */
  noticedAt: number | null;
}

/** 租賃代管案件：業者備好、一份委託生效（範圍含點交），業者在受託的單位上建案件，再推到退租中。 */
async function seedManagedCase(): Promise<{ caseId: string; contractId: string }> {
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-wang@example.com', '王先生')`, [OWNER]));
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER });
  await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: OWNER, scopes: ['handover'] });
  asOperator('lease_managed');
  const res = await createContract(jsonReq('POST', { case_kind: 'lease', property_id: granted.propertyId }));
  expect(res.status).toBe(201);
  const { id: contractId, case_id: caseId } = (await json(res)).data as { id: string; case_id: string };
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [caseId]);
    await db.query(
      `UPDATE org.contracts SET status = 'completed', fields = fields || '{"equipmentAnnex":[{"movableId":"01MVB0000000000000BHVEJFKE","provider":"host","name":"冷氣","quantity":1,"repair":"landlord","note":""}]}'::jsonb WHERE id = $1`,
      [contractId],
    );
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  return { caseId, contractId };
}

const currentRecordId = async (caseId: string) =>
  (await rowsOf<{ id: string }>(`SELECT id FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_out' AND state <> 'withdrawn' ORDER BY created_at DESC, id DESC LIMIT 1`, [caseId]))[0]?.id ?? null;
/** 這件案件最新的一張退租點交證明。 */
const certOf = async (caseId: string) =>
  (await rowsOf<{ id: string; state: string }>(`SELECT id, state FROM org.inspection_certificates WHERE case_id = $1 AND kind = 'move_out' ORDER BY created_at DESC, id DESC LIMIT 1`, [caseId]))[0] ?? null;

/** 租賃代管案件掛在哪一件委託管理案件底下。其他分類沒有，回 null。 */
const mandateOf = async (caseId: string) =>
  (await rowsOf<{ id: string; state: string }>(`SELECT m.id, m.state FROM org.case_links l JOIN org.cases m ON m.id = l.prerequisite_case_id WHERE l.case_id = $1 AND l.kind = 'managed_under'`, [caseId]))[0] ?? null;

/** 讓簽署中的點交證明全員簽完：每位簽署人各一次 signed，再一次 completed。這是簽署模組收到的事件，不經過業者的權限。 */
async function signAll(certId: string): Promise<void> {
  const subject = certificateSubject(certId);
  const total = (await signing.getProgress(subject))!.signers.length;
  for (let i = 0; i < total; i++) await signing.simulateEvent(subject, 'signed');
  await signing.simulateEvent(subject, 'completed');
}

/** 把一格做出來。先在退租中、資格正常的情況下走到需要的點交與證明狀態，最後才改經手資格與案件狀態：正常操作走不到的組合也做得出來。 */
async function build(cell: Cell): Promise<Built> {
  const { variant } = cell;
  const hasRecord = cell.record !== null;
  const seed = await seedCertificateCase(kit, {
    variant: KIT_VARIANT[variant],
    state: 'move_out',
    recordKind: hasRecord ? 'move_out' : 'move_in',
    record: !hasRecord || cell.record === 'confirmed' ? 'confirmed' : cell.record === 'draft' ? 'draft' : 'pending',
    landlord: variant === 'sublease' ? WANG : undefined,
    ...(variant === 'master_lease' ? { tenant: WANG, lessees: [WANG] } : {}),
    ...(variant === 'lease_managed' ? { existing: await seedManagedCase() } : {}),
  });
  const { caseId } = seed;
  const lessee = Object.values(seed.lessees)[0];
  asOperator(variant);
  if (cell.record === 'deemed_completed') {
    expect((await postNotice(jsonReq('POST', { noticedOn: await dbDay(0), deadlineOn: await dbDay(1), method: 'registered_letter', content: '請於期限內會同點交' }), rec(caseId, seed.recordId))).status).toBe(201);
    daysAhead += 2;
    await advanceDbToday(daysAhead);
    expect((await postDeem(jsonReq('POST'), rec(caseId, seed.recordId))).status).toBe(200);
    // 視為完成會把案件推進結算中；先拉回退租中，後面產出證明要在退租中做
    await setCaseState(caseId, 'move_out');
  }
  if (cell.cert !== null) {
    const generated = await postGenerate(jsonReq('POST'), rec(caseId, seed.recordId));
    expect(generated.status).toBe(201);
    const certId = (await json(generated)).data.id as string;
    if (cell.cert === 'lapsed') expect((await postVoid(jsonReq('POST'), certCtx(caseId, seed.recordId, certId))).status).toBe(200);
    if (cell.cert === 'signing' || cell.cert === 'completed') expect((await postSend(jsonReq('POST', { practitioner: PRACTITIONER[variant] }), certCtx(caseId, seed.recordId, certId))).status).toBe(200);
    if (cell.cert === 'completed') await signAll(certId);
    expect((await certOf(caseId))?.state).toBe(cell.cert);
  }
  if (cell.external) {
    // 直接寫入紀錄：走 API 的話案件會立刻進結算中。這一格要的是「紀錄存在、案件卻沒有推進」
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) =>
      tx.query(
        `INSERT INTO org.inspection_external_completions (id, org_id, case_id, inspection_id, completed_on, note, recorded_by_party_id) VALUES ($1, $2, $3, $4, (now() AT TIME ZONE 'Asia/Taipei')::date, '專任管理人員已在紙本簽章', $5)`,
        [newUlid(), kit.orgA, caseId, seed.recordId, TEST_PARTY_ID],
      ),
    );
  }
  const disqualify = DISQUALIFY_SQL[cell.handler];
  if (disqualify) expect(await kit.asOwner(async (db) => (await db.query(`${disqualify} RETURNING 1`, [kit.orgA])).rows.length)).toBeGreaterThan(0);
  if (cell.handler === 'mandate_terminated' || cell.handler === 'mandate_expired') {
    const mandate = await mandateOf(caseId);
    expect(mandate?.state).toBe('active');
    await setCaseState(mandate!.id, cell.handler === 'mandate_terminated' ? 'terminated' : 'expired');
  }
  await setCaseState(caseId, cell.caseState);
  asOperator(variant);
  return { ...cell, caseId, lessee, noticedAt: null };
}

// --- 出口 --------------------------------------------------------------------------------------------------

async function snapshot(b: Built): Promise<string> {
  const caseState = (await rowsOf<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [b.caseId]))[0].state;
  // 撤回的那一筆不算：撤回之後可以建新的退租點交
  const record =
    (await rowsOf<{ state: string }>(`SELECT state FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_out' AND state <> 'withdrawn' ORDER BY created_at DESC, id DESC LIMIT 1`, [b.caseId]))[0]?.state ?? '沒有';
  const external = (await rowsOf(`SELECT 1 FROM org.inspection_external_completions WHERE case_id = $1`, [b.caseId])).length > 0;
  const notices = (await rowsOf(`SELECT 1 FROM org.inspection_demand_notices WHERE case_id = $1`, [b.caseId])).length;
  const overdue = b.noticedAt !== null && daysAhead > b.noticedAt;
  const mandate = await mandateOf(b.caseId);
  return `案件 ${caseState}／退租點交 ${record}／點交證明 ${(await certOf(b.caseId))?.state ?? '沒有'}${external ? '／已記錄在系統外完成' : ''}${notices > 0 ? `／催告 ${notices} 次${overdue ? '，期限已過' : ''}` : ''}${mandate ? `／委託 ${mandate.state}` : ''}`;
}
const endOf = (snap: string) => (snap.startsWith('案件 closed／') ? '已結案' : null);

const MOVE_OUT_FILLED = { inspectedOn: '2027-11-29', meters: { electricity: 1500, gas: 70, water: null }, rows: [{ rowNo: 0, condition: '正常' }] };
/** 草稿選的設備已經不在這個單位（送出回 current_unavailable，訊息要使用者重新選）：改成「不在單位內」。 */
const MOVE_OUT_RESELECTED = { rows: [{ rowNo: 0, currentMovableId: null }] };
const codeOf = async (res: Response) => ((await res.clone().json().catch(() => ({}))) as { code?: string }).code;
const TERMINATE = { reason: '業者不再經手這個物件' };
/** 終止這件租賃代管案件掛著的委託。沒有委託（其他分類）時不適用。 */
const terminateMandate = async (b: Built) => {
  const mandate = await mandateOf(b.caseId);
  return mandate ? postTerminate(jsonReq('POST', TERMINATE), ids(mandate.id)) : null;
};

/** 對現在的退租點交做一件事；沒有退租點交時不適用。 */
const onRecord = (run: (b: Built, recordId: string) => Promise<Response | null>) => async (b: Built) => {
  const recordId = await currentRecordId(b.caseId);
  return recordId === null ? null : run(b, recordId);
};
/** 對指定狀態的點交證明做一件事；最新的證明不是那個狀態時不適用。 */
const onCert = (state: CertificateState, run: (b: Built, recordId: string, certId: string) => Promise<Response | null>) =>
  onRecord(async (b, recordId) => {
    const cert = await certOf(b.caseId);
    return cert?.state === state ? run(b, recordId, cert.id) : null;
  });
/** 換一個人做，做完換回業者。 */
const as = (who: (b: Built) => void, run: (b: Built) => Promise<Response | null>) => async (b: Built) => {
  who(b);
  try {
    return await run(b);
  } finally {
    asOperator(b.variant);
  }
};
const SETTLED = { settledOn: '2026-01-15', note: '已在系統外結清' };

/**
 * 使用者能做的、往結束方向的操作。倒退的操作（取消退租）不放：它讓狀態改變，卻離結案更遠。
 * 業者的操作照「離結案最近的先試」排。
 */
const OPS: ReadonlyArray<ExitOp<Built>> = [
  { name: '記錄系統外結算並結案', actor: 'operator', run: (b) => postSettlement(jsonReq('POST', SETTLED), ids(b.caseId)) },
  { name: '重新檢查', actor: 'operator', run: (b) => postReevaluate(jsonReq('POST'), ids(b.caseId)) },
  { name: '發起退租', actor: 'operator', run: (b) => postStart(jsonReq('POST'), ids(b.caseId)) },
  { name: '建立退租點交', actor: 'operator', run: async (b) => ((await currentRecordId(b.caseId)) === null ? postCreate(jsonReq('POST', { kind: 'move_out' }), ids(b.caseId)) : null) },
  {
    name: '填寫並送出退租點交',
    actor: 'operator',
    run: onRecord(async (b, recordId) => {
      const filled = await patchDraft(jsonReq('PATCH', MOVE_OUT_FILLED), rec(b.caseId, recordId));
      if (filled.status >= 400) return filled;
      const sent = await postSubmit(jsonReq('POST'), rec(b.caseId, recordId));
      if (sent.status !== 409 || (await codeOf(sent)) !== 'current_unavailable') return sent;
      const reselected = await patchDraft(jsonReq('PATCH', MOVE_OUT_RESELECTED), rec(b.caseId, recordId));
      return reselected.status >= 400 ? reselected : postSubmit(jsonReq('POST'), rec(b.caseId, recordId));
    }),
  },
  {
    name: '記錄點交證明在系統外完成',
    actor: 'operator',
    run: onRecord(async (b, recordId) => postExternal(jsonReq('POST', { completedOn: await dbDay(-daysAhead), note: '專任管理人員已在紙本簽章' }), rec(b.caseId, recordId))),
  },
  { name: '撤回簽署中的點交證明', actor: 'operator', run: onCert('signing', (b, recordId, certId) => postVoid(jsonReq('POST'), certCtx(b.caseId, recordId, certId))) },
  { name: '標記視為完成', actor: 'operator', run: onRecord((b, recordId) => postDeem(jsonReq('POST'), rec(b.caseId, recordId))) },
  {
    name: '記催告',
    actor: 'operator',
    run: onRecord(async (b, recordId) => {
      if (b.noticedAt !== null) return null;
      const res = await postNotice(jsonReq('POST', { noticedOn: await dbDay(0), deadlineOn: await dbDay(1), method: 'registered_letter', content: '請於期限內會同點交' }), rec(b.caseId, recordId));
      if (res.status < 400) b.noticedAt = daysAhead;
      return res;
    }),
  },
  { name: '結束此案件（主辦組織）', actor: 'operator', run: (b) => postRelease(jsonReq('POST'), ids(b.caseId)) },
  // 最後手段：業者不能再代做（#1693）時，終止委託，案件改由「結束此案件」收尾（MIL-246）。退租流程沒有走完
  { name: '業者終止委託', actor: 'operator', run: terminateMandate, lastResort: true },
  {
    name: '催告期限經過',
    actor: 'time',
    run: async (b) => {
      if (b.noticedAt === null || daysAhead > b.noticedAt) return null;
      daysAhead += 2;
      await advanceDbToday(daysAhead);
      return done();
    },
  },
  { name: '承租人確認退租點交', actor: 'tenant', run: as((b) => asTenant(b.lessee), onRecord((b, recordId) => tenantConfirm(jsonReq('POST'), rec(b.caseId, recordId)))) },
  {
    name: '簽署人簽完點交證明',
    actor: 'signer',
    run: onCert('signing', async (_b, _recordId, certId) => {
      await signAll(certId);
      return done();
    }),
  },
  { name: '屋主結束此案件', actor: 'owner', run: as(asOwner, (b) => (b.variant === 'lease_managed' ? postRelease(jsonReq('POST'), ids(b.caseId)) : Promise.resolve(null))) },
  { name: '屋主終止委託', actor: 'owner', run: as(asOwner, terminateMandate), lastResort: true },
  { name: '屋主記錄系統外結算並結案', actor: 'owner', run: as(asOwner, (b) => (b.variant === 'lease_managed' ? postSettlement(jsonReq('POST', SETTLED), ids(b.caseId)) : Promise.resolve(null))) },
];

const walk = (b: Built, ops: ReadonlyArray<ExitOp<Built>> = OPS) => walkToEnd({ subject: b, ops, snapshot, endOf });

/** 已知還沒修的死路。每一筆要有議題編號；修好之後這裡的登記會讓測試失敗，提醒把它拿掉。 */
const KNOWN_DEAD_ENDS: ReadonlyArray<KnownDeadEnd<Cell>> = [];

// --- 測試 --------------------------------------------------------------------------------------------------

describe('列舉的格子涵蓋全部的狀態（新增狀態時必須在這裡歸類）', () => {
  it('規則分類：租賃類的四種在這裡', () => {
    expect(VARIANTS).toEqual(['lease_self_managed', 'lease_managed', 'master_lease', 'sublease']);
  });

  it('租賃類案件的每一個狀態，不是還沒生效、已經結束，就是這裡要檢查的', () => {
    expect([...BEFORE_ACTIVE, ...OPERATING, ...ENDED].sort()).toEqual([...LEASE_CASE_STATES].sort());
    expect(OPERATING).toEqual(['active', 'move_out', 'settling']);
  });

  it('退租點交與點交證明的每一個狀態都在格子裡', () => {
    expect(RECORD_STATES).toEqual([null, 'draft', 'pending_lessee_confirmation', 'confirmed', 'deemed_completed']);
    expect(CERT_STATES).toEqual([null, 'generated', 'signing', 'completed', 'lapsed']);
    const cells = cellsOf('sublease', 'move_out', 'ok');
    expect(new Set(cells.map((c) => c.record))).toEqual(new Set(RECORD_STATES));
    expect(new Set(cells.map((c) => c.cert))).toEqual(new Set(CERT_STATES));
    expect(cells).toHaveLength(16);
    expect(cellsOf('lease_self_managed', 'move_out', 'ok')).toHaveLength(5);
  });
});

const results: Array<{ cell: Cell; label: string; walk: ExitWalk }> = [];
const groups = VARIANTS.flatMap((variant) => OPERATING.flatMap((caseState) => handlersOf(variant).map((handler) => ({ variant, caseState, handler, name: groupLabel({ variant, caseState, handler }) }))));

describe('每一格都走得到已結案（#1720）', () => {
  it.each(groups)(
    '$name',
    async (group) => {
      for (const cell of cellsOf(group.variant, group.caseState, group.handler)) {
        // 租賃代管的佈置用固定的屋主與登錄資料，而且資格失效是整個組織的事：每一格換新的資料庫
        if (group.variant === 'lease_managed') await freshDb();
        results.push({ cell, label: label(cell), walk: await walk(await build(cell)) });
      }
    },
    300_000,
  );

  it('沒有登記以外的死路；登記過的死路還是死路', () => {
    expect(results).toHaveLength(groups.reduce((n, g) => n + cellsOf(g.variant, g.caseState, g.handler).length, 0));
    const { unlisted, stale } = compareWithKnown(results, KNOWN_DEAD_ENDS);
    expect(unlisted, `這些格子沒有出口：\n  ${unlisted.join('\n  ')}`).toEqual([]);
    expect(stale, `這些格子已經走得通，請從已知清單拿掉：\n  ${stale.join('\n  ')}`).toEqual([]);
  });

  it('經手資格正常的格子照一般的流程走完，不靠終止委託', () => {
    const forced = results.filter((r) => r.cell.handler === 'ok' && lastResortsOf(r.walk).length > 0).map((r) => `${r.label}：${r.walk.path.map((p) => p.op).join(' → ')}`);
    expect(forced, `這些格子只能靠最後手段：\n  ${forced.join('\n  ')}`).toEqual([]);
  });

  it('每一組的結論分布：業者自己走得完、在等誰', () => {
    const tally: Record<string, Record<string, number>> = {};
    for (const r of results) {
      const row = (tally[groupLabel(r.cell)] ??= {});
      const verdict = verdictOf(r.walk);
      row[verdict] = (row[verdict] ?? 0) + 1;
    }
    expect(tally).toMatchInlineSnapshot(`
      {
        "lease_managed／active／代管業別失效": {
          "業者自己走到已結案（一般的流程走不動，靠最後手段：業者終止委託）": 14,
          "等簽署人之後走到已結案（一般的流程走不動，靠最後手段：業者終止委託）": 2,
        },
        "lease_managed／active／委託已到期": {
          "業者自己走到已結案": 16,
        },
        "lease_managed／active／委託已終止": {
          "業者自己走到已結案": 16,
        },
        "lease_managed／active／委託範圍不含點交": {
          "業者自己走到已結案（一般的流程走不動，靠最後手段：業者終止委託）": 14,
          "等簽署人之後走到已結案（一般的流程走不動，靠最後手段：業者終止委託）": 2,
        },
        "lease_managed／active／沒有專任管理人員": {
          "業者自己走到已結案（一般的流程走不動，靠最後手段：業者終止委託）": 14,
          "等簽署人之後走到已結案（一般的流程走不動，靠最後手段：業者終止委託）": 2,
        },
        "lease_managed／active／經手資格正常": {
          "業者自己走到已結案": 13,
          "等期限經過之後走到已結案": 3,
        },
        "lease_managed／move_out／代管業別失效": {
          "業者自己走到已結案": 3,
          "業者自己走到已結案（一般的流程走不動，靠最後手段：業者終止委託）": 10,
          "等承租人之後走到已結案": 1,
          "等簽署人之後走到已結案": 2,
        },
        "lease_managed／move_out／委託已到期": {
          "業者自己走到已結案": 16,
        },
        "lease_managed／move_out／委託已終止": {
          "業者自己走到已結案": 16,
        },
        "lease_managed／move_out／委託範圍不含點交": {
          "業者自己走到已結案": 3,
          "業者自己走到已結案（一般的流程走不動，靠最後手段：業者終止委託）": 10,
          "等承租人之後走到已結案": 1,
          "等簽署人之後走到已結案": 2,
        },
        "lease_managed／move_out／沒有專任管理人員": {
          "業者自己走到已結案": 3,
          "業者自己走到已結案（一般的流程走不動，靠最後手段：業者終止委託）": 10,
          "等承租人之後走到已結案": 1,
          "等簽署人之後走到已結案": 2,
        },
        "lease_managed／move_out／經手資格正常": {
          "業者自己走到已結案": 13,
          "等期限經過之後走到已結案": 3,
        },
        "lease_managed／settling／代管業別失效": {
          "業者自己走到已結案": 16,
        },
        "lease_managed／settling／委託已到期": {
          "業者自己走到已結案": 16,
        },
        "lease_managed／settling／委託已終止": {
          "業者自己走到已結案": 16,
        },
        "lease_managed／settling／委託範圍不含點交": {
          "業者自己走到已結案": 16,
        },
        "lease_managed／settling／沒有專任管理人員": {
          "業者自己走到已結案": 16,
        },
        "lease_managed／settling／經手資格正常": {
          "業者自己走到已結案": 16,
        },
        "lease_self_managed／active": {
          "業者自己走到已結案": 2,
          "等期限經過之後走到已結案": 3,
        },
        "lease_self_managed／move_out": {
          "業者自己走到已結案": 2,
          "等期限經過之後走到已結案": 3,
        },
        "lease_self_managed／settling": {
          "業者自己走到已結案": 5,
        },
        "master_lease／active": {
          "業者自己走到已結案": 13,
          "等期限經過之後走到已結案": 3,
        },
        "master_lease／move_out": {
          "業者自己走到已結案": 13,
          "等期限經過之後走到已結案": 3,
        },
        "master_lease／settling": {
          "業者自己走到已結案": 16,
        },
        "sublease／active": {
          "業者自己走到已結案": 13,
          "等期限經過之後走到已結案": 3,
        },
        "sublease／move_out": {
          "業者自己走到已結案": 13,
          "等期限經過之後走到已結案": 3,
        },
        "sublease／settling": {
          "業者自己走到已結案": 16,
        },
      }
    `);
  });
});

describe('走法有牙：拿掉出口就報死路', () => {
  it('稽核找到的死路（退租中、退租點交已完成、前提早就成立）：第一步是重新檢查；拿掉它就沒有出口', async () => {
    const cells: Cell[] = [
      { variant: 'lease_self_managed', caseState: 'move_out', handler: 'ok', record: 'confirmed', cert: null, external: false },
      { variant: 'lease_self_managed', caseState: 'move_out', handler: 'ok', record: 'deemed_completed', cert: null, external: false },
      { variant: 'sublease', caseState: 'move_out', handler: 'ok', record: 'confirmed', cert: null, external: true },
      { variant: 'master_lease', caseState: 'move_out', handler: 'ok', record: 'confirmed', cert: 'completed', external: false },
    ];
    for (const cell of cells) {
      const fixed = await walk(await build(cell));
      expect({ end: fixed.end, first: fixed.path[0]?.op }, label(cell)).toEqual({ end: '已結案', first: '重新檢查' });
      const without = await walk(
        await build(cell),
        OPS.filter((op) => op.name !== '重新檢查'),
      );
      expect(without.end, `${label(cell)}（沒有重新檢查）：${without.path.map((p) => p.op).join(' → ')}`).toBeNull();
    }
  }, 120_000);
});
