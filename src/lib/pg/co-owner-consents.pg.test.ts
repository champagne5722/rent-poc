import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { COVERED_ROWS_CASES, ROSTER_ROWS } from '../co-owner-consent/cases';
import { twoHalves } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-227 資料段一：共有人同意書在真實 PostgreSQL 上的行為（migration 0100_co_owner_consents）。
// PGlite 的權限與 RLS 和真實 PostgreSQL 不同。這裡確認：
//   1. 涵蓋的列的共用案例表在真實 PostgreSQL 的結果與 TypeScript 相同。
//   2. 真實 RLS 與角色下：app_rw 讀不到 object_key 與 sha256，不能改、不能刪，事件表沒有任何權限。
//   3. 別的組織、弟弟的組織讀不到同意書，回應與不存在相同。
//   4. 兩個上傳同時進行：只有一份成功，另一份是 pending_exists，不丟錯。上傳與撤下同時進行不丟錯、不死結。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

const applicantMasked = (r: RosterInput) => r.rows.find((x) => x.is_applicant)!.holder_masked;
const BROTHER = [{ row_no: 2, holder_masked: '王○華' }];
const withoutId = (r: Row) => Object.fromEntries(Object.entries(r).filter(([key]) => key !== 'id'));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
interface UploadResult {
  outcome: string;
  out_consent_id: string | null;
  detail: string | null;
}

describe.skipIf(!adminUrl)('共有人同意書（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const operatorId = newUlid();
  const orgs = [newUlid(), newUlid(), newUlid()];
  const parties = [newUlid(), newUlid(), newUlid()];

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 16);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner'), ($2, '乙', 'owner'), ($3, '丙', 'owner')`, orgs);
    for (const [i, partyId] of parties.entries()) {
      const userId = newUlid();
      await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, `成員${i}`]);
      await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
      await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgs[i], userId]);
    }
    const opParty = newUlid();
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'op@example.com', '營運者')`, [opParty]);
    await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [operatorId, opParty]);
    await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
  });

  afterAll(async () => {
    await dbh?.close();
  });

  const asMember = <T>(i: number, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgs[i], partyId: parties[i] }, fn);
  const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>) =>
    withTx({ kind: 'operator', operatorId, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));

  async function submitted(i: number, building: string) {
    const anchorId = newUlid();
    const unitId = newUlid();
    const propertyId = newUlid();
    await asMember(i, async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [propertyId, orgs[i], unitId, '物件', '某地址']);
      await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, k.city, k.town, k.section, building, newUlid()]);
    });
    const itemId = newUlid();
    const subId = newUlid();
    await asMember(i, (tx) =>
      tx.query('SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1, $9, $10)', [
        anchorId,
        newUlid(),
        subId,
        itemId,
        '王大明',
        new Date('2026-11-09T00:00:00Z'),
        `org/${orgs[i]}/transcripts/${subId}.pdf`,
        'a'.repeat(64),
        'application/pdf',
        'x.pdf',
      ]),
    );
    return { itemId, anchorId, unitId, propertyId };
  }

  const notice = () => ({ kind: 'property.verification_lapsed', title: '物件的所有權登記已變更', body: '平台已將這個物件的所有權登記標為已變更。', ids: Array.from({ length: 50 }, () => newUlid()) });

  async function flow(i: number, itemId: string, input: RosterInput): Promise<string> {
    const masked = applicantMasked(input);
    const pre = await asOperatorIn(PLATFORM_ORG_ID, `desk:precheck:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ r: string }>('SELECT registry.precheck_ownership_conflict($1, true, true, $2, $3, $4, $5::jsonb) AS r', [itemId, masked, '相符', newUlid(), JSON.stringify(input)]);
      return rows[0].r;
    });
    if (pre === 'held') return 'held';
    return asOperatorIn(orgs[i], `desk:decide:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ outcome: string }>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb, true, $6::jsonb)', [
        itemId,
        masked,
        '相符',
        newUlid(),
        JSON.stringify(input),
        JSON.stringify(notice()),
      ]);
      return rows[0].outcome;
    });
  }

  /** 王先生（組織 0）核對通過，第 1 列。回傳他的合約。 */
  async function wangReady(building: string) {
    const a = await submitted(0, building);
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const contractId = newUlid();
    await asMember(0, (tx) => tx.query('INSERT INTO org.contracts (id, org_id, property_id) VALUES ($1, $2, $3)', [contractId, orgs[0], a.propertyId]));
    return { a, contractId };
  }

  const upload = (i: number, contractId: string, covered: unknown = BROTHER, id = newUlid()) =>
    asMember(i, async (tx) => {
      const { rows } = await tx.query<Row>('SELECT * FROM org.register_co_owner_consent($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)', [
        id,
        contractId,
        'consent_letter',
        JSON.stringify(covered),
        `org/${orgs[i]}/co-owner-consents/${id}.pdf`,
        'b'.repeat(64),
        4321,
        'application/pdf',
        '同意書.pdf',
      ]);
      return { id, ...(rows[0] as UploadResult) };
    });
  const list = (i: number, contractId: string) => asMember(i, async (tx) => (await tx.query<Row>('SELECT * FROM org.list_co_owner_consents($1)', [contractId])).rows);
  const withdraw = (i: number, consentId: string) => asMember(i, async (tx) => (await tx.query<Row>('SELECT * FROM org.withdraw_co_owner_consent($1)', [consentId])).rows[0]);
  const readFile = (i: number, consentId: string) => asMember(i, async (tx) => (await tx.query<Row>('SELECT * FROM org.read_co_owner_consent_file($1)', [consentId])).rows);

  it('共用案例表：真實 PostgreSQL 的結果與 TypeScript 逐案相同', async () => {
    for (const c of COVERED_ROWS_CASES) {
      const { rows } = await dbh.owner.query<{ p: string | null }>('SELECT registry.co_owner_covered_rows_problem($1::jsonb, $2, $3::jsonb) AS p', [JSON.stringify(ROSTER_ROWS), c.signer, JSON.stringify(c.selected)]);
      expect(rows[0].p, c.name).toBe(c.expected);
    }
  });

  it('四個函式 app_rw 能執行、PUBLIC 不能。事件表與內部函式 app_rw 沒有權限', async () => {
    const { rows } = await dbh.owner.query<{ proname: string; rw: boolean; pub: boolean }>(
      `SELECT p.proname, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.pronamespace = 'org'::regnamespace
          AND p.proname IN ('register_co_owner_consent', 'withdraw_co_owner_consent', 'read_co_owner_consent_file', 'list_co_owner_consents')`,
    );
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.rw, r.proname).toBe(true);
      expect(r.pub, r.proname).toBe(false);
    }
    await expect(asMember(0, (tx) => tx.query('SELECT registry.co_owner_covered_rows_problem($1::jsonb, 1, $2::jsonb)', ['[]', '[]']))).rejects.toThrow(/permission denied/);
    await expect(asMember(0, (tx) => tx.query('SELECT * FROM registry.co_owner_consent_resolutions'))).rejects.toThrow(/permission denied/);
  });

  it('上傳、列表、讀原檔、撤下、再傳：真實 RLS 下的完整流程，原檔 key 與雜湊只經函式', async () => {
    const { contractId } = await wangReady('9401');
    const r = await upload(0, contractId);
    expect(r.outcome).toBe('registered');
    expect((await upload(0, contractId)).outcome).toBe('pending_exists');
    expect((await list(0, contractId)).map((x) => [x.seq, x.status])).toEqual([[1, 'pending_review']]);
    const file = await readFile(0, r.id);
    expect(file).toEqual([{ consent_id: r.id, object_key: `org/${orgs[0]}/co-owner-consents/${r.id}.pdf`, sha256: 'b'.repeat(64), content_type: 'application/pdf', file_name: '同意書.pdf' }]);
    const { rows: events } = await dbh.owner.query<Row>(`SELECT action, payload FROM audit.events WHERE chain_id = $1 AND action IN ('co_owner_consent.upload', 'vault.read') ORDER BY seq`, [orgs[0]]);
    expect(events.map((e) => e.action)).toEqual(['co_owner_consent.upload', 'vault.read']);
    expect((await withdraw(0, r.id)).outcome).toBe('withdrawn');
    expect(await readFile(0, r.id)).toEqual([]);
    expect((await upload(0, contractId)).outcome).toBe('registered');
    expect((await list(0, contractId)).map((x) => [x.seq, x.status])).toEqual([[2, 'pending_review'], [1, 'withdrawn']]);
  });

  it('app_rw 讀不到 object_key 與 sha256，不能改、不能刪、不能清空', async () => {
    const { contractId } = await wangReady('9402');
    const r = await upload(0, contractId);
    await expect(asMember(0, (tx) => tx.query('SELECT object_key FROM org.co_owner_consents WHERE id = $1', [r.id]))).rejects.toThrow(/permission denied/);
    await expect(asMember(0, (tx) => tx.query('SELECT sha256 FROM org.co_owner_consents WHERE id = $1', [r.id]))).rejects.toThrow(/permission denied/);
    await expect(asMember(0, (tx) => tx.query('UPDATE org.co_owner_consents SET kind = kind WHERE id = $1', [r.id]))).rejects.toThrow(/permission denied/);
    await expect(asMember(0, (tx) => tx.query('DELETE FROM org.co_owner_consents WHERE id = $1', [r.id]))).rejects.toThrow(/permission denied/);
    await expect(asMember(0, (tx) => tx.query('TRUNCATE org.co_owner_consents'))).rejects.toThrow(/permission denied/);
    // 管理者連線也被觸發器擋下
    await expect(dbh.owner.query('UPDATE org.co_owner_consents SET kind = kind WHERE id = $1', [r.id])).rejects.toThrow(/只增不改/);
    await expect(dbh.owner.query('DELETE FROM org.co_owner_consents WHERE id = $1', [r.id])).rejects.toThrow(/只增不改/);
  });

  it('別的組織與弟弟的組織：讀不到、撤不掉、列不出來，回應與不存在逐位元相同', async () => {
    const { a, contractId } = await wangReady('9403');
    const b = await submitted(1, '9403');
    expect(await flow(1, b.itemId, twoHalves(2))).toBe('verified');
    const r = await upload(0, contractId);
    const missing = newUlid();
    for (const i of [1, 2]) {
      expect(await readFile(i, r.id)).toEqual([]);
      expect(await readFile(i, missing)).toEqual([]);
      expect(await withdraw(i, r.id)).toEqual(await withdraw(i, missing));
      expect(JSON.stringify(await list(i, contractId))).toBe(JSON.stringify(await list(i, newUlid())));
      expect((await asMember(i, (tx) => tx.query('SELECT count(*)::int AS n FROM org.co_owner_consents'))).rows).toEqual([{ n: 0 }]);
    }
    // 弟弟猜王先生的合約 ID 上傳：與合約不存在相同
    expect(JSON.stringify(await upload(1, contractId, [{ row_no: 1, holder_masked: '王○明' }], newUlid()).then(withoutId))).toBe(
      JSON.stringify(await upload(1, newUlid(), [{ row_no: 1, holder_masked: '王○明' }], newUlid()).then(withoutId)),
    );
    expect(a.unitId).toBeTruthy();
  });

  it('弟弟在不在平台上，王先生的上傳回應逐位元相同；上傳不改弟弟讀到的任何回應', async () => {
    const x = await wangReady('9404');
    const y = await wangReady('9405');
    const b = await submitted(1, '9404');
    expect(await flow(1, b.itemId, twoHalves(2))).toBe('verified');
    const brotherSees = async () =>
      JSON.stringify([
        (await asMember(1, (tx) => tx.query('SELECT registry.check_co_owner_consent($1) AS r', [b.unitId]))).rows,
        (await asMember(1, (tx) => tx.query('SELECT * FROM registry.get_ownership_roster($1)', [b.unitId]))).rows,
      ]);
    const before = await brotherSees();
    const strip = withoutId;
    const rx = await upload(0, x.contractId);
    const ry = await upload(0, y.contractId);
    const noIds = (v: unknown) => JSON.stringify(v).replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<ID>');
    expect(noIds(strip(rx))).toBe(noIds(strip(ry)));
    expect(await brotherSees()).toBe(before);
    await withdraw(0, rx.id);
    expect(await brotherSees()).toBe(before);
  });

  it('兩個上傳同時進行：只有一份成功，另一份是 pending_exists，不丟錯', async () => {
    const { contractId } = await wangReady('9406');
    const results = await Promise.all(Array.from({ length: 4 }, () => upload(0, contractId)));
    const outcomes = results.map((r) => r.outcome).sort();
    expect(outcomes).toEqual(['pending_exists', 'pending_exists', 'pending_exists', 'registered']);
    expect(await list(0, contractId)).toHaveLength(1);
  });

  it('同一份合約 8 個上傳同時進行，重複 5 輪：每輪剛好 1 個 registered，其餘 pending_exists，沒有例外（migration 0100_co_owner_consents 的鎖）', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { contractId } = await wangReady(`941${round + 1}`);
      const settled = await Promise.allSettled(Array.from({ length: 8 }, () => upload(0, contractId)));
      expect(settled.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason)), `第 ${round + 1} 輪`).toEqual([]);
      const outcomes = settled.map((r) => (r as PromiseFulfilledResult<{ outcome: string }>).value.outcome).sort();
      expect(outcomes, `第 ${round + 1} 輪`).toEqual([...Array(7).fill('pending_exists'), 'registered']);
      expect(await list(0, contractId), `第 ${round + 1} 輪`).toHaveLength(1);
    }
  });

  it('上傳、撤下、讀原檔同時進行：不丟錯、不死結，最後狀態一致', async () => {
    const { contractId } = await wangReady('9407');
    const first = await upload(0, contractId);
    const results = await Promise.all([
      withdraw(0, first.id),
      upload(0, contractId),
      readFile(0, first.id),
      list(0, contractId),
    ]);
    expect(['withdrawn', 'not_pending']).toContain((results[0] as Row).outcome);
    const rows = await list(0, contractId);
    const pending = rows.filter((r) => r.status === 'pending_review');
    expect(pending.length).toBeLessThanOrEqual(1);
    expect(rows.find((r) => r.id === first.id)!.status).toBe((results[0] as Row).outcome === 'withdrawn' ? 'withdrawn' : 'pending_review');
  });
});
