import { LINK_CASE_SQL } from '@/lib/case-store/link-sql';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { openCaseLedger } from '@/lib/case-ledger';
import { sha256Hex } from '@/lib/file-store';
import { withTx } from '@/lib/pg/database';
import { asAnotherRequest } from '@/lib/pg/half-write-test-kit';
import { recordMoveOutStarted } from '@/lib/pg/ledger-test-kit';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';
import { GET as getEvidence } from './[id]/settlement/evidence/route';
import { POST as postCancelPeriods } from './[id]/ledger/cancel-periods/route';
import { GET as getSettlement, POST as postSettlement } from './[id]/settlement/route';

// 系統外結算紀錄的 route（MIL-243 資料段）：記錄後結案、證明檔、權限與資料庫守門。
// 接縫是 route handler 的 response body。連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 記憶體內的 FileStore：測試要看到「寫了什麼」「失敗後有沒有刪」。
const files = new Map<string, Uint8Array>();
/** 每一次寫檔的 key，刪掉的也算。duringWrite 在寫檔的當下執行，用來模擬寫檔期間案件被別人改了。 */
const writes: string[] = [];
let duringWrite: (() => Promise<void>) | undefined;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: async (key: string, bytes: Uint8Array) => {
      writes.push(key);
      files.set(key, bytes);
      await duringWrite?.();
      return { sha256: '', byteSize: bytes.byteLength };
    },
    read: async (key: string) => files.get(key) ?? null,
    exists: async (key: string) => files.has(key),
    delete: async (key: string) => {
      files.delete(key);
    },
  }),
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  files.clear();
  writes.length = 0;
  duringWrite = undefined;
  actAs(kit.orgA);
});
afterEach(() => vi.restoreAllMocks());

const PAST = new Date('2026-01-01T00:00:00.000Z');
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ids = (id: string) => ({ params: Promise.resolve({ id }) });

const taipeiDay = (offsetDays = 0): string => {
  const now = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(now);
};
const OK_BODY = { settledOn: '2026-01-15', note: '已在系統外結清，押金全額返還' };
const jsonReq = (payload: unknown) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
const formReq = (fields: Record<string, string>, file?: { name: string; bytes: Uint8Array; type?: string }) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  if (file) form.set('evidence', new File([new Uint8Array(file.bytes)], file.name, { type: file.type ?? 'application/octet-stream' }));
  return new NextRequest('http://localhost/api/x', { method: 'POST', body: form });
};
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 1, 2, 3]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);

type Variant = 'self' | 'managed' | 'master_lease' | 'sublease' | 'management';

async function seedCase(opts: { state?: string; variant?: Variant; linkedMaster?: string; orgId?: string } = {}): Promise<string> {
  const caseId = newUlid();
  const orgId = opts.orgId ?? kit.orgA;
  const state = opts.state ?? 'settling';
  await withTx({ kind: 'org', orgId }, async (tx) => {
    switch (opts.variant ?? 'self') {
      case 'management':
        await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, title) VALUES ($1, $2, 'management', $3, '委託管理案件')`, [caseId, orgId, state]);
        break;
      case 'master_lease':
        await tx.query(`INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $2, $3, 'master_lease', '包租案件')`, [caseId, orgId, state]);
        break;
      case 'sublease':
        await tx.query(
          `INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $2, $3, 'sublease', '轉租案件')`,
          [caseId, orgId, state],
        );
        if (opts.linkedMaster) await tx.query(LINK_CASE_SQL, [caseId, 'sublet_under', opts.linkedMaster]);
        break;
      case 'managed':
        await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'managed', '代管案件')`, [caseId, orgId, state]);
        break;
      default:
        await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'self_managed', '自管案件')`, [caseId, orgId, state]);
    }
  });
  return caseId;
}

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const caseState = (caseId: string) => inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows[0].state);
const settlementRows = (caseId: string) =>
  inA(async (tx) => (await tx.query<Record<string, any>>(`SELECT * FROM org.case_settlements WHERE case_id = $1`, [caseId])).rows); // eslint-disable-line @typescript-eslint/no-explicit-any
const caseEvents = (caseId: string) =>
  inA(async (tx) => (await tx.query<{ type: string; payload: Record<string, unknown> }>(`SELECT type, payload FROM org.case_events WHERE case_id = $1 ORDER BY occurred_at, id`, [caseId])).rows);
const audits = () => inA(async (tx) => (await tx.query<{ action: string; payload: Record<string, unknown> }>(`SELECT action, payload FROM audit.events ORDER BY seq`)).rows);

/** 為案件寫一筆押金入帳（貸方 liability.deposit.{case}），餘額不是 0。 */
async function seedDepositBalance(caseId: string): Promise<void> {
  await inA(async (tx) => {
    const journalId = newUlid();
    await tx.query(
      `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date)
       VALUES ($1, $2, $3, 'receipt_confirmed', 'SETTLEMENT-TEST', '2026-01-02')`,
      [journalId, kit.orgA, caseId],
    );
    await tx.query(
      `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES
         ($1, $2, $3, $4, 1, 'asset.bank.TEST', 60000, 0),
         ($5, $2, $3, $4, 2, $6, 0, 60000)`,
      [newUlid(), kit.orgA, caseId, journalId, newUlid(), `liability.deposit.${caseId}`],
    );
  });
}

const asOrg = (role: OrgRole, orgId = kit.orgA) =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });

describe('POST /api/cases/[id]/settlement 記錄後結案', () => {
  it.each(['self', 'managed', 'master_lease', 'sublease'] as const)('%s 案件：寫入紀錄、結案、寫稽核', async (variant) => {
    const caseId = await seedCase({ variant });
    const res = await postSettlement(jsonReq(OK_BODY), ids(caseId));
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.data).toMatchObject({
      state: 'closed',
      unsettledDeposit: false,
      record: { caseId, method: 'external', settledOn: '2026-01-15', note: OK_BODY.note, hasEvidence: false, evidenceName: null, evidenceContentType: null },
    });
    expect(body.data.record.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(Object.keys(body.data.record).sort()).toEqual(
      ['caseId', 'evidenceContentType', 'evidenceName', 'hasEvidence', 'id', 'method', 'note', 'recordedAt', 'settledOn'],
    );

    expect(await caseState(caseId)).toBe('closed');
    const rows = await settlementRows(caseId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ method: 'external', note: OK_BODY.note, recorded_by_party_id: TEST_PARTY_ID, evidence_key: null });
    expect((await caseEvents(caseId)).map((e) => e.type)).toContain('closed');
    const log = await audits();
    const entry = log.find((a) => a.action === 'case.settlement_record');
    expect(entry?.payload).toEqual({ case_id: caseId, method: 'external' });
    // 備註不進稽核，也不進案件事件
    expect(JSON.stringify(log)).not.toContain(OK_BODY.note);
    expect(JSON.stringify(await caseEvents(caseId))).not.toContain(OK_BODY.note);
    expect(log.some((a) => a.action === 'case.unsettled_close')).toBe(false);
  });

  it('備註前後的空白會去掉，method 省略時是 external，今天的結算日可以', async () => {
    const caseId = await seedCase();
    const res = await postSettlement(jsonReq({ settledOn: taipeiDay(), note: '  已結清  ' }), ids(caseId));
    expect(res.status).toBe(201);
    expect((await settlementRows(caseId))[0]).toMatchObject({ note: '已結清', method: 'external' });
  });

  it.each([
    ['沒有結算日', { note: '備註' }],
    ['結算日格式錯誤', { settledOn: '2026/01/15', note: '備註' }],
    ['結算日不存在', { settledOn: '2026-02-30', note: '備註' }],
    ['沒有備註', { settledOn: '2026-01-15' }],
    ['備註是空白', { settledOn: '2026-01-15', note: '   ' }],
    ['備註超過 500 字', { settledOn: '2026-01-15', note: '字'.repeat(501) }],
    ['備註不是字串', { settledOn: '2026-01-15', note: 5 }],
    ['method 不合法', { settledOn: '2026-01-15', note: '備註', method: 'platform' }],
  ])('400：%s，不寫任何東西', async (_label, payload) => {
    const caseId = await seedCase();
    const res = await postSettlement(jsonReq(payload), ids(caseId));
    expect(res.status).toBe(400);
    expect(await caseState(caseId)).toBe('settling');
    expect(await settlementRows(caseId)).toHaveLength(0);
  });

  it('備註剛好 500 字可以', async () => {
    const caseId = await seedCase();
    expect((await postSettlement(jsonReq({ settledOn: '2026-01-15', note: '字'.repeat(500) }), ids(caseId))).status).toBe(201);
  });

  it('結算日晚於今天（台北日期）回 422，不寫任何東西', async () => {
    const caseId = await seedCase();
    const res = await postSettlement(jsonReq({ settledOn: taipeiDay(1), note: '備註' }), ids(caseId));
    expect(res.status).toBe(422);
    expect((await json(res)).code).toBe('settled_on_in_future');
    expect(await caseState(caseId)).toBe('settling');
    expect(await settlementRows(caseId)).toHaveLength(0);
  });

  it.each(['draft', 'signing', 'active', 'move_out'])('案件在 %s 回 409 wrong_state，不寫任何記錄', async (state) => {
    const caseId = await seedCase({ state });
    const res = await postSettlement(jsonReq(OK_BODY), ids(caseId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('wrong_state');
    expect(await caseState(caseId)).toBe(state);
    expect(await settlementRows(caseId)).toHaveLength(0);
    expect(await caseEvents(caseId)).toHaveLength(0);
    expect((await audits()).some((a) => a.action === 'case.settlement_record')).toBe(false);
  });

  it('重複記錄：第二次回 409 wrong_state，紀錄仍然只有一筆', async () => {
    const caseId = await seedCase();
    expect((await postSettlement(jsonReq(OK_BODY), ids(caseId))).status).toBe(201);
    const again = await postSettlement(jsonReq({ settledOn: '2026-01-16', note: '再記一次' }), ids(caseId));
    expect(again.status).toBe(409);
    expect((await json(again)).code).toBe('wrong_state');
    const rows = await settlementRows(caseId);
    expect(rows).toHaveLength(1);
    expect(rows[0].note).toBe(OK_BODY.note);
  });

  it('已結案或已中止的案件也回 409，不是 404', async () => {
    for (const state of ['closed', 'aborted']) {
      const caseId = await seedCase({ state });
      const res = await postSettlement(jsonReq(OK_BODY), ids(caseId));
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe('wrong_state');
    }
  });

  it('委託管理案件回 409 not_applicable', async () => {
    const caseId = await seedCase({ variant: 'management', state: 'active' });
    const res = await postSettlement(jsonReq(OK_BODY), ids(caseId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('not_applicable');
    expect(await settlementRows(caseId)).toHaveLength(0);
  });

  it('押金餘額不是 0 而沒有填未結原因：422 unsettled_reason_required，不寫任何記錄（R2，#1038）', async () => {
    const caseId = await seedCase({ variant: 'managed' });
    await seedDepositBalance(caseId);
    for (const body of [OK_BODY, { ...OK_BODY, unsettledReason: '   ' }]) {
      const res = await postSettlement(jsonReq(body), ids(caseId));
      expect(res.status).toBe(422);
      expect((await json(res)).code).toBe('unsettled_reason_required');
    }
    expect(await caseState(caseId)).toBe('settling');
    expect(await settlementRows(caseId)).toHaveLength(0);
    expect((await audits()).some((a) => a.action === 'case.unsettled_close')).toBe(false);
  });

  it('未結原因超過 200 字：400', async () => {
    const caseId = await seedCase({ variant: 'managed' });
    await seedDepositBalance(caseId);
    const res = await postSettlement(jsonReq({ ...OK_BODY, unsettledReason: '字'.repeat(201) }), ids(caseId));
    expect(res.status).toBe(400);
    expect(await caseState(caseId)).toBe('settling');
  });

  it('押金餘額不是 0 填了未結原因仍然結案：事件記使用者填的原因、寫未結稽核、不寫任何台帳（R2）', async () => {
    const caseId = await seedCase({ variant: 'managed' });
    await seedDepositBalance(caseId);
    const entriesBefore = await inA(async (tx) => (await tx.query(`SELECT 1 FROM org.ledger_entries WHERE case_id = $1`, [caseId])).rows.length);

    const res = await postSettlement(jsonReq({ ...OK_BODY, unsettledReason: '  承租人尚有欠費，押金待協商  ' }), ids(caseId));
    expect(res.status).toBe(201);
    expect((await json(res)).data.unsettledDeposit).toBe(true);
    expect(await caseState(caseId)).toBe('closed');

    const closed = (await caseEvents(caseId)).find((e) => e.type === 'closed');
    expect(closed?.payload).toMatchObject({ depositBalanceNonZero: true, unsettledReason: '承租人尚有欠費，押金待協商' });
    expect(JSON.stringify(closed?.payload)).not.toContain(OK_BODY.note);
    const log = await audits();
    const unsettled = log.find((a) => a.action === 'case.unsettled_close');
    expect(unsettled).toBeDefined();
    // 稽核不放原因文字：使用者輸入可能含個資，稽核刪不掉
    expect(JSON.stringify(unsettled?.payload)).not.toContain('欠費');
    expect(log.some((a) => a.action === 'case.settlement_record')).toBe(true);
    const entriesAfter = await inA(async (tx) => (await tx.query(`SELECT 1 FROM org.ledger_entries WHERE case_id = $1`, [caseId])).rows.length);
    expect(entriesAfter).toBe(entriesBefore);
  });

  it('押金餘額是 0 時未結原因不需要，填了也不寫進事件', async () => {
    const caseId = await seedCase({ variant: 'managed' });
    const res = await postSettlement(jsonReq({ ...OK_BODY, unsettledReason: '多填的' }), ids(caseId));
    expect(res.status).toBe(201);
    const closed = (await caseEvents(caseId)).find((e) => e.type === 'closed');
    expect(closed?.payload).toMatchObject({ depositBalanceNonZero: false, unsettledReason: null });
  });

  it('GET 的 meta 告訴畫面要不要填未結原因', async () => {
    const zero = await seedCase({ variant: 'managed' });
    const owed = await seedCase({ variant: 'managed' });
    await seedDepositBalance(owed);
    expect((await json(await getSettlement(getReq(), ids(zero)))).meta).toMatchObject({ unsettledReasonRequired: false });
    expect((await json(await getSettlement(getReq(), ids(owed)))).meta).toMatchObject({ unsettledReasonRequired: true });
  });

  it('結案事件、紀錄與稽核在同一個交易：結案事件寫入失敗時全部回滾，檔案刪掉', async () => {
    const caseId = await seedCase();
    await kit.asOwner((db) =>
      db.exec(`
        CREATE FUNCTION org.test_block_closed() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.type = 'closed' THEN RAISE EXCEPTION '測試：結案事件寫入失敗'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER test_block_closed BEFORE INSERT ON org.case_events FOR EACH ROW EXECUTE FUNCTION org.test_block_closed();`),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(postSettlement(formReq(OK_BODY, { name: '證明.pdf', bytes: PDF }), ids(caseId))).rejects.toThrow(/結案事件寫入失敗/);
    expect(await caseState(caseId)).toBe('settling');
    expect(await settlementRows(caseId)).toHaveLength(0);
    expect((await audits()).some((a) => a.action === 'case.settlement_record')).toBe(false);
    expect(files.size).toBe(0);
  });

  it('包租案件底下有未結束的轉租案件時回 409 open_subleases，列出轉租案件，不寫任何記錄', async () => {
    const master = await seedCase({ variant: 'master_lease' });
    const open1 = await seedCase({ variant: 'sublease', state: 'active', linkedMaster: master });
    const open2 = await seedCase({ variant: 'sublease', state: 'draft', linkedMaster: master });
    await seedCase({ variant: 'sublease', state: 'closed', linkedMaster: master });
    await seedCase({ variant: 'sublease', state: 'aborted', linkedMaster: master });
    // 沒有連到這個包租案件的轉租案件不算
    await seedCase({ variant: 'sublease', state: 'active' });

    const res = await postSettlement(jsonReq(OK_BODY), ids(master));
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.code).toBe('open_subleases');
    expect(body.total).toBe(2);
    expect([...body.subleaseCaseIds].sort()).toEqual([open1, open2].sort());
    expect(await caseState(master)).toBe('settling');
    expect(await settlementRows(master)).toHaveLength(0);
  });

  it('底下的轉租案件都已結案或中止時，包租案件可以結案', async () => {
    const master = await seedCase({ variant: 'master_lease' });
    await seedCase({ variant: 'sublease', state: 'closed', linkedMaster: master });
    await seedCase({ variant: 'sublease', state: 'aborted', linkedMaster: master });
    expect((await postSettlement(jsonReq(OK_BODY), ids(master))).status).toBe(201);
  });

  it('別的組織的轉租案件不影響這個包租案件（只查同組織）', async () => {
    const master = await seedCase({ variant: 'master_lease' });
    // 另一個組織的案件不能把連結指向這裡（資料庫的觸發器只認同一個組織的前提案件），所以結案不受影響
    await expect(
      withTx({ kind: 'org', orgId: kit.orgB }, async (tx) => {
        const foreign = newUlid();
        await tx.query(`INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $2, 'active', 'sublease', 'B 的轉租')`, [foreign, kit.orgB]);
        await tx.query(LINK_CASE_SQL, [foreign, 'sublet_under', master]);
      }),
    ).rejects.toThrow();
    expect((await postSettlement(jsonReq(OK_BODY), ids(master))).status).toBe(201);
  });
});

describe('POST 權限與不洩漏', () => {
  it('viewer 的回應與案件不存在逐位元相同，不寫任何記錄', async () => {
    const caseId = await seedCase();
    asOrg('viewer');
    const denied = await snap(await postSettlement(jsonReq(OK_BODY), ids(caseId)));
    const missing = await snap(await postSettlement(jsonReq(OK_BODY), ids(newUlid())));
    expect(denied).toEqual(NOT_FOUND);
    expect(denied).toEqual(missing);
    expect(await caseState(caseId)).toBe('settling');
    expect(await settlementRows(caseId)).toHaveLength(0);
  });

  it('viewer 對不在結算中的案件也回 404，不洩漏案件狀態', async () => {
    const caseId = await seedCase({ state: 'active' });
    asOrg('viewer');
    expect(await snap(await postSettlement(jsonReq(OK_BODY), ids(caseId)))).toEqual(NOT_FOUND);
  });

  it('staff 可以記錄', async () => {
    const caseId = await seedCase();
    asOrg('staff');
    expect((await postSettlement(jsonReq(OK_BODY), ids(caseId))).status).toBe(201);
  });

  // 屋主（lessor）在委託已無效的代管租賃案件能結案，見 case-release.route.test.ts（MIL-246）。這裡只驗不是屋主的成員
  it('別的組織（即使是案件的成員，但不是屋主）回 404，與不存在相同', async () => {
    const caseId = await seedCase({ variant: 'managed' });
    await inA(async (tx) => {
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
      await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'broker' }, PAST);
    });
    asOrg('admin', kit.orgB);
    expect(await snap(await postSettlement(jsonReq(OK_BODY), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await caseState(caseId)).toBe('settling');
    expect(await settlementRows(caseId)).toHaveLength(0);
  });

  it('別的組織的案件，即使不在結算中也回 404（不洩漏狀態）', async () => {
    const caseId = await seedCase({ state: 'active' });
    asOrg('admin', kit.orgB);
    expect(await snap(await postSettlement(jsonReq(OK_BODY), ids(caseId)))).toEqual(NOT_FOUND);
  });

  it('承租人（登入但不是組織身分）被擋下，與對不存在的案件相同', async () => {
    const caseId = await seedCase();
    const lessee = await inA((tx) => findOrCreateParty(tx, 'lessee@example.com', '承租人'));
    await inA((tx) => insertCaseMember(tx, caseId, { partyId: lessee, relation: 'lessee' }, PAST));
    asTenant(lessee);
    const denied = await snap(await postSettlement(jsonReq(OK_BODY), ids(caseId)));
    const missing = await snap(await postSettlement(jsonReq(OK_BODY), ids(newUlid())));
    // 承租人沒有組織脈絡，與別的身分一樣走案件成員的路徑被拒（MIL-246 起不再回 403，與不存在逐位元相同）
    expect(denied).toEqual(NOT_FOUND);
    expect(denied).toEqual(missing);
    expect(await caseState(caseId)).toBe('settling');
    expect(await settlementRows(caseId)).toHaveLength(0);
  });

  it('路徑上的 ID 不是 ULID 回 404', async () => {
    expect(await snap(await postSettlement(jsonReq(OK_BODY), ids('not-a-ulid')))).toEqual(NOT_FOUND);
  });
});

describe('證明檔', () => {
  it('附 PDF：寫進 settlement 區、記下雜湊與檔名，下載取回相同位元組', async () => {
    const caseId = await seedCase();
    const res = await postSettlement(formReq(OK_BODY, { name: '押金結清證明.pdf', bytes: PDF }), ids(caseId));
    expect(res.status).toBe(201);
    const { record } = (await json(res)).data;
    expect(record).toMatchObject({ hasEvidence: true, evidenceName: '押金結清證明.pdf', evidenceContentType: 'application/pdf' });
    expect(JSON.stringify(record)).not.toContain('settlement/');

    const row = (await settlementRows(caseId))[0];
    expect(row.evidence_key).toMatch(new RegExp(`^org/${kit.orgA}/settlement/[0-9A-Z]{26}\\.pdf$`));
    expect(row.evidence_sha256).toBe(sha256Hex(PDF));
    expect(files.has(row.evidence_key)).toBe(true);

    const dl = await getEvidence(getReq(), ids(caseId));
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-type')).toBe('application/pdf');
    expect(dl.headers.get('x-content-type-options')).toBe('nosniff');
    expect(dl.headers.get('cache-control')).toContain('no-store');
    expect(dl.headers.get('content-disposition')).toContain(encodeURIComponent('押金結清證明.pdf'));
    expect(new Uint8Array(await dl.arrayBuffer())).toEqual(PDF);
  });

  it('PNG 也收，內容類型以檔頭為準，不信任瀏覽器回報的類型', async () => {
    const caseId = await seedCase();
    const res = await postSettlement(formReq(OK_BODY, { name: '轉帳截圖.pdf', bytes: PNG, type: 'application/pdf' }), ids(caseId));
    expect(res.status).toBe(201);
    expect((await json(res)).data.record.evidenceContentType).toBe('image/png');
    expect((await settlementRows(caseId))[0].evidence_key).toMatch(/\.png$/);
  });

  it('不是 PDF、JPEG、PNG 回 400，不寫檔、不結案', async () => {
    const caseId = await seedCase();
    const res = await postSettlement(formReq(OK_BODY, { name: 'x.pdf', bytes: new TextEncoder().encode('<html>x</html>'), type: 'application/pdf' }), ids(caseId));
    expect(res.status).toBe(400);
    expect(files.size).toBe(0);
    expect(await caseState(caseId)).toBe('settling');
  });

  it('超過 5 MB 回 413，不寫檔、不結案', async () => {
    const caseId = await seedCase();
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(PDF);
    const res = await postSettlement(formReq(OK_BODY, { name: 'big.pdf', bytes: big }), ids(caseId));
    expect(res.status).toBe(413);
    expect(files.size).toBe(0);
    expect(await caseState(caseId)).toBe('settling');
  });

  it('剛好 5 MB 可以', async () => {
    const caseId = await seedCase();
    const exact = new Uint8Array(5 * 1024 * 1024);
    exact.set(PDF);
    expect((await postSettlement(formReq(OK_BODY, { name: 'exact.pdf', bytes: exact }), ids(caseId))).status).toBe(201);
  });

  it('案件不在結算中或沒有權限時，不寫檔', async () => {
    const wrongState = await seedCase({ state: 'active' });
    expect((await postSettlement(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ids(wrongState))).status).toBe(409);
    asOrg('viewer');
    const target = await seedCase();
    expect((await postSettlement(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ids(target))).status).toBe(404);
    expect(files.size).toBe(0);
  });

  describe('已知不能記錄的原因，在寫檔之前就擋下（#1784）', () => {
    const TERM = { start: '2026-01-01', end: '2026-01-31' };
    const moveOut = (caseId: string, terminationDate: string) =>
      inA(async (tx) => {
        await tx.query(`UPDATE org.cases SET term_start = $2, term_end = $3 WHERE id = $1`, [caseId, TERM.start, TERM.end]);
        await recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate });
      });
    const settleWithFile = (caseId: string, body: Record<string, string> = OK_BODY) => postSettlement(formReq(body, { name: 'a.pdf', bytes: PDF }), ids(caseId));

    const blocked: [string, number, string, () => Promise<string>, Record<string, string>?][] = [
      ['終止日不在租期內，案件沒有期別', 409, 'termination_date_unusable', async () => {
        const caseId = await seedCase();
        await moveOut(caseId, '2026-02-01');
        return caseId;
      }],
      ['終止日不是存在的日期', 409, 'termination_date_unusable', async () => {
        const caseId = await seedCase();
        await moveOut(caseId, '2026-01-32');
        return caseId;
      }],
      ['還有沒取消的期別', 409, 'periods_pending_cancellation', async () => {
        const caseId = await seedCase();
        await inA((tx) => openCaseLedger(tx, caseId, { deposit: 0, startDate: '2026-01-01', endDate: '2026-02-28', payDay: 5, rent: 30000 }));
        await inA((tx) => recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: '2026-01-20' }));
        return caseId;
      }],
      ['押金沒有結清而沒填未結原因', 422, 'unsettled_reason_required', async () => {
        const caseId = await seedCase();
        await seedDepositBalance(caseId);
        return caseId;
      }],
      ['包租底下還有轉租', 409, 'open_subleases', async () => {
        const master = await seedCase({ variant: 'master_lease' });
        await seedCase({ variant: 'sublease', state: 'active', linkedMaster: master });
        return master;
      }],
      ['結算日晚於今天', 422, 'settled_on_in_future', () => seedCase(), { ...OK_BODY, settledOn: taipeiDay(1) }],
    ];
    it.each(blocked)('%s：回 %i %s，沒有寫過檔，案件留在結算中', async (_name, status, code, seed, body) => {
      const caseId = await seed();
      const res = await settleWithFile(caseId, body);
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status, code });
      expect(writes).toEqual([]);
      expect(await caseState(caseId)).toBe('settling');
      expect(await settlementRows(caseId)).toEqual([]);
    });

    it('委託已無效後由屋主記錄，終止日不在租期內：一樣沒有寫過檔', async () => {
      const caseId = await seedCase({ variant: 'managed' });
      await moveOut(caseId, '2026-02-01');
      const owner = await inA(async (tx) => {
        const partyId = await findOrCreateParty(tx, 'owner@example.com', '王先生');
        await insertCaseMember(tx, caseId, { partyId, relation: 'lessor' }, PAST);
        return partyId;
      });
      asTenant(owner);
      const res = await settleWithFile(caseId);
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'termination_date_unusable' });
      expect(writes).toEqual([]);
    });

    it('寫檔期間才出現的原因，由寫入交易內的重查擋下，檔案刪掉', async () => {
      const caseId = await seedCase();
      // 寫檔期間是「別人」改了案件：用 asAnotherRequest 包起來，這筆寫入才不會算在被拒絕的這個請求頭上（#1720 的檢查）
      duringWrite = () => asAnotherRequest(() => moveOut(caseId, '2026-02-01'));
      const res = await settleWithFile(caseId);
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'termination_date_unusable' });
      expect(writes).toHaveLength(1);
      expect(files.size).toBe(0);
      expect(await caseState(caseId)).toBe('settling');
      expect(await settlementRows(caseId)).toEqual([]);
    });
  });

  it('檔名去掉路徑與控制字元', async () => {
    const caseId = await seedCase();
    const res = await postSettlement(formReq(OK_BODY, { name: '../../etc/passwd.pdf', bytes: PDF }), ids(caseId));
    expect((await json(res)).data.record.evidenceName).toBe('passwd.pdf');
  });

  it('下載：沒有證明檔回 404 no_evidence，案件還沒結案也一樣', async () => {
    const caseId = await seedCase();
    const before = await getEvidence(getReq(), ids(caseId));
    expect(before.status).toBe(404);
    expect((await json(before)).code).toBe('no_evidence');
    await postSettlement(jsonReq(OK_BODY), ids(caseId));
    expect((await json(await getEvidence(getReq(), ids(caseId)))).code).toBe('no_evidence');
  });

  it('下載：檔案內容與紀錄的 SHA-256 不符時回 409，不提供內容', async () => {
    const caseId = await seedCase();
    await postSettlement(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ids(caseId));
    const key = (await settlementRows(caseId))[0].evidence_key as string;
    files.set(key, new Uint8Array([...PDF, 0]));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await getEvidence(getReq(), ids(caseId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('file_corrupted');
  });

  it('下載：檔案遺失回 404 file_missing', async () => {
    const caseId = await seedCase();
    await postSettlement(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ids(caseId));
    files.clear();
    const res = await getEvidence(getReq(), ids(caseId));
    expect(res.status).toBe(404);
    expect((await json(res)).code).toBe('file_missing');
  });

  it('下載權限：主辦組織的 viewer 可以，別的組織與承租人與不存在的案件相同', async () => {
    const caseId = await seedCase({ variant: 'managed' });
    await postSettlement(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ids(caseId));

    asOrg('viewer');
    expect((await getEvidence(getReq(), ids(caseId))).status).toBe(200);

    asOrg('admin', kit.orgB);
    expect(await snap(await getEvidence(getReq(), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await getEvidence(getReq(), ids(newUlid())))).toEqual(NOT_FOUND);

    const lessee = await inA((tx) => findOrCreateParty(tx, 'lessee2@example.com', '承租人'));
    await inA((tx) => insertCaseMember(tx, caseId, { partyId: lessee, relation: 'lessee' }, PAST));
    asTenant(lessee);
    expect((await getEvidence(getReq(), ids(caseId))).status).toBe(403);
  });

  it('下載：別的組織的屋主（案件的出租人成員）也下載不到', async () => {
    const caseId = await seedCase({ variant: 'managed' });
    await inA(async (tx) => {
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
      await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, PAST);
    });
    await postSettlement(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ids(caseId));
    asOrg('admin', kit.orgB);
    expect(await snap(await getEvidence(getReq(), ids(caseId)))).toEqual(NOT_FOUND);
  });
});

describe('GET /api/cases/[id]/settlement', () => {
  it('結案前 data 是 null，canClose 看角色；結案後回紀錄，canClose 是 false', async () => {
    const caseId = await seedCase();
    let body = await json(await getSettlement(getReq(), ids(caseId)));
    expect(body).toEqual({ data: null, meta: { canClose: true, unsettledReasonRequired: false, canCancelPeriods: true, cancelForOwner: false, terminationDate: null } });

    asOrg('viewer');
    body = await json(await getSettlement(getReq(), ids(caseId)));
    expect(body).toEqual({ data: null, meta: { canClose: false, unsettledReasonRequired: false, canCancelPeriods: false, cancelForOwner: false, terminationDate: null } });

    asOrg('admin');
    await postSettlement(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ids(caseId));
    body = await json(await getSettlement(getReq(), ids(caseId)));
    expect(body.meta).toEqual({ canClose: false, unsettledReasonRequired: false, canCancelPeriods: false, cancelForOwner: false, terminationDate: null });
    expect(body.data).toMatchObject({ caseId, settledOn: '2026-01-15', note: OK_BODY.note, method: 'external', hasEvidence: true, evidenceName: 'a.pdf' });
  });

  it('不在結算中的案件 canClose 是 false', async () => {
    const caseId = await seedCase({ state: 'move_out' });
    expect((await json(await getSettlement(getReq(), ids(caseId)))).meta.canClose).toBe(false);
  });

  it('別的組織、承租人與不存在的案件相同', async () => {
    const caseId = await seedCase({ variant: 'managed' });
    await postSettlement(jsonReq(OK_BODY), ids(caseId));
    asOrg('admin', kit.orgB);
    expect(await snap(await getSettlement(getReq(), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await getSettlement(getReq(), ids(newUlid())))).toEqual(NOT_FOUND);
    const lessee = await inA((tx) => findOrCreateParty(tx, 'lessee3@example.com', '承租人'));
    await inA((tx) => insertCaseMember(tx, caseId, { partyId: lessee, relation: 'lessee' }, PAST));
    asTenant(lessee);
    // 承租人（party 脈絡）走案件成員路徑，沒有 case.close 的關係，回應與案件不存在相同（MIL-246 畫面段：原本是 403）
    expect(await snap(await getSettlement(getReq(), ids(caseId)))).toEqual(NOT_FOUND);
  });

  describe('canCancelPeriods 與 terminationDate（#1182）', () => {
    const meta = async (caseId: string) => (await json(await getSettlement(getReq(), ids(caseId)))).meta;
    /** 寫一筆發起退租事件。agoSeconds 是幾秒前發生，數字小的最新。資料庫只收前後 5 分鐘內的時間。 */
    const startMoveOut = (caseId: string, payload: Record<string, unknown>, agoSeconds: number) =>
      inA((tx) =>
        tx.query(
          `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at)
           VALUES ($1, $2, $3, 'move_out_started', 'active', 'move_out', $4::jsonb, now() - $5 * interval '1 second')`,
          [newUlid(), kit.orgA, caseId, JSON.stringify(payload), agoSeconds],
        ),
      );

    it.each([['admin', true], ['staff', true], ['viewer', false]] as const)('自管案件結算中：%s 的 canCancelPeriods 是 %s', async (role, expected) => {
      const caseId = await seedCase();
      asOrg(role);
      expect((await meta(caseId)).canCancelPeriods).toBe(expected);
    });

    it.each(['active', 'move_out', 'closed'])('案件在 %s：canCancelPeriods 是 false（取消只在結算中）', async (state) => {
      const caseId = await seedCase({ state });
      expect((await meta(caseId)).canCancelPeriods).toBe(false);
    });

    it('代管案件沒有生效中的委託（範圍不含收租）：canCancelPeriods 是 false，POST 也拒絕', async () => {
      const caseId = await seedCase({ variant: 'managed' });
      expect((await meta(caseId)).canCancelPeriods).toBe(false);
      expect(await snap(await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ids(caseId)))).toEqual(NOT_FOUND);
    });

    it('包租與轉租案件的主辦組織：canCancelPeriods 看動作表的角色', async () => {
      for (const variant of ['master_lease', 'sublease'] as const) {
        const caseId = await seedCase({ variant });
        asOrg('admin');
        expect((await meta(caseId)).canCancelPeriods).toBe(true);
        asOrg('viewer');
        expect((await meta(caseId)).canCancelPeriods).toBe(false);
      }
    });

    it('與 POST cancel-periods 同一份判斷：canCancelPeriods 是 false 的人，POST 回 404', async () => {
      const caseId = await seedCase();
      asOrg('viewer');
      expect((await meta(caseId)).canCancelPeriods).toBe(false);
      expect(await snap(await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ids(caseId)))).toEqual(NOT_FOUND);
      asOrg('staff');
      expect((await meta(caseId)).canCancelPeriods).toBe(true);
      // 通過授權：POST 不是 404（這個案件沒有開帳，所以是別的錯誤碼，不重測取消本身）
      expect((await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ids(caseId))).status).not.toBe(404);
    });

    it('提前終止：terminationDate 是發起退租記下的終止日', async () => {
      const caseId = await seedCase();
      await startMoveOut(caseId, { endReason: 'early_termination', terminationDate: '2026-12-10', endReasonText: '搬家' }, 60);
      expect((await meta(caseId)).terminationDate).toBe('2026-12-10');
    });

    it('到期：terminationDate 是 null', async () => {
      const caseId = await seedCase();
      await startMoveOut(caseId, { endReason: 'expiry' }, 60);
      expect((await meta(caseId)).terminationDate).toBeNull();
    });

    it('沒有記錄結束原因，或沒有發起退租事件：terminationDate 是 null', async () => {
      const noReason = await seedCase();
      await startMoveOut(noReason, { endReason: null }, 60);
      expect((await meta(noReason)).terminationDate).toBeNull();
      const noEvent = await seedCase();
      expect((await meta(noEvent)).terminationDate).toBeNull();
    });

    it.each(['2026-13-45', '2026/12/10', '', 20261210])('事件裡的終止日格式不合法（%s）：terminationDate 是 null，不回傳壞值', async (bad) => {
      const caseId = await seedCase();
      await startMoveOut(caseId, { endReason: 'early_termination', terminationDate: bad }, 60);
      expect((await meta(caseId)).terminationDate).toBeNull();
    });

    it('多次發起退租：取最新一筆，最新一筆是到期時是 null', async () => {
      const caseId = await seedCase();
      await startMoveOut(caseId, { endReason: 'early_termination', terminationDate: '2026-12-10' }, 60);
      await startMoveOut(caseId, { endReason: 'early_termination', terminationDate: '2026-12-20' }, 30);
      expect((await meta(caseId)).terminationDate).toBe('2026-12-20');
      await startMoveOut(caseId, { endReason: 'expiry' }, 10);
      expect((await meta(caseId)).terminationDate).toBeNull();
    });

    it('別的案件的終止日不會混進來', async () => {
      const other = await seedCase();
      await startMoveOut(other, { endReason: 'early_termination', terminationDate: '2026-12-10' }, 60);
      expect((await meta(await seedCase())).terminationDate).toBeNull();
    });
  });

  it('委託管理案件回 404（沒有結算，也沒有讀取權限）', async () => {
    const caseId = await seedCase({ variant: 'management', state: 'active' });
    expect(await snap(await getSettlement(getReq(), ids(caseId)))).toEqual(NOT_FOUND);
  });
});

describe('資料庫守門（直接用 app_rw 寫入，不經 route）', () => {
  const partyCtx = (orgId = kit.orgA) => ({ kind: 'org' as const, orgId, partyId: TEST_PARTY_ID });
  const insertRow = (tx: OrgTx, caseId: string, over: { settledOn?: string; party?: string; key?: string | null } = {}, orgId = kit.orgA) =>
    tx.query(
      `INSERT INTO org.case_settlements (id, org_id, case_id, method, settled_on, note, evidence_key, evidence_sha256, evidence_name, evidence_content_type, recorded_by_party_id)
       VALUES ($1, $2, $3, 'external', $4, '備註', $5, $6, $7, $8, $9)`,
      [
        newUlid(),
        orgId,
        caseId,
        over.settledOn ?? '2026-01-01',
        over.key ?? null,
        over.key ? 'a'.repeat(64) : null,
        over.key ? 'a.pdf' : null,
        over.key ? 'application/pdf' : null,
        over.party ?? TEST_PARTY_ID,
      ],
    );

  it('案件在結算中時可以寫入；一個案件只能一筆（唯一鍵）', async () => {
    const caseId = await seedCase();
    await withTx(partyCtx(), (tx) => insertRow(tx, caseId));
    await expect(withTx(partyCtx(), (tx) => insertRow(tx, caseId))).rejects.toThrow(/duplicate key|case_settlements/);
  });

  it.each(['draft', 'active', 'move_out', 'closed', 'aborted'])('案件在 %s 時資料庫拒絕寫入', async (state) => {
    const caseId = await seedCase({ state });
    await expect(withTx(partyCtx(), (tx) => insertRow(tx, caseId))).rejects.toThrow(/必須在結算中/);
  });

  it('委託管理案件資料庫拒絕寫入', async () => {
    const caseId = await seedCase({ variant: 'management', state: 'active' });
    await expect(withTx(partyCtx(), (tx) => insertRow(tx, caseId))).rejects.toThrow(/只有租賃、包租與轉租案件/);
  });

  it('結算日晚於今天、記錄人不是目前的使用者、沒有使用者脈絡，資料庫都拒絕', async () => {
    const caseId = await seedCase();
    await expect(withTx(partyCtx(), (tx) => insertRow(tx, caseId, { settledOn: taipeiDay(1) }))).rejects.toThrow(/不得晚於今天/);
    const other = newUlid();
    await inA((tx) => tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'other@example.com', '別人')`, [other]));
    await expect(withTx(partyCtx(), (tx) => insertRow(tx, caseId, { party: other }))).rejects.toThrow(/記錄人必須是目前請求的使用者/);
    await expect(inA((tx) => insertRow(tx, caseId))).rejects.toThrow(/記錄人必須是目前請求的使用者/);
  });

  it('包租案件底下有未結束的轉租案件時，資料庫拒絕寫入', async () => {
    const master = await seedCase({ variant: 'master_lease' });
    await seedCase({ variant: 'sublease', state: 'signing', linkedMaster: master });
    await expect(withTx(partyCtx(), (tx) => insertRow(tx, master))).rejects.toThrow(/還有未結束的轉租案件/);
  });

  it('證明檔的 key 必須在自己組織的 settlement 區', async () => {
    const a = await seedCase();
    await expect(withTx(partyCtx(), (tx) => insertRow(tx, a, { key: `org/${kit.orgB}/settlement/x.pdf` }))).rejects.toThrow(/check constraint/);
    const b = await seedCase();
    await expect(withTx(partyCtx(), (tx) => insertRow(tx, b, { key: `org/${kit.orgA}/ledger/x.pdf` }))).rejects.toThrow(/check constraint/);
    const c = await seedCase();
    await expect(withTx(partyCtx(), (tx) => insertRow(tx, c, { key: `org/${kit.orgA}/settlement/x.pdf` }))).resolves.toBeTruthy();
  });

  it('寫入後不能改、不能刪、不能清空', async () => {
    const caseId = await seedCase();
    await withTx(partyCtx(), (tx) => insertRow(tx, caseId));
    await expect(inA((tx) => tx.query(`UPDATE org.case_settlements SET note = '改' WHERE case_id = $1`, [caseId]))).rejects.toThrow(/permission denied/);
    await expect(inA((tx) => tx.query(`DELETE FROM org.case_settlements WHERE case_id = $1`, [caseId]))).rejects.toThrow(/permission denied/);
    await expect(inA((tx) => tx.query(`TRUNCATE org.case_settlements`))).rejects.toThrow(/permission denied/);
    // 擁有者身分繞過權限時，觸發器仍然擋下
    // FORCE RLS 下擁有者也要有組織脈絡才看得到列，所以先設脈絡
    const asOwnerInOrg = (sql: string) => kit.asOwner((db) => db.exec(`SELECT set_config('app.org_id', '${kit.orgA}', false); ${sql}`));
    await expect(asOwnerInOrg(`UPDATE org.case_settlements SET note = '改'`)).rejects.toThrow(/只增不改/);
    await expect(asOwnerInOrg(`DELETE FROM org.case_settlements`)).rejects.toThrow(/只增不改/);
    expect((await settlementRows(caseId))[0].note).toBe('備註');
  });

  it('別的組織與案件成員讀到 0 列', async () => {
    const caseId = await seedCase({ variant: 'managed' });
    const lessee = await inA((tx) => findOrCreateParty(tx, 'lessee4@example.com', '承租人'));
    await inA((tx) => insertCaseMember(tx, caseId, { partyId: lessee, relation: 'lessee' }, PAST));
    await postSettlement(jsonReq(OK_BODY), ids(caseId));
    const count = (ctx: Parameters<typeof withTx>[0]) => withTx(ctx, async (tx) => (await tx.query(`SELECT 1 FROM org.case_settlements`)).rows.length);
    expect(await count({ kind: 'org', orgId: kit.orgA })).toBe(1);
    expect(await count({ kind: 'org', orgId: kit.orgB })).toBe(0);
    expect(await count({ kind: 'party', partyId: lessee })).toBe(0);
    expect(await count({ kind: 'party', partyId: TEST_PARTY_ID })).toBe(0);
  });
});
