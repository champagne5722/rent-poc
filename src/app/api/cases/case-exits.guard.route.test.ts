import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { LEASE_CASE_STATES, type LeaseCaseState } from '@/lib/cases';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { HANDOVER_RECORD_STATES, type HandoverRecordState } from '@/lib/tenancy-records';
import { POST as postStart } from './[id]/move-out/route';
import { POST as postCancel } from './[id]/move-out/cancel/route';
import { POST as postReevaluate } from './[id]/move-out/reevaluate/route';
import { POST as postCreate } from './[id]/inspections/route';
import { PATCH as patchDraft } from './[id]/inspections/[inspectionId]/route';
import { POST as postSubmit } from './[id]/inspections/[inspectionId]/submit/route';
import { POST as postNotice } from './[id]/inspections/[inspectionId]/demand-notices/route';
import { POST as postDeem } from './[id]/inspections/[inspectionId]/deem-complete/route';
import { POST as postExternal } from './[id]/inspections/[inspectionId]/external-completion/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';

// 守門測試（#1720）：案件走進去必須出得來。
//
// 稽核在 dev 05cd30b 找到的死路，都是「案件的狀態」和「子流程的狀態」的某一個組合沒有任何出口：
// 退租點交在生效中被確認之後再發起退租，案件在退租中、退租點交已確認，十個操作全部被擋。
// 單看案件狀態機或單看點交狀態機都看不出來，所以這裡把兩邊的狀態相乘，每一格都真的做出來，
// 再逐一試使用者能做的操作：至少要有一個成功，而且讓那一格的狀態改變。
//
// 範圍：租賃類案件（租賃自管、轉租、包租）啟用之後的狀態，乘上退租點交的每一個狀態，
// 要等點交證明的種類再乘上「點交證明有沒有記錄在系統外完成」。
// 格子用程式的列舉相乘（LEASE_CASE_STATES、HANDOVER_RECORD_STATES）：新增狀態時這裡自動多出格子，沒有出口就失敗。
// 每一格直接用資料庫做出來，包括正常操作走不到的組合：修正之前留下的資料也要有出口。
//
// 沒有涵蓋，另有測試：
// - 簽署中的案件與附件二（case-document-signing-actions.route.test.ts 的「紙本簽署的附件二不能單獨撤回」）。
// - 租賃代管案件：出口和轉租相同（同樣等點交證明），差別只在委託範圍的權限，由 case-inspection-certificates-managed.route.test.ts 驗。
// - 線上簽完的點交證明卡住的案件：推進的判斷和「記錄在系統外完成」走同一個函式，出口相同，
//   由 case-inspection-certificates.route.test.ts 的「證明已全員完成、案件卻沒有推進」驗。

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
/** 資料庫的「今天」已經往後撥了幾天。每個測試換新的資料庫，所以跟著歸零。 */
let daysAhead = 0;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  daysAhead = 0;
  actAs(kit.orgA);
  setMailer(createMockMailer());
});
afterEach(() => setMailer(undefined));

// --- 格子 --------------------------------------------------------------------------------------------------

/** 案件還沒啟用：沒有承租人入住，退租點交不存在。這一段的子流程是合約與案件文件的簽署。 */
const BEFORE_ACTIVE = ['draft', 'signing'] as const satisfies readonly LeaseCaseState[];
/** 已經結束：沒有下一步。 */
const ENDED = ['closed', 'aborted'] as const satisfies readonly LeaseCaseState[];
/** 啟用之後、結束之前：這裡要檢查的狀態。 */
const OPERATING = LEASE_CASE_STATES.filter((s) => !(BEFORE_ACTIVE as readonly string[]).includes(s) && !(ENDED as readonly string[]).includes(s));

type Variant = 'self' | 'sublease' | 'master_lease';
const VARIANTS: readonly Variant[] = ['self', 'sublease', 'master_lease'];
/** 要等點交證明才能進結算中的種類（moveOutAwaitsCertificate）。 */
const AWAITS_CERTIFICATE: readonly Variant[] = ['sublease', 'master_lease'];

type RecordState = HandoverRecordState | null;
const RECORD_STATES: readonly RecordState[] = [null, ...HANDOVER_RECORD_STATES];
/**
 * 能記錄點交證明在系統外完成的點交狀態：只有已確認。視為完成的點交不能記（資料庫的觸發器擋下），那個組合不存在；
 * 視為完成本身就能讓任何種類的案件進結算中，不必等點交證明。
 */
const EXTERNAL_RECORDABLE: readonly RecordState[] = ['confirmed'];

interface Cell {
  variant: Variant;
  caseState: LeaseCaseState;
  record: RecordState;
  /** 點交證明已記錄在系統外完成。 */
  external: boolean;
}

function cellsOf(variant: Variant, caseState: LeaseCaseState): Cell[] {
  return RECORD_STATES.flatMap((record) => {
    const plain: Cell = { variant, caseState, record, external: false };
    return AWAITS_CERTIFICATE.includes(variant) && EXTERNAL_RECORDABLE.includes(record) ? [plain, { ...plain, external: true }] : [plain];
  });
}

const label = (c: Cell) => `${c.variant}／案件 ${c.caseState}／退租點交 ${c.record ?? '沒有'}${c.external ? '／點交證明記錄在系統外完成' : ''}`;

// --- 做出每一格 --------------------------------------------------------------------------------------------

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PAST = new Date('2026-01-01T00:00:00.000Z');
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const rec = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const inA = <T,>(fn: (tx: import('@/lib/pg/with-tx').OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });
const asOrg = () => actAs(kit.orgA);

const ANNEX = [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }];
const MOVE_OUT_FILLED = { inspectedOn: '2027-11-29', meters: { electricity: 1500, gas: 70, water: null }, rows: [{ rowNo: 0, condition: '正常' }] };

const CASE_COLUMNS: Record<Variant, string> = {
  self: `'lease', 'self_managed'`,
  sublease: `'sublease', NULL`,
  master_lease: `'master_lease', NULL`,
};

async function seedActiveCase(variant: Variant): Promise<{ caseId: string; lessee: string }> {
  const caseId = newUlid();
  let lessee = '';
  await inA(async (tx) => {
    await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, business_type, state, title) VALUES ($1, $2, ${CASE_COLUMNS[variant]}, 'active', '守門測試案件')`, [caseId, kit.orgA]);
    const contractId = newUlid();
    await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, 'completed', $4::jsonb)`, [contractId, kit.orgA, caseId, JSON.stringify({ equipmentAnnex: ANNEX })]);
    await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
    await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, PAST);
    lessee = await findOrCreateParty(tx, `lessee-${caseId.toLowerCase()}@example.com`, '承租人');
    await insertCaseMember(tx, caseId, { partyId: lessee, relation: 'lessee' }, PAST);
  });
  return { caseId, lessee };
}

const setCaseState = (caseId: string, state: LeaseCaseState) => inA((tx) => tx.query(`UPDATE org.cases SET state = $2 WHERE id = $1`, [caseId, state]));

/** 資料庫的「今天」往後撥。測試專用：正式環境的函式讀系統時間。 */
const advanceDbToday = (days: number) =>
  kit.asOwner((db) =>
    db.exec(`CREATE OR REPLACE FUNCTION org.inspection_today() RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$ SELECT (now() AT TIME ZONE 'Asia/Taipei')::date + ${days} $$`),
  );
const dbDay = (days: number) => inA(async (tx) => (await tx.query<{ d: string }>(`SELECT to_char(org.inspection_today() + $1::int, 'YYYY-MM-DD') AS d`, [days])).rows[0].d);

interface Built extends Cell {
  caseId: string;
  lessee: string;
  recordId: string | null;
}

/** 把一格做出來。先走到需要的點交狀態，最後直接把案件設成這一格的狀態：正常操作走不到的組合也做得出來。 */
async function build(cell: Cell): Promise<Built> {
  const { caseId, lessee } = await seedActiveCase(cell.variant);
  let recordId: string | null = null;
  if (cell.record !== null) {
    expect((await postStart(jsonReq('POST'), ids(caseId))).status).toBe(200);
    const created = await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId));
    expect(created.status).toBe(201);
    recordId = (await json(created)).data.record.id as string;
    expect((await patchDraft(jsonReq('PATCH', MOVE_OUT_FILLED), rec(caseId, recordId))).status).toBe(200);
    if (cell.record !== 'draft') expect((await postSubmit(jsonReq('POST'), rec(caseId, recordId))).status).toBe(200);
    if (cell.record === 'confirmed') {
      // 直接寫入確認：走 API 的話租賃自管會立刻進結算中
      await withTx({ kind: 'org', orgId: kit.orgA, partyId: lessee }, (tx) =>
        tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation, confirmed_at, method) VALUES ($1, $2, $3, $4, $5, 'lessee', now(), 'link')`, [newUlid(), kit.orgA, caseId, recordId, lessee]),
      );
      await inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [recordId]));
    }
    if (cell.record === 'deemed_completed') {
      expect((await postNotice(jsonReq('POST', { noticedOn: await dbDay(0), deadlineOn: await dbDay(1), method: 'registered_letter', content: '請於期限內會同點交' }), rec(caseId, recordId))).status).toBe(201);
      daysAhead += 2;
      await advanceDbToday(daysAhead);
      expect((await postDeem(jsonReq('POST'), rec(caseId, recordId))).status).toBe(200);
    }
    if (cell.external) {
      // 直接寫入紀錄：走 API 的話案件會立刻進結算中。這一格要的是「紀錄存在、案件卻沒有推進」
      await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) =>
        tx.query(`INSERT INTO org.inspection_external_completions (id, org_id, case_id, inspection_id, completed_on, note, recorded_by_party_id) VALUES ($1, $2, $3, $4, (now() AT TIME ZONE 'Asia/Taipei')::date, '專任管理人員已在紙本簽章', $5)`, [newUlid(), kit.orgA, caseId, recordId, TEST_PARTY_ID]),
      );
    }
  }
  await setCaseState(caseId, cell.caseState);
  asOrg();
  return { ...cell, caseId, lessee, recordId };
}

// --- 出口 --------------------------------------------------------------------------------------------------

interface Snapshot {
  caseState: string;
  record: string | null;
  external: boolean;
}

async function snapshot(b: Built): Promise<Snapshot> {
  return inA(async (tx) => ({
    caseState: (await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [b.caseId])).rows[0].state,
    // 撤回的那一筆不算：撤回之後可以建新的退租點交
    record: (await tx.query<{ state: string }>(`SELECT state FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_out' AND state <> 'withdrawn'`, [b.caseId])).rows[0]?.state ?? null,
    external: (await tx.query(`SELECT 1 FROM org.inspection_external_completions WHERE case_id = $1`, [b.caseId])).rows.length > 0,
  }));
}

/** 使用者能做的操作。回 null 代表這一格不適用（例如沒有退租點交時不能確認）。 */
const EXITS: ReadonlyArray<{ name: string; run: (b: Built) => Promise<Response | null> }> = [
  { name: '發起退租', run: (b) => postStart(jsonReq('POST'), ids(b.caseId)) },
  { name: '建立退租點交', run: (b) => (b.recordId === null ? postCreate(jsonReq('POST', { kind: 'move_out' }), ids(b.caseId)) : Promise.resolve(null)) },
  { name: '送出退租點交', run: (b) => (b.recordId === null ? Promise.resolve(null) : postSubmit(jsonReq('POST'), rec(b.caseId, b.recordId))) },
  {
    name: '承租人確認退租點交',
    run: async (b) => {
      if (b.recordId === null) return null;
      asTenant(b.lessee);
      try {
        return await tenantConfirm(jsonReq('POST'), rec(b.caseId, b.recordId));
      } finally {
        asOrg();
      }
    },
  },
  {
    name: '記錄點交證明在系統外完成',
    run: async (b) => (b.recordId === null ? null : postExternal(jsonReq('POST', { completedOn: await dbDay(-daysAhead), note: '專任管理人員已在紙本簽章' }), rec(b.caseId, b.recordId))),
  },
  { name: '重新檢查並進結算中', run: (b) => postReevaluate(jsonReq('POST'), ids(b.caseId)) },
  { name: '記錄系統外結算並結案', run: (b) => postSettlement(jsonReq('POST', { settledOn: '2026-01-15', note: '已在系統外結清' }), ids(b.caseId)) },
  { name: '取消退租', run: (b) => postCancel(jsonReq('POST'), ids(b.caseId)) },
];

/** 逐一試每個操作。回第一個成功而且讓這一格的狀態改變的操作名稱；全部被擋回 null 與每個操作的結果。 */
async function firstWorkingExit(b: Built): Promise<{ exit: string | null; tried: string[] }> {
  const before = await snapshot(b);
  const tried: string[] = [];
  for (const { name, run } of EXITS) {
    const res = await run(b);
    if (res === null) continue;
    const body: { code?: string } = res.status >= 400 ? await json(res).catch(() => ({})) : {};
    tried.push(`${name}：${res.status}${body.code ? ` ${body.code}` : ''}`);
    if (res.status >= 400) continue;
    const after = await snapshot(b);
    if (JSON.stringify(after) !== JSON.stringify(before)) return { exit: name, tried };
  }
  return { exit: null, tried };
}

describe('列舉的格子涵蓋全部的案件狀態（新增狀態時必須在這裡歸類）', () => {
  it('租賃類案件的每一個狀態，不是還沒啟用、已經結束，就是這裡要檢查的', () => {
    expect([...BEFORE_ACTIVE, ...OPERATING, ...ENDED].sort()).toEqual([...LEASE_CASE_STATES].sort());
    expect(OPERATING).toEqual(['active', 'move_out', 'settling']);
  });

  it('退租點交的每一個狀態都在格子裡', () => {
    expect(RECORD_STATES).toEqual([null, 'draft', 'pending_lessee_confirmation', 'confirmed', 'deemed_completed']);
  });
});

describe('每一格至少有一個走得通的出口（#1720）', () => {
  const groups = VARIANTS.flatMap((variant) => OPERATING.map((caseState) => ({ variant, caseState })));

  it.each(groups)('$variant／案件 $caseState：退租點交的每一個狀態都出得去', async ({ variant, caseState }) => {
    const stuck: string[] = [];
    const exits: Record<string, string> = {};
    for (const cell of cellsOf(variant, caseState)) {
      const { exit, tried } = await firstWorkingExit(await build(cell));
      if (exit === null) stuck.push(`${label(cell)}\n    ${tried.join('\n    ')}`);
      else exits[label(cell)] = exit;
    }
    expect(stuck, `這些組合沒有任何出口：\n  ${stuck.join('\n  ')}`).toEqual([]);
    expect(Object.keys(exits)).toHaveLength(cellsOf(variant, caseState).length);
  }, 120_000);

  it('稽核找到的死路現在的出口：退租中、退租點交已完成、前提早就成立的案件，出口是重新檢查', async () => {
    const cells: Cell[] = [
      { variant: 'self', caseState: 'move_out', record: 'confirmed', external: false },
      { variant: 'self', caseState: 'move_out', record: 'deemed_completed', external: false },
      { variant: 'sublease', caseState: 'move_out', record: 'confirmed', external: true },
      { variant: 'master_lease', caseState: 'move_out', record: 'confirmed', external: true },
    ];
    for (const cell of cells) expect((await firstWorkingExit(await build(cell))).exit, label(cell)).toBe('重新檢查並進結算中');
  }, 120_000);
});
