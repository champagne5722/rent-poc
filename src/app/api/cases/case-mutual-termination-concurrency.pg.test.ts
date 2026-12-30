import { NextRequest } from 'next/server';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getTerminationDate } from '@/lib/case-ledger';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { useTxDriver as installTxDriver, withTx } from '@/lib/pg/database';
import { pgDriver } from '@/lib/pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '@/lib/pg/pg-database-kit';
import { actAs, TEST_PARTY_ID } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { POST as postCreate } from './[id]/inspections/route';
import { PATCH as patchDraft } from './[id]/inspections/[inspectionId]/route';
import { POST as postDeem } from './[id]/inspections/[inspectionId]/deem-complete/route';
import { POST as postNotice } from './[id]/inspections/[inspectionId]/demand-notices/route';
import { POST as postOnSiteConfirm } from './[id]/inspections/[inspectionId]/on-site-confirm/route';
import { POST as postSubmit } from './[id]/inspections/[inspectionId]/submit/route';
import { POST as addMember } from './[id]/members/route';
import { POST as postCancel } from './[id]/move-out/cancel/route';
import { POST as postStart } from './[id]/move-out/route';

// 雙方同意提前終止之後，兩個請求同時送出（#1786）。真實 PostgreSQL，兩條以上的連線，全部走正式的 route。
// 只在有 TEST_DATABASE_URL 時執行。
//
// 怎麼讓兩個請求「同時」：另一條連線先鎖住它們都要的那一列，等資料庫回報兩個請求都在等鎖，再放開。
// 這樣兩個請求一定都已經走到等鎖的地方，不靠碰運氣的時間差。
//
// 1. 視為完成點交，和取消退租（終止日記錯時的更正做法：取消後重新發起）：兩邊都先鎖同一筆退租點交，依序進行。
// 2. 視為完成點交，和另一個先鎖案件的寫入（這裡用加入共同承租人；「結束此案件」同樣先鎖案件）：
//    視為完成必須在寫任何東西之前先鎖案件。順序相反時，一邊拿著稽核鏈等案件、另一邊拿著案件等稽核鏈，資料庫會中止其中一個。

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

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('雙方同意提前終止：同時送出的請求（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  const orgA = newUlid();
  let dayOffset = 0;

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8);
    installTxDriver(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲')`, [orgA]);
    setMailer(createMockMailer());
    actAs(orgA);
  }, 120_000);
  afterAll(async () => {
    setMailer(undefined);
    installTxDriver(undefined);
    await dbh?.close();
  });

  const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const ids = (id: string) => ({ params: Promise.resolve({ id }) });
  const rec = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
  const jsonReq = (method: string, payload?: unknown) =>
    new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);
  const caseState = (caseId: string) => inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows[0].state);
  const recordState = (id: string) => inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.inspection_records WHERE id = $1`, [id])).rows[0].state);
  const dbDay = (days: number) => inA(async (tx) => (await tx.query<{ d: string }>(`SELECT to_char(org.inspection_today() + $1::int, 'YYYY-MM-DD') AS d`, [days])).rows[0].d);
  /** 把資料庫的「今天」再往後撥 days 天。測試專用：正式環境的函式讀系統時間。 */
  const advanceDbToday = async (days: number) => {
    dayOffset += days;
    await dbh.owner.query(
      `CREATE OR REPLACE FUNCTION org.inspection_today() RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$ SELECT (now() AT TIME ZONE 'Asia/Taipei')::date + ${dayOffset} $$`,
    );
  };

  const ANNEX = [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }];
  const FILLED = { inspectedOn: '2026-11-29', meters: { electricity: 1500, gas: 70, water: null }, rows: [{ rowNo: 0, condition: '正常' }] };

  /**
   * 租賃自管案件走到「能標記視為完成」：登記雙方同意提前終止，退租點交送出，記一筆催告，並把今天撥到所定期限之後。
   * 全部走 route，只有案件、合約與成員是直接建的。
   */
  async function readyToDeem(): Promise<{ caseId: string; recordId: string; terminationDate: string }> {
    const caseId = newUlid();
    await inA(async (tx) => {
      await tx.query(
        `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end) VALUES ($1, $2, 'lease', 'active', 'self_managed', '某某路 3 樓', '2026-01-01', '2029-12-31')`,
        [caseId, orgA],
      );
      const contractId = newUlid();
      await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, 'completed', $4::jsonb)`, [contractId, orgA, caseId, JSON.stringify({ equipmentAnnex: ANNEX })]);
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
      await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, new Date('2026-01-01T00:00:00.000Z'));
      await insertCaseMember(tx, caseId, { partyId: await findOrCreateParty(tx, `lessee-${caseId.toLowerCase()}@example.com`, '承租人'), relation: 'lessee' }, new Date('2026-01-01T00:00:00.000Z'));
    });
    const terminationDate = await dbDay(30);
    expect((await postStart(jsonReq('POST', { endReason: 'mutual_termination', agreedOn: await dbDay(0), terminationDate }), ids(caseId))).status).toBe(200);
    const created = await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId));
    expect(created.status).toBe(201);
    const recordId = (await json(created)).data.record.id as string;
    expect((await patchDraft(jsonReq('PATCH', FILLED), rec(caseId, recordId))).status).toBe(200);
    expect((await postSubmit(jsonReq('POST'), rec(caseId, recordId))).status).toBe(200);
    const notice = { noticedOn: await dbDay(0), deadlineOn: await dbDay(5), method: 'registered_letter', content: '請於期限內會同點交' };
    expect((await postNotice(jsonReq('POST', notice), rec(caseId, recordId))).status).toBe(201);
    await advanceDbToday(6);
    return { caseId, recordId, terminationDate };
  }

  /** 另一條連線鎖住一列，回傳放開的函式。 */
  async function hold(sql: string, id: string): Promise<() => Promise<void>> {
    const client: PoolClient = await dbh.pool.connect();
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
    const { rowCount } = await client.query(sql, [id]);
    if (rowCount !== 1) throw new Error('測試要鎖的那一列不存在');
    return async () => {
      await client.query('COMMIT');
      client.release();
    };
  }
  /** 等到資料庫回報有 n 個連線在等鎖。 */
  async function waitingForLock(n: number): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
      const { rows } = await dbh.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      if (rows[0].n >= n) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`等不到 ${n} 個連線在等鎖`);
  }
  /** route 丟錯（例如資料庫因為互等中止交易）時不讓測試直接中斷，記下來一起比對。 */
  const settle = async (p: Promise<Response>): Promise<{ status: number; code?: string } | { thrown: string }> => {
    try {
      const res = await p;
      const body: Record<string, unknown> = await json(res).catch(() => ({}));
      return { status: res.status, ...(typeof body.code === 'string' ? { code: body.code } : {}) };
    } catch (error) {
      return { thrown: error instanceof Error ? `${(error as { code?: string }).code ?? ''} ${error.message}` : String(error) };
    }
  };

  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());

  it.each(['先送視為完成', '先送取消退租'] as const)('視為完成點交與取消退租同時送出（%s）：依序完成，沒有一個被資料庫中止，結果只會是其中一種', async (order) => {
    const { caseId, recordId, terminationDate } = await readyToDeem();
    const release = await hold(`SELECT 1 FROM org.inspection_records WHERE id = $1 FOR UPDATE`, recordId);
    const deem = () => settle(postDeem(jsonReq('POST'), rec(caseId, recordId)));
    const cancel = () => settle(postCancel(jsonReq('POST'), ids(caseId)));
    const first = order === '先送視為完成' ? deem() : cancel();
    await waitingForLock(1);
    const second = order === '先送視為完成' ? cancel() : deem();
    await waitingForLock(2);
    await release();
    const [a, b] = await Promise.all([first, second]);
    const deemed = order === '先送視為完成' ? a : b;
    const cancelled = order === '先送視為完成' ? b : a;
    expect([deemed, cancelled].filter((r) => 'thrown' in r)).toEqual([]);

    if ((await caseState(caseId)) === 'settling') {
      // 視為完成先做完：取消退租被擋下，記下的終止日不變
      expect({ deemed, cancelled }).toEqual({ deemed: { status: 200 }, cancelled: { status: 409, code: 'inspection_submitted' } });
      expect(await recordState(recordId)).toBe('deemed_completed');
      expect(await inA((tx) => getTerminationDate(tx, caseId))).toBe(terminationDate);
    } else {
      // 取消退租先做完：退租點交已撤回，視為完成找不到它；案件回到生效中，能重新發起並記新的終止日
      expect({ cancelled, deemed, state: await caseState(caseId) }).toEqual({ cancelled: { status: 200 }, deemed: { status: 404 }, state: 'active' });
      expect(await recordState(recordId)).toBe('withdrawn');
      expect(await inA((tx) => getTerminationDate(tx, caseId))).toBeNull();
      const corrected = await dbDay(20);
      expect((await postStart(jsonReq('POST', { endReason: 'mutual_termination', agreedOn: await dbDay(0), terminationDate: corrected }), ids(caseId))).status).toBe(200);
      expect(await inA((tx) => getTerminationDate(tx, caseId))).toBe(corrected);
    }
  }, 60_000);

  it('視為完成點交與另一個先鎖案件的寫入同時送出：兩個都完成，沒有互等', async () => {
    const { caseId, recordId } = await readyToDeem();
    const release = await hold(`SELECT 1 FROM org.cases WHERE id = $1 FOR UPDATE`, caseId);
    // 加入共同承租人先到：它先鎖案件、後寫稽核
    const member = settle(addMember(jsonReq('POST', { email: `co-${caseId.toLowerCase()}@example.com`, name: '共同承租人' }), ids(caseId)));
    await waitingForLock(1);
    const deem = settle(postDeem(jsonReq('POST'), rec(caseId, recordId)));
    await waitingForLock(2);
    await release();
    expect(await Promise.all([member, deem])).toEqual([{ status: 201 }, { status: 200 }]);
    expect(await caseState(caseId)).toBe('settling');
    expect(await recordState(recordId)).toBe('deemed_completed');
  }, 60_000);

  it('承租人確認退租點交（現場確認）與另一個先鎖案件的寫入同時送出：兩個都完成，沒有互等', async () => {
    const { caseId, recordId } = await readyToDeem();
    const release = await hold(`SELECT 1 FROM org.cases WHERE id = $1 FOR UPDATE`, caseId);
    const member = settle(addMember(jsonReq('POST', { email: `co-${caseId.toLowerCase()}@example.com`, name: '共同承租人' }), ids(caseId)));
    await waitingForLock(1);
    // 這時案件只有一位承租人，他確認之後退租點交完成，案件要進結算中
    const confirm = settle(postOnSiteConfirm(jsonReq('POST', {}), rec(caseId, recordId)));
    await waitingForLock(2);
    await release();
    const [added, confirmed] = await Promise.all([member, confirm]);
    expect([added, confirmed].filter((r) => 'thrown' in r)).toEqual([]);
    expect(added).toEqual({ status: 201 });
    expect(confirmed).toMatchObject({ status: 200 });
  }, 60_000);
});
